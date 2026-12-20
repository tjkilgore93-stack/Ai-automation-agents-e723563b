## Hyperfya development layout

Use Node 24.24.0 for local verification. Run commands from the repository root.

| Location | Purpose | Local verification |
| --- | --- | --- |
| apps/landing | Public funnel assets for the root server and Pages | npm run build |
| apps/auth | Next.js and Vinext Auth preview with its own lockfile | npm --prefix apps/auth ci, then npm --prefix apps/auth run test:all |
| apps/business-os | Private Sites preview requiring trusted identity and DB bindings | bash apps/business-os/scripts/verify.sh |
| workers/api | Local adapter to the existing Pages Functions API | npm test |
| workers/ai | Inactive local placeholder returning HTTP 503 for readiness | npm test |
| packages/shared and packages/security | Lead qualification and Node unsubscribe confirmation | npm test |
| rebuild/funnel-v1 | Separate PostgreSQL candidate | See its own README |

Run npm ci, npm run validate:release, npm test and npm run build at the root.
Root server.js, functions/, migrations/ and both root Wrangler files remain in place.
Only the six approved landing assets enter dist/. Keep Cloudflare Pages rooted at the
repository root. The auth-app registry ID is unchanged. External builds previously
rooted at auth-app need review for apps/auth before any push. Older migration
documents and archived templates describe the previous paths.

The local Worker configurations have no live bindings. Do not publish them.
The Business OS preview is not a standalone public Worker. The unused Azure
template and root LangSmith deployment example are preserved in docs/retired/.
Verify external build triggers, identity controls and provider settings before release.

# Hyperfya Funnel — Cloudflare Pages Candidate

Cloudflare Pages static funnel and Pages Functions migration candidate for Hyperfya. Preview deployment remains blocked until the isolated D1 binding and provider configuration are verified.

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
- The Cloudflare Pages migration uses Pages Functions and D1 for lead, order, subscription, and webhook state. The legacy Render service and its persistent disk remain preserved and untouched until data recovery and cutover are verified.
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

It does **not** automatically deploy a preview, run D1 migrations, access customer data, read secret values, change DNS, or deploy to production. The manual Cloudflare Pages workflow is a separate preview-only action; it requires Cloudflare credentials and a verified isolated preview target. Production deployment and migrations remain disabled in the registry.

## Cloudflare Pages deployment

The separate **Deploy Cloudflare Pages Preview** workflow is manually dispatched from the reviewed `main` branch. It validates the release registry, runs tests, builds static assets, and deploys to the `hyperfya-funnel-preview` project on a commit-specific preview branch. It deliberately does not apply D1 migrations. Deployment remains blocked operationally until the placeholder D1 ID is replaced with a verified isolated preview database and required bindings/secrets are configured. Keep runtime secrets such as Stripe and Resend credentials in Cloudflare's secret store, not in GitHub or this repository.

## Browser form handling

The landing script `apps/landing/app.js` attaches submit handlers only when the corresponding form element exists on the page. This allows the same client script to support pages with different optional forms without failing during initialization. When changing a form, keep its HTML `id` and the matching selector in `app.js` aligned. The Node test suite, including release-registry safety and email-validation regression coverage, is run with `npm test`.

## Hyperfy product architecture (planned)

The repository also contains a Hyperfy landing page and a Supabase/Next.js auth app. A single repository with separate apps is the current proposed direction, but the migration is **not complete**. See [the engineering handbook](docs/ENGINEERING_HANDBOOK.md), [the multi-app migration plan](docs/MULTI_APP_MIGRATION.md), and [SKILLS.md](SKILLS.md) for current state, conventions, and staged steps. The root funnel's Pages Functions migration is being validated separately from the auth app; do not point it at the auth Worker or modify the protected Ingestion Engine.

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE).
