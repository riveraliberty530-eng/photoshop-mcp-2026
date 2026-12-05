import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { ROOT, RUNTIME, jsonResult, failure } from './common.mjs';
import { idSchema } from './tools.mjs';
import { uxpStatus, invokeUxp, preparePluginConnection } from './uxp-client.mjs';
import { jobDirectory, readJob, writeJob, jobLock, imageInfo, fileHash, startExternal, externalStatus } from './image-jobs.mjs';

const filters = ['skin_smoothing', 'harmonize', 'depth_blur', 'super_zoom', 'colorize'];
const recordPath = path.join(RUNTIME, 'neural-verification.json');
export function createChannelTools(execute) {
  const definitions = [];
  const add = (name, description, properties, required, readOnly, handler, outsidePs = false) => definitions.push({ tool: { name, description, inputSchema: { type: 'object', additionalProperties: false, properties, required }, annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly, openWorldHint: /external/.test(name) } }, handler, outsidePs });
  const doc = { document_id: idSchema };
  const bounds = { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 };
  async function neuralRecords() { return JSON.parse(await readFile(recordPath, 'utf8').catch(() => '{}')); }
  add('photoshop_get_ai_channels', 'Report the UXP plugin heartbeat, individually recorded Neural Filter outcomes, whether an external image command is configured, and the chat-tool workflow. Configuration is not execution verification. This tool never returns credentials.', {}, [], true, async () => {
    const [uxp, external, records] = await Promise.all([uxpStatus(), externalStatus(), neuralRecords()]);
    return jsonResult({ ok: true, uxp, neural_filters: filters.map(filter => ({ filter, ...(records[filter] || { state: 'unverified' }) })), external: { provider: 'external', ...external }, builtin_image_generation: { interface: 'assistant_orchestrated', session_availability: 'must_be_checked_by_the_current_chat', public_backend_api: false, workflow: 'prepare -> read input_path -> edit with the current chat image tool -> import_result' } });
  }, true);
  add('photoshop_uxp_ping', 'Execute a read-only round trip in the companion plugin, not merely an HTTP health check.', {}, [], true, async () => jsonResult(await invokeUxp('ping')), true);
  add('photoshop_uxp_state', 'Read Photoshop documents from the UXP runtime for cross-checking IDs with the existing COM connection.', {}, [], true, async () => jsonResult(await invokeUxp('state')), true);
  add('photoshop_uxp_batch_play', 'Execute native UXP ActionJSON commands in one modal/history scope with document pinning, ordinary-error rollback, and explicit Photoshop error detection. File lifecycle commands require dedicated tools.', { ...doc, layer_id: idSchema, actions: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', required: ['_obj'], additionalProperties: true } }, history_name: { type: 'string' } }, ['document_id', 'actions'], false, async args => {
    if (args.actions.some(x => ['open', 'close', 'save', 'quit', 'export', 'revert'].includes(x._obj))) return failure('unsupported_lifecycle_action', 'Use dedicated file/document tools');
    return jsonResult(await invokeUxp('batch_play', args));
  });
  add('photoshop_neural_filter', 'Apply one supported Neural Filter through the actual UXP companion plugin, on a duplicate layer by default. Photoshop login/model downloads/filter support may still prevent execution. Returns actual native failure and records each filter separately; no success is inferred from a connected plugin.', { ...doc, layer_id: idSchema, filter: { type: 'string', enum: filters }, smoothness: { type: 'number', minimum: 0, maximum: 100 }, blur: { type: 'number', minimum: 0, maximum: 100 }, duplicate_source: { type: 'boolean', default: true } }, ['document_id', 'filter'], false, async args => {
    const outcome = await invokeUxp('neural_filter', args, 120000);
    const records = await neuralRecords();
    records[args.filter] = { state: outcome.ok ? 'verified' : 'unavailable', checked_at: new Date().toISOString(), ...(outcome.ok ? {} : { code: outcome.code, message: outcome.message }) };
    await writeFile(recordPath, JSON.stringify(records, null, 2));
    return jsonResult(outcome);
  });
  add('photoshop_external_image_status', 'Check the optional external image command. It is unconfigured unless PHOTOSHOP_MCP_EXTERNAL_PYTHON and PHOTOSHOP_MCP_EXTERNAL_SCRIPT are absolute paths outside this repository. diagnose=true asks that command for status and does not generate an image. No credential is read or returned.', { diagnose: { type: 'boolean', default: false } }, [], true, async args => jsonResult({ ok: true, provider: 'external', ...(await externalStatus(args.diagnose === true)) }), true);
  add('photoshop_prepare_ai_edit', 'Export a pinned Photoshop document, layer, or selection for the current chat image tool or an optional external command. Records the source pixel hash, geometry, original selection mask, and prompt. This does not submit an image. Source pixels and layers are preserved. The MCP cannot call a chat-only image tool itself.', { ...doc, layer_id: idSchema, provider: { type: 'string', enum: ['external', 'chat_builtin'] }, scope: { type: 'string', enum: ['document', 'layer', 'selection'], default: 'document' }, bounds_px: bounds, context_padding_px: { type: 'integer', minimum: 0, maximum: 1024, default: 0 }, prompt: { type: 'string', minLength: 1, maxLength: 24000 } }, ['document_id', 'provider', 'prompt'], false, async args => {
    if (args.scope === 'layer' && !args.layer_id) return failure('layer_id_required', 'Read a layer ID from the current document');
    const id = randomUUID(), directory = jobDirectory(id); await mkdir(directory, { recursive: true });
    const request = { ...args, scope: args.scope || 'document', command: 'ai_prepare', path: path.join(directory, 'input.png'), mask_path: path.join(directory, 'selection-mask.png') };
    const prepared = await execute(request);
    if (!prepared.ok) return jsonResult(prepared);
    const info = await imageInfo(request.path);
    const job = { id, state: 'prepared', provider: args.provider, prompt: args.prompt, created_at: new Date().toISOString(), input_path: request.path, input_info: info, mask_path: prepared.result.mask_path, mask_sha256: prepared.result.mask_path ? await fileHash(prepared.result.mask_path) : null, source: prepared.result, request_count: 0 };
    await writeJob(job);
    return jsonResult({ ok: true, job_id: id, state: job.state, input_path: job.input_path, mask_path: job.mask_path, source: job.source, prompt: job.prompt, next: args.provider === 'external' ? { tool: 'photoshop_ai_start_external', arguments: { job_id: id } } : { steps: ['Read the file at input_path.', 'Edit that image with the image tool available in this chat. Preserve the requested invariants.', 'Save the returned local image, inspect it, then call photoshop_ai_import_result with job_id and result_path.'], referenced_image_paths: [job.input_path], transparent_background: false } });
  });
  add('photoshop_ai_start_external', 'Submit one prepared external edit once, in the background. Existing jobs are never resubmitted and there is no provider fallback. Poll photoshop_ai_job_status. The result stays out of Photoshop until a separate import validates the source snapshot.', { job_id: { type: 'string' } }, ['job_id'], false, async args => jsonResult({ ok: true, ...(await startExternal(args.job_id)) }), true);
  add('photoshop_ai_job_status', 'Read an image-edit job, including verified local result path and geometry. No network generation or Photoshop changes.', { job_id: { type: 'string' } }, ['job_id'], true, async args => jsonResult({ ok: true, job: await readJob(args.job_id) }), true);
  add('photoshop_ai_import_result', 'Import a generated raster as a new Smart Object in a new group, restore its recorded canvas coordinates, and apply the original selection/region mask. Rejects stale source pixels or changed canvas instead of overwriting new user work. Original layers stay intact. One ordinary undo removes the import. inspect the generated image before calling.', { job_id: { type: 'string' }, result_path: { type: 'string' }, fit_mode: { type: 'string', enum: ['exact', 'contain', 'cover', 'stretch'], default: 'contain' }, name: { type: 'string' } }, ['job_id'], false, async args => jobLock(args.job_id).run(async () => {
    const job = await readJob(args.job_id);
    if (job.state === 'imported') return failure('already_imported', 'This result has already been inserted; no duplicate layer was created');
    const resultPath = args.result_path || job.result_path;
    if (!resultPath) return failure('result_path_required', 'Attach the local result path from the image tool');
    const resultInfo = await imageInfo(resultPath);
    const current = await execute({ command: 'inspect', document_id: job.source.document_id });
    if (!current.ok) return jsonResult(current);
    if (current.result.width_px !== job.source.canvas_px[0] || current.result.height_px !== job.source.canvas_px[1]) return failure('source_canvas_changed', 'Prepare a new job for the current canvas');
    const verifyPath = path.join(jobDirectory(job.id), 'source-at-import.png');
    const source = await execute({ command: 'ai_prepare', document_id: job.source.document_id, layer_id: job.source.layer_id || undefined, scope: job.source.scope === 'layer' ? 'layer' : 'document', bounds_px: job.source.bounds_px, path: verifyPath });
    if (!source.ok) return jsonResult(source);
    if (typeof job.source.source_history_id === 'number' && source.result.source_history_id !== job.source.source_history_id) return failure('source_history_changed', 'The Photoshop source changed while generation was running; inspect and prepare a new job. No result was inserted.');
    if ((await imageInfo(verifyPath)).pixel_sha256 !== job.input_info.pixel_sha256) return failure('source_pixels_changed', 'Source pixels changed while generation was running; inspect and prepare a new job. No result was inserted.');
    if (job.mask_path && await fileHash(job.mask_path) !== job.mask_sha256) return failure('selection_mask_changed', 'The prepared mask changed; no result was inserted');
    const imported = await execute({ command: 'ai_import', document_id: job.source.document_id, path: resultPath, mask_path: job.mask_path, bounds_px: job.source.bounds_px, fit_mode: args.fit_mode || 'contain', name: args.name || ('AI edit - ' + job.provider + ' - ' + job.id.slice(0, 8)) }, true, 'AI result import');
    if (imported.ok) { job.state = 'imported'; job.result_path = resultPath; job.result_info = resultInfo; job.imported = imported.result; await writeJob(job); }
    return jsonResult({ ...imported, job_id: job.id });
  }));
  return { definitions, neuralRecords };
}
