import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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
const archiveScript = fileURLToPath(new URL('./archive-sync.mjs', import.meta.url));
const running = new Set();
const lastMinute = new Map();

function run(job) {
  if (running.has(job)) {
    console.warn(`[${new Date().toISOString()}] ${job} still running; skipping overlapping trigger`);
    return;
  }
  running.add(job);
  console.log(`[${new Date().toISOString()}] starting ${job}`);
  const isArchive = job.startsWith('archive-');
  const child = spawn(process.execPath, [isArchive ? archiveScript : runScript, isArchive ? job.slice(8) : job], { stdio: 'inherit' });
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

  if (+utc.minute % 5 === 0) matches.push(['heartbeat', stamp(utc)]);
  if (weekday(prague) && prague.minute === '00' && +prague.hour >= 3 && +prague.hour <= 8) matches.push(['daily', stamp(prague)]);
  if (weekday(prague) && +prague.hour >= 6 && +prague.hour <= 17 && +prague.minute % 5 === 0) matches.push(['push', stamp(prague)]);
  if (weekday(utc) && utc.hour === '14' && utc.minute === '30') matches.push(['stats', stamp(utc)]);
  if (prague.hour === '03' && prague.minute === '10') matches.push(['archive-base', stamp(prague)]);
  if (weekday(prague) && +prague.hour >= 6 && +prague.hour <= 17 && +prague.minute % 30 === 0) matches.push(['archive-changes', stamp(prague)]);
  if (!weekday(prague) && ['08:10', '14:10', '20:10'].includes(`${prague.hour}:${prague.minute}`)) matches.push(['archive-changes', stamp(prague)]);

  for (const [job, minute] of matches) {
    if (lastMinute.get(job) === minute) continue;
    lastMinute.set(job, minute);
    run(job);
  }
}

const startedAt = new Date();
const pragueNow = stamp(parts(startedAt, 'Europe/Prague'));
const utcNow = stamp(parts(startedAt, 'UTC'));
lastMinute.set('daily', pragueNow);
lastMinute.set('push', pragueNow);
lastMinute.set('stats', utcNow);
lastMinute.set('heartbeat', utcNow);
lastMinute.set('archive-base', pragueNow);
lastMinute.set('archive-changes', pragueNow);
console.log(`Rozvrh scheduler started at ${startedAt.toISOString()}`);
run('heartbeat');
run('archive-base');
run('archive-changes');
checkSchedule();
setInterval(checkSchedule, 10_000);
