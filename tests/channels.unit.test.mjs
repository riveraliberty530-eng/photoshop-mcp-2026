import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { createBroker } from '../src/uxp-broker.mjs';
import { externalStatus, jobDirectory } from '../src/image-jobs.mjs';
import { ROOT } from '../src/common.mjs';

test('public build leaves the external image command unconfigured', async () => {
  const saved = [process.env.PHOTOSHOP_MCP_EXTERNAL_SCRIPT, process.env.PHOTOSHOP_MCP_EXTERNAL_PYTHON];
  delete process.env.PHOTOSHOP_MCP_EXTERNAL_SCRIPT;
  delete process.env.PHOTOSHOP_MCP_EXTERNAL_PYTHON;
  try {
    const status = await externalStatus(true);
    assert.equal(status.configured, false);
    assert.equal(/https?:|key|token|secret/i.test(JSON.stringify(status)), false);
  } finally {
    if (saved[0] === undefined) delete process.env.PHOTOSHOP_MCP_EXTERNAL_SCRIPT;
    else process.env.PHOTOSHOP_MCP_EXTERNAL_SCRIPT = saved[0];
    if (saved[1] === undefined) delete process.env.PHOTOSHOP_MCP_EXTERNAL_PYTHON;
    else process.env.PHOTOSHOP_MCP_EXTERNAL_PYTHON = saved[1];
  }
});
test('job IDs cannot escape the dedicated image-job directory', () => {
  assert.throws(() => jobDirectory('../../config'));
  assert.throws(() => jobDirectory('C:\\Windows'));
  assert(jobDirectory('00000000-0000-0000-0000-000000000000').includes('image-jobs'));
});
test('resolved UXP native error descriptors are failures, not successful promises', async () => {
  const context = { module: { exports: {} } };
  vm.runInNewContext(await readFile(path.join(ROOT, 'uxp-plugin', 'shared.js'), 'utf8'), context);
  const check = context.module.exports.checkBatch;
  assert.throws(() => check([{ _obj: 'error', result: -25922, message: 'target unavailable' }]), /target unavailable/);
  assert.throws(() => check([{ result: -1 }]), /Photoshop error/);
  assert.equal(check([{ layerID: 12 }])[0].layerID, 12);
});
test('broker requires authentication and actual host heartbeats', async t => {
  const broker = createBroker({ token: 'unit-test-token' });
  await new Promise(resolve => broker.server.listen(0, '127.0.0.1', resolve));
  t.after(() => broker.close());
  const url = 'http://127.0.0.1:' + broker.server.address().port;
  assert.equal((await fetch(url + '/health')).status, 401);
  const headers = { Authorization: 'Bearer unit-test-token', 'Content-Type': 'application/json' };
  assert.equal((await (await fetch(url + '/health', { headers })).json()).plugin_connected, false);
  const wrong = await fetch(url + '/heartbeat', { method: 'POST', headers, body: JSON.stringify({ id: 'fake', host_version: '26.0', host_name: 'Adobe Photoshop' }) });
  assert.equal(wrong.status, 409);
  await fetch(url + '/heartbeat', { method: 'POST', headers, body: JSON.stringify({ id: 'unit-plugin', host_version: '27.2.0', host_name: 'Adobe Photoshop' }) });
  assert.equal((await (await fetch(url + '/health', { headers })).json()).plugin_connected, true);
});
test('unpicked expired UXP commands cannot execute later', async t => {
  const broker = createBroker({ token: 'unit-test-token' });
  await new Promise(resolve => broker.server.listen(0, '127.0.0.1', resolve));
  t.after(() => broker.close());
  const url = 'http://127.0.0.1:' + broker.server.address().port;
  const headers = { Authorization: 'Bearer unit-test-token', 'Content-Type': 'application/json' };
  await fetch(url + '/heartbeat', { method: 'POST', headers, body: JSON.stringify({ id: 'unit-plugin', host_version: '27.2.0', host_name: 'Adobe Photoshop' }) });
  const result = await (await fetch(url + '/invoke', { method: 'POST', headers, body: JSON.stringify({ action: 'batch_play', params: {}, timeout_ms: 1000 }) })).json();
  assert.equal(result.code, 'expired_before_execution');
  assert.equal((await fetch(url + '/poll', { headers })).status, 204);
});
