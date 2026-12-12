import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { processStripeEvent } from '../src/stripe-webhooks.js';
import { consumeRateLimit } from '../src/rate-limit.js';
import { createAccessToken } from '../src/security.js';

const databaseUrl = process.env.DATABASE_URL;

test('PostgreSQL migrations, webhook transactions, deduplication, and invoice snapshots', { skip: !databaseUrl }, async () => {
  const parsed = new URL(databaseUrl);
  if (!parsed.pathname.endsWith('_test')) throw new Error('Integration tests require a database name ending in _test.');
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  try {
    for (const name of ['001_initial.sql', '002_subscription_entitlements.sql', '003_invoice_reconciliation.sql', '004_customer_sessions.sql', '005_rate_limits.sql', '006_order_event_ordering.sql', '007_payment_reversal_ordering.sql']) {
      const sql = await readFile(new URL('../migrations/' + name, import.meta.url), 'utf8');
      await pool.query(sql);
    }
    const suffix = process.pid + '_' + Date.now();
    const paid = { id: 'evt_paid_' + suffix, type: 'checkout.session.completed', created: 1800000000, data: { object: { id: 'cs_' + suffix, mode: 'payment', payment_status: 'paid', customer_email: 'buyer@example.com', payment_intent: 'pi_' + suffix, amount_total: 4900, currency: 'usd' } } };
    assert.deepEqual(await processStripeEvent(pool, paid), { duplicate: false });
    assert.deepEqual(await processStripeEvent(pool, paid), { duplicate: true });
    const order = await pool.query('SELECT o.status,e.status AS entitlement_status FROM orders o JOIN entitlements e ON e.order_id=o.id WHERE o.checkout_session_id=$1', ['cs_' + suffix]);
    assert.equal(order.rowCount, 1);
    assert.equal(order.rows[0].status, 'paid');
    assert.equal(order.rows[0].entitlement_status, 'active');

    const subscription = { id: 'evt_sub_' + suffix, type: 'customer.subscription.updated', created: 1800000010, data: { object: { id: 'sub_' + suffix, customer: 'cus_' + suffix, status: 'active', current_period_end: 1800086400, metadata: { customer_email: 'subscriber@example.com' } } } };
    await processStripeEvent(pool, subscription);
    const invoice = { id: 'evt_invoice_' + suffix, type: 'invoice.payment_failed', created: 1800000020, data: { object: { id: 'in_' + suffix, subscription: 'sub_' + suffix, customer: 'cus_' + suffix, amount_due: 4900, amount_paid: 0, currency: 'usd', attempt_count: 1, next_payment_attempt: 1800003600, period_start: 1800000000, period_end: 1800086400 } } };
    await processStripeEvent(pool, invoice);
    const snapshot = await pool.query('SELECT status,amount_due,attempt_count,next_payment_attempt FROM stripe_invoices WHERE stripe_invoice_id=$1', ['in_' + suffix]);
    assert.equal(snapshot.rowCount, 1);
    assert.equal(snapshot.rows[0].status, 'payment_failed');
    assert.equal(Number(snapshot.rows[0].amount_due), 4900);
    assert.equal(snapshot.rows[0].attempt_count, 1);
    assert.ok(snapshot.rows[0].next_payment_attempt);

    const sessionHash = 'a'.repeat(64);
    const accessHash = 'b'.repeat(64);
    const createdSession = await pool.query(
      'INSERT INTO customer_sessions(token_hash,access_token_hash,customer_email,order_id,expires_at) VALUES($1,$2,$3,(SELECT id FROM orders WHERE checkout_session_id=$4),now()+interval \'1 day\') RETURNING id',
      [sessionHash, accessHash, 'buyer@example.com', 'cs_' + suffix]
    );
    assert.equal(createdSession.rowCount, 1);
    await assert.rejects(
      pool.query(
        'INSERT INTO customer_sessions(token_hash,access_token_hash,customer_email,order_id,expires_at) VALUES($1,$2,$3,(SELECT id FROM orders WHERE checkout_session_id=$4),now()+interval \'1 day\')',
        ['c'.repeat(64), accessHash, 'buyer@example.com', 'cs_' + suffix]
      ),
      (error) => error.code === '23505'
    );

    process.env.ACCESS_TOKEN_SECRET = 'integration-test-secret-with-more-than-thirty-two-bytes';
    process.env.PUBLIC_BASE_URL = 'http://127.0.0.1';
    process.env.STRIPE_SECRET_KEY = 'sk_test_integration';
    const { server, pool: serverPool } = await import('../src/server.js');
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    try {
      const base = 'http://127.0.0.1:' + server.address().port;
      const accessToken = createAccessToken({ orderId: (await pool.query('SELECT id FROM orders WHERE checkout_session_id=$1', ['cs_' + suffix])).rows[0].id, email: 'buyer@example.com', expiresAt: Math.floor(Date.now() / 1000) + 600 }, process.env.ACCESS_TOKEN_SECRET);
      const exchange = await fetch(base + '/api/session/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: accessToken }) });
      assert.equal(exchange.status, 200);
      const cookie = exchange.headers.get('set-cookie');
      assert.match(cookie, /HttpOnly/);
      assert.match(cookie, /Secure/);
      assert.match(cookie, /SameSite=Lax/);
      const session = await fetch(base + '/api/session', { headers: { Cookie: cookie.split(';')[0] } });
      assert.equal(session.status, 200);
      assert.equal((await session.json()).email, 'buyer@example.com');
      const replay = await fetch(base + '/api/session/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: accessToken }) });
      assert.equal(replay.status, 409);
      const outboxBefore = Number((await pool.query("SELECT count(*) FROM email_outbox WHERE delivery_key LIKE 'access-resend:%'")).rows[0].count);
      const resendResponse = await fetch(base + '/api/access/resend', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'buyer@example.com' }) });
      assert.equal(resendResponse.status, 202);
      const resendMessage = (await resendResponse.json()).message;
      assert.equal(Number((await pool.query("SELECT count(*) FROM email_outbox WHERE delivery_key LIKE 'access-resend:%'")).rows[0].count), outboxBefore + 1);
      const unknownResend = await fetch(base + '/api/access/resend', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'nobody@example.com' }) });
      assert.equal(unknownResend.status, 202);
      assert.equal((await unknownResend.json()).message, resendMessage);
      const resendThird = await fetch(base + '/api/access/resend', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'buyer@example.com' }) });
      assert.equal(resendThird.status, 202);
      const resendFourth = await fetch(base + '/api/access/resend', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'buyer@example.com' }) });
      assert.equal(resendFourth.status, 202);
      const resendFifth = await fetch(base + '/api/access/resend', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'buyer@example.com' }) });
      assert.equal(resendFifth.status, 429);
      const subscriptionToken = createAccessToken({ subscriptionId: 'sub_' + suffix, email: 'subscriber@example.com', expiresAt: Math.floor(Date.now() / 1000) + 600 }, process.env.ACCESS_TOKEN_SECRET);
      const subscriptionExchange = await fetch(base + '/api/session/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: subscriptionToken }) });
      assert.equal(subscriptionExchange.status, 200);
      const subscriptionCookie = subscriptionExchange.headers.get('set-cookie').split(';')[0];
      const crossOriginBilling = await fetch(base + '/api/customer/billing-portal', { method: 'POST', headers: { Cookie: subscriptionCookie, Origin: 'https://attacker.example' } });
      assert.equal(crossOriginBilling.status, 403);
      const missingOriginBilling = await fetch(base + '/api/customer/billing-portal', { method: 'POST', headers: { Cookie: subscriptionCookie } });
      assert.equal(missingOriginBilling.status, 403);
      const nativeFetch = globalThis.fetch;
      let billingRequest;
      globalThis.fetch = async (target, options) => {
        if (target === 'https://api.stripe.com/v1/billing_portal/sessions') {
          billingRequest = { target, options };
          return new Response(JSON.stringify({ url: 'https://billing.stripe.test/session' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return nativeFetch(target, options);
      };
      try {
        const billing = await nativeFetch(base + '/api/customer/billing-portal', { method: 'POST', headers: { Cookie: subscriptionCookie, Origin: 'http://127.0.0.1' } });
        assert.equal(billing.status, 200);
        assert.equal((await billing.json()).url, 'https://billing.stripe.test/session');
        assert.equal(billingRequest.target, 'https://api.stripe.com/v1/billing_portal/sessions');
        assert.equal(new URLSearchParams(billingRequest.options.body).get('customer'), 'cus_' + suffix);
        const noSession = await nativeFetch(base + '/api/customer/billing-portal', { method: 'POST', headers: { Origin: 'http://127.0.0.1' } });
        assert.equal(noSession.status, 401);
      } finally {
        globalThis.fetch = nativeFetch;
      }
      const csrfAttempt = await fetch(base + '/api/session/logout', { method: 'POST', headers: { Cookie: cookie.split(';')[0], Origin: 'https://attacker.example' } });
      assert.equal(csrfAttempt.status, 403);
      const missingOriginLogout = await fetch(base + '/api/session/logout', { method: 'POST', headers: { Cookie: cookie.split(';')[0] } });
      assert.equal(missingOriginLogout.status, 403);
      const logout = await fetch(base + '/api/session/logout', { method: 'POST', headers: { Cookie: cookie.split(';')[0], Origin: 'http://127.0.0.1' } });
      assert.equal(logout.status, 200);
      const afterLogout = await fetch(base + '/api/session', { headers: { Cookie: cookie.split(';')[0] } });
      assert.equal(afterLogout.status, 401);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await serverPool.end();
    }

    const rateKey = 'd'.repeat(64);
    assert.equal((await consumeRateLimit(pool, { key: rateKey, limit: 2, windowSeconds: 3600 })).allowed, true);
    assert.equal((await consumeRateLimit(pool, { key: rateKey, limit: 2, windowSeconds: 3600 })).allowed, true);
    const blockedRate = await consumeRateLimit(pool, { key: rateKey, limit: 2, windowSeconds: 3600 });
    assert.equal(blockedRate.allowed, false);
    assert.equal(blockedRate.remaining, 0);
    assert.ok(blockedRate.retryAfterSeconds > 0);

    const stalePaymentFailure = { id: 'evt_payment_stale_' + suffix, type: 'checkout.session.async_payment_failed', created: 1800000000, data: { object: { id: 'cs_' + suffix, mode: 'payment', customer_email: 'buyer@example.com' } } };
    await processStripeEvent(pool, stalePaymentFailure);
    const stillPaid = await pool.query('SELECT status FROM orders WHERE checkout_session_id=$1', ['cs_' + suffix]);
    assert.equal(stillPaid.rows[0].status, 'paid');

    const refund = { id: 'evt_refund_' + suffix, type: 'charge.refunded', created: 1800000030, data: { object: { payment_intent: 'pi_' + suffix, amount: 4900, amount_refunded: 4900, refunded: true } } };
    await processStripeEvent(pool, refund);
    const stalePaidEvent = { id: 'evt_paid_stale_' + suffix, type: 'checkout.session.async_payment_succeeded', created: 1800000030, data: { object: { id: 'cs_' + suffix, mode: 'payment', payment_status: 'paid', customer_email: 'buyer@example.com', payment_intent: 'pi_' + suffix, amount_total: 4900, currency: 'usd' } } };
    await processStripeEvent(pool, stalePaidEvent);
    const refunded = await pool.query('SELECT o.status,e.status AS entitlement_status FROM orders o JOIN entitlements e ON e.order_id=o.id WHERE o.checkout_session_id=$1', ['cs_' + suffix]);
    assert.equal(refunded.rows[0].status, 'refunded');
    assert.equal(refunded.rows[0].entitlement_status, 'revoked');


    const refundFirst = { id: 'evt_refund_first_' + suffix, type: 'charge.refunded', created: 1800000040, data: { object: { payment_intent: 'pi_refund_first_' + suffix, amount: 4900, amount_refunded: 4900, refunded: true } } };
    await processStripeEvent(pool, refundFirst);
    const paidAfterRefund = { id: 'evt_paid_after_refund_' + suffix, type: 'checkout.session.completed', created: 1800000030, data: { object: { id: 'cs_refund_first_' + suffix, mode: 'payment', payment_status: 'paid', customer_email: 'buyer@example.com', payment_intent: 'pi_refund_first_' + suffix, amount_total: 4900, currency: 'usd' } } };
    await processStripeEvent(pool, paidAfterRefund);
    const refundFirstOrder = await pool.query('SELECT status FROM orders WHERE checkout_session_id=$1', ['cs_refund_first_' + suffix]);
    assert.equal(refundFirstOrder.rows[0].status, 'refunded');
    const refundFirstEntitlement = await pool.query('SELECT count(*) FROM entitlements WHERE order_id=(SELECT id FROM orders WHERE checkout_session_id=$1)', ['cs_refund_first_' + suffix]);
    assert.equal(Number(refundFirstEntitlement.rows[0].count), 0);

    const concurrentPaymentIntent = 'pi_concurrent_' + suffix;
    const concurrentCheckout = { id: 'evt_concurrent_paid_' + suffix, type: 'checkout.session.completed', created: 1800000050, data: { object: { id: 'cs_concurrent_' + suffix, mode: 'payment', payment_status: 'paid', customer_email: 'buyer@example.com', payment_intent: concurrentPaymentIntent, amount_total: 4900, currency: 'usd' } } };
    const concurrentRefund = { id: 'evt_concurrent_refund_' + suffix, type: 'charge.refunded', created: 1800000060, data: { object: { payment_intent: concurrentPaymentIntent, amount: 4900, amount_refunded: 4900, refunded: true } } };
    await Promise.all([processStripeEvent(pool, concurrentCheckout), processStripeEvent(pool, concurrentRefund)]);
    const concurrentOrder = await pool.query('SELECT o.status,e.status AS entitlement_status FROM orders o LEFT JOIN entitlements e ON e.order_id=o.id WHERE o.checkout_session_id=$1', ['cs_concurrent_' + suffix]);
    assert.equal(concurrentOrder.rowCount, 1);
    assert.equal(concurrentOrder.rows[0].status, 'refunded');
    assert.notEqual(concurrentOrder.rows[0].entitlement_status, 'active');

    const stale = { id: 'evt_sub_stale_' + suffix, type: 'customer.subscription.updated', created: 1800000005, data: { object: { id: 'sub_' + suffix, customer: 'cus_' + suffix, status: 'past_due', current_period_end: 1800001000, metadata: { customer_email: 'subscriber@example.com' } } } };
    await processStripeEvent(pool, stale);
    const state = await pool.query('SELECT status FROM subscriptions WHERE stripe_subscription_id=$1', ['sub_' + suffix]);
    assert.equal(state.rows[0].status, 'active');
  } finally {
    await pool.end();
  }
});
