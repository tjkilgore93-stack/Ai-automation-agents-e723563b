# Hyperfya LangSmith rollout — gated plan

## Target coverage

The intended observability scope is every Hyperfya agent and workflow, including the
Next.js runtime and the separately deployed Managed Deep Agent path. These remain
separate deployment boundaries and must not be collapsed into one service as part of
this rollout.

## Current state

- LangChain provider adapter: added as an opt-in, dependency-injected adapter in
  `auth-app/lib/ai-runtime/langchain-provider.mjs`.
- LangSmith tracing: **not enabled by this change**.
- No LangSmith API key, provider key, endpoint, callback, or tracing environment
  variable was added or changed.
- The existing Managed Deep Agent deployment workflow was not modified.
- No agent/workflow HTTP route was added.

## Data-minimization requirements before tracing

LangChain/LangSmith tracing can record run inputs and outputs. Do not enable automatic
payload tracing for customer traffic until a redaction strategy is implemented and
verified. The default trace policy should exclude:

- Prompt and completion text, uploaded documents, and retrieved content.
- Tool arguments and tool results.
- Access tokens, API keys, cookies, authorization headers, and environment values.
- Customer names, email addresses, phone numbers, payment details, and financial data.
- Raw tenant, actor, workspace, or customer identifiers.

The initial approved telemetry candidate is metadata-only: deployment environment,
commit SHA, runtime version, agent/workflow type, model/provider identifier, token
counts, measured latency, reconciled cost, status/error category, and policy outcome.
Tenant correlation must use a purpose-built pseudonymous identifier only after a
privacy review; do not hash predictable identifiers and assume that makes them safe.

## Activation gates

1. Confirm the LangSmith organization, data region, retention, access controls, and
   applicable data-processing terms.
2. Implement a callback/tracing boundary that strips payloads before export; test
   adversarial cases and verify no prompt, output, tool payload, or secret appears in
   exported traces.
3. Add offline evaluation datasets with synthetic or explicitly approved examples.
4. Add metadata-only trace tests for every agent/workflow entry point.
5. Obtain explicit founder approval before adding LangSmith credentials, enabling
   outbound tracing, or incurring any related spend.

Until all gates are met, keep tracing disabled. Do not use
`LANGSMITH_TRACING=true` as a blanket production switch.
