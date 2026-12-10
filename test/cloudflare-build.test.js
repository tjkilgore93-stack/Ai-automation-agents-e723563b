import test from "node:test";
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";

test("Cloudflare Pages build copies the complete public funnel", async () => {
  const result = spawnSync(process.execPath, ["scripts/build-pages.mjs"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  for (const file of ["index.html", "styles.css", "app.js", "success.html", "course.html", "hvac-call-handling-scorecard.html"]) {
    await access(`dist/${file}`);
  }
  const homepage = await readFile("dist/index.html", "utf8");
  assert.match(homepage, /HYPERFYA/);
  assert.match(homepage, /lead-agent-form/);
});

test("Pages Functions route and D1 migration cover the existing API and records", async () => {
  const handler = await readFile("functions/api/[[path]].js", "utf8");
  const schema = await readFile("migrations/0001_initial.sql", "utf8");
  const webhookMigration = await readFile("migrations/0002_webhook_claims.sql", "utf8");
  for (const route of ["/api/leads", "/api/checkout", "/api/subscription/checkout", "/api/stripe/webhook", "/api/course-access", "/api/unsubscribe"]) {
    assert.ok(handler.includes(route), `missing route: ${route}`);
  }
  for (const table of ["leads", "orders", "subscriptions", "processed_webhook_events"]) {
    assert.match(schema, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`));
  }
  assert.match(handler, /safeEqual/);
  assert.match(handler, /stripe-signature/);
  assert.ok(handler.includes("5 * 60 * 1000"), "stale lead claims must be recoverable");
  assert.ok(handler.includes("delivery.sent"), "failed course email delivery must remain retryable");
  assert.ok(handler.includes("INSERT INTO processed_webhook_events") && handler.includes("ON CONFLICT(event_id) DO UPDATE"));
  assert.ok(handler.includes("status = 'processing' AND processed_webhook_events.processed_at <= ?"));
  assert.match(handler, /status = 'processed'/);
  assert.ok(handler.includes("DELETE FROM processed_webhook_events WHERE event_id = ? AND status = 'processing'"));
  assert.match(handler, /last_event_created/);
  assert.ok(handler.includes("status, checkout_session_id, updated_at) VALUES (?, ?, ?, 'checkout_completed', ?, ?) ON CONFLICT(subscription_id) DO UPDATE SET customer_id=excluded.customer_id"),
    "checkout completion must not advance the subscription lifecycle event watermark or overwrite a newer subscription status");
  assert.match(handler, /last_invoice_event_created/);
  assert.match(webhookMigration, /ADD COLUMN status TEXT NOT NULL DEFAULT 'processed'/);
  assert.match(webhookMigration, /ADD COLUMN event_created INTEGER/);
  assert.match(webhookMigration, /ADD COLUMN last_event_created INTEGER/);
  assert.match(webhookMigration, /ADD COLUMN last_invoice_event_created INTEGER/);
  assert.ok(handler.includes('request.method === "POST"') && handler.includes("const form = await request.formData()"),
    "unsubscribe must require an explicit POST confirmation");
});


test("Cloudflare Pages config separates local, preview, and production D1 targets", async () => {
  const production = JSON.parse(await readFile("wrangler.jsonc", "utf8"));
  const local = JSON.parse(await readFile("wrangler.local.jsonc", "utf8"));
  const productionDb = production.d1_databases?.find((entry) => entry.binding === "HYPERFYA_DB");
  const previewDb = production.env?.preview?.d1_databases?.find((entry) => entry.binding === "HYPERFYA_DB");
  const localDb = local.d1_databases?.find((entry) => entry.binding === "HYPERFYA_DB");
  assert.ok(productionDb);
  assert.ok(previewDb);
  assert.ok(localDb);
  assert.equal(productionDb.migrations_dir, "./migrations");
  assert.equal(previewDb.migrations_dir, "./migrations");
  assert.equal(localDb.migrations_dir, "./migrations");
  assert.equal(productionDb.database_id, "REPLACE_WITH_CLOUDFLARE_PRODUCTION_D1_DATABASE_ID");
  assert.equal(previewDb.database_id, "REPLACE_WITH_CLOUDFLARE_PREVIEW_D1_DATABASE_ID");
  assert.notEqual(productionDb.database_id, previewDb.database_id);
  assert.equal(localDb.database_id, "00000000-0000-0000-0000-000000000001");
  assert.equal(localDb.preview_database_id, localDb.database_id);
});

test("local Pages scripts use a fixed Wrangler CLI version", async () => {
  const pkg = JSON.parse(await readFile("package.json", "utf8"));
  assert.ok(pkg.scripts["dev:pages"].includes("wrangler@4.171.1"));
  assert.ok(pkg.scripts["db:migrate:local"].includes("wrangler@4.171.1"));
  assert.equal(pkg.engines.node, ">=22");
});
