import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skipDirs = new Set(['node_modules', '.git']);
const skipExt = new Set(['.png', '.jpg', '.jpeg', '.psd', '.psb', '.node', '.exe', '.dll', '.zip']);
const blockedNames = new Set(['.env', 'id_rsa', 'id_ed25519']);
const patterns = [
  { name: 'private-key', re: /-----BEGIN (?:RSA |OPENSSH |EC |DSA )?PRIVATE KEY-----/ },
  { name: 'openai-key', re: /sk-(?:proj|live|test)-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9]{32,}/ },
  { name: 'github-token', re: /ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/ },
  { name: 'xai-key', re: /xai-[A-Za-z0-9]{20,}/ },
  { name: 'aws-key', re: /AKIA[0-9A-Z]{16}/ },
  { name: 'user-profile', re: /C:\\+Users\\/i },
  { name: 'codex-home', re: /C:\\+Codex\\/i },
  { name: 'hermes-path', re: /D:\\+Hermes/i },
  { name: 'old-install', re: /D:\\+photoshop-mcp/i },
  { name: 'local-python', re: /F:\\+AI\\/i },
  { name: 'private-endpoint', re: /direct\.wdgpt\.cc/i }
];

const hits = [];
async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (skipDirs.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(full);
      continue;
    }
    if (!entry.isFile()) continue;
    const relative = path.relative(root, full);
    const portable = relative.split(path.sep).join('/');
    const generatedToken = entry.name === 'connection.js' && !portable.startsWith('vendor/');
    if (blockedNames.has(entry.name) || generatedToken || entry.name.endsWith('.pem') || entry.name.endsWith('.key')) {
      hits.push(`${relative}: blocked filename`);
      continue;
    }
    if (skipExt.has(path.extname(entry.name).toLowerCase())) continue;
    const info = await stat(full);
    if (info.size > 2 * 1024 * 1024) continue;
    const text = await readFile(full, 'utf8');
    for (const pattern of patterns) {
      if (pattern.re.test(text)) hits.push(`${relative}: ${pattern.name}`);
    }
  }
}

await walk(root);
if (hits.length) {
  console.error(hits.join('\n'));
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, credential_material_found: false }));
