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
  for (const table of ["leads", "lead_agent_intakes", "orders", "subscriptions", "processed_webhook_events"]) {
    assert.match(schema, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`));
  }
  assert.match(schema, /business_profile_json TEXT NOT NULL/);
  assert.match(schema, /qualification_json TEXT NOT NULL/);
  assert.match(handler, /safeEqual/);
  assert.match(handler, /stripe-signature/);
  assert.ok(handler.includes("5 * 60 * 1000"), "stale lead claims must be recoverable");
  assert.ok(handler.includes("delivery.sent"), "failed course email delivery must remain retryable");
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
  assert.match(webhookMigration, /ADD COLUMN status TEXT NOT NULL DEFAULT 'processed'/);
  assert.match(webhookMigration, /ADD COLUMN event_created INTEGER/);
  assert.match(webhookMigration, /ADD COLUMN last_event_created INTEGER/);
  assert.match(webhookMigration, /ADD COLUMN last_invoice_event_created INTEGER/);
  assert.ok(handler.includes('request.method === "POST"') && handler.includes("const form = await request.formData()"),
    "unsubscribe must require an explicit POST confirmation");
});


test("Cloudflare D1 is bound only to Preview, never implicitly to Production", async () => {
  const config = JSON.parse(await readFile("wrangler.jsonc", "utf8"));
  assert.equal(config.name, "hyperfya");
  assert.equal(config.d1_databases, undefined, "top-level bindings also apply to Production");
  assert.equal(config.env?.production?.d1_databases, undefined, "no Production database is configured in this migration");
  assert.equal(config.env?.preview?.d1_databases?.length, 1);
  assert.equal(config.env.preview.d1_databases[0].binding, "HYPERFYA_DB");
  assert.equal(config.env.preview.d1_databases[0].database_name, "hyperfya-funnel-preview");
  assert.equal(config.env.preview.d1_databases[0].database_id, "997e7344-50c6-4919-948a-00a97b655015");
});


test("Cloudflare local commands are pinned and cannot bypass the release gate", async () => {
  const pkg = JSON.parse(await readFile("package.json", "utf8"));
  assert.equal(pkg.scripts["dev:pages"], "node scripts/dev-pages.mjs");
  const launcher = await readFile("scripts/dev-pages.mjs", "utf8");
  assert.ok(launcher.includes('"wrangler@4.171.1", "pages", "dev"'));
  assert.ok(launcher.includes('cpSync("wrangler.local.jsonc", join(root, "wrangler.jsonc"))'));
  assert.ok(launcher.includes('"--ip", "127.0.0.1"'));
  assert.doesNotMatch(launcher, /--config|--remote/);
  assert.equal(pkg.scripts["db:migrate:local"], "npx --yes wrangler@4.171.1 d1 migrations apply hyperfya-funnel --local --config wrangler.local.jsonc");
  assert.equal(pkg.scripts.deploy, undefined, "deployment must go through the guarded Preview workflow");
});

test("Pages /health returns the API check instead of the HTML fallback", async () => {
  const { onRequest } = await import("../functions/health.js");
  const { onRequest: api } = await import("../functions/api/[[path]].js");
  for (const env of [{}, { HYPERFYA_DB: {} }]) {
    const response = await onRequest({ request: new Request("https://example.invalid/health"), env });
    const expected = await api({ request: new Request("https://example.invalid/api/health"), env });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^application\/json/);
    assert.deepEqual(await response.json(), await expected.json());
  }
  const post = await onRequest({ request: new Request("https://example.invalid/health", { method: "POST" }), env: {} });
  assert.equal(post.status, 405);
});

test("the combined Pages deployment requires both approvals and isolated D1", async () => {
  const { checkPagesPreview } = await import("../scripts/check-pages-preview.mjs");
  const registry = JSON.parse(await readFile("release/registry.json", "utf8"));
  const config = JSON.parse(await readFile("wrangler.jsonc", "utf8"));
  const apps = registry.applications.filter(app => ["landing-pages", "root-funnel"].includes(app.id));
  assert.equal(apps.length, 2);
  for (const app of apps) {
    app.status = app.target.readiness = "verified";
    app.target.deployEnabled = app.preview.enabled = true;
    app.blockers = [];
  }
  assert.deepEqual(checkPagesPreview(registry, config), []);
  for (const app of apps) {
    app.target.deployEnabled = false;
    assert.match(checkPagesPreview(registry, config).join(), new RegExp(app.id));
    app.target.deployEnabled = true;
    assert.ok(checkPagesPreview({ applications: [app] }, config).length);
  }
  assert.ok(checkPagesPreview(registry, { ...config, d1_databases: [] }).length);
  config.env.preview.d1_databases[0].database_id = "00000000-0000-0000-0000-000000000001";
  assert.ok(checkPagesPreview(registry, config).length);
});

test("manual Pages workflow checks both components before credentials and deploy", async () => {
  const workflow = await readFile(".github/workflows/cloudflare-pages-deploy.yml", "utf8");
  const gate = workflow.indexOf("run: node scripts/check-pages-preview.mjs");
  assert.ok(gate > 0 && gate < workflow.indexOf("secrets.CLOUDFLARE_API_TOKEN"));
  assert.ok(gate < workflow.indexOf("command: pages deploy dist"));
});

test("the root Vercel rule excludes only the local review branch", async () => {
  const config = JSON.parse(await readFile("vercel.json", "utf8"));
  assert.deepEqual(config.git.deploymentEnabled, { "refactor/hyperfya-layout": false });
});

test("manual preview targets the protected Pages project independently of its D1 name", async () => {
  const workflow = await readFile(".github/workflows/cloudflare-pages-deploy.yml", "utf8");
  const registry = JSON.parse(await readFile("release/registry.json", "utf8"));
  assert.ok(workflow.includes("pages deploy dist --project-name=hyperfya --branch=preview-${{ github.sha }}"));
  for (const id of ["root-funnel", "landing-pages"]) {
    const app = registry.applications.find(item => item.id === id);
    assert.equal(app.target.projectName, "hyperfya");
    assert.equal(app.preview.target, "hyperfya");
    assert.equal(app.target.environment, "preview");
  }
});
