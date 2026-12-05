import { readFile, writeFile, mkdir, rename, stat, copyFile } from 'node:fs/promises';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import { ROOT, RUNTIME, PhotoshopLock } from './common.mjs';

export const JOBS = path.join(RUNTIME, 'image-jobs');
const exec = promisify(execFile);

function pythonCommand() {
  return process.env.PHOTOSHOP_MCP_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
}

// An external adapter is opt-in. Both paths must be absolute and outside this
// repository. Nothing in this process reads or stores an API key.
export function externalAdapter() {
  const script = process.env.PHOTOSHOP_MCP_EXTERNAL_SCRIPT || '';
  const python = process.env.PHOTOSHOP_MCP_EXTERNAL_PYTHON || '';
  if (!script || !python || !path.isAbsolute(script) || !path.isAbsolute(python)) return { configured: false };
  const root = path.resolve(ROOT);
  const scriptResolved = path.resolve(script);
  if (scriptResolved === root || scriptResolved.startsWith(root + path.sep)) return { configured: false };
  return { configured: true, script: scriptResolved, python };
}

export function jobDirectory(id) { if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('invalid_job_id'); return path.join(JOBS, id); }
export async function readJob(id) { return JSON.parse(await readFile(path.join(jobDirectory(id), 'job.json'), 'utf8')); }
export async function writeJob(job) {
  const directory = jobDirectory(job.id); await mkdir(directory, { recursive: true });
  const staging = path.join(directory, 'job-' + randomUUID() + '.json');
  await writeFile(staging, JSON.stringify({ ...job, updated_at: new Date().toISOString() }, null, 2));
  await rename(staging, path.join(directory, 'job.json'));
}
export function jobLock(id) { return new PhotoshopLock(path.join(jobDirectory(id), 'operation.lock')); }
export async function imageInfo(filename) {
  if (!path.isAbsolute(filename)) throw new Error('absolute_image_path_required');
  const info = await stat(filename);
  if (info.size > 80 * 1024 * 1024) throw new Error('image_exceeds_80MB');
  const { stdout } = await exec(pythonCommand(), [path.join(ROOT, 'scripts', 'image-info.py'), filename], { windowsHide: true, timeout: 30000, maxBuffer: 20000 });
  return JSON.parse(stdout);
}
export async function fileHash(filename) { return createHash('sha256').update(await readFile(filename)).digest('hex'); }
export async function externalStatus(diagnose = false) {
  const adapter = externalAdapter();
  if (!adapter.configured) return { configured: false, message: 'No external image command is configured.' };
  try {
    const { stdout } = await exec(adapter.python, [adapter.script, diagnose ? 'diagnose' : 'status'], { cwd: RUNTIME, windowsHide: true, timeout: diagnose ? 70000 : 10000, maxBuffer: 100000 });
    const value = JSON.parse(stdout);
    return { configured: value.configured === true, ...(diagnose ? { models: Array.isArray(value.models) ? value.models.slice(0, 20) : [] } : {}) };
  } catch { return { configured: false, message: 'The external image command did not return status.' }; }
}
export async function startExternal(id) {
  return jobLock(id).run(async () => {
    const job = await readJob(id);
    if (job.provider !== 'external') throw new Error('job_is_not_for_external_api');
    if (job.state !== 'prepared') return { job_id: id, state: job.state, request_started: false, message: 'Existing job retained; no request was resubmitted.' };
    if (!(await externalStatus()).configured) throw new Error('external_adapter_not_configured');
    job.state = 'requesting'; job.request_count = 1; job.request_started_at = new Date().toISOString();
    await writeJob(job);
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'image-job-worker.mjs'), id], { cwd: jobDirectory(id), detached: true, windowsHide: true, stdio: 'ignore' });
    child.unref();
    return { job_id: id, state: 'requesting', request_started: true, request_count: 1, message: 'One external edit request was started. Poll job status. There is no automatic retry.' };
  });
}
export async function worker(id) {
  let job = await readJob(id);
  if (job.state !== 'requesting' || job.worker_claimed) return;
  await jobLock(id).run(async () => {
    job = await readJob(id);
    if (job.worker_claimed) throw new Error('worker_already_claimed');
    job.worker_claimed = true; job.worker_pid = process.pid; await writeJob(job);
  });
  const directory = jobDirectory(id), promptFile = path.join(directory, 'prompt.txt');
  await writeFile(promptFile, job.prompt, 'utf8');
  try {
    const adapter = externalAdapter();
    if (!adapter.configured) throw new Error('external_adapter_not_configured');
    const { stdout } = await exec(adapter.python, [adapter.script, 'edit', '--image', job.input_path, '--prompt-file', promptFile, '--session', 'ps-' + id], { cwd: directory, windowsHide: true, timeout: 15 * 60 * 1000, maxBuffer: 1500000 });
    const response = JSON.parse(stdout);
    const info = await imageInfo(response.output);
    const resultPath = path.join(directory, 'result.png');
    await copyFile(response.output, resultPath);
    job = await readJob(id); job.result_path = resultPath; job.result_info = info; job.state = 'result_ready'; job.finished_at = new Date().toISOString();
    await writeJob(job);
  } catch (error) {
    job = await readJob(id); job.state = 'request_outcome_unknown';
    job.error = 'The external edit did not produce a verified local result. Do not resubmit this job.';
    job.local_exit_code = typeof error.code === 'number' ? error.code : null;
    await writeJob(job);
  }
}
