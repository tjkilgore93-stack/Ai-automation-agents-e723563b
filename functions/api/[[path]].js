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
  const existing = await env.HYPERFYA_DB.prepare(
    "SELECT unsubscribed_at FROM leads WHERE email = ?"
  ).bind(lead.email).first();
  if (existing?.unsubscribed_at) {
    throw httpError(409, "This address is unsubscribed. Contact Hyperfya directly if you want to make a new request.");
  }

  const assessedAt = new Date().toISOString();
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
    assessedAt,
    requiresHumanApproval: true
  };

  await env.HYPERFYA_DB.prepare(
    "INSERT INTO leads (email, consent_at, source, consent_purpose, qualification_score, routing_status, assessed_at, requires_human_approval, business_profile_json, scoring_details_json, missing_fields_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET source = excluded.source, consent_purpose = excluded.consent_purpose, qualification_score = excluded.qualification_score, routing_status = excluded.routing_status, assessed_at = excluded.assessed_at, requires_human_approval = excluded.requires_human_approval, business_profile_json = excluded.business_profile_json, scoring_details_json = excluded.scoring_details_json, missing_fields_json = excluded.missing_fields_json"
  ).bind(
    lead.email, assessedAt, lead.source, lead.consentPurpose, assessment.score,
    assessment.route, assessedAt, 1, JSON.stringify(businessProfile),
    JSON.stringify(qualification.scoring), JSON.stringify(assessment.missingFields)
  ).run();

  return json({
    ok: true,
    score: assessment.score,
    route: assessment.route,
    missingFields: assessment.missingFields,
    requiresHumanApproval: true,
    message: "Your request has been recorded for Hyperfya review. No automated customer message, appointment, or payment was created."
  }, 201);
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
  if (!event?.id || typeof event.type !== "string" || !event.data?.object || !Number.isSafeInteger(event.created)) {
    throw httpError(400, "Invalid Stripe event payload.");
  }

  const db = env.HYPERFYA_DB;
  const claimToken = crypto.randomUUID();
  const claimedAt = await db.prepare(
    "INSERT OR IGNORE INTO processed_webhook_events (event_id, event_type, status, claim_token, claimed_at) VALUES (?, ?, 'processing', ?, unixepoch())"
  ).bind(event.id, event.type, claimToken).run();

  let ownsLease = Number(claimedAt.meta?.changes || 0) === 1;
  if (!ownsLease) {
    const reclaimed = await db.prepare(
      "UPDATE processed_webhook_events SET claim_token = ?, claimed_at = unixepoch() WHERE event_id = ? AND status = 'processing' AND claimed_at <= (unixepoch() - 300)"
    ).bind(claimToken, event.id).run();
    ownsLease = Number(reclaimed.meta?.changes || 0) === 1;
  }

  if (!ownsLease) {
    const prior = await db.prepare(
      "SELECT status FROM processed_webhook_events WHERE event_id = ?"
    ).bind(event.id).first();
    if (prior?.status === "processed") return json({ received: true, duplicate: true });
    // A live lease is not acknowledged as complete: Stripe should retry if its owner fails.
    return json({ error: "Webhook is already being processed. Retry delivery." }, 503);
  }

  const object = event.data.object;
  const eventCreated = event.created;
  const updatedAt = new Date().toISOString();
  let courseEmail = null;

  try {
    if (event.type === "checkout.session.completed" && object.mode === "payment") {
      if (!configured(env, "COURSE_ACCESS_SECRET") || encoder.encode(env.COURSE_ACCESS_SECRET).length < 32) {
        throw httpError(503, "Course access is not configured.");
      }
      const email = String(object.customer_details?.email || object.customer_email || "").trim().toLowerCase();
      if (validEmail(email)) {
        await db.prepare(
          "INSERT OR IGNORE INTO orders (session_id, email, paid_at, product) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM processed_webhook_events WHERE event_id = ? AND status = 'processing' AND claim_token = ?)"
        ).bind(object.id, email, updatedAt, PRODUCT.name, event.id, claimToken).run();
        const order = await db.prepare(
          "SELECT email, session_id FROM orders WHERE session_id = ? AND EXISTS (SELECT 1 FROM processed_webhook_events WHERE event_id = ? AND status = 'processing' AND claim_token = ?)"
        ).bind(object.id, event.id, claimToken).first();
        if (order) courseEmail = { email: order.email, sessionId: order.session_id };
      }
    } else if (event.type === "checkout.session.completed" && object.mode === "subscription" && typeof object.subscription === "string") {
      const emailValue = String(object.customer_details?.email || object.customer_email || "").trim().toLowerCase();
      const email = validEmail(emailValue) ? emailValue : null;
      await db.prepare(
        "INSERT INTO subscriptions (subscription_id, customer_id, email, status, checkout_session_id, updated_at) SELECT ?, ?, ?, 'pending_subscription_event', ?, ? WHERE EXISTS (SELECT 1 FROM processed_webhook_events WHERE event_id = ? AND status = 'processing' AND claim_token = ?) ON CONFLICT(subscription_id) DO UPDATE SET customer_id = COALESCE(excluded.customer_id, subscriptions.customer_id), email = COALESCE(excluded.email, subscriptions.email), checkout_session_id = excluded.checkout_session_id, updated_at = excluded.updated_at WHERE EXISTS (SELECT 1 FROM processed_webhook_events WHERE event_id = ? AND status = 'processing' AND claim_token = ?)"
      ).bind(object.subscription, typeof object.customer === "string" ? object.customer : null, email,
        object.id, updatedAt, event.id, claimToken, event.id, claimToken).run();
    } else if (["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"].includes(event.type)) {
      const rank = event.type === "customer.subscription.deleted" ? 40 : event.type === "customer.subscription.updated" ? 30 : 10;
      const priceId = object.items?.data?.[0]?.price?.id || null;
      const subscriptionId = object.id;
      if (typeof subscriptionId === "string") {
        await db.prepare(
          "INSERT INTO subscriptions (subscription_id, customer_id, status, price_id, current_period_end, cancel_at_period_end, last_sub_event_created, last_sub_event_rank, last_sub_event_id, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM processed_webhook_events WHERE event_id = ? AND status = 'processing' AND claim_token = ?) ON CONFLICT(subscription_id) DO UPDATE SET customer_id = COALESCE(excluded.customer_id, subscriptions.customer_id), status = excluded.status, price_id = COALESCE(excluded.price_id, subscriptions.price_id), current_period_end = COALESCE(excluded.current_period_end, subscriptions.current_period_end), cancel_at_period_end = excluded.cancel_at_period_end, last_sub_event_created = excluded.last_sub_event_created, last_sub_event_rank = excluded.last_sub_event_rank, last_sub_event_id = excluded.last_sub_event_id, updated_at = excluded.updated_at WHERE EXISTS (SELECT 1 FROM processed_webhook_events WHERE event_id = ? AND status = 'processing' AND claim_token = ?) AND NOT (subscriptions.status = 'canceled' AND excluded.status != 'canceled') AND (subscriptions.last_sub_event_created IS NULL OR subscriptions.last_sub_event_created < excluded.last_sub_event_created OR (subscriptions.last_sub_event_created = excluded.last_sub_event_created AND COALESCE(subscriptions.last_sub_event_rank, 0) < excluded.last_sub_event_rank) OR (subscriptions.last_sub_event_created = excluded.last_sub_event_created AND COALESCE(subscriptions.last_sub_event_rank, 0) = excluded.last_sub_event_rank AND COALESCE(subscriptions.last_sub_event_id, '') < excluded.last_sub_event_id))"
        ).bind(subscriptionId, typeof object.customer === "string" ? object.customer : object.customer?.id || null,
          object.status || "unknown", priceId,
          object.current_period_end ? new Date(object.current_period_end * 1000).toISOString() : null,
          object.cancel_at_period_end ? 1 : 0, eventCreated, rank, event.id, updatedAt,
          event.id, claimToken, event.id, claimToken).run();
      }
    } else if (event.type === "invoice.paid" || event.type === "invoice.payment_failed") {
      const subscriptionId = typeof object.subscription === "string"
        ? object.subscription
        : object.parent?.subscription_details?.subscription;
      if (typeof subscriptionId === "string") {
        const rank = event.type === "invoice.paid" ? 20 : 10;
        const invoiceStatus = event.type === "invoice.paid" ? "paid" : "payment_failed";
        const customerId = typeof object.customer === "string" ? object.customer : object.customer?.id || null;
        await db.prepare(
          "INSERT INTO subscriptions (subscription_id, customer_id, status, latest_invoice_status, last_inv_event_created, last_inv_event_rank, last_inv_event_id, updated_at) SELECT ?, ?, 'pending_subscription_event', ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM processed_webhook_events WHERE event_id = ? AND status = 'processing' AND claim_token = ?) ON CONFLICT(subscription_id) DO UPDATE SET latest_invoice_status = excluded.latest_invoice_status, last_inv_event_created = excluded.last_inv_event_created, last_inv_event_rank = excluded.last_inv_event_rank, last_inv_event_id = excluded.last_inv_event_id, updated_at = excluded.updated_at WHERE EXISTS (SELECT 1 FROM processed_webhook_events WHERE event_id = ? AND status = 'processing' AND claim_token = ?) AND subscriptions.status != 'canceled' AND (subscriptions.last_inv_event_created IS NULL OR subscriptions.last_inv_event_created < excluded.last_inv_event_created OR (subscriptions.last_inv_event_created = excluded.last_inv_event_created AND COALESCE(subscriptions.last_inv_event_rank, 0) < excluded.last_inv_event_rank) OR (subscriptions.last_inv_event_created = excluded.last_inv_event_created AND COALESCE(subscriptions.last_inv_event_rank, 0) = excluded.last_inv_event_rank AND COALESCE(subscriptions.last_inv_event_id, '') < excluded.last_inv_event_id))"
        ).bind(subscriptionId, customerId, invoiceStatus, eventCreated, rank, event.id, updatedAt,
          event.id, claimToken, event.id, claimToken).run();
      }
    }

    if (courseEmail) {
      const active = await db.prepare(
        "SELECT 1 AS active FROM processed_webhook_events WHERE event_id = ? AND status = 'processing' AND claim_token = ?"
      ).bind(event.id, claimToken).first();
      if (!active) throw httpError(503, "Webhook lease expired before course email delivery.");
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

    const completed = await db.prepare(
      "UPDATE processed_webhook_events SET status = 'processed', claim_token = NULL, processed_at = unixepoch() WHERE event_id = ? AND status = 'processing' AND claim_token = ?"
    ).bind(event.id, claimToken).run();
    if (Number(completed.meta?.changes || 0) !== 1) {
      throw httpError(503, "Webhook lease was lost before completion. Retry delivery.");
    }
    return json({ received: true });
  } catch (error) {
    await db.prepare(
      "DELETE FROM processed_webhook_events WHERE event_id = ? AND status = 'processing' AND claim_token = ?"
    ).bind(event.id, claimToken).run().catch(() => {});
    throw error;
  }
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
