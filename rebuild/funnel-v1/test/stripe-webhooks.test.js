import test from 'node:test';
import assert from 'node:assert/strict';
import { processStripeEvent } from '../src/stripe-webhooks.js';

function fakePool({ duplicate = false } = {}) {
  const statements = [];
  let reversal = null;
  const client = {
    async query(sql, params = []) {
      statements.push({ sql: String(sql), params });
      if (String(sql).includes('INSERT INTO payment_reversals')) { reversal = { status: params[1] }; return { rowCount: 1, rows: [] }; }
      if (String(sql).includes('SELECT status FROM payment_reversals')) return { rowCount: reversal ? 1 : 0, rows: reversal ? [reversal] : [] };
      if (String(sql).includes('INSERT INTO stripe_events')) {
        return { rowCount: duplicate ? 0 : 1, rows: duplicate ? [] : [{ event_id: params[0] }] };
      }
      if (String(sql).includes('SELECT customer_email,status,current_period_end FROM subscriptions')) { return { rowCount: 1, rows: [{ customer_email: 'subscriber@example.com', status: 'active', current_period_end: new Date(1_800_086_400 * 1000) }] }; }
      if (String(sql).includes('UPDATE orders') && String(sql).includes('RETURNING id')) return { rowCount: 1, rows: [{ id: 'order-test-1' }] };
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
  assert.equal(pool.statements.length, 3);
  assert.match(pool.statements[2].sql, /COMMIT/);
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
  await processStripeEvent(pool, event('charge.refunded', { payment_intent: 'pi_test_4', amount: 4900, amount_refunded: 4900, refunded: true }));
  const revoke = pool.statements.find(({ sql }) => sql.includes("UPDATE entitlements SET status='revoked'"));
  assert.ok(revoke);
  assert.deepEqual(revoke.params, ['refunded', ['order-test-1']]);
});


test('checkout and reversal events take the same payment-intent transaction lock', async () => {
  const pool = fakePool();
  const paymentIntent = 'pi_serialized_1';
  await processStripeEvent(pool, event('checkout.session.completed', {
    id: 'cs_serialized_1', mode: 'payment', payment_status: 'paid',
    customer_email: 'buyer@example.com', payment_intent: paymentIntent
  }, 'evt_serialized_paid'));
  await processStripeEvent(pool, event('charge.refunded', {
    payment_intent: paymentIntent, amount: 4900, amount_refunded: 4900, refunded: true
  }, 'evt_serialized_refund'));
  const locks = pool.statements.filter(({ sql }) => sql.includes('pg_advisory_xact_lock'));
  assert.equal(locks.length, 2);
  assert.deepEqual(locks.map(({ params }) => params[0]), [paymentIntent, paymentIntent]);
});

test('full refund received before checkout is retained and prevents later access grant', async () => {
  const pool = fakePool();
  await processStripeEvent(pool, event('charge.refunded', {
    payment_intent: 'pi_refund_first', amount: 4900, amount_refunded: 4900, refunded: true
  }, 'evt_refund_first'));
  await processStripeEvent(pool, event('checkout.session.completed', {
    id: 'cs_refund_first', mode: 'payment', payment_status: 'paid',
    customer_email: 'buyer@example.com', payment_intent: 'pi_refund_first'
  }, 'evt_paid_after_refund'));
  assert.ok(pool.statements.some(({ sql }) => sql.includes('INSERT INTO payment_reversals')));
  const reversalLookup = pool.statements.find(({ sql }) => sql.includes('SELECT status FROM payment_reversals'));
  assert.match(reversalLookup.sql, /WHERE payment_intent_id=\$1/);
  assert.doesNotMatch(reversalLookup.sql, /event_created_at/);
  assert.ok(pool.statements.some(({ sql, params }) => sql.includes('SELECT status FROM payment_reversals') && params[0] === 'pi_refund_first'));
  assert.equal(pool.statements.some(({ sql }) => sql.includes('INSERT INTO entitlements')), false);
  assert.equal(pool.statements.some(({ sql }) => sql.includes('INSERT INTO email_outbox') && sql.includes('course-access')), false);
});

test('partial refund does not revoke the full purchase entitlement', async () => {
  const pool = fakePool();
  await processStripeEvent(pool, event('charge.refunded', {
    payment_intent: 'pi_test_partial', amount: 4900, amount_refunded: 1000, refunded: false
  }, 'evt_partial_refund'));
  assert.equal(pool.statements.some(({ sql }) => sql.includes("UPDATE entitlements SET status='revoked'")), false);
});

test('subscription lifecycle event upserts ordered subscription and entitlement state', async () => {
  const pool = fakePool();
  await processStripeEvent(pool, event('customer.subscription.updated', {
    id: 'sub_test_1', customer: 'cus_test_1', status: 'active',
    current_period_end: 1_800_086_400, cancel_at_period_end: true,
    metadata: { customer_email: 'subscriber@example.com' }
  }, 'evt_sub_updated'));
  const upsert = pool.statements.find(({ sql }) => sql.includes('INSERT INTO subscriptions'));
  assert.ok(upsert);
  assert.match(upsert.sql, /last_event_created IS NULL OR EXCLUDED\.last_event_created > subscriptions\.last_event_created/);
  assert.deepEqual(upsert.params, ['sub_test_1','cus_test_1','subscriber@example.com','active',true,1_800_086_400,1_800_000_000]);
  const entitlement = pool.statements.find(({ sql }) => sql.includes('INSERT INTO subscription_entitlements'));
  assert.ok(entitlement);
  assert.match(entitlement.sql, /status IN \('active','trialing'\)/);
});

test('invoice payment result is durably associated with its subscription', async () => {
  const pool = fakePool();
  await processStripeEvent(pool, event('invoice.payment_failed', {
    id: 'in_test_1', subscription: 'sub_test_2'
  }, 'evt_invoice_failed'));
  const invoice = pool.statements.find(({ sql }) => sql.includes('INSERT INTO invoice_events'));
  assert.ok(invoice);
  assert.deepEqual(invoice.params, ['evt_invoice_failed','in_test_1','sub_test_2','payment_failed',1_800_000_000]);
  const snapshot = pool.statements.find(({ sql }) => sql.includes('INSERT INTO stripe_invoices'));
  assert.ok(snapshot);
  assert.match(snapshot.sql, /last_event_created IS NULL OR EXCLUDED\.last_event_created > stripe_invoices\.last_event_created/);
  assert.deepEqual(snapshot.params, ['in_test_1','sub_test_2',null,'payment_failed',null,null,null,0,null,null,null,1_800_000_000]);
});

test('active subscription queues one period-bound access email', async () => {
  const pool = fakePool();
  await processStripeEvent(pool, event('customer.subscription.updated', {
    id: 'sub_access_1', customer: 'cus_access_1', status: 'active', current_period_end: 1_800_086_400,
    metadata: { customer_email: 'subscriber@example.com' }
  }, 'evt_sub_access'));
  const delivery = pool.statements.find(({ sql }) => sql.includes('INSERT INTO email_outbox'));
  assert.ok(delivery);
  assert.equal(delivery.params[0], 'subscription-access:sub_access_1:1800086400');
  assert.equal(delivery.params[1], 'subscriber@example.com');
  assert.match(delivery.params[2], /subscriptionId/);
});

test('delayed payment success repairs placeholder customer identity from failed checkout', async () => {
  const pool = fakePool();
  await processStripeEvent(pool, event('checkout.session.async_payment_failed', {
    id: 'cs_delayed_1', mode: 'payment', customer_email: null
  }, 'evt_delayed_failed'));
  await processStripeEvent(pool, event('checkout.session.async_payment_succeeded', {
    id: 'cs_delayed_1', mode: 'payment', payment_status: 'paid', customer_email: 'buyer@example.com',
    payment_intent: 'pi_delayed_1', amount_total: 4900, currency: 'usd'
  }, 'evt_delayed_paid'));
  const successUpsert = pool.statements.find(({ sql, params }) => sql.includes('INSERT INTO orders') && params[0] === 'cs_delayed_1' && params[2] === 'buyer@example.com');
  assert.ok(successUpsert);
  assert.match(successUpsert.sql, /customer_email=CASE WHEN EXCLUDED\.customer_email <> 'unknown' THEN EXCLUDED\.customer_email ELSE orders\.customer_email END/);
  assert.match(successUpsert.sql, /payment_intent_id=COALESCE\(EXCLUDED\.payment_intent_id,orders\.payment_intent_id\)/);
  assert.ok(pool.statements.some(({ sql, params }) => sql.includes('INSERT INTO email_outbox') && params[1] === 'buyer@example.com'));
});
