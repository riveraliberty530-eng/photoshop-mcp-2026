const { entrypoints, host } = require('uxp');
const ps = require('photoshop');
const connection = require('./connection.js');
const { checkBatch } = require('./shared.js');
const pluginId = 'ps2026-' + Date.now() + '-' + Math.random().toString(16).slice(2);
let polling = false;
function status(text) { const element = document.getElementById('status'); if (element) element.textContent = text; }
async function send(route, payload) {
  const response = await fetch(connection.base_url + route, { method: payload === undefined ? 'GET' : 'POST', headers: { Authorization: 'Bearer ' + connection.token, 'Content-Type': 'application/json' }, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
  if (response.status === 204) return null;
  const result = await response.json();
  if (!response.ok) throw new Error(result.code || 'connection_failed');
  return result;
}
async function heartbeat() {
  try { await send('/heartbeat', { id: pluginId, version: '2.0.0', host_name: 'Adobe Photoshop', host_version: ps.app.version || host.version }); status('已连接 Photoshop ' + ps.app.version); }
  catch { status('等待本机接口启动'); }
}
function nativeNeural(filter, parameters) {
  const names = { skin_smoothing: 'skinSmoothing', harmonize: 'harmonization', depth_blur: 'depthBlur', super_zoom: 'superZoom', colorize: 'colorize' };
  if (!names[filter]) throw new Error('Unsupported neural filter');
  const settings = { _obj: names[filter] };
  if (filter === 'skin_smoothing') { settings.smoothness = parameters.smoothness ?? 50; settings.blur = parameters.blur ?? 50; }
  return [{ _obj: 'neuralGalleryFilters', neuralGalleryFilters: settings }];
}
async function handle(command) {
  if (Date.now() >= command.deadline) return { ok: false, code: 'expired_before_execution' };
  const q = command.params;
  if (command.action === 'ping') return { ok: true, result: { host: ps.app.name || 'Adobe Photoshop', version: ps.app.version || host.version, plugin_version: '2.0.0' } };
  if (command.action === 'state') return { ok: true, result: { documents: ps.app.documents.map(d => ({ id: d.id, name: d.title, width: d.width, height: d.height })), active_document_id: ps.app.activeDocument ? ps.app.activeDocument.id : null } };
  return ps.core.executeAsModal(async context => {
    const target = ps.app.documents.find(d => d.id === q.document_id);
    if (!target) throw new Error('document_not_found: ' + q.document_id);
    await ps.action.batchPlay([{ _obj: 'select', _target: [{ _ref: 'document', _id: q.document_id }] }], {});
    let history, createdLayerId = null;
    try {
      history = await context.hostControl.suspendHistory({ documentID: q.document_id, name: q.history_name || 'Codex UXP edit' });
      if (q.layer_id) checkBatch(await ps.action.batchPlay([{ _obj: 'select', _target: [{ _ref: 'layer', _id: q.layer_id }], makeVisible: false }], {}));
      let actions;
      if (command.action === 'neural_filter') {
        if (q.duplicate_source !== false) {
          checkBatch(await ps.action.batchPlay([{ _obj: 'duplicate', _target: [{ _ref: 'layer', _enum: 'ordinal', _value: 'targetEnum' }], name: 'Neural - working copy' }], {}));
          createdLayerId = ps.app.activeDocument.activeLayers[0].id;
        }
        actions = nativeNeural(q.filter, q);
      } else actions = q.actions;
      if (context.isCancelled || Date.now() >= command.deadline) throw new Error('cancelled_before_execution');
      const result = checkBatch(await ps.action.batchPlay(actions, {}));
      await context.hostControl.resumeHistory(history, true); history = null;
      return { ok: true, result, created_layer_id: createdLayerId };
    } catch (error) {
      let rolledBack = false;
      if (history) { try { await context.hostControl.resumeHistory(history, false); rolledBack = true; } catch {} }
      return { ok: false, code: command.action === 'neural_filter' ? 'neural_filter_unavailable' : 'uxp_command_failed', message: String(error.message || error), rolled_back: rolledBack };
    }
  }, { commandName: q.history_name || 'Codex Photoshop operation', timeOut: 15000 });
}
async function pollLoop() {
  if (polling) return;
  polling = true;
  await heartbeat();
  while (polling) {
    try {
      const command = await send('/poll');
      if (command) {
        let outcome;
        try { outcome = await handle(command); } catch (error) { outcome = { ok: false, code: 'uxp_command_failed', message: String(error.message || error) }; }
        await send('/result', { ...outcome, id: command.id, plugin_id: pluginId });
      }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 400));
  }
}
setInterval(heartbeat, 2000);
entrypoints.setup({ panels: { bridgePanel: { show: pollLoop, hide() { /* Poll while the loaded plugin is alive. */ } } } });
pollLoop();
