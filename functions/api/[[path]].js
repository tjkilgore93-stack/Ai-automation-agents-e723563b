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

async function readJson(request) {
  const text = await request.text();
  if (text.length > 100_000) throw httpError(413, "Request body is too large.");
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
    consentPurpose: lead.consentPurpose,
    contactName: lead.contactName,
    phone: lead.phone,
    serviceArea: lead.serviceArea,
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

async function handleWebhook(request, env) {
  if (!env.HYPERFYA_DB || !env.STRIPE_WEBHOOK_SECRET) throw httpError(503, "Payment webhook is not configured.");
  const raw = await request.text();
  if (raw.length > 100_000) throw httpError(413, "Request body is too large.");
  if (!await verifyStripeSignature(raw, request.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET)) {
    throw httpError(400, "Invalid Stripe webhook signature.");
  }
  let event;
  try { event = JSON.parse(raw); } catch { throw httpError(400, "Invalid Stripe event payload."); }
  if (!event?.id || typeof event.type !== "string" || !event.data?.object) {
    throw httpError(400, "Invalid Stripe event payload.");
  }

  const priorEvent = await env.HYPERFYA_DB.prepare(
    "SELECT event_id FROM processed_webhook_events WHERE event_id = ?"
  ).bind(event.id).first();
  if (priorEvent) return json({ received: true, duplicate: true });

  const statements = [];
  const object = event.data.object;
  let courseEmail = null;

  if (event.type === "checkout.session.completed" && object.mode === "payment") {
    if (!configured(env, "COURSE_ACCESS_SECRET") || encoder.encode(env.COURSE_ACCESS_SECRET).length < 32) {
      throw httpError(503, "Course access is not configured.");
    }
    const email = String(object.customer_details?.email || object.customer_email || "").trim().toLowerCase();
    if (validEmail(email)) {
      statements.push(env.HYPERFYA_DB.prepare(
        "INSERT OR IGNORE INTO orders (session_id, email, paid_at, product) VALUES (?, ?, ?, ?)"
      ).bind(object.id, email, new Date().toISOString(), PRODUCT.name));
      courseEmail = { email, sessionId: object.id };
    }
  } else if (event.type === "checkout.session.completed" && object.mode === "subscription" && typeof object.subscription === "string") {
    statements.push(env.HYPERFYA_DB.prepare(
      "INSERT INTO subscriptions (subscription_id, customer_id, email, status, checkout_session_id, updated_at) VALUES (?, ?, ?, 'checkout_completed', ?, ?) ON CONFLICT(subscription_id) DO UPDATE SET customer_id=excluded.customer_id, email=COALESCE(excluded.email, subscriptions.email), checkout_session_id=excluded.checkout_session_id, updated_at=excluded.updated_at"
    ).bind(object.subscription, typeof object.customer === "string" ? object.customer : null,
      validEmail(String(object.customer_details?.email || object.customer_email || "").trim()) ? String(object.customer_details?.email || object.customer_email).trim().toLowerCase() : null,
      object.id, new Date().toISOString()));
  } else if (["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"].includes(event.type)) {
    const priceId = object.items?.data?.[0]?.price?.id || null;
    statements.push(env.HYPERFYA_DB.prepare(
      "INSERT INTO subscriptions (subscription_id, customer_id, status, price_id, current_period_end, cancel_at_period_end, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(subscription_id) DO UPDATE SET customer_id=excluded.customer_id, status=excluded.status, price_id=COALESCE(excluded.price_id, subscriptions.price_id), current_period_end=COALESCE(excluded.current_period_end, subscriptions.current_period_end), cancel_at_period_end=excluded.cancel_at_period_end, updated_at=excluded.updated_at"
    ).bind(object.id, typeof object.customer === "string" ? object.customer : object.customer?.id || null,
      object.status || "unknown", priceId,
      object.current_period_end ? new Date(object.current_period_end * 1000).toISOString() : null,
      object.cancel_at_period_end ? 1 : 0, new Date().toISOString()));
  } else if (event.type === "invoice.paid" || event.type === "invoice.payment_failed") {
    const subscriptionId = typeof object.subscription === "string" ? object.subscription : object.parent?.subscription_details?.subscription;
    if (typeof subscriptionId === "string") {
      statements.push(env.HYPERFYA_DB.prepare(
        "UPDATE subscriptions SET latest_invoice_status = ?, updated_at = ? WHERE subscription_id = ?"
      ).bind(event.type === "invoice.paid" ? "paid" : "payment_failed", new Date().toISOString(), subscriptionId));
    }
  }

  if (statements.length) await env.HYPERFYA_DB.batch(statements);

  if (courseEmail) {
    const token = await tokenFor(env, courseEmail.email);
    let origin;
    try { origin = new URL(env.BASE_URL).origin; } catch {
      throw httpError(503, "Course access email delivery is not configured.");
    }
    if (!origin.startsWith("https://") || !configured(env, "RESEND_API_KEY", "FROM_EMAIL")) {
      throw httpError(503, "Course access email delivery is not configured.");
    }
    const delivery = await sendEmail(env, {
      to: [courseEmail.email],
      subject: `Your ${PRODUCT.name} access`,
      html: `<p>Welcome to ${PRODUCT.name}.</p><p><a href="${origin}/course.html?email=${encodeURIComponent(courseEmail.email)}&token=${token}">Start the course</a></p><p>Keep this email for access.</p>`
    }, `course-access/${courseEmail.sessionId}`);
    if (!delivery.sent) throw httpError(503, "Course access email delivery could not be confirmed.");
  }

  await env.HYPERFYA_DB.prepare(
    "INSERT OR IGNORE INTO processed_webhook_events (event_id, event_type, processed_at) VALUES (?, ?, ?)"
  ).bind(event.id, event.type, new Date().toISOString()).run();
  return json({ received: true });
}

async function handleCourseAccess(url, env) {
  const email = String(url.searchParams.get("email") || "").trim().toLowerCase();
  const token = String(url.searchParams.get("token") || "");
  if (!await validToken(env, email, token)) throw httpError(401, "Invalid course access.");
  const order = await env.HYPERFYA_DB.prepare("SELECT product FROM orders WHERE email = ? ORDER BY paid_at DESC LIMIT 1").bind(email).first();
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

const LEAD_STATUSES = new Set(["new", "contacted", "qualified", "booked", "won", "lost"]);
const MAX_ADMIN_AMOUNT_CENTS = 100000000000;

function parseJsonColumn(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function adminLead(row) {
  return {
    email: row.email,
    source: row.source,
    businessProfile: parseJsonColumn(row.business_profile_json, {}),
    qualification: parseJsonColumn(row.qualification_json, {}),
    status: row.status || "new",
    quoteValueCents: row.quote_value_cents === null || row.quote_value_cents === undefined
      ? null
      : Number(row.quote_value_cents),
    cashCollectedCents: Number(row.cash_collected_cents || 0),
    activity: parseJsonColumn(row.activity_json, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function requireAdmin(request, env) {
  const expected = env.HYPERFYA_ADMIN_TOKEN;
  if (typeof expected !== "string" || encoder.encode(expected).length < 32) {
    throw httpError(503, "Founder inbox is not configured.");
  }
  const authorization = request.headers.get("authorization") || "";
  const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!safeEqual(expected, supplied)) throw httpError(401, "Founder access is required.");
}

async function handleAdminLeadList(request, env) {
  requireAdmin(request, env);
  if (!env.HYPERFYA_DB) throw httpError(503, "Lead storage is not configured.");
  const result = await env.HYPERFYA_DB.prepare(
    "SELECT email, source, business_profile_json, qualification_json, status, quote_value_cents, cash_collected_cents, activity_json, created_at, updated_at FROM lead_agent_intakes ORDER BY updated_at DESC LIMIT 200"
  ).all();
  return json({ leads: (result.results || []).map(adminLead) });
}

async function handleAdminLeadUpdate(request, env, rawEmail) {
  requireAdmin(request, env);
  if (!env.HYPERFYA_DB) throw httpError(503, "Lead storage is not configured.");
  let email;
  try {
    email = decodeURIComponent(rawEmail).trim().toLowerCase();
  } catch {
    throw httpError(400, "Invalid lead identifier.");
  }
  if (!validEmail(email)) throw httpError(400, "Invalid lead identifier.");

  const input = await readJson(request);
  const hasStatus = Object.hasOwn(input, "status");
  const hasQuote = Object.hasOwn(input, "quoteValueCents");
  const hasCash = Object.hasOwn(input, "cashCollectedCents");
  const hasNote = Object.hasOwn(input, "note");
  if (!hasStatus && !hasQuote && !hasCash && !hasNote) {
    throw httpError(400, "Provide at least one lead update.");
  }
  if (hasStatus && !LEAD_STATUSES.has(input.status)) throw httpError(400, "Invalid pipeline status.");
  if (hasQuote && input.quoteValueCents !== null
    && (!Number.isSafeInteger(input.quoteValueCents) || input.quoteValueCents < 0 || input.quoteValueCents > MAX_ADMIN_AMOUNT_CENTS)) {
    throw httpError(400, "Quoted value must be a valid non-negative amount in cents.");
  }
  if (hasCash && (!Number.isSafeInteger(input.cashCollectedCents)
    || input.cashCollectedCents < 0 || input.cashCollectedCents > MAX_ADMIN_AMOUNT_CENTS)) {
    throw httpError(400, "Cash collected must be a valid non-negative amount in cents.");
  }
  if (hasNote && (typeof input.note !== "string" || input.note.trim().length > 1000)) {
    throw httpError(400, "Internal notes must be 1,000 characters or fewer.");
  }

  const row = await env.HYPERFYA_DB.prepare(
    "SELECT email, source, business_profile_json, qualification_json, status, quote_value_cents, cash_collected_cents, activity_json, created_at, updated_at FROM lead_agent_intakes WHERE email = ?"
  ).bind(email).first();
  if (!row) throw httpError(404, "Lead not found.");

  const now = new Date().toISOString();
  const activity = parseJsonColumn(row.activity_json, []);
  const safeActivity = Array.isArray(activity) ? activity : [];
  let status = row.status || "new";
  let quoteValueCents = row.quote_value_cents === null || row.quote_value_cents === undefined
    ? null : Number(row.quote_value_cents);
  let cashCollectedCents = Number(row.cash_collected_cents || 0);

  if (hasStatus && input.status !== status) {
    safeActivity.push({ type: "status", from: status, to: input.status, at: now });
    status = input.status;
  }
  if (hasQuote && input.quoteValueCents !== quoteValueCents) {
    safeActivity.push({ type: "quote", valueCents: input.quoteValueCents, at: now });
    quoteValueCents = input.quoteValueCents;
  }
  if (hasCash && input.cashCollectedCents !== cashCollectedCents) {
    safeActivity.push({ type: "cash", valueCents: input.cashCollectedCents, at: now });
    cashCollectedCents = input.cashCollectedCents;
  }
  if (hasNote && input.note.trim()) {
    safeActivity.push({ type: "note", text: input.note.trim(), at: now });
  }
  if (safeActivity.length > 100) safeActivity.splice(0, safeActivity.length - 100);

  await env.HYPERFYA_DB.prepare(
    "UPDATE lead_agent_intakes SET status = ?, quote_value_cents = ?, cash_collected_cents = ?, activity_json = ?, updated_at = ? WHERE email = ?"
  ).bind(status, quoteValueCents, cashCollectedCents, JSON.stringify(safeActivity), now, email).run();

  return json({
    ok: true,
    lead: adminLead({
      ...row,
      status,
      quote_value_cents: quoteValueCents,
      cash_collected_cents: cashCollectedCents,
      activity_json: JSON.stringify(safeActivity),
      updated_at: now
    })
  });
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
    if (url.pathname === "/api/admin/leads" && request.method === "GET") return await handleAdminLeadList(request, env);
    if (url.pathname.startsWith("/api/admin/leads/") && request.method === "PATCH") {
      return await handleAdminLeadUpdate(request, env, url.pathname.slice("/api/admin/leads/".length));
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
