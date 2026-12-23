# Mastercard Open Finance US — Hyperfya Sandbox POC

**Status:** design gate; no credentials configured and no API calls made.  
**Target:** isolated, zero-production-impact Sandbox proof of concept.

## Scope

Demonstrate one end-to-end flow using Mastercard Test Drive data:

1. Obtain a partner access token using the Open Finance US Partner Authentication API.
2. Create a Mastercard testing customer.
3. Generate a Connect URL and link the documented test institution/accounts.
4. Refresh the testing customer's accounts.
5. Retrieve a narrowly scoped account/transaction dataset and normalize it into Hyperfya's internal financial-activity shape.
6. Produce a deterministic cash-flow summary from test data. AI summarization is a later, separately gated layer.

No live financial institutions, real customer data, production credentials, paid plan, customer-facing launch, or production deployment are in scope.

## Critical authentication distinction

The generic Mastercard API-client tutorial describes OAuth 1.0a request signing with a PKCS#12 RSA signing key and optional field-level payload encryption. **Do not apply that mechanism to Open Finance US by assumption.** The Open Finance US Test Drive repository and API collection document a different partner-authentication flow:

- POST /aggregation/v2/partners/authentication with partnerId and partnerSecret obtains a partner access token.
- The token is sent as the Finicity-App-Token: Bearer <token> header.
- The App Key is sent separately as the Finicity-App-Key header.
- The documented token lifetime is two hours; cache it server-side and refresh safely before expiry.
- The Open Finance US generated API client must come from Mastercard's Open Finance US OpenAPI specification, not the MDES Digital Enablement sample specification in the generic tutorial.

Re-check the current official API specification and quick-start guide before implementing any request, because endpoint versions, required headers, request schemas, and environment URLs are authoritative there.

## Repository fit

The existing product repository is tjkilgore93-stack/Ai-automation-agents-e723563b. The existing auth-app/ is Next.js 16 / TypeScript / Node.js 22+ with Supabase SSR. Keep the integration in a server-only module under auth-app/; do not add credentials or Mastercard calls to client components, the root static funnel, or the existing Ingestion Engine.

Proposed module boundaries (names are provisional until the generated specification is inspected):

- auth-app/lib/mastercard/config.ts — validate server-only environment configuration.
- auth-app/lib/mastercard/auth.ts — obtain/cache partner token; never log credentials or token.
- auth-app/lib/mastercard/client.ts — generated Open Finance US API client wrapper.
- auth-app/lib/mastercard/normalize.ts — allowlisted field mapping into internal DTOs.
- auth-app/lib/mastercard/types.ts — app-owned DTOs; avoid leaking generated API types to UI.
- auth-app/test/mastercard-*.test.mjs — auth/cache/normalization tests with mocked fetch responses.

Prefer the official OpenAPI specification and a pinned generator version. Generate into a clearly isolated directory, keep generated output reproducible, and document the exact generator command/version. Do not generate from the MDES YAML or use its /mdes base path.

## Environment variables

Add only server-side variables when implementation begins:

- MASTERCARD_OPEN_FINANCE_BASE_URL — explicit Sandbox base URL from current Mastercard docs.
- MASTERCARD_PARTNER_ID
- MASTERCARD_PARTNER_SECRET
- MASTERCARD_APP_KEY

Never prefix these with NEXT_PUBLIC_. Do not commit values, private keys, customer IDs, access tokens, or captured account data. Add placeholder names only to an example env file after the exact base URL and variable names are verified. Store real values only in local ignored env files or approved preview secret storage.

## Security and data boundaries

- Sandbox only; hard-fail closed if configuration indicates Production.
- Never accept Partner ID, Secret, App Key, bearer token, or customer ID from browser input.
- Keep partner authentication and API calls server-side.
- Do not log Authorization headers, credentials, tokens, Connect URLs, full account numbers, transaction descriptions, or raw payloads.
- Use synthetic/test customer records only.
- Do not persist raw financial records in Supabase during the first POC. Normalize in memory and discard after the demo unless a separate retention design is approved.
- If persistence is later approved, require tenant-scoped RLS, explicit customer consent/authorization, minimal fields, retention/deletion controls, and auditable access.
- Do not send financial records to an AI model in this phase.
- No production DNS, Worker bindings, database migrations, customer notifications, billing changes, or changes to the separate Ingestion Engine.

## Test Drive workflow

Use Mastercard's official Open Finance US quick-start sequence and test suite:

1. Create an Open Finance US project and retrieve Sandbox Partner ID, Partner Secret, and App Key.
2. Create a testing customer using the addTestingCustomer flow.
3. Generate the Connect URL using the official generateConnectUrl flow.
4. In the test institution flow, select the documented FinBank test profile and share the test accounts.
5. Call refreshCustomerAccounts.
6. Retrieve only the account and transaction resources required for the demonstration.

The official repository documents a Customer ID requirement for its tests and describes the test profile onboarding process. Follow the latest instructions in that repository rather than hardcoding sample IDs.

## Acceptance criteria

- [ ] Official Open Finance US OpenAPI specification pinned to a reviewed version/commit.
- [ ] Generated TypeScript client builds reproducibly from that specification.
- [ ] Partner authentication succeeds in Sandbox using server-side secrets.
- [ ] Token caching honors the documented lifetime and does not expose tokens.
- [ ] Testing customer and Connect flow complete using Mastercard test data.
- [ ] Account refresh and read-only retrieval succeed.
- [ ] Normalizer maps only allowlisted fields; no full account numbers or sensitive identifiers reach logs.
- [ ] Unit tests cover token success, token rejection, expiry/refresh, API errors, malformed responses, and redaction.
- [ ] No raw data is persisted; no real customer accounts are connected.
- [ ] CI runs without Mastercard secrets using mocked responses.
- [ ] Preview-only validation and rollback plan reviewed before any deployment.
- [ ] Founder approval obtained before adding any paid plan, production credential, live institution, persistence, or deployment.

## Current verified references

- Mastercard Open Finance US OpenAPI and Test Drive test suite: https://github.com/Mastercard/open-banking-us-openapi
- Mastercard Open Finance US quick-start guide: https://developer.mastercard.com/open-banking-us/documentation/quick-start-guide/
- Mastercard Open Finance US Postman collection: https://www.postman.com/mastercard/mastercard-open-finance/documentation/b0xipuu/mastercard-open-finance-us-apis
- Generic API-client tutorial (use for OpenAPI Generator concepts only; its MDES authentication/encryption example is not the Open Finance US auth contract): https://developer.mastercard.com/platform/documentation/developer-tools/generating-and-configuring-a-mastercard-api-client/

## Cost and approval gate

The Mastercard repository describes Test Drive as a free plan requiring a Mastercard Developers account and Sandbox credentials. This POC must remain within verified free Test Drive entitlements. Do not activate a Premium trial that transitions to billing, request Production credentials, accept a contract, or incur a charge without explicit founder approval.
