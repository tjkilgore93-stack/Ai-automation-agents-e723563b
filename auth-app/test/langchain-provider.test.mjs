import test from "node:test";
import assert from "node:assert/strict";
import { createLangChainProvider } from "../lib/ai-runtime/langchain-provider.mjs";

test("requires an injected LangChain model and verified context window", () => {
  assert.throws(() => createLangChainProvider({}), /invoke\(\) method/);
  assert.throws(() => createLangChainProvider({ model: { invoke() {} }, contextWindow: 0, maxOutputTokens: 1 }), /contextWindow/);
});

test("converts text blocks and reads current token usage metadata", async () => {
  const provider = createLangChainProvider({
    contextWindow: 8192,
    maxOutputTokens: 128,
    model: {
      async invoke(messages, options) {
        assert.deepEqual(messages, [["human", "Test"]]);
        assert.deepEqual(options, {});
        return {
          content: [{ type: "text", text: "Hello" }, { type: "image", data: "ignored" }],
          usage_metadata: { input_tokens: 3, output_tokens: 2 },
        };
      },
    },
  });
  const result = await provider.generate({ messages: [{ role: "user", content: "Test" }] });
  assert.equal(result.output, "Hello");
  assert.deepEqual(result.usage, { inputTokens: 3, outputTokens: 2 });
});

test("rejects missing usage rather than guessing cost", async () => {
  const provider = createLangChainProvider({
    contextWindow: 8192,
    maxOutputTokens: 128,
    model: { async invoke() { return { content: "Hello" }; } },
  });
  await assert.rejects(
    provider.generate({ messages: [{ role: "user", content: "Test" }] }),
    /did not include verifiable token usage/,
  );
});
