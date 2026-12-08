import { onRequest as onApiRequest } from "../functions/api/[[path]].js";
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
  assert.match(homepage, /scorecard-form/);
});

test("Pages Functions route and D1 migration cover the existing API and records", async () => {
  const handler = await readFile("functions/api/[[path]].js", "utf8");
  const schema = await readFile("migrations/0001_initial.sql", "utf8");
  for (const route of ["/api/leads", "/api/checkout", "/api/subscription/checkout", "/api/stripe/webhook", "/api/course-access", "/api/unsubscribe"]) {
    assert.ok(handler.includes(route), `missing route: ${route}`);
  }
  for (const table of ["leads", "orders", "subscriptions", "processed_webhook_events"]) {
    assert.match(schema, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`));
  }
  assert.match(handler, /safeEqual/);
  assert.match(handler, /stripe-signature/);
  assert.match(handler, /5 \* 60 \* 1000/, "stale lead claims must be recoverable");
  assert.match(handler, /delivery\.sent/, "failed course email delivery must remain retryable");
  assert.match(handler, /INSERT OR IGNORE INTO processed_webhook_events/);
  assert.match(handler, /request\.method === "POST"\) \{\s*const form = await request\.formData\(\)/,
    "unsubscribe must require an explicit POST confirmation");
});

test("Auth-owned API namespaces are proxied to the Auth Worker", async () => {
  const paths = [
    "/api/auth/leads",
    "/api/integrations/lead-intake",
    "/api/internal/automation/run",
  ];

  for (const pathname of paths) {
    const request = new Request(`https://branch.hyperfya-funnel-preview.pages.dev${pathname}`, {
      method: "POST",
      headers: {
        origin: "https://branch.hyperfya-funnel-preview.pages.dev",
        "x-forwarded-host": "attacker.example",
        "x-forwarded-proto": "http",
      },
      body: JSON.stringify({ probe: true }),
    });
    let captured;
    const upstream = new Response("auth worker", { status: 202 });
    const response = await onApiRequest({
      request,
      env: {
        AUTH_SERVICE: {
          async fetch(proxiedRequest) {
            captured = proxiedRequest;
            return upstream;
          },
        },
      },
    });

    assert.equal(response, upstream, `Auth response should pass through unchanged for ${pathname}`);
    assert.equal(captured.url, request.url);
    assert.equal(captured.method, "POST");
    assert.equal(captured.headers.get("x-forwarded-host"), "branch.hyperfya-funnel-preview.pages.dev");
    assert.equal(captured.headers.get("x-forwarded-proto"), "https");
    assert.equal(captured.headers.get("origin"), "https://branch.hyperfya-funnel-preview.pages.dev");
  }
});

test("Auth-owned API endpoints fail closed when the preview binding is missing", async () => {
  const request = new Request("https://branch.hyperfya-funnel-preview.pages.dev/api/auth/leads");
  const response = await onApiRequest({ request, env: {} });
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("root funnel health API remains on the Pages Function", async () => {
  const request = new Request("https://branch.hyperfya-funnel-preview.pages.dev/api/health");
  const response = await onApiRequest({ request, env: {} });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.databaseConfigured, false);
});
