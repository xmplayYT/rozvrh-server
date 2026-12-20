import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./archive-sync.mjs', import.meta.url));
const MAX_OUTPUT = 64 * 1024;
let output = '';
let errorOutput = '';
let status = { running: false, startedAt: null, finishedAt: null, ok: null, result: null, error: '' };

const append = (current, value) => (current + value).slice(-MAX_OUTPUT);

export function getArchiveBackupStatus() {
  return { ...status };
}

export function startArchiveBackup(source = 'manual') {
  if (status.running) return { started: false, status: getArchiveBackupStatus() };

  output = '';
  errorOutput = '';
  status = { running: true, source, startedAt: new Date().toISOString(), finishedAt: null, ok: null, result: null, error: '' };
  console.log(`[${status.startedAt}] starting full archive backup (${source})`);
  let child;
  try {
    child = spawn(process.execPath, [script, 'full'], { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    status = { ...status, running: false, finishedAt: new Date().toISOString(), ok: false, error: error.message };
    return { started: false, status: getArchiveBackupStatus() };
  }

  child.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    output = append(output, text);
    process.stdout.write(text);
  });
  child.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    errorOutput = append(errorOutput, text);
    process.stderr.write(text);
  });
  child.on('error', (error) => {
    errorOutput = append(errorOutput, error.message);
  });
  child.on('close', (code, signal) => {
    let result = null;
    try { result = JSON.parse(output); } catch {}
    status = {
      ...status,
      running: false,
      finishedAt: new Date().toISOString(),
      ok: code === 0,
      result,
      error: code === 0 ? '' : result?.base?.error || result?.changes?.error || errorOutput.trim().slice(-4000) || `Backup exited with code ${code ?? signal ?? 'unknown'}.`,
    };
  });

  return { started: true, status: getArchiveBackupStatus() };
}
