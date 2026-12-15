import test from 'node:test';
import assert from 'node:assert/strict';
import { before, after } from 'node:test';
import { once } from 'node:events';
import { createHmac } from 'node:crypto';
import { accessToken, fetchCurrentStripeInvoice, fetchCurrentStripeSubscription, retainProcessedWebhookEvents, server, upsertSubscription } from './server.js';

process.env.COURSE_ACCESS_SECRET ||= 'test-course-access-secret-with-more-than-32-bytes';

let origin;

before(async () => {
  server.listen(0);
  await once(server, 'listening');
  const address = server.address();
  origin = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  server.close();
  await once(server, 'close');
});

async function request(path, options) {
  const response = await fetch(new URL(path, origin), options);
  return { response, data: await response.json() };
}

test('access tokens are deterministic and email-normalized', () => {
  assert.equal(accessToken('USER@example.com'), accessToken('user@example.com'));
  assert.notEqual(accessToken('one@example.com'), accessToken('two@example.com'));
});

test('access tokens fail closed when the configured secret is missing or too short', () => {
  const originalSecret = process.env.COURSE_ACCESS_SECRET;
  try {
    delete process.env.COURSE_ACCESS_SECRET;
    assert.throws(() => accessToken('user@example.com'), /Course access is not configured/);
    process.env.COURSE_ACCESS_SECRET = 'short-secret';
    assert.throws(() => accessToken('user@example.com'), /Course access is not configured/);
  } finally {
    if (originalSecret === undefined) delete process.env.COURSE_ACCESS_SECRET;
    else process.env.COURSE_ACCESS_SECRET = originalSecret;
  }
});


test('subscription snapshots are inserted and updated without duplicating subscription IDs', () => {
  const store = {
    subscriptions: [{
      subscriptionId: 'sub_test_123',
      lastSubscriptionEventCreated: 1_800_000_001,
      lastInvoiceEventCreated: 1_800_000_001,
    }],
  };
  upsertSubscription(store, {
    id: 'sub_test_123',
    customer: 'cus_test_123',
    status: 'active',
    current_period_end: 1_800_000_000,
    cancel_at_period_end: false,
    items: { data: [{ price: { id: 'price_monthly_test' } }] }
  });
  upsertSubscription(store, {
    id: 'sub_test_123',
    customer: 'cus_test_123',
    status: 'canceled',
    current_period_end: 1_800_000_000,
    cancel_at_period_end: true,
    items: { data: [{ price: { id: 'price_monthly_test' } }] }
  });
  assert.equal(store.subscriptions.length, 1);
  assert.equal(store.subscriptions[0].status, 'canceled');
  assert.equal(store.subscriptions[0].priceId, 'price_monthly_test');
  assert.equal(store.subscriptions[0].cancelAtPeriodEnd, true);
  assert.equal('lastSubscriptionEventCreated' in store.subscriptions[0], false);
  assert.equal('lastInvoiceEventCreated' in store.subscriptions[0], false);
});

test('Stripe reconciliation reads canonical subscription state from the API', async () => {
  const originalSecret = process.env.STRIPE_SECRET_KEY;
  const originalFetch = globalThis.fetch;
  process.env.STRIPE_SECRET_KEY = 'sk_test_reconciliation';
  let captured;
  globalThis.fetch = async (url, options = {}) => {
    captured = { url: String(url), options };
    return new Response(JSON.stringify({
      id: 'sub_reconcile_123',
      status: 'active',
      cancel_at_period_end: false,
      current_period_end: 1_900_000_000,
      items: { data: [{ price: { id: 'price_current' } }] },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const current = await fetchCurrentStripeSubscription('sub_reconcile_123');
    assert.equal(current.status, 'active');
    assert.equal(captured.url, 'https://api.stripe.com/v1/subscriptions/sub_reconcile_123');
    assert.equal(captured.options.method, 'GET');
    assert.equal(captured.options.headers.Authorization, 'Bearer sk_test_reconciliation');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalSecret === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = originalSecret;
  }
});

test('Stripe invoice reconciliation retrieves the latest invoice by ID', async () => {
  const originalSecret = process.env.STRIPE_SECRET_KEY;
  const originalFetch = globalThis.fetch;
  process.env.STRIPE_SECRET_KEY = 'sk_test_reconciliation';
  let capturedUrl;
  globalThis.fetch = async (url) => {
    capturedUrl = String(url);
    return new Response(JSON.stringify({ id: 'in_reconcile_123', status: 'paid' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    const current = await fetchCurrentStripeInvoice('in_reconcile_123');
    assert.equal(current.status, 'paid');
    assert.equal(capturedUrl, 'https://api.stripe.com/v1/invoices/in_reconcile_123');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalSecret === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = originalSecret;
  }
});

test('Stripe reconciliation treats deleted resources as absent and transient provider errors as retryable', async () => {
  const originalSecret = process.env.STRIPE_SECRET_KEY;
  const originalFetch = globalThis.fetch;
  process.env.STRIPE_SECRET_KEY = 'sk_test_reconciliation';

  try {
    globalThis.fetch = async () => new Response('{"error":"not found"}', { status: 404 });
    assert.equal(await fetchCurrentStripeSubscription('sub_missing_123'), null);

    globalThis.fetch = async () => new Response('{"error":"temporary"}', { status: 503 });
    await assert.rejects(
      fetchCurrentStripeInvoice('in_temporary_123'),
      (error) => error.status === 503,
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalSecret === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = originalSecret;
  }
});

test('Stripe webhook event ledger migrates legacy IDs and expires records only after 45 days', () => {
  const now = Date.parse('2026-12-08T00:00:00.000Z');
  const retained = retainProcessedWebhookEvents([
    'legacy-event-id',
    { id: 'recent-event-id', processedAt: new Date(now - 20 * 24 * 60 * 60 * 1000).toISOString() },
    { id: 'expired-event-id', processedAt: new Date(now - 46 * 24 * 60 * 60 * 1000).toISOString() },
    { id: 'invalid-timestamp-event-id', processedAt: 'not-a-date' },
  ], now);

  assert.deepEqual(retained.map((entry) => entry.id), [
    'legacy-event-id',
    'recent-event-id',
    'invalid-timestamp-event-id',
  ]);
  assert.equal(retained[0].processedAt, new Date(now).toISOString());
  assert.equal(retained[2].processedAt, new Date(now).toISOString());
});

test('malformed JSON returns a controlled 400 response', async () => {
  const { response, data } = await request('/api/leads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"email":'
  });

  assert.equal(response.status, 400);
  assert.deepEqual(data, { error: 'Invalid JSON body.' });
});

test('non-object JSON bodies return a controlled 400 response', async () => {
  const { response, data } = await request('/api/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(['user@example.com'])
  });

  assert.equal(response.status, 400);
  assert.deepEqual(data, { error: 'Request body must be a JSON object.' });
});

test('request bodies larger than 100 KB are rejected based on byte size', async () => {
  const { response, data } = await request('/api/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'é'.repeat(50_001) })
  });

  assert.equal(response.status, 413);
  assert.deepEqual(data, { error: 'Request body is too large.' });
});

test('Stripe webhook returns retryable 503 when its signing secret is not configured', async () => {
  const originalSecret = process.env.STRIPE_WEBHOOK_SECRET;
  delete process.env.STRIPE_WEBHOOK_SECRET;
  try {
    const { response, data } = await request('/api/stripe/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'evt_unconfigured', type: 'checkout.session.completed', data: { object: {} } })
    });
    assert.equal(response.status, 503);
    assert.deepEqual(data, { error: 'Payment webhook is not configured.' });
  } finally {
    if (originalSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = originalSecret;
  }
});

test('Stripe webhook rejects payloads without an event ID after signature verification', async () => {
  const originalSecret = process.env.STRIPE_WEBHOOK_SECRET;
  process.env.STRIPE_WEBHOOK_SECRET = 'test-webhook-secret';
  const raw = JSON.stringify({ type: 'checkout.session.completed', data: { object: {} } });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET)
    .update(`${timestamp}.${raw}`)
    .digest('hex');
  try {
    const { response, data } = await request('/api/stripe/webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': `t=${timestamp},v1=${signature}`
      },
      body: raw
    });
    assert.equal(response.status, 400);
    assert.deepEqual(data, { error: 'Invalid Stripe event payload.' });
  } finally {
    if (originalSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = originalSecret;
  }
});

test('Stripe webhook rejects live events when the configured API key is test mode', async () => {
  const originals = {
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
    apiKey: process.env.STRIPE_SECRET_KEY,
  };
  const originalFetch = globalThis.fetch;
  process.env.STRIPE_WEBHOOK_SECRET = 'test-webhook-secret';
  process.env.STRIPE_SECRET_KEY = 'sk_test_mode_guard';
  const event = {
    id: 'evt_live_mode_mismatch',
    type: 'customer.subscription.updated',
    livemode: true,
    data: { object: { id: 'sub_mode_guard', status: 'active' } },
  };
  const raw = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET)
    .update(`${timestamp}.${raw}`)
    .digest('hex');
  let stripeApiCalls = 0;
  globalThis.fetch = async () => {
    stripeApiCalls += 1;
    return new Response('{}', { status: 200 });
  };

  try {
    const { response, data } = await request('/api/stripe/webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': `t=${timestamp},v1=${signature}`,
      },
      body: raw,
    });
    assert.equal(response.status, 503);
    assert.match(data.error, /mode does not match/i);
    assert.equal(stripeApiCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originals.webhookSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = originals.webhookSecret;
    if (originals.apiKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = originals.apiKey;
  }
});

test('missing Stripe signature headers return an invalid signature response', async () => {
  const originalSecret = process.env.STRIPE_WEBHOOK_SECRET;
  process.env.STRIPE_WEBHOOK_SECRET = 'test-webhook-secret';

  try {
    const { response, data } = await request('/api/stripe/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'checkout.session.completed', data: { object: {} } })
    });

    assert.equal(response.status, 400);
    assert.deepEqual(data, { error: 'Invalid webhook signature.' });
  } finally {
    if (originalSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = originalSecret;
  }
});

test('one-time purchase webhooks fail closed when course access signing is unavailable', async () => {
  const originalWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  const originalCourseSecret = process.env.COURSE_ACCESS_SECRET;
  process.env.STRIPE_WEBHOOK_SECRET = 'test-webhook-secret';
  delete process.env.COURSE_ACCESS_SECRET;
  const raw = JSON.stringify({
    id: 'evt_missing_course_secret',
    type: 'checkout.session.completed',
    data: { object: {
      id: 'cs_test_missing_course_secret',
      mode: 'payment',
      customer_email: 'buyer@example.com'
    } }
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET)
    .update(`${timestamp}.${raw}`)
    .digest('hex');

  try {
    const { response, data } = await request('/api/stripe/webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': `t=${timestamp},v1=${signature}`
      },
      body: raw
    });
    assert.equal(response.status, 503);
    assert.deepEqual(data, { error: 'Course access is not configured.' });
  } finally {
    if (originalWebhookSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = originalWebhookSecret;
    if (originalCourseSecret === undefined) delete process.env.COURSE_ACCESS_SECRET;
    else process.env.COURSE_ACCESS_SECRET = originalCourseSecret;
  }
});

test('valid webhook signatures still return a controlled 400 response for malformed JSON', async () => {
  const originalSecret = process.env.STRIPE_WEBHOOK_SECRET;
  process.env.STRIPE_WEBHOOK_SECRET = 'test-webhook-secret';
  const raw = '{"type":';
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET)
    .update(`${timestamp}.${raw}`)
    .digest('hex');

  try {
    const { response, data } = await request('/api/stripe/webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': `t=${timestamp},v1=${signature}`
      },
      body: raw
    });

    assert.equal(response.status, 400);
    assert.deepEqual(data, { error: 'Invalid JSON body.' });
  } finally {
    if (originalSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = originalSecret;
  }
});

test('versioned API health endpoint returns stable service metadata', async () => {
  const { response, data } = await request('/api/v1/health');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /^application\/json/);
  assert.deepEqual(data, {
    ok: true,
    service: 'hyperfya-api',
    apiVersion: 'v1'
  });
});

test('Render health check alias returns a healthy API response', async () => {
  const { response, data } = await request('/api/health');
  assert.equal(response.status, 200);
  assert.equal(data.ok, true);
  assert.equal(data.service, 'hyperfya-api');
});

test('unknown versioned API routes return JSON 404 instead of static files', async () => {
  const { response, data } = await request('/api/v1/unknown');
  assert.equal(response.status, 404);
  assert.deepEqual(data, { error: 'Not found.', code: 'NOT_FOUND' });
});

test('versioned API health endpoint rejects unsupported methods', async () => {
  const { response, data } = await request('/api/v1/health', { method: 'POST' });
  assert.equal(response.status, 405);
  assert.deepEqual(data, { error: 'Method not allowed.' });
});

test('allowlisted repository-root website assets remain publicly available', async () => {
  const response = await fetch(new URL('/styles.css', origin));
  const text = await response.text();

  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /^text\/css; charset=utf-8$/);
  assert.match(text, /body/i);

  const homepage = await fetch(new URL('/', origin));
  assert.equal(homepage.status, 200);
  assert.match(await homepage.text(), /Hyperfya/);
});

test('repository-root application and configuration files are not publicly served', async () => {
  for (const path of ['/server.js', '/server.test.js', '/package.json', '/.gitignore', '/deploy-production.yml']) {
    const response = await fetch(new URL(path, origin));
    assert.equal(response.status, 404, `${path} should not be public`);
    assert.deepEqual(await response.json(), { error: 'Not found' });
  }
});


test('one-time checkout fails closed when the course access secret is missing', async () => {
  const originalSecret = process.env.COURSE_ACCESS_SECRET;
  const originalStripeSecret = process.env.STRIPE_SECRET_KEY;
  const originalPrice = process.env.STRIPE_PRICE_ID;
  const originalFetch = globalThis.fetch;
  let stripeCalls = 0;
  process.env.STRIPE_SECRET_KEY = 'sk_test_course_access';
  process.env.STRIPE_PRICE_ID = 'price_one_time_test';
  delete process.env.COURSE_ACCESS_SECRET;
  globalThis.fetch = async (url, options) => {
    if (String(url) === 'https://api.stripe.com/v1/checkout/sessions') stripeCalls += 1;
    return originalFetch(url, options);
  };
  try {
    const { response, data } = await request('/api/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'buyer@example.com' })
    });
    assert.equal(response.status, 503);
    assert.deepEqual(data, { error: 'Course access is not configured yet.' });
    assert.equal(stripeCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalSecret === undefined) delete process.env.COURSE_ACCESS_SECRET;
    else process.env.COURSE_ACCESS_SECRET = originalSecret;
    if (originalStripeSecret === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = originalStripeSecret;
    if (originalPrice === undefined) delete process.env.STRIPE_PRICE_ID;
    else process.env.STRIPE_PRICE_ID = originalPrice;
  }
});

test('subscription checkout fails closed when recurring Stripe configuration is missing', async () => {
  const originalSecret = process.env.STRIPE_SECRET_KEY;
  const originalPrice = process.env.STRIPE_SUBSCRIPTION_PRICE_ID;
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_SUBSCRIPTION_PRICE_ID;

  try {
    const { response, data } = await request('/api/subscription/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com' })
    });
    assert.equal(response.status, 503);
    assert.deepEqual(data, { error: 'Recurring checkout is not configured yet.' });
  } finally {
    if (originalSecret === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = originalSecret;
    if (originalPrice === undefined) delete process.env.STRIPE_SUBSCRIPTION_PRICE_ID;
    else process.env.STRIPE_SUBSCRIPTION_PRICE_ID = originalPrice;
  }
});

test('subscription checkout creates a Stripe subscription session using its own recurring price', async () => {
  const originalSecret = process.env.STRIPE_SECRET_KEY;
  const originalPrice = process.env.STRIPE_SUBSCRIPTION_PRICE_ID;
  const originalFetch = globalThis.fetch;
  let captured;
  process.env.STRIPE_SECRET_KEY = 'sk_test_subscription';
  process.env.STRIPE_SUBSCRIPTION_PRICE_ID = 'price_recurring_test';
  globalThis.fetch = async (url, options) => {
    if (String(url) !== 'https://api.stripe.com/v1/checkout/sessions') {
      return originalFetch(url, options);
    }
    captured = { url, options, params: new URLSearchParams(options.body) };
    return new Response(JSON.stringify({ id: 'cs_test_subscription', url: 'https://checkout.stripe.com/c/pay/cs_test_subscription' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };

  try {
    const { response, data } = await request('/api/subscription/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com' })
    });
    assert.equal(response.status, 200);
    assert.equal(data.url, 'https://checkout.stripe.com/c/pay/cs_test_subscription');
    assert.equal(captured.url, 'https://api.stripe.com/v1/checkout/sessions');
    assert.equal(captured.params.get('mode'), 'subscription');
    assert.equal(captured.params.get('line_items[0][price]'), 'price_recurring_test');
    assert.equal(captured.params.get('customer_email'), 'owner@example.com');
    const successUrl = new URL(captured.params.get('success_url'));
    assert.equal(successUrl.searchParams.get('type'), 'subscription');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalSecret === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = originalSecret;
    if (originalPrice === undefined) delete process.env.STRIPE_SUBSCRIPTION_PRICE_ID;
    else process.env.STRIPE_SUBSCRIPTION_PRICE_ID = originalPrice;
  }
});

test('subscription checkout success page does not promise course access', async () => {
  const response = await fetch(new URL('/success.html?type=subscription', origin));
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /Your Managed Growth subscription is being confirmed/);
  assert.match(html, /Stripe is confirming your subscription/);
  assert.match(html, /checkoutType === 'subscription'/);
});

test('homepage serves one Hyperfya HVAC landing page with valid form hooks', async () => {
  const response = await fetch(new URL('/', origin));
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /Turn missed calls into/);
  assert.match(html, /Managed Growth/);
  assert.match(html, /Discuss managed service/);
  assert.equal((html.match(/<!doctype html>/gi) || []).length, 1);
  assert.equal(html.split('</html>').length - 1, 1);
  assert.equal((html.match(/id="scorecard-form"/g) || []).length, 1);
  assert.equal((html.match(/id="checkout-form"/g) || []).length, 1);
  assert.doesNotMatch(html, /id="managed-growth-form"/);
  assert.match(html, /name="consent" required/);
  assert.match(html, /name="marketingConsent"/);
  assert.match(html, /product and service updates \(optional\)/);
  assert.doesNotMatch(html.match(/<input type="checkbox" name="marketingConsent"[^>]*>/)?.[0] || '', /required/);
  assert.match(html, /name="aiProcessingConsent"/);
  assert.match(html, /AI service \\(OpenAI\\)/);
  assert.doesNotMatch(html.match(/<input type="checkbox" name="aiProcessingConsent"[^>]*>/)?.[0] || '', /required/);

  const appResponse = await fetch(new URL('/app.js', origin));
  const appScript = await appResponse.text();
  assert.equal(appResponse.status, 200);
  assert.ok(appScript.includes("document.querySelector('#scorecard-form')"));
  assert.ok(appScript.includes("document.querySelector('#checkout-form')"));
  assert.match(appScript, /marketingConsent: form\.get\('marketingConsent'\) === 'on'/);
  assert.match(appScript, /aiProcessingConsent: form\.get\('aiProcessingConsent'\) === 'on'/);
  assert.match(appScript, /if \(status\) status\.textContent = message/);
  assert.ok(appScript.includes("document.querySelector('#managed-growth-form')"));
  assert.ok(appScript.includes('/api/subscription/checkout'));
});
test('HVAC call-handling scorecard is publicly served from the explicit asset allowlist', async () => {
  const response = await fetch(new URL('/hvac-call-handling-scorecard.html', origin));
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /^text\/html; charset=utf-8$/);
  assert.match(html, /HVAC Call-Handling Scorecard/);
  assert.match(html, /10-point self-assessment/i);
  assert.doesNotMatch(html, /contact Hyperfya through the scorecard form/i);
});

test('lead validation accepts normal email addresses containing s and rejects whitespace', async () => {
  const originalKey = process.env.RESEND_API_KEY;
  const originalFrom = process.env.FROM_EMAIL;
  delete process.env.RESEND_API_KEY;
  delete process.env.FROM_EMAIL;
  try {
    const valid = await request('/api/leads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `sales-${Date.now()}@service.example`, consent: true })
    });
    assert.equal(valid.response.status, 201);
    assert.equal(valid.data.ok, true);

    const invalid = await request('/api/leads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'sales team@example.com', consent: true })
    });
    assert.equal(invalid.response.status, 400);
    assert.deepEqual(invalid.data, { error: 'Enter a valid email address.' });
  } finally {
    if (originalKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalKey;
    if (originalFrom === undefined) delete process.env.FROM_EMAIL;
    else process.env.FROM_EMAIL = originalFrom;
  }
});

test('lead capture does not claim email was sent when Resend is not configured', async () => {
  const originalKey = process.env.RESEND_API_KEY;
  const originalFrom = process.env.FROM_EMAIL;
  delete process.env.RESEND_API_KEY;
  delete process.env.FROM_EMAIL;
  try {
    const { response, data } = await request('/api/leads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `not-configured-${Date.now()}@example.com`, consent: true })
    });
    assert.equal(response.status, 201);
    assert.equal(data.ok, true);
    assert.match(data.message, /email delivery is not configured/i);
    assert.doesNotMatch(data.message, /check your inbox/i);
  } finally {
    if (originalKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalKey;
    if (originalFrom === undefined) delete process.env.FROM_EMAIL;
    else process.env.FROM_EMAIL = originalFrom;
  }
});

test('lead capture uses a normalized public scorecard URL and idempotent Resend delivery', async () => {
  const originalKey = process.env.RESEND_API_KEY;
  const originalFrom = process.env.FROM_EMAIL;
  const originalBaseUrl = process.env.BASE_URL;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalFetch = globalThis.fetch;
  let sentEmail;
  let sentOptions;
  let sendCount = 0;
  const email = `scorecard-${Date.now()}@example.com`;
  process.env.RESEND_API_KEY = 're_test_hyperfya';
  process.env.FROM_EMAIL = 'hello@example.com';
  process.env.BASE_URL = 'https://hyperfya.example/';
  process.env.NODE_ENV = 'test';
  globalThis.fetch = async (url, options) => {
    if (String(url) === 'https://api.resend.com/emails') {
      sendCount += 1;
      sentEmail = JSON.parse(options.body);
      sentOptions = options;
      return new Response(JSON.stringify({ id: 'email_test_123' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return originalFetch(url, options);
  };
  try {
    const payload = JSON.stringify({ email, consent: true });
    const { response, data } = await request('/api/leads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload
    });
    assert.equal(response.status, 201);
    assert.equal(data.ok, true);
    assert.match(data.message, /scorecard is on its way/i);
    assert.match(sentEmail.subject, /Hyperfya HVAC Call-Handling Scorecard/);
    assert.ok(sentEmail.html.includes('https://hyperfya.example/hvac-call-handling-scorecard.html'));
    assert.match(sentEmail.html, /Unsubscribe/);
    assert.ok(sentOptions.headers['Idempotency-Key'].startsWith('hvac-scorecard/'));

    const repeated = await request('/api/leads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload
    });
    assert.equal(repeated.response.status, 200);
    assert.match(repeated.data.message, /already sent/i);
    assert.equal(sendCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalKey;
    if (originalFrom === undefined) delete process.env.FROM_EMAIL;
    else process.env.FROM_EMAIL = originalFrom;
    if (originalBaseUrl === undefined) delete process.env.BASE_URL;
    else process.env.BASE_URL = originalBaseUrl;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  }
});
test('production lead email refuses to use a localhost fallback without BASE_URL', async () => {
  const originalKey = process.env.RESEND_API_KEY;
  const originalFrom = process.env.FROM_EMAIL;
  const originalBaseUrl = process.env.BASE_URL;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalFetch = globalThis.fetch;
  let providerCalls = 0;
  process.env.RESEND_API_KEY = 're_test_hyperfya';
  process.env.FROM_EMAIL = 'hello@example.com';
  process.env.NODE_ENV = 'production';
  delete process.env.BASE_URL;
  globalThis.fetch = async (url, options) => {
    if (String(url) === 'https://api.resend.com/emails') providerCalls += 1;
    return originalFetch(url, options);
  };
  try {
    const { response, data } = await request('/api/leads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `missing-base-${Date.now()}@example.com`, consent: true })
    });
    assert.equal(response.status, 201);
    assert.match(data.message, /could not be sent automatically/i);
    assert.equal(providerCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalKey;
    if (originalFrom === undefined) delete process.env.FROM_EMAIL;
    else process.env.FROM_EMAIL = originalFrom;
    if (originalBaseUrl === undefined) delete process.env.BASE_URL;
    else process.env.BASE_URL = originalBaseUrl;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  }
});

test('lead email provider timeout returns a bounded delivery failure', async () => {
  const originalKey = process.env.RESEND_API_KEY;
  const originalFrom = process.env.FROM_EMAIL;
  const originalBaseUrl = process.env.BASE_URL;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalFetch = globalThis.fetch;
  let capturedSignal;
  process.env.RESEND_API_KEY = 're_test_hyperfya';
  process.env.FROM_EMAIL = 'hello@example.com';
  process.env.BASE_URL = 'https://hyperfya.example';
  process.env.NODE_ENV = 'test';
  globalThis.fetch = async (url, options) => {
    if (String(url) === 'https://api.resend.com/emails') {
      capturedSignal = options.signal;
      throw new DOMException('The operation was aborted', 'TimeoutError');
    }
    return originalFetch(url, options);
  };
  try {
    const { response, data } = await request('/api/leads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `timeout-${Date.now()}@example.com`, consent: true })
    });
    assert.equal(response.status, 502);
    assert.match(data.error, /delivery could not be confirmed/i);
    assert.ok(capturedSignal instanceof AbortSignal);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalKey;
    if (originalFrom === undefined) delete process.env.FROM_EMAIL;
    else process.env.FROM_EMAIL = originalFrom;
    if (originalBaseUrl === undefined) delete process.env.BASE_URL;
    else process.env.BASE_URL = originalBaseUrl;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  }
});

test('path traversal attempts are rejected', async () => {
  const { response, data } = await request('/..%2Fpackage.json');

  assert.equal(response.status, 404);
  assert.deepEqual(data, { error: 'Not found' });
});

test('CRM forwarding is optional, consent-separated, idempotent, and fail-open for scorecard delivery', async () => {
  const envNames = [
    'HYPERFYA_CRM_INTAKE_URL',
    'HYPERFYA_CRM_SOURCE_TOKEN',
    'HYPERFYA_LEAD_INGEST_SECRET',
    'HYPERFYA_CRM_SOURCE_ORIGIN',
    'RESEND_API_KEY',
    'FROM_EMAIL',
    'BASE_URL',
    'NODE_ENV'
  ];
  const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  const originalFetch = globalThis.fetch;
  const crmRequests = [];
  let resendCalls = 0;
  let firstCrmSettled = false;
  let releaseFirstCrm;
  const firstCrmResponse = new Promise((resolve) => {
    releaseFirstCrm = (value) => {
      firstCrmSettled = true;
      resolve(value);
    };
  });
  const email = `crm-sync-${Date.now()}@example.com`;

  process.env.HYPERFYA_CRM_INTAKE_URL = 'https://auth.hyperfya.example/api/integrations/lead-intake';
  process.env.HYPERFYA_CRM_SOURCE_TOKEN = 's'.repeat(43);
  process.env.HYPERFYA_LEAD_INGEST_SECRET = 'test-ingest-secret-with-at-least-32-bytes';
  process.env.HYPERFYA_CRM_SOURCE_ORIGIN = 'https://hyperfya.example';
  process.env.RESEND_API_KEY = 're_test_hyperfya';
  process.env.FROM_EMAIL = 'hello@example.com';
  process.env.BASE_URL = 'https://hyperfya.example';
  process.env.NODE_ENV = 'test';

  globalThis.fetch = async (url, options) => {
    if (String(url) === process.env.HYPERFYA_CRM_INTAKE_URL) {
      crmRequests.push({ url: String(url), options, body: JSON.parse(options.body) });
      if (crmRequests.length === 1) return firstCrmResponse;
      return new Response(JSON.stringify({ leadId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }), { status: 201 });
    }
    if (String(url) === 'https://api.resend.com/emails') {
      resendCalls += 1;
      if (crmRequests.length === 1) {
        assert.equal(firstCrmSettled, false, 'scorecard delivery starts before CRM forwarding completes');
        releaseFirstCrm(new Response(JSON.stringify({ error: 'temporary_unavailable' }), { status: 503 }));
      }
      return new Response(JSON.stringify({ id: 'email_crm_sync_test' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return originalFetch(url, options);
  };

  try {
    const payload = JSON.stringify({ email, consent: true });
    const first = await request('/api/leads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload
    });
    assert.equal(first.response.status, 201);
    assert.equal(first.data.ok, true);
    assert.equal(crmRequests.length, 1);
    assert.equal(resendCalls, 1);
    assert.equal(crmRequests[0].options.headers.Authorization, `Bearer ${process.env.HYPERFYA_LEAD_INGEST_SECRET}`);
    assert.equal(crmRequests[0].options.headers.Origin, process.env.HYPERFYA_CRM_SOURCE_ORIGIN);
    assert.equal(crmRequests[0].options.headers['Idempotency-Key'].length >= 16, true);
    assert.equal(crmRequests[0].body.sourceToken, process.env.HYPERFYA_CRM_SOURCE_TOKEN);
    assert.equal(crmRequests[0].body.consent, true);
    assert.equal(crmRequests[0].body.marketingConsent, false);
    assert.equal(crmRequests[0].body.aiProcessingConsent, false);
    assert.equal(crmRequests[0].body.serviceRequested, null);
    assert.equal(crmRequests[0].body.message, null);
    assert.equal(crmRequests[0].body.workspaceId, undefined);

    const retry = await request('/api/leads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload
    });
    assert.equal(retry.response.status, 200);
    assert.match(retry.data.message, /already sent/i);
    assert.equal(crmRequests.length, 2);
    assert.equal(crmRequests[1].options.headers['Idempotency-Key'], crmRequests[0].options.headers['Idempotency-Key']);

    const optedInEmail = `crm-ai-opt-in-${Date.now()}@example.com`;
    const optedIn = await request('/api/leads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: optedInEmail, consent: true, marketingConsent: true, aiProcessingConsent: true })
    });
    assert.equal(optedIn.response.status, 201);
    assert.equal(crmRequests.length, 3);
    assert.equal(crmRequests[2].body.marketingConsent, true);
    assert.equal(crmRequests[2].body.aiProcessingConsent, true);
    assert.equal(resendCalls, 2);
  } finally {
    globalThis.fetch = originalFetch;
    for (const name of envNames) {
      if (originalEnv[name] === undefined) delete process.env[name];
      else process.env[name] = originalEnv[name];
    }
  }
});


test('returning lead opt-in is forwarded to CRM as a new consent revision', async () => {
  const envNames = [
    'HYPERFYA_CRM_INTAKE_URL',
    'HYPERFYA_CRM_SOURCE_TOKEN',
    'HYPERFYA_LEAD_INGEST_SECRET',
    'HYPERFYA_CRM_SOURCE_ORIGIN',
    'RESEND_API_KEY',
    'FROM_EMAIL',
    'BASE_URL',
    'NODE_ENV'
  ];
  const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  const originalFetch = globalThis.fetch;
  const crmRequests = [];
  const email = `returning-opt-in-${Date.now()}@example.com`;

  process.env.HYPERFYA_CRM_INTAKE_URL = 'https://auth.hyperfya.example/api/integrations/lead-intake';
  process.env.HYPERFYA_CRM_SOURCE_TOKEN = 's'.repeat(43);
  process.env.HYPERFYA_LEAD_INGEST_SECRET = 'test-ingest-secret-with-at-least-32-bytes';
  process.env.HYPERFYA_CRM_SOURCE_ORIGIN = 'https://hyperfya.example';
  delete process.env.RESEND_API_KEY;
  delete process.env.FROM_EMAIL;
  process.env.BASE_URL = 'https://hyperfya.example';
  process.env.NODE_ENV = 'test';

  globalThis.fetch = async (url, options) => {
    if (String(url) === process.env.HYPERFYA_CRM_INTAKE_URL) {
      crmRequests.push({ body: JSON.parse(options.body), idempotencyKey: options.headers['Idempotency-Key'] });
      return new Response(JSON.stringify({ leadId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }), { status: 201 });
    }
    return originalFetch(url, options);
  };

  try {
    const first = await request('/api/leads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, consent: true, aiProcessingConsent: false, marketingConsent: false })
    });
    assert.equal(first.response.status, 201);
    assert.equal(crmRequests.length, 1);
    assert.equal(crmRequests[0].body.aiProcessingConsent, false);

    const laterOptIn = await request('/api/leads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, consent: true, aiProcessingConsent: true, marketingConsent: false })
    });
    assert.equal(laterOptIn.response.status, 201);
    assert.equal(crmRequests.length, 2);
    assert.equal(crmRequests[1].body.aiProcessingConsent, true);
    assert.notEqual(crmRequests[1].idempotencyKey, crmRequests[0].idempotencyKey);
  } finally {
    globalThis.fetch = originalFetch;
    for (const name of envNames) {
      if (originalEnv[name] === undefined) delete process.env[name];
      else process.env[name] = originalEnv[name];
    }
  }
});

test('unsubscribe GET is read-only and explicit POST confirmation performs the unsubscribe', async () => {
  const envNames = [
    'RESEND_API_KEY',
    'FROM_EMAIL',
    'HYPERFYA_CRM_INTAKE_URL',
    'HYPERFYA_CRM_SOURCE_TOKEN',
    'HYPERFYA_LEAD_INGEST_SECRET',
    'HYPERFYA_CRM_SOURCE_ORIGIN'
  ];
  const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  const originalFetch = globalThis.fetch;
  for (const name of envNames) delete process.env[name];
  process.env.HYPERFYA_CRM_INTAKE_URL = 'https://auth.hyperfy.ai/api/integrations/lead-intake';
  process.env.HYPERFYA_CRM_SOURCE_TOKEN = 'x'.repeat(40);
  process.env.HYPERFYA_LEAD_INGEST_SECRET = 's'.repeat(40);
  process.env.HYPERFYA_CRM_SOURCE_ORIGIN = 'https://hyperfya.com';
  const crmRequests = [];
  globalThis.fetch = async (url, options = {}) => {
    if (String(url) === process.env.HYPERFYA_CRM_INTAKE_URL) {
      crmRequests.push({ payload: JSON.parse(options.body), headers: options.headers });
      return new Response(JSON.stringify({ leadId: '11111111-1111-4111-8111-111111111111' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return originalFetch(url, options);
  };

  const email = `unsubscribe-confirm-${Date.now()}@example.com`;
  const token = accessToken(email);
  const leadPayload = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, consent: true, marketingConsent: true, aiProcessingConsent: true })
  };

  try {
    const initial = await request('/api/leads', leadPayload);
    assert.equal(initial.response.status, 201);
    assert.equal(crmRequests.length, 1);
    assert.equal(crmRequests[0].payload.marketingConsent, true);
    assert.equal(crmRequests[0].payload.aiProcessingConsent, true);
    assert.equal(crmRequests[0].payload.marketingConsentRevoked, undefined);

    const confirmation = await fetch(new URL(
      '/api/unsubscribe?email=' + encodeURIComponent(email) + '&token=' + encodeURIComponent(token),
      origin
    ));
    const confirmationHtml = await confirmation.text();
    assert.equal(confirmation.status, 200);
    assert.match(confirmation.headers.get('content-type') || '', /^text\/html/);
    assert.equal(confirmation.headers.get('cache-control'), 'no-store');
    assert.equal(confirmation.headers.get('referrer-policy'), 'no-referrer');
    assert.match(confirmationHtml, /Confirm unsubscribe/);
    assert.doesNotMatch(confirmationHtml, /You have been unsubscribed/);

    const stillSubscribed = await request('/api/leads', leadPayload);
    assert.equal(stillSubscribed.response.status, 201);

    const confirmed = await request('/api/unsubscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ email, token }).toString()
    });
    assert.equal(confirmed.response.status, 200);
    assert.deepEqual(confirmed.data, { ok: true, message: 'You have been unsubscribed.' });
    assert.equal(crmRequests.length, 2);
    assert.equal(crmRequests[1].payload.marketingConsent, false);
    assert.equal(crmRequests[1].payload.aiProcessingConsent, false);
    assert.equal(crmRequests[1].payload.marketingConsentRevoked, true);
    assert.notEqual(
      crmRequests[0].headers['Idempotency-Key'],
      crmRequests[1].headers['Idempotency-Key']
    );

    const afterUnsubscribe = await request('/api/leads', leadPayload);
    assert.equal(afterUnsubscribe.response.status, 409);
    assert.match(afterUnsubscribe.data.error, /unsubscribed/i);
  } finally {
    globalThis.fetch = originalFetch;
    for (const name of envNames) {
      if (originalEnv[name] === undefined) delete process.env[name];
      else process.env[name] = originalEnv[name];
    }
  }
});
