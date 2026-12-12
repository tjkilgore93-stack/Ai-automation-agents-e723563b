import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { verifyStripeSignature, verifyAccessToken } from './security.js';
import { processStripeEvent } from './stripe-webhooks.js';

const { Pool } = pg;
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
const port = Number(process.env.PORT || 8787);
const maxBodyBytes = 256 * 1024;

function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
async function readBody(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBodyBytes) throw Object.assign(new Error('Request body too large.'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required configuration: ${name}`);
  return value;
}
async function stripeCheckout({ email, priceId, mode, idempotencyKey }) {
  const form = new URLSearchParams({ mode, success_url: `${requiredEnv('PUBLIC_BASE_URL')}/success?session_id={CHECKOUT_SESSION_ID}`, cancel_url: `${requiredEnv('PUBLIC_BASE_URL')}/cancel`, customer_email: email, 'line_items[0][price]': priceId, 'line_items[0][quantity]': '1' });
  const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST', headers: { Authorization: `Bearer ${requiredEnv('STRIPE_SECRET_KEY')}`, 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': idempotencyKey }, body: form
  });
  const data = await response.json();
  if (!response.ok || !data.url) throw new Error('Checkout could not be created.');
  return data.url;
}
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/api/health') {
      await pool.query('SELECT 1');
      return send(res, 200, { ok: true, service: 'hyperfya-funnel-v1' });
    }
    if (req.method === 'POST' && url.pathname === '/api/stripe/webhook') {
      const raw = await readBody(req);
      if (!verifyStripeSignature(raw, req.headers['stripe-signature'], requiredEnv('STRIPE_WEBHOOK_SECRET'))) return send(res, 400, { error: 'Invalid webhook signature.' });
      let event;
      try { event = JSON.parse(raw.toString('utf8')); } catch { return send(res, 400, { error: 'Invalid JSON.' }); }
      if (!event.id || !event.type || !Number.isInteger(event.created) || !event.data?.object) return send(res, 400, { error: 'Invalid Stripe event.' });
      await processStripeEvent(pool, event);
      return send(res, 200, { received: true });
    }
    if (req.method === 'POST' && (url.pathname === '/api/checkout' || url.pathname === '/api/subscription/checkout')) {
      const raw = await readBody(req); const input = JSON.parse(raw.toString('utf8'));
      const email = String(input.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return send(res, 400, { error: 'A valid email is required.' });
      const idempotencyKey = req.headers['idempotency-key'];
      if (typeof idempotencyKey !== 'string' || !/^[a-zA-Z0-9._:-]{12,200}$/.test(idempotencyKey)) return send(res, 400, { error: 'A unique purchase-attempt Idempotency-Key is required.' });
      const subscription = url.pathname === '/api/subscription/checkout';
      const priceId = requiredEnv(subscription ? 'STRIPE_SUBSCRIPTION_PRICE_ID' : 'STRIPE_PAYMENT_PRICE_ID');
      const checkoutUrl = await stripeCheckout({ email, priceId, mode: subscription ? 'subscription' : 'payment', idempotencyKey });
      return send(res, 200, { url: checkoutUrl });
    }
    if (req.method === 'POST' && url.pathname === '/api/leads') {
      const raw = await readBody(req); const input = JSON.parse(raw.toString('utf8'));
      const email = String(input.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || input.consent !== true) return send(res, 400, { error: 'Valid email and explicit consent are required.' });
      const purpose = String(input.consentPurpose || '').trim();
      if (!purpose || purpose.length > 300) return send(res, 400, { error: 'A specific consent purpose is required.' });
      await pool.query(
        'INSERT INTO leads(email,consent_purpose,consent_at,source) VALUES($1,$2,now(),$3) ON CONFLICT(email) DO UPDATE SET consent_purpose=EXCLUDED.consent_purpose,consent_at=EXCLUDED.consent_at,source=EXCLUDED.source',
        [email, purpose, String(input.source || 'website').slice(0,100)]
      );
      return send(res, 201, { ok: true });
    }
    if (req.method === 'GET' && url.pathname === '/api/course-access') {
      const claims = verifyAccessToken(url.searchParams.get('token'), { secret: process.env.ACCESS_TOKEN_SECRET });
      if (!claims || claims.email !== String(url.searchParams.get('email') || '').trim().toLowerCase()) return send(res, 401, { error: 'Invalid or expired access token.' });
      const result = await pool.query(
        "SELECT o.id FROM orders o JOIN entitlements e ON e.order_id=o.id WHERE o.id=$1 AND o.customer_email=$2 AND o.status='paid' AND e.status='active'",
        [claims.orderId, claims.email]
      );
      if (!result.rowCount) return send(res, 403, { error: 'An active paid entitlement is required.' });
      return send(res, 200, { ok: true, orderId: claims.orderId });
    }
    return send(res, 404, { error: 'Not found.' });
  } catch (error) {
    console.error('Request failed:', error.message);
    return send(res, error.status || 500, { error: error.status ? error.message : 'The request could not be completed.' });
  }
});

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  server.listen(port, () => console.log(`Hyperfya replacement listening on ${port}`));
}
export { server };
