import test from 'node:test';
import assert from 'node:assert/strict';
import { processStripeEvent } from '../src/stripe-webhooks.js';

function fakePool({ duplicate = false } = {}) {
  const statements = [];
  const client = {
    async query(sql, params = []) {
      statements.push({ sql: String(sql), params });
      if (String(sql).includes('INSERT INTO stripe_events')) {
        return { rowCount: duplicate ? 0 : 1, rows: duplicate ? [] : [{ event_id: params[0] }] };
      }
      if (String(sql).includes('INSERT INTO orders') && String(sql).includes('RETURNING id')) {
        return { rowCount: 1, rows: [{ id: 'order-test-1', customer_email: 'buyer@example.com' }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {}
  };
  return { statements, async connect() { return client; } };
}

const event = (type, object, id = 'evt_test_1') => ({
  id, type, created: 1_800_000_000, data: { object }
});

test('duplicate Stripe event is acknowledged without repeating side effects', async () => {
  const pool = fakePool({ duplicate: true });
  const result = await processStripeEvent(pool, event('checkout.session.completed', {
    id: 'cs_test_1', mode: 'payment', payment_status: 'paid', customer_email: 'buyer@example.com'
  }));
  assert.deepEqual(result, { duplicate: true });
  assert.equal(pool.statements.length, 2);
  assert.match(pool.statements[1].sql, /COMMIT/);
});

test('paid one-time checkout creates order, entitlement, and one outbox delivery', async () => {
  const pool = fakePool();
  const result = await processStripeEvent(pool, event('checkout.session.completed', {
    id: 'cs_test_2', mode: 'payment', payment_status: 'paid',
    customer_details: { email: 'buyer@example.com' }, payment_intent: 'pi_test_2',
    amount_total: 4900, currency: 'usd'
  }));
  assert.deepEqual(result, { duplicate: false });
  assert.ok(pool.statements.some(({ sql }) => sql.includes('INSERT INTO orders')));
  assert.ok(pool.statements.some(({ sql }) => sql.includes('INSERT INTO entitlements')));
  assert.ok(pool.statements.some(({ sql }) => sql.includes('INSERT INTO email_outbox')));
  assert.match(pool.statements.at(-1).sql, /COMMIT/);
});

test('unpaid checkout completion does not grant an entitlement', async () => {
  const pool = fakePool();
  await processStripeEvent(pool, event('checkout.session.completed', {
    id: 'cs_test_3', mode: 'payment', payment_status: 'unpaid', customer_email: 'buyer@example.com'
  }));
  assert.equal(pool.statements.some(({ sql }) => sql.includes('INSERT INTO entitlements')), false);
  assert.equal(pool.statements.some(({ sql }) => sql.includes('INSERT INTO email_outbox')), false);
});

test('refund event revokes the matching order entitlement', async () => {
  const pool = fakePool();
  await processStripeEvent(pool, event('charge.refunded', { payment_intent: 'pi_test_4' }));
  const revoke = pool.statements.find(({ sql }) => sql.includes("UPDATE entitlements SET status='revoked'"));
  assert.ok(revoke);
  assert.deepEqual(revoke.params, ['refunded', 'pi_test_4']);
});

test('partial refund does not revoke the full purchase entitlement', async () => {
  const pool = fakePool();
  await processStripeEvent(pool, event('charge.refunded', {
    payment_intent: 'pi_test_partial', amount: 4900, amount_refunded: 1000, refunded: false
  }, 'evt_partial_refund'));
  assert.equal(pool.statements.some(({ sql }) => sql.includes("UPDATE entitlements SET status='revoked'")), false);
});
