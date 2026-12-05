#!/usr/bin/env node
import { mkdir, readFile, writeFile, unlink, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Ajv from 'ajv';
import { ROOT, RUNTIME, TEMP, VENDOR, PhotoshopLock, jsonResult, failure } from './common.mjs';
import { createProTools } from './tools.mjs';
import { createChannelTools } from './channel-tools.mjs';
import { uxpStatus, preparePluginConnection } from './uxp-client.mjs';
import { externalStatus } from './image-jobs.mjs';

await mkdir(TEMP, { recursive: true });
if (process.argv.includes('--self-test')) {
  const { spawn } = await import('node:child_process');
  const run = args => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: 'inherit', windowsHide: true });
    child.on('error', reject);
    child.on('exit', code => resolve(code ?? 1));
  });
  const tests = await run(['--test', path.join(ROOT, 'tests', 'unit.test.mjs'), path.join(ROOT, 'tests', 'channels.unit.test.mjs')]);
  if (tests !== 0) process.exit(tests);
  process.exit(await run([path.join(ROOT, 'scripts', 'scan-public.mjs')]));
}
process.env.ANALYTICS_DISABLED = '1';
process.env.PSMCP_UPDATE_CHECK = '0';
process.env.PHOTOSHOP_MCP_HOME = path.join(RUNTIME, 'upstream');
process.env.PHOTOSHOP_MCP_API = 'extendscript';
process.env.PHOTOSHOP_UXP_BRIDGE_PORT = '0';
process.env.LOG_LEVEL = '3';
process.env.TEMP = TEMP;
process.env.TMP = TEMP;
process.env.PHOTOSHOP_PATH ||= 'C:\\Program Files\\Adobe\\Adobe Photoshop 2026\\Photoshop.exe';

const upstream = relative => import(pathToFileURL(path.join(VENDOR, 'dist', relative)).href);
const [{ PhotoshopMCPServer }, { WindowsExecutor }, { resolveScriptTimeoutMs }] = await Promise.all([
  upstream('core/server.js'), upstream('platform/windows-executor.js'), upstream('platform/script-timeout.js')
]);
const uncertainPath = path.join(RUNTIME, 'execution-needs-inspection.json');
// The upstream queue rejects before its cscript process exits. The registry below
// serializes the whole tool, so await the bounded child process instead.
WindowsExecutor.prototype.execute = async function (script, timeout) {
  try { return await this.executeScript(script, resolveScriptTimeoutMs(timeout)); }
  catch (error) {
    if (/timeout|timed out|ETIMEDOUT/i.test(error.message)) {
      await writeFile(uncertainPath, JSON.stringify({ at: new Date().toISOString(), pid: process.pid, reason: error.message }));
    }
    throw error;
  }
};

const server = new PhotoshopMCPServer({ serverVersion: '1.7.38+grok.1.2.0' });
const connection = server.session.getConnection();
const { definitions, execute } = createProTools(connection);
for (const definition of definitions) server.toolRegistry.register(definition.tool.name, definition);
await preparePluginConnection();
const channels = createChannelTools(execute);
for (const definition of channels.definitions) server.toolRegistry.register(definition.tool.name, definition);
const outsidePsTools = new Set(channels.definitions.filter(x => x.outsidePs).map(x => x.tool.name));
// Route the legacy recipe name to the depth-aware, source-preserving implementation.
const fsRecipe = server.toolRegistry.get('photoshop_recipe_frequency_separation');
fsRecipe.tool.inputSchema.properties.document_id = { type: 'integer', minimum: 1 };
fsRecipe.tool.description = 'Prepare editable Low/High frequency layers without changing the source. RGB 8-bit and 16-bit use different reconstruction math. This is a retouching setup, not automatic blemish removal. For exact layer targeting prefer photoshop_create_frequency_separation.';
fsRecipe.handler = async args => {
  const inspection = await execute({ command: 'inspect', document_id: args.document_id });
  if (!inspection.ok) return jsonResult(inspection);
  return jsonResult(await execute({ command: 'frequency_separation', document_id: args.document_id, layer_id: inspection.result.active_layer_id, radius_px: args.radius_px ?? 6 }, true, 'Frequency Separation'));
};
const portraitRecipe = server.toolRegistry.get('photoshop_recipe_enhance_portrait');
portraitRecipe.tool.inputSchema.properties.document_id = { type: 'integer', minimum: 1 };
portraitRecipe.tool.inputSchema.properties.skin_smoothing.description = 'Legacy name: create editable frequency-separation layers. This does not automatically smooth skin.';
portraitRecipe.tool.description = 'Create source-preserving, depth-aware editable portrait layers and an optional tonal preset. This prepares a retouching workspace; it does not automatically remove blemishes or selectively smooth skin. Optional neural skin calls the actual companion plugin first and stops on failure. It requires a separately verified Neural Filter.';
portraitRecipe.handler = async args => {
  if (args.use_neural_skin === true) {
    const response = await channels.definitions.find(x => x.tool.name === 'photoshop_neural_filter').handler({ document_id: args.document_id, filter: 'skin_smoothing', smoothness: { low: 30, medium: 50, high: 70 }[args.intensity || 'medium'], blur: { low: 25, medium: 40, high: 60 }[args.intensity || 'medium'], duplicate_source: true });
    if (response.isError) return response;
  }
  const inspection = await execute({ command: 'inspect', document_id: args.document_id });
  if (!inspection.ok) return jsonResult(inspection);
  return jsonResult(await execute({ command: 'portrait_setup', document_id: args.document_id, layer_id: inspection.result.active_layer_id, radius_px: { low: 2, medium: 4, high: 7 }[args.intensity || 'medium'], skin_smoothing: args.skin_smoothing !== false }, true, 'Portrait editable setup'));
};
const dbRecipe = server.toolRegistry.get('photoshop_recipe_dodge_burn');
dbRecipe.tool.inputSchema.properties.document_id = { type: 'integer', minimum: 1 };
dbRecipe.tool.description = 'Create a native neutral-gray Overlay/Soft Light dodge-and-burn paint layer in one undo step. Does not rasterize or unlock the active source, and preserves the current selection. This prepares a layer; actual light sculpting still requires local painting.';
dbRecipe.handler = async args => jsonResult(await execute({ ...args, command: 'dodge_burn_setup' }, true, 'Dodge and Burn setup'));

// Preserve old tool names while replacing misleading runtime/capability reports.
server.toolRegistry.register('photoshop_ping', {
  tool: { name: 'photoshop_ping', description: 'Execute a read-only round trip in the actual Photoshop scripting engine and return its real version/path. Installation detection alone is insufficient.', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } },
  handler: async () => jsonResult({ ...(await execute({ command: 'runtime' })), bridge: '@alisaitteke/photoshop-mcp', upstream_version: '1.7.38', local_extension: '1.2.0' })
});
server.toolRegistry.register('photoshop_get_version', {
  ...server.toolRegistry.get('photoshop_get_version'), handler: async () => jsonResult(await execute({ command: 'runtime' }))
});
server.toolRegistry.register('photoshop_get_capabilities', {
  ...server.toolRegistry.get('photoshop_get_capabilities'),
  handler: async () => {
    const runtime = await execute({ command: 'runtime' });
    if (!runtime.ok) return jsonResult(runtime);
    const major = Number.parseInt(runtime.result.version, 10);
    const [uxp, external, neural] = await Promise.all([uxpStatus(), externalStatus(), channels.neuralRecords()]);
    return jsonResult({ ok: true, runtime: runtime.result, transport: 'Windows COM / ExtendScript + companion UXP', features: {
      stable_layer_ids: true, recursive_inspection: true, native_action_descriptors: true, reversible_action_batches: true,
      region_preview: true, editable_vector_shapes: true, custom_curves: true, verified_export: true,
      select_subject_v2: major >= 23, generative_fill: major >= 25, generative_remove: major >= 25,
      generative_expand: major >= 25, generative_upscale: major >= 27, sky_replacement_native: major >= 25,
      uxp_plugin_api: major >= 23, uxp_bridge_reachable: uxp.plugin_connected, neural_filter_interface: uxp.plugin_connected,
      neural_filters: uxp.plugin_connected && Object.values(neural).some(x => x.state === 'verified'), execute_as_modal_timeout: uxp.plugin_connected,
      external_image_adapter_configured: external.configured, builtin_image_roundtrip_interface: true
    }, evidence: {
      native_features: 'Local extension endpoints. A successful tool call still needs document and pixel readback.',
      adobe_ai: 'Version eligibility only. Adobe login, credits, region, downloads, and command execution are separate facts.',
      uxp: 'Plugin status requires authenticated heartbeats. Each Neural Filter is recorded separately after real execution.',
      image_editing: 'The chat image tool is orchestrated by the assistant. An external command runs only when the user configured absolute paths outside this repository. No credential is stored here.'
    } });
  }
});

// Existing save APIs gain a no-overwrite guard and machine-readable readback.
for (const name of ['photoshop_save_document', 'photoshop_export_as']) {
  const definition = server.toolRegistry.get(name);
  definition.tool.inputSchema.properties.overwrite = { type: 'boolean', default: false, description: 'Explicit permission to replace an existing destination file. Default false.' };
  definition.tool.description += '\nLocal protection: overwrite is refused by default. Prefer photoshop_export_verified for staged writes, signatures and SHA-256.';
  const original = definition.handler;
  definition.handler = async args => {
    if (typeof args.path !== 'string' || !path.isAbsolute(args.path)) return failure('invalid_path', 'An absolute output path is required');
    if (!args.overwrite && await stat(args.path).catch(() => null)) return failure('file_exists', 'Destination exists; choose a new filename or explicitly set overwrite=true');
    return original(args);
  };
}

const auditPath = path.join(RUNTIME, 'calls.jsonl');
const ajv = new Ajv({ allErrors: true, strict: false, allowUnionTypes: true, validateFormats: false });
const validators = new Map();
for (const tool of server.toolRegistry.list()) validators.set(tool.name, ajv.compile(tool.inputSchema));
const lock = new PhotoshopLock();
const originalExecute = server.toolRegistry.execute.bind(server.toolRegistry);
const inspectionTools = new Set(['photoshop_get_state', 'photoshop_inspect_document', 'photoshop_list_documents', 'photoshop_ping', 'photoshop_get_version', 'photoshop_get_capabilities', 'photoshop_get_native_descriptor', 'photoshop_get_preview', 'photoshop_get_preview_region', 'photoshop_get_history', 'photoshop_get_layers', 'photoshop_get_document_info', 'photoshop_list_fonts', 'photoshop_analyze_histogram']);
server.toolRegistry.execute = async (name, args = {}) => {
  const validate = validators.get(name);
  if (!validate) return failure('tool_not_found', `Unknown tool: ${name}`);
  if (!validate(args)) return failure('invalid_arguments', 'Arguments do not match the tool schema', { errors: validate.errors });
  const started = Date.now();
  try {
    if (outsidePsTools.has(name)) return await originalExecute(name, args);
    return await lock.run(async () => {
      const uncertain = await stat(uncertainPath).catch(() => null);
      if (uncertain && !inspectionTools.has(name)) return failure('execution_needs_inspection', 'A previous Photoshop script timed out with unknown outcome. Call photoshop_get_state or photoshop_inspect_document successfully before making another edit. Do not replay the timed-out action.');
      if (!connection.getPhotoshopInfo()) await connection.getVersion();
      let result = await originalExecute(name, args);
      if (result.isError && await stat(uncertainPath).catch(() => null)) {
        result = failure('execution_outcome_unknown', 'Photoshop script timed out. It may still be running or may have partially completed. Inspect state before any further edit; do not replay the action.', { suggested_next_tool: 'photoshop_get_state' });
      }
      if (!result.isError && ['photoshop_get_state', 'photoshop_inspect_document'].includes(name)) await unlink(uncertainPath).catch(() => {});
      // No script bodies, image content, filenames, document text or tool arguments in logs.
      await import('node:fs/promises').then(fs => fs.appendFile(auditPath, JSON.stringify({ at: new Date().toISOString(), tool: name, ok: !result.isError, duration_ms: Date.now() - started }) + '\n'));
      return result;
    });
  } catch (error) { return failure(/photoshop_busy/.test(error.message) ? 'photoshop_busy' : 'local_bridge_error', error.message); }
};

server.server._instructions = `Adobe Photoshop 2026 through photoshop-mcp-2026, built on @alisaitteke/photoshop-mcp. Ping once, read state, and pin real document_id and layer IDs. Coordinates are pixels; font sizes are points. Prefer editable adjustments, masks, type, and Smart Objects, and preserve original layers. Read preview image_path files, including 1:1 crops, then use export_verified. A recipe that prepares retouch layers is not finished retouching. get_ai_channels reports an authenticated UXP heartbeat and per-filter results. prepare_ai_edit exports a snapshot and mask without generating an image. provider=chat_builtin: read input_path, edit that file with the image tool available in this chat, inspect the result, then ai_import_result. provider=external only when the user configured it: ai_start_external once, poll ai_job_status, inspect, then import. Never switch providers or replay an ambiguous request. Imports reject changed source pixels, keep original layers, and restore the region mask. After a timeout, inspect state before another edit. This server stores no API keys.`;

console.error(`photoshop-mcp-2026 state: ${RUNTIME}`);
await server.start();
async function shutdown() {
  await server.stop().catch(() => {});
  const { shutdownUxpBridgeServer } = await upstream('platform/uxp-bridge-server.js');
  await shutdownUxpBridgeServer().catch(() => {});
  process.exit(0);
}
process.stdin.on('end', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
