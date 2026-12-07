# Hyperfya Auth (Next.js App Router)

This is a separate Next.js 16 App Router app alongside the existing Node.js funnel. The root application is intentionally unchanged.

## Requirements

- Node.js 22 or newer
- Supabase project `yxrspvibmnfgnytijedd`

## Run locally

```bash
cd auth-app
cp .env.example .env.local
# Fill NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY from the Supabase project's publishable API keys.
npm install
npm run dev
```

Open http://localhost:3000. Routes: `/login`, `/signup`, and authenticated `/dashboard`.

## Environment variables

- `NEXT_PUBLIC_SUPABASE_URL`: Supabase project URL (already set in the example)
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`: project publishable key (required)
- `NEXT_PUBLIC_SITE_URL`: exact public base URL, with no trailing slash; use `https://hyperfya.com` only after the auth app is deployed at the root domain. Keep `http://localhost:3000` for local development.

Never place a Supabase service-role/secret key in browser code or any `NEXT_PUBLIC_*` variable. `SUPABASE_SERVICE_ROLE_KEY`, if configured, is server-only.

## Production deployment (Cloudflare Workers)

The auth app is a separate Next.js 16 application under `auth-app/`. It must be deployed as its own Cloudflare Worker, separate from the existing `hyperfya` website Worker and root Node.js funnel.

Cloudflare currently recommends **vinext** for Next.js 16+ on Workers. vinext is in beta, so compatibility must be checked before adoption or production use.

### Compatibility and configuration gate

1. From the repository, open the `auth-app/` directory.
2. Run `npx vinext check` and review the complete compatibility report and compatibility dashboard before changing dependencies.
3. If the report is acceptable, initialize with explicit non-interactive options:

   ```bash
   npx vinext init --platform=cloudflare --name hyperfya-auth --cdn-cache=none --data-cache=none --image-optimization=none
   ```

   These cache/image choices match the current auth-app source, which has no `revalidatePath`, `revalidateTag`, `use cache`, or `next/image` usage. Reassess the options if those features are added. The non-interactive initializer requires all three cache/image options.
4. Review every generated change to `package.json`, `vite.config.ts`, `cloudflare.config.ts`, `tsconfig.json`, ESLint configuration, and `.gitignore`. vinext uses `cloudflare.config.ts`; do not add a `wrangler.jsonc` file or run `wrangler setup` (that selects the OpenNext path).
5. Ensure `.cloudflare/types` is included in the TypeScript config and `.cloudflare/**`, `.vinext/**`, and `dist/**` are ignored by ESLint. If the initializer adds `nodejs_compat` to compatibility flags, remove it; a compatibility date of `2026-08-04` or later enables Node.js compatibility by default.
6. Preserve the existing `next dev`, `next build`, and Next.js app structure while validating vinext. Do not remove the existing runtime until the Worker preview passes the auth acceptance tests.
7. Configure Cloudflare Workers Builds with **Root directory = `auth-app`**. Do not point this Worker at the repository root: the repository contains multiple applications and a separate Node.js funnel.
8. Use the distinct Worker name `hyperfya-auth`; do not reuse or overwrite the existing `hyperfya` website Worker.
9. Validate locally with `npm run dev:vinext`, `npm run build:vinext`, and `npm run start:vinext`. Test login, signup, callback, logout, founder/employee authorization, and suspended/unassigned access on the preview Worker.
10. Keep deployment preview-only on a `workers.dev` address. Do not bind a custom domain, change DNS, or run a production deploy during compatibility testing.

Cloudflare currently recommends vinext for Next.js 16+, but it remains in beta. `NEXT_PUBLIC_*` values must be present in the Cloudflare build environment because they are embedded at build time. Set preview-only values for preview builds; production values and `auth.hyperfya.com` remain behind a separate explicit approval gate.

### Production environment variables

Configure these as build-time environment variables for the preview Worker first, then use separately approved production values only after the preview app has passed validation:

- `NEXT_PUBLIC_SUPABASE_URL=https://yxrspvibmnfgnytijedd.supabase.co`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`: copy the publishable key from the Hyperfya Auth project's API settings
- `NEXT_PUBLIC_SITE_URL=https://auth.hyperfya.com` only after that exact hostname is bound to the auth Worker and HTTPS is active

Never add a Supabase service-role/secret key to this app, a browser bundle, or any `NEXT_PUBLIC_*` variable.

The existing root `hyperfya` Worker and public website must remain unchanged. Do not change DNS or bind `auth.hyperfya.com` until the domain's current DNS records, Worker preview, callback flow, and rollback plan have been reviewed.


## Root funnel deployment boundary

The repository root is **not yet a Cloudflare Workers application**. Its `server.js` starts a Node.js HTTP server and persists leads, orders, subscriptions, and processed webhook IDs through `node:fs` to `data/store.json`. The current `render.yaml` describes a Node web service with a persistent disk. The root app has no Wrangler configuration or Workers entry point.

Do not point the root directory at the `hyperfya-auth` Worker, and do not treat the existing `hyperfya` Workers build as proof that the root Node service is Workers-compatible. A deliberate root-app migration would need a separate design and acceptance review, including durable storage (for example, D1 or another supported database), Stripe webhook idempotency, email delivery, and rollback behavior. A Workers runtime must not be assumed to provide the persistent local filesystem used by the current funnel.

Until that migration is separately reviewed and approved, keep the root Node funnel and its existing data/persistence boundary unchanged. The auth app remains a separate Worker with its own preview and production gates.

## Supabase Auth URL and email settings

In the Supabase dashboard for project `yxrspvibmnfgnytijedd`, open **Authentication → URL Configuration**:

- Set **Site URL** to the exact deployed auth app origin (for example, `https://hyperfya.com` if the root domain is assigned to this app).
- Add `http://localhost:3000/auth/confirm` to the allowed redirect URLs for local testing.
- Add the exact production callback URL, for example `https://hyperfya.com/auth/confirm` (or `https://auth.hyperfya.com/auth/confirm` if using the subdomain).

The callback route expects a `token_hash` and an allowed `type` query parameter. In **Authentication → Email Templates → Confirm signup**, configure the confirmation link to use the token-hash callback:

```html
<a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email">Confirm your email</a>
```

Keep email confirmation enabled. Verify the template and redirect allowlist match the actual production origin exactly; do not enable broad wildcard production redirects.

## Auth and data security

- Cookie-based sessions through `@supabase/ssr`.
- Next.js `proxy.ts` refreshes sessions; `getClaims()` validates identity. Protected dashboard also checks claims server-side.
- Email/password sign-up and sign-in; email confirmation is exchanged in `/auth/confirm`; logout is a server action.
- Redirect destinations are restricted to relative same-origin paths.
- Profile rows are protected by RLS policies that bind each row to `auth.uid()`, including both `USING` and `WITH CHECK` for updates.
- Workspace creation uses a server-only Supabase service-role client after checking the signed-in user's current active `founder` role. The secret is read only from `SUPABASE_SERVICE_ROLE_KEY` in server runtime code; it must never use a `NEXT_PUBLIC_*` name or enter browser bundles.
- The database provisioning RPC is executable only by `service_role`; it atomically creates the workspace and its initial `owner` membership. No browser-facing role or user ID is trusted for authorization.
- The service-role environment variable is optional for local auth-only development and must be configured as a server secret before founder workspace provisioning is enabled.

The `profiles` table and row-level-security policies have been applied to project `yxrspvibmnfgnytijedd`. The SQL migration is included in `supabase/migrations/` for source control.

## Launch checklist

1. Complete the compatibility review and a preview-only Cloudflare Worker build from the `auth-app/` root directory using the distinct Worker name `hyperfya-auth`.
2. Configure preview-only `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and `NEXT_PUBLIC_SITE_URL`; add `SUPABASE_SERVICE_ROLE_KEY` only as a server secret if founder provisioning is being tested.
3. Configure the Supabase preview callback URL and confirmation email template for the exact preview origin. Do not broaden production redirect allowlists.
4. Run `npm run test:all`, `npm run typecheck`, and `npm run build`; run the PostgreSQL/pgTAP suite in an isolated Supabase-compatible environment.
5. Test signup, confirmation email delivery, callback, login, logout, profile update, founder bootstrap, workspace creation, tenant switching, suspended access, and cross-tenant denial with separate disposable accounts.
6. Verify rollback and backup/restore procedures. Keep the preview on its `workers.dev` URL until the compatibility, security, email, and operational checks pass.
7. Production environment variables, the `auth.hyperfya.com` custom domain, DNS changes, production migrations, and production deployment each require a separate explicit approval.

The repository editing connection cannot itself configure Cloudflare or Supabase dashboard settings, deliver test email, bind DNS, or verify a live preview Worker. Those steps require access to the respective services and must be verified in their dashboards.


## Tenant workspace foundation (draft implementation)

### First-founder bootstrap

The first founder role is not self-assigned during signup. After the founder has completed email-confirmed signup, a trusted project operator must review and manually run `supabase/operations/bootstrap-founder.sql` in the intended Hyperfya Auth project after replacing its email placeholder. The script refuses to run if an active founder already exists or the matching auth user is missing. It is an operational seed, not a migration, and has not been executed. Do not put the founder's email into source control.

The tenant workspace foundation is being developed in draft PR #53 and is not applied to any Supabase project.

- A workspace has a unique normalized slug and active/suspended status.
- Membership roles are `owner`, `employee`, and `customer`; only active memberships in active workspaces authorize workspace visibility.
- Authenticated users receive read-only SELECT grants. RLS limits workspace rows to active members and membership rows to the signed-in user.
- The dashboard resolves the current user's memberships server-side. A workspace query parameter selects from that authorized list; it does not grant access.
- Workspace creation is exposed only to a signed-in user whose current database-backed global role is active `founder`.
- The action calls a server-only service-role client. The database RPC independently checks the caller's supplied user ID against an active founder row in `workspace_roles`, then creates the workspace and initial `owner` membership in one transaction.
- The RPC is executable only by `service_role`. The service-role key must be configured as a server secret and must never be exposed to the browser.
- A service-role-only membership lifecycle RPC supports owner-authorized suspension/reactivation, locks the parent workspace to serialize owner changes, protects the last active owner, and appends an audit event in the same transaction. No browser-facing membership management action or roster UI is exposed yet.
- Employee/customer invitations and onboarding are not implemented; those require workspace-bound single-use tokens, email delivery, rate limiting, enumeration resistance, and acceptance tests.

Before enabling this feature, apply the reviewed migrations only to a disposable Supabase environment, run the pgTAP suite, and verify founder/non-founder provisioning behavior. Production migration and deployment remain separate approval gates.

## Workspace analytics access (implementation status)

The existing dashboard has role-scoped entry points:

- Founder/Owner: `/dashboard/analytics`
- Employee: `/dashboard/my-performance`

The server verifies the Supabase session with `auth.getClaims()` and derives identity only from the verified `sub` claim. It then reads the current role and active/suspended status from `public.workspace_roles` on every dashboard request. JWT role claims and user-editable metadata are not used for authorization. The database migration grants authenticated users SELECT access to their own role row only; users cannot insert, update, or delete role assignments.

**Migration and provisioning are not yet applied.** The SQL file `supabase/migrations/202612010001_create_workspace_roles.sql` is committed for review, but it has not been run against Supabase. Once reviewed and applied in the intended environment, the founder role must be provisioned through trusted service-role administration. Never expose the service-role key to the browser or allow users to self-assign roles.

**Auth failures are distinguished.** Rejected/expired sessions redirect to login. Network, rate-limit, and upstream verification failures are logged and return a temporary 503 response on protected requests. Server-component failures render the dashboard temporary-error boundary.

**Metrics are not connected yet.** The existing funnel persists leads, orders, and subscriptions in its own JSON store; the auth Supabase project has no conversion, attribution, or analytics tables. The new pages intentionally display no invented figures. A separate source-of-truth and metric RLS design is required before adding real metrics or employee comparisons.

Run `npm run test:all`, `npm run typecheck`, and `npm run build` from `auth-app/`. The tenant pgTAP suite is separate and must run against an isolated Supabase-compatible PostgreSQL environment. This work changes repository code only; it does not apply the migration, assign production roles, alter production data, or deploy the app.


## Workspace invitations and owner controls

The draft tenant foundation includes an owner-only team page at `/dashboard/team` for an active workspace owner. It lists the workspace membership roster, supports membership suspension/reactivation through the trusted RPC, creates employee/customer invitations, and allows pending invitations to be revoked.

Invitation acceptance is available at `/invite/accept?token=...`. The server generates a 256-bit random token, stores only its SHA-256 hash, and emails the raw token link through Resend. Acceptance requires an authenticated account. The server uses the Supabase Auth Admin get-user-by-ID endpoint to verify the signed-in user's email and email-confirmed timestamp, then passes that verified email to the service-role RPC for matching. The RPC does not query the protected `auth.users` schema. The invited role is loaded from the database record; it is never accepted from the browser. Signup and email confirmation preserve the invitation return path.

Required server-only configuration for sending invitations:

- `SUPABASE_SERVICE_ROLE_KEY`: service-role key, never expose to browser code.
- `RESEND_API_KEY`: Resend API key.
- `RESEND_FROM_EMAIL`: sender identity from a domain verified with Resend.
- `NEXT_PUBLIC_SITE_URL`: public base URL used to construct invitation links.

Privileged service-role RPCs run as invoker with explicit server-only table grants; the two RLS predicate helpers that require SECURITY DEFINER bind access to auth.uid(). The database enforces a maximum of 20 invitation creations per owner per workspace per rolling hour. Email delivery failure triggers a best-effort transactional revocation of the pending invitation; verify the resulting status before retrying. Idempotent retries intentionally do not send a newly generated token for an existing invitation, because the original raw token is not stored and cannot be reconstructed.

The invitation migration, RPCs, and UI are still draft code until the migration is executed on disposable PostgreSQL and the full auth, email, concurrency, RLS, rate-limit, and cross-tenant acceptance suites pass. Do not configure production email credentials or apply the migration to production as part of preview validation.


## CRM lead sources and server-to-server intake

Workspace owners can open **Dashboard → Lead sources** to create an intake source. The source key is generated from 256 bits of randomness; the application stores only its SHA-256 hash and shows the raw key once. Disable a source immediately if its credential is exposed. Create a replacement source rather than re-enabling a compromised credential.

The public intake endpoint is `POST /api/public/leads`. It is intended for a trusted server-side integration, not browser JavaScript. Never embed the source key or Supabase service-role key in a website bundle, HTML form, mobile app, or `NEXT_PUBLIC_*` variable.

Example request:

```json
{
  "sourceKey": "<server-only source key>",
  "requestId": "11111111-1111-4111-8111-111111111111",
  "firstName": "Jordan",
  "email": "jordan@example.com",
  "serviceRequested": "HVAC repair",
  "message": "Air conditioner is not cooling",
  "emailServiceResponseConsent": true,
  "emailMarketingConsent": false
}
```

- The server maps the source credential to its workspace. A client-supplied workspace ID is ignored.
- `requestId` must be a stable UUID for the source submission; retries return the original lead instead of duplicating it.
- Service-response consent and marketing consent are stored separately. A request to receive a scorecard or service response is not marketing consent.
- Intake is limited to 30 requests per source and hashed client-IP bucket per minute.
- The route uses the server-only `SUPABASE_SERVICE_ROLE_KEY` to call a service-role-only database function. The key must never enter a browser bundle.
- The founder analytics page reads actual workspace CRM counts, median time to first contact, and win conversion. Attributed revenue remains unavailable until payment records are mapped and reconciled; the dashboard does not substitute estimates.

This intake route does not silently modify or replace the repository-root Node.js funnel, its JSON persistence, Resend scorecard delivery, or Stripe billing/webhooks. A separate, opt-in server-side adapter is required to forward existing funnel records.
