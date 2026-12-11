import test from "node:test";
import assert from "node:assert/strict";
import { onRequest } from "../functions/api/[[path]].js";

const ADMIN_TOKEN = "test-founder-token-with-at-least-32-bytes";

function makeRow(overrides = {}) {
  return {
    email: "owner@example.com",
    source: "hyperfya-hvac-revenue-pilot",
    business_profile_json: JSON.stringify({
      contactName: "Jordan Owner",
      businessName: "Northside HVAC",
      phone: "205-555-0100",
      serviceArea: "Birmingham, AL",
      problem: "Website inquiries wait until the next morning.",
      desiredOutcome: "Route each inquiry to the right person.",
      timeline: "within_30_days",
      role: "decision_maker",
      requestedNextStep: "audit"
    }),
    qualification_json: JSON.stringify({ score: 82, route: "priority_review" }),
    status: "new",
    quote_value_cents: null,
    cash_collected_cents: 0,
    activity_json: "[]",
    created_at: "2026-12-11T12:00:00.000Z",
    updated_at: "2026-12-11T12:00:00.000Z",
    ...overrides
  };
}

function makeDatabase(initialRows = [makeRow()]) {
  const rows = initialRows.map((row) => ({ ...row }));
  const calls = [];
  return {
    rows,
    calls,
    prepare(sql) {
      let values = [];
      return {
        bind(...nextValues) {
          values = nextValues;
          return this;
        },
        async all() {
          calls.push({ sql, values, kind: "all" });
          return { results: rows };
        },
        async first() {
          calls.push({ sql, values, kind: "first" });
          if (sql.includes("WHERE email = ?")) {
            return rows.find((row) => row.email === values[0]) || null;
          }
          return null;
        },
        async run() {
          calls.push({ sql, values, kind: "run" });
          if (sql.startsWith("UPDATE lead_agent_intakes")) {
            const [status, quote, cash, activity, updatedAt, email] = values;
            const row = rows.find((item) => item.email === email);
            if (!row) return { meta: { changes: 0 } };
            Object.assign(row, {
              status,
              quote_value_cents: quote,
              cash_collected_cents: cash,
              activity_json: activity,
              updated_at: updatedAt
            });
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 1 } };
        }
      };
    }
  };
}

function request(path, { method = "GET", token = ADMIN_TOKEN, body, db = makeDatabase(), configuredToken = ADMIN_TOKEN } = {}) {
  const headers = {};
  if (token) headers.Authorization = "Bearer " + token;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return onRequest({
    request: new Request("https://preview.example.com" + path, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }),
    env: { HYPERFYA_DB: db, HYPERFYA_ADMIN_TOKEN: configuredToken }
  }).then(async (response) => ({ response, data: await response.json(), db }));
}

test("founder inbox fails closed when its server-side token is not configured", async () => {
  const result = await request("/api/admin/leads", { configuredToken: "" });
  assert.equal(result.response.status, 503);
  assert.match(result.data.error, /not configured/i);
});

test("founder inbox rejects missing or incorrect owner tokens", async () => {
  const missing = await request("/api/admin/leads", { token: "" });
  assert.equal(missing.response.status, 401);
  const wrong = await request("/api/admin/leads", { token: "incorrect-founder-token" });
  assert.equal(wrong.response.status, 401);
  assert.equal(wrong.db.calls.length, 0);
});

test("founder inbox lists qualified lead details without exposing storage internals", async () => {
  const result = await request("/api/admin/leads");
  assert.equal(result.response.status, 200);
  assert.equal(result.data.leads.length, 1);
  assert.equal(result.data.leads[0].email, "owner@example.com");
  assert.equal(result.data.leads[0].businessProfile.businessName, "Northside HVAC");
  assert.equal(result.data.leads[0].qualification.score, 82);
  assert.equal(result.data.leads[0].status, "new");
  assert.equal(Object.hasOwn(result.data.leads[0], "business_profile_json"), false);
});

test("founder can update pipeline status, proposed quote, settled cash, and internal note", async () => {
  const result = await request("/api/admin/leads/owner%40example.com", {
    method: "PATCH",
    body: {
      status: "qualified",
      quoteValueCents: 49900,
      cashCollectedCents: 25000,
      note: "Owner asked for a follow-up call."
    }
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.lead.status, "qualified");
  assert.equal(result.data.lead.quoteValueCents, 49900);
  assert.equal(result.data.lead.cashCollectedCents, 25000);
  assert.equal(result.data.lead.activity.length, 4);
  assert.equal(result.data.lead.activity[3].text, "Owner asked for a follow-up call.");
});

test("founder inbox rejects invalid statuses, negative amounts, and oversized notes", async () => {
  const badStatus = await request("/api/admin/leads/owner%40example.com", {
    method: "PATCH",
    body: { status: "auto-send" }
  });
  assert.equal(badStatus.response.status, 400);

  const badAmount = await request("/api/admin/leads/owner%40example.com", {
    method: "PATCH",
    body: { cashCollectedCents: -1 }
  });
  assert.equal(badAmount.response.status, 400);

  const badNote = await request("/api/admin/leads/owner%40example.com", {
    method: "PATCH",
    body: { note: "x".repeat(1001) }
  });
  assert.equal(badNote.response.status, 400);
});

test("founder inbox returns not found for an unknown lead", async () => {
  const result = await request("/api/admin/leads/missing%40example.com", {
    method: "PATCH",
    body: { status: "contacted" }
  });
  assert.equal(result.response.status, 404);
});
