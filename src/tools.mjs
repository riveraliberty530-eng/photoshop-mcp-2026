import { readFile, unlink, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ROOT, RUNTIME, jsxLiteral, jsonResult, prepareOutput, commitOutput, positiveId } from './common.mjs';

const engine = (await readFile(path.join(ROOT, 'src', 'engine.jsx'), 'utf8')) + '\n' + (await readFile(path.join(ROOT, 'src', 'image-edit-engine.jsx'), 'utf8'));
export const idSchema = { type: 'integer', minimum: 1, description: 'Positive document/layer ID read from the current Photoshop state. Never infer IDs.' };
const n = (minimum, maximum) => ({ type: 'number', ...(minimum === undefined ? {} : { minimum }), ...(maximum === undefined ? {} : { maximum }) });
const tuple = (length, item = { type: 'number' }) => ({ type: 'array', minItems: length, maxItems: length, items: item });
const color = tuple(3, n(0, 255));
const bool = { type: 'boolean' };
const str = { type: 'string', minLength: 1 };
const doc = { document_id: idSchema };
const layer = { ...doc, layer_id: idSchema };
const selection = { mode: { type: 'string', enum: ['REPLACE', 'EXTEND', 'DIMINISH', 'INTERSECT'] }, feather_px: n(0, 1000), anti_alias: bool };
const annotations = readOnly => ({ readOnlyHint: readOnly, destructiveHint: !readOnly, idempotentHint: readOnly, openWorldHint: false });
const textFields = {
  text: { type: 'string' }, name: str, font: { ...str, description: 'Installed PostScript font name from photoshop_list_fonts; missing fonts fail instead of silently substituting.' },
  size_pt: n(0.1, 1296), color_rgb: color, position_px: tuple(2), box_px: tuple(2, n(0.1, 100000)),
  tracking: n(-1000, 10000), leading_pt: n(0.1, 5000), justification: { type: 'string', enum: ['LEFT', 'CENTER', 'RIGHT', 'LEFTJUSTIFIED', 'CENTERJUSTIFIED', 'RIGHTJUSTIFIED', 'FULLYJUSTIFIED'] },
  faux_bold: bool, faux_italic: bool
};
const descriptor = { type: 'object', additionalProperties: true, description: 'Native ActionDescriptor JSON. Primitives/lists plus typed values: {$type:"unit",unit:"pixelsUnit",value:10}, {$type:"enum",enum:"...",value:"..."}, {$type:"reference",items:[{form:"identifier",class:"layer",value:123}]}, {_obj:"RGBColor",red:255,green:0,blue:0}. See native-actions.md.' };
const action = { type: 'object', additionalProperties: false, required: ['event'], properties: { event: str, descriptor } };

export function buildScript(request, { mutating = false, historyName = 'PS MCP edit' } = {}) {
  const q = jsxLiteral(request);
  return `
(function() {
  ${engine}
var __precisionResult = (function() {
  var q = ${q}, doc = null, __oldRuler, __oldType, __oldDialogs, __before = null, __result, __rolledBack = false;
  try {
    __oldRuler = app.preferences.rulerUnits; __oldType = app.preferences.typeUnits; __oldDialogs = app.displayDialogs;
    app.preferences.rulerUnits = Units.PIXELS; app.preferences.typeUnits = TypeUnits.POINTS; app.displayDialogs = DialogModes.NO;
    var __expectedApplication = new File(${jsxLiteral(process.env.PHOTOSHOP_PATH || 'C:\\Program Files\\Adobe\\Adobe Photoshop 2026\\Photoshop.exe')}).parent.fsName;
    if (app.path.fsName.toLowerCase() !== __expectedApplication.toLowerCase()) throw new Error('application_mismatch: expected ' + __expectedApplication + '; actual ' + app.path.fsName);
    if (q.document_id) {
      for (var d = 0; d < app.documents.length; d++) if (app.documents[d].id === q.document_id) { doc = app.documents[d]; break; }
      if (!doc) throw new Error('document_not_found: ' + q.document_id);
      app.activeDocument = doc;
    }
    function __psOperation() { __result = psDispatch(q, doc); }
    if (${mutating ? 'true' : 'false'} && doc) {
      __before = doc.activeHistoryState;
      try { doc.suspendHistory(${jsxLiteral(historyName)}, '__psOperation()'); }
      catch (__editError) {
        try { app.activeDocument = doc; doc.activeHistoryState = __before; __rolledBack = true; } catch (__rollbackError) {}
        throw __editError;
      }
    } else __psOperation();
    return { ok: true, result: __result };
  } catch (e) {
    return { ok: false, code: 'photoshop_operation_failed', message: String(e.message || e), line: e.line || null, rolled_back: __rolledBack };
  } finally {
    try { if (__oldRuler !== undefined) app.preferences.rulerUnits = __oldRuler; } catch (e) {}
    try { if (__oldType !== undefined) app.preferences.typeUnits = __oldType; } catch (e) {}
    try { if (__oldDialogs !== undefined) app.displayDialogs = __oldDialogs; } catch (e) {}
  }
})();
return psStringify(__precisionResult);
})();`;
}

export const BLOCKED_BATCH_EVENTS = new Set(['open', 'close', 'save', 'saveas', 'export', 'quit', 'revert', 'revertto', 'duplicate', 'makeDocument', 'char:Cls ', 'char:Opn ', 'char:save', 'char:Expr', 'char:Rvrt', 'char:quit'].map(x => x.toLowerCase()));
export function validateActions(actions) {
  for (const item of actions) {
    if (BLOCKED_BATCH_EVENTS.has(item.event.toLowerCase())) throw new Error(`Use a dedicated file/document tool for ${item.event}; history rollback cannot undo file writes or document closure`);
  }
}

export function createProTools(connection) {
  const definitions = [];
  async function execute(request, mutating = false, historyName) {
    if (request.command !== 'runtime') positiveId(request.document_id);
    const result = await connection.executeScript(buildScript(request, { mutating, historyName }), 120000);
    if (!result || typeof result !== 'object' || typeof result.ok !== 'boolean') throw new Error('Photoshop returned an unparseable precision-tool result: ' + String(result).slice(0, 1600));
    return result;
  }
  function add(name, description, properties, required, readOnly, handler) {
    definitions.push({ tool: { name, description, inputSchema: { type: 'object', additionalProperties: false, properties, required }, annotations: annotations(readOnly) }, handler });
  }
  function command(name, description, commandName, properties, required, readOnly = false, validate) {
    add(name, description, properties, required, readOnly, async args => {
      if (validate) validate(args);
      return jsonResult(await execute({ ...args, command: commandName }, !readOnly, args.history_name || description.split('.')[0]));
    });
  }
  command('photoshop_inspect_document', 'Read the full recursive layer tree with stable IDs, bounds, text/fonts, masks, effects, guides, paths, profile and bit depth. Read before precision edits and after major changes.', 'inspect', doc, ['document_id'], true);
  command('photoshop_get_native_descriptor', 'Read a native Photoshop ActionDescriptor with typed values preserved. Use for advanced settings, masks, smart filters, text styles and command construction; inspection alone does not prove a feature is executable.', 'descriptor', { ...doc, target: { type: 'string', enum: ['document', 'layer', 'application'] }, layer_id: idSchema, property: str }, ['document_id', 'target'], true, args => {
    if (args.target === 'layer') positiveId(args.layer_id, 'layer_id');
  });
  command('photoshop_select_layer_by_id', 'Select exactly one layer by stable ID, including nested or identically named layers. Does not change layer visibility.', 'select_layer', layer, ['document_id', 'layer_id'], true);
  command('photoshop_set_layer_properties_by_id', 'Set layer name, visibility, opacity, fill opacity, blend mode or lock by stable ID in one reversible history step.', 'layer_properties', { ...layer, name: str, visible: bool, opacity: n(0, 100), fill_opacity: n(0, 100), locked: bool, blend_mode: { type: 'string', enum: ['NORMAL', 'DISSOLVE', 'DARKEN', 'MULTIPLY', 'COLORBURN', 'LINEARBURN', 'DARKERCOLOR', 'LIGHTEN', 'SCREEN', 'COLORDODGE', 'LINEARDODGE', 'LIGHTERCOLOR', 'OVERLAY', 'SOFTLIGHT', 'HARDLIGHT', 'VIVIDLIGHT', 'LINEARLIGHT', 'PINLIGHT', 'HARDMIX', 'DIFFERENCE', 'EXCLUSION', 'SUBTRACT', 'DIVIDE', 'HUE', 'SATURATION', 'COLOR', 'LUMINOSITY', 'PASSTHROUGH'] } }, ['document_id', 'layer_id']);
  command('photoshop_transform_layer_by_id', 'Scale, rotate and position a specific layer. Scale is percent about center; position is absolute visible-bounds top-left in pixels, applied after scale/rotation. Keeps text and Smart Objects editable.', 'transform', { ...layer, scale_percent: tuple(2, n(0.01, 10000)), rotation_deg: n(-3600, 3600), position_px: tuple(2), translate_px: tuple(2) }, ['document_id', 'layer_id']);
  command('photoshop_create_layer_group', 'Create a named layer group and move the supplied IDs into it. Input order is top to bottom. Validates every ID first; failure rolls back.', 'group', { ...doc, name: str, layer_ids: { type: 'array', minItems: 1, maxItems: 500, uniqueItems: true, items: idSchema } }, ['document_id', 'name', 'layer_ids']);
  command('photoshop_move_layer_by_id', 'Move a layer before, after, or inside another layer/group, using IDs. Inside requires a group. Photoshop rejects cycles; failure rolls back.', 'move_layer', { ...layer, destination_layer_id: idSchema, placement: { type: 'string', enum: ['PLACEBEFORE', 'PLACEAFTER', 'INSIDE'] } }, ['document_id', 'layer_id', 'destination_layer_id', 'placement']);
  // Duplication creates another document and cannot be described as history-rollback atomic.
  add('photoshop_duplicate_document', 'Create a separate layered working copy without touching the source document. Returns the new document and layer IDs.', { ...doc, name: str }, ['document_id', 'name'], false, async args => jsonResult(await execute({ ...args, command: 'duplicate_document' }, false)));
  command('photoshop_create_text_advanced', 'Create editable point or paragraph text with exact PostScript font, point size, color, baseline/box position, tracking, leading and alignment. Missing fonts return an error and roll back.', 'text_create', { ...doc, ...textFields }, ['document_id', 'text', 'font', 'size_pt', 'position_px']);
  command('photoshop_edit_text_advanced', 'Edit content and typography on a specific text-layer ID while retaining editability. Position uses the Photoshop text baseline for point text or box origin for paragraph text.', 'text_edit', { ...layer, ...textFields }, ['document_id', 'layer_id']);
  command('photoshop_select_polygon', 'Make a precise polygon selection in document pixel coordinates; supports adding/subtracting/intersecting, feather and antialiasing.', 'polygon', { ...doc, ...selection, points: { type: 'array', minItems: 3, maxItems: 2000, items: tuple(2) } }, ['document_id', 'points']);
  const pathPoint = { type: 'object', additionalProperties: false, required: ['anchor'], properties: { anchor: tuple(2), left: tuple(2), right: tuple(2), smooth: bool } };
  command('photoshop_create_bezier_path', 'Create an editable named native Bezier path with explicit anchors and control handles. Coordinates are document pixels. Reusing a path name fails safely.', 'path_create', { ...doc, name: str, subpaths: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', additionalProperties: false, required: ['points'], properties: { closed: bool, points: { type: 'array', minItems: 2, maxItems: 2000, items: pathPoint } } } } }, ['document_id', 'name', 'subpaths']);
  command('photoshop_path_to_selection', 'Convert a named native path to a selection with controlled feather, antialiasing and combination mode.', 'path_selection', { ...doc, ...selection, name: str }, ['document_id', 'name']);
  command('photoshop_stroke_bezier_path', 'Stroke a native path with the current Photoshop brush, optionally simulated pressure. Creates a new named paint layer by default. Uses the existing brush size/preset; foreground color is restored afterwards.', 'path_stroke', { ...layer, path_name: str, name: str, color_rgb: color, new_layer: bool, simulate_pressure: bool }, ['document_id', 'layer_id', 'path_name']);
  command('photoshop_create_vector_shape', 'Create an editable native solid-color rectangle, rounded rectangle or ellipse with vector mask. bounds_px is [left,top,right,bottom].', 'shape', { ...doc, name: str, shape: { type: 'string', enum: ['rectangle', 'roundedRectangle', 'ellipse'] }, bounds_px: tuple(4), color_rgb: color, radius_px: n(0, 100000) }, ['document_id', 'name', 'shape', 'bounds_px', 'color_rgb'], false, validateBounds);
  command('photoshop_create_curves_adjustment', 'Create a named editable Curves adjustment layer with arbitrary composite/R/G/B control points. Each point is [input,output] in 0..255; inputs must strictly increase. Original pixels stay intact.', 'curves', { ...doc, name: str, channels: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'object', additionalProperties: false, required: ['channel', 'points'], properties: { channel: { type: 'string', enum: ['composite', 'red', 'green', 'blue'] }, points: { type: 'array', minItems: 2, maxItems: 14, items: tuple(2, n(0, 255)) } } } } }, ['document_id', 'name', 'channels'], false, args => {
    const channels = new Set();
    for (const c of args.channels) {
      if (channels.has(c.channel)) throw new Error('Duplicate curve channel');
      channels.add(c.channel);
      for (let i = 1; i < c.points.length; i++) if (c.points[i][0] <= c.points[i - 1][0]) throw new Error('Curve input coordinates must strictly increase');
    }
  });
  command('photoshop_set_mask_properties', 'Set an existing pixel mask density, feather, enabled and linked state by layer ID. Returns the native layer descriptor for readback. Does not apply or discard the mask.', 'mask_properties', { ...layer, density_percent: n(0, 100), feather_px: n(0, 1000), enabled: bool, linked: bool }, ['document_id', 'layer_id']);
  command('photoshop_target_layer_component', 'Explicitly target a layer pixel channel or its existing pixel mask before local painting, filling or mask edits. Uses stable IDs and leaves image pixels untouched.', 'target_component', { ...layer, component: { type: 'string', enum: ['pixels', 'mask'] } }, ['document_id', 'layer_id', 'component'], true);
  command('photoshop_apply_smart_filter', 'Apply native Gaussian Blur, High Pass, Unsharp Mask or Motion Blur as an editable Smart Filter. Duplicates the source by default and converts the copy to a Smart Object. Does not rasterize text or existing Smart Objects. Returns native descriptor evidence.', 'smart_filter', { ...layer, filter: { type: 'string', enum: ['gaussianBlur', 'highPass', 'unsharpMask', 'motionBlur'] }, duplicate_source: { type: 'boolean', default: true }, name: str, radius_px: n(0.1, 1000), amount_percent: n(0, 500), threshold: { type: 'integer', minimum: 0, maximum: 255 }, angle_deg: n(-360, 360), distance_px: n(1, 1000) }, ['document_id', 'layer_id', 'filter'], false, args => {
    if (['gaussianBlur', 'highPass', 'unsharpMask'].includes(args.filter) && args.radius_px === undefined) throw new Error('radius_px is required for this filter');
    if (args.filter === 'unsharpMask' && args.amount_percent === undefined) throw new Error('amount_percent is required for Unsharp Mask');
    if (args.filter === 'motionBlur' && args.distance_px === undefined) throw new Error('distance_px is required for Motion Blur');
  });
  command('photoshop_create_frequency_separation', 'Build a source-preserving native frequency separation stack by layer ID. Uses subtract/scale 2/offset 128 in RGB 8-bit, and inverted low + add/scale 2/offset 0 in RGB 16-bit. Source remains editable; only duplicates are rasterized when necessary. This prepares tone/texture layers, not a finished skin retouch. Work on an opaque source or inspect transparency edges carefully.', 'frequency_separation', { ...layer, radius_px: n(0.1, 1000), name: str }, ['document_id', 'layer_id', 'radius_px']);
  command('photoshop_set_document_guides', 'Add exact horizontal/vertical pixel guides for layout. Existing guides are kept unless replace_existing is explicitly true.', 'guides', { ...doc, replace_existing: bool, guides: { type: 'array', maxItems: 500, items: { type: 'object', additionalProperties: false, required: ['direction', 'position_px'], properties: { direction: { type: 'string', enum: ['HORIZONTAL', 'VERTICAL'] }, position_px: { type: 'number' } } } } }, ['document_id', 'guides']);
  command('photoshop_execute_native_actions', 'Execute up to 100 native Photoshop Action Manager commands in one history step with typed JSON descriptors. On an ordinary command error, restore the starting history state and report rollback. File/document lifecycle commands must use dedicated tools. A timeout has unknown outcome and must be inspected before continuing.', 'actions', { ...doc, layer_id: idSchema, actions: { type: 'array', minItems: 1, maxItems: 100, items: action }, history_name: str }, ['document_id', 'actions'], false, args => validateActions(args.actions));
  add('photoshop_get_preview_region', 'Write a real PNG (alpha preserved) or JPEG preview of a document or pixel region and return image_path. Operates on a temporary duplicate, restores the source tab, and reports crop and scale. Read that file. Use a 1:1 region for edges, texture, and small type. PHOTOSHOP_MCP_IMAGE=inline also returns image bytes.', { ...doc, bounds_px: tuple(4), max_dimension_px: { type: 'integer', minimum: 32, maximum: 4096, default: 1600 }, format: { type: 'string', enum: ['PNG', 'JPEG'], default: 'PNG' }, quality: { type: 'integer', minimum: 1, maximum: 12, default: 10 } }, ['document_id'], true, async args => {
    validateBounds(args);
    await mkdir(path.join(RUNTIME, 'previews'), { recursive: true });
    const format = args.format || 'PNG';
    const file = path.join(RUNTIME, 'previews', `preview-${randomUUID()}${format === 'PNG' ? '.png' : '.jpg'}`);
    const outcome = await execute({ ...args, command: 'preview', path: file, format, max_dimension_px: args.max_dimension_px ?? 1600 });
    if (!outcome.ok) return jsonResult(outcome);
    const bytes = await readFile(file);
    if (bytes.length > 12 * 1024 * 1024) {
      await unlink(file).catch(() => {});
      throw new Error('Preview exceeds 12 MB; request a smaller region or JPEG');
    }
    const summary = { ok: true, image_path: file, bytes: bytes.length, mime_type: format === 'PNG' ? 'image/png' : 'image/jpeg', ...(outcome.result || {}) };
    const content = [{ type: 'text', text: JSON.stringify(summary, null, 2) }];
    if (process.env.PHOTOSHOP_MCP_IMAGE === 'inline') content.unshift({ type: 'image', data: bytes.toString('base64'), mimeType: summary.mime_type });
    return { content };
  });
  add('photoshop_export_verified', 'Write a verified PSD/PNG/JPEG/TIFF copy without changing the source document. PSD keeps editable layers and original depth/profile; image exports can convert only the duplicate to sRGB. Uses staging, validates file signature and byte count, computes SHA-256, and refuses overwrite by default.', { ...doc, path: str, format: { type: 'string', enum: ['PSD', 'PNG', 'JPEG', 'TIFF'] }, overwrite: { type: 'boolean', default: false }, convert_to_srgb: { type: 'boolean', default: false }, quality: { type: 'integer', minimum: 1, maximum: 12, default: 10 } }, ['document_id', 'path', 'format'], false, async args => {
    if (args.format === 'PSD' && args.convert_to_srgb) throw new Error('Working PSD must retain its original profile/depth; export a separate image copy for sRGB');
    const prepared = await prepareOutput(args.path, args.format, args.overwrite === true);
    try {
      const outcome = await execute({ ...args, command: 'export', path: prepared.staging });
      if (!outcome.ok) return jsonResult(outcome);
      const verified = await commitOutput(prepared, args.format);
      return jsonResult({ ok: true, ...verified, ...outcome.result });
    } finally { await unlink(prepared.staging).catch(() => {}); }
  });
  command('photoshop_analyze_histogram', 'Measure a composite luminance histogram and black/white endpoint counts on a temporary flattened RGB 8-bit copy, optionally within a region. Source layers, mode and bit depth remain unchanged. Endpoint counts do not by themselves determine image quality.', 'analyze', { ...doc, bounds_px: tuple(4) }, ['document_id'], true, validateBounds);
  return { definitions, execute };
}

export function validateBounds(args) {
  if (args.bounds_px && (args.bounds_px[2] <= args.bounds_px[0] || args.bounds_px[3] <= args.bounds_px[1])) throw new Error('bounds_px must have right > left and bottom > top');
}
