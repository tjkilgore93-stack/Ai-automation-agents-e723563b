const QUESTION_TYPES = new Set(["boolean", "choice", "score"]);

function validateDecisionInput(state, questions) {
  if (state === undefined || state === null) {
    throw new TypeError("Decision state is required.");
  }
  if (!questions || typeof questions !== "object" || Array.isArray(questions)) {
    throw new TypeError("Named decision questions are required.");
  }
  const entries = Object.entries(questions);
  if (entries.length === 0 || entries.length > 400) {
    throw new TypeError("Provide between 1 and 400 named decision questions.");
  }
  for (const [name, question] of entries) {
    if (!name.trim() || !question || !QUESTION_TYPES.has(question.type) ||
        typeof question.instructions !== "string" || question.instructions.trim() === "") {
      throw new TypeError("Each decision question needs a name, supported type, and instructions.");
    }
    if (question.type === "choice") {
      const criteria = question.criteria;
      if (!criteria || typeof criteria !== "object" || Array.isArray(criteria) ||
          Object.keys(criteria).length < 2) {
        throw new TypeError(`Choice question ${name} requires at least two named criteria.`);
      }
    }
    if (question.type === "score" &&
        (!Array.isArray(question.criteria) || question.criteria.length < 2)) {
      throw new TypeError(`Score question ${name} requires at least two ordered criteria.`);
    }
  }
}

/**
 * Wraps an injected AI SDK experimental_decide function and decisionModel instance.
 * OpenAI and Jev use the same named-question contract but remain separately identified
 * providers so benchmark results are never blended.
 */
export function createDecisionAdapter({ decide, model, providerName, modelId, maxRetries = 0 } = {}) {
  if (typeof decide !== "function") {
    throw new TypeError("The AI SDK experimental_decide function must be injected.");
  }
  if (!model) {
    throw new TypeError("A provider-specific decisionModel instance must be injected.");
  }
  if (typeof providerName !== "string" || providerName.trim() === "" ||
      typeof modelId !== "string" || modelId.trim() === "") {
    throw new TypeError("Provider name and model ID are required for benchmark attribution.");
  }
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 2) {
    throw new TypeError("maxRetries must be an integer between 0 and 2.");
  }

  return Object.freeze({
    providerName,
    modelId,
    async decide(input) {
      validateDecisionInput(input?.state, input?.questions);
      const result = await decide({
        model,
        state: input.state,
        questions: input.questions,
        abortSignal: input.signal,
        maxRetries,
      });
      if (!result?.answers || typeof result.answers !== "object" || Array.isArray(result.answers)) {
        throw new Error(`${providerName} returned no keyed decision answers.`);
      }
      const expected = Object.keys(input.questions);
      const actual = Object.keys(result.answers);
      if (expected.some((key) => !Object.hasOwn(result.answers, key))) {
        throw new Error(`${providerName} returned an incomplete decision answer set.`);
      }
      return {
        providerName,
        modelId,
        answers: result.answers,
        usage: result.usage ?? null,
        providerMetadata: result.providerMetadata ?? null,
        warnings: result.warnings ?? [],
        answerNames: actual,
      };
    },
  });
}
