import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";

function makeEnv() {
  const statements = [];
  const DB = {
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async run() {
              statements.push({ sql, values });
              return { success: true };
            },
            async first() {
              statements.push({ sql, values });
              if (sql.includes("SELECT unsubscribed_at")) return { unsubscribed_at: null };
              return { ok: 1 };
            }
          };
        }
      };
    }
  };
  return {
    DB,
    ASSETS: { fetch: async () => new Response("asset", { status: 200 }) },
    STRIPE_SECRET_KEY: "sk_test_only",
    STRIPE_PRICE_ID: "price_test_only",
    STRIPE_SUBSCRIPTION_PRICE_ID: "price_recurring_test_only",
    PUBLIC_BASE_URL: "https://preview.example.invalid",
    statements
  };
}

test("preview health endpoint checks D1 readiness", async () => {
  const env = makeEnv();
  const response = await worker.fetch(new Request("https://preview.example.invalid/api/health"), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).database, "ready");
});

test("lead capture validates consent and writes lead plus durable outbox job", async () => {
  const env = makeEnv();
  const response = await worker.fetch(new Request("https://preview.example.invalid/api/leads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "Owner@example.com", consent: true, source: "test" })
  }), env);

  assert.equal(response.status, 201);
  assert.equal(env.statements.length, 3);
  assert.match(env.statements[0].sql, /INSERT INTO leads/);
  assert.match(env.statements[2].sql, /INSERT INTO email_outbox/);
});

test("lead capture rejects missing consent", async () => {
  const env = makeEnv();
  const response = await worker.fetch(new Request("https://preview.example.invalid/api/leads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "owner@example.com" })
  }), env);
  assert.equal(response.status, 400);
  assert.equal(env.statements.length, 0);
});

test("oversized request bodies are rejected", async () => {
  const env = makeEnv();
  const response = await worker.fetch(new Request("https://preview.example.invalid/api/leads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "a".repeat(100_100) })
  }), env);
  assert.equal(response.status, 413);
});

test("payment webhook remains disabled until signature and idempotency handling are complete", async () => {
  const env = makeEnv();
  const response = await worker.fetch(new Request("https://preview.example.invalid/api/stripe/webhook", {
    method: "POST",
    body: "{}"
  }), env);
  assert.equal(response.status, 503);
});

test("unknown API routes return JSON 404 and non-API routes use static assets", async () => {
  const env = makeEnv();
  const api = await worker.fetch(new Request("https://preview.example.invalid/api/not-real"), env);
  assert.equal(api.status, 404);
  const asset = await worker.fetch(new Request("https://preview.example.invalid/"), env);
  assert.equal(await asset.text(), "asset");
});
