# Hyperfya Funnel Replacement (V1)

A clean, isolated replacement for the inaccessible Render funnel source. This is a source-code rebuild only; it is not deployed and does not connect to production services.

See [DEPLOYMENT.md](./DEPLOYMENT.md) for the isolated preview deployment runbook, environment configuration, webhook setup, worker scheduling, and acceptance checklist.

## Runtime
- Node.js 22+
- PostgreSQL (separate preview database required)
- Stripe test-mode credentials for preview
- Resend test/sandbox sender for preview

## Local setup
1. Copy `.env.example` to `.env` and supply local/test credentials.
2. Create an empty PostgreSQL database.
3. Apply `migrations/001_initial.sql`, then `migrations/002_subscription_entitlements.sql`, then `migrations/003_invoice_reconciliation.sql`, then `migrations/004_customer_sessions.sql`, then `migrations/005_rate_limits.sql`, then `migrations/006_order_event_ordering.sql`, then `migrations/007_payment_reversal_ordering.sql`.
4. Run `npm ci`, `npm test`, and `npm start`.
5. Run `npm run worker:outbox` separately to deliver purchase-access emails.

Never point preview at the legacy Render disk, production database, or live Stripe account.

## Implemented foundation
- Black-and-gold responsive landing, checkout-return, and account-access pages, with one-time and subscription checkout options shown only when their price IDs are configured.
- Stripe Checkout endpoint with required request idempotency key and isolated provider client.
- Resend delivery isolated behind a provider client; provider contract tests verify request authentication, payloads, idempotency keys, and failure handling without contacting live providers.
- Raw-body Stripe signature verification with timestamp tolerance.
- Durable webhook-event deduplication in PostgreSQL transactions, with per-purchase event ordering and durable refund/dispute markers so out-of-order checkout events cannot restore revoked access.
- Payment-status-gated one-time order and entitlement creation.
- Delayed payment success/failure event handling.
- Full-refund and dispute entitlement revocation; partial refunds do not automatically revoke full access.
- Durable email outbox with atomic worker claims, lease recovery, retries, and provider idempotency keys.
- Purchase-bound signed access links with a 24-hour expiry, single-use exchange, and server-side entitlement verification.
- Hashed customer sessions in PostgreSQL, delivered only through Secure, HttpOnly, SameSite cookies; sessions expire after 30 days and entitlement state is rechecked on every session read.
- Customer sign-out revokes the stored session; raw session and access-link tokens are not stored in the database.
- Customers can request a fresh sign-in link by email; responses do not reveal whether an account exists, and resend requests are rate-limited.
- Authenticated subscription customers can open the Stripe Billing Portal to manage payment methods and cancellation settings; the portal route rechecks active subscription entitlement and requires an exact same-origin Origin header. Cookie-authenticated logout applies the same origin requirement.
- The outbox worker prunes long-expired sessions and stale rate-limit buckets when run.
- Consent-purpose capture for marketing leads.
- PostgreSQL-backed per-email request limits: five checkout attempts per hour and three lead submissions per day, with `429` responses and `Retry-After` guidance; only SHA-256 email-derived bucket keys are stored.
- Security response headers include no-store, nosniff, no-referrer, restrictive Content Security Policy, Permissions-Policy, same-origin resource/opener policies, and production-only HSTS; request-body reads are bounded.

## Not yet release-ready
- Customer account foundation is implemented: emailed links exchange once for a 30-day browser session, with logout, fresh-link recovery, and live entitlement checks. Authenticated subscription customers can use Stripe Billing Portal for payment-method and cancellation management. Broader profile, email-change, and support workflows are not implemented.
- Subscription lifecycle events upsert ordered state and active/revoked entitlements. Active/trialing subscriptions receive signed, expiring email access links, revalidated against active entitlement state on each request. Invoice events are retained as an append-only event log and update an ordered invoice snapshot with amounts, retry count, billing period, and next retry time. No grace-period promise is made; retry policy and customer self-service identity management still require business-policy review.
- The public page supports one-time and subscription checkout; each option remains hidden until its corresponding Stripe price ID is configured. Final price and billing terms are shown in Stripe Checkout.
- Add broader IP/device-based abuse controls and bot protection; current database limits are per normalized email, not a substitute for edge-level abuse prevention.
- Add email unsubscribe/preferences and operational alerting.
- Run real Stripe test-mode and Resend sandbox delivery tests once isolated test credentials and a verified sender domain are provisioned; current CI uses deterministic provider contract mocks and never sends real email or creates live payments.
- Complete backup/restore drills and an independent security review. PostgreSQL migration, transaction, webhook deduplication, entitlement, invoice snapshot, and stale-event integration tests run in CI against a disposable PostgreSQL 16 service.
- A committed `package-lock.json` and CI-verified reproducible `npm ci` installation path are in place.

No production migration or deployment is included. The old Render service and disk remain untouched.
