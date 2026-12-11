# AI Agent Automation Funnel

Self-hosted Node.js funnel for the AI Agent Automation Bootcamp.

## Requirements

- Node.js 22 or newer
- npm

## Install

```bash
npm install
```

## Environment variables

Copy `.env.example` to `.env` and set the values you need:

- `PORT` — optional HTTP port; defaults to `3000`
- `BASE_URL` — local development defaults to `http://localhost:<PORT>`; production lead emails require an explicitly configured public HTTPS origin
- `COURSE_ACCESS_SECRET` — required for stable course and unsubscribe tokens outside local development
- `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `STRIPE_WEBHOOK_SECRET` — required for live one-time Bootcamp checkout and webhook verification
- `STRIPE_SUBSCRIPTION_PRICE_ID` — required for the separate recurring Hyperfya service checkout; create a recurring Price in Stripe and set its Price ID here
- `RESEND_API_KEY`, `FROM_EMAIL` — required to send lead and course-access emails

Never commit `.env` or production credentials. Use the deployment platform’s secret store for deployed environments.

## Run and test

```bash
npm start
npm test
```

## Current behavior

- `/api/checkout` remains the one-time Bootcamp purchase flow and uses `STRIPE_PRICE_ID`.
- `/api/subscription/checkout` creates a recurring Stripe Checkout session using `STRIPE_SUBSCRIPTION_PRICE_ID`; it fails closed with HTTP 503 until configured and never returns a demo payment URL.
- Configure the Stripe webhook endpoint at `/api/stripe/webhook` for `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, and `invoice.payment_failed`.
- Subscription records are currently written to the root funnel's JSON store on its configured persistent disk. This is a first billing-integration step, not yet a Supabase user-entitlement system or a multi-instance billing database.
- The legacy `/api/leads` endpoint sends the public HVAC Call-Handling Scorecard link. Production email delivery fails closed unless `BASE_URL` is a valid public HTTPS origin.
- The isolated `/api/lead-agent/intake` endpoint stores structured lead context and a deterministic, explainable qualification result. It does not call an AI provider or send messages, and every result requires human approval. See [the Lead Conversion Agent MVP notes](docs/LEAD_CONVERSION_AGENT_MVP.md).
- Resend requests use an 8-second timeout, provider diagnostics, and a stable per-lead idempotency key to prevent duplicate scorecards after retries. Delivery state is stored with the lead record; unresolved sends are not blindly retried beyond Resend's 24-hour idempotency window.
- When Resend is not configured, the lead is retained but the API returns HTTP 503 instead of claiming an email was sent.

## GitHub Actions

- Node.js CI installs dependencies and runs the Node test suite on supported Node versions (22, 24, and 26).
- GitHub JavaScript actions use the Node.js 24-compatible major releases.
- The release workflow runs verification and attempts `npm publish` only when the package is not marked `private`. Private repositories therefore verify successfully without publishing to npm.

## Hyperfya preview release controller

Run **Hyperfya Preview Release Controller** manually from the Actions tab or let it run on a matching pull request targeting `main`. It is intentionally build-and-evidence only:

- validates `release/registry.json` and the fail-closed safety rules;
- installs from the root npm lockfile, runs root tests, and builds static landing assets;
- checks Auth app prerequisites without installing dependencies when its lockfile is absent;
- uploads the static build and a release manifest tied to the exact source commit.

It does **not** deploy a preview, run D1 migrations, access customer data, read secret values, resume Render, change DNS, or deploy to production. Auth and Pages targets remain blocked until their documented prerequisites are resolved. Production deployment and migrations are disabled in the registry.

## Cloudflare Pages deployment

The separate **Deploy Cloudflare Pages** workflow downloads the Pages configuration and deploys the `hyperfya-funnel-preview` project. Remote D1 migrations are intentionally excluded from that workflow and must be handled as a separate, explicitly reviewed operation. The Wrangler config still contains a placeholder D1 database ID, and the preview database identity, schema, admin secret, and Cloudflare Access path coverage must be verified before deployment. It is **not** called by the Hyperfya Preview Release Controller. Keep runtime secrets such as Stripe, Resend, and `HYPERFYA_ADMIN_TOKEN` in provider secret stores, not in GitHub or this repository.

## Browser form handling

The root `app.js` attaches submit handlers only when the corresponding form element exists on the page. This allows the same client script to support pages with different optional forms without failing during initialization. When changing a form, keep its HTML `id` and the matching selector in `app.js` aligned. The Node test suite, including release-registry safety and email-validation regression coverage, is run with `npm test`.

## Hyperfy product architecture (planned)

The repository also contains a Hyperfy landing page and a Supabase/Next.js auth app. A single repository with separate apps is the current proposed direction, but the migration is **not complete**. See [the engineering handbook](docs/ENGINEERING_HANDBOOK.md), [the multi-app migration plan](docs/MULTI_APP_MIGRATION.md), and [SKILLS.md](SKILLS.md) for current state, conventions, and staged steps. The existing root Node.js funnel remains in place during the migration; do not replace its root scripts or deployment configuration as part of the app move.

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE).

## HVAC lead-response revenue MVP

The first commercial wedge is a founder-led HVAC lead-response pilot. The public page is `/hvac.html`; the private founder inbox is `/leads.html`.

- The intake captures a contact, company, service area, problem, desired outcome, timeline, and requested next step.
- Qualification is deterministic and explainable. It does not call an AI provider.
- The founder inbox supports a simple pipeline (new, contacted, qualified, booked, won, lost), internal notes, proposed quote value, and settled cash collected.
- Quoted value and cash collected are separate fields. Record cash only after funds have settled.
- The inbox does not send customer messages, book appointments, create payment sessions, or activate automations.

### Preview configuration

1. Apply `migrations/0005_lead_agent_sales_pipeline.sql` to the isolated preview D1 database after the existing lead-intake migrations.
2. Configure `HYPERFYA_ADMIN_TOKEN` as a Cloudflare Pages environment secret. Generate a random value of at least 32 bytes (for example, `openssl rand -hex 32`). Do not commit the value or place it in `wrangler.jsonc`.
3. Keep the owner inbox behind the existing Cloudflare Access policy as an additional layer. The API independently requires the bearer token.
4. Build and test the Pages output before any preview or production release.

This is a single-founder sales inbox, not the multi-tenant customer CRM. It is a reviewable MVP and is not approved for production release until the D1 migration, token configuration, independent security review, and automated tests have been verified. The existing Render service, persistent disk, production D1, Stripe settings, DNS, and customer records are not changed by this code branch.
