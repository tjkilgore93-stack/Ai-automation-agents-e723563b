import { createHmac, createHash, timingSafeEqual, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { extname, isAbsolute, join, normalize, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '.');
const publicDir = join(root, 'public');
const dataDir = join(root, 'data');
const dataFile = join(dataDir, 'store.json');
// Only these repository-root files are intentionally exposed as legacy web assets.
// Everything else must live under public/ to be served.
const ROOT_PUBLIC_FILES = new Set([
  'index.html',
  'styles.css',
  'app.js',
  'success.html',
  'course.html',
  'hvac-call-handling-scorecard.html'
]);
const port = Number(process.env.PORT || 3000);
const baseUrl = process.env.BASE_URL || `http://localhost:${port}`;

function getPublicBaseUrl() {
  const configured = process.env.BASE_URL;
  if (process.env.NODE_ENV === 'production' && !configured) return null;
  try {
    const parsed = new URL(configured || baseUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}
const product = {
  name: 'AI Agent Automation Bootcamp',
  price: '$297',
  description: 'Build and launch one reliable AI-agent workflow for your creator business.'
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function loadStore() {
  try {
    const store = JSON.parse(await readFile(dataFile, 'utf8'));
    store.leads ||= [];
    store.orders ||= [];
    store.subscriptions ||= [];
    store.processedWebhookEvents ||= [];
    return store;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const store = { leads: [], orders: [], subscriptions: [], processedWebhookEvents: [] };
    await saveStore(store);
    return store;
  }
}

async function saveStore(store) {
  await mkdir(dataDir, { recursive: true });
  await writeFile(dataFile, JSON.stringify(store, null, 2));
}

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function readRawBody(request) {
  const chunks = [];
  let byteLength = 0;
  let tooLarge = false;
  for await (const chunk of request) {
    byteLength += chunk.length;
    if (tooLarge) continue;
    if (byteLength > 100_000) {
      tooLarge = true;
      chunks.length = 0;
      continue;
    }
    chunks.push(chunk);
  }
  if (tooLarge) throw new HttpError(413, 'Request body is too large.');
  return Buffer.concat(chunks).toString('utf8');
}

function parseJson(raw) {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    throw new HttpError(400, 'Invalid JSON body.');
  }
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function withinDirectory(baseDir, candidate) {
  const pathDifference = relative(baseDir, candidate);
  return pathDifference === '' || (!pathDifference.startsWith('..') && !isAbsolute(pathDifference));
}

async function body(request) {
  const input = parseJson(await readRawBody(request));
  if (!isRecord(input)) throw new HttpError(400, 'Request body must be a JSON object.');
  return input;
}

function envReady() {
  const secret = process.env.STRIPE_SECRET_KEY;
  const priceId = process.env.STRIPE_PRICE_ID;
  return Boolean(
    typeof secret === 'string' && /^sk_(test|live)_/.test(secret) &&
    typeof priceId === 'string' && /^price_[A-Za-z0-9]+$/.test(priceId)
  );
}

function courseAccessSecretReady() {
  return typeof process.env.COURSE_ACCESS_SECRET === 'string' &&
    Buffer.byteLength(process.env.COURSE_ACCESS_SECRET, 'utf8') >= 32;
}

function subscriptionEnvReady() {
  const secret = process.env.STRIPE_SECRET_KEY;
  const priceId = process.env.STRIPE_SUBSCRIPTION_PRICE_ID;
  return Boolean(
    typeof secret === 'string' && /^sk_(test|live)_/.test(secret) &&
    typeof priceId === 'string' && /^price_[A-Za-z0-9]+$/.test(priceId)
  );
}

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

async function readStripeError(result) {
  const body = await result.json().catch(() => null);
  return typeof body?.error?.message === 'string'
    ? body.error.message.slice(0, 300)
    : `HTTP ${result.status}`;
}

function isEmail(email) {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);
}

async function createCheckoutSession(email) {
  const normalizedEmail = normalizeEmail(email);
  if (!isEmail(normalizedEmail)) throw new HttpError(400, 'Enter a valid email address.');

  const publicUrl = getPublicBaseUrl();
  if (!publicUrl) throw new HttpError(503, 'Public checkout URL is not configured.');
  if (!envReady()) {
    return {
      demo: true,
      url: `${publicUrl}/success.html?demo=1&email=${encodeURIComponent(normalizedEmail)}`
    };
  }
  if (!courseAccessSecretReady()) {
    throw new HttpError(503, 'Course access is not configured yet.');
  }

  const params = new URLSearchParams({
    mode: 'payment',
    'line_items[0][price]': process.env.STRIPE_PRICE_ID,
    'line_items[0][quantity]': '1',
    customer_email: normalizedEmail,
    success_url: `${publicUrl}/success.html?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${publicUrl}/#checkout`,
    'metadata[product]': product.name.slice(0, 500)
  });

  let result;
  try {
    result = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: params
    });
  } catch (error) {
    console.error('Stripe checkout request failed or timed out.', {
      name: error?.name || 'Error',
      message: error?.message || 'Unknown Stripe error'
    });
    throw new HttpError(502, 'Stripe checkout could not be created.');
  }

  if (!result.ok) {
    const detail = await readStripeError(result);
    console.error('Stripe checkout rejected the request.', { status: result.status, detail });
    throw new HttpError(502, 'Stripe checkout could not be created.');
  }

  const session = await result.json().catch(() => null);
  if (!session || typeof session.url !== 'string' || !session.url.startsWith('https://')) {
    throw new HttpError(502, 'Stripe did not return a valid checkout URL.');
  }
  return session;
}

async function createSubscriptionCheckoutSession(email) {
  const normalizedEmail = normalizeEmail(email);
  if (!isEmail(normalizedEmail)) throw new HttpError(400, 'Enter a valid email address.');
  if (!subscriptionEnvReady()) throw new HttpError(503, 'Recurring checkout is not configured yet.');
  if (!courseAccessSecretReady()) throw new HttpError(503, 'Course access is not configured yet.');

  const publicUrl = getPublicBaseUrl();
  if (!publicUrl) throw new HttpError(503, 'Public checkout URL is not configured.');

  const params = new URLSearchParams({
    mode: 'subscription',
    'line_items[0][price]': process.env.STRIPE_SUBSCRIPTION_PRICE_ID,
    'line_items[0][quantity]': '1',
    customer_email: normalizedEmail,
    success_url: `${publicUrl}/?subscription=success&session_id={CHECKOUT_SESSION_ID}#plans`,
    cancel_url: `${publicUrl}/#plans`,
    'metadata[product]': 'Hyperfya Managed AI Automation',
    'subscription_data[metadata][product]': 'Hyperfya Managed AI Automation'
  });

  let result;
  try {
    result = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: params
    });
  } catch (error) {
    console.error('Stripe subscription checkout request failed or timed out.', {
      name: error?.name || 'Error',
      message: error?.message || 'Unknown Stripe error'
    });
    throw new HttpError(502, 'Stripe subscription checkout could not be created.');
  }

  if (!result.ok) {
    const detail = await readStripeError(result);
    console.error('Stripe subscription checkout rejected the request.', { status: result.status, detail });
    throw new HttpError(502, 'Stripe subscription checkout could not be created.');
  }

  const session = await result.json().catch(() => null);
  if (!session || typeof session.url !== 'string' || !session.url.startsWith('https://')) {
    throw new HttpError(502, 'Stripe did not return a valid subscription checkout URL.');
  }
  return session;
}

function upsertSubscription(store, subscription, extra = {}) {
  if (!subscription || typeof subscription.id !== 'string') return;
  const existing = store.subscriptions.find((item) => item.subscriptionId === subscription.id) || {};
  const price = subscription.items?.data?.[0]?.price;
  const record = {
    ...existing,
    subscriptionId: subscription.id,
    customerId: typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id || existing.customerId || null,
    status: subscription.status || existing.status || 'unknown',
    priceId: price?.id || existing.priceId || null,
    currentPeriodEnd: subscription.current_period_end ? new Date(subscription.current_period_end * 1000).toISOString() : existing.currentPeriodEnd || null,
    cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
    updatedAt: new Date().toISOString(),
    ...extra
  };
  const index = store.subscriptions.findIndex((item) => item.subscriptionId === subscription.id);
  if (index >= 0) store.subscriptions[index] = record;
  else store.subscriptions.push(record);
}

function verifyStripeSignature(raw, signature) {
  if (!process.env.STRIPE_WEBHOOK_SECRET || typeof signature !== 'string' || !signature) return false;
  const parts = Object.fromEntries(signature.split(',').map((part) => part.split('=')));
  const timestamp = Number(parts.t);
  if (!timestamp || Math.abs(Date.now() / 1000 - timestamp) > 300) return false;
  const expected = createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET)
    .update(`${timestamp}.${raw}`).digest('hex');
  const actual = Buffer.from(parts.v1 || '', 'utf8');
  const calculated = Buffer.from(expected, 'utf8');
  return actual.length === calculated.length && timingSafeEqual(actual, calculated);
}

function accessToken(email) {
  if (!courseAccessSecretReady()) {
    throw new HttpError(503, 'Course access is not configured.');
  }
  return createHmac('sha256', process.env.COURSE_ACCESS_SECRET)
    .update(email.toLowerCase()).digest('hex');
}

function isValidAccessToken(email, token) {
  if (!isEmail(email) || typeof token !== 'string') return false;
  const expected = Buffer.from(accessToken(email), 'utf8');
  const actual = Buffer.from(token, 'utf8');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function sendCourseEmail(email, token) {
  if (!process.env.RESEND_API_KEY || !process.env.FROM_EMAIL) return false;
  const result = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: process.env.FROM_EMAIL,
      to: [email],
      subject: `Your ${product.name} access`,
      html: `<p>Welcome to ${product.name}.</p><p><a href="${baseUrl}/course.html?email=${encodeURIComponent(email)}&token=${token}">Start the course</a></p><p>Keep this email for access.</p>`
    })
  });
  return result.ok;
}

const leadDeliveryLocks = new Map();

async function withLeadDeliveryLock(key, operation) {
  const previous = leadDeliveryLocks.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  leadDeliveryLocks.set(key, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (leadDeliveryLocks.get(key) === current) leadDeliveryLocks.delete(key);
  }
}

async function sendLeadEmail(email, idempotencyKey) {
  if (!process.env.RESEND_API_KEY || !process.env.FROM_EMAIL || !courseAccessSecretReady()) {
    return { configured: false, sent: false };
  }
  const origin = getPublicBaseUrl();
  if (!origin) {
    console.error('Lead email skipped: BASE_URL must be a valid HTTPS origin in production.');
    return { configured: false, sent: false };
  }
  const unsubscribeUrl = new URL(`/api/unsubscribe?email=${encodeURIComponent(email)}&token=${accessToken(email)}`, `${origin}/`).toString();
  const scorecardUrl = new URL('/hvac-call-handling-scorecard.html', `${origin}/`).toString();
  let result;
  try {
    result = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey
      },
      body: JSON.stringify({
        from: process.env.FROM_EMAIL,
        to: [email],
        subject: 'Your Hyperfya HVAC Call-Handling Scorecard',
        html: `<p>Thanks for requesting the Hyperfya HVAC Call-Handling Scorecard.</p><p><a href="${scorecardUrl}">Open your 10-point HVAC Call-Handling Scorecard</a></p><p>Use it to identify where calls, intake details, handoffs, and follow-up may be slipping through. Reply to this email if you would like to discuss one practical improvement for your team.</p><p><a href="${unsubscribeUrl}">Unsubscribe</a></p>`
      })
    });
  } catch (error) {
    console.error('Lead email request failed or timed out.', {
      name: error?.name || 'Error',
      message: error?.message || 'Unknown email provider error'
    });
    return { configured: true, sent: false };
  }
  if (!result.ok) {
    const providerBody = (await result.text().catch(() => '')).slice(0, 500);
    console.error('Lead email provider rejected the request.', {
      status: result.status,
      response: providerBody
    });
  }
  return { configured: true, sent: result.ok };
}

function crmIntakeConfiguration() {
  const intakeUrl = process.env.HYPERFYA_CRM_INTAKE_URL;
  const sourceToken = process.env.HYPERFYA_CRM_SOURCE_TOKEN;
  const ingestSecret = process.env.HYPERFYA_LEAD_INGEST_SECRET;
  const sourceOrigin = process.env.HYPERFYA_CRM_SOURCE_ORIGIN;
  const configuredValues = [intakeUrl, sourceToken, ingestSecret, sourceOrigin];
  if (configuredValues.every((value) => !value)) return null;
  if (configuredValues.some((value) => typeof value !== 'string' || !value.trim())) {
    return { invalid: true };
  }

  try {
    const intake = new URL(intakeUrl);
    const origin = new URL(sourceOrigin);
    if (intake.protocol !== 'https:' || origin.protocol !== 'https:' ||
        origin.origin !== sourceOrigin || sourceToken.length < 32 ||
        sourceToken.length > 128 || Buffer.byteLength(ingestSecret, 'utf8') < 32) {
      return { invalid: true };
    }
    return {
      url: intake.toString(),
      sourceToken,
      ingestSecret,
      origin: origin.origin
    };
  } catch {
    return { invalid: true };
  }
}

function optionalLeadText(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) || null : null;
}

async function syncLeadToCrm(lead, input) {
  if (lead.crmSync?.status === 'synced') return null;
  const config = crmIntakeConfiguration();
  if (!config) return null;
  if (config.invalid) return { synced: false, errorCode: 'CONFIGURATION_INVALID' };

  const payload = {
    sourceToken: config.sourceToken,
    firstName: lead.firstName || optionalLeadText(input.firstName, 80),
    lastName: lead.lastName || optionalLeadText(input.lastName, 80),
    email: lead.email,
    phone: lead.phone || optionalLeadText(input.phone, 40),
    company: lead.company || optionalLeadText(input.company, 160),
    serviceRequested: lead.serviceRequested || optionalLeadText(input.serviceRequested, 160) || 'HVAC call-handling scorecard',
    message: lead.message || optionalLeadText(input.message, 5000) || 'Requested the Hyperfya HVAC call-handling scorecard.',
    consent: true,
    marketingConsent: input.marketingConsent === true
  };

  let response;
  try {
    response = await fetch(config.url, {
      method: 'POST',
      signal: AbortSignal.timeout(5_000),
      headers: {
        Authorization: `Bearer ${config.ingestSecret}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': lead.id,
        Origin: config.origin
      },
      body: JSON.stringify(payload)
    });
  } catch (error) {
    console.error('CRM lead forwarding failed or timed out.', {
      name: error?.name || 'Error'
    });
    return { synced: false, errorCode: 'NETWORK_ERROR' };
  }

  const result = await response.json().catch(() => null);
  if (response.ok && typeof result?.leadId === 'string') {
    return { synced: true, leadId: result.leadId };
  }
  return {
    synced: false,
    errorCode: response.status === 429 ? 'RATE_LIMITED' : `HTTP_${response.status}`
  };
}

async function handleLead(request, response) {
  const input = await body(request);
  const email = String(input.email || '').trim().toLowerCase();
  if (!isEmail(email)) return json(response, 400, { error: 'Enter a valid email address.' });
  if (input.consent !== true) return json(response, 400, { error: 'Consent is required to receive the scorecard.' });

  return withLeadDeliveryLock(email, async () => {
    const store = await loadStore();
    let lead = store.leads.find((item) => item.email === email);
    if (lead?.unsubscribedAt) {
      return json(response, 409, { error: 'This address is unsubscribed. Use a different address to opt in.' });
    }
    if (!lead) {
      lead = {
        id: randomUUID(),
        email,
        consentAt: new Date().toISOString(),
        source: String(input.source || 'landing-page')
      };
      store.leads.push(lead);
    }
    lead.id ||= randomUUID();
    lead.firstName ||= optionalLeadText(input.firstName, 80);
    lead.lastName ||= optionalLeadText(input.lastName, 80);
    lead.phone ||= optionalLeadText(input.phone, 40);
    lead.company ||= optionalLeadText(input.company, 160);
    lead.serviceRequested ||= optionalLeadText(input.serviceRequested, 160);
    lead.message ||= optionalLeadText(input.message, 5000);

    await saveStore(store);
    const crmSync = await syncLeadToCrm(lead, input);
    if (crmSync) {
      const attempts = Number(lead.crmSync?.attempts || 0) + 1;
      lead.crmSync = {
        status: crmSync.synced ? 'synced' : 'pending',
        attempts,
        lastAttemptAt: new Date().toISOString(),
        ...(crmSync.synced
          ? { leadId: crmSync.leadId, syncedAt: new Date().toISOString(), errorCode: null }
          : { errorCode: crmSync.errorCode })
      };
      await saveStore(store);
    }

    if (lead.emailDelivery?.status === 'sent') {
      return json(response, 200, { ok: true, message: 'Your scorecard email was already sent. Please check your inbox.' });
    }

    const attemptStartedAt = lead.emailDelivery?.attemptStartedAt;
    if (lead.emailDelivery?.status === 'pending' && attemptStartedAt &&
        Date.now() - Date.parse(attemptStartedAt) > 23 * 60 * 60 * 1000) {
      return json(response, 200, {
        ok: true,
        message: 'Your scorecard email was already sent. Please check your inbox.'
      });
    }

    const previousAttempt = lead.emailDelivery?.status === 'pending'
      ? lead.emailDelivery.attemptStartedAt
      : null;
    if (previousAttempt && Date.now() - Date.parse(previousAttempt) > 23 * 60 * 60 * 1000) {
      return json(response, 202, {
        ok: true,
        message: 'Your scorecard email is still awaiting delivery confirmation. Please do not submit again; contact Hyperfya if it has not arrived.'
      });
    }

    const idempotencyKey = `hvac-scorecard/${lead.id || createHash('sha256').update(email).digest('hex')}`;
    lead.emailDelivery = {
      status: 'pending',
      idempotencyKey,
      attemptStartedAt: attemptStartedAt || new Date().toISOString()
    };
    await saveStore(store);

    const delivery = await sendLeadEmail(email, idempotencyKey);
    if (!delivery.configured) {
      lead.emailDelivery.status = 'not_configured';
      await saveStore(store);
      return json(response, 201, {
        ok: true,
        message: 'Your request was saved, but the scorecard email could not be sent automatically. Hyperfya will need to complete email setup.'
      });
    }
    if (!delivery.sent) {
      await saveStore(store);
      return json(response, 502, {
        error: 'Your request was saved, but email delivery could not be confirmed. Please avoid repeated submissions while delivery is checked.'
      });
    }

    lead.emailDelivery.status = 'sent';
    lead.emailDelivery.sentAt = new Date().toISOString();
    await saveStore(store);
    return json(response, 201, { ok: true, message: 'Your HVAC call-handling scorecard is on its way. Check your inbox.' });
  });
}

async function handleCheckout(request, response) {
  const input = await body(request);
  const email = String(input.email || '').trim().toLowerCase();
  if (!isEmail(email)) return json(response, 400, { error: 'Enter a valid email address.' });
  const session = await createCheckoutSession(email);
  if (session.demo) return json(response, 200, session);
  return json(response, 200, { url: session.url });
}

async function handleSubscriptionCheckout(request, response) {
  const input = await body(request);
  const email = String(input.email || '').trim().toLowerCase();
  if (!isEmail(email)) return json(response, 400, { error: 'Enter a valid email address.' });
  const session = await createSubscriptionCheckoutSession(email);
  return json(response, 200, { url: session.url });
}

async function handleWebhook(request, response) {
  const raw = await readRawBody(request);
  const signature = request.headers['stripe-signature'];
  if (!verifyStripeSignature(raw, signature)) return json(response, 400, { error: 'Invalid webhook signature.' });
  const event = parseJson(raw);
  if (!event || typeof event.type !== 'string' || !event.data?.object) {
    throw new HttpError(400, 'Invalid Stripe event payload.');
  }
  const object = event.data.object;
  if (event.type === 'checkout.session.completed' &&
      object.mode === 'payment' && !courseAccessSecretReady()) {
    throw new HttpError(503, 'Course access is not configured.');
  }
  const store = await loadStore();
  if (typeof event.id === 'string' && store.processedWebhookEvents.includes(event.id)) {
    return json(response, 200, { received: true, duplicate: true });
  }
  if (event.type === 'checkout.session.completed') {
    const email = String(object.customer_details?.email || object.customer_email || '').trim().toLowerCase();
    if (object.mode === 'subscription' && typeof object.subscription === 'string') {
      const existing = store.subscriptions.find((item) => item.subscriptionId === object.subscription) || {};
      const record = {
        ...existing,
        subscriptionId: object.subscription,
        customerId: typeof object.customer === 'string' ? object.customer : existing.customerId || null,
        email: isEmail(email) ? email : existing.email || null,
        checkoutSessionId: object.id,
        checkoutCompletedAt: new Date().toISOString(),
        status: existing.status && existing.status !== 'checkout_pending' ? existing.status : 'checkout_completed',
        updatedAt: new Date().toISOString()
      };
      const index = store.subscriptions.findIndex((item) => item.subscriptionId === object.subscription);
      if (index >= 0) store.subscriptions[index] = record;
      else store.subscriptions.push(record);
    } else if (isEmail(email) && !store.orders.some((order) => order.sessionId === object.id)) {
      store.orders.push({ sessionId: object.id, email, paidAt: new Date().toISOString(), product: product.name });
      await saveStore(store);
      await sendCourseEmail(email, accessToken(email));
    }
  } else if (event.type === 'customer.subscription.created' ||
             event.type === 'customer.subscription.updated' ||
             event.type === 'customer.subscription.deleted') {
    const subscription = object;
    upsertSubscription(store, subscription, {
      email: store.subscriptions.find((item) => item.subscriptionId === subscription.id)?.email || null
    });
  } else if (event.type === 'invoice.paid' || event.type === 'invoice.payment_failed') {
    const subscriptionId = typeof object.subscription === 'string'
      ? object.subscription
      : object.parent?.subscription_details?.subscription;
    if (typeof subscriptionId === 'string') {
      const existing = store.subscriptions.find((item) => item.subscriptionId === subscriptionId);
      if (existing) {
        existing.latestInvoiceStatus = event.type === 'invoice.paid' ? 'paid' : 'payment_failed';
        existing.updatedAt = new Date().toISOString();
      } else {
        store.subscriptions.push({
          subscriptionId,
          customerId: typeof object.customer === 'string' ? object.customer : null,
          status: 'pending_subscription_event',
          latestInvoiceStatus: event.type === 'invoice.paid' ? 'paid' : 'payment_failed',
          updatedAt: new Date().toISOString()
        });
      }
    }
  }

  if (typeof event.id === 'string') {
    store.processedWebhookEvents.push(event.id);
    if (store.processedWebhookEvents.length > 1000) store.processedWebhookEvents.splice(0, store.processedWebhookEvents.length - 1000);
  }
  await saveStore(store);
  return json(response, 200, { received: true });
}
async function handleCourseAccess(url, response) {
  const email = String(url.searchParams.get('email') || '').trim().toLowerCase();
  const token = String(url.searchParams.get('token') || '');
  if (!isValidAccessToken(email, token)) return json(response, 401, { error: 'Invalid course access.' });
  const store = await loadStore();
  const order = store.orders.find((item) => item.email === email);
  if (!order) return json(response, 403, { error: 'A completed purchase is required.' });
  return json(response, 200, { ok: true, product: order.product, email });
}

async function handleUnsubscribe(url, response) {
  const email = String(url.searchParams.get('email') || '').trim().toLowerCase();
  const token = String(url.searchParams.get('token') || '');
  if (!isValidAccessToken(email, token)) return json(response, 401, { error: 'Invalid unsubscribe link.' });
  const store = await loadStore();
  const lead = store.leads.find((item) => item.email === email);
  if (lead) lead.unsubscribedAt = new Date().toISOString();
  await saveStore(store);
  return json(response, 200, { ok: true, message: 'You have been unsubscribed.' });
}

async function staticFile(pathname, response) {
  let fileName;
  try {
    fileName = decodeURIComponent(pathname === '/' ? 'index.html' : pathname.slice(1));
  } catch {
    return json(response, 404, { error: 'Not found' });
  }

  const requested = normalize(join(publicDir, fileName));
  if (!withinDirectory(publicDir, requested)) {
    return json(response, 404, { error: 'Not found' });
  }

  try {
    let candidate = requested;
    let content;
    try {
      content = await readFile(candidate);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      // Preserve the legacy root-level website assets without exposing arbitrary
      // application source, configuration, data, or deployment files.
      if (!ROOT_PUBLIC_FILES.has(fileName)) throw error;
      candidate = join(root, fileName);
      content = await readFile(candidate);
    }
    const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
    response.writeHead(200, { 'Content-Type': `${types[extname(candidate)] || 'application/octet-stream'}; charset=utf-8` });
    response.end(content);
  } catch (error) {
    if (error.code === 'ENOENT') return json(response, 404, { error: 'Not found' });
    throw error;
  }
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, baseUrl);
    if (url.pathname === '/api/v1/health') {
      if (request.method !== 'GET') return json(response, 405, { error: 'Method not allowed.' });
      return json(response, 200, { ok: true, service: 'hyperfya-api', apiVersion: 'v1' });
    }
    if (url.pathname === '/api/v1' || url.pathname.startsWith('/api/v1/')) {
      return json(response, 404, { error: 'Not found.', code: 'NOT_FOUND' });
    }
    if (request.method === 'POST' && url.pathname === '/api/leads') return await handleLead(request, response);
    if (request.method === 'POST' && url.pathname === '/api/checkout') return await handleCheckout(request, response);
    if (request.method === 'POST' && url.pathname === '/api/subscription/checkout') return await handleSubscriptionCheckout(request, response);
    if (request.method === 'POST' && url.pathname === '/api/stripe/webhook') return await handleWebhook(request, response);
    if (request.method === 'GET' && url.pathname === '/api/health') return json(response, 200, { ok: true, paymentsConfigured: envReady(), subscriptionsConfigured: subscriptionEnvReady(), emailConfigured: Boolean(process.env.RESEND_API_KEY && process.env.FROM_EMAIL) });
    if (request.method === 'GET' && url.pathname === '/api/course-access') return await handleCourseAccess(url, response);
    if (request.method === 'GET' && url.pathname === '/api/unsubscribe') return await handleUnsubscribe(url, response);
    if (request.method === 'GET') return await staticFile(url.pathname, response);
    return json(response, 405, { error: 'Method not allowed.' });
  } catch (error) {
    if (error instanceof HttpError) return json(response, error.status, { error: error.message });
    console.error(error);
    return json(response, 500, { error: 'The request could not be completed.' });
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(port, () => console.log(`Funnel running at ${baseUrl}`));
}

export { server, accessToken, verifyStripeSignature, upsertSubscription };
