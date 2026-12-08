import test from "node:test";
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";

test("Cloudflare Pages build copies the complete public funnel", async () => {
  const result = spawnSync(process.execPath, ["scripts/build-pages.mjs"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  for (const file of ["index.html", "styles.css", "app.js", "success.html", "course.html", "hvac-call-handling-scorecard.html"]) {
    await access("dist/" + file);
  }
  const homepage = await readFile("dist/index.html", "utf8");
  assert.match(homepage, /HYPERFYA/);
  assert.match(homepage, /scorecard-form/);
});

test("Pages Functions route and D1 migration cover the existing API and records", async () => {
  const handler = await readFile("functions/api/[[path]].js", "utf8");
  const schema = await readFile("migrations/0001_initial.sql", "utf8");
  const webhookMigration = await readFile("migrations/0002_webhook_claims.sql", "utf8");
  for (const route of ["/api/leads", "/api/checkout", "/api/subscription/checkout", "/api/stripe/webhook", "/api/course-access", "/api/unsubscribe"]) {
    assert.ok(handler.includes(route), "missing route: " + route);
  }
  for (const table of ["leads", "orders", "subscriptions", "processed_webhook_events"]) {
    assert.match(schema, new RegExp("CREATE TABLE IF NOT EXISTS " + table + "\\b"));
  }
  assert.match(handler, /safeEqual/);
  assert.match(handler, /stripe-signature/);
  assert.match(handler, /5 \* 60 \* 1000/, "stale lead claims must be recoverable");
  assert.match(handler, /delivery\.sent/, "failed course email delivery must remain retryable");
  assert.match(handler, /INSERT INTO processed_webhook_events .*ON CONFLICT\(event_id\) DO UPDATE/,
    "webhook IDs must be claimed atomically before applying effects");
  assert.match(handler, /status = 'processing' AND processed_webhook_events\.processed_at <= \?/,
    "abandoned processing claims must become retryable after their lease expires");
  assert.match(handler, /status = 'processed'/,
    "webhook claims must be marked complete after successful handling");
  assert.match(handler, /DELETE FROM processed_webhook_events WHERE event_id = \? AND status = 'processing'/,
    "failed webhook processing must release the claim so Stripe can retry");
  assert.match(handler, /last_event_created/);
  assert.match(handler, /last_invoice_event_created/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS processed_webhook_events/);
  assert.match(webhookMigration, /ADD COLUMN status TEXT NOT NULL DEFAULT 'processed'/);
  assert.match(webhookMigration, /ADD COLUMN event_created INTEGER/);
  assert.match(webhookMigration, /ADD COLUMN last_event_created INTEGER/);
  assert.match(webhookMigration, /ADD COLUMN last_invoice_event_created INTEGER/);
  assert.match(handler, /request\.method === "POST"\) \{\s*const form = await request\.formData\(\)/,
    "unsubscribe must require an explicit POST confirmation");
});

test("Cloudflare Pages config separates local, preview, and production D1 targets", async () => {
  const production = JSON.parse(await readFile("wrangler.jsonc", "utf8"));
  const local = JSON.parse(await readFile("wrangler.local.jsonc", "utf8"));
  const productionDb = production.d1_databases?.find((entry) => entry.binding === "HYPERFYA_DB");
  const previewDb = production.env?.preview?.d1_databases?.find((entry) => entry.binding === "HYPERFYA_DB");
  const localDb = local.d1_databases?.find((entry) => entry.binding === "HYPERFYA_DB");
  assert.ok(productionDb, "production Pages config must bind HYPERFYA_DB");
  assert.ok(previewDb, "Pages preview config must override HYPERFYA_DB");
  assert.ok(localDb, "local Pages config must bind HYPERFYA_DB");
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
  assert.match(pkg.scripts["dev:pages"], /wrangler@4\.171\.1/);
  assert.match(pkg.scripts["db:migrate:local"], /wrangler@4\.171\.1/);
  assert.equal(pkg.engines.node, ">=22");
});
