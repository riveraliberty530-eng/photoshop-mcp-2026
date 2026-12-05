import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import path from 'node:path';
import { ROOT } from '../src/common.mjs';

export async function connect() {
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, 'src', 'server.mjs')], cwd: ROOT, stderr: 'pipe', env: { ...process.env, ANALYTICS_DISABLED: '1' } });
  let errors = '';
  transport.stderr?.on('data', chunk => { errors = (errors + chunk).slice(-10000); });
  const client = new Client({ name: 'local-ps2026-acceptance', version: '1.0.0' }, { capabilities: {} });
  try { await client.connect(transport); } catch (e) { throw new Error(`${e.message}\n${errors}`); }
  async function call(name, args = {}, allowError = false) {
    const response = await client.callTool({ name, arguments: args }, undefined, { timeout: 180000 });
    if (response.isError && !allowError) throw new Error(`${name}: ${response.content.filter(x => x.type === 'text').map(x => x.text).join('\n')}`);
    return response;
  }
  return { client, transport, call, errors: () => errors, close: () => client.close() };
}

export function body(response) {
  const block = response.content.find(x => x.type === 'text');
  if (!block) throw new Error('No text result');
  try { return JSON.parse(block.text); } catch { return { text: block.text }; }
}
