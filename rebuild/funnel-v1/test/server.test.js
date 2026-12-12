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
  response = await fetch(base + '/');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-security-policy'), /default-src 'self'/);
  const page = await response.text();
  assert.match(page, /id="subscription-checkout"/);
  assert.doesNotMatch(page, /style="width:auto"/);
});
