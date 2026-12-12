const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const PRODUCT = {
  name: "AI Agent Automation Bootcamp",
  price: "$297",
  description: "Build and launch one reliable AI-agent workflow for your creator business."
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function isEmail(value) {
  return /^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(value);
}

async function readJson(request) {
  const reader = request.body?.getReader();
  const chunks = [];
  let total = 0;
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 100_000) {
        await reader.cancel();
        return { error: json({ error: "Request body is too large." }, 413) };
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const raw = new TextDecoder().decode(bytes);
  try {
    const value = JSON.parse(raw || "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { error: json({ error: "Request body must be a JSON object." }, 400) };
    }
    return { value, raw };
  } catch {
    return { error: json({ error: "Invalid JSON body." }, 400) };
  }
}

async function handleLead(request, env) {
  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const email = String(parsed.value.email || "").trim().toLowerCase();
  if (!isEmail(email)) return json({ error: "Enter a valid email address." }, 400);
  if (parsed.value.consent !== true) {
    return json({ error: "Consent is required to receive the scorecard." }, 400);
  }

  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const source = String(parsed.value.source || "landing-page").slice(0, 200);
  try {
    await env.DB.prepare(
      "INSERT INTO leads (id,email,consent_at,source,created_at,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(email) DO NOTHING"
    ).bind(id, email, now, source, now, now).run();

    const lead = await env.DB.prepare(
      "SELECT unsubscribed_at FROM leads WHERE email = ?"
    ).bind(email).first();
    if (lead?.unsubscribed_at) {
      return json({ error: "This address is unsubscribed. Use a different address to opt in." }, 409);
    }

    // The outbox is durable; a separate dispatcher/consumer will deliver it.
    await env.DB.prepare(
      "INSERT INTO email_outbox (id,dedupe_key,email_type,recipient,payload_json,status,created_at) VALUES (?,?,?,?,?,'pending',?) ON CONFLICT(dedupe_key) DO NOTHING"
    ).bind(crypto.randomUUID(), `lead-scorecard:${email}`, "lead_scorecard", email,
      JSON.stringify({ product: PRODUCT.name }), now).run();

    return json({ ok: true, message: "Your scorecard request has been recorded." }, 201);
  } catch (error) {
    console.error("lead_capture_failed", error);
    return json({ error: "The request could not be completed." }, 500);
  }
}

async function handleCheckout(request, env, subscription = false) {
  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const email = String(parsed.value.email || "").trim().toLowerCase();
  if (!isEmail(email)) return json({ error: "Enter a valid email address." }, 400);

  const priceId = subscription ? env.STRIPE_SUBSCRIPTION_PRICE_ID : env.STRIPE_PRICE_ID;
  if (!env.STRIPE_SECRET_KEY || !priceId || !env.PUBLIC_BASE_URL) {
    return json({ error: "Checkout is not configured." }, 503);
  }

  const params = new URLSearchParams({
    mode: subscription ? "subscription" : "payment",
    "line_items[0][price]": priceId,
    "line_items[0][quantity]": "1",
    customer_email: email,
    success_url: subscription
      ? `${env.PUBLIC_BASE_URL}/?subscription=success&session_id={CHECKOUT_SESSION_ID}#plans`
      : `${env.PUBLIC_BASE_URL}/success.html?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: subscription ? `${env.PUBLIC_BASE_URL}/#plans` : `${env.PUBLIC_BASE_URL}/#checkout`,
    "metadata[product]": subscription ? "Hyperfya Managed AI Automation" : PRODUCT.name
  });
  if (subscription) {
    params.set("subscription_data[metadata][product]", "Hyperfya Managed AI Automation");
  }

  try {
    const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
        "content-type": "application/x-www-form-urlencoded"
      },
      body: params
    });
    const session = await response.json();
    if (!response.ok || typeof session.url !== "string" || !session.url.startsWith("https://")) {
      console.error("stripe_checkout_failed", response.status);
      return json({ error: "Checkout is temporarily unavailable." }, 502);
    }
    return json({ url: session.url });
  } catch (error) {
    console.error("stripe_checkout_request_failed", error);
    return json({ error: "Checkout is temporarily unavailable." }, 502);
  }
}

async function route(request, env) {
  const url = new URL(request.url);
  if (url.pathname === "/api/health" || url.pathname === "/api/v1/health") {
    if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
    try {
      await env.DB.prepare("SELECT 1 AS ok").first();
      return json({ ok: true, service: "hyperfya-funnel", apiVersion: "preview", database: "ready" });
    } catch {
      return json({ ok: false, service: "hyperfya-funnel", database: "unavailable" }, 503);
    }
  }
  if (url.pathname.startsWith("/api/v1/")) {
    return json({ error: "Not found.", code: "NOT_FOUND" }, 404);
  }
  if (request.method === "POST" && url.pathname === "/api/leads") return handleLead(request, env);
  if (request.method === "POST" && url.pathname === "/api/checkout") return handleCheckout(request, env);
  if (request.method === "POST" && url.pathname === "/api/subscription/checkout") {
    return handleCheckout(request, env, true);
  }
  if (url.pathname === "/api/stripe/webhook" ||
      url.pathname === "/api/course-access" ||
      url.pathname === "/api/unsubscribe") {
    // Fail closed until their complete security and persistence implementations land.
    return json({ error: "This endpoint is not enabled in the preview scaffold." }, 503);
  }
  if (url.pathname.startsWith("/api/")) return json({ error: "Not found." }, 404);
  return env.ASSETS.fetch(request);
}

export default {
  fetch(request, env) {
    return route(request, env).catch((error) => {
      console.error("worker_request_failed", error);
      return json({ error: "The request could not be completed." }, 500);
    });
  }
};
