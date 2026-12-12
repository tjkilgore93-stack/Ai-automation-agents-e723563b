# Hyperfya Funnel Replacement (V1)

A clean, isolated replacement for the inaccessible Render funnel source. This is a source-code rebuild only; it is not deployed and does not connect to production services.

## Runtime
- Node.js 22+
- PostgreSQL (separate preview database required)
- Stripe test-mode credentials for preview
- Resend test/sandbox sender for preview

## Local setup
1. Copy `.env.example` to `.env` and supply local/test credentials.
2. Create an empty PostgreSQL database.
3. Apply `migrations/001_initial.sql`.
4. Run `npm ci`, `npm test`, and `npm start`.

Never point preview at the legacy Render disk, production database, or live Stripe account.

## Implemented foundation
- Raw-body Stripe signature verification with timestamp tolerance.
- Durable webhook-event deduplication in PostgreSQL transactions.
- Payment-status-gated order and entitlement creation.
- Delayed payment success/failure event handling.
- Durable email outbox with atomic worker claims and retry state.
- Checkout request idempotency key requirement.
- Consent-aware lead capture.
- Signed, expiring, order-specific access tokens.

## Not yet release-ready
The replacement still requires browser/UI integration, authenticated customer account flows, operational monitoring, real PostgreSQL integration tests, Stripe test-mode end-to-end tests, Resend delivery tests, backup/restore drills, and security review. No production migration or deployment is included.
