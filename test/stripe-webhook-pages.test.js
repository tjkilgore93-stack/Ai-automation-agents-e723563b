import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { onRequest } from "../functions/api/[[path]].js";

function makeDatabase() {
  const processed = new Map();
  const batches = [];
  return {
    processed,
    batches,
    prepare(sql) {
      const statement = {
        sql,
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          if (sql.includes("FROM processed_webhook_events")) {
            const row = processed.get(statement.values[0]);
            return row ? { event_id: statement.values[0], status: row.status } : null;
          }
          return null;
        },
        async run() { return { meta: { changes: 1 } }; }
      };
      return statement;
    },
    async batch(statements) {
      batches.push(statements);
      const [claim] = statements;
      const [eventId, eventType, processedAt] = claim.values;
      const inserted = !processed.has(eventId);
      if (inserted) processed.set(eventId, { eventType, processedAt, status: "processed" });
      return statements.map((_, index) => ({ meta: { changes: index === 0 && inserted ? 1 : 0 } }));
    }
  };
}

function makeEventRequest(event, secret) {
  const raw = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
  return new Request("https://preview.example.com/api/stripe/webhook", {
    method: "POST",
    headers: { "stripe-signature": `t=${timestamp},v1=${signature}` },
    body: raw
  });
}

function makeEnv(db) {
  return {
    HYPERFYA_DB: db,
    STRIPE_WEBHOOK_SECRET: "whsec_test_secret",
    COURSE_ACCESS_SECRET: "course-access-secret-at-least-32-bytes-long",
    BASE_URL: "https://preview.example.com",
    RESEND_API_KEY: "re_test_key",
    FROM_EMAIL: "test@example.com"
  };
}


function makeCourseToken(email, sessionId, expiresAt, secret) {
  const payload = `${email.toLowerCase()}\n${sessionId}\n${expiresAt}`;
  const signature = createHmac("sha256", secret).update(payload).digest("hex");
  return `${expiresAt}.${signature}`;
}

test("course access requires an unexpired token bound to the exact purchased session", async () => {
  const secret = "course-access-secret-at-least-32-bytes-long";
  const sessionId = "cs_test_session123";
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const token = makeCourseToken("buyer@example.com", sessionId, expiresAt, secret);
  const env = {
    COURSE_ACCESS_SECRET: secret,
    HYPERFYA_DB: {
      prepare(sql) {
        return {
          bind(...values) {
            return {
              async first() {
                assert.match(sql, /WHERE session_id = \? AND email = \?/);
                assert.deepEqual(values, [sessionId, "buyer@example.com"]);
                return { product: "AI Agent Automation Bootcamp" };
              }
            };
          }
        };
      }
    }
  };
  const response = await onRequest({
    request: new Request(`https://preview.example.com/api/course-access?email=buyer%40example.com&session_id=${sessionId}&token=${token}`),
    env
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);

  const wrongSession = await onRequest({
    request: new Request(`https://preview.example.com/api/course-access?email=buyer%40example.com&session_id=cs_test_other123&token=${token}`),
    env
  });
  assert.equal(wrongSession.status, 401);

  const expiredToken = makeCourseToken("buyer@example.com", sessionId, Math.floor(Date.now() / 1000) - 1, secret);
  const expired = await onRequest({
    request: new Request(`https://preview.example.com/api/course-access?email=buyer%40example.com&session_id=${sessionId}&token=${expiredToken}`),
    env
  });
  assert.equal(expired.status, 401);
});

test("webhook event claim and database effects are submitted in one D1 batch", async () => {
  const db = makeDatabase();
  const event = {
    id: "evt_checkout_once",
    type: "checkout.session.completed",
    created: Math.floor(Date.now() / 1000),
    data: { object: { id: "cs_checkout_once", mode: "payment", customer_email: "buyer@example.com" } }
  };
  const originalFetch = globalThis.fetch;
  const deliveries = [];
  globalThis.fetch = async (_url, options) => {
    deliveries.push(options.headers["Idempotency-Key"]);
    return new Response(JSON.stringify({ id: "email_test" }), { status: 200 });
  };
  try {
    const response = await onRequest({
      request: makeEventRequest(event, "whsec_test_secret"),
      env: makeEnv(db)
    });
    assert.equal(response.status, 200);
    assert.equal(db.batches.length, 1);
    const sql = db.batches[0].map((statement) => statement.sql).join("\n");
    assert.match(sql, /INSERT OR IGNORE INTO processed_webhook_events/);
    assert.match(sql, /status = 'processing'/);
    assert.match(sql, /INSERT OR IGNORE INTO orders/);
    assert.match(sql, /SET status = 'processed'/);
    assert.deepEqual(deliveries, ["course-access/cs_checkout_once"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("duplicate webhook retries email with the same idempotency key without a second D1 batch", async () => {
  const db = makeDatabase();
  const event = {
    id: "evt_checkout_duplicate",
    type: "checkout.session.completed",
    created: Math.floor(Date.now() / 1000),
    data: { object: { id: "cs_checkout_duplicate", mode: "payment", customer_email: "buyer@example.com" } }
  };
  const originalFetch = globalThis.fetch;
  const deliveries = [];
  const emailBodies = [];
  globalThis.fetch = async (_url, options) => {
    deliveries.push(options.headers["Idempotency-Key"]);
    emailBodies.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ id: "email_test" }), { status: 200 });
  };
  try {
    const first = await onRequest({ request: makeEventRequest(event, "whsec_test_secret"), env: makeEnv(db) });
    const second = await onRequest({ request: makeEventRequest(event, "whsec_test_secret"), env: makeEnv(db) });
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal((await second.json()).duplicate, true);
    assert.equal(db.batches.length, 1);
    assert.deepEqual(deliveries, ["course-access/cs_checkout_duplicate", "course-access/cs_checkout_duplicate"]);
    assert.equal(emailBodies.length, 2);
    assert.equal(emailBodies[0].html, emailBodies[1].html, "webhook retries must reuse the exact same expiring token");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("concurrent deliveries produce one D1 event claim and use a shared provider idempotency key", async () => {
  const db = makeDatabase();
  let reads = 0;
  let releaseReads;
  const readBarrier = new Promise((resolve) => { releaseReads = resolve; });
  const originalPrepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const statement = originalPrepare(sql);
    if (sql.includes("FROM processed_webhook_events")) {
      const originalFirst = statement.first.bind(statement);
      statement.first = async () => {
        const snapshot = await originalFirst();
        reads += 1;
        if (reads === 2) releaseReads();
        await readBarrier;
        return snapshot;
      };
    }
    return statement;
  };
  const event = {
    id: "evt_checkout_race",
    type: "checkout.session.completed",
    created: Math.floor(Date.now() / 1000),
    data: { object: { id: "cs_checkout_race", mode: "payment", customer_email: "buyer@example.com" } }
  };
  const originalFetch = globalThis.fetch;
  const deliveries = [];
  globalThis.fetch = async (_url, options) => {
    deliveries.push(options.headers["Idempotency-Key"]);
    return new Response(JSON.stringify({ id: "email_test" }), { status: 200 });
  };
  try {
    const responses = await Promise.all([
      onRequest({ request: makeEventRequest(event, "whsec_test_secret"), env: makeEnv(db) }),
      onRequest({ request: makeEventRequest(event, "whsec_test_secret"), env: makeEnv(db) })
    ]);
    assert.deepEqual(responses.map((response) => response.status), [200, 200]);
    assert.equal(db.batches.length, 2);
    assert.equal(db.processed.size, 1);
    const claims = db.batches.map((batch) => batch[0]);
    assert.equal(claims.filter((claim) => claim.sql.includes("INSERT OR IGNORE INTO processed_webhook_events")).length, 2);
    assert.deepEqual(deliveries, ["course-access/cs_checkout_race", "course-access/cs_checkout_race"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("request body limit is enforced by UTF-8 byte size, not JavaScript character count", async () => {
  const payload = JSON.stringify({ value: "é".repeat(50_050) });
  assert.ok(payload.length < 100_000);
  assert.ok(new TextEncoder().encode(payload).byteLength > 100_000);
  const response = await onRequest({
    request: new Request("https://preview.example.com/api/lead-agent/intake", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payload
    }),
    env: { HYPERFYA_DB: makeDatabase() }
  });
  assert.equal(response.status, 413);
});
