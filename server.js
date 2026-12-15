import { createServer } from 'node:http'
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.DATA_DIR || resolve(ROOT, 'data')
const STORE_FILE = resolve(DATA_DIR, 'store.json')
const MAX_BODY_BYTES = 100 * 1024
const PRODUCT = { name: 'AI Agent Automation Bootcamp', price: '$297' }
const STATIC_ASSETS = new Set([
  'index.html',
  'styles.css',
  'app.js',
  'course.html',
  'success.html',
  'hvac-call-handling-scorecard.html',
])
let storeWriteLock = Promise.resolve()

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.name = 'HttpError'
    this.status = status
  }
}

function json(response, status, data) {
  if (response.writableEnded) return
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(JSON.stringify(data))
}

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : ''
}

function isEmail(email) {
  return typeof email === 'string' && email.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)
}

function getPublicBaseUrl() {
  const configured = typeof process.env.BASE_URL === 'string' ? process.env.BASE_URL.trim() : ''
  if (configured) {
    try {
      const url = new URL(configured)
      if (!['http:', 'https:'].includes(url.protocol)) return null
      if (process.env.NODE_ENV === 'production' && url.protocol !== 'https:') return null
      return url.origin
    } catch {
      return null
    }
  }
  if (process.env.NODE_ENV === 'production') return null
  return 'http://localhost:' + (process.env.PORT || '3000')
}

function courseAccessSecretReady() {
  return typeof process.env.COURSE_ACCESS_SECRET === 'string'
    && Buffer.byteLength(process.env.COURSE_ACCESS_SECRET, 'utf8') >= 32
}

function envReady() {
  return typeof process.env.STRIPE_SECRET_KEY === 'string'
    && /^sk_(test|live)_/.test(process.env.STRIPE_SECRET_KEY)
    && typeof process.env.STRIPE_PRICE_ID === 'string'
    && /^price_[A-Za-z0-9]+$/.test(process.env.STRIPE_PRICE_ID)
}

function subscriptionEnvReady() {
  return typeof process.env.STRIPE_SECRET_KEY === 'string'
    && /^sk_(test|live)_/.test(process.env.STRIPE_SECRET_KEY)
    && typeof process.env.STRIPE_SUBSCRIPTION_PRICE_ID === 'string'
    && /^price_[A-Za-z0-9]+$/.test(process.env.STRIPE_SUBSCRIPTION_PRICE_ID)
}

async function readRawBody(request) {
  const declaredLength = Number(request.headers['content-length'] || 0)
  if (declaredLength > MAX_BODY_BYTES) throw new HttpError(413, 'Request body is too large.')
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Request body is too large.')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function parseJson(raw) {
  try {
    return JSON.parse(raw)
  } catch {
    throw new HttpError(400, 'Invalid JSON body.')
  }
}

async function body(request) {
  const raw = await readRawBody(request)
  const value = parseJson(raw)
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'Request body must be a JSON object.')
  }
  return value
}

function defaultStore() {
  return { leads: [], orders: [], subscriptions: [], processedWebhookEvents: [] }
}

async function loadStore() {
  try {
    const raw = await readFile(STORE_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    return {
      ...defaultStore(),
      ...(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}),
      leads: Array.isArray(parsed?.leads) ? parsed.leads : [],
      orders: Array.isArray(parsed?.orders) ? parsed.orders : [],
      subscriptions: Array.isArray(parsed?.subscriptions) ? parsed.subscriptions : [],
      processedWebhookEvents: Array.isArray(parsed?.processedWebhookEvents) ? parsed.processedWebhookEvents : [],
    }
  } catch (error) {
    if (error?.code === 'ENOENT') return defaultStore()
    throw error
  }
}

async function saveStore(store) {
  await mkdir(DATA_DIR, { recursive: true })
  const temporaryPath = STORE_FILE + '.' + randomUUID() + '.tmp'
  await writeFile(temporaryPath, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 })
  await rename(temporaryPath, STORE_FILE)
}

async function withStoreWriteLock(operation) {
  const previous = storeWriteLock
  let release
  storeWriteLock = new Promise((resolveLock) => { release = resolveLock })
  await previous
  try {
    return await operation()
  } finally {
    release()
  }
}

function safeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

function accessToken(email) {
  if (!courseAccessSecretReady()) throw new Error('Course access is not configured.')
  return createHmac('sha256', process.env.COURSE_ACCESS_SECRET)
    .update(normalizeEmail(email))
    .digest('hex')
}

function isValidAccessToken(email, token) {
  try {
    return isEmail(normalizeEmail(email)) && safeEqual(accessToken(email), token)
  } catch {
    return false
  }
}

const STRIPE_WEBHOOK_IDEMPOTENCY_RETENTION_MS = 45 * 24 * 60 * 60 * 1000

export function retainProcessedWebhookEvents(events, now = Date.now()) {
  const cutoff = now - STRIPE_WEBHOOK_IDEMPOTENCY_RETENTION_MS
  const processedAt = new Date(now).toISOString()
  const retained = []

  for (const entry of Array.isArray(events) ? events : []) {
    if (typeof entry === 'string' && entry.length > 0) {
      // Migrate the pre-timestamp string ledger conservatively. Retain old
      // IDs for a fresh 45-day window instead of accidentally replaying them.
      retained.push({ id: entry, processedAt })
      continue
    }
    if (!entry || typeof entry.id !== 'string' || !entry.id) continue

    const timestamp = Date.parse(entry.processedAt)
    if (!Number.isFinite(timestamp)) {
      retained.push({ id: entry.id, processedAt })
    } else if (timestamp >= cutoff) {
      retained.push({ id: entry.id, processedAt: new Date(timestamp).toISOString() })
    }
  }
  return retained
}

async function fetchStripeResource(resourcePath) {
  const secret = process.env.STRIPE_SECRET_KEY;
  if (typeof secret !== 'string' || !/^sk_(test|live)_/.test(secret)) {
    throw new HttpError(503, 'Stripe API is not configured for webhook reconciliation.');
  }

  let response;
  try {
    response = await fetch('https://api.stripe.com/v1/' + resourcePath, {
      method: 'GET',
      signal: AbortSignal.timeout(8_000),
      headers: { Authorization: 'Bearer ' + secret },
    });
  } catch (error) {
    console.error('Stripe state reconciliation failed.', { name: error?.name || 'Error' });
    throw new HttpError(503, 'Stripe state could not be reconciled. Please retry the webhook.');
  }

  if (response.status === 404) return null;
  if (!response.ok) {
    console.error('Stripe state reconciliation returned an error.', { status: response.status });
    throw new HttpError(503, 'Stripe state could not be reconciled. Please retry the webhook.');
  }

  const result = await response.json().catch(() => null);
  if (!result || typeof result !== 'object' || Array.isArray(result) || typeof result.id !== 'string') {
    throw new HttpError(503, 'Stripe returned an invalid canonical resource.');
  }
  return result;
}

async function fetchCurrentStripeSubscription(subscriptionId) {
  if (typeof subscriptionId !== 'string' || !/^sub_[A-Za-z0-9]+$/.test(subscriptionId)) {
    throw new HttpError(400, 'Invalid Stripe subscription reference.');
  }
  return fetchStripeResource('subscriptions/' + encodeURIComponent(subscriptionId));
}

async function fetchCurrentStripeInvoice(invoiceId) {
  if (typeof invoiceId !== 'string' || !/^in_[A-Za-z0-9]+$/.test(invoiceId)) {
    throw new HttpError(400, 'Invalid Stripe invoice reference.');
  }
  return fetchStripeResource('invoices/' + encodeURIComponent(invoiceId));
}

function upsertSubscription(store, subscription, extras = {}) {
  if (!subscription || typeof subscription.id !== 'string' || !subscription.id) return null
  if (!Array.isArray(store.subscriptions)) store.subscriptions = []
  const index = store.subscriptions.findIndex((item) => item.subscriptionId === subscription.id)
  const existing = index >= 0 ? store.subscriptions[index] : {}
  const firstPrice = subscription.items?.data?.[0]?.price?.id
  const record = {
    ...existing,
    subscriptionId: subscription.id,
    customerId: typeof subscription.customer === 'string' ? subscription.customer : existing.customerId || null,
    email: isEmail(normalizeEmail(extras.email)) ? normalizeEmail(extras.email) : existing.email || null,
    status: typeof subscription.status === 'string' ? subscription.status : existing.status || 'unknown',
    currentPeriodEnd: subscription.current_period_end ?? existing.currentPeriodEnd ?? null,
    cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
    priceId: typeof firstPrice === 'string' ? firstPrice : existing.priceId || null,
    updatedAt: new Date().toISOString(),
  }
  // Remove fields from the superseded event.created ordering strategy.
  delete record.lastSubscriptionEventCreated
  delete record.lastInvoiceEventCreated
  if (index >= 0) store.subscriptions[index] = record
  else store.subscriptions.push(record)
  return record
}

async function readStripeError(result) {
  const payload = await result.json().catch(() => null)
  return typeof payload?.error?.message === 'string'
    ? payload.error.message.slice(0, 300)
    : 'HTTP ' + result.status
}

async function createStripeSession(params) {
  let result
  try {
    result = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: 'Bearer ' + process.env.STRIPE_SECRET_KEY,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params,
    })
  } catch (error) {
    console.error('Stripe checkout request failed.', { name: error?.name || 'Error' })
    throw new HttpError(502, 'Stripe checkout could not be created.')
  }
  if (!result.ok) {
    const detail = await readStripeError(result)
    console.error('Stripe checkout rejected the request.', { status: result.status, detail })
    throw new HttpError(502, 'Stripe checkout could not be created.')
  }
  const session = await result.json().catch(() => null)
  if (!session || typeof session.url !== 'string' || !session.url.startsWith('https://')) {
    throw new HttpError(502, 'Stripe did not return a valid checkout URL.')
  }
  return session
}

async function createCheckoutSession(email) {
  const normalizedEmail = normalizeEmail(email)
  if (!isEmail(normalizedEmail)) throw new HttpError(400, 'Enter a valid email address.')
  if (!envReady()) {
    if (process.env.NODE_ENV === 'production') throw new HttpError(503, 'Stripe checkout is not configured yet.')
    const publicUrl = getPublicBaseUrl()
    if (!publicUrl) throw new HttpError(503, 'Public checkout URL is not configured.')
    return {
      demo: true,
      url: publicUrl + '/success.html?demo=1&email=' + encodeURIComponent(normalizedEmail),
    }
  }
  if (!courseAccessSecretReady()) throw new HttpError(503, 'Course access is not configured yet.')
  const publicUrl = getPublicBaseUrl()
  if (!publicUrl) throw new HttpError(503, 'Public checkout URL is not configured.')
  const params = new URLSearchParams({
    mode: 'payment',
    'line_items[0][price]': process.env.STRIPE_PRICE_ID,
    'line_items[0][quantity]': '1',
    customer_email: normalizedEmail,
    success_url: publicUrl + '/success.html?session_id={CHECKOUT_SESSION_ID}',
    cancel_url: publicUrl + '/#checkout',
    'metadata[product]': PRODUCT.name.slice(0, 500),
  })
  return createStripeSession(params)
}

async function createSubscriptionCheckoutSession(email) {
  const normalizedEmail = normalizeEmail(email)
  if (!isEmail(normalizedEmail)) throw new HttpError(400, 'Enter a valid email address.')
  if (!subscriptionEnvReady()) throw new HttpError(503, 'Recurring checkout is not configured yet.')
  const publicUrl = getPublicBaseUrl()
  if (!publicUrl) throw new HttpError(503, 'Public checkout URL is not configured.')
  const params = new URLSearchParams({
    mode: 'subscription',
    'line_items[0][price]': process.env.STRIPE_SUBSCRIPTION_PRICE_ID,
    'line_items[0][quantity]': '1',
    customer_email: normalizedEmail,
    success_url: publicUrl + '/success.html?type=subscription&session_id={CHECKOUT_SESSION_ID}',
    cancel_url: publicUrl + '/#managed-growth',
    'metadata[product]': 'Hyperfya Managed Growth',
  })
  return createStripeSession(params)
}

async function sendLeadEmail(email, idempotencyKey) {
  if (!process.env.RESEND_API_KEY || !process.env.FROM_EMAIL || !courseAccessSecretReady()) {
    return { configured: false, sent: false }
  }
  const origin = getPublicBaseUrl()
  if (!origin) {
    console.error('Lead email skipped: BASE_URL must be a valid public HTTPS origin in production.')
    return { configured: false, sent: false }
  }
  const unsubscribeUrl = origin + '/api/unsubscribe?email=' + encodeURIComponent(email)
    + '&token=' + encodeURIComponent(accessToken(email))
  const scorecardUrl = origin + '/hvac-call-handling-scorecard.html'
  const message = {
    from: process.env.FROM_EMAIL,
    to: [email],
    subject: 'Your Hyperfya HVAC Call-Handling Scorecard',
    html: '<p>Thanks for requesting the Hyperfya HVAC Call-Handling Scorecard.</p>'
      + '<p><a href="' + scorecardUrl + '">Open your HVAC Call-Handling Scorecard</a></p>'
      + '<p>Use the scorecard to review how your team handles inbound calls and missed opportunities.</p>'
      + '<p><a href="' + unsubscribeUrl + '">Unsubscribe</a></p>',
  }
  try {
    const result = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(8_000),
      headers: {
        Authorization: 'Bearer ' + process.env.RESEND_API_KEY,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(message),
    })
    if (!result.ok) {
      console.error('Lead email provider rejected the request.', { status: result.status })
      return { configured: true, sent: false }
    }
    const providerResult = await result.json().catch(() => null)
    return { configured: true, sent: true, providerId: providerResult?.id || null }
  } catch (error) {
    console.error('Lead email request failed or timed out.', { name: error?.name || 'Error' })
    return { configured: true, sent: false }
  }
}

async function sendCourseEmail(email, token, sessionId) {
  if (!process.env.RESEND_API_KEY || !process.env.FROM_EMAIL || !getPublicBaseUrl()) return { configured: false, sent: false }
  const origin = getPublicBaseUrl()
  const accessUrl = origin + '/api/course-access?email=' + encodeURIComponent(email)
    + '&token=' + encodeURIComponent(token)
  try {
    const result = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(8_000),
      headers: {
        Authorization: 'Bearer ' + process.env.RESEND_API_KEY,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'course-access/' + (sessionId || createHash('sha256').update(email).digest('hex')),
      },
      body: JSON.stringify({
        from: process.env.FROM_EMAIL,
        to: [email],
        subject: 'Your AI Agent Automation Bootcamp access',
        html: '<p>Your purchase is confirmed.</p><p><a href="' + accessUrl + '">Access your course</a></p>',
      }),
    })
    return { configured: true, sent: result.ok }
  } catch (error) {
    console.error('Course email request failed.', { name: error?.name || 'Error' })
    return { configured: true, sent: false }
  }
}

async function deliverCourseAccessForSession(store, session) {
  const email = normalizeEmail(session.customer_details?.email || session.customer_email || '')
  if (!isEmail(email) || session.payment_status !== 'paid') return
  let order = store.orders.find((item) => item.sessionId === session.id)
  if (!order) {
    order = {
      sessionId: session.id,
      email,
      paidAt: new Date().toISOString(),
      product: PRODUCT.name,
      emailDelivery: { status: 'pending' },
    }
    store.orders.push(order)
    await saveStore(store)
  }
  if (order.emailDelivery?.status === 'sent') return

  const delivery = await sendCourseEmail(email, accessToken(email), session.id)
  if (!delivery.sent) {
    order.emailDelivery = {
      status: delivery.configured ? 'failed' : 'not_configured',
      lastAttemptAt: new Date().toISOString(),
    }
    await saveStore(store)
    throw new HttpError(502, 'Course access email delivery could not be confirmed.')
  }
  order.emailDelivery = { status: 'sent', sentAt: new Date().toISOString() }
  await saveStore(store)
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
    return { url: intake.toString(), sourceToken, ingestSecret, origin: origin.origin };
  } catch {
    return { invalid: true };
  }
}

function optionalLeadText(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) || null : null;
}

function crmConsentSnapshot(lead) {
  return {
    marketingConsent: lead.marketingConsent === true,
    aiProcessingConsent: lead.aiProcessingConsent === true,
  };
}

async function syncLeadToCrm(lead, input, options = {}) {
  const consentSnapshot = crmConsentSnapshot(lead);
  const marketingConsentRevoked = options.marketingConsentRevoked === true;
  const previouslySynced = lead.crmSync?.status === 'synced'
    && JSON.stringify(lead.crmSync.consentSnapshot) === JSON.stringify(consentSnapshot)
    && (lead.crmSync.marketingConsentRevoked === true) === marketingConsentRevoked;
  if (previouslySynced) return null;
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
    serviceRequested: lead.serviceRequested || optionalLeadText(input.serviceRequested, 160),
    message: lead.message || optionalLeadText(input.message, 5000),
    consent: true,
    marketingConsent: lead.marketingConsent === true,
    aiProcessingConsent: marketingConsentRevoked ? false : lead.aiProcessingConsent === true,
    ...(marketingConsentRevoked ? { marketingConsentRevoked: true } : {})
  };

  let response;
  try {
    response = await fetch(config.url, {
      method: 'POST',
      signal: AbortSignal.timeout(5_000),
      headers: {
        Authorization: `Bearer ${config.ingestSecret}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': lead.id + ':consent:' + createHash('sha256').update(
          marketingConsentRevoked
            ? JSON.stringify({ consentSnapshot, operation: 'marketing-revocation' })
            : JSON.stringify(consentSnapshot)
        ).digest('hex'),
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
    return { synced: true, leadId: result.leadId, consentSnapshot, marketingConsentRevoked };
  }
  return {
    synced: false,
    errorCode: response.status === 429 ? 'RATE_LIMITED' : `HTTP_${response.status}`
  };
}

async function handleLead(request, response) {
  const input = await body(request)
  const email = normalizeEmail(input.email)
  if (!isEmail(email)) return json(response, 400, { error: 'Enter a valid email address.' })
  if (input.consent !== true) return json(response, 400, { error: 'Consent is required to receive the scorecard.' })

  return withStoreWriteLock(async () => {
    const store = await loadStore()
    let lead = store.leads.find((item) => item.email === email)
    if (lead?.unsubscribedAt) {
      return json(response, 409, { error: 'This address is unsubscribed. Use a different address to opt in.' })
    }
    if (!lead) {
      lead = {
        id: randomUUID(),
        email,
        consentAt: new Date().toISOString(),
        source: String(input.source || 'landing-page').slice(0, 120),
      }
      store.leads.push(lead)
    }
    lead.id ||= randomUUID()
    lead.firstName ||= optionalLeadText(input.firstName, 80)
    lead.lastName ||= optionalLeadText(input.lastName, 80)
    lead.phone ||= optionalLeadText(input.phone, 40)
    lead.company ||= optionalLeadText(input.company, 160)
    lead.serviceRequested ||= optionalLeadText(input.serviceRequested, 160)
    lead.message ||= optionalLeadText(input.message, 5000)
    if (typeof lead.marketingConsent !== 'boolean') lead.marketingConsent = false
    if (typeof lead.aiProcessingConsent !== 'boolean') lead.aiProcessingConsent = false
    // A checked box is a new explicit opt-in. An unchecked repeat submission
    // never silently revokes an earlier grant; purpose-specific revocation must
    // be recorded as a separate consent-ledger event.
    if (input.marketingConsent === true && lead.marketingConsent !== true) {
      lead.marketingConsent = true
      lead.marketingConsentAt = new Date().toISOString()
    }
    if (input.aiProcessingConsent === true && lead.aiProcessingConsent !== true) {
      lead.aiProcessingConsent = true
      lead.aiProcessingConsentAt = new Date().toISOString()
    }

    await saveStore(store)
    // Start CRM forwarding alongside the existing scorecard delivery to avoid
    // serially adding the CRM timeout to the lead's first response.
    const crmSyncPromise = syncLeadToCrm(lead, input)
    const persistCrmSync = async () => {
      const crmSync = await crmSyncPromise
      if (crmSync) {
        const attempts = Number(lead.crmSync?.attempts || 0) + 1
        lead.crmSync = {
          status: crmSync.synced ? 'synced' : 'pending',
          attempts,
          lastAttemptAt: new Date().toISOString(),
          ...(crmSync.synced
            ? { leadId: crmSync.leadId, syncedAt: new Date().toISOString(), errorCode: null, consentSnapshot: crmSync.consentSnapshot, marketingConsentRevoked: crmSync.marketingConsentRevoked }
            : { errorCode: crmSync.errorCode })
        }
      }
      await saveStore(store)
    }

    if (lead.emailDelivery?.status === 'sent') {
      await persistCrmSync()
      return json(response, 200, { ok: true, message: 'Your scorecard email was already sent. Please check your inbox.' })
    }

    const attemptStartedAt = lead.emailDelivery?.attemptStartedAt
    if (lead.emailDelivery?.status === 'pending' && attemptStartedAt
      && Date.now() - Date.parse(attemptStartedAt) > 23 * 60 * 60 * 1000) {
      await persistCrmSync()
      return json(response, 202, {
        ok: true,
        message: 'Your scorecard email is still awaiting delivery confirmation. Please do not submit again while delivery is checked.',
      })
    }

    const idempotencyKey = 'hvac-scorecard/' + (lead.id || createHash('sha256').update(email).digest('hex'))
    lead.emailDelivery = {
      status: 'pending',
      idempotencyKey,
      attemptStartedAt: attemptStartedAt || new Date().toISOString(),
    }
    await saveStore(store)

    const delivery = await sendLeadEmail(email, idempotencyKey)
    if (!delivery.configured) {
      lead.emailDelivery.status = 'not_configured'
      await persistCrmSync()
      return json(response, 201, {
        ok: true,
        message: 'Your request was saved, but email delivery is not configured or could not be sent automatically. Hyperfya needs to complete email setup.',
      })
    }
    if (!delivery.sent) {
      await persistCrmSync()
      return json(response, 502, {
        error: 'Your request was saved, but email delivery could not be confirmed. Please avoid repeated submissions while delivery is checked.',
      })
    }

    lead.emailDelivery.status = 'sent'
    lead.emailDelivery.sentAt = new Date().toISOString()
    lead.emailDelivery.providerId = delivery.providerId || null
    await persistCrmSync()
    return json(response, 201, { ok: true, message: 'Your HVAC call-handling scorecard is on its way. Check your inbox.' })
  })
}

async function handleCheckout(request, response) {
  const input = await body(request)
  const email = normalizeEmail(input.email)
  if (!isEmail(email)) return json(response, 400, { error: 'Enter a valid email address.' })
  const session = await createCheckoutSession(email)
  if (session.demo) return json(response, 200, session)
  return json(response, 200, { url: session.url })
}

async function handleSubscriptionCheckout(request, response) {
  const input = await body(request)
  const email = normalizeEmail(input.email)
  if (!isEmail(email)) return json(response, 400, { error: 'Enter a valid email address.' })
  const session = await createSubscriptionCheckoutSession(email)
  return json(response, 200, { url: session.url })
}

function verifyStripeSignature(raw, signature) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET
  if (typeof secret !== 'string' || !secret || typeof signature !== 'string') return false
  const parts = signature.split(',')
  const timestampPart = parts.find((part) => part.startsWith('t='))
  const signatures = parts.filter((part) => part.startsWith('v1=')).map((part) => part.slice(3))
  const timestamp = Number(timestampPart?.slice(2))
  if (!Number.isInteger(timestamp) || Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 300) return false
  const expected = createHmac('sha256', secret).update(String(timestamp) + '.' + raw).digest('hex')
  return signatures.some((candidate) => safeEqual(expected, candidate))
}

async function handleWebhook(request, response) {
  if (typeof process.env.STRIPE_WEBHOOK_SECRET !== 'string' || !process.env.STRIPE_WEBHOOK_SECRET) {
    throw new HttpError(503, 'Payment webhook is not configured.')
  }
  const raw = await readRawBody(request)
  if (!verifyStripeSignature(raw, request.headers['stripe-signature'])) {
    return json(response, 400, { error: 'Invalid webhook signature.' })
  }
  const event = parseJson(raw)
  if (!event || typeof event.id !== 'string' || !event.id || typeof event.type !== 'string' || !event.data?.object) {
    throw new HttpError(400, 'Invalid Stripe event payload.')
  }
  const object = event.data.object
  const stripeApiKey = process.env.STRIPE_SECRET_KEY
  if (typeof event.livemode === 'boolean'
    && typeof stripeApiKey === 'string'
    && /^sk_(test|live)_/.test(stripeApiKey)
    && event.livemode !== stripeApiKey.startsWith('sk_live_')) {
    throw new HttpError(503, 'Stripe webhook mode does not match the configured API key.')
  }
  if ((event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded')
    && object.mode === 'payment' && !courseAccessSecretReady()) {
    throw new HttpError(503, 'Course access is not configured.')
  }

  return withStoreWriteLock(async () => {
  const store = await loadStore()
  store.processedWebhookEvents = retainProcessedWebhookEvents(store.processedWebhookEvents)
  if (typeof event.id === 'string'
    && store.processedWebhookEvents.some((entry) => entry.id === event.id)) {
    await saveStore(store)
    return json(response, 200, { received: true, duplicate: true })
  }

  if (event.type === 'checkout.session.completed') {
    const email = normalizeEmail(object.customer_details?.email || object.customer_email || '')
    if (object.mode === 'subscription' && typeof object.subscription === 'string') {
      const currentSubscription = await fetchCurrentStripeSubscription(object.subscription)
      // A 404 means the resource was deleted or expired from Stripe's retained
      // test data. Never resurrect it from an old checkout snapshot.
      const subscriptionSnapshot = currentSubscription || {
        id: object.subscription,
        customer: typeof object.customer === 'string' ? object.customer : null,
        status: 'canceled',
      }
      const existing = store.subscriptions.find((item) => item.subscriptionId === object.subscription) || {}
      upsertSubscription(store, subscriptionSnapshot, {
        email: isEmail(email) ? email : existing.email || null,
      })
      const record = store.subscriptions.find((item) => item.subscriptionId === object.subscription)
      if (record) {
        record.checkoutSessionId = object.id
        record.checkoutCompletedAt ||= new Date().toISOString()
      }
    } else if (object.mode === 'payment' && object.payment_status === 'paid' && isEmail(email)) {
      await deliverCourseAccessForSession(store, object)
    }
  } else if (event.type === 'checkout.session.async_payment_succeeded' && object.mode === 'payment') {
    await deliverCourseAccessForSession(store, object)
  } else if (
    event.type === 'customer.subscription.created'
    || event.type === 'customer.subscription.updated'
    || event.type === 'customer.subscription.deleted'
  ) {
    // Stripe does not guarantee event order, and event.created has only
    // second-level precision. Reconcile against the current API resource rather
    // than comparing event timestamps or trusting an older snapshot payload.
    const currentSubscription = await fetchCurrentStripeSubscription(object.id)
    // A missing resource is a tombstone, not permission to replay an older
    // active/trialing snapshot from a delayed event.
    const subscriptionSnapshot = currentSubscription || { ...object, status: 'canceled' }
    const existing = store.subscriptions.find((item) => item.subscriptionId === object.id)
    upsertSubscription(store, subscriptionSnapshot, { email: existing?.email || null })
  } else if (event.type === 'invoice.paid' || event.type === 'invoice.payment_failed') {
    const currentInvoice = await fetchCurrentStripeInvoice(object.id)
    // Stripe can permanently remove old test-mode invoices after its retention
    // period. A missing invoice has no current state to apply, so acknowledge
    // the event without recreating deleted billing data.
    if (currentInvoice) {
      const subscriptionId = typeof currentInvoice.subscription === 'string'
        ? currentInvoice.subscription
        : currentInvoice.parent?.subscription_details?.subscription
      if (typeof subscriptionId === 'string') {
        const currentSubscription = await fetchCurrentStripeSubscription(subscriptionId)
        const existing = store.subscriptions.find((item) => item.subscriptionId === subscriptionId)
        if (!currentSubscription) {
          const record = upsertSubscription(store, {
            id: subscriptionId,
            customer: typeof currentInvoice.customer === 'string' ? currentInvoice.customer : null,
            status: 'canceled',
          }, { email: existing?.email || null })
          if (record) record.status = 'canceled'
        } else {
          upsertSubscription(store, currentSubscription, { email: existing?.email || null })
          const latestInvoiceId = typeof currentSubscription.latest_invoice === 'string'
            ? currentSubscription.latest_invoice
            : currentSubscription.latest_invoice?.id
          const latestInvoiceObject = currentSubscription.latest_invoice
            && typeof currentSubscription.latest_invoice === 'object'
            ? currentSubscription.latest_invoice
            : null
          if (typeof latestInvoiceId === 'string') {
            const latestInvoice = latestInvoiceId === currentInvoice.id
              ? currentInvoice
              : latestInvoiceObject?.id === latestInvoiceId
                ? latestInvoiceObject
                : await fetchCurrentStripeInvoice(latestInvoiceId)
            if (latestInvoice) {
              const record = store.subscriptions.find((item) => item.subscriptionId === subscriptionId)
              if (record) {
                record.latestInvoiceId = latestInvoice.id
                record.latestInvoiceStatus = latestInvoice.status || 'unknown'
                record.updatedAt = new Date().toISOString()
              }
            }
          }
        }
      }
    }
  }

  if (typeof event.id === 'string') {
    store.processedWebhookEvents.push({
      id: event.id,
      processedAt: new Date().toISOString(),
    })
  }
  await saveStore(store)
  return json(response, 200, { received: true })
  })
}

async function handleCourseAccess(url, response) {
  const email = normalizeEmail(url.searchParams.get('email') || '')
  const token = String(url.searchParams.get('token') || '')
  if (!isValidAccessToken(email, token)) return json(response, 401, { error: 'Invalid course access.' })
  const store = await loadStore()
  const order = store.orders.find((item) => item.email === email)
  if (!order) return json(response, 403, { error: 'A completed purchase is required.' })
  return json(response, 200, { ok: true, product: order.product, email })
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character])
}

function handleUnsubscribeConfirmation(url, response) {
  const email = normalizeEmail(url.searchParams.get('email') || '')
  const token = String(url.searchParams.get('token') || '')
  if (!isValidAccessToken(email, token)) {
    return json(response, 401, { error: 'Invalid unsubscribe link.' })
  }

  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>Confirm unsubscribe | Hyperfya</title></head><body>'
    + '<main><h1>Unsubscribe from Hyperfya emails?</h1>'
    + '<p>Confirm below if you no longer want to receive these emails.</p>'
    + '<form method="post" action="/api/unsubscribe">'
    + '<input type="hidden" name="email" value="' + escapeHtml(email) + '">'
    + '<input type="hidden" name="token" value="' + escapeHtml(token) + '">'
    + '<button type="submit">Confirm unsubscribe</button></form></main></body></html>'

  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  })
  response.end(html)
}

async function handleUnsubscribe(request, response) {
  const contentType = String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
  if (contentType !== 'application/x-www-form-urlencoded') {
    throw new HttpError(415, 'Unsubscribe confirmation must use a form submission.')
  }
  const form = new URLSearchParams(await readRawBody(request))
  const email = normalizeEmail(form.get('email') || '')
  const token = String(form.get('token') || '')
  if (!isValidAccessToken(email, token)) return json(response, 401, { error: 'Invalid unsubscribe link.' })

  return withStoreWriteLock(async () => {
    const store = await loadStore()
    const lead = store.leads.find((item) => item.email === email)
    if (lead) {
      const revokedAt = new Date().toISOString()
      lead.unsubscribedAt ||= revokedAt
      if (lead.marketingConsent === true) {
        lead.marketingConsent = false
        lead.marketingConsentRevokedAt = revokedAt
      }
      await saveStore(store)

      // Email unsubscribe is a marketing-purpose revocation. Propagate that
      // change to the CRM consent ledger without revoking the separate AI
      // processing purpose or creating a duplicate lead.
      const crmSync = await syncLeadToCrm(lead, {}, { marketingConsentRevoked: true })
      if (crmSync) {
        lead.crmSync = {
          status: crmSync.synced ? 'synced' : 'pending',
          attempts: Number(lead.crmSync?.attempts || 0) + 1,
          lastAttemptAt: new Date().toISOString(),
          ...(crmSync.synced
            ? { leadId: crmSync.leadId, syncedAt: new Date().toISOString(), errorCode: null, consentSnapshot: crmSync.consentSnapshot, marketingConsentRevoked: crmSync.marketingConsentRevoked }
            : { errorCode: crmSync.errorCode })
        }
        await saveStore(store)
      }
    }
    return json(response, 200, { ok: true, message: 'You have been unsubscribed.' })
  })
}

async function staticFile(pathname, response, method = 'GET') {
  let fileName
  try {
    fileName = decodeURIComponent(pathname === '/' ? 'index.html' : pathname.slice(1))
  } catch {
    return json(response, 404, { error: 'Not found' })
  }
  if (!STATIC_ASSETS.has(fileName) || fileName.includes('/') || fileName.includes('\\')) {
    return json(response, 404, { error: 'Not found' })
  }
  const filePath = resolve(ROOT, fileName)
  if (!filePath.startsWith(ROOT + sep)) return json(response, 404, { error: 'Not found' })
  let content
  try {
    content = await readFile(filePath)
  } catch {
    return json(response, 404, { error: 'Not found' })
  }
  const extension = fileName.split('.').pop()
  const mime = extension === 'css' ? 'text/css'
    : extension === 'js' ? 'application/javascript'
      : 'text/html'
  response.writeHead(200, {
    'Content-Type': mime + '; charset=utf-8',
    'Cache-Control': 'public, max-age=300',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(method === 'HEAD' ? undefined : content)
}

async function handleRequest(request, response) {
  const method = request.method || 'GET'
  let url
  try {
    url = new URL(request.url || '/', 'http://' + (request.headers.host || 'localhost'))
  } catch {
    return json(response, 400, { error: 'Invalid request URL.' })
  }

  if (url.pathname === '/api/v1/health' || url.pathname === '/api/health') {
    if (method !== 'GET' && method !== 'HEAD') return json(response, 405, { error: 'Method not allowed.' })
    return json(response, 200, { ok: true, service: 'hyperfya-api', apiVersion: 'v1' })
  }
  if (url.pathname.startsWith('/api/v1/')) {
    return json(response, 404, { error: 'Not found.', code: 'NOT_FOUND' })
  }
  if (url.pathname === '/api/leads') {
    if (method !== 'POST') return json(response, 405, { error: 'Method not allowed.' })
    return handleLead(request, response)
  }
  if (url.pathname === '/api/checkout') {
    if (method !== 'POST') return json(response, 405, { error: 'Method not allowed.' })
    return handleCheckout(request, response)
  }
  if (url.pathname === '/api/subscription/checkout') {
    if (method !== 'POST') return json(response, 405, { error: 'Method not allowed.' })
    return handleSubscriptionCheckout(request, response)
  }
  if (url.pathname === '/api/stripe/webhook') {
    if (method !== 'POST') return json(response, 405, { error: 'Method not allowed.' })
    return handleWebhook(request, response)
  }
  if (url.pathname === '/api/course-access') {
    if (method !== 'GET') return json(response, 405, { error: 'Method not allowed.' })
    return handleCourseAccess(url, response)
  }
  if (url.pathname === '/api/unsubscribe') {
    if (method === 'GET') return handleUnsubscribeConfirmation(url, response)
    if (method === 'POST') return handleUnsubscribe(request, response)
    return json(response, 405, { error: 'Method not allowed.' })
  }
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    return json(response, 404, { error: 'Not found.', code: 'NOT_FOUND' })
  }
  if (method === 'GET' || method === 'HEAD') return staticFile(url.pathname, response, method)
  return json(response, 404, { error: 'Not found' })
}

const server = createServer(async (request, response) => {
  try {
    await handleRequest(request, response)
  } catch (error) {
    if (response.writableEnded) return
    const status = error instanceof HttpError ? error.status : 500
    const message = error instanceof HttpError ? error.message : 'The request could not be completed.'
    if (!(error instanceof HttpError)) {
      console.error('Request failed.', { name: error?.name || 'Error', message: error?.message || 'Unknown error' })
    }
    json(response, status, { error: message })
  }
})

export { server, accessToken, fetchStripeResource, fetchCurrentStripeSubscription, fetchCurrentStripeInvoice, retainProcessedWebhookEvents, upsertSubscription }

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000)
  server.listen(port, () => console.log('Hyperfya funnel listening on port ' + port))
}
