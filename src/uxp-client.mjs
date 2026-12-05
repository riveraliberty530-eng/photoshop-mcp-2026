import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { ROOT, RUNTIME, PhotoshopLock, sleep } from './common.mjs';

const configPath = path.join(RUNTIME, 'uxp-connection.json');
export async function connectionConfig() {
  try { return JSON.parse(await readFile(configPath, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await mkdir(RUNTIME, { recursive: true });
    const data = { base_url: 'http://127.0.0.1:38472', token: randomBytes(32).toString('hex') };
    try { await writeFile(configPath, JSON.stringify(data), { flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    return JSON.parse(await readFile(configPath, 'utf8'));
  }
}
async function request(route, payload, timeout = 2000) {
  const config = await connectionConfig();
  const response = await fetch(config.base_url + route, { method: payload === undefined ? 'GET' : 'POST', headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' }, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }), signal: AbortSignal.timeout(timeout) });
  const data = await response.json();
  if (response.status === 401) throw new Error('uxp_broker_identity_mismatch');
  return data;
}
export async function ensureBroker() {
  const config = await connectionConfig();
  try { const health = await request('/health'); if (health.protocol === 2) return health; throw new Error('uxp_broker_protocol_mismatch'); }
  catch (error) { if (/mismatch/.test(error.message)) throw error; }
  return new PhotoshopLock(path.join(RUNTIME, 'uxp-start.lock')).run(async () => {
    try { return await request('/health'); } catch {}
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'uxp-broker-run.mjs')], { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    for (let i = 0; i < 30; i++) { await sleep(100); try { const health = await request('/health'); if (health.protocol === 2) return health; } catch {} }
    throw new Error('uxp_broker_start_failed: ' + config.base_url);
  });
}
export async function uxpStatus() { return ensureBroker(); }
export async function invokeUxp(action, params = {}, timeout = 60000) {
  await ensureBroker();
  let result;
  try { result = await request('/invoke', { action, params, timeout_ms: timeout }, timeout + 2000); }
  catch (error) {
    if (['batch_play', 'neural_filter'].includes(action)) {
      await writeFile(path.join(RUNTIME, 'execution-needs-inspection.json'), JSON.stringify({ at: new Date().toISOString(), reason: 'UXP transport interrupted with unknown operation outcome' }));
      return { ok: false, code: 'uxp_execution_outcome_unknown', message: 'Inspect Photoshop before another edit; do not replay the interrupted command.' };
    }
    throw error;
  }
  if (result.code === 'uxp_execution_outcome_unknown') await writeFile(path.join(RUNTIME, 'execution-needs-inspection.json'), JSON.stringify({ at: new Date().toISOString(), reason: result.code }));
  return result;
}
export async function preparePluginConnection() {
  const config = await connectionConfig();
  const plugin = path.join(RUNTIME, 'uxp-plugin');
  await mkdir(plugin, { recursive: true });
  const source = path.join(ROOT, 'uxp-plugin');
  for (const name of ['index.html', 'main.js', 'manifest.json', 'shared.js']) {
    await copyFile(path.join(source, name), path.join(plugin, name));
  }
  await writeFile(path.join(plugin, 'connection.js'), 'module.exports = ' + JSON.stringify({ base_url: config.base_url, token: config.token }) + ';\n');
  return { plugin, manifest: path.join(plugin, 'manifest.json') };
}
