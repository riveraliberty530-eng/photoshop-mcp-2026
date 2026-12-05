import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ROOT, RUNTIME } from '../src/common.mjs';
import { connect, body } from './client.mjs';

const python = process.env.PHOTOSHOP_MCP_PYTHON || 'python';
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const output = path.resolve(process.env.PSMCP_TEST_OUTPUT || path.join(RUNTIME, 'acceptance', runId));
await mkdir(output, { recursive: true });
const session = await connect();
const created = new Set();
const checks = [];
const startedAt = new Date().toISOString();
async function check(name, fn) {
  const started = Date.now();
  try { const evidence = await fn(); checks.push({ name, ok: true, duration_ms: Date.now() - started, evidence }); console.log('PASS ' + name); return evidence; }
  catch (error) { checks.push({ name, ok: false, duration_ms: Date.now() - started, error: error.message }); console.log('FAIL ' + name + ': ' + error.message); throw error; }
}
const call = session.call;
const result = async (name, args = {}) => {
  const value = body(await call(name, args));
  assert.notEqual(value.ok, false, JSON.stringify(value));
  return value.result ?? value;
};
async function state() { return body(await call('photoshop_get_state', { document_id: null })); }
const script = (document_id, code) => call('photoshop_execute_script', { document_id, code });
function flatten(layers) { return layers.flatMap(l => [l, ...(l.children ? flatten(l.children) : [])]); }
const layerRef = id => ({ $type: 'reference', items: [{ form: 'identifier', class: 'layer', value: id }] });
let originalDocuments, documentId, secondId, fixture, mainShape, ellipse, textLayer, curveLayer, maskLayer, group;
let suiteError;
try {
  const catalog = await session.client.listTools();
  await writeFile(path.join(output, 'tools.json'), JSON.stringify(catalog, null, 2));
  await check('MCP initialization and real Photoshop engine round trip', async () => {
    const ping = body(await call('photoshop_ping'));
    assert.equal(ping.ok, true); assert.match(ping.result.version, /^27\./);
    assert.equal(catalog.tools.length, 162);
    return { tools: catalog.tools.length, photoshop: ping.result };
  });
  await check('Capabilities do not claim a nonexistent UXP plugin', async () => {
    const cap = body(await call('photoshop_get_capabilities'));
    assert.equal(cap.features.uxp_bridge_reachable, false); assert.equal(cap.features.neural_filters, false);
    await writeFile(path.join(output, 'capabilities.json'), JSON.stringify(cap, null, 2));
    return { uxp: false, neural_filters: false, ai_status: 'version eligible; not executed' };
  });
  originalDocuments = (await state()).documents || [];
  await call('photoshop_create_document', { width: 960, height: 640, resolution: 144, colorMode: 'RGB' });
  documentId = (await state()).document.id; created.add(documentId);
  await script(documentId, `var d=app.activeDocument; d.activeLayer.name='底色'; var c=new SolidColor();c.rgb.red=19;c.rgb.green=30;c.rgb.blue=48;d.selection.selectAll();d.selection.fill(c);d.selection.deselect();var a=d.artLayers.add();a.name='重复图层';d.selection.select([[30,30],[110,30],[110,100],[30,100]]);c.rgb.red=220;c.rgb.green=160;c.rgb.blue=70;d.selection.fill(c);d.selection.deselect();var b=a.duplicate();b.name='重复图层';b.translate(120,0);return {ok:true};`);
  fixture = await result('photoshop_inspect_document', { document_id: documentId });
  const duplicatedNames = fixture.layers.filter(x => x.name === '重复图层');
  assert.equal(duplicatedNames.length, 2);
  await check('Recursive inspection returns stable IDs and real color/profile metadata', async () => {
    assert.notEqual(duplicatedNames[0].id, duplicatedNames[1].id);
    assert.equal(fixture.width_px, 960); assert.equal(fixture.resolution_ppi, 144);
    return { duplicate_layer_ids: duplicatedNames.map(x => x.id), profile: fixture.color_profile, bit_depth: fixture.bit_depth };
  });
  await check('ID targeting edits exactly one identically named layer', async () => {
    await result('photoshop_select_layer_by_id', { document_id: documentId, layer_id: duplicatedNames[1].id });
    await result('photoshop_set_layer_properties_by_id', { document_id: documentId, layer_id: duplicatedNames[0].id, name: 'ID定位验证', opacity: 65, visible: false });
    const layers = (await result('photoshop_inspect_document', { document_id: documentId })).layers;
    assert.equal(layers.find(x => x.id === duplicatedNames[1].id).name, '重复图层');
    // Photoshop stores opacity in 8-bit steps (65% reads back as 65.098%).
    assert(Math.abs(layers.find(x => x.id === duplicatedNames[0].id).opacity - 65) < 0.2);
    await result('photoshop_set_layer_properties_by_id', { document_id: documentId, layer_id: duplicatedNames[1].id, visible: false });
    await result('photoshop_select_layer_by_id', { document_id: documentId, layer_id: duplicatedNames[1].id });
    const hidden = await result('photoshop_inspect_document', { document_id: documentId });
    assert.equal(hidden.layers.find(x => x.id === duplicatedNames[1].id).visible, false);
    return { edited_id: duplicatedNames[0].id, preserved_id: duplicatedNames[1].id };
  });
  await check('Native editable rectangle and ellipse shapes', async () => {
    mainShape = await result('photoshop_create_vector_shape', { document_id: documentId, name: '金色信息面板', shape: 'roundedRectangle', bounds_px: [70, 178, 565, 500], color_rgb: [232, 195, 129], radius_px: 28 });
    ellipse = await result('photoshop_create_vector_shape', { document_id: documentId, name: '珊瑚色圆形', shape: 'ellipse', bounds_px: [600, 170, 880, 450], color_rgb: [209, 102, 77] });
    assert.equal(mainShape.has_vector_mask, true); assert.equal(ellipse.has_vector_mask, true);
    return { rectangle: mainShape.id, ellipse: ellipse.id, vector_masks: true };
  });
  await check('Non-destructive ID transform and exact pixel placement', async () => {
    const transformed = await result('photoshop_transform_layer_by_id', { document_id: documentId, layer_id: ellipse.id, scale_percent: [90, 90], position_px: [610, 190] });
    assert(Math.abs(transformed.bounds_px[0] - 610) <= 1); assert(Math.abs(transformed.bounds_px[1] - 190) <= 1);
    assert.equal(transformed.has_vector_mask, true);
    return transformed.bounds_px;
  });
  const fontsResponse = await call('photoshop_list_fonts', { document_id: documentId });
  await writeFile(path.join(output, 'fonts-response.txt'), fontsResponse.content.filter(x => x.type === 'text').map(x => x.text).join('\n'));
  // The Microsoft YaHei PostScript name is read from Photoshop, not guessed.
  await script(documentId, `var found='';for(var i=0;i<app.fonts.length;i++){if(app.fonts[i].postScriptName==='MicrosoftYaHei-Bold'){found=app.fonts[i].postScriptName;break;}}if(!found)throw new Error('Test requires installed MicrosoftYaHei-Bold');return found;`);
  await check('Chinese editable type, exact typography and font validation', async () => {
    textLayer = await result('photoshop_create_text_advanced', { document_id: documentId, text: '图层 · 光影 · 细节', name: '中文标题', font: 'MicrosoftYaHei-Bold', size_pt: 19, position_px: [74, 112], color_rgb: [244, 237, 219], tracking: 30 });
    const edited = await result('photoshop_edit_text_advanced', { document_id: documentId, layer_id: textLayer.id, text: '图层 · 光影 · 细节', leading_pt: 23 });
    assert.equal(edited.text.contents, '图层 · 光影 · 细节'); assert.equal(edited.text.font, 'MicrosoftYaHei-Bold');
    assert(Math.abs(edited.text.size_pt - 19) < 0.02);
    return edited.text;
  });
  await result('photoshop_create_text_advanced', { document_id: documentId, text: '可编辑结构\n精确控制每一个层次', name: '正文排版', font: 'MicrosoftYaHei-Bold', size_pt: 13, position_px: [108, 238], box_px: [400, 160], color_rgb: [27, 42, 59], leading_pt: 21 });
  await result('photoshop_create_text_advanced', { document_id: documentId, text: 'PS 2026\nINTERFACE TEST', name: '功能验证标签', font: 'MicrosoftYaHei-Bold', size_pt: 9, position_px: [622, 498], color_rgb: [232, 195, 129], leading_pt: 16, tracking: 40 });
  await check('Missing-font failure rolls back the newly created text layer', async () => {
    const before = await result('photoshop_inspect_document', { document_id: documentId });
    const failed = await call('photoshop_create_text_advanced', { document_id: documentId, text: 'bad', font: 'NONEXISTENT-PSMCP-FONT', size_pt: 10, position_px: [1, 1] }, true);
    assert.equal(failed.isError, true); assert.equal(body(failed).rolled_back, true);
    const after = await result('photoshop_inspect_document', { document_id: documentId });
    assert.equal(flatten(after.layers).length, flatten(before.layers).length);
    return { rollback: true, layer_count: flatten(after.layers).length };
  });
  await check('Bezier paths, polygon selection and path-to-selection', async () => {
    await result('photoshop_select_polygon', { document_id: documentId, points: [[630, 230], [810, 230], [810, 350], [630, 350]], feather_px: 0 });
    const path = await result('photoshop_create_bezier_path', { document_id: documentId, name: '精确曲线路径', subpaths: [{ closed: false, points: [{ anchor: [105, 455], right: [190, 390], smooth: true }, { anchor: [460, 445], left: [340, 515], smooth: true }] }] });
    await result('photoshop_create_bezier_path', { document_id: documentId, name: '蒙版轮廓', subpaths: [{ closed: true, points: [{ anchor: [610, 190] }, { anchor: [862, 190] }, { anchor: [862, 442] }, { anchor: [610, 442] }] }] });
    const selected = await result('photoshop_path_to_selection', { document_id: documentId, name: '蒙版轮廓' });
    assert.deepEqual(selected.selection_bounds_px, [610, 190, 862, 442]);
    return path;
  });
  await check('Native brush path stroke creates an independent paint layer', async () => {
    const stroke = await result('photoshop_stroke_bezier_path', { document_id: documentId, layer_id: mainShape.id, path_name: '精确曲线路径', name: '描边验证（隐藏）', color_rgb: [255, 255, 255], new_layer: true });
    assert.notEqual(stroke.id, mainShape.id);
    await result('photoshop_set_layer_properties_by_id', { document_id: documentId, layer_id: stroke.id, visible: false });
    return { new_layer_id: stroke.id, source_layer_id: mainShape.id };
  });
  await check('Pixel-mask density, feather and link state persist in native descriptors', async () => {
    maskLayer = ellipse;
    await result('photoshop_select_layer_by_id', { document_id: documentId, layer_id: maskLayer.id });
    await call('photoshop_create_layer_mask', { document_id: documentId });
    const descriptor = await result('photoshop_set_mask_properties', { document_id: documentId, layer_id: maskLayer.id, density_percent: 90, feather_px: 1.5, linked: true, enabled: true });
    assert.equal(descriptor.hasUserMask, true);
    assert.equal(descriptor.userMaskEnabled, true);
    assert(descriptor.userMaskFeather !== undefined);
    await result('photoshop_target_layer_component', { document_id: documentId, layer_id: maskLayer.id, component: 'mask' });
    await result('photoshop_target_layer_component', { document_id: documentId, layer_id: maskLayer.id, component: 'pixels' });
    await call('photoshop_deselect', { document_id: documentId });
    return { has_mask: descriptor.hasUserMask, density: descriptor.userMaskDensity, feather: descriptor.userMaskFeather };
  });
  await check('Arbitrary RGB curves remain an editable adjustment layer', async () => {
    curveLayer = await result('photoshop_create_curves_adjustment', { document_id: documentId, name: '可编辑曲线', channels: [{ channel: 'composite', points: [[0, 0], [64, 59], [128, 135], [192, 201], [255, 255]] }] });
    assert.match(curveLayer.kind, /CURVES/);
    const descriptor = await result('photoshop_get_native_descriptor', { document_id: documentId, target: 'layer', layer_id: curveLayer.id });
    assert(descriptor.adjustment);
    await writeFile(path.join(output, 'curves-native-descriptor.json'), JSON.stringify(descriptor, null, 2));
    return { layer_id: curveLayer.id, kind: curveLayer.kind };
  });
  await check('Editable Smart Filter preserves the original source layer', async () => {
    const filtered = await result('photoshop_apply_smart_filter', { document_id: documentId, layer_id: duplicatedNames[1].id, filter: 'gaussianBlur', radius_px: 2, duplicate_source: true, name: '智能滤镜验证（隐藏）' });
    assert.notEqual(filtered.filtered_layer.id, duplicatedNames[1].id);
    assert.match(filtered.filtered_layer.kind, /SMARTOBJECT/);
    assert.equal(filtered.filtered_layer.smart_filter_count, 1);
    const nativeFilters = filtered.native_descriptor.smartObjectMore.value.filterFX.value.filterFXList;
    assert.equal(nativeFilters[0].value.filter.class, 'gaussianBlur');
    await result('photoshop_set_layer_properties_by_id', { document_id: documentId, layer_id: filtered.filtered_layer.id, visible: false });
    const all = flatten((await result('photoshop_inspect_document', { document_id: documentId })).layers);
    assert.match(all.find(l => l.id === duplicatedNames[1].id).kind, /NORMAL/);
    for (const filterArgs of [{ filter: 'highPass', radius_px: 2 }, { filter: 'unsharpMask', radius_px: 1, amount_percent: 70, threshold: 2 }, { filter: 'motionBlur', distance_px: 4, angle_deg: 30 }]) {
      const extra = await result('photoshop_apply_smart_filter', { document_id: documentId, layer_id: duplicatedNames[1].id, ...filterArgs, name: '智能滤镜验证（隐藏）' });
      assert.match(extra.filtered_layer.kind, /SMARTOBJECT/);
      assert.equal(extra.filtered_layer.smart_filter_count, 1);
      assert.equal(extra.native_descriptor.smartObjectMore.value.filterFX.value.filterFXList[0].value.filter.class, filterArgs.filter);
      await result('photoshop_set_layer_properties_by_id', { document_id: documentId, layer_id: extra.filtered_layer.id, visible: false });
    }
    return { source_preserved: true, smart_object: filtered.filtered_layer.id, has_smart_filter: true, verified_filter_types: ['gaussianBlur', 'highPass', 'unsharpMask', 'motionBlur'] };
  });
  await check('Groups and layer ordering use IDs and preserve nested structure', async () => {
    group = await result('photoshop_create_layer_group', { document_id: documentId, name: '验证层（隐藏）', layer_ids: duplicatedNames.map(x => x.id) });
    assert.deepEqual(group.children.map(x => x.id), duplicatedNames.map(x => x.id));
    await result('photoshop_move_layer_by_id', { document_id: documentId, layer_id: duplicatedNames[0].id, destination_layer_id: group.id, placement: 'PLACEBEFORE' });
    await result('photoshop_move_layer_by_id', { document_id: documentId, layer_id: duplicatedNames[0].id, destination_layer_id: group.id, placement: 'INSIDE' });
    return { group_id: group.id, children: group.children.map(x => x.id) };
  });
  await check('Guide positioning reads back exact pixel coordinates', async () => {
    const info = await result('photoshop_set_document_guides', { document_id: documentId, guides: [{ direction: 'VERTICAL', position_px: 70 }, { direction: 'HORIZONTAL', position_px: 178 }] });
    assert.equal(info.guides.length, 2);
    assert(info.guides.some(g => g.position_px === 70));
    return info.guides;
  });
  await check('Native action failure restores all preceding edits in the batch', async () => {
    const target = duplicatedNames[1].id;
    const before = flatten((await result('photoshop_inspect_document', { document_id: documentId })).layers).find(x => x.id === target).name;
    const failed = await call('photoshop_execute_native_actions', { document_id: documentId, history_name: '回退验证', actions: [{ event: 'set', descriptor: { null: layerRef(target), to: { _obj: 'layer', name: '必须回退的名字' } } }, { event: 'PSMCP_NONEXISTENT_EVENT' }] }, true);
    assert.equal(failed.isError, true); assert.equal(body(failed).rolled_back, true);
    const after = flatten((await result('photoshop_inspect_document', { document_id: documentId })).layers).find(x => x.id === target).name;
    assert.equal(after, before);
    return { rolled_back: true, name: after };
  });
  await check('Successful native action batch produces exactly one undo step', async () => {
    const target = duplicatedNames[1].id;
    // Photoshop rejects native opacity actions on hidden layers. Revealing is
    // explicit here; the generic action bridge must not reveal them silently.
    await result('photoshop_set_layer_properties_by_id', { document_id: documentId, layer_id: target, visible: true });
    await result('photoshop_execute_native_actions', { document_id: documentId, layer_id: target, history_name: '单步撤销验证', actions: [{ event: 'set', descriptor: { null: layerRef(target), to: { _obj: 'layer', name: '单步测试名字' } } }, { event: 'set', descriptor: { null: layerRef(target), to: { _obj: 'layer', opacity: { $type: 'unit', unit: 'percentUnit', value: 35 } } } }] });
    await call('photoshop_undo', { document_id: documentId, steps: 1 });
    const current = flatten((await result('photoshop_inspect_document', { document_id: documentId })).layers).find(x => x.id === target);
    assert.equal(current.name, '重复图层'); assert.equal(current.opacity, 100);
    await result('photoshop_set_layer_properties_by_id', { document_id: documentId, layer_id: target, visible: false });
    return { one_undo_restored_name_and_opacity: true };
  });
  await check('Stale document ID is rejected before modification', async () => {
    const failed = await call('photoshop_set_layer_properties_by_id', { document_id: 2147483647, layer_id: mainShape.id, name: 'MUST NOT APPLY' }, true);
    assert.equal(failed.isError, true);
    assert.match(body(failed).message, /document_not_found/);
    return { rejected: true };
  });
  await check('Document pinning remains correct after the active tab changes', async () => {
    const duplicated = await result('photoshop_duplicate_document', { document_id: documentId, name: '__PSMCP_ACCEPTANCE_SECOND__' });
    secondId = duplicated.id; created.add(secondId);
    const secondTitle = flatten(duplicated.layers).find(x => x.name === '中文标题');
    await result('photoshop_set_layer_properties_by_id', { document_id: documentId, layer_id: textLayer.id, name: '中文标题·原文档' });
    const second = await result('photoshop_inspect_document', { document_id: secondId });
    assert.equal(flatten(second.layers).find(x => x.id === secondTitle.id).name, '中文标题');
    return { source_document_id: documentId, other_document_id: secondId };
  });
  await check('Whole-image and exact 1:1 region previews restore the source document', async () => {
    // Keep diagnostic paint/duplicate layers hidden in the delivered test artwork.
    await result('photoshop_set_layer_properties_by_id', { document_id: documentId, layer_id: group.id, visible: false });
    for (const [filename, args] of [['overview.png', { max_dimension_px: 1600 }], ['detail.png', { bounds_px: [70, 70, 570, 270], max_dimension_px: 1600 }]]) {
      const response = await call('photoshop_get_preview_region', { document_id: documentId, ...args });
      const image = response.content.find(x => x.type === 'image'); assert(image);
      await writeFile(path.join(output, filename), Buffer.from(image.data, 'base64'));
      const meta = body(response).result;
      if (filename === 'detail.png') { assert.equal(meta.width_px, 500); assert.equal(meta.height_px, 200); }
    }
    assert.equal((await state()).document.id, documentId);
    return { overview: path.join(output, 'overview.png'), detail: path.join(output, 'detail.png'), detail_dimensions: [500, 200] };
  });
  await check('Histogram is measured without altering source layers or depth', async () => {
    const before = await result('photoshop_inspect_document', { document_id: documentId });
    const histogram = await result('photoshop_analyze_histogram', { document_id: documentId });
    assert.equal(histogram.histogram.length, 256); assert.equal(histogram.counted_pixels, 960 * 640);
    const after = await result('photoshop_inspect_document', { document_id: documentId });
    assert.equal(after.bit_depth, before.bit_depth); assert.equal(after.layers.length, before.layers.length);
    await writeFile(path.join(output, 'histogram.json'), JSON.stringify(histogram, null, 2));
    return { counted_pixels: histogram.counted_pixels, source_layers_preserved: true };
  });
  const psdPath = path.join(output, '接口验收示例.psd');
  await check('Verified PSD, PNG, JPEG and TIFF export; file signatures and SHA-256', async () => {
    const artifacts = [];
    for (const [format, filename] of [['PSD', '接口验收示例.psd'], ['PNG', '接口验收示例.png'], ['JPEG', '接口验收示例.jpg'], ['TIFF', '接口验收示例.tif']]) {
      const exported = await result('photoshop_export_verified', { document_id: documentId, format, path: path.join(output, filename), convert_to_srgb: format !== 'PSD' });
      assert.equal(exported.signature_verified, true); assert.equal(exported.sha256.length, 64); assert((await stat(exported.path)).size > 100);
      artifacts.push(exported);
    }
    await writeFile(path.join(output, 'export-verification.json'), JSON.stringify(artifacts, null, 2));
    return artifacts.map(x => ({ path: x.path, bytes: x.bytes, sha256: x.sha256 }));
  });
  await check('Default overwrite protection leaves the existing PSD byte-for-byte intact', async () => {
    const before = await readFile(psdPath);
    const failed = await call('photoshop_export_verified', { document_id: documentId, format: 'PSD', path: psdPath }, true);
    assert.equal(failed.isError, true);
    assert((await readFile(psdPath)).equals(before));
    const legacyFailed = await call('photoshop_save_document', { document_id: documentId, path: psdPath, format: 'PSD' }, true);
    assert.equal(legacyFailed.isError, true);
    return { verified_and_legacy_refused: true };
  });
  await check('Saved PSD reopens with editable text, curves, vector masks and layer groups', async () => {
    await call('photoshop_open_image', { filePath: psdPath });
    const opened = (await state()).document.id; created.add(opened);
    const reopened = await result('photoshop_inspect_document', { document_id: opened });
    const all = flatten(reopened.layers);
    assert(all.some(x => x.text?.contents === '图层 · 光影 · 细节'));
    assert(all.some(x => /CURVES/.test(x.kind || '')));
    assert(all.filter(x => x.has_vector_mask).length >= 2);
    assert(all.some(x => x.type === 'LayerSet'));
    assert(all.some(x => x.has_pixel_mask));
    assert(all.filter(x => x.smart_filter_count >= 1).length >= 4);
    await writeFile(path.join(output, 'reopened-psd-state.json'), JSON.stringify(reopened, null, 2));
    return { reopened_document_id: opened, layers: all.length, editable_text: true, editable_curves: true, vector_shapes: true, pixel_mask: true };
  });
  await check('16-bit working data survives preview and sRGB image export', async () => {
    await call('photoshop_create_document', { width: 80, height: 60, colorMode: 'RGB', resolution: 72 });
    const id = (await state()).document.id; created.add(id);
    await script(id, "app.activeDocument.bitsPerChannel=BitsPerChannelType.SIXTEEN;return true;");
    const before = await result('photoshop_inspect_document', { document_id: id });
    const preview = await call('photoshop_get_preview_region', { document_id: id });
    assert((preview.content.find(x => x.type === 'text')?.text || '').includes('image_path'));
    await result('photoshop_export_verified', { document_id: id, path: path.join(output, '16bit-preview-copy.png'), format: 'PNG', convert_to_srgb: true });
    const after = await result('photoshop_inspect_document', { document_id: id });
    assert.match(before.bit_depth, /SIXTEEN/); assert.equal(after.bit_depth, before.bit_depth);
    return { source_bit_depth: after.bit_depth };
  });
  for (const depth of [8, 16]) {
    await check(`${depth}-bit frequency separation reconstructs the source pixels`, async () => {
      await call('photoshop_create_document', { width: 128, height: 96, colorMode: 'RGB', resolution: 72 });
      const id = (await state()).document.id; created.add(id);
      await script(id, `var d=app.activeDocument;var c=new SolidColor();c.rgb.red=110;c.rgb.green=145;c.rgb.blue=170;d.selection.selectAll();d.selection.fill(c);d.selection.deselect();d.selection.select([[25,20],[100,20],[100,70],[25,70]]);c.rgb.red=190;c.rgb.green=100;c.rgb.blue=65;d.selection.fill(c);d.selection.deselect();d.activeLayer.applyAddNoise(8,NoiseDistribution.GAUSSIAN,true);${depth === 16 ? 'd.bitsPerChannel=BitsPerChannelType.SIXTEEN;' : ''}return true;`);
      const source = await result('photoshop_inspect_document', { document_id: id });
      const beforePath = path.join(output, `frequency-${depth}-before.png`), afterPath = path.join(output, `frequency-${depth}-after.png`);
      await result('photoshop_export_verified', { document_id: id, path: beforePath, format: 'PNG', convert_to_srgb: true });
      const fs = await result('photoshop_create_frequency_separation', { document_id: id, layer_id: source.active_layer_id, radius_px: 5, name: `FS ${depth}bit` });
      assert.equal(fs.source_layer_id, source.active_layer_id);
      await result('photoshop_export_verified', { document_id: id, path: afterPath, format: 'PNG', convert_to_srgb: true });
      const { stdout } = await promisify(execFile)(python, [path.join(ROOT, 'tests', 'compare_images.py'), beforePath, afterPath], { windowsHide: true });
      const comparison = JSON.parse(stdout);
      assert(comparison.max_channel_difference <= 2, JSON.stringify(comparison));
      assert(comparison.mean_channel_difference < 0.8, JSON.stringify(comparison));
      const db = await result('photoshop_recipe_dodge_burn', { document_id: id, blend_mode: 'overlay' });
      assert.match(db.blend_mode, /OVERLAY/);
      const dbPath = path.join(output, `dodge-burn-${depth}-neutral.png`);
      await result('photoshop_export_verified', { document_id: id, path: dbPath, format: 'PNG', convert_to_srgb: true });
      const dbCompared = JSON.parse((await promisify(execFile)(python, [path.join(ROOT, 'tests', 'compare_images.py'), afterPath, dbPath], { windowsHide: true })).stdout);
      assert(dbCompared.max_channel_difference <= 1, JSON.stringify(dbCompared));
      return { method: fs.method, ...comparison };
    });
  }
} catch (error) { suiteError = error; }
finally {
  for (const id of [...created].reverse()) {
    try { await call('photoshop_close_document', { document_id: id, save: false }); } catch (e) { checks.push({ name: 'scratch cleanup ' + id, ok: false, error: e.message }); }
  }
  if (originalDocuments?.length) {
    const originalActive = originalDocuments.find(x => x.active || x.isActive);
    if (originalActive) await call('photoshop_set_active_document', { document_id: originalActive.id }).catch(() => {});
  }
  const final = await state().catch(() => ({}));
  const report = { started_at: startedAt, finished_at: new Date().toISOString(), output, ok: !suiteError && checks.every(x => x.ok), checks, original_document_ids: originalDocuments?.map(x => x.id) || [], final_documents: final.documents, untested: ['Adobe cloud generative operations and credit consumption', 'Neural Filters without companion UXP plugin', 'Liquify / Camera Raw interactive dialogs', 'Real portrait/product retouching quality without a supplied source and brief'], ...(suiteError ? { error: suiteError.message } : {}) };
  await writeFile(path.join(output, 'acceptance-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ok: report.ok, passed: checks.filter(x => x.ok).length, failed: checks.filter(x => !x.ok).length, report: path.join(output, 'acceptance-report.json') }));
  await session.close();
}
if (suiteError) { console.error(suiteError); process.exitCode = 1; }
