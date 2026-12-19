#!/usr/bin/env node
const job = process.argv[2];
if (!['daily', 'push', 'stats', 'heartbeat'].includes(job)) {
  console.error('Usage: node schedule.mjs <daily|push|stats|heartbeat>');
  process.exit(2);
}

const workerUrl = process.env.WORKER_URL;
const key = process.env.AUTOPRINT_KEY;
if (!workerUrl || !key) {
  console.error('Set WORKER_URL and AUTOPRINT_KEY in the environment.');
  process.exit(2);
}

let endpoint;
try {
  endpoint = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(workerUrl) ? workerUrl : `https://${workerUrl}`);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) throw new Error();
} catch {
  console.error('WORKER_URL must be an HTTPS URL without embedded credentials.');
  process.exit(2);
}

endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, '')}/schedule`;
endpoint.search = '';
endpoint.hash = '';

try {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-key': key },
    body: JSON.stringify({ job }),
    signal: AbortSignal.timeout(5 * 60 * 1000),
  });
  const text = await response.text();
  let result;
  try { result = JSON.parse(text); }
  catch { throw new Error(`Worker returned non-JSON (HTTP ${response.status}): ${text.slice(0, 300)}`); }
  console.log(JSON.stringify(result, null, 2));
  if (!response.ok) process.exitCode = 1;
} catch (error) {
  console.error(`Scheduled ${job} failed: ${error.message}`);
  process.exitCode = 1;
}
