import test from 'node:test';
import assert from 'node:assert/strict';

process.env.STRIPE_PAYMENT_PRICE_ID = 'price_preview_once';
process.env.STRIPE_SUBSCRIPTION_PRICE_ID = 'price_preview_subscription';
const { server } = await import('../src/server.js');

test('checkout options expose only configured mode availability', async (t) => {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}`;
  let response = await fetch(base + '/api/checkout-options');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { oneTimeEnabled: true, subscriptionEnabled: true });
  process.env.STRIPE_SUBSCRIPTION_PRICE_ID = 'price_replace_me';
  response = await fetch(base + '/api/checkout-options');
  assert.deepEqual(await response.json(), { oneTimeEnabled: true, subscriptionEnabled: false });
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    response = await fetch(base + '/');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(response.headers.get('strict-transport-security'), 'max-age=31536000');
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
  const page = await response.text();
  assert.match(page, /id="subscription-checkout"/);
  assert.doesNotMatch(page, /style="width:auto"/);
});

test('JSON API responses prevent caching, MIME sniffing, and referrer leakage', async (t) => {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const address = server.address();
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/checkout-options`);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
    assert.equal(response.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(response.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.equal(response.headers.get('strict-transport-security'), 'max-age=31536000');
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});

test('malformed checkout JSON returns a client error rather than an internal error', async (t) => {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const address = server.address();
  const response = await fetch(`http://127.0.0.1:${address.port}/api/checkout`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'preview-request-0001' }, body: '{invalid'
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'Invalid JSON request body.' });
  const leadResponse = await fetch(`http://127.0.0.1:${address.port}/api/leads`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{invalid' });
  assert.equal(leadResponse.status, 400);
  assert.deepEqual(await leadResponse.json(), { error: 'Invalid JSON request body.' });
  const scalarResponse = await fetch(`http://127.0.0.1:${address.port}/api/leads`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'null' });
  assert.equal(scalarResponse.status, 400);
  assert.deepEqual(await scalarResponse.json(), { error: 'Invalid JSON request body.' });
});

test('legacy direct access-token endpoint is no longer exposed', async (t) => {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const address = server.address();
  const response = await fetch(`http://127.0.0.1:${address.port}/api/course-access?token=legacy-token`);
  assert.equal(response.status, 404);
});
