import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifyStripeSignature, createAccessToken, verifyAccessToken } from '../src/security.js';

const secret = 'test-secret-that-is-at-least-thirty-two-bytes-long';
test('Stripe signature accepts a valid signed raw payload', () => {
  const raw = Buffer.from('{"id":"evt_test"}');
  const timestamp = 1_800_000_000;
  const digest = createHmac('sha256', 'whsec_test').update(String(timestamp)).update('.').update(raw).digest('hex');
  assert.equal(verifyStripeSignature(raw, `t=${timestamp},v1=${digest}`, 'whsec_test', timestamp), true);
});
test('Stripe signature rejects stale timestamps and altered payloads', () => {
  const raw = Buffer.from('payload');
  const timestamp = 1_800_000_000;
  const digest = createHmac('sha256', 'whsec_test').update(String(timestamp)).update('.').update(raw).digest('hex');
  assert.equal(verifyStripeSignature(raw, `t=${timestamp},v1=${digest}`, 'whsec_test', timestamp + 301), false);
  assert.equal(verifyStripeSignature(Buffer.from('altered'), `t=${timestamp},v1=${digest}`, 'whsec_test', timestamp), false);
});
test('access token is purchase-bound and expires', () => {
  const token = createAccessToken({ orderId: 'order-123', email: 'BUYER@example.com', expiresAt: 1_800_000_100 }, secret);
  assert.deepEqual(verifyAccessToken(token, { secret, nowSeconds: 1_800_000_000 }), { orderId: 'order-123', email: 'buyer@example.com', expiresAt: 1_800_000_100 });
  assert.equal(verifyAccessToken(token, { secret, nowSeconds: 1_800_000_101 }), null);
  assert.equal(verifyAccessToken(token + 'x', { secret, nowSeconds: 1_800_000_000 }), null);
});

test('access token can be subscription-bound and expires', () => {
  const token = createAccessToken({ subscriptionId: 'sub-123', email: 'SUBSCRIBER@example.com', expiresAt: 1_800_000_100 }, secret);
  assert.deepEqual(verifyAccessToken(token, { secret, nowSeconds: 1_800_000_000 }), { subscriptionId: 'sub-123', email: 'subscriber@example.com', expiresAt: 1_800_000_100 });
  assert.equal(verifyAccessToken(token, { secret, nowSeconds: 1_800_000_101 }), null);
  assert.throws(() => createAccessToken({ orderId: 'order-1', subscriptionId: 'sub-1', email: 'a@example.com', expiresAt: 1_800_000_100 }, secret));
});
