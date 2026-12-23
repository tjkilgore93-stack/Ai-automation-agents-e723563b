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
  readonly maxOutputTokens?: number;
  readonly model?: string;
  readonly providerName?: string;
  readonly reservationMode?: "context-window";
  readonly retainReservationOnFailure?: boolean;
  generate(input: { messages: RuntimeMessage[]; signal?: AbortSignal }): Promise<{
    output: string;
    usage: { inputTokens: number; outputTokens: number };
    providerRequestId: string;
  }>;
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

export function createFakeProvider(): RuntimeProvider & { readonly calls: number };

export function createLangChainProvider(options: {
  model: { invoke(input: any, options?: any): Promise<any> };
  contextWindow: number;
  maxOutputTokens: number;
  providerName?: string;
}): RuntimeProvider;

export function createLocalRuntime(options?: {
  provider?: RuntimeProvider;
  ledger?: BudgetLedger;
  profile?: RuntimeModelProfile;
}): {
  provider: RuntimeProvider;
  ledger: BudgetLedger;
  run(request: RuntimeRequest, options?: { signal?: AbortSignal }): Promise<RuntimeResult>;
};
