# Cloudflare funnel migration (preview only)

This branch is an isolated migration workspace. It does not change production DNS, production services, the separate authentication Worker, or the Ingestion Engine.

## Current scaffold

- `migrations/0001_initial.sql`: proposed D1 schema for leads, orders, subscriptions, Stripe event ledger, and email outbox.
- `worker/index.js`: preview Worker entry point with D1-backed lead capture and Stripe Checkout session creation.
- `wrangler.jsonc`: preview environment only. The D1 database ID is deliberately a placeholder and must be provisioned for a separate preview database before any deployment.
- `public/`: copies of the existing public website assets, isolated from repository source files.

## Deliberately disabled

The Stripe webhook, course-access, and unsubscribe endpoints return HTTP 503 in this scaffold. They must not be routed to production or treated as implemented until signature verification, transactional event idempotency, expiring access tokens, and safe unsubscribe behavior are complete.

Lead email is recorded in the D1 outbox; an independently idempotent queue dispatcher/consumer is still required. A successful lead response currently confirms durable capture, not email delivery.

## Required before preview deployment

1. Create a separate preview D1 database and replace the placeholder ID.
2. Apply the migration to preview only.
3. Configure preview-only secrets and a preview public base URL.
4. Implement and test the outbox dispatcher and Queue consumer.
5. Complete webhook, course-access, and unsubscribe implementations.
6. Add Worker tests and run the existing Node test suite.
7. Verify every asset and browser API request against the preview origin.

Never put secret values in this file or in Wrangler vars. Do not bind production databases or credentials to this environment.
