# Hyperfya Cloudflare Pages + D1 migration

## Safety boundary

This is an isolated migration candidate. It does not deploy, change DNS, access Render billing, alter the Render service, or read/copy the Render persistent disk. Keep the existing Render service and disk intact until its records have been recovered or a documented decision is made that they are no longer needed.

The migration is deliberately separate from the Supabase authentication application. It does not change Supabase, auth routes, or tenant data.

## Architecture

- Cloudflare Pages serves the existing static landing page and scorecard.
- `functions/api/[[path]].js` implements the existing API paths.
- D1 stores leads, orders, subscriptions, and processed Stripe webhook IDs.
- Stripe Checkout remains hosted by Stripe. Stripe webhook signatures are verified with Web Crypto.
- Resend continues to deliver scorecards and course-access emails.
- Secrets are configured in the Cloudflare dashboard; never commit secret values.

## Local build

Requires Node.js 22 or newer, matching the root package engine and CI configuration.

```sh
npm ci
npm run build
npm test
```

The output is `dist/`. Pages Functions remain in the repository-level `functions/` directory.

## Local Pages + D1 preview (no Cloudflare account or production database required)

The repository includes a separate `wrangler.local.jsonc` using a reserved local-only placeholder database ID. It is intentionally distinct from `wrangler.jsonc`; do not deploy with the local config.

The root npm scripts invoke Wrangler **4.171.1** explicitly, so local preview and migration commands do not silently float to whichever Wrangler version is newest.

```sh
npm run build
npm run db:migrate:local
npm run dev:pages
```

Wrangler runs Pages Functions with a local D1 database and local state. The local database is separate from Cloudflare Preview/Production. Do not add `--remote` to local migration commands. To reset local test data, remove the local Wrangler state directory only after stopping the local server.

## D1 environment separation (manual setup, not performed)

The root `wrangler.jsonc` uses the top-level D1 binding for Production and an explicit `env.preview.d1_databases` override for Pages Preview:

- Production database name: `hyperfya-funnel`; its ID remains a placeholder until verified.
- Preview database name: `hyperfya-funnel-preview`; its ID remains a separate placeholder until verified.

Pages Wrangler configuration uses environment-specific overrides for Preview and Production. Do not use the Workers-only `preview_database_id` field as a substitute for the Pages `env.preview` override. Both environments expose the same `HYPERFYA_DB` binding and use the tracked `./migrations` directory.

Replace each placeholder only after the corresponding database has been created and its ID verified in the intended Cloudflare account. The migration file is tracked in source control, but no remote D1 database has been created or migrated by this change. Do not run a remote migration until the target account, database name, and ID have been independently confirmed.

For an intentional remote migration, first verify the target and then run the explicit command for the selected environment. The following commands are examples for Production and are documentation only; they have not been run:

```sh
npx --yes wrangler@4.171.1 d1 migrations list hyperfya-funnel --remote --config wrangler.jsonc
npx --yes wrangler@4.171.1 d1 migrations apply hyperfya-funnel --remote --config wrangler.jsonc
```

Preview migrations must target the separate Preview database ID. Verify the CLI environment selection and target before running any remote migration; never use the Production command for Preview.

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

1. Install dependencies with `npm ci`.
2. Build and test the static output with `npm run build` and `npm test`.
3. Run Pages locally with a local D1 database and apply the migration.
4. Verify health, lead validation, consent enforcement, idempotent lead delivery, unsubscribe, payment checkout, subscription checkout, Stripe signature rejection/acceptance, duplicate webhook handling, order access, and subscription updates.
5. Confirm D1 data is durable and inspect the deployed Preview environment.
6. Verify Render data recovery separately. Never assume Git contains lead or order records.
7. Obtain explicit approval before connecting the production domain, changing DNS, or moving live Stripe webhooks.

## Known implementation boundaries

- This migration does not import Render's JSON store. No data export has been verified.
- The root Wrangler configuration remains intentionally non-deployable until both D1 placeholders are replaced with independently verified IDs.
- A successful source build is not proof that a Pages deployment, D1 binding, Stripe webhook, or Resend sender is configured.
- Do not merge or deploy until the verification gates pass.
