# Cloudflare Pages / D1 local migration validation

This branch is a local-preview implementation only. It does not configure a remote D1 database, deploy Pages, change DNS, alter Render, or touch Supabase.

## Preconditions

- Use Node.js 22.5 or newer (the migration contract tests use the built-in `node:sqlite` module).
- Install dependencies from the existing lockfile with `npm ci`.
- Confirm Wrangler is using `wrangler.local.jsonc`, not the preview/production configuration.
- Keep the local backup outside `.wrangler/`.

## Local snapshot and migration

```sh
mkdir -p backups
npx wrangler d1 export hyperfya-funnel --local --config wrangler.local.jsonc --output=./backups/local_d1_pre_0002.sql
npm run db:migrate:local
```

The configured `db:migrate:local` script applies the migrations with Wrangler's `--local` flag and the local configuration.

## Verification

Run the repository test suite:

```sh
npm test
```

Inspect malformed historical timestamp fallbacks:

```sh
npx wrangler d1 execute hyperfya-funnel --local --config wrangler.local.jsonc --command "SELECT COUNT(*) AS fallback_row_count FROM processed_webhook_events WHERE timestamp_fallback_used = 1"
```

A nonzero fallback count requires review of the corresponding historical records before any future migration decision.

## Rollback

If local validation fails:

1. Stop the local Pages process.
2. Preserve `backups/local_d1_pre_0002.sql`; it must remain outside `.wrangler/`.
3. Remove only the local D1 state directory: `.wrangler/state/v3/d1`.
4. Re-import the snapshot:

```sh
npx wrangler d1 execute hyperfya-funnel --local --config wrangler.local.jsonc --file=./backups/local_d1_pre_0002.sql
```

5. Compare the restored `sqlite_master` table/index definitions and row counts for `leads`, `orders`, `subscriptions`, and `processed_webhook_events` with the captured baseline.

Do not use `--remote`, the preview/production Wrangler configuration, or any deployment command as part of this procedure.

## Runtime guarantees and limits

- Webhook claims use a UUID fencing token and a 300-second lease.
- Business-table writes are conditional on the current claim token.
- A stale worker cannot complete or release a newer worker's lease.
- Resend sends retain the deterministic `course-access/<checkout-session-id>` idempotency key. Provider-side deduplication is still bounded by the provider's documented retention window; this is not a distributed exactly-once guarantee.
- A duplicate delivery that encounters an active lease returns HTTP 503 so Stripe can retry rather than acknowledging unfinished work.
- Subscription lifecycle and invoice status use independent event watermarks. Invoice events never change subscription lifecycle status; canceled subscriptions reject invoice status updates.
