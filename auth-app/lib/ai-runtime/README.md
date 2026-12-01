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
node --test ./test/ai-runtime.test.mjs
npm run typecheck
```

Phase A deliberately stops before adding a customer-facing API or dashboard action. Tenant authorization, durable budget reservations, transactional audit records, and approval persistence must be implemented and security-tested before agent execution is enabled.
