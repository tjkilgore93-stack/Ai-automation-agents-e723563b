import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';
import { verifyStripeSignature, verifyAccessToken } from './security.js';
import { processStripeEvent } from './stripe-webhooks.js';
import { consumeRateLimit } from './rate-limit.js';
import { createStripeCheckout, createStripeBillingPortal } from './providers.js';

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

function securityHeaders() {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    ...(process.env.NODE_ENV === 'production' ? { 'Strict-Transport-Security': 'max-age=31536000' } : {})
  };
}
function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...securityHeaders() });
  res.end(JSON.stringify(data));
}
async function sendPage(res, file) {
  const path = resolve(root, file);
  if (!path.startsWith(resolve(root) + '/')) return send(res, 404, { error: 'Not found.' });
  try {
    const content = await readFile(path);
    const extension = file.slice(file.lastIndexOf('.'));
    res.writeHead(200, { 'Content-Type': mime[extension], 'Cache-Control': 'no-store', ...securityHeaders(), 'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" });
    res.end(content);
  } catch { send(res, 404, { error: 'Page not found.' }); }
}
async function readJsonBody(req) {
  const raw = await readBody(req);
  try {
    const value = JSON.parse(raw.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON object.');
    return value;
  } catch { throw Object.assign(new Error('Invalid JSON request body.'), { status: 400 }); }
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
function parseCookies(header = '') {
  const cookies = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try { cookies[key] = decodeURIComponent(value); } catch { /* Ignore malformed cookie values. */ }
  }
  return cookies;
}
function hashSession(value) { return createHash('sha256').update(value).digest('hex'); }
function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required configuration: ${name}`);
  return value;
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
      const claims = typeof input.token === 'string' && input.token.length <= 2048 ? verifyAccessToken(input.token, { secret: process.env.ACCESS_TOKEN_SECRET }) : null;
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
    if (req.method === 'POST' && url.pathname === '/api/access/resend') {
      const input = await readJsonBody(req);
      const email = String(input.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return send(res, 400, { error: 'A valid email is required.' });
      const resendLimit = await consumeRateLimit(pool, { key: hashSession('access-resend:' + email), limit: 3, windowSeconds: 3600 });
      if (!resendLimit.allowed) { res.setHeader('Retry-After', String(resendLimit.retryAfterSeconds)); return send(res, 429, { error: 'Too many access-link requests. Try again later.' }); }
      const active = await pool.query(
        `SELECT kind,order_id,subscription_id,customer_email FROM (
           SELECT 'purchase'::text AS kind,o.id AS order_id,NULL::text AS subscription_id,o.customer_email,o.created_at AS sort_at
           FROM orders o JOIN entitlements e ON e.order_id=o.id
           WHERE lower(o.customer_email)=lower($1) AND o.status='paid' AND e.status='active'
           UNION ALL
           SELECT 'subscription'::text,NULL::uuid,s.stripe_subscription_id,s.customer_email,s.updated_at
           FROM subscriptions s JOIN subscription_entitlements e USING(stripe_subscription_id)
           WHERE lower(s.customer_email)=lower($1) AND s.status IN ('active','trialing') AND e.status='active' AND (e.access_until IS NULL OR e.access_until > now())
         ) eligible ORDER BY sort_at DESC LIMIT 1`,
        [email]
      );
      if (active.rowCount) {
        const record = active.rows[0];
        const template = record.kind === 'subscription' ? 'subscription-access' : 'course-access';
        const payload = record.kind === 'subscription' ? { subscriptionId: record.subscription_id } : { orderId: record.order_id };
        await pool.query(
          'INSERT INTO email_outbox(delivery_key,recipient,template,payload) VALUES($1,$2,$3,$4::jsonb)',
          ['access-resend:' + randomBytes(16).toString('hex'), record.customer_email, template, JSON.stringify(payload)]
        );
      }
      return send(res, 202, { ok: true, message: 'If an active purchase or subscription matches that email, a fresh access link will be sent.' });
    }
    if (req.method === 'GET' && url.pathname === '/api/session') {
      const session = parseCookies(req.headers.cookie)[sessionCookie];
      if (!session) return send(res, 401, { error: 'No active customer session.' });
      const result = await pool.query("SELECT cs.customer_email,cs.expires_at,CASE WHEN cs.order_id IS NOT NULL THEN (o.status='paid' AND e.status='active') ELSE (s.status IN ('active','trialing') AND se.status='active' AND (se.access_until IS NULL OR se.access_until > now())) END AS entitled,cs.order_id,cs.stripe_subscription_id FROM customer_sessions cs LEFT JOIN orders o ON o.id=cs.order_id LEFT JOIN entitlements e ON e.order_id=cs.order_id LEFT JOIN subscriptions s ON s.stripe_subscription_id=cs.stripe_subscription_id LEFT JOIN subscription_entitlements se ON se.stripe_subscription_id=cs.stripe_subscription_id WHERE cs.token_hash=$1 AND cs.revoked_at IS NULL AND cs.expires_at > now()", [hashSession(session)]);
      if (!result.rowCount || !result.rows[0].entitled) { res.setHeader('Set-Cookie', sessionCookie + '=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0'); return send(res, 401, { error: 'Your session or entitlement is no longer active.' }); }
      await pool.query('UPDATE customer_sessions SET last_seen_at=now() WHERE token_hash=$1', [hashSession(session)]);
      return send(res, 200, { ok: true, email: result.rows[0].customer_email, expiresAt: result.rows[0].expires_at, orderId: result.rows[0].order_id, subscriptionId: result.rows[0].stripe_subscription_id });
    }
    if (req.method === 'POST' && url.pathname === '/api/customer/billing-portal') {
      const origin = req.headers.origin;
      if (origin !== new URL(requiredEnv('PUBLIC_BASE_URL')).origin) return send(res, 403, { error: 'A same-origin request is required to manage billing.' });
      const session = parseCookies(req.headers.cookie)[sessionCookie];
      if (!session) return send(res, 401, { error: 'Sign in to manage your subscription.' });
      const active = await pool.query(
        "SELECT s.stripe_customer_id FROM customer_sessions cs JOIN subscriptions s ON s.stripe_subscription_id=cs.stripe_subscription_id JOIN subscription_entitlements e ON e.stripe_subscription_id=s.stripe_subscription_id WHERE cs.token_hash=$1 AND cs.revoked_at IS NULL AND cs.expires_at > now() AND s.status IN ('active','trialing') AND e.status='active' AND (e.access_until IS NULL OR e.access_until > now())",
        [hashSession(session)]
      );
      if (!active.rowCount || !active.rows[0].stripe_customer_id) return send(res, 403, { error: 'No active subscription is available to manage.' });
      const portalLimit = await consumeRateLimit(pool, { key: hashSession('billing-portal:' + hashSession(session)), limit: 5, windowSeconds: 3600 });
      if (!portalLimit.allowed) { res.setHeader('Retry-After', String(portalLimit.retryAfterSeconds)); return send(res, 429, { error: 'Too many billing-portal requests. Try again later.' }); }
      const portalUrl = await createStripeBillingPortal({
        customerId: active.rows[0].stripe_customer_id,
        returnUrl: new URL('/account', requiredEnv('PUBLIC_BASE_URL')).toString(),
        secretKey: requiredEnv('STRIPE_SECRET_KEY')
      });
      return send(res, 200, { url: portalUrl });
    }
    if (req.method === 'POST' && url.pathname === '/api/session/logout') {
      const origin = req.headers.origin;
      if (origin !== new URL(requiredEnv('PUBLIC_BASE_URL')).origin) return send(res, 403, { error: 'A same-origin request is required to sign out.' });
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
      const checkoutLimit = await consumeRateLimit(pool, { key: hashSession('checkout:' + email), limit: 5, windowSeconds: 3600 });
      if (!checkoutLimit.allowed) { res.setHeader('Retry-After', String(checkoutLimit.retryAfterSeconds)); return send(res, 429, { error: 'Too many checkout attempts. Try again later.' }); }
      const checkoutUrl = await createStripeCheckout({ email, priceId, mode: subscription ? 'subscription' : 'payment', idempotencyKey, secretKey: requiredEnv('STRIPE_SECRET_KEY'), publicBaseUrl: requiredEnv('PUBLIC_BASE_URL') });
      return send(res, 200, { url: checkoutUrl });
    }
    if (req.method === 'POST' && url.pathname === '/api/leads') {
      const input = await readJsonBody(req);
      const email = String(input.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || input.consent !== true) return send(res, 400, { error: 'Valid email and explicit consent are required.' });
      const purpose = String(input.consentPurpose || '').trim();
      if (!purpose || purpose.length > 300) return send(res, 400, { error: 'A specific consent purpose is required.' });
      const leadLimit = await consumeRateLimit(pool, { key: hashSession('lead:' + email), limit: 3, windowSeconds: 86400 });
      if (!leadLimit.allowed) { res.setHeader('Retry-After', String(leadLimit.retryAfterSeconds)); return send(res, 429, { error: 'Too many update requests. Try again tomorrow.' }); }
      await pool.query(
        'INSERT INTO leads(email,consent_purpose,consent_at,source) VALUES($1,$2,now(),$3) ON CONFLICT(email) DO UPDATE SET consent_purpose=EXCLUDED.consent_purpose,consent_at=EXCLUDED.consent_at,source=EXCLUDED.source',
        [email, purpose, String(input.source || 'website').slice(0,100)]
      );
      return send(res, 201, { ok: true });
    }
    return send(res, 404, { error: 'Not found.' });
  } catch (error) {
    console.error('Request failed:', error.message);
    return send(res, error.status || 500, { error: error.status ? error.message : 'The request could not be completed.' });
  }
});

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  server.listen(port, '0.0.0.0', () => console.log(`Hyperfya replacement listening on 0.0.0.0:${port}`));
}
export { server, pool };
