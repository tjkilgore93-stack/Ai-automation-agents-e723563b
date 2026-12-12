import test from 'node:test';
import assert from 'node:assert/strict';
import { consumeRateLimit } from '../src/rate-limit.js';

function poolWithCount(count, retryAfterSeconds = 60) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      return { rows: [{ request_count: count, retry_after_seconds: retryAfterSeconds }] };
    }
  };
}

test('rate limiter allows requests within the configured window', async () => {
  const pool = poolWithCount(3, 45);
  const result = await consumeRateLimit(pool, { key: 'a'.repeat(64), limit: 5, windowSeconds: 3600 });
  assert.deepEqual(result, { allowed: true, remaining: 2, retryAfterSeconds: 45 });
  assert.match(pool.calls[0].sql, /ON CONFLICT\(bucket_key\) DO UPDATE/);
  assert.deepEqual(pool.calls[0].params, ['a'.repeat(64), 5, 3600]);
});

test('rate limiter blocks requests after the limit and returns retry guidance', async () => {
  const pool = poolWithCount(6, 120);
  const result = await consumeRateLimit(pool, { key: 'b'.repeat(64), limit: 5, windowSeconds: 3600 });
  assert.deepEqual(result, { allowed: false, remaining: 0, retryAfterSeconds: 120 });
});

test('rate limiter rejects invalid limits and keys', async () => {
  const pool = poolWithCount(1);
  await assert.rejects(consumeRateLimit(pool, { key: '', limit: 5, windowSeconds: 60 }), TypeError);
  await assert.rejects(consumeRateLimit(pool, { key: 'x', limit: 0, windowSeconds: 60 }), TypeError);
});
