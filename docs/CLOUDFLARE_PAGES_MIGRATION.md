# Hyperfya Cloudflare Pages + D1 migration

## Safety boundary

This is an isolated migration candidate. It does not deploy, change DNS, access Render billing, alter the Render service, or read/copy the Render persistent disk. Keep the existing Render service and disk intact until its records have been recovered or a documented decision is made that they are no longer needed.

The migration is deliberately separate from the Supabase authentication application. It does not change Supabase, auth routes, or tenant data.

## Architecture

- Cloudflare Pages serves the existing static landing page and scorecard.
- `functions/api/[[path]].js` implements the existing API paths.
- D1 stores leads, orders, subscriptions, and processed Stripe webhook IDs.
- Migration `0004_webhook_atomicity.sql` adds an atomic webhook claim state and Stripe event ordering fields for subscription updates.
- Stripe Checkout remains hosted by Stripe. Stripe webhook signatures are verified with Web Crypto.
- Resend continues to deliver scorecards and course-access emails.
- Secrets are configured in the Cloudflare dashboard; never commit secret values.

## Local build

Requires Node.js 20+.

```sh
npm ci
npm run build
```

The output is `dist/`. Pages Functions remain in the repository-level `functions/` directory.

## Local Pages + D1 preview (no Cloudflare account or production database required)

The repository includes a separate `wrangler.local.jsonc` using a reserved local-only placeholder database ID. It is intentionally distinct from `wrangler.jsonc`; do not deploy with the local config.

```sh
npm run build
npm run db:migrate:local
npm run dev:pages
```

Wrangler runs Pages Functions with a local D1 database and local state. The local database is separate from Cloudflare Preview/Production. Do not add `--remote` to local migration commands. To reset local test data, remove the local Wrangler state directory only after stopping the local server.

The commands use `npx wrangler`; the first run may download Wrangler. If the local database binding fails to initialize, inspect the Wrangler version and config before changing the production configuration.

## D1 setup (manual, not performed)

Create a D1 database named `hyperfya-funnel` in the intended Cloudflare account. Apply:

```sh
npx wrangler d1 migrations apply hyperfya-funnel --remote
```

Replace the placeholder `database_id` in `wrangler.jsonc` with the ID returned by Cloudflare. Do not run the command until the account and database target have been confirmed.

## Required Pages secrets and variables

Configure both Preview and Production deliberately:

- `BASE_URL`: public HTTPS origin for the deployed environment.
- `STRIPE_SECRET_KEY`: Stripe secret key (use a test key in Preview).
- `STRIPE_WEBHOOK_SECRET`: signing secret for the matching environment's webhook endpoint.
- `STRIPE_PRICE_ID`: one-time Bootcamp Price ID.
- `STRIPE_SUBSCRIPTION_PRICE_ID`: recurring Hyperfya service Price ID.
- `COURSE_ACCESS_SECRET`: random secret with at least 32 UTF-8 bytes.
- `RESEND_API_KEY`: Resend API key.
- `FROM_EMAIL`: verified sender address.

Do not put secrets in `wrangler.jsonc`, source files, GitHub Actions logs, or commits. Bind the D1 database as `HYPERFYA_DB`.

## Stripe webhook

Configure the Stripe endpoint as `https://<preview-or-production-host>/api/stripe/webhook`. Subscribe to:

- `checkout.session.completed`
- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`
- `invoice.paid`
- `invoice.payment_failed`

Use a separate test webhook secret in Preview and a live webhook secret only in Production.

## Verification gates before any production cutover

1. Build and test the static output.
2. Run Pages locally with a local D1 database and apply the migration.
3. Verify health, lead validation, UTF-8 byte-based request limits, consent enforcement, idempotent lead delivery, unsubscribe, payment checkout, subscription checkout, Stripe signature rejection/acceptance, concurrent duplicate webhook handling, failed-email retry with the same Resend idempotency key and identical course link, expired and session-mismatched course tokens, out-of-order subscription events, order access, and subscription updates.
4. Confirm D1 data is durable and inspect the deployed Preview environment.
5. Verify Render data recovery separately. Never assume Git contains lead or order records.
6. Obtain explicit approval before connecting the production domain, changing DNS, or moving live Stripe webhooks.

## Known implementation boundaries

- This migration does not import Render's JSON store. No data export has been verified.
- The Pages configuration contains a placeholder D1 database ID and is not deploy-ready.
- The webhook event claim, order/subscription changes, and processed marker are now grouped into one D1 batch. Duplicate deliveries cannot reapply those database changes; course-access email retries reuse the same Resend idempotency key and deterministic token.
- Subscription state updates compare Stripe event creation timestamps so an older event cannot overwrite a newer subscription snapshot.
- Course-access links now carry a 30-day HMAC token bound to the exact Stripe Checkout Session and customer email. The access endpoint checks the matching order row rather than granting access based on any purchase associated with the email. Preview course links issued before this change are not compatible.
- These protections are source-level changes and automated-test targets; they have not yet been validated against a live preview D1 database or Stripe endpoint.
- A successful source build is not proof that a Pages deployment, D1 binding, Stripe webhook, or Resend sender is configured.
- Do not merge or deploy until the verification gates pass.
