import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const kind = process.argv[2];
if (!['base', 'changes', 'full'].includes(kind)) {
  console.error('Usage: node archive-sync.mjs <base|changes|full>');
  process.exit(2);
}

const siteUrl = new URL(process.env.SITE_URL || '');
if (siteUrl.protocol !== 'https:' || siteUrl.username || siteUrl.password || siteUrl.pathname !== '/' || siteUrl.search || siteUrl.hash) {
  throw new Error('SITE_URL must be an HTTPS Pages origin without credentials, path, query, or fragment.');
}
const site = siteUrl.origin;
const archiveUrl = new URL(process.env.ARCHIVE_LOCAL_URL || 'http://127.0.0.1:8787');
if (archiveUrl.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(archiveUrl.hostname) || archiveUrl.pathname !== '/' || archiveUrl.search || archiveUrl.hash) {
  throw new Error('ARCHIVE_LOCAL_URL must be a local HTTP origin.');
}
const archive = archiveUrl.origin;
const key = process.env.AUTOPRINT_KEY || '';
const token = process.env.ARCHIVE_TOKEN || '';
if (!site || !key || !token) throw new Error('Set SITE_URL, AUTOPRINT_KEY, and ARCHIVE_TOKEN.');

async function getJson(url, headers = {}) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(45_000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw new Error(`${new URL(url).pathname} failed (HTTP ${response.status}): ${data.error || 'invalid response'}`);
  return data;
}

async function postJson(path, data) {
  const response = await fetch(`${archive}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(45_000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Archive upload ${path} failed (HTTP ${response.status}): ${result.error || 'invalid response'}`);
}

async function syncBase() {
  const lists = await getJson(`${site}/api/lists`);
  await postJson('/v1/ingest/lists', lists);
  const items = Object.entries({ Class: lists.classes, Teacher: lists.teachers, Room: lists.rooms })
    .flatMap(([type, records]) => (records || []).map(({ id }) => ({ type, id })));
  let next = 0, saved = 0, failed = [];
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      try {
        const query = new URLSearchParams(item);
        const data = await getJson(`${site}/api/timetable?${query}`);
        const dest = `/v1/ingest/timetable?${query}`;
        await postJson(dest, data);
        saved++;
      } catch (e) {
        failed.push(`${item.type}/${item.id}: ${e.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
  const assets = JSON.parse(await readFile(fileURLToPath(new URL('./archive-assets.json', import.meta.url)), 'utf8'));
  for (const asset of assets) {
    try {
      const response = await fetch(new URL(`/${asset.split('/').map(encodeURIComponent).join('/')}`, site), { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await fetch(`${archive}/v1/ingest/assets/${asset.split('/').map(encodeURIComponent).join('/')}`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${token}`, 'content-type': response.headers.get('content-type') || 'application/octet-stream' },
        body: await response.arrayBuffer(),
        signal: AbortSignal.timeout(30_000),
      });
      if (!result.ok) throw new Error(`archive HTTP ${result.status}`);
    } catch (e) {
      failed.push(`asset ${asset}: ${e.message}`);
    }
  }
  return { kind: 'base', lists: true, timetables: saved, total: items.length, assets: assets.length, failed };
}

async function syncChanges() {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(new Date());
  const data = await getJson(`${site}/api/changes?week=${date}`, { 'x-key': key, 'x-archive-sync': '1' });
  await postJson(`/v1/ingest/changes?week=${date}`, data);
  return { kind: 'changes', week: data.mon, days: Object.keys(data.days || {}).length, archivedAt: new Date().toISOString() };
}

if (kind === 'base') {
  const result = await syncBase();
  console.log(JSON.stringify(result, null, 2));
  if (!result.timetables || result.failed.length) process.exitCode = 1;
} else if (kind === 'changes') {
  console.log(JSON.stringify(await syncChanges(), null, 2));
} else {
  let base, changes;
  try {
    base = await syncBase();
  } catch (error) {
    base = { kind: 'base', error: error.message, timetables: 0, total: 0, assets: 0, failed: [] };
  }
  try {
    changes = await syncChanges();
  } catch (error) {
    changes = { kind: 'changes', error: error.message };
  }
  console.log(JSON.stringify({ kind: 'full', base, changes }, null, 2));
  if (!base.timetables || base.failed.length || changes.error) process.exitCode = 1;
}
