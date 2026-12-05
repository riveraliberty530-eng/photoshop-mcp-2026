import http from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';

export function createBroker({ token, staleMs = 6500, clock = Date.now }) {
  const commands = new Map();
  let plugin = null;
  const connected = () => Boolean(plugin && clock() - plugin.seen < staleMs);
  function reply(res, status, value) { const text = JSON.stringify(value); res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(text); }
  function authorized(req) {
    const supplied = String(req.headers.authorization || '').replace(/^Bearer /, '');
    const a = Buffer.from(supplied), b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  }
  async function body(req) {
    let text = '';
    for await (const chunk of req) { text += chunk; if (text.length > 4 * 1024 * 1024) throw new Error('body_too_large'); }
    return JSON.parse(text || '{}');
  }
  const server = http.createServer(async (req, res) => {
    try {
      if (!authorized(req)) return reply(res, 401, { ok: false, code: 'unauthorized' });
      const route = new URL(req.url, 'http://127.0.0.1').pathname;
      if (req.method === 'GET' && route === '/health') return reply(res, 200, { ok: true, protocol: 2, plugin_connected: connected(), plugin: connected() ? { id: plugin.id, version: plugin.version, host_version: plugin.host_version, host_name: plugin.host_name } : null, pending: [...commands.values()].filter(x => x.state === 'queued').length });
      if (req.method === 'POST' && route === '/heartbeat') {
        const data = await body(req);
        if (!String(data.host_version).startsWith('27.') || data.host_name !== 'Adobe Photoshop') return reply(res, 409, { ok: false, code: 'wrong_photoshop_host' });
        plugin = { ...data, seen: clock() };
        return reply(res, 200, { ok: true });
      }
      if (req.method === 'GET' && route === '/poll') {
        if (!connected()) { res.writeHead(204); return res.end(); }
        for (const entry of commands.values()) {
          if (entry.state !== 'queued') continue;
          if (entry.deadline <= clock()) { entry.state = 'expired'; entry.finish({ ok: false, code: 'expired_before_execution' }); continue; }
          entry.state = 'running'; entry.plugin_id = plugin.id;
          return reply(res, 200, { id: entry.id, action: entry.action, params: entry.params, deadline: entry.deadline });
        }
        res.writeHead(204); return res.end();
      }
      if (req.method === 'POST' && route === '/result') {
        const data = await body(req), entry = commands.get(data.id);
        if (!entry || entry.state !== 'running' || data.plugin_id !== entry.plugin_id) return reply(res, 409, { ok: false, code: 'unknown_or_expired_command' });
        entry.state = 'finished'; entry.finish(data);
        return reply(res, 200, { ok: true });
      }
      if (req.method === 'POST' && route === '/invoke') {
        if (!connected()) return reply(res, 409, { ok: false, code: 'uxp_plugin_not_connected', message: 'The Photoshop companion plugin is not sending authenticated heartbeats.' });
        const data = await body(req);
        if (!['ping', 'state', 'batch_play', 'neural_filter'].includes(data.action)) return reply(res, 400, { ok: false, code: 'unsupported_action' });
        const timeout = Math.max(1000, Math.min(180000, data.timeout_ms || 60000));
        const id = randomUUID();
        const outcome = await new Promise(resolve => {
          const entry = { id, action: data.action, params: data.params || {}, deadline: clock() + timeout, state: 'queued', finish: resolve };
          commands.set(id, entry);
          entry.timer = setTimeout(() => {
            const running = entry.state === 'running';
            entry.state = 'expired';
            resolve({ ok: false, code: running ? 'uxp_execution_outcome_unknown' : 'expired_before_execution', message: running ? 'Inspect Photoshop before another edit; do not replay the command.' : 'No plugin executed the command.' });
          }, timeout);
        });
        const entry = commands.get(id); clearTimeout(entry?.timer); commands.delete(id);
        return reply(res, 200, { ...outcome, id });
      }
      reply(res, 404, { ok: false, code: 'not_found' });
    } catch (error) { reply(res, 400, { ok: false, code: 'invalid_request', message: error.message }); }
  });
  return { server, commands, close: () => new Promise(resolve => server.close(resolve)) };
}
