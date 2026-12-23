import test from "node:test";
import assert from "node:assert/strict";
import { BudgetLedger, createLocalRuntime, transitionToolCall } from "../lib/ai-runtime/runtime.mjs";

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
  const smallBudget = { maxOutputTokens: 2048, maxCostUsd: 0.001, tenantBudgetUsd: 0.0009 };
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


test("LangChain adapter maps roles, invokes an injected model, and reconciles returned usage", async () => {
  const { createLangChainProvider } = await import("../lib/ai-runtime/langchain-provider.mjs");
  let invocation;
  const provider = createLangChainProvider({
    contextWindow: 4096,
    maxOutputTokens: 256,
    model: {
      async invoke(messages, options) {
        invocation = { messages, options };
        return {
          id: "lc-response-1",
          content: "A grounded response.",
          usage_metadata: { input_tokens: 12, output_tokens: 7 },
        };
      },
    },
  });
  const runtime = createLocalRuntime({
    provider,
    profile: {
      id: "test-chat-model",
      provider: "test",
      model: "test-chat-model",
      inputUsdPerMillionTokens: 1,
      outputUsdPerMillionTokens: 2,
      capabilities: provider.capabilities,
    },
  });
  const result = await runtime.run(request({
    modelProfile: "test-chat-model",
    messages: [
      { role: "system", content: "Be concise." },
      { role: "user", content: "Hello." },
      { role: "assistant", content: "Earlier answer." },
    ],
  }));
  assert.deepEqual(invocation.messages, [
    ["system", "Be concise."],
    ["human", "Hello."],
    ["ai", "Earlier answer."],
  ]);
  assert.deepEqual(invocation.options, {});
  assert.equal(result.output, "A grounded response.");
  assert.deepEqual(result.usage, { inputTokens: 12, outputTokens: 7 });
  assert.equal(result.providerRequestId, "lc-response-1");
  assert.equal(result.cost.actualUsd, (12 + 14) / 1_000_000);
});

test("LangChain adapter fails closed when usage metadata is absent", async () => {
  const { createLangChainProvider } = await import("../lib/ai-runtime/langchain-provider.mjs");
  const provider = createLangChainProvider({
    contextWindow: 4096,
    maxOutputTokens: 256,
    model: { async invoke() { return { content: "No usage data." }; } },
  });
  const runtime = createLocalRuntime({
    provider,
    profile: {
      id: "test-chat-model",
      provider: "test",
      model: "test-chat-model",
      inputUsdPerMillionTokens: 1,
      outputUsdPerMillionTokens: 2,
      capabilities: provider.capabilities,
    },
  });
  await assert.rejects(
    runtime.run(request({ modelProfile: "test-chat-model" })),
    /did not include verifiable token usage/,
  );
  assert.equal(runtime.ledger.snapshot("tenant-a").reservedUsd, 0);
  assert.equal(runtime.ledger.snapshot("tenant-a").spentUsd, 0);
});


test("LangChain runtime rejects an output cap that differs from the configured model cap before dispatch", async () => {
  const { createLangChainProvider } = await import("../lib/ai-runtime/langchain-provider.mjs");
  let calls = 0;
  const provider = createLangChainProvider({
    contextWindow: 4096,
    maxOutputTokens: 128,
    model: { async invoke() { calls += 1; return { content: "Should not run.", usage_metadata: { input_tokens: 1, output_tokens: 2 } }; } },
  });
  const runtime = createLocalRuntime({
    provider,
    profile: {
      id: "test-chat-model",
      provider: "test",
      model: "test-chat-model",
      inputUsdPerMillionTokens: 1,
      outputUsdPerMillionTokens: 2,
      capabilities: provider.capabilities,
    },
  });
  await assert.rejects(
    runtime.run(request({ modelProfile: "test-chat-model" })),
    { code: "OUTPUT_LIMIT_MISMATCH" },
  );
  assert.equal(calls, 0);
});
