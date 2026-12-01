import test from "node:test";
import assert from "node:assert/strict";
import { BudgetLedger, RuntimeError, createFakeProvider, createLocalRuntime, transitionToolCall } from "../lib/ai-runtime/runtime.mjs";

function request(overrides = {}) {
  return {
    requestId: "req-1",
    tenantId: "tenant-a",
    actorId: "user-a",
    agentId: "agent-a",
    idempotencyKey: "idem-1",
    modelProfile: "fake-small",
    messages: [{ role: "user", content: "Help me organize my first workflow." }],
    responseMode: "text",
    streaming: "disabled",
    limits: { maxOutputTokens: 256, maxCostUsd: 0.001, tenantBudgetUsd: 0.01 },
    ...overrides,
  };
}

test("fake provider returns deterministic output and usage without network access", async () => {
  const runtime = createLocalRuntime();
  const result = await runtime.run(request());
  assert.equal(result.status, "completed");
  assert.match(result.output, /^FAKE RESPONSE:/);
  assert.equal(result.providerRequestId, "fake-1");
  assert.equal(runtime.provider.calls, 1);
});

test("rejects invalid requests before provider dispatch", async () => {
  const runtime = createLocalRuntime();
  await assert.rejects(runtime.run(request({ actorId: "" })), { code: "INVALID_REQUEST" });
  await assert.rejects(runtime.run(request({ messages: [{ role: "tool", content: "bad" }] })), { code: "INVALID_MESSAGES" });
  assert.equal(runtime.provider.calls, 0);
});

test("required streaming fails closed; preferred streaming reports downgrade", async () => {
  const runtime = createLocalRuntime();
  await assert.rejects(runtime.run(request({ streaming: "required" })), { code: "CAPABILITY_UNAVAILABLE" });
  const result = await runtime.run(request({ streaming: "preferred", idempotencyKey: "idem-2" }));
  assert.equal(result.streaming.used, false);
  assert.equal(result.streaming.downgraded, true);
});

test("per-request ceiling blocks dispatch when maximum cost is too high", async () => {
  const runtime = createLocalRuntime();
  await assert.rejects(runtime.run(request({ limits: { maxOutputTokens: 2048, maxCostUsd: 0.000001, tenantBudgetUsd: 1 } })), { code: "REQUEST_BUDGET_EXCEEDED" });
  assert.equal(runtime.provider.calls, 0);
});

test("tenant budget reservations prevent concurrent requests from overspending", async () => {
  const runtime = createLocalRuntime();
  const smallBudget = { maxOutputTokens: 2048, maxCostUsd: 0.001, tenantBudgetUsd: 0.0002 };
  const outcomes = await Promise.allSettled([
    runtime.run(request({ requestId: "r1", idempotencyKey: "i1", limits: smallBudget })),
    runtime.run(request({ requestId: "r2", idempotencyKey: "i2", limits: smallBudget })),
  ]);
  assert.equal(outcomes.filter((item) => item.status === "fulfilled").length, 1);
  assert.equal(outcomes.filter((item) => item.status === "rejected" && item.reason.code === "BUDGET_EXCEEDED").length, 1);
});

test("reconciles actual usage and releases unused reservation", async () => {
  const ledger = new BudgetLedger();
  const runtime = createLocalRuntime({ ledger });
  const result = await runtime.run(request());
  const snapshot = ledger.snapshot("tenant-a");
  assert.equal(snapshot.reservedUsd, 0);
  assert.equal(snapshot.spentUsd, result.cost.actualUsd);
  assert.ok(snapshot.availableUsd > 0);
});

test("pre-aborted requests do not dispatch and release their reservation", async () => {
  const runtime = createLocalRuntime();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(runtime.run(request(), { signal: controller.signal }), { code: "CANCELLED" });
  assert.equal(runtime.provider.calls, 0);
  assert.equal(runtime.ledger.snapshot("tenant-a").reservedUsd, 0);
});

test("tool-call lifecycle rejects unsafe state transitions", () => {
  const proposed = { toolCallId: "tool-1", toolName: "send_email", state: "proposed" };
  assert.equal(transitionToolCall(proposed, "approval_required").state, "approval_required");
  assert.throws(() => transitionToolCall(proposed, "succeeded"), { code: "INVALID_TOOL_TRANSITION" });
  assert.throws(() => transitionToolCall({ ...proposed, state: "rejected" }, "executing"), { code: "INVALID_TOOL_TRANSITION" });
});

test("idempotency key cannot be reused for another reservation", () => {
  const ledger = new BudgetLedger();
  ledger.reserve({ tenantId: "tenant-a", amountUsd: 0.0001, budgetUsd: 0.01, idempotencyKey: "same" });
  assert.throws(() => ledger.reserve({ tenantId: "tenant-a", amountUsd: 0.0001, budgetUsd: 0.01, idempotencyKey: "same" }), { code: "DUPLICATE_REQUEST" });
  assert.throws(() => ledger.reserve({ tenantId: "tenant-a", amountUsd: 0.0002, budgetUsd: 0.01, idempotencyKey: "same" }), { code: "IDEMPOTENCY_CONFLICT" });
});
