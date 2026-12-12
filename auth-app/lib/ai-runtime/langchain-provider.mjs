function toLangChainMessages(messages) {
  return messages.map(({ role, content }) => {
    const langChainRole = role === "user" ? "human" : role === "assistant" ? "ai" : "system";
    return [langChainRole, content];
  });
}

function readTextContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) {
    throw new Error("LangChain returned an unsupported response content shape.");
  }
  return content
    .filter((block) => block && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("");
}

function readUsage(response) {
  const usage = response?.usage_metadata;
  if (Number.isInteger(usage?.input_tokens) && usage.input_tokens >= 0 &&
      Number.isInteger(usage?.output_tokens) && usage.output_tokens > 0) {
    return { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens };
  }

  const legacy = response?.response_metadata?.tokenUsage ??
    response?.response_metadata?.usage;
  const inputTokens = legacy?.promptTokens ?? legacy?.prompt_tokens;
  const outputTokens = legacy?.completionTokens ?? legacy?.completion_tokens;
  if (Number.isInteger(inputTokens) && inputTokens >= 0 &&
      Number.isInteger(outputTokens) && outputTokens > 0) {
    return { inputTokens, outputTokens };
  }

  throw new Error("LangChain response did not include verifiable token usage; cost reconciliation is blocked.");
}

/**
 * Adapts an injected LangChain chat model to Hyperfya's provider.generate contract.
 * The caller owns model construction, credentials, model selection, and pricing.
 * This adapter intentionally does not create tools, agents, callbacks, or network clients.
 */
export function createLangChainProvider({ model, contextWindow, maxOutputTokens, providerName = "langchain" } = {}) {
  if (!model || typeof model.invoke !== "function") {
    throw new TypeError("A LangChain chat model with an invoke() method is required.");
  }
  if (!Number.isInteger(contextWindow) || contextWindow < 1) {
    throw new TypeError("A verified positive contextWindow is required.");
  }
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1) {
    throw new TypeError("A positive maxOutputTokens cap is required.");
  }
  if (typeof providerName !== "string" || providerName.trim() === "") {
    throw new TypeError("providerName must be a non-empty string.");
  }

  return {
    maxOutputTokens,
    capabilities: Object.freeze({
      streaming: false,
      structuredOutput: false,
      toolCalling: false,
      contextWindow,
    }),
    async generate({ messages, signal } = {}) {
      if (!Array.isArray(messages) || messages.length === 0) {
        throw new TypeError("At least one runtime message is required.");
      }
      if (signal?.aborted) {
        const error = new Error("The LangChain request was cancelled before dispatch.");
        error.code = "CANCELLED";
        throw error;
      }

      const response = await model.invoke(toLangChainMessages(messages), signal ? { signal } : {});

      const output = readTextContent(response?.content);
      if (output.length === 0) {
        throw new Error("LangChain returned no text output; response is not billable through this adapter.");
      }
      const usage = readUsage(response);
      if (usage.outputTokens > maxOutputTokens) {
        throw new Error("LangChain output exceeded the configured output-token cap; the provider model must be preconfigured to enforce this cap.");
      }
      return {
        output,
        usage,
        providerRequestId: response.id ?? response.response_metadata?.id ?? `${providerName}-request-id-unavailable`,
      };
    },
  };
}
