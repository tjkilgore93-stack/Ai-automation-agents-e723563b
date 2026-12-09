export type MessageRole = "system" | "user" | "assistant";
export type StreamingMode = "disabled" | "preferred" | "required";

export interface RuntimeMessage {
  role: MessageRole;
  content: string;
}

export interface RuntimeLimits {
  maxOutputTokens: number;
  maxCostUsd: number;
  tenantBudgetUsd: number;
}

export interface RuntimeRequest {
  requestId: string;
  tenantId: string;
  actorId: string;
  agentId: string;
  idempotencyKey: string;
  modelProfile: string;
  messages: RuntimeMessage[];
  responseMode?: "text";
  streaming?: StreamingMode;
  limits: RuntimeLimits;
}

export interface ToolCallRecord {
  toolCallId: string;
  toolName: string;
  state: "proposed" | "approval_required" | "approved" | "rejected" | "executing" | "succeeded" | "failed" | "cancelled";
}

export interface RuntimeResult {
  requestId: string;
  status: "completed";
  output: string;
  toolCalls: [];
  usage: { inputTokens: number; outputTokens: number };
  cost: { currency: "USD"; actualUsd: number; maximumReservedUsd: number };
  providerRequestId: string;
  streaming: { requested: StreamingMode; used: false; downgraded: boolean };
}

export class RuntimeError extends Error {
  code: string;
  constructor(code: string, message: string);
}

export class BudgetLedger {
  reserve(input: { tenantId: string; amountUsd: number; budgetUsd: number; idempotencyKey: string }): object;
  reconcile(reservation: object, actualCostUsd: number): { reservedUsd: number; spentUsd: number };
  release(reservation: object): boolean;
  snapshot(tenantId: string): { limitUsd: number; reservedUsd: number; spentUsd: number; availableUsd: number };
}

export function transitionToolCall<T extends ToolCallRecord>(toolCall: T, nextState: ToolCallRecord["state"]): T;
export function createFakeProvider(): RuntimeProvider;
export function createFakeProviderLegacyType(): {
  readonly capabilities: { streaming: boolean; structuredOutput: boolean; toolCalling: boolean; contextWindow: number };
  readonly calls: number;
  generate(input: { messages: RuntimeMessage[]; signal?: AbortSignal }): Promise<{
    output: string;
    usage: { inputTokens: number; outputTokens: number };
    providerRequestId: string;
  }>;
};
export interface RuntimeModelProfile {
  id: string;
  provider: string;
  model: string;
  inputUsdPerMillionTokens: number;
  outputUsdPerMillionTokens: number;
  capabilities: { streaming: boolean; structuredOutput: boolean; toolCalling: boolean; contextWindow: number };
}

export interface RuntimeProvider {
  readonly capabilities: RuntimeModelProfile["capabilities"];
  generate(input: { messages: RuntimeMessage[]; signal?: AbortSignal }): Promise<{
    output: string;
    usage: { inputTokens: number; outputTokens: number };
    providerRequestId: string;
  }>;
}

export function createLangChainProvider(options: {
  model: { invoke(input: unknown, options?: { signal?: AbortSignal }): Promise<{ content: unknown; usage_metadata?: unknown; response_metadata?: unknown; id?: string }> };
  contextWindow: number;
  providerName?: string;
}): RuntimeProvider;

export function createLocalRuntime(options?: {
  provider?: RuntimeProvider;
  ledger?: BudgetLedger;
  profile?: RuntimeModelProfile;
}): {
  provider: ReturnType<typeof createFakeProvider>;
  ledger: BudgetLedger;
  run(request: RuntimeRequest, options?: { signal?: AbortSignal }): Promise<RuntimeResult>;
};
