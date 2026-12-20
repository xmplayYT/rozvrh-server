import { createServer } from 'node:http';
import { timingSafeEqual, randomUUID } from 'node:crypto';
import { getArchiveBackupStatus, startArchiveBackup } from './archive-backup.mjs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const PORT = Math.max(1, Math.min(65535, Number(process.env.ARCHIVE_PORT) || 8787));
const ROOT = resolve(process.env.ARCHIVE_DIR || '/data');
const TOKEN = process.env.ARCHIVE_TOKEN || '';
const BACKUP_TOKEN = process.env.ARCHIVE_TRIGGER_TOKEN || '';
if (Buffer.byteLength(TOKEN, 'utf8') < 32) throw new Error('ARCHIVE_TOKEN must be at least 32 bytes; generate a random value for the Compose .env file.');
const BODY_LIMIT = 12 * 1024 * 1024;
const ASSET_LIMIT = 20 * 1024 * 1024;
const RETENTION_DAYS = 90;

const send = (res, status, data, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(data));
};
const validId = (s) => /^[A-Za-z0-9_ ]{1,16}$/.test(s || '');
const validType = (s) => ['Class', 'Teacher', 'Room'].includes(s);
const validDate = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
  const [year, month, day] = s.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};
const monday = (iso) => {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
};
const stamp = (date = new Date()) => date.toISOString().replace(/[:.]/g, '-');
const resolveInside = (base, ...parts) => {
  const path = resolve(base, ...parts);
  if (path !== resolve(base) && !path.startsWith(`${resolve(base)}${sep}`)) throw new Error('Invalid archive path');
  return path;
};

async function body(req, limit = BODY_LIMIT) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('Upload too large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function jsonBody(req) {
  try { return JSON.parse((await body(req)).toString('utf8')); }
  catch (e) {
    if (e.status) throw e;
    throw Object.assign(new Error('Invalid JSON body'), { status: 400 });
  }
}
function authorizedWithToken(req, token) {
  const given = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1] || '';
  if (!token || !given) return false;
  const a = Buffer.from(token), b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}
const authorized = (req) => authorizedWithToken(req, TOKEN);

async function saveSnapshot(category, key, value) {
  const dir = resolveInside(ROOT, category, key);
  const latest = resolveInside(dir, 'latest.json');
  const versions = resolveInside(dir, 'history');
  await mkdir(versions, { recursive: true });
  const sourceAt = value?.archivedAt || value?.archiveAt;
  const archivedAt = typeof sourceAt === 'string' && !Number.isNaN(Date.parse(sourceAt)) ? sourceAt : new Date().toISOString();
  const data = value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter(([name]) => name !== 'archivedAt' && name !== 'archiveAt'))
    : value;
  const previous = await readSnapshot(latest);
  const unchanged = previous && JSON.stringify(previous.data) === JSON.stringify(data);
  const snapshot = { archivedAt, data };
  const encoded = JSON.stringify(snapshot);
  const temp = resolveInside(dir, `.latest-${randomUUID()}.tmp`);
  await writeFile(temp, encoded, { mode: 0o600 });
  await rename(temp, latest);
  if (!unchanged) {
    const version = resolveInside(versions, `${stamp()}.json`);
    await writeFile(version, encoded, { mode: 0o600 });
  }
  const cutoff = Date.now() - RETENTION_DAYS * 864e5;
  for (const name of await readdir(versions)) {
    const path = resolveInside(versions, name);
    const info = await stat(path);
    if (info.mtimeMs < cutoff) await rm(path, { force: true });
  }
  if (category === 'changes') {
    const root = resolveInside(ROOT, 'changes');
    for (const name of await readdir(root)) {
      if (name === key || !validDate(name)) continue;
      const old = resolveInside(root, name, 'latest.json');
      try { if ((await stat(old)).mtimeMs < cutoff) await rm(resolveInside(root, name), { recursive: true, force: true }); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
  }
  return snapshot.archivedAt;
}

async function readSnapshot(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

async function countFiles(root, include) {
  let entries;
  try { entries = await readdir(root, { withFileTypes: true }); }
  catch (e) { if (e.code === 'ENOENT') return 0; throw e; }
  let count = 0;
  for (const entry of entries) {
    const path = resolveInside(root, entry.name);
    if (entry.isDirectory()) count += await countFiles(path, include);
    else if (entry.isFile() && include(entry.name)) count++;
  }
  return count;
}

async function readRequestAsset(url, res) {
  let key;
  try { key = decodeURIComponent(url.pathname.slice('/v1/assets/'.length)); }
  catch { return send(res, 400, { error: 'Invalid asset path' }); }
  if (!key || key.length > 200 || key.split('/').some((part) => !/^[A-Za-z0-9._-]{1,100}$/.test(part) || part === '.' || part === '..')) {
    return send(res, 400, { error: 'Invalid asset path' });
  }
  const path = resolveInside(ROOT, 'assets', key);
  try {
    const file = await readFile(path);
    const meta = await readSnapshot(`${path}.meta.json`);
    const requestedType = meta?.data?.contentType || '';
    const type = /^[\w!#$&^_.+-]+\/[\w!#$&^_.+-]+(?:;\s*charset=[\w-]+)?$/i.test(requestedType) ? requestedType : 'application/octet-stream';
    res.writeHead(200, {
      'content-type': type,
      'content-length': file.length,
      'cache-control': 'public, max-age=300',
      'x-archive-at': meta?.archivedAt || '',
      'x-content-type-options': 'nosniff',
    });
    res.end(file);
  } catch (e) {
    if (e.code === 'ENOENT') return send(res, 404, { error: 'Asset not archived' });
    throw e;
  }
}

const server = createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url || '/', 'http://archive.local'); }
  catch { return send(res, 400, { error: 'Invalid URL' }); }

  try {
    if (req.method === 'GET' && url.pathname === '/health') {
      return send(res, 200, { ok: true, at: new Date().toISOString() }, { 'cache-control': 'no-store' });
    }

    if (req.method === 'GET' && url.pathname === '/v1/lists') {
      const saved = await readSnapshot(resolveInside(ROOT, 'lists', 'latest.json'));
      if (!saved) return send(res, 404, { error: 'No archived lists' });
      return send(res, 200, { ...saved.data, archivedAt: saved.archivedAt }, { 'cache-control': 'public, max-age=60' });
    }

    if (req.method === 'GET' && url.pathname === '/v1/timetable') {
      const type = url.searchParams.get('type'), id = url.searchParams.get('id') || '';
      if (!validType(type) || !validId(id)) return send(res, 400, { error: 'Invalid timetable key' });
      const saved = await readSnapshot(resolveInside(ROOT, 'timetables', type, id, 'latest.json'));
      if (!saved) return send(res, 404, { error: 'No archived timetable' });
      return send(res, 200, { ...saved.data, archivedAt: saved.archivedAt }, { 'cache-control': 'public, max-age=60' });
    }

    if (req.method === 'GET' && url.pathname === '/v1/changes') {
      const date = url.searchParams.get('week') || '';
      if (!validDate(date)) return send(res, 400, { error: 'Invalid week date' });
      const saved = await readSnapshot(resolveInside(ROOT, 'changes', monday(date), 'latest.json'));
      if (!saved) return send(res, 404, { error: 'No archived changes for this week' });
      return send(res, 200, { ...saved.data, archivedAt: saved.archivedAt }, { 'cache-control': 'public, max-age=60' });
    }

    if (req.method === 'GET' && url.pathname.startsWith('/v1/assets/')) return readRequestAsset(url, res);

    if (req.method === 'GET' && url.pathname === '/v1/archive-info') {
      const lists = await readSnapshot(resolveInside(ROOT, 'lists', 'latest.json'));
      const changes = await readdir(resolveInside(ROOT, 'changes')).catch((e) => e.code === 'ENOENT' ? [] : Promise.reject(e));
      const [timetables, assets] = await Promise.all([
        countFiles(resolveInside(ROOT, 'timetables'), (name) => name === 'latest.json'),
        countFiles(resolveInside(ROOT, 'assets'), (name) => !name.endsWith('.meta.json') && !name.endsWith('.tmp')),
      ]);
      return send(res, 200, { lists: lists?.archivedAt || null, timetables, changeWeeks: changes.filter(validDate).length, assets });
    }

    if (url.pathname === '/v1/backup-status') {
      if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
      if (Buffer.byteLength(BACKUP_TOKEN) < 32) return send(res, 503, { error: 'Manual backup trigger is not configured' });
      if (!authorizedWithToken(req, BACKUP_TOKEN)) return send(res, 401, { error: 'Unauthorized' });
      return send(res, 200, getArchiveBackupStatus());
    }

    if (url.pathname === '/v1/backup') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
      if (Buffer.byteLength(BACKUP_TOKEN) < 32) return send(res, 503, { error: 'Manual backup trigger is not configured' });
      if (!authorizedWithToken(req, BACKUP_TOKEN)) return send(res, 401, { error: 'Unauthorized' });
      const result = startArchiveBackup('manual');
      return send(res, result.started ? 202 : 409, result.started ? result : { ...result, error: 'A full archive backup is already running.' });
    }

    if (!req.url?.startsWith('/v1/ingest/')) return send(res, 404, { error: 'Not found' });
    if (!['POST', 'PUT'].includes(req.method || '')) return send(res, 405, { error: 'Method not allowed' });
    if (!authorized(req)) return send(res, 401, { error: 'Unauthorized' });

    if (req.method === 'POST' && url.pathname === '/v1/ingest/lists') {
      const data = await jsonBody(req);
      if (!data || !Array.isArray(data.classes) || !Array.isArray(data.teachers) || !Array.isArray(data.rooms)) return send(res, 400, { error: 'Invalid lists payload' });
      const at = await saveSnapshot('lists', '', { classes: data.classes, teachers: data.teachers, rooms: data.rooms });
      return send(res, 201, { ok: true, archivedAt: at });
    }

    if (req.method === 'POST' && url.pathname === '/v1/ingest/timetable') {
      const type = url.searchParams.get('type'), id = url.searchParams.get('id') || '';
      const data = await jsonBody(req);
      if (!validType(type) || !validId(id) || data?.type !== type || data?.id !== id || !Array.isArray(data.hours) || !Array.isArray(data.days) || !Array.isArray(data.lessons)) return send(res, 400, { error: 'Invalid timetable payload' });
      const at = await saveSnapshot('timetables', join(type, id), data);
      return send(res, 201, { ok: true, archivedAt: at });
    }

    if (req.method === 'POST' && url.pathname === '/v1/ingest/changes') {
      const date = url.searchParams.get('week') || '';
      const data = await jsonBody(req);
      if (!validDate(date) || data?.mon !== monday(date) || !data.days || typeof data.days !== 'object' || Array.isArray(data.days)) return send(res, 400, { error: 'Invalid changes payload' });
      const at = await saveSnapshot('changes', monday(date), data);
      return send(res, 201, { ok: true, archivedAt: at });
    }

    if (req.method === 'PUT' && url.pathname.startsWith('/v1/ingest/assets/')) {
      let key;
      try { key = decodeURIComponent(url.pathname.slice('/v1/ingest/assets/'.length)); }
      catch { return send(res, 400, { error: 'Invalid asset path' }); }
      if (!key || key.length > 200 || key.split('/').some((part) => !/^[A-Za-z0-9._-]{1,100}$/.test(part) || part === '.' || part === '..')) return send(res, 400, { error: 'Invalid asset path' });
      const file = resolveInside(ROOT, 'assets', key);
      const content = await body(req, ASSET_LIMIT);
      if (!content.length) return send(res, 400, { error: 'Empty asset' });
      await mkdir(resolve(file, '..'), { recursive: true });
      const temp = `${file}.${randomUUID()}.tmp`;
      await writeFile(temp, content, { mode: 0o600 });
      await rename(temp, file);
      const contentType = String(req.headers['content-type'] || 'application/octet-stream').slice(0, 100);
      const meta = { data: { contentType }, archivedAt: new Date().toISOString() };
      await writeFile(`${file}.meta.json`, JSON.stringify(meta), { mode: 0o600 });
      return send(res, 201, { ok: true, archivedAt: meta.archivedAt });
    }

    return send(res, 404, { error: 'Unknown archive route' });
  } catch (e) {
    console.error('Archive request failed:', e?.message || e);
    return send(res, e.status || 500, { error: e.status ? e.message : 'Archive request failed' });
  }
});

await mkdir(ROOT, { recursive: true });
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  server.listen(PORT, '0.0.0.0', () => console.log(`Archive API listening on 0.0.0.0:${PORT}; storage=${ROOT}`));
  await import('./scheduler.mjs');
}

export { server };
