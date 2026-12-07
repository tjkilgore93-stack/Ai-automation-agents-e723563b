# Hyperfya automation scheduler

This is a separate Cloudflare Worker that wakes the authenticated internal automation endpoint once per minute. It does not access Supabase directly and does not expose a public HTTP API.

## Runtime behavior

- Cron: every minute (UTC).
- Batch size: five jobs per invocation, configurable from 1 to 10.
- Endpoint: `https://auth.hyperfya.com/api/internal/automation/run`.
- Authentication: `HYPERFYA_AUTOMATION_WORKER_SECRET`, a random secret of at least 32 characters. The same value must be configured as a server-side secret on the auth app and on this scheduler Worker.
- The endpoint claims jobs through the database lease/RPC layer. Concurrent or overlapping invocations therefore rely on the existing database claim/lease protections.
- Follow-up and response drafts are not sent automatically. Only messages explicitly approved by a workspace owner are eligible for delivery.
- AI qualification remains disabled by default and requires explicit `ai_processing` consent plus an owner-enabled workflow and server-side `OPENAI_API_KEY`.

## Deploy only after final approval

1. Confirm `HYPERFYA_AUTOMATION_WORKER_URL` in `wrangler.jsonc` points to the deployed auth app's internal automation route.
2. Configure the same random secret in the auth app's server environment.
3. From the repository root, set the scheduler Worker secret:

   `npx wrangler secret put HYPERFYA_AUTOMATION_WORKER_SECRET --config automation-cron/wrangler.jsonc`

4. Deploy the scheduler:

   `npx wrangler deploy --config automation-cron/wrangler.jsonc`

No secret value is committed. This PR only prepares the Worker and tests; it does not deploy or activate the cron trigger.
