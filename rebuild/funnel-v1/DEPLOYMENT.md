# Hyperfya Funnel Replacement — Deployment Runbook

This runbook is for a **new isolated preview service only**. The replacement has not been deployed. Do not repoint, resume, or overwrite the suspended legacy Render service or its persistent disk. Do not use production DNS, databases, Stripe live credentials, or customer data.

## Preview service configuration

- Runtime: Node.js 22+
- Service root directory: `rebuild/funnel-v1`
- Build command: `npm ci`
- Start command: `npm start`
- Health-check path: `/api/health`
- Worker command: `npm run worker:outbox`, run as a separate worker/cron process on a regular schedule.
- Database: a newly created, isolated PostgreSQL 16+ preview database.

Do not attach the legacy `funnel-data` disk to the replacement.

## Database setup

Apply these migrations to the empty preview database, in order:

1. `migrations/001_initial.sql`
2. `migrations/002_subscription_entitlements.sql`
3. `migrations/003_invoice_reconciliation.sql`
4. `migrations/004_customer_sessions.sql`
5. `migrations/005_rate_limits.sql`
6. `migrations/006_order_event_ordering.sql`
7. `migrations/007_payment_reversal_ordering.sql`

Never apply these migrations to the production or legacy database without a separately reviewed migration and backup plan.

## Required preview environment

Configure secrets in the hosting provider's secret manager. Do not commit real values or paste them into source files.

| Variable | Preview value |
|---|---|
| `NODE_ENV` | `production` for a hosted preview service |
| `PORT` | Supplied by the host |
| `DATABASE_URL` | Isolated preview PostgreSQL connection string |
| `PUBLIC_BASE_URL` | HTTPS URL of the preview service |
| `STRIPE_SECRET_KEY` | Stripe **test-mode** secret key |
| `STRIPE_WEBHOOK_SECRET` | Secret for the preview webhook endpoint |
| `STRIPE_PAYMENT_PRICE_ID` | Optional Stripe test-mode one-time price ID |
| `STRIPE_SUBSCRIPTION_PRICE_ID` | Optional Stripe test-mode recurring price ID |
| `ACCESS_TOKEN_SECRET` | At least 32 cryptographically random bytes |
| `RESEND_API_KEY` | Resend sandbox/test key for preview |
| `FROM_EMAIL` | Sender on a verified test sender domain |

Generate an access-token secret in a trusted local terminal, for example:

```sh
openssl rand -base64 48
```

Do not use the example placeholder values from `.env.example`.

## Stripe webhook setup

Create a separate Stripe **test-mode** webhook endpoint:

`https://YOUR-PREVIEW-HOST/api/stripe/webhook`

Subscribe to the event families used by the implementation:

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `checkout.session.async_payment_failed`
- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`
- `invoice.paid`
- `invoice.payment_failed`
- `charge.refunded`
- `charge.dispute.created`

Store only that endpoint's test-mode signing secret in `STRIPE_WEBHOOK_SECRET`. Verify that the configured price IDs belong to the same test-mode Stripe account.

## Email worker

Run `npm run worker:outbox` separately from the web server. Schedule it regularly so purchase access links, subscription access links, and access-recovery emails are delivered. The worker uses provider idempotency keys, retries failures, and prunes expired sessions and stale rate-limit buckets when it runs.

Use a verified preview sender domain and test recipient addresses. Do not send test emails to customers.

## Preview acceptance checks

Before requesting any production release review:

1. Confirm `/api/health` returns healthy against the isolated preview database.
2. Confirm the landing page hides any checkout mode whose test price ID is not configured.
3. Complete a Stripe test-mode one-time checkout and verify that only paid status creates an entitlement.
4. Complete a Stripe test-mode subscription checkout and verify active/trialing entitlement behavior.
5. Verify webhook signature rejection, duplicate-event idempotency, and stale-event ordering.
6. Verify the email worker delivers one-time, subscription, and access-recovery emails with provider idempotency.
7. Verify sign-in link single-use behavior, 30-day session expiry, entitlement revocation, logout, and origin checks.
8. Verify the authenticated Stripe Billing Portal route and cancellation/payment-method return flow.
9. Verify full refunds and disputes revoke access, while partial refunds do not automatically revoke the full entitlement.
10. Complete backup/restore and operational alerting checks.

## Explicit release blockers

- Real Stripe test-mode and Resend sandbox credentials plus a verified sender domain are not currently configured here.
- The provider tests in CI are deterministic mocks; they do not perform live provider transactions or send email.
- No isolated preview service or preview database has been provisioned by this work.
- Edge/IP/device abuse protection, unsubscribe/preferences, operational alerting, independent security review, and backup/restore validation remain outstanding.
- Subscription payment-failure grace/retry policy requires a business decision.

A passing CI run is not a production-release approval. Keep this PR draft until preview validation, security review, backup/restore, business policy, and founder approval are complete.
