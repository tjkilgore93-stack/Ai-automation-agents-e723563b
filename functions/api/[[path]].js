import { qualifyLead } from "../../lead-agent/qualification.js";

const PRODUCT = {
  name: "AI Agent Automation Bootcamp",
  price: "$297"
};

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const encoder = new TextEncoder();

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

function html(content, status = 200) {
  return new Response(content, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }
  });
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

async function readRawText(request) {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let byteLength = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    byteLength += value.byteLength;
    if (byteLength > 100_000) {
      await reader.cancel();
      throw httpError(413, "Request body is too large.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function readJson(request) {
  const text = await readRawText(request);
  let value;
  try { value = JSON.parse(text || "{}"); } catch { throw httpError(400, "Invalid JSON body."); }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw httpError(400, "Request body must be a JSON object.");
  }
  return value;
}

function validEmail(value) {
  return typeof value === "string" && EMAIL_RE.test(value.trim());
}

function configured(env, ...names) {
  return names.every((name) => typeof env[name] === "string" && env[name].length > 0);
}

async function hmacHex(secret, value) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
  return Array.from(signature, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function safeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

async function tokenFor(env, email) {
  if (!configured(env, "COURSE_ACCESS_SECRET") || encoder.encode(env.COURSE_ACCESS_SECRET).length < 32) {
    throw httpError(503, "Course access is not configured.");
  }
  return hmacHex(env.COURSE_ACCESS_SECRET, email.toLowerCase());
}

async function validToken(env, email, token) {
  if (!validEmail(email) || typeof token !== "string") return false;
  return safeEqual(await tokenFor(env, email.trim().toLowerCase()), token);
}

async function courseTokenFor(env, email, sessionId, expiresAt) {
  if (!configured(env, "COURSE_ACCESS_SECRET") || encoder.encode(env.COURSE_ACCESS_SECRET).length < 32) {
    throw httpError(503, "Course access is not configured.");
  }
  const payload = `${email.toLowerCase()}\n${sessionId}\n${expiresAt}`;
  return `${expiresAt}.${await hmacHex(env.COURSE_ACCESS_SECRET, payload)}`;
}

async function validCourseToken(env, email, sessionId, token) {
  if (!validEmail(email) || typeof sessionId !== "string" || !/^cs_(test|live)_[A-Za-z0-9]+$/.test(sessionId) ||
      typeof token !== "string") return false;
  const [expiryText, signature, extra] = token.split(".");
  if (extra !== undefined || !/^\d{10}$/.test(expiryText || "") || !/^[a-f0-9]{64}$/.test(signature || "")) return false;
  const expiresAt = Number(expiryText);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + 31 * 24 * 60 * 60) return false;
  return safeEqual(await courseTokenFor(env, email.trim().toLowerCase(), sessionId, expiresAt), token);
}

async function sendEmail(env, message, idempotencyKey) {
  if (!configured(env, "RESEND_API_KEY", "FROM_EMAIL")) return { configured: false, sent: false };
  const headers = {
    authorization: `Bearer ${env.RESEND_API_KEY}`,
    "content-type": "application/json"
  };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers,
      body: JSON.stringify({ from: env.FROM_EMAIL, ...message }),
      signal: AbortSignal.timeout(8000)
    });
    return { configured: true, sent: response.ok, status: response.status };
  } catch {
    return { configured: true, sent: false, status: 0 };
  }
}

async function createCheckout(env, email, mode) {
  const priceName = mode === "subscription" ? "STRIPE_SUBSCRIPTION_PRICE_ID" : "STRIPE_PRICE_ID";
  if (!configured(env, "STRIPE_SECRET_KEY", priceName)) {
    throw httpError(503, mode === "subscription" ? "Recurring checkout is not configured yet." : "Secure checkout is not configured yet.");
  }
  const origin = env.BASE_URL;
  if (!origin) throw httpError(503, "The public site URL is not configured.");
  let base;
  try { base = new URL(origin).origin; } catch { throw httpError(503, "The public site URL is invalid."); }
  if (!base.startsWith("https://")) throw httpError(503, "The public site URL must use HTTPS.");

  const params = new URLSearchParams({
    mode,
    "line_items[0][price]": env[priceName],
    "line_items[0][quantity]": "1",
    customer_email: email,
    success_url: mode === "subscription"
      ? `${base}/?subscription=success&session_id={CHECKOUT_SESSION_ID}#plans`
      : `${base}/success.html?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: mode === "subscription" ? `${base}/#plans` : `${base}/#checkout`,
    "metadata[product]": mode === "subscription" ? "Hyperfya Managed AI Automation" : PRODUCT.name
  });
  if (mode === "subscription") {
    params.set("subscription_data[metadata][product]", "Hyperfya Managed AI Automation");
  }
  const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      "content-type": "application/x-www-form-urlencoded"
    },
    body: params
  });
  const result = await response.json();
  if (!response.ok || typeof result.url !== "string" || !result.url.startsWith("https://")) {
    throw httpError(502, "Stripe could not create a secure checkout session.");
  }
  return { url: result.url };
}


async function handleLeadAgentIntake(request, env) {
  if (!env.HYPERFYA_DB) throw httpError(503, "Lead storage is not configured.");
  const input = await readJson(request);
  let assessment;
  try {
    assessment = qualifyLead(input);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) {
      throw httpError(400, error.message);
    }
    throw error;
  }

  const lead = assessment.lead;
  const existingLead = await env.HYPERFYA_DB.prepare(
    "SELECT unsubscribed_at FROM leads WHERE email = ?"
  ).bind(lead.email).first();
  if (existingLead?.unsubscribed_at) {
    throw httpError(409, "This address is unsubscribed. Contact Hyperfya directly if you want to make a new request.");
  }

  const now = new Date().toISOString();
  const businessProfile = {
    businessName: lead.businessName,
    businessType: lead.businessType,
    problem: lead.problem,
    desiredOutcome: lead.desiredOutcome,
    timeline: lead.timeline,
    role: lead.role,
    requestedNextStep: lead.requestedNextStep
  };
  const qualification = {
    score: assessment.score,
    scoring: assessment.scoring,
    route: assessment.route,
    missingFields: assessment.missingFields,
    assessedAt: now,
    requiresHumanApproval: true
  };

  await env.HYPERFYA_DB.prepare(
    "INSERT INTO lead_agent_intakes (email, consent_at, source, business_profile_json, qualification_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET consent_at = excluded.consent_at, source = excluded.source, business_profile_json = excluded.business_profile_json, qualification_json = excluded.qualification_json, updated_at = excluded.updated_at"
  ).bind(
    lead.email,
    now,
    lead.source,
    JSON.stringify(businessProfile),
    JSON.stringify(qualification),
    now,
    now
  ).run();

  return json({
    ok: true,
    score: assessment.score,
    route: assessment.route,
    missingFields: assessment.missingFields,
    requiresHumanApproval: true,
    message: "Your request has been recorded for Hyperfya review. No automated message or appointment has been sent."
  }, 201);
}

async function handleLead(request, env) {
  if (!env.HYPERFYA_DB) throw httpError(503, "Lead storage is not configured.");
  const input = await readJson(request);
  const email = String(input.email || "").trim().toLowerCase();
  if (!validEmail(email)) throw httpError(400, "Enter a valid email address.");
  if (input.consent !== true) throw httpError(400, "Consent is required to receive the scorecard.");

  await env.HYPERFYA_DB.prepare(
    "INSERT OR IGNORE INTO leads (email, consent_at, source) VALUES (?, ?, ?)"
  ).bind(email, new Date().toISOString(), String(input.source || "landing-page").slice(0, 120)).run();

  let lead = await env.HYPERFYA_DB.prepare("SELECT * FROM leads WHERE email = ?").bind(email).first();
  if (!lead) throw httpError(503, "Your request could not be saved. Please try again.");
  if (lead.unsubscribed_at) throw httpError(409, "This address is unsubscribed. Use a different address to opt in.");
  if (lead.delivery_status === "sent") {
    return json({ ok: true, message: "Your scorecard email was already sent. Please check your inbox." });
  }
  const attemptTime = Date.parse(lead.attempt_started_at || "");
  const pendingIsFresh = Number.isFinite(attemptTime) && Date.now() - attemptTime < 5 * 60 * 1000;
  if (lead.delivery_status === "pending" && pendingIsFresh) {
    return json({ ok: true, message: "Your scorecard request is already being processed. Please avoid submitting again." }, 202);
  }

  const idempotencyKey = `hvac-scorecard/${lead.id}`;
  const staleCutoff = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const claim = await env.HYPERFYA_DB.prepare(
    "UPDATE leads SET delivery_status = 'pending', idempotency_key = ?, attempt_started_at = ? WHERE email = ? AND (delivery_status IS NULL OR delivery_status IN ('not_configured', 'failed') OR (delivery_status = 'pending' AND (attempt_started_at IS NULL OR attempt_started_at <= ?)))"
  ).bind(idempotencyKey, new Date().toISOString(), email, staleCutoff).run();
  if (!claim.meta?.changes) {
    lead = await env.HYPERFYA_DB.prepare("SELECT * FROM leads WHERE email = ?").bind(email).first();
    if (lead?.delivery_status === "sent") return json({ ok: true, message: "Your scorecard email was already sent. Please check your inbox." });
    return json({ ok: true, message: "Your scorecard request is already being processed. Please avoid submitting again." }, 202);
  }

  if (!configured(env, "COURSE_ACCESS_SECRET", "RESEND_API_KEY", "FROM_EMAIL") ||
      encoder.encode(env.COURSE_ACCESS_SECRET || "").length < 32 || !env.BASE_URL) {
    await env.HYPERFYA_DB.prepare("UPDATE leads SET delivery_status = 'not_configured' WHERE email = ?").bind(email).run();
    return json({
      ok: true,
      message: "Your request was saved, but automatic scorecard email delivery is not configured yet."
    }, 201);
  }

  let origin;
  try { origin = new URL(env.BASE_URL).origin; } catch {
    await env.HYPERFYA_DB.prepare("UPDATE leads SET delivery_status = 'not_configured' WHERE email = ?").bind(email).run();
    return json({ ok: true, message: "Your request was saved, but email delivery needs configuration." }, 201);
  }
  if (!origin.startsWith("https://")) {
    await env.HYPERFYA_DB.prepare("UPDATE leads SET delivery_status = 'not_configured' WHERE email = ?").bind(email).run();
    return json({ ok: true, message: "Your request was saved, but email delivery needs a public HTTPS URL." }, 201);
  }

  const token = await tokenFor(env, email);
  const scorecardUrl = new URL("/hvac-call-handling-scorecard.html", origin).toString();
  const unsubscribeUrl = new URL(`/api/unsubscribe?email=${encodeURIComponent(email)}&token=${token}`, origin).toString();
  const delivery = await sendEmail(env, {
    to: [email],
    subject: "Your Hyperfya HVAC Call-Handling Scorecard",
    html: `<p>Thanks for requesting the Hyperfya HVAC Call-Handling Scorecard.</p><p><a href="${scorecardUrl}">Open your 10-point HVAC Call-Handling Scorecard</a></p><p>Use it to identify where calls, intake details, handoffs, and follow-up may be slipping through. Reply to this email if you would like to discuss one practical improvement for your team.</p><p><a href="${unsubscribeUrl}">Unsubscribe</a></p>`
  }, idempotencyKey);

  if (!delivery.sent) {
    await env.HYPERFYA_DB.prepare("UPDATE leads SET delivery_status = 'failed' WHERE email = ?").bind(email).run();
    return json({ error: "Your request was saved, but email delivery could not be confirmed. Please try again later." }, 502);
  }
  await env.HYPERFYA_DB.prepare(
    "UPDATE leads SET delivery_status = 'sent', sent_at = ? WHERE email = ?"
  ).bind(new Date().toISOString(), email).run();
  return json({ ok: true, message: "Your HVAC call-handling scorecard is on its way. Check your inbox." }, 201);
}

async function verifyStripeSignature(raw, signature, secret) {
  if (!secret || typeof signature !== "string") return false;
  const parts = signature.split(",").map((item) => item.split("="));
  const timestamp = Number(parts.find(([key]) => key === "t")?.[1]);
  const signatures = parts.filter(([key]) => key === "v1").map(([, value]) => value);
  if (!timestamp || Math.abs(Date.now() / 1000 - timestamp) > 300 || !signatures.length) return false;
  const expected = await hmacHex(secret, `${timestamp}.${raw}`);
  return signatures.some((candidate) => safeEqual(expected, candidate));
}

async function sendCourseAccessEmail(env, email, sessionId, eventCreated) {
  const expiresAt = eventCreated + 30 * 24 * 60 * 60;
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Math.floor(Date.now() / 1000)) {
    throw httpError(503, "Course access link has expired; payment support is required.");
  }
  const token = await courseTokenFor(env, email, sessionId, expiresAt);
  let origin;
  try { origin = new URL(env.BASE_URL).origin; } catch {
    throw httpError(503, "Course access email delivery is not configured.");
  }
  if (!origin.startsWith("https://") || !configured(env, "RESEND_API_KEY", "FROM_EMAIL")) {
    throw httpError(503, "Course access email delivery is not configured.");
  }
  const delivery = await sendEmail(env, {
    to: [email],
    subject: `Your ${PRODUCT.name} access`,
    html: `<p>Welcome to ${PRODUCT.name}.</p><p><a href="${origin}/course.html?email=${encodeURIComponent(email)}&session_id=${encodeURIComponent(sessionId)}&token=${token}">Start the course</a></p><p>Keep this email for access.</p>`
  }, `course-access/${sessionId}`);
  if (!delivery.sent) throw httpError(503, "Course access email delivery could not be confirmed.");
}

async function handleWebhook(request, env) {
  if (!env.HYPERFYA_DB || !env.STRIPE_WEBHOOK_SECRET) throw httpError(503, "Payment webhook is not configured.");
  const raw = await readRawText(request);
  if (!await verifyStripeSignature(raw, request.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET)) {
    throw httpError(400, "Invalid Stripe webhook signature.");
  }
  let event;
  try { event = JSON.parse(raw); } catch { throw httpError(400, "Invalid Stripe event payload."); }
  if (!event?.id || typeof event.type !== "string" || !event.data?.object ||
      !Number.isSafeInteger(event.created) || event.created <= 0) {
    throw httpError(400, "Invalid Stripe event payload.");
  }

  const object = event.data.object;
  const email = String(object.customer_details?.email || object.customer_email || "").trim().toLowerCase();
  const courseEmail = event.type === "checkout.session.completed" && object.mode === "payment" &&
    typeof object.id === "string" && validEmail(email)
    ? { email, sessionId: object.id }
    : null;

  const priorEvent = await env.HYPERFYA_DB.prepare(
    "SELECT event_id, status FROM processed_webhook_events WHERE event_id = ?"
  ).bind(event.id).first();
  if (priorEvent) {
    // A previous attempt may have committed the purchase but failed during email delivery.
    // Resend's idempotency key makes this recovery safe if delivery actually succeeded.
    if (courseEmail) await sendCourseAccessEmail(env, courseEmail.email, courseEmail.sessionId, event.created);
    return json({ received: true, duplicate: true });
  }

  const now = new Date().toISOString();
  const statements = [
    env.HYPERFYA_DB.prepare(
      "INSERT OR IGNORE INTO processed_webhook_events (event_id, event_type, processed_at, status) VALUES (?, ?, ?, 'processing')"
    ).bind(event.id, event.type, now)
  ];

  if (courseEmail) {
    if (!configured(env, "COURSE_ACCESS_SECRET") || encoder.encode(env.COURSE_ACCESS_SECRET).length < 32) {
      throw httpError(503, "Course access is not configured.");
    }
    statements.push(env.HYPERFYA_DB.prepare(
      "INSERT OR IGNORE INTO orders (session_id, email, paid_at, product) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM processed_webhook_events WHERE event_id = ? AND status = 'processing')"
    ).bind(object.id, email, now, PRODUCT.name, event.id));
  } else if (event.type === "checkout.session.completed" && object.mode === "subscription" &&
             typeof object.subscription === "string") {
    const customerEmail = String(object.customer_details?.email || object.customer_email || "").trim().toLowerCase();
    statements.push(env.HYPERFYA_DB.prepare(
      "INSERT INTO subscriptions (subscription_id, customer_id, email, status, checkout_session_id, updated_at, last_event_created) SELECT ?, ?, ?, 'checkout_completed', ?, ?, 0 WHERE EXISTS (SELECT 1 FROM processed_webhook_events WHERE event_id = ? AND status = 'processing') ON CONFLICT(subscription_id) DO UPDATE SET customer_id=excluded.customer_id, email=COALESCE(excluded.email, subscriptions.email), checkout_session_id=excluded.checkout_session_id, updated_at=excluded.updated_at"
    ).bind(object.subscription, typeof object.customer === "string" ? object.customer : null,
      validEmail(customerEmail) ? customerEmail : null, object.id, now, event.id));
  } else if (["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"].includes(event.type)) {
    const priceId = object.items?.data?.[0]?.price?.id || null;
    statements.push(env.HYPERFYA_DB.prepare(
      "INSERT INTO subscriptions (subscription_id, customer_id, status, price_id, current_period_end, cancel_at_period_end, updated_at, last_event_created) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM processed_webhook_events WHERE event_id = ? AND status = 'processing') ON CONFLICT(subscription_id) DO UPDATE SET customer_id=excluded.customer_id, status=excluded.status, price_id=COALESCE(excluded.price_id, subscriptions.price_id), current_period_end=COALESCE(excluded.current_period_end, subscriptions.current_period_end), cancel_at_period_end=excluded.cancel_at_period_end, updated_at=excluded.updated_at, last_event_created=excluded.last_event_created WHERE excluded.last_event_created >= subscriptions.last_event_created"
    ).bind(object.id, typeof object.customer === "string" ? object.customer : object.customer?.id || null,
      object.status || "unknown", priceId,
      object.current_period_end ? new Date(object.current_period_end * 1000).toISOString() : null,
      object.cancel_at_period_end ? 1 : 0, now, event.created, event.id));
  } else if (event.type === "invoice.paid" || event.type === "invoice.payment_failed") {
    const subscriptionId = typeof object.subscription === "string" ? object.subscription : object.parent?.subscription_details?.subscription;
    if (typeof subscriptionId === "string") {
      statements.push(env.HYPERFYA_DB.prepare(
        "UPDATE subscriptions SET latest_invoice_status = ?, updated_at = ?, last_event_created = ? WHERE subscription_id = ? AND last_event_created <= ? AND EXISTS (SELECT 1 FROM processed_webhook_events WHERE event_id = ? AND status = 'processing')"
      ).bind(event.type === "invoice.paid" ? "paid" : "payment_failed", now, event.created,
        subscriptionId, event.created, event.id));
    }
  }

  statements.push(env.HYPERFYA_DB.prepare(
    "UPDATE processed_webhook_events SET status = 'processed', processed_at = ? WHERE event_id = ? AND status = 'processing'"
  ).bind(new Date().toISOString(), event.id));

  const results = await env.HYPERFYA_DB.batch(statements);
  const claimed = Boolean(results?.[0]?.meta?.changes);
  if (!claimed) {
    if (courseEmail) await sendCourseAccessEmail(env, courseEmail.email, courseEmail.sessionId, event.created);
    return json({ received: true, duplicate: true });
  }

  if (courseEmail) await sendCourseAccessEmail(env, courseEmail.email, courseEmail.sessionId, event.created);
  return json({ received: true });
}
async function handleCourseAccess(url, env) {
  if (!env.HYPERFYA_DB) throw httpError(503, "Course access is not configured.");
  const email = String(url.searchParams.get("email") || "").trim().toLowerCase();
  const sessionId = String(url.searchParams.get("session_id") || "");
  const token = String(url.searchParams.get("token") || "");
  if (!await validCourseToken(env, email, sessionId, token)) throw httpError(401, "Invalid or expired course access.");
  const order = await env.HYPERFYA_DB.prepare(
    "SELECT product FROM orders WHERE session_id = ? AND email = ?"
  ).bind(sessionId, email).first();
  if (!order) throw httpError(403, "A completed purchase is required.");
  return json({ ok: true, product: order.product, email });
}

async function handleUnsubscribe(url, env) {
  const email = String(url.searchParams.get("email") || "").trim().toLowerCase();
  const token = String(url.searchParams.get("token") || "");
  if (!await validToken(env, email, token)) throw httpError(401, "Invalid unsubscribe link.");
  await env.HYPERFYA_DB.prepare("UPDATE leads SET unsubscribed_at = ? WHERE email = ?")
    .bind(new Date().toISOString(), email).run();
  return json({ ok: true, message: "You have been unsubscribed." });
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  try {
    if (url.pathname === "/api/v1/health" && request.method === "GET") {
      return json({ ok: true, service: "hyperfya-api", apiVersion: "v1" });
    }
    if (url.pathname === "/api/health" && request.method === "GET") {
      return json({
        ok: true,
        paymentsConfigured: configured(env, "STRIPE_SECRET_KEY", "STRIPE_PRICE_ID"),
        subscriptionsConfigured: configured(env, "STRIPE_SECRET_KEY", "STRIPE_SUBSCRIPTION_PRICE_ID"),
        emailConfigured: configured(env, "RESEND_API_KEY", "FROM_EMAIL"),
        databaseConfigured: Boolean(env.HYPERFYA_DB)
      });
    }
    if (url.pathname === "/api/lead-agent/intake" && request.method === "POST") return await handleLeadAgentIntake(request, env);
    if (url.pathname === "/api/leads" && request.method === "POST") return await handleLead(request, env);
    if (url.pathname === "/api/checkout" && request.method === "POST") {
      const input = await readJson(request);
      const email = String(input.email || "").trim().toLowerCase();
      if (!validEmail(email)) throw httpError(400, "Enter a valid email address.");
      return json(await createCheckout(env, email, "payment"));
    }
    if (url.pathname === "/api/subscription/checkout" && request.method === "POST") {
      const input = await readJson(request);
      const email = String(input.email || "").trim().toLowerCase();
      if (!validEmail(email)) throw httpError(400, "Enter a valid email address.");
      return json(await createCheckout(env, email, "subscription"));
    }
    if (url.pathname === "/api/stripe/webhook" && request.method === "POST") return await handleWebhook(request, env);
    if (url.pathname === "/api/course-access" && request.method === "GET") return await handleCourseAccess(url, env);
    if (url.pathname === "/api/unsubscribe" && request.method === "GET") {
      const email = url.searchParams.get("email") || "";
      const token = url.searchParams.get("token") || "";
      if (!await validToken(env, email, token)) throw httpError(401, "Invalid unsubscribe link.");
      return html(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Confirm unsubscribe</title><body><main><h1>Confirm unsubscribe</h1><p>Confirm that you want to stop receiving Hyperfya emails.</p><form method="post" action="/api/unsubscribe"><input type="hidden" name="email" value="${email.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"><input type="hidden" name="token" value="${token.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"><button type="submit">Unsubscribe</button></form></main></body></html>`);
    }
    if (url.pathname === "/api/unsubscribe" && request.method === "POST") {
      const form = await request.formData();
      const confirmationUrl = new URL(request.url);
      confirmationUrl.searchParams.set("email", String(form.get("email") || ""));
      confirmationUrl.searchParams.set("token", String(form.get("token") || ""));
      return await handleUnsubscribe(confirmationUrl, env);
    }
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return json({ error: "Not found.", code: "NOT_FOUND" }, 404);
    return json({ error: "Not found." }, 404);
  } catch (error) {
    return json({ error: error.status ? error.message : "The request could not be completed." }, error.status || 500);
  }
}
