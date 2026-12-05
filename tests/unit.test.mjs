import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';
import Ajv from 'ajv';
import { PhotoshopLock, sleep, prepareOutput, commitOutput, verifySignature, jsxLiteral, ROOT, TEMP } from '../src/common.mjs';
import { createProTools, validateActions, validateBounds, buildScript } from '../src/tools.mjs';
import { parseExtendScriptPayload } from '../vendor/photoshop-mcp/dist/utils/extendscript-result.js';

await mkdir(TEMP, { recursive: true });

test('Chinese, quotes and line separators survive JSX argument serialization', () => {
  const value = { text: '中文\n引号\"\'\\\u2028' };
  assert.deepEqual(JSON.parse(jsxLiteral(value)), value);
  assert(!jsxLiteral(value).includes('\u2028'));
  const script = buildScript({ command: 'runtime', text: '\";throw 1;//' });
  assert(script.includes('var q = {'));
});

test('upstream literal parser does not execute code from Photoshop output', () => {
  globalThis.psmcpPayloadExecuted = false;
  const malicious = '({ok:(globalThis.psmcpPayloadExecuted=true)})';
  assert.equal(parseExtendScriptPayload(malicious), malicious);
  assert.equal(globalThis.psmcpPayloadExecuted, false);
  assert.deepEqual(parseExtendScriptPayload('({ok:true,name:"中文",v:[1,2]})'), { ok: true, name: '中文', v: [1, 2] });
});
test('precision engine emits strict JSON for localized multiline errors and control characters', async () => {
  const engine = await readFile(path.join(ROOT, 'src', 'engine.jsx'), 'utf8');
  const value = { message: '错误\n引号"\\\t\u2028', list: [true, null, 12.5] };
  const output = vm.runInNewContext(engine + '\npsStringify(' + JSON.stringify(value) + ');');
  assert.deepEqual(JSON.parse(output), value);
});

test('every extension schema compiles and rejects invalid IDs, units and extra arguments', () => {
  const { definitions } = createProTools({});
  const ajv = new Ajv({ strict: false });
  for (const d of definitions) assert.equal(typeof ajv.compile(d.tool.inputSchema), 'function');
  const properties = definitions.find(x => x.tool.name === 'photoshop_set_layer_properties_by_id');
  const validate = ajv.compile(properties.tool.inputSchema);
  assert(validate({ document_id: 10, layer_id: 3, opacity: 50 }));
  assert(!validate({ document_id: 0, layer_id: 3 }));
  assert(!validate({ document_id: 10, layer_id: 3, opacity: 101 }));
  assert(!validate({ document_id: 10, layer_id: 3, unexpected: true }));
});

test('batch rejects document and file lifecycle commands; valid native commands remain available', () => {
  assert.throws(() => validateActions([{ event: 'save' }]));
  assert.throws(() => validateActions([{ event: 'char:Cls ' }]));
  assert.doesNotThrow(() => validateActions([{ event: 'set' }, { event: 'gaussianBlur' }]));
  assert.throws(() => validateBounds({ bounds_px: [3, 3, 1, 8] }));
});

test('cross-instance lock serializes complete operations and releases on failure', async () => {
  const directory = await mkdtemp(path.join(TEMP, 'lock-test-'));
  const lockDir = path.join(directory, 'lock');
  const order = [];
  const a = new PhotoshopLock(lockDir), b = new PhotoshopLock(lockDir);
  await Promise.all([
    a.run(async () => { order.push('a-start'); await sleep(120); order.push('a-end'); }),
    b.run(async () => { order.push('b-start'); await sleep(50); order.push('b-end'); })
  ]);
  // Lock acquisition order is intentionally unspecified; overlap is forbidden.
  assert(['a-start', 'b-start'].includes(order[0]));
  const first = order[0][0], second = first === 'a' ? 'b' : 'a';
  assert.deepEqual(order, [`${first}-start`, `${first}-end`, `${second}-start`, `${second}-end`]);
  await assert.rejects(a.run(async () => { throw new Error('expected'); }));
  await a.run(async () => {});
  await rmdir(directory);
});

test('dead-owner recovery is serialized across real child processes', async () => {
  const directory = await mkdtemp(path.join(TEMP, 'process-lock-'));
  const lockDir = path.join(directory, 'lock');
  await mkdir(lockDir);
  await writeFile(path.join(lockDir, 'owner.json'), JSON.stringify({ pid: 2147483647, token: 'dead' }));
  const log = path.join(directory, 'log.jsonl');
  const moduleUrl = pathToFileURL(path.join(ROOT, 'src', 'common.mjs')).href;
  const worker = `import {PhotoshopLock,sleep} from ${JSON.stringify(moduleUrl)}; import {appendFile} from 'node:fs/promises'; await new PhotoshopLock(${JSON.stringify(lockDir)}).run(async()=>{await appendFile(${JSON.stringify(log)},process.pid+' start\\n'); await sleep(120); await appendFile(${JSON.stringify(log)},process.pid+' end\\n');});`;
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', worker], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let err = ''; child.stderr.on('data', b => err += b); child.on('error', reject); child.on('exit', c => c === 0 ? resolve() : reject(new Error(err)));
  });
  await Promise.all([run(), run()]);
  const lines = (await readFile(log, 'utf8')).trim().split('\n');
  assert(lines[0].endsWith(' start') && lines[1].endsWith(' end') && lines[2].endsWith(' start') && lines[3].endsWith(' end'));
  assert.equal(lines[0].split(' ')[0], lines[1].split(' ')[0]);
  await unlink(log); await rmdir(directory);
});

test('verified export checks real signatures and never overwrites a racing destination', async () => {
  const directory = await mkdtemp(path.join(TEMP, 'export-test-'));
  const destination = path.join(directory, 'image.png');
  assert(verifySignature(Buffer.from('89504e470d0a1a0a', 'hex'), 'PNG'));
  assert(!verifySignature(Buffer.from('not-a-png'), 'PNG'));
  const prepared = await prepareOutput(destination, 'PNG');
  await writeFile(prepared.staging, Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(32)]));
  await writeFile(destination, 'existing');
  await assert.rejects(commitOutput(prepared, 'PNG'));
  assert.equal(await readFile(destination, 'utf8'), 'existing');
  await assert.rejects(prepareOutput(destination, 'PNG'));
  await assert.rejects(prepareOutput(path.join(directory, 'wrong.jpg'), 'PNG'));
  await unlink(prepared.staging); await unlink(destination); await rmdir(directory);
});
