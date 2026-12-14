# Northflank staging deployment

This configuration targets a **new isolated staging deployment only**. It does not authorize production resources, production migrations, DNS changes, or live Stripe credentials. Preserve the legacy Render service and disk.

## Service

- Repository: `tjkilgore93-stack/Ai-automation-agents-e723563b`
- Branch: `feat/northflank-staging-deploy-prep` for review; use `main` only after the PR is reviewed and merged.
- Service root directory: `rebuild/funnel-v1`
- Dockerfile: `Dockerfile`
- Container port: `8787` (the server binds to `0.0.0.0`)
- Health check: `GET /api/health` (requires PostgreSQL connectivity)
- Web process: `npm start`
- Outbox worker: separate worker process using `npm run worker:outbox`
- Migration dry-run: `npm run db:migrate:dry-run` (read-only)
- Migration job: `npm run db:migrate`

## Staging environment

Use a new PostgreSQL staging addon/database and a distinct Northflank Secret Group. Set:

- `NODE_ENV=production`
- `PORT=8787` (or the port assigned by the platform)
- `DATABASE_URL` to the staging addon connection string
- `PUBLIC_BASE_URL` to the HTTPS staging service URL
- `STRIPE_SECRET_KEY` to a Stripe test-mode key
- `STRIPE_WEBHOOK_SECRET` to the test webhook signing secret
- `STRIPE_PAYMENT_PRICE_ID` and `STRIPE_SUBSCRIPTION_PRICE_ID` to test-mode Price IDs
- `ACCESS_TOKEN_SECRET` to at least 32 cryptographically random bytes
- `RESEND_API_KEY` to a sandbox/test key
- `FROM_EMAIL` to a verified preview sender

Do not use live Stripe keys or production database credentials in staging. Never commit secrets or place them in `northflank.yaml`.

## Database migration job

The migration runner applies the seven numbered SQL files in lexical order. It uses a PostgreSQL advisory lock, a `schema_migrations` ledger, and SHA-256 checksums. Repeated runs skip already-applied migrations; modifying an applied migration fails closed. Run it only against the isolated staging database during preflight. Do not use this job against production until a separate reviewed migration and backup/restore plan is approved.

## Stripe webhook

Register the staging HTTPS endpoint:

`https://<staging-service-domain>/api/stripe/webhook`

Subscribe to the event types listed in `DEPLOYMENT.md`. Use only the matching Stripe test-mode signing secret in the staging Secret Group. The application reads the raw request body before signature verification and JSON parsing.

## Release gate

Before creating billable resources, print and obtain founder approval for the exact Northflank compute plan, addon tier/storage, replica counts, worker/job sizing, region, and estimated monthly cost. Verify the GitHub App has read access to this repository and branch. Run the preflight build, health, migration dry-run on an isolated staging database, Stripe test event, webhook replay, outbox, and backup/restore checks. Production remains blocked until staging acceptance, security review, rollback readiness, and explicit founder approval are recorded.
