# Hyperfya AI Runtime — Phase A

This directory contains the first local-only runtime contract and deterministic fake provider.

## Safety boundary

- No HTTP route exposes this runtime.
- No real model provider, API key, network call, database, customer data, or persistent storage is used.
- Identity fields in test requests are fixtures only; production identity must come from verified server-side claims and tenant membership.
- The in-memory budget ledger is a deterministic test harness, not a distributed or production budget system.
- Tool-call transitions model policy state only. No tool registry or side-effect executor exists.

## Run

From `auth-app/` on Node.js 22+:

```sh
npm run test:runtime
npm run typecheck
```

Phase A deliberately stops before adding a customer-facing API or dashboard action. Tenant authorization, durable budget reservations, transactional audit records, and approval persistence must be implemented and security-tested before agent execution is enabled.


## LangChain adapter (isolated, opt-in)

`createLangChainProvider()` adapts an injected LangChain chat model to the existing
`provider.generate()` contract. It does not instantiate a provider, read credentials,
register tools, or expose an HTTP endpoint. The caller must supply a verified model
context window and a server-owned `RuntimeModelProfile` containing the model's
current input/output prices. The request cannot choose or override that profile.

The adapter accepts text-only system/user/assistant messages, invokes the model once,
and requires token usage metadata in the response. Missing usage fails closed so the
runtime cannot silently reconcile an estimated or zero cost. Streaming, structured
output, and tool calling remain disabled in this adapter.

Example wiring (server-side only; no route is added):

```js
import { createLocalRuntime, createLangChainProvider } from "./runtime.mjs";

const provider = createLangChainProvider({
  model: injectedLangChainChatModel,
  contextWindow: verifiedContextWindow,
  maxOutputTokens: 256,
});
const runtime = createLocalRuntime({
  provider,
  profile: {
    id: "configured-model-id",
    provider: "configured-provider",
    model: "configured-model",
    inputUsdPerMillionTokens: verifiedInputPrice,
    outputUsdPerMillionTokens: verifiedOutputPrice,
    capabilities: provider.capabilities,
  },
});
```

Do not enable live dispatch until the selected model's pricing and context limits are
verified, credentials are stored server-side, LangSmith input/output capture has an
approved redaction policy, and durable tenant authorization, budget reservations,
audit records, and approval persistence are implemented and tested.

## Vercel AI Gateway (mock-only)

Explicit opt-in mock mode and injected test transport only. No default fetch, credentials, or application route. Fixed model openai/gpt-4o-mini; test prices and context are synthetic. The runtime reserves full context plus output cap and retains uncertain post-dispatch reservations. In-memory accounting is not a production or distributed spending guarantee. Before live activation: separately approved server-only transport, verified model pricing/availability, upstream spending limits, durable atomic budgets, verified identity, explicit consent, audit retention and human approval. Never put keys in source or NEXT_PUBLIC variables. Run npm run test:runtime.
