# Hyperfya AI Runtime Contract

## Status

**Proposed architecture contract — not implemented, not deployed, and not a production API.**

This document defines the boundary for a future server-side AI runtime. It is intentionally provider-neutral. It does not authorize production credentials, database migrations, customer-data processing, model training, or infrastructure spending.

## Repository facts this contract respects

- The root Node.js application is an existing lead-capture and Stripe funnel. It must not become the agent runtime by accident.
- `auth-app/` is a separate Next.js application using Supabase SSR authentication.
- The current Supabase schema includes owner-scoped `profiles` RLS. It does not yet define organizations, memberships, shared workspaces, or tenant roles.
- `/api/v1/agents` and `/api/v1/agents/{agentId}/runs` are documented as planned endpoints, not implemented routes.
- No working model-provider adapter or agent-execution implementation has been verified in this repository.
- The existing Supabase Auth project and the older Ingestion Engine project remain separate. This proposal does not target either database.

## Architectural decision

Build a separately deployable, server-side runtime behind a versioned internal interface. Keep the customer-facing application, authentication, agent orchestration, provider adapters, retrieval, and optional model training as distinct concerns.

Initial logical flow:

```text
Authenticated application
        |
        v
API boundary / request validation
        |
        v
Tenant authorization (must exist before customer data access)
        |
        v
Agent orchestrator
        |
        +----> Policy and tool-permission gate
        |
        +----> Model runtime interface
        |          |
        |          +----> Provider adapter(s)
        |
        +----> Retrieval/evidence interface (later phase)
        |
        v
Audit record + usage accounting + response
```

The first milestone is a local, testable contract and fake provider. Real providers are added only after the contract, secret handling, tenant authorization, and budget controls pass review.

## Core runtime contract

A runtime request should carry:

- `requestId`: unique correlation identifier.
- `tenantId` and `actorId`: server-derived identity context, never trusted from arbitrary request-body fields.
- `agentId`: authorized agent configuration identifier.
- `modelProfile`: server-controlled logical profile, not a raw provider/model string from the client.
- `messages`: bounded conversation input with explicit roles and content types.
- `responseMode`: plain text or schema-constrained structured output.
- `toolPolicy`: server-resolved allowlist and permission scope.
- `limits`: server-enforced token, time, and monetary ceilings.

The runtime response should include:

- `requestId` and `providerRequestId` when available.
- `status`: completed, refused, or failed.
- `output`: text and/or validated structured data.
- `toolCalls`: proposed or executed calls with outcomes, not opaque model instructions.
- `usage`: provider-reported input/output token counts when available.
- `cost`: calculated only when a versioned pricing record is available; otherwise mark unavailable.
- `timing`: elapsed time and retry count.
- `finishReason` and normalized error details where relevant.

Do not persist full prompts or outputs by default. Define retention, redaction, and user-visible history behavior before enabling durable conversation logging.

## Provider adapter interface

Each adapter must implement the same normalized operations:

1. Generate a response from normalized messages.
2. Support structured output only when the provider can enforce or reliably validate the requested schema.
3. Return normalized usage metadata and provider request identifiers when supplied.
4. Normalize authentication, rate-limit, timeout, overload, invalid-request, and provider-internal failures.
5. Respect cancellation and runtime deadlines.
6. Declare capabilities explicitly: streaming, structured output, tool calling, vision, and supported context limits.

Provider-specific features must not leak into the agent orchestration contract. Capability negotiation must be explicit; do not silently downgrade a required capability.

Candidate adapters for later evaluation: OpenAI, Anthropic, Google Gemini, and NVIDIA NIM or a self-hosted OpenAI-compatible endpoint. NVIDIA Megatron is a training framework and is not a substitute for an inference adapter.

## Model selection and fallback policy

- Clients select a server-defined logical model profile, never an arbitrary provider endpoint or model name.
- Profiles map to approved provider/model combinations with explicit capability, data-handling, and budget metadata.
- A fallback is permitted only for retry-safe generation requests and only to a profile with equivalent required capabilities and an approved data policy.
- Never automatically replay a tool execution or external side effect because a model provider timed out. Use idempotency keys and execution-state checks.
- Do not silently route sensitive tenant data to a different provider.
- Keep model and pricing configuration versioned so historical usage can be interpreted accurately.

## Tool execution and human approval

The model may propose a tool call; it does not grant itself permission to execute it.

- Tool names, argument schemas, and scopes are server-defined.
- Validate arguments against strict schemas before execution.
- Authorize every tool call against the authenticated actor, tenant, agent, and resource.
- Separate read-only tools from mutating tools.
- Require explicit human approval for consequential actions such as sending external communications, spending money, changing access, deleting data, or modifying production systems.
- Record who approved an action, what was approved, the exact arguments, and the execution result.
- Never expose provider secrets, service-role credentials, or unrestricted host capabilities to the model.

## Security and privacy requirements

- Provider credentials are server-side secrets only. No provider key may use a browser-exposed `NEXT_PUBLIC_` variable.
- Authenticate requests with verified Supabase claims or another explicitly approved identity mechanism.
- Establish organization membership and role checks before any cross-user or tenant data access.
- Enforce tenant isolation in the data layer as well as the API layer; RLS policies must be tested with positive and negative cases.
- Apply request size limits, per-actor and per-tenant rate limits, timeouts, token ceilings, and spend ceilings.
- Treat retrieved documents, tool output, and user content as untrusted input. They cannot override system policy or grant permissions.
- Redact secrets and sensitive values from logs. Do not log raw authorization headers or API keys.
- Do not use customer prompts, files, or outputs for model training unless a separate, explicit and documented consent policy authorizes it.
- Add audit events for execution starts, policy decisions, tool proposals, approvals, tool outcomes, provider failures, and usage.

## Reliability and cost controls

- Use bounded retries with jitter only for retryable provider errors.
- Set an overall deadline and provider-specific timeout.
- Bound input size, output tokens, tool-call count, and total execution steps.
- Enforce budget limits before dispatching provider requests.
- Track provider-reported token usage separately from estimated cost.
- Maintain a pricing catalog with effective dates; mark costs unknown when the model or price is not mapped.
- Provide a deterministic fake adapter for tests; tests must not require live API keys or incur provider charges.
- Add circuit breaking and provider health visibility before relying on automatic failover.

## Proposed phased delivery

### Phase A — contract and local test harness
- Add this architecture decision record.
- Define TypeScript request/response and adapter interfaces in an isolated package or service.
- Add a fake provider and unit tests for validation, capability checks, error normalization, budgets, and cancellation.
- No network calls, database writes, provider secrets, or production integrations.

### Phase B — identity and tenant authorization design
- Specify organization, membership, roles, invitations, and ownership.
- Review how existing user identity maps to tenant identity.
- Produce migration SQL and negative authorization tests for review only.
- Do not apply migrations until separately approved.

### Phase C — one real provider in non-production
- Select the first provider based on approved data handling, pricing, required capabilities, and available credentials.
- Add server-only secret configuration and a strict model-profile allowlist.
- Use synthetic test data in a non-production environment.
- Verify budget enforcement, rate limits, redaction, and provider failure behavior.

### Phase D — agent execution and tools
- Add agent configuration and run lifecycle only after tenant authorization is accepted.
- Implement tool registry, permission checks, approval workflow, idempotency, and audit events.
- Keep external side effects disabled until their individual approval gates exist.

### Phase E — retrieval and evidence
- Add tenant-scoped retrieval with source provenance, access checks, deletion/retention behavior, and prompt-injection defenses.
- Measure retrieval quality before enabling customer-facing answers.

### Phase F — provider expansion and optional training
- Add additional adapters only where they improve capability, resilience, or cost.
- Reassess NVIDIA NIM for inference separately from Megatron for distributed training.
- Consider Megatron only when proprietary training is justified by measured demand and total cost of ownership.

## Acceptance criteria before Phase A is considered complete

- The contract is independent of any one provider SDK.
- Fake-provider tests cover success, malformed output, unsupported capabilities, timeout, cancellation, rate limit, provider outage, and usage-unavailable cases.
- Tool proposals cannot execute without server authorization.
- Budget ceilings are enforced before provider dispatch.
- No provider credentials, customer data, database migrations, deployment changes, or paid infrastructure are required for the test suite.
- Documentation clearly labels planned features as planned, not implemented.

## Explicit non-goals

- No Megatron installation or GPU provisioning.
- No model fine-tuning or training on customer data.
- No production deployment or production configuration change.
- No change to the existing Stripe funnel.
- No change to either existing Supabase project.
- No automatic merge of this proposal or the separate static-file security PR.
