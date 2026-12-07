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

function isEmail(email) {
  if (typeof email !== 'string' || email.length > 254) return false;
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);
}

async function readStripeError(result) {
  const body = await result.json().catch(() => null);
  const detail = typeof body?.error?.message === 'string'
    ? body.error.message.slice(0, 300)
    : `HTTP ${result.status}`;
  return detail;
}

async function createCheckoutSession(email) {
  const normalizedEmail = normalizeEmail(email);
  if (!isEmail(normalizedEmail)) throw new HttpError(400, 'Enter a valid email address.');

  if (!envReady()) {
    return {
      demo: true,
      url: `${getPublicBaseUrl()}/success.html?demo=1&email=${encodeURIComponent(normalizedEmail)}`
    };
  }
  if (!courseAccessSecretReady()) {
    throw new HttpError(503, 'Course access is not configured yet.');
  }

  const publicUrl = getPublicBaseUrl();
  if (!publicUrl) throw new HttpError(503, 'Public checkout URL is not configured.');

  const params = new URLSearchParams({
    mode: 'payment',
    'line_items[0][price]': process.env.STRIPE_PRICE_ID,
    'line_items[0][quantity]': '1',
    customer_email: normalizedEmail,
    success_url: `${publicUrl}/success.html?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${publicUrl}/#checkout`,
    'metadata[product]': product.name.slice(0, 500)
  });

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
