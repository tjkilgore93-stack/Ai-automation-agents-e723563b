import test from 'node:test';
import assert from 'node:assert/strict';
import { WebhookDedup } from './dedupe.mjs';

function makeObject() {
  const data = new Map();
  const storage = {
    async transaction(fn) {
      // Serialize transactions like Durable Object SQLite storage.
      const run = (storage.tail || Promise.resolve()).then(() => fn({
        get: async key => data.get(key),
        put: async (key, value) => data.set(key, structuredClone(value)),
        delete: async key => data.delete(key)
      }));
      storage.tail = run.catch(() => {});
      return run;
    }
  };
  return new WebhookDedup({ storage }, {});
}

const post = (object, path, body) => object.fetch(new Request('https://do.test' + path, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
}));

test('atomically admits only one concurrent reservation for a key', async () => {
  const object = makeObject();
  const attempts = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    post(object, '/reserve', { key: 'de11-1', owner: 'owner-token-' + i, now: 1000 })));
  const statuses = await Promise.all(attempts.map(async response => (await response.json()).state));
  assert.equal(statuses.filter(state => state === 'reserved').length, 1);
  assert.equal(statuses.filter(state => state === 'busy').length, 19);
});

test('completed reservations cannot be replayed', async () => {
  const object = makeObject();
  const reservation = await post(object, '/reserve', { key: 'de11-2', owner: 'owner-token-1', now: 1000 });
  assert.equal(reservation.status, 200);
  const completed = await post(object, '/complete', { key: 'de11-2', owner: 'owner-token-1' });
  assert.equal(completed.status, 200);
  const replay = await post(object, '/reserve', { key: 'de11-2', owner: 'owner-token-2', now: 2000 });
  assert.equal((await replay.json()).state, 'complete');
});

test('expired in-flight reservations are marked uncertain for reconciliation', async () => {
  const object = makeObject();
  await post(object, '/reserve', { key: 'de11-3', owner: 'owner-token-1', now: 1000, leaseMs: 10 });
  const retry = await post(object, '/reserve', { key: 'de11-3', owner: 'owner-token-2', now: 2000 });
  assert.deepEqual(await retry.json(), { state: 'reserved', uncertain: true });
});

test('release retains uncertain reservations unless no-write is proven', async () => {
  const object = makeObject();
  await post(object, '/reserve', { key: 'de11-4', owner: 'owner-token-1', now: 1000 });
  const retained = await post(object, '/release', { key: 'de11-4', owner: 'owner-token-1' });
  assert.equal((await retained.json()).retainedForReconciliation, true);
  const next = await post(object, '/reserve', { key: 'de11-4', owner: 'owner-token-2', now: 2000 });
  assert.equal((await next.json()).uncertain, true);
});

test('rejects invalid reservation keys without admitting a write', async () => {
  const object = makeObject();
  for (const key of ['delivery-1', '', 'g', 'a'.repeat(129), '../a', null]) {
    const result = await post(object, '/reserve', { key, owner: 'owner-token-1', now: 1000 });
    assert.equal(result.status, 400);
    assert.equal((await result.json()).error, 'Invalid reservation');
  }
  const valid = await post(object, '/reserve', { key: 'de11-1', owner: 'owner-token-1', now: 1000 });
  assert.equal((await valid.json()).state, 'reserved');
});

test('old owner cannot finalize or release a reclaimed reservation', async () => {
  const object = makeObject();
  const key = 'de11-5';
  await post(object, '/reserve', { key, owner: 'owner-token-1', now: 1000, leaseMs: 10 });
  const retry = await post(object, '/reserve', { key, owner: 'owner-token-2', now: 1010 });
  assert.deepEqual(await retry.json(), { state: 'reserved', uncertain: true });
  assert.equal((await post(object, '/complete', { key, owner: 'owner-token-1' })).status, 409);
  assert.equal((await post(object, '/release', { key, owner: 'owner-token-1', definitiveNoWrite: true })).status, 409);
  assert.equal((await post(object, '/complete', { key, owner: 'owner-token-2' })).status, 200);
  assert.equal((await (await post(object, '/reserve', { key, owner: 'owner-token-3', now: 5000 })).json()).state, 'complete');
});

test('only a proven no-write release permits a clean reservation', async () => {
  const object = makeObject();
  const key = 'de11-6';
  assert.equal((await (await post(object, '/reserve', { key, owner: 'owner-token-1', now: 1000 })).json()).uncertain, false);
  assert.deepEqual(await (await post(object, '/release', { key, owner: 'owner-token-1', definitiveNoWrite: true })).json(),
    { released: true, retainedForReconciliation: false });
  assert.deepEqual(await (await post(object, '/reserve', { key, owner: 'owner-token-2', now: 1001 })).json(),
    { state: 'reserved', uncertain: false });
});
