import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';
import { verifyStripeSignature, verifyAccessToken } from './security.js';
import { processStripeEvent } from './stripe-webhooks.js';

const { Pool } = pg;
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
const port = Number(process.env.PORT || 8787);
const maxBodyBytes = 256 * 1024;
const root = fileURLToPath(new URL('../public/', import.meta.url));
const pages = new Map([
  ['/', 'index.html'], ['/success', 'success.html'], ['/cancel', 'cancel.html'],
  ['/account', 'account.html'], ['/assets/app.css', 'app.css'], ['/assets/app.js', 'app.js']
]);
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" });
  res.end(JSON.stringify(data));
}
async function sendPage(res, file) {
  const path = resolve(root, file);
  if (!path.startsWith(resolve(root) + '/')) return send(res, 404, { error: 'Not found.' });
  try {
    const content = await readFile(path);
    const extension = file.slice(file.lastIndexOf('.'));
    res.writeHead(200, { 'Content-Type': mime[extension], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" });
    res.end(content);
  } catch { send(res, 404, { error: 'Page not found.' }); }
}
async function readJsonBody(req) {
  const raw = await readBody(req);
  try { return JSON.parse(raw.toString('utf8')); }
  catch { throw Object.assign(new Error('Invalid JSON request body.'), { status: 400 }); }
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
const sessionCookie = '__Host-hyperfya_session';
const sessionLifetimeSeconds = 2592000;
function parseCookies(header = '') { return Object.fromEntries(header.split(';').map(x => x.trim().split(/=(.*)/s).slice(0,2)).filter(([k,v]) => k && v !== undefined).map(([k,v]) => [k, decodeURIComponent(v)])); }
function hashSession(value) { return createHash('sha256').update(value).digest('hex'); }
function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required configuration: ${name}`);
  return value;
}
async function stripeCheckout({ email, priceId, mode, idempotencyKey }) {
  const form = new URLSearchParams({ ...(mode === 'subscription' ? { 'subscription_data[metadata][customer_email]': email } : {}), mode, success_url: `${requiredEnv('PUBLIC_BASE_URL')}/success?session_id={CHECKOUT_SESSION_ID}`, cancel_url: `${requiredEnv('PUBLIC_BASE_URL')}/cancel`, customer_email: email, 'line_items[0][price]': priceId, 'line_items[0][quantity]': '1' });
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
    if (req.method === 'GET' && pages.has(url.pathname)) return sendPage(res, pages.get(url.pathname));
    if (req.method === 'GET' && url.pathname === '/api/checkout-options') {
      return send(res, 200, {
        oneTimeEnabled: Boolean(process.env.STRIPE_PAYMENT_PRICE_ID && !process.env.STRIPE_PAYMENT_PRICE_ID.includes('replace_me')),
        subscriptionEnabled: Boolean(process.env.STRIPE_SUBSCRIPTION_PRICE_ID && !process.env.STRIPE_SUBSCRIPTION_PRICE_ID.includes('replace_me'))
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/health') {
      await pool.query('SELECT 1');
      return send(res, 200, { ok: true, service: 'hyperfya-funnel-v1' });
    }
    if (req.method === 'POST' && url.pathname === '/api/session/exchange') {
      const input = await readJsonBody(req);
      const claims = verifyAccessToken(input.token, { secret: process.env.ACCESS_TOKEN_SECRET });
      if (!claims) return send(res, 401, { error: 'This access link is invalid or has expired. Request a fresh link.' });
      let entitlement;
      if (claims.subscriptionId) entitlement = await pool.query("SELECT s.stripe_subscription_id AS reference FROM subscriptions s JOIN subscription_entitlements e USING(stripe_subscription_id) WHERE s.stripe_subscription_id=$1 AND lower(s.customer_email)=lower($2) AND e.status='active' AND s.status IN ('active','trialing') AND (e.access_until IS NULL OR e.access_until > now())", [claims.subscriptionId, claims.email]);
      else if (claims.orderId) entitlement = await pool.query("SELECT o.id AS reference FROM orders o JOIN entitlements e ON e.order_id=o.id WHERE o.id=$1 AND lower(o.customer_email)=lower($2) AND o.status='paid' AND e.status='active'", [claims.orderId, claims.email]);
      if (!entitlement?.rowCount) return send(res, 403, { error: 'No active entitlement was found for this access link.' });
      const session = randomBytes(32).toString('base64url');
      const expiresAt = new Date(Date.now() + sessionLifetimeSeconds * 1000);
      const created = await pool.query('INSERT INTO customer_sessions(token_hash,access_token_hash,customer_email,order_id,stripe_subscription_id,expires_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(access_token_hash) DO NOTHING RETURNING id', [hashSession(session), hashSession(input.token), claims.email, claims.orderId ?? null, claims.subscriptionId ?? null, expiresAt]);
      if (!created.rowCount) return send(res, 409, { error: 'This access link has already been used. Request a fresh link if needed.' });
      res.setHeader('Set-Cookie', sessionCookie + '=' + session + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + sessionLifetimeSeconds);
      return send(res, 200, { ok: true, email: claims.email, expiresAt });
    }
    if (req.method === 'GET' && url.pathname === '/api/session') {
      const session = parseCookies(req.headers.cookie)[sessionCookie];
      if (!session) return send(res, 401, { error: 'No active customer session.' });
      const result = await pool.query("SELECT cs.customer_email,cs.expires_at,CASE WHEN cs.order_id IS NOT NULL THEN (o.status='paid' AND e.status='active') ELSE (s.status IN ('active','trialing') AND se.status='active' AND (se.access_until IS NULL OR se.access_until > now())) END AS entitled,cs.order_id,cs.stripe_subscription_id FROM customer_sessions cs LEFT JOIN orders o ON o.id=cs.order_id LEFT JOIN entitlements e ON e.order_id=cs.order_id LEFT JOIN subscriptions s ON s.stripe_subscription_id=cs.stripe_subscription_id LEFT JOIN subscription_entitlements se ON se.stripe_subscription_id=cs.stripe_subscription_id WHERE cs.token_hash=$1 AND cs.revoked_at IS NULL AND cs.expires_at > now()", [hashSession(session)]);
      if (!result.rowCount || !result.rows[0].entitled) { res.setHeader('Set-Cookie', sessionCookie + '=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0'); return send(res, 401, { error: 'Your session or entitlement is no longer active.' }); }
      await pool.query('UPDATE customer_sessions SET last_seen_at=now() WHERE token_hash=$1', [hashSession(session)]);
      return send(res, 200, { ok: true, email: result.rows[0].customer_email, expiresAt: result.rows[0].expires_at, orderId: result.rows[0].order_id, subscriptionId: result.rows[0].stripe_subscription_id });
    }
    if (req.method === 'POST' && url.pathname === '/api/session/logout') {
      const session = parseCookies(req.headers.cookie)[sessionCookie];
      if (session) await pool.query('UPDATE customer_sessions SET revoked_at=now() WHERE token_hash=$1 AND revoked_at IS NULL', [hashSession(session)]);
      res.setHeader('Set-Cookie', sessionCookie + '=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
      return send(res, 200, { ok: true });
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
      const input = await readJsonBody(req);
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
      const input = await readJsonBody(req);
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
      if (!claims) return send(res, 401, { error: 'This access link is invalid or has expired. Request a fresh link.' });
      if (claims.subscriptionId) {
        const subscription = await pool.query(
          "SELECT s.stripe_subscription_id,s.status,e.access_until FROM subscriptions s JOIN subscription_entitlements e USING(stripe_subscription_id) WHERE s.stripe_subscription_id=$1 AND lower(s.customer_email)=lower($2) AND e.status='active' AND s.status IN ('active','trialing') AND (e.access_until IS NULL OR e.access_until > now())",
          [claims.subscriptionId, claims.email]
        );
        if (!subscription.rowCount) return send(res, 403, { error: 'No active subscription entitlement was found for this access link.' });
        return send(res, 200, { ok: true, subscription: { id: subscription.rows[0].stripe_subscription_id, accessUntil: subscription.rows[0].access_until } });
      }
      if (!claims.orderId) return send(res, 401, { error: 'This access link does not contain a valid entitlement reference.' });
      const result = await pool.query(
        "SELECT o.id, o.status, o.created_at FROM orders o JOIN entitlements e ON e.order_id=o.id WHERE o.id=$1 AND o.customer_email=$2 AND o.status='paid' AND e.status='active'",
        [claims.orderId, claims.email]
      );
      if (!result.rowCount) return send(res, 403, { error: 'No active paid entitlement was found for this access link.' });
      return send(res, 200, { ok: true, order: { id: result.rows[0].id, purchasedAt: result.rows[0].created_at } });
    }
    return send(res, 404, { error: 'Not found.' });
  } catch (error) {
    console.error('Request failed:', error.message);
    return send(res, error.status || 500, { error: error.status ? error.message : 'The request could not be completed.' });
  }
});

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  server.listen(port, () => console.log(`Hyperfya replacement listening on ${port}`));
}
export { server };
