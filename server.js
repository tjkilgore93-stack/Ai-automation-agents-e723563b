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
    console.error('Stripe checkout request failed.', { name: error?.name || 'Error' });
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
