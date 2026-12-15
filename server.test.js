import test from 'node:test';
import assert from 'node:assert/strict';
import { before, after } from 'node:test';
import { once } from 'node:events';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { accessToken, server, upsertSubscription } from './server.js';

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
  const store = { subscriptions: [] };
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

test('unpaid one-time checkout webhooks do not grant course access', async () => {
  const originalSecret = process.env.STRIPE_WEBHOOK_SECRET;
  process.env.STRIPE_WEBHOOK_SECRET = 'test-webhook-secret';
  const raw = JSON.stringify({
    id: 'evt_unpaid_checkout',
    type: 'checkout.session.completed',
    data: { object: {
      id: 'cs_test_unpaid_checkout',
      mode: 'payment',
      payment_status: 'unpaid',
      customer_email: 'unpaid@example.com'
    } }
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET)
    .update(`${timestamp}.${raw}`)
    .digest('hex');

  try {
    const webhook = await request('/api/stripe/webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': `t=${timestamp},v1=${signature}`
      },
      body: raw
    });
    assert.equal(webhook.response.status, 200);

    const course = await request('/api/course-access?email=unpaid%40example.com&token=' +
      encodeURIComponent(accessToken('unpaid@example.com')));
    assert.equal(course.response.status, 403);
  } finally {
    if (originalSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = originalSecret;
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


test('email validation accepts a standard address before consent checks', async () => {
  const { response, data } = await request('/api/leads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'valid@example.com', consent: false })
  });
  assert.equal(response.status, 400);
  assert.deepEqual(data, { error: 'Consent is required to receive the scorecard.' });
});

test('one-time checkout fails closed when the course access secret is missing', async () => {
  const originalSecret = process.env.COURSE_ACCESS_SECRET;
  const originalStripeSecret = process.env.STRIPE_SECRET_KEY;
  const originalPrice = process.env.STRIPE_PRICE_ID;
  const originalFetch = globalThis.fetch;
  let stripeCalls = 0;
  process.env.STRIPE_SECRET_KEY = 'sk_test_course_access';
  process.env.STRIPE_PRICE_ID = 'price_onetimeTest';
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
  const originalBaseUrl = process.env.BASE_URL;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalFetch = globalThis.fetch;
  let captured;
  process.env.STRIPE_SECRET_KEY = 'sk_test_subscription';
  process.env.STRIPE_SUBSCRIPTION_PRICE_ID = 'price_recurringTest';
  process.env.BASE_URL = 'https://payments.example.com';
  process.env.NODE_ENV = 'production';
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
    assert.equal(captured.params.get('line_items[0][price]'), 'price_recurringTest');
    assert.equal(captured.params.get('customer_email'), 'owner@example.com');
    assert.equal(captured.params.get('success_url'), 'https://payments.example.com/?subscription=success&session_id={CHECKOUT_SESSION_ID}#plans');
    assert.equal(captured.params.get('cancel_url'), 'https://payments.example.com/#plans');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalSecret === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = originalSecret;
    if (originalPrice === undefined) delete process.env.STRIPE_SUBSCRIPTION_PRICE_ID;
    else process.env.STRIPE_SUBSCRIPTION_PRICE_ID = originalPrice;
    if (originalBaseUrl === undefined) delete process.env.BASE_URL;
    else process.env.BASE_URL = originalBaseUrl;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  }
});

test('lead-agent intake stores a deterministic assessment without external calls', async () => {
  const originalFetch = globalThis.fetch;
  let externalCalls = 0;
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('https://')) externalCalls += 1;
    return originalFetch(url, options);
  };
  try {
    const { response, data } = await request('/api/lead-agent/intake', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: `lead-agent-${Date.now()}@example.com`,
        consent: true,
        businessName: 'Northside Services',
        businessType: 'Home services',
        problem: 'New customer inquiries are being missed after business hours.',
        desiredOutcome: 'Capture each inquiry and make the next action clear to our team.',
        timeline: 'immediate',
        role: 'decision_maker',
        requestedNextStep: 'consultation',
        source: 'hyperfya-automation-audit'
      })
    });
    assert.equal(response.status, 201);
    assert.equal(data.ok, true);
    assert.equal(data.score, 100);
    assert.equal(data.route, 'priority_review');
    assert.equal(data.requiresHumanApproval, true);
    assert.deepEqual(data.missingFields, []);
    assert.match(data.message, /No automated message or appointment has been sent/);
    assert.equal(externalCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('lead-agent intake rejects missing consent and invalid choices', async () => {
  const base = {
    email: `lead-agent-invalid-${Date.now()}@example.com`,
    businessType: 'Professional services',
    problem: 'Manual intake is slowing down new customer requests.',
    desiredOutcome: 'Route each request to the right person.',
    timeline: 'within_30_days',
    role: 'decision_maker',
    requestedNextStep: 'audit'
  };
  const missingConsent = await request('/api/lead-agent/intake', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...base, consent: false })
  });
  assert.equal(missingConsent.response.status, 400);
  assert.match(missingConsent.data.error, /Explicit consent is required/);

  const invalidChoice = await request('/api/lead-agent/intake', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...base, consent: true, timeline: 'sometime' })
  });
  assert.equal(invalidChoice.response.status, 400);
  assert.match(invalidChoice.data.error, /timeline/);
});

test('lead-agent intake asks for missing evidence instead of assigning a low-fit route', async () => {
  const { response, data } = await request('/api/lead-agent/intake', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: `lead-agent-incomplete-${Date.now()}@example.com`,
      consent: true
    })
  });
  assert.equal(response.status, 201);
  assert.equal(data.route, 'needs_more_information');
  assert.deepEqual(data.missingFields, ['businessType', 'problem', 'desiredOutcome']);
  assert.equal(data.requiresHumanApproval, true);
});

test('repeat lead-agent requests update their consent timestamp without replacing prior lead consent', async () => {
  const email = `lead-agent-repeat-${Date.now()}@example.com`;
  const payload = {
    email,
    consent: true,
    businessName: 'Northside Services',
    businessType: 'Home services',
    problem: 'New customer inquiries are being missed after business hours.',
    desiredOutcome: 'Capture each inquiry and make the next action clear to our team.',
    timeline: 'within_30_days',
    role: 'decision_maker',
    requestedNextStep: 'audit'
  };
  const readLead = async () => {
    const store = JSON.parse(await readFile(new URL('./data/store.json', import.meta.url), 'utf8'));
    return store.leads.find((lead) => lead.email === email);
  };

  const firstResponse = await request('/api/lead-agent/intake', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  assert.equal(firstResponse.response.status, 201);
  const firstLead = await readLead();
  await new Promise((resolve) => setTimeout(resolve, 5));

  const secondResponse = await request('/api/lead-agent/intake', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  assert.equal(secondResponse.response.status, 201);
  const updatedLead = await readLead();

  assert.equal(updatedLead.consentAt, firstLead.consentAt);
  assert.notEqual(updatedLead.leadAgentConsentAt, firstLead.leadAgentConsentAt);
  assert.ok(Number.isFinite(Date.parse(updatedLead.leadAgentConsentAt)));
});

test('homepage serves one Hyperfya business automation landing page with lead-agent form hooks', async () => {
  const response = await fetch(new URL('/', origin));
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /Turn repetitive work into/);
  assert.match(html, /Managed Growth/);
  assert.match(html, /Discuss managed service/);
  assert.equal((html.match(/<!doctype html>/gi) || []).length, 1);
  assert.equal(html.split('</html>').length - 1, 1);
  assert.equal((html.match(/id="lead-agent-form"/g) || []).length, 1);
  assert.equal((html.match(/id="checkout-form"/g) || []).length, 1);
  assert.doesNotMatch(html, /id="managed-growth-form"/);
  assert.match(html, /contact me to respond to my selected request/);
  assert.match(html, /does not sign me up for marketing/);
  assert.match(html, />Submit my request/);

  const appResponse = await fetch(new URL('/app.js', origin));
  const appScript = await appResponse.text();
  assert.equal(appResponse.status, 200);
  assert.ok(appScript.includes("document.querySelector('#lead-agent-form')"));
  assert.ok(appScript.includes("document.querySelector('#checkout-form')"));
  assert.match(appScript, /if \(status\) status\.textContent = message/);
  assert.ok(appScript.includes("document.querySelector('#managed-growth-form')"));
  assert.ok(appScript.includes('/api/subscription/checkout'));
  assert.ok(appScript.includes('Submitting your request...'));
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
    assert.match(data.message, /email could not be sent automatically/i);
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

test('unsubscribe GET is read-only and confirmed POST is idempotent', async () => {
  const email = `unsubscribe-${Date.now()}@example.com`;
  const originalKey = process.env.RESEND_API_KEY;
  const originalFrom = process.env.FROM_EMAIL;
  delete process.env.RESEND_API_KEY;
  delete process.env.FROM_EMAIL;
  try {
    const created = await request('/api/leads', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({email, consent: true})
    });
    assert.equal(created.response.status, 201);
    const token = accessToken(email);
    const params = new URLSearchParams({email, token});
    const lookup = async () => JSON.parse(await readFile(new URL('./data/store.json', import.meta.url), 'utf8')).leads.find(lead => lead.email === email);
    const before = await lookup();
    const page = await fetch(new URL('/api/unsubscribe?' + params, origin));
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.match(await page.text(), /method="post"/);
    assert.deepEqual(await lookup(), before);
    const unconfirmed = await request('/api/unsubscribe', {method:'POST', body:params});
    assert.equal(unconfirmed.response.status, 400);
    assert.deepEqual(await lookup(), before);
    const invalid = await request('/api/unsubscribe', {method:'POST', body:new URLSearchParams({email, token:'invalid', confirm:'yes'})});
    assert.equal(invalid.response.status, 401);
    assert.deepEqual(await lookup(), before);
    params.set('confirm', 'yes');
    const confirmed = await request('/api/unsubscribe', {method:'POST', body:params});
    assert.equal(confirmed.response.status, 200);
    const after = await lookup();
    assert.ok(after.unsubscribedAt);
    const repeat = await request('/api/unsubscribe', {method:'POST', body:params});
    assert.equal(repeat.response.status, 200);
    assert.deepEqual(await lookup(), after);
  } finally {
    if (originalKey === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = originalKey;
    if (originalFrom === undefined) delete process.env.FROM_EMAIL; else process.env.FROM_EMAIL = originalFrom;
  }
});
