import test from "node:test";
import assert from "node:assert/strict";
import { createDecisionAdapter } from "../lib/ai-runtime/decision-adapter.mjs";

const questions = {
  intent: {
    type: "choice",
    instructions: "Which team should handle the request?",
    criteria: { billing: "Payments and invoices", technical: "Product issues", review: "Insufficient evidence" },
  },
  urgent: {
    type: "boolean",
    instructions: "Does this require immediate escalation?",
  },
};

test("uses the same typed decision contract while preserving provider attribution", async () => {
  const calls = [];
  const model = { providerModel: "injected" };
  const adapter = createDecisionAdapter({
    decide: async (input) => {
      calls.push(input);
      return {
        answers: {
          intent: { type: "choice", choice: "billing", probabilities: { billing: 0.9, technical: 0.05, review: 0.05 } },
          urgent: { type: "boolean", probability: 0.02 },
        },
        usage: { inputTokens: 20, outputTokens: 0, totalTokens: 20 },
        providerMetadata: { source: "test-fixture" },
      };
    },
    model,
    providerName: "jev",
    modelId: "typesafe-ai/jev",
  });
  const result = await adapter.decide({ state: { ticket: "Duplicate charge" }, questions });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, model);
  assert.deepEqual(calls[0].questions, questions);
  assert.equal(calls[0].maxRetries, 0);
  assert.equal(result.providerName, "jev");
  assert.equal(result.modelId, "typesafe-ai/jev");
  assert.equal(result.answers.intent.choice, "billing");
  assert.equal(result.answers.urgent.probability, 0.02);
  assert.equal(result.usage.inputTokens, 20);
});

test("rejects malformed questions before calling a provider", async () => {
  let calls = 0;
  const adapter = createDecisionAdapter({
    decide: async () => { calls += 1; return { answers: {} }; },
    model: {},
    providerName: "openai",
    modelId: "gpt-6-luna",
  });
  await assert.rejects(
    adapter.decide({ state: "test", questions: { intent: { type: "choice", instructions: "Choose." } } }),
    /at least two named criteria/,
  );
  assert.equal(calls, 0);
});

test("fails closed when a provider omits a named answer", async () => {
  const adapter = createDecisionAdapter({
    decide: async () => ({ answers: { intent: { type: "choice", choice: "billing" } } }),
    model: {},
    providerName: "openai",
    modelId: "gpt-6-luna",
  });
  await assert.rejects(
    adapter.decide({ state: "test", questions }),
    /incomplete decision answer set/,
  );
});

test("passes cancellation through the AI SDK abortSignal option", async () => {
  const controller = new AbortController();
  const adapter = createDecisionAdapter({
    decide: async (input) => {
      assert.equal(input.abortSignal, controller.signal);
      return { answers: { intent: { type: "choice", choice: "billing" }, urgent: { type: "boolean", probability: 0.1 } } };
    },
    model: {},
    providerName: "openai",
    modelId: "gpt-6-luna",
  });
  await adapter.decide({ state: "test", questions, signal: controller.signal });
});
