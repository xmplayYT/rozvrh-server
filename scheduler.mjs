import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startArchiveBackup } from './archive-backup.mjs';
import { isDailyStartupTime, isWithinServiceHours } from './schedule-window.mjs';

if (!process.env.WORKER_URL || !process.env.AUTOPRINT_KEY || !process.env.SITE_URL || !process.env.ARCHIVE_TOKEN) {
  throw new Error('Set WORKER_URL, AUTOPRINT_KEY, SITE_URL, and ARCHIVE_TOKEN in the Compose .env file.');
}

const parts = (date, timeZone) => Object.fromEntries(
  new Intl.DateTimeFormat('en-GB', {
    timeZone,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date).map(({ type, value }) => [type, value])
);
const stamp = (p) => `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
const runScript = fileURLToPath(new URL('./schedule.mjs', import.meta.url));
const running = new Set();
const lastMinute = new Map();

function run(job) {
  if (job === 'archive-full') {
    const result = startArchiveBackup('scheduled');
    if (!result.started) console.warn(`[${new Date().toISOString()}] archive-full already running`);
    return;
  }
  if (running.has(job)) {
    console.warn(`[${new Date().toISOString()}] ${job} still running; skipping overlapping trigger`);
    return;
  }
  running.add(job);
  console.log(`[${new Date().toISOString()}] starting ${job}`);
  const child = spawn(process.execPath, [runScript, job], { stdio: 'inherit' });
  child.on('error', (error) => {
    console.error(`${job} could not start: ${error.message}`);
    running.delete(job);
  });
  child.on('exit', (code, signal) => {
    console.log(`${job} finished (exit=${code ?? 'null'}, signal=${signal ?? 'none'})`);
    running.delete(job);
  });
}

function checkSchedule() {
  const now = new Date();
  const prague = parts(now, 'Europe/Prague');
  const utc = parts(now, 'UTC');
  const weekday = (p) => !['Sat', 'Sun'].includes(p.weekday);
  const matches = [];
  const serviceOpen = isWithinServiceHours(prague);

  if (serviceOpen && +utc.minute % 5 === 0) matches.push(['heartbeat', stamp(utc)]);
  if (serviceOpen && weekday(prague) && prague.minute === '00' && +prague.hour >= 5 && +prague.hour <= 8) matches.push(['daily', stamp(prague)]);
  if (serviceOpen && weekday(prague) && +prague.hour >= 6 && +prague.hour <= 17 && +prague.minute % 5 === 0) matches.push(['push', stamp(prague)]);
  if (serviceOpen && weekday(utc) && utc.hour === '14' && utc.minute === '30') matches.push(['stats', stamp(utc)]);
  if (serviceOpen && +prague.minute % 30 === 0) matches.push(['archive-full', stamp(prague)]);

  for (const [job, minute] of matches) {
    if (lastMinute.get(job) === minute) continue;
    lastMinute.set(job, minute);
    run(job);
  }
}

const startedAt = new Date();
const pragueParts = parts(startedAt, 'Europe/Prague');
const pragueNow = stamp(pragueParts);
const utcNow = stamp(parts(startedAt, 'UTC'));
lastMinute.set('daily', pragueNow);
lastMinute.set('push', pragueNow);
lastMinute.set('stats', utcNow);
lastMinute.set('heartbeat', utcNow);
lastMinute.set('archive-full', pragueNow);
console.log(`Rozvrh scheduler started at ${startedAt.toISOString()}`);
if (isWithinServiceHours(pragueParts)) {
  run('heartbeat');
  run('archive-full');
  if (!['Sat', 'Sun'].includes(pragueParts.weekday) && isDailyStartupTime(pragueParts)) run('daily');
}
checkSchedule();
setInterval(checkSchedule, 10_000);
