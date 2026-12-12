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
  const webhookMigration = await readFile("migrations/0004_webhook_atomicity.sql", "utf8");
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
  assert.match(handler, /INSERT OR IGNORE INTO processed_webhook_events/);
  assert.match(handler, /status = 'processing'/);
  assert.match(handler, /last_event_created/);
  assert.match(handler, /readRawText/);
  assert.match(webhookMigration, /ADD COLUMN status TEXT NOT NULL DEFAULT 'processed'/);
  assert.match(webhookMigration, /ADD COLUMN last_event_created INTEGER NOT NULL DEFAULT 0/);
  assert.ok(handler.includes('request.method === "POST"') && handler.includes("const form = await request.formData()"),
    "unsubscribe must require an explicit POST confirmation");
});
