import { mkdir, readFile, writeFile, unlink, rmdir, stat, open, link, rename } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function stateDirectory() {
  if (process.env.PHOTOSHOP_MCP_STATE) return path.resolve(process.env.PHOTOSHOP_MCP_STATE);
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'photoshop-mcp-2026');
}
export const RUNTIME = stateDirectory();
export const TEMP = path.join(RUNTIME, 'temp');
export const VENDOR = path.join(ROOT, 'vendor', 'photoshop-mcp');
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export const jsonResult = value => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }], ...(value?.ok === false ? { isError: true } : {}) });
export const failure = (code, message, extra = {}) => jsonResult({ ok: false, code, message, ...extra });

export function positiveId(value, field = 'document_id') {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${field} must be a positive integer from the current Photoshop state`);
  return value;
}

export function jsxLiteral(value) {
  return JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function isAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

// Shared by every instance of this local server. A live owner's lock never expires.
export class PhotoshopLock {
  constructor(directory = path.join(RUNTIME, 'photoshop.lock'), waitMs = 20000) {
    this.directory = directory;
    this.waitMs = waitMs;
  }
  async run(fn) {
    await mkdir(path.dirname(this.directory), { recursive: true });
    const token = randomUUID();
    const ownerPath = path.join(this.directory, 'owner.json');
    const started = Date.now();
    while (true) {
      try {
        await mkdir(this.directory);
        await writeFile(ownerPath, JSON.stringify({ pid: process.pid, token, created_at: new Date().toISOString() }), { flag: 'wx' });
        break;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        try {
          const owner = JSON.parse(await readFile(ownerPath, 'utf8'));
          if (!isAlive(owner.pid)) {
            const recoveryPath = `${this.directory}.recovery`;
            let recovery;
            try {
              recovery = await open(recoveryPath, 'wx');
              // Re-read while holding the recovery gate. Another contender may
              // already have replaced the dead owner with a live lock.
              const current = JSON.parse(await readFile(ownerPath, 'utf8'));
              if (!isAlive(current.pid)) {
                const abandoned = `${this.directory}.abandoned-${randomUUID()}`;
                await rename(this.directory, abandoned);
                await unlink(path.join(abandoned, 'owner.json')).catch(() => {});
                await rmdir(abandoned).catch(() => {});
              }
            } catch (recoveryError) {
              if (!['EEXIST', 'ENOENT'].includes(recoveryError.code)) throw recoveryError;
            } finally {
              if (recovery) { await recovery.close(); await unlink(recoveryPath).catch(() => {}); }
            }
            continue;
          }
        } catch (readError) {
          if (readError.code === 'ENOENT') {
            // Another process may be between mkdir and writing its owner file.
            const info = await stat(this.directory).catch(() => null);
            if (info && Date.now() - info.mtimeMs > 10000) {
              const abandoned = `${this.directory}.abandoned-${randomUUID()}`;
              await rename(this.directory, abandoned).catch(() => {});
              await rmdir(abandoned).catch(() => {});
            }
          }
        }
        if (Date.now() - started >= this.waitMs) throw new Error('photoshop_busy: another local MCP operation is still running; no operation was started');
        await sleep(80);
      }
    }
    try { return await fn(); }
    finally {
      const owner = JSON.parse(await readFile(ownerPath, 'utf8').catch(() => '{}'));
      if (owner.token === token) {
        await unlink(ownerPath);
        await rmdir(this.directory);
      }
    }
  }
}

export const OUTPUT_EXTENSIONS = { PSD: '.psd', PNG: '.png', JPEG: '.jpg', TIFF: '.tif' };
export async function prepareOutput(output, format, overwrite = false) {
  if (typeof output !== 'string' || !path.isAbsolute(output)) throw new Error('An absolute output path is required');
  if (!OUTPUT_EXTENSIONS[format]) throw new Error('Unsupported verified export format');
  const destination = path.resolve(output);
  const ext = path.extname(destination).toLowerCase();
  const acceptable = format === 'JPEG' ? ['.jpg', '.jpeg'] : format === 'TIFF' ? ['.tif', '.tiff'] : [OUTPUT_EXTENSIONS[format]];
  if (!acceptable.includes(ext)) throw new Error(`File extension does not match ${format}`);
  await mkdir(path.dirname(destination), { recursive: true });
  if (!overwrite && await stat(destination).catch(() => null)) throw new Error('file_exists: refusing to overwrite an existing file; choose a new path or explicitly set overwrite=true');
  const staging = path.join(path.dirname(destination), `.${path.basename(destination, ext)}.psmcp-${randomUUID()}${ext}`);
  return { destination, staging, overwrite };
}

export function verifySignature(bytes, format) {
  if (format === 'PSD') return bytes.subarray(0, 4).toString('ascii') === '8BPS';
  if (format === 'PNG') return bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  if (format === 'JPEG') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (format === 'TIFF') return ['49492a00', '4d4d002a'].includes(bytes.subarray(0, 4).toString('hex'));
  return false;
}

export async function commitOutput(prepared, format) {
  const handle = await open(prepared.staging, 'r');
  const header = Buffer.alloc(32);
  try { await handle.read(header, 0, header.length, 0); } finally { await handle.close(); }
  if (!verifySignature(header, format)) throw new Error(`Exported file does not have a valid ${format} signature`);
  const info = await stat(prepared.staging);
  if (info.size < 16) throw new Error('Exported file is empty or truncated');
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(prepared.staging)) digest.update(chunk);
  if (prepared.overwrite) await rename(prepared.staging, prepared.destination);
  else {
    // A hard link commits without ever replacing an existing destination, including races.
    await link(prepared.staging, prepared.destination);
    await unlink(prepared.staging);
  }
  return { path: prepared.destination, format, bytes: info.size, sha256: digest.digest('hex'), signature_verified: true };
}
