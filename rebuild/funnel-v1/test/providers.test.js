import test from 'node:test';
import assert from 'node:assert/strict';
import { createStripeCheckout, createStripeBillingPortal, sendResendEmail } from '../src/providers.js';

test('Stripe Checkout uses testable form contract, auth, and idempotency', async () => {
  let request;
  const url = await createStripeCheckout({
    email: 'buyer@example.com', priceId: 'price_test_123', mode: 'subscription',
    idempotencyKey: 'attempt-0000000001', secretKey: 'sk_test_preview',
    publicBaseUrl: 'https://preview.example.test',
    fetchImpl: async (target, options) => {
      request = { target, options };
      return { ok: true, async json() { return { url: 'https://checkout.stripe.test/session' }; } };
    }
  });
  assert.equal(url, 'https://checkout.stripe.test/session');
  assert.equal(request.target, 'https://api.stripe.com/v1/checkout/sessions');
  assert.equal(request.options.headers.Authorization, 'Bearer sk_test_preview');
  assert.equal(request.options.headers['Idempotency-Key'], 'attempt-0000000001');
  const form = new URLSearchParams(request.options.body);
  assert.equal(form.get('mode'), 'subscription');
  assert.equal(form.get('customer_email'), 'buyer@example.com');
  assert.equal(form.get('subscription_data[metadata][customer_email]'), 'buyer@example.com');
  assert.equal(form.get('line_items[0][price]'), 'price_test_123');
  assert.equal(form.get('success_url'), 'https://preview.example.test/success?session_id={CHECKOUT_SESSION_ID}');
});

test('Stripe Checkout rejects insecure public URLs and provider failures', async () => {
  await assert.rejects(createStripeCheckout({
    email: 'buyer@example.com', priceId: 'price_test', mode: 'payment',
    idempotencyKey: 'attempt-0000000002', secretKey: 'sk_test', publicBaseUrl: 'http://preview.example.test',
    fetchImpl: async () => { throw new Error('must not make request'); }
  }), /HTTPS/);
  await assert.rejects(createStripeCheckout({
    email: 'buyer@example.com', priceId: 'price_test', mode: 'payment',
    idempotencyKey: 'attempt-0000000003', secretKey: 'sk_test', publicBaseUrl: 'https://preview.example.test',
    fetchImpl: async () => ({ ok: false, status: 401, async json() { return { error: 'bad key' }; } })
  }), /Checkout could not be created/);
});

test('Resend request carries provider idempotency and returns message id', async () => {
  let request;
  const id = await sendResendEmail({
    apiKey: 're_test_preview', from: 'Hyperfya <preview@example.test>',
    to: 'buyer@example.com', subject: 'Your access link', html: '<p>Access</p>',
    idempotencyKey: 'course-access:cs_preview_1',
    fetchImpl: async (target, options) => {
      request = { target, options };
      return { ok: true, async json() { return { id: 'email_preview_123' }; } };
    }
  });
  assert.equal(id, 'email_preview_123');
  assert.equal(request.target, 'https://api.resend.com/emails');
  assert.equal(request.options.headers.Authorization, 'Bearer re_test_preview');
  assert.equal(request.options.headers['Idempotency-Key'], 'course-access:cs_preview_1');
  assert.deepEqual(JSON.parse(request.options.body).to, ['buyer@example.com']);
});

test('Resend provider failures are surfaced for outbox retry', async () => {
  await assert.rejects(sendResendEmail({
    apiKey: 're_test_preview', from: 'Hyperfya <preview@example.test>',
    to: 'buyer@example.com', subject: 'Your access link', html: '<p>Access</p>',
    idempotencyKey: 'course-access:cs_preview_2',
    fetchImpl: async () => ({ ok: false, status: 429, async json() { return { message: 'rate limited' }; } })
  }), /HTTP 429/);
});

test('Stripe billing portal is created for the authenticated customer and returns to account', async () => {
  let request;
  const url = await createStripeBillingPortal({
    customerId: 'cus_test_123', returnUrl: 'https://preview.example.test/account',
    secretKey: 'sk_test_preview',
    fetchImpl: async (target, options) => {
      request = { target, options };
      return { ok: true, async json() { return { url: 'https://billing.stripe.test/session' }; } };
    }
  });
  assert.equal(url, 'https://billing.stripe.test/session');
  assert.equal(request.target, 'https://api.stripe.com/v1/billing_portal/sessions');
  assert.equal(request.options.headers.Authorization, 'Bearer sk_test_preview');
  const form = new URLSearchParams(request.options.body);
  assert.equal(form.get('customer'), 'cus_test_123');
  assert.equal(form.get('return_url'), 'https://preview.example.test/account');
});
