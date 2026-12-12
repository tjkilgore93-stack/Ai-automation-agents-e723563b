export async function createStripeCheckout({ email, priceId, mode, idempotencyKey, secretKey, publicBaseUrl, fetchImpl = fetch }) {
  if (!secretKey || !publicBaseUrl || !priceId || !idempotencyKey) throw new Error('Stripe checkout configuration is incomplete.');
  if (!['payment', 'subscription'].includes(mode)) throw new TypeError('Unsupported Stripe Checkout mode.');
  const base = new URL(publicBaseUrl);
  if (base.protocol !== 'https:' && base.hostname !== 'localhost' && base.hostname !== '127.0.0.1') throw new Error('Public checkout URL must use HTTPS.');
  const form = new URLSearchParams({
    ...(mode === 'subscription' ? { 'subscription_data[metadata][customer_email]': email } : {}),
    mode,
    success_url: base.origin + '/success?session_id={CHECKOUT_SESSION_ID}',
    cancel_url: base.origin + '/cancel',
    customer_email: email,
    'line_items[0][price]': priceId,
    'line_items[0][quantity]': '1'
  });
  const response = await fetchImpl('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + secretKey, 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': idempotencyKey },
    body: form,
    signal: AbortSignal.timeout(10000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.url) throw new Error('Checkout could not be created.');
  return data.url;
}

export async function sendResendEmail({ apiKey, from, to, subject, html, idempotencyKey, fetchImpl = fetch }) {
  if (!apiKey || !from || !to || !subject || !idempotencyKey) throw new Error('Email provider configuration is incomplete.');
  const response = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({ from, to: [to], subject, html }),
    signal: AbortSignal.timeout(10000)
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error('Resend rejected delivery: HTTP ' + response.status);
  return body.id ?? null;
}

export async function createStripeBillingPortal({ customerId, returnUrl, secretKey, fetchImpl = fetch }) {
  if (!customerId || !returnUrl || !secretKey) throw new Error('Stripe billing portal configuration is incomplete.');
  const destination = new URL(returnUrl);
  if (destination.protocol !== 'https:' && destination.hostname !== 'localhost' && destination.hostname !== '127.0.0.1') throw new Error('Billing portal return URL must use HTTPS.');
  const form = new URLSearchParams({ customer: customerId, return_url: destination.toString() });
  const response = await fetchImpl('https://api.stripe.com/v1/billing_portal/sessions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + secretKey, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
    signal: AbortSignal.timeout(10000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.url) throw new Error('Billing portal session could not be created.');
  return data.url;
}
