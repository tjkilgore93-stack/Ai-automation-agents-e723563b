import test from "node:test";
import assert from "node:assert/strict";
import { onRequest } from "../functions/api/[[path]].js";

function makeDatabase({ unsubscribedAt = null } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          calls.push({ sql, values: this.values, kind: "first" });
          return { unsubscribed_at: unsubscribedAt };
        },
        async run() {
          calls.push({ sql, values: this.values, kind: "run" });
          return { meta: { changes: 1 } };
        }
      };
    }
  };
}

const validPayload = {
  email: "Owner@Example.com",
  consent: true,
  contactName: "Jordan Owner",
  phone: "205-555-0100",
  serviceArea: "Birmingham, AL",
  businessName: "Example HVAC",
  businessType: "HVAC",
  problem: "We miss calls after hours and lose qualified service requests.",
  desiredOutcome: "Capture every lead and schedule follow-up reliably.",
  timeline: "within_30_days",
  role: "decision_maker",
  requestedNextStep: "audit",
  source: "hyperfya-automation-audit"
};

async function submit(payload, db) {
  return onRequest({
    request: new Request("https://preview.example.com/api/lead-agent/intake", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    }),
    env: { HYPERFYA_DB: db }
  });
}

test("lead-agent intake stores the full qualification and never triggers automated contact", async () => {
  const db = makeDatabase();
  const response = await submit(validPayload, db);
  const result = await response.json();

  assert.equal(response.status, 201);
  assert.equal(result.ok, true);
  assert.equal(result.requiresHumanApproval, true);
  assert.equal(result.route, "priority_review");
  assert.match(result.message, /No automated message or appointment has been sent/);
  assert.equal(db.calls.length, 2);
  assert.match(db.calls[0].sql, /SELECT unsubscribed_at FROM leads/);
  assert.match(db.calls[1].sql, /INSERT INTO lead_agent_intakes/);
  assert.equal(db.calls[1].values[0], "owner@example.com");
  assert.equal(db.calls[1].values[2], "hyperfya-automation-audit");
  const profile = JSON.parse(db.calls[1].values[3]);
  const qualification = JSON.parse(db.calls[1].values[4]);
  assert.equal(profile.businessName, "Example HVAC");
  assert.equal(profile.consentPurpose, "requested_hyperfya_follow_up");
  assert.equal(profile.contactName, "Jordan Owner");
  assert.equal(profile.phone, "205-555-0100");
  assert.equal(profile.serviceArea, "Birmingham, AL");
  assert.equal(profile.problem, validPayload.problem);
  assert.equal(qualification.requiresHumanApproval, true);
  assert.equal(qualification.route, "priority_review");
});

test("lead-agent intake rejects missing consent and malformed qualification choices", async () => {
  const db = makeDatabase();
  const noConsent = await submit({ ...validPayload, consent: false }, db);
  assert.equal(noConsent.status, 400);
  const badChoice = await submit({ ...validPayload, timeline: "tomorrow" }, db);
  assert.equal(badChoice.status, 400);
  assert.equal(db.calls.length, 0);
});

test("lead-agent intake respects an existing unsubscribe", async () => {
  const db = makeDatabase({ unsubscribedAt: "2026-01-01T00:00:00.000Z" });
  const response = await submit(validPayload, db);
  assert.equal(response.status, 409);
  assert.equal(db.calls.length, 1);
});

test("lead-agent intake fails closed when preview storage is unavailable", async () => {
  const response = await submit(validPayload, null);
  assert.equal(response.status, 503);
});
