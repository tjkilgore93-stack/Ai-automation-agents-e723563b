# Hyperfya Cloudflare Pages + D1 migration

## Safety boundary

This is an isolated migration candidate. It does not deploy, change DNS, access Render billing, alter the Render service, or read/copy the Render persistent disk. Keep the existing Render service and disk intact until its records have been recovered or a documented decision is made that they are no longer needed.

The migration is deliberately separate from the Supabase authentication application. It does not change Supabase, auth routes, or tenant data.

## Architecture

- Cloudflare Pages serves the existing static landing page and scorecard.
- `functions/api/[[path]].js` implements the existing API paths.
- D1 stores leads, orders, subscriptions, and processed Stripe webhook IDs. Stripe webhook processing uses atomic event claims, retryable processing leases, and event timestamps to avoid duplicate concurrent effects and stale subscription updates.
- Stripe Checkout remains hosted by Stripe. Stripe webhook signatures are verified with Web Crypto.
- Resend continues to deliver scorecards and course-access emails.
- Secrets are configured in the Cloudflare dashboard; never commit secret values.

## Local build

Requires Node.js 22 or newer, matching the repository engine requirement.

```sh
npm ci
npm run build
```

The output is `dist/`. Pages Functions remain in the repository-level `functions/` directory.

## Local Pages + D1 preview (no Cloudflare account or production database required)

The repository includes a separate `wrangler.local.jsonc` using a reserved local-only placeholder database ID. It is intentionally distinct from the remote Preview configuration; do not deploy with the local config. The remote Wrangler config places the D1 binding under `env.preview.d1_databases`; it has no top-level D1 binding and no Production D1 binding. This prevents the Preview database from being inherited by Production. Local commands use only `wrangler.local.jsonc`.

```sh
npm run build
npm run db:migrate:local
npm run dev:pages
```

The local launcher rebuilds the site and stages a temporary copy with the local config named `wrangler.jsonc`. Restart it after editing files. It binds to loopback and uses the repository’s local Wrangler state. Check that GET `/health` returns JSON matching `/api/health`. The flags indicate whether bindings exist, without testing external services.

Wrangler runs Pages Functions with a local D1 database and local state. The local database is separate from Cloudflare Preview/Production. Wrangler applies the tracked migrations in order, including `0002_webhook_claims.sql` for atomic webhook processing and out-of-order event protection. Do not add `--remote` to local migration commands. To reset local test data, remove the local Wrangler state directory only after stopping the local server.

The local Pages and D1 commands invoke Wrangler `4.171.1` explicitly for reproducible behavior. The first run may download that pinned CLI version. If the local database binding fails to initialize, inspect the Wrangler version and config before changing the remote Preview configuration.

There is intentionally no generic `npm run deploy` shortcut: deployment must go through the separately guarded, manually dispatched Preview workflow, which checks the release registry and Cloudflare credentials. Do not bypass those gates with a direct Wrangler deployment command.

## Checking the manual preview before release

Run `npm run validate:release` to check the registry structure. Then run `node scripts/check-pages-preview.mjs` to check the combined release. The second command exits with an error while either application lacks approval. The root Functions directory adds the API and health check to the static files, so both `landing-pages` and `root-funnel` must be approved for the same preview project. Changes to the reviewed database ID require separate review.

This check covers the manual GitHub workflow targeting the `hyperfya` Pages project. Its Git integration uses separate branch controls. Only `preview/hyperfya-landing` is selected for automatic previews. Do not push to that branch without deployment approval. Before any push, verify external build settings and owner-only access. The repository-root Vercel rule only covers `refactor/hyperfya-layout` for projects that read that file.

## Preview D1 binding and pending schema checks

The supplied Cloudflare configuration identifies the isolated Preview database as
`hyperfya-funnel-preview` with ID
`997e7344-50c6-4919-948a-00a97b655015`. The Pages Functions binding name is
`HYPERFYA_DB`, matching the application code. The binding is scoped to
`env.preview.d1_databases` only. There is deliberately no top-level or
`env.production` D1 binding in this migration; Production must not inherit the
Preview database.

The dashboard confirmed the ID and Preview binding on December 20, 2026. Production had no bindings. The binding takes effect on the next deployment. Schema and runtime access remain unverified. No
remote migration command is authorized or included here. Before any migration,
verify the database identity in the Cloudflare account, inspect the complete
migration set, confirm the Preview-only binding, and obtain explicit approval.
Never use this Preview database as the Production database.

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
3. Verify health, lead validation, consent enforcement, idempotent lead delivery, unsubscribe, payment checkout, subscription checkout, Stripe signature rejection/acceptance, duplicate webhook handling, order access, and subscription updates.
4. Confirm D1 data is durable and inspect the deployed Preview environment.
5. Verify Render data recovery separately. Never assume Git contains lead or order records.
6. Obtain explicit approval before connecting the production domain, changing DNS, or moving live Stripe webhooks.

## Known implementation boundaries

- This migration does not import Render's JSON store. No data export has been verified.
- The supplied Preview D1 ID is recorded but has not been independently verified against the intended Cloudflare account; Preview deployment remains disabled until verification and acceptance tests.
- A successful source build is not proof that a Pages deployment, D1 binding, Stripe webhook, or Resend sender is configured.
- Do not merge or deploy until the verification gates pass.
