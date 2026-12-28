// Test-only subprocess. No credentials, sockets, hosted services, or real API
// calls. Separate SQLite files persist the reservation and mock provider effect
// across real process death. The storage adapter models a serialized atomic
// transaction; it is NOT a Cloudflare Durable Object runtime.
import { DatabaseSync } from 'node:sqlite';
import { generateKeyPairSync, createHmac } from 'node:crypto';
import { join } from 'node:path';
import { handleRequest, WebhookDedup } from './worker.mjs';

const [directory, mode, nowString, label, prString = '7'] = process.argv.slice(2);
if (!process.send || !directory || !label) throw new Error('Test fixture requires IPC and a disposable directory');
const now = Number(nowString);
const pr = Number(prString);
const reservationDb = new DatabaseSync(join(directory, 'reservation.sqlite'));
const providerDb = new DatabaseSync(join(directory, 'provider.sqlite'));
for (const db of [reservationDb, providerDb]) db.exec('PRAGMA busy_timeout=10000; PRAGMA synchronous=FULL;');
reservationDb.exec('CREATE TABLE IF NOT EXISTS reservations(namespace TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(namespace,key))');
providerDb.exec('CREATE TABLE IF NOT EXISTS calls(label TEXT, kind TEXT, pr INTEGER); CREATE TABLE IF NOT EXISTS reviews(pr INTEGER, app INTEGER, body TEXT)');
const record = kind => providerDb.prepare('INSERT INTO calls VALUES(?,?,?)').run(label, kind, pr);
const storageFor = namespace => ({
  async transaction(fn) {
    reservationDb.exec('BEGIN IMMEDIATE');
    try {
      const tx = {
        get: async key => {
          const row = reservationDb.prepare('SELECT value FROM reservations WHERE namespace=? AND key=?').get(namespace, key);
          return row ? JSON.parse(row.value) : undefined;
        },
        put: async (key, value) => reservationDb.prepare('INSERT INTO reservations VALUES(?,?,?) ON CONFLICT(namespace,key) DO UPDATE SET value=excluded.value').run(namespace, key, JSON.stringify(value)),
        delete: async key => reservationDb.prepare('DELETE FROM reservations WHERE namespace=? AND key=?').run(namespace, key)
      };
      const result = await fn(tx);
      reservationDb.exec('COMMIT');
      return result;
    } catch (error) {
      reservationDb.exec('ROLLBACK');
      throw error;
    }
  }
});
const binding = {
  idFromName: name => name,
  get(namespace) {
    const object = new WebhookDedup({ storage: storageFor(namespace) }, {});
    return { async fetch(url, init) {
      const pathname = new URL(url).pathname;
      const body = JSON.parse(init.body);
      // Deterministic synthetic clock only; no production code modifications.
      if (pathname === '/reserve') Object.assign(body, { now, leaseMs: 120000 });
      const response = await object.fetch(new Request(url, { ...init, body: JSON.stringify(body) }));
      if (pathname === '/complete' && mode === 'completion_ack_lost') throw new Error('completion acknowledgement lost');
      return response;
    }};
  }
};

const appId = '12345';
const secret = 'test-only-webhook-secret';
const repository = 'fixture/isolated';
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const env = {
  GH_STACK_DEDUPE: binding, GITHUB_APP_ID: appId, GITHUB_APP_INSTALLATION_ID: '67890',
  GITHUB_APP_PRIVATE_KEY: privateKey, GITHUB_WEBHOOK_SECRET: secret, ALLOWED_REPOSITORY: repository
};
const payload = JSON.stringify({ action: 'opened', installation: { id: 67890 }, repository: { full_name: repository },
  pull_request: { number: pr, base: { ref: 'main' }, head: { sha: 'a'.repeat(40) } } });
const request = new Request('https://test.invalid/webhook', { method: 'POST', body: payload, headers: {
  'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', secret).update(payload).digest('hex'),
  'X-GitHub-Event': 'pull_request', 'X-GitHub-Delivery': label
}});
const checkpoint = phase => new Promise(resolve => {
  process.once('message', message => { if (message === 'continue') resolve(); });
  process.send({ type: 'checkpoint', phase });
});
const reviewPath = '/repos/fixture/isolated/pulls/' + pr + '/reviews';
const mockFetch = async (url, init = {}) => {
  const u = new URL(url);
  if (u.origin !== 'https://api.github.com') throw new Error('Unexpected mock destination');
  if (u.pathname === '/app/installations/67890/access_tokens' && init.method === 'POST') {
    record('token');
    return Response.json({ token: 'test-only-token' });
  }
  if (init.headers.Authorization !== 'Bearer test-only-token') throw new Error('Unexpected mock authorization');
  if (u.pathname === reviewPath && u.searchParams.has('page') && !init.method) {
    record('list');
    const reviews = mode === 'hide_marker' ? [] : providerDb.prepare('SELECT app, body FROM reviews WHERE pr=?').all(pr)
      .map(row => ({ performed_via_github_app: { id: row.app }, body: row.body }));
    if (mode === 'foreign_marker') reviews.push({
      performed_via_github_app: { id: 99999 }, body: '<!-- gh-stack-app:pull-request-opened --> untrusted'
    });
    return Response.json(reviews);
  }
  if (u.pathname === reviewPath && init.method === 'POST') {
    const review = JSON.parse(init.body);
    if (review.event !== 'COMMENT' || review.commit_id !== 'a'.repeat(40)) throw new Error('Unexpected mock action');
    record('post-attempt');
    if (mode === 'pause_before_commit') await checkpoint('before-provider-commit');
    if (mode === 'lose_without_commit') throw new Error('simulated unknown transport outcome');
    providerDb.prepare('INSERT INTO reviews VALUES(?,?,?)').run(pr, Number(appId), review.body);
    if (mode === 'pause_after_commit') await checkpoint('after-provider-commit');
    return Response.json({ id: 1 }, { status: 201 });
  }
  throw new Error('Unexpected mock request: ' + u.pathname);
};
let result;
try {
  const response = await handleRequest(request, env, mockFetch);
  const body = await response.text();
  result = { type: 'result', status: response.status, body };
} catch (error) {
  result = { type: 'result', error: error.message };
} finally {
  reservationDb.close();
  providerDb.close();
}
process.send(result, () => process.disconnect());
