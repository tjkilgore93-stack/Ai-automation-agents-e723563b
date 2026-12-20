const MODEL_PROFILES = Object.freeze({
  "fake-small": Object.freeze({
    id: "fake-small",
    provider: "fake",
    model: "deterministic-test-model",
    inputUsdPerMillionTokens: 0.1,
    outputUsdPerMillionTokens: 0.4,
    capabilities: Object.freeze({
      streaming: false,
      structuredOutput: false,
      toolCalling: false,
      contextWindow: 8192,
    }),
  }),
});

const TOOL_TRANSITIONS = Object.freeze({
  proposed: new Set(["approval_required", "approved", "rejected", "cancelled"]),
  approval_required: new Set(["approved", "rejected", "cancelled"]),
  approved: new Set(["executing", "cancelled"]),
  executing: new Set(["succeeded", "failed", "cancelled"]),
  rejected: new Set(),
  succeeded: new Set(),
  failed: new Set(),
  cancelled: new Set(),
});

export class RuntimeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RuntimeError";
    this.code = code;
  }
}

export class BudgetLedger {
  #accounts = new Map();

  reserve({ tenantId, amountUsd, budgetUsd, idempotencyKey }) {
    if (!tenantId || !Number.isFinite(amountUsd) || amountUsd <= 0 ||
        !Number.isFinite(budgetUsd) || budgetUsd <= 0 || !idempotencyKey) {
      throw new RuntimeError("INVALID_BUDGET", "A valid tenant, reservation, budget, and idempotency key are required.");
    }

    const account = this.#accounts.get(tenantId) ?? { limitUsd: budgetUsd, reservedUsd: 0, spentUsd: 0, keys: new Map() };
    if (account.limitUsd !== budgetUsd) {
      throw new RuntimeError("BUDGET_LIMIT_MISMATCH", "A tenant budget cannot change during an active ledger session.");
    }
    const prior = account.keys.get(idempotencyKey);
    if (prior) {
      if (prior.amountUsd !== amountUsd) {
        throw new RuntimeError("IDEMPOTENCY_CONFLICT", "The idempotency key was already used with a different reservation.");
      }
      throw new RuntimeError("DUPLICATE_REQUEST", "This request idempotency key has already been reserved.");
    }

    const availableUsd = account.limitUsd - account.reservedUsd - account.spentUsd;
    if (amountUsd > availableUsd + Number.EPSILON) {
      throw new RuntimeError("BUDGET_EXCEEDED", "The tenant budget cannot cover the maximum request cost.");
    }

    const reservation = { tenantId, amountUsd, status: "reserved", idempotencyKey };
    account.reservedUsd += amountUsd;
    account.keys.set(idempotencyKey, reservation);
    this.#accounts.set(tenantId, account);
    return reservation;
  }

  reconcile(reservation, actualCostUsd) {
    const account = this.#accounts.get(reservation?.tenantId);
    const current = account?.keys.get(reservation?.idempotencyKey);
    if (!current || current !== reservation || current.status !== "reserved") {
      throw new RuntimeError("RESERVATION_STATE", "The budget reservation is missing or no longer active.");
    }
    if (!Number.isFinite(actualCostUsd) || actualCostUsd < 0 || actualCostUsd > current.amountUsd + Number.EPSILON) {
      throw new RuntimeError("INVALID_RECONCILIATION", "Actual cost must be known and no greater than the reserved maximum.");
    }
    account.reservedUsd -= current.amountUsd;
    account.spentUsd += actualCostUsd;
    current.status = "reconciled";
    current.actualCostUsd = actualCostUsd;
    return { reservedUsd: account.reservedUsd, spentUsd: account.spentUsd };
  }

  release(reservation) {
    const account = this.#accounts.get(reservation?.tenantId);
    const current = account?.keys.get(reservation?.idempotencyKey);
    if (!current || current !== reservation || current.status !== "reserved") return false;
    account.reservedUsd -= current.amountUsd;
    current.status = "released";
    return true;
  }

  snapshot(tenantId) {
    const account = this.#accounts.get(tenantId);
    if (!account) return { limitUsd: 0, reservedUsd: 0, spentUsd: 0, availableUsd: 0 };
    return {
      limitUsd: account.limitUsd,
      reservedUsd: account.reservedUsd,
      spentUsd: account.spentUsd,
      availableUsd: account.limitUsd - account.reservedUsd - account.spentUsd,
    };
  }
}

export function transitionToolCall(toolCall, nextState) {
  const allowed = TOOL_TRANSITIONS[toolCall?.state];
  if (!allowed || !allowed.has(nextState)) {
    throw new RuntimeError("INVALID_TOOL_TRANSITION", `Tool call cannot transition from ${toolCall?.state ?? "unknown"} to ${nextState}.`);
  }
  return { ...toolCall, state: nextState };
}

function estimateTokens(text) {
  return Math.ceil(text.length / 4);
}

function validateRequest(request, profile) {
  if (!request || typeof request !== "object") {
    throw new RuntimeError("INVALID_REQUEST", "A runtime request object is required.");
  }
  for (const field of ["requestId", "tenantId", "actorId", "agentId", "idempotencyKey"]) {
    if (typeof request[field] !== "string" || request[field].trim() === "") {
      throw new RuntimeError("INVALID_REQUEST", `${field} is required and must be a non-empty string.`);
    }
  }
  if (request.modelProfile !== profile.id) {
    throw new RuntimeError("UNKNOWN_MODEL_PROFILE", "The requested model profile does not match the server-configured runtime profile.");
  }
  if (!Array.isArray(request.messages) || request.messages.length === 0 || request.messages.length > 100) {
    throw new RuntimeError("INVALID_MESSAGES", "Provide between 1 and 100 messages.");
  }
  let totalCharacters = 0;
  for (const message of request.messages) {
    if (!message || !["system", "user", "assistant"].includes(message.role) ||
        typeof message.content !== "string" || message.content.length > 20000) {
      throw new RuntimeError("INVALID_MESSAGES", "Messages must have a supported role and bounded string content.");
    }
    totalCharacters += message.content.length;
  }
  if (totalCharacters > 80000) {
    throw new RuntimeError("INPUT_TOO_LARGE", "Combined message content exceeds the Phase A input limit.");
  }
  const limits = request.limits;
  if (!limits || !Number.isInteger(limits.maxOutputTokens) || limits.maxOutputTokens < 1 || limits.maxOutputTokens > 2048 ||
      !Number.isFinite(limits.tenantBudgetUsd) || limits.tenantBudgetUsd <= 0 ||
      !Number.isFinite(limits.maxCostUsd) || limits.maxCostUsd <= 0) {
    throw new RuntimeError("INVALID_LIMITS", "Valid output-token, per-request cost, and tenant budget limits are required.");
  }
  if (!["disabled", "preferred", "required"].includes(request.streaming ?? "disabled")) {
    throw new RuntimeError("INVALID_STREAMING_MODE", "Streaming must be disabled, preferred, or required.");
  }
  if ((request.responseMode ?? "text") !== "text") {
    throw new RuntimeError("UNSUPPORTED_RESPONSE_MODE", "The configured provider supports text responses only.");
  }
  return { inputTokens: estimateTokens(request.messages.map((m) => m.content).join("\n")) };
}

function calculateMaximumCost(profile, inputTokens, maxOutputTokens) {
  return (inputTokens * profile.inputUsdPerMillionTokens +
    maxOutputTokens * profile.outputUsdPerMillionTokens) / 1_000_000;
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw new RuntimeError("CANCELLED", "The runtime request was cancelled before provider execution completed.");
  }
}

export function createFakeProvider() {
  let calls = 0;
  return {
    capabilities: MODEL_PROFILES["fake-small"].capabilities,
    get calls() { return calls; },
    async generate({ messages, signal }) {
      throwIfAborted(signal);
      calls += 1;
      const lastUserMessage = [...messages].reverse().find((message) => message.role === "user");
      const output = lastUserMessage ? `FAKE RESPONSE: ${lastUserMessage.content}` : "FAKE RESPONSE";
      throwIfAborted(signal);
      return {
        output,
        usage: {
          inputTokens: estimateTokens(messages.map((m) => m.content).join("\n")),
          outputTokens: estimateTokens(output),
        },
        providerRequestId: `fake-${calls}`,
      };
    },
  };
}

export function createLocalRuntime({
  provider = createFakeProvider(),
  ledger = new BudgetLedger(),
  profile = MODEL_PROFILES["fake-small"],
} = {}) {
  if (!profile || typeof profile.id !== "string" || !profile.id ||
      !Number.isFinite(profile.inputUsdPerMillionTokens) || profile.inputUsdPerMillionTokens < 0 ||
      !Number.isFinite(profile.outputUsdPerMillionTokens) || profile.outputUsdPerMillionTokens < 0 ||
      !Number.isInteger(profile.capabilities?.contextWindow) || profile.capabilities.contextWindow < 1) {
    throw new RuntimeError("INVALID_MODEL_PROFILE", "A server-configured model profile with verified pricing and context limits is required.");
  }
  const conservative = provider.reservationMode === "context-window";
  if (conservative && (profile.provider !== provider.providerName || profile.model !== provider.model ||
      profile.capabilities.contextWindow !== provider.capabilities.contextWindow ||
      provider.retainReservationOnFailure !== true)) {
    throw new RuntimeError("PROVIDER_PROFILE_MISMATCH", "Conservative provider requires matching server-owned model and context limits.");
  }
  return {
    provider,
    ledger,
    async run(request, { signal } = {}) {
      const { inputTokens } = validateRequest(request, profile);
      if (inputTokens + request.limits.maxOutputTokens > profile.capabilities.contextWindow) {
        throw new RuntimeError("CONTEXT_LIMIT", "The request exceeds the selected model profile context window.");
      }
      if (Number.isInteger(provider.maxOutputTokens) &&
          request.limits.maxOutputTokens !== provider.maxOutputTokens) {
        throw new RuntimeError("OUTPUT_LIMIT_MISMATCH", "The request output limit must exactly match the configured provider model cap.");
      }
      if (request.streaming === "required" && !provider.capabilities.streaming) {
        throw new RuntimeError("CAPABILITY_UNAVAILABLE", "Streaming is required but unavailable; no provider request was dispatched.");
      }

      // Full context reservation is conservative; character estimates are not a cost ceiling.
      const reservedInputTokens = conservative ? profile.capabilities.contextWindow : inputTokens;
      const maximumCostUsd = calculateMaximumCost(profile, reservedInputTokens, request.limits.maxOutputTokens);
      if (!Number.isFinite(maximumCostUsd) || maximumCostUsd <= 0) {
        throw new RuntimeError("UNKNOWN_PRICE", "The maximum request cost cannot be calculated; dispatch is blocked.");
      }
      if (maximumCostUsd > request.limits.maxCostUsd) {
        throw new RuntimeError("REQUEST_BUDGET_EXCEEDED", "The request's maximum possible cost exceeds its per-request ceiling.");
      }

      const reservation = ledger.reserve({
        tenantId: request.tenantId,
        amountUsd: maximumCostUsd,
        budgetUsd: request.limits.tenantBudgetUsd,
        idempotencyKey: request.idempotencyKey,
      });

      let dispatchAttempted = false;
      try {
        throwIfAborted(signal);
        dispatchAttempted = true;
        const result = await provider.generate({ messages: request.messages, signal });
        // Once a provider returns a billable response, reconcile it even if cancellation
        // was signalled while the provider was finishing.
        const actualCostUsd = (result.usage.inputTokens * profile.inputUsdPerMillionTokens +
          result.usage.outputTokens * profile.outputUsdPerMillionTokens) / 1_000_000;
        ledger.reconcile(reservation, actualCostUsd);
        return {
          requestId: request.requestId,
          status: "completed",
          output: result.output,
          toolCalls: [],
          usage: result.usage,
          cost: { currency: "USD", actualUsd: actualCostUsd, maximumReservedUsd: maximumCostUsd },
          providerRequestId: result.providerRequestId,
          streaming: {
            requested: request.streaming ?? "disabled",
            used: false,
            downgraded: request.streaming === "preferred",
          },
        };
      } catch (error) {
        // Unknown usage after dispatch retains the conservative reservation.
        if (!conservative || !dispatchAttempted) ledger.release(reservation);
        throw error;
      }
    },
  };
}
