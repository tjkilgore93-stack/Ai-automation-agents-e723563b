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

Never add a Supabase service-role/secret key to this app or any `NEXT_PUBLIC_*` variable.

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

The repository root now contains a Cloudflare Pages + Pages Functions migration candidate, configured through `wrangler.jsonc`. The root static assets are built into `dist/`; API routes live under `functions/api/` and use a D1 binding. This is separate from the `auth-app/` Worker candidate.

Do not point the root directory at the `hyperfya-auth` Worker, and do not treat the existing `hyperfya` Workers build as proof that the root Node service is Workers-compatible. A deliberate root-app migration would need a separate design and acceptance review, including durable storage (for example, D1 or another supported database), Stripe webhook idempotency, email delivery, and rollback behavior. A Workers runtime must not be assumed to provide the persistent local filesystem used by the current funnel.

The Cloudflare Pages candidate remains preview-only and blocked until a real isolated D1 database ID and provider bindings are verified. Preserve the legacy Render service and persistent disk untouched until business records have been recovered and reconciled. The auth app remains a separate Worker with its own preview and production gates.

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
- No service-role key is used by the app.

The `profiles` table and row-level-security policies have been applied to project `yxrspvibmnfgnytijedd`. The SQL migration is included in `supabase/migrations/` for source control.

## Launch checklist

1. Deploy the `auth-app/` Cloudflare Worker preview and confirm its isolated preview URL is serving this app over HTTPS.
2. Set the three Production environment variables and redeploy after changes.
3. Configure Supabase Site URL, allowed redirect URLs, and the confirmation email template as above.
4. Run `npm run typecheck` and `npm run build` locally or confirm the GitHub Actions workflow passes.
5. Test a new account end-to-end: signup, receive email, click confirmation, reach dashboard, save profile, log out, and verify a logged-out browser is redirected away from `/dashboard`.
6. Test login and logout again in production. Do not call the flow launch-ready until real email delivery and callback behavior have been confirmed.

The repository editing connection cannot itself configure DNS, create a Vercel project, set Supabase dashboard Auth URL settings, or verify live email delivery; those external steps require access to the respective dashboards.


## Workspace analytics access (implementation status)

The existing dashboard has role-scoped entry points:

- Founder/Owner: `/dashboard/analytics`
- Employee: `/dashboard/my-performance`

The server verifies the Supabase session with `auth.getClaims()` and derives identity only from the verified `sub` claim. It then reads the current role and active/suspended status from `public.workspace_roles` on every dashboard request. JWT role claims and user-editable metadata are not used for authorization. The database migration grants authenticated users SELECT access to their own role row only; users cannot insert, update, or delete role assignments.

**Migration and provisioning are not yet applied.** The SQL file `supabase/migrations/202612010001_create_workspace_roles.sql` is committed for review, but it has not been run against Supabase. Once reviewed and applied in the intended environment, the founder role must be provisioned through trusted service-role administration. Never expose the service-role key to the browser or allow users to self-assign roles.

**Auth failures are distinguished.** Rejected/expired sessions redirect to login. Network, rate-limit, and upstream verification failures are logged and return a temporary 503 response on protected requests. Server-component failures render the dashboard temporary-error boundary.

**Metrics are not connected yet.** The existing funnel persists leads, orders, and subscriptions in its own JSON store; the auth Supabase project has no conversion, attribution, or analytics tables. The new pages intentionally display no invented figures. A separate source-of-truth and metric RLS design is required before adding real metrics or employee comparisons.

Run `npm run test:workspace`, `npm run test:auth`, `npm run typecheck`, and `npm run build` from `auth-app/`. CI includes both authorization and auth-failure tests. This work changes repository code only; it does not apply the migration, assign production roles, alter production data, or deploy the app.

## Personal organization foundation

The additive migration `supabase/migrations/202612120001_create_personal_organization_foundation.sql` creates personal organizations and owner memberships, and includes an existing-user backfill. It remains unapplied until an explicit database rollout is reviewed and approved.


## Complimentary founder entitlement (review candidate)

Set the server-only `HYPERFYA_FOUNDER_USER_ID` to the separately verified UUID for the intended environment, only after approval. Leave unset in ordinary builds. The authenticated dashboard and `/api/v1/me` report a zero-price, non-expiring entitlement for that exact non-anonymous verified subject. Other users receive no complimentary entitlement. This does not grant workspace roles or organization membership. The auth app has no Stripe checkout or paid-feature enforcement layer; future server-side billing gates must consume this policy after verified authentication. The separate funnel, private Site and Meridian world use separate identities and are unchanged. This candidate does not create, cancel or modify any subscription, configure a secret, or deploy. Run `npm run test:me` for isolated policy tests and CI for build/type validation.


## Founder + vinext isolated integration candidate

Adapter files and the npm lockfile are reused from `57b29b33057e6ac167bd1809709e0b2052bfb922` on top of the tested founder policy `62c41ed96e384e00f0982972241b384d48a3d296`. No unrelated auth actions, database migrations, deployment workflows or live configuration are imported. The review candidate removes the adapter's deploy script and adds build-only CI and lockfile/target contract tests. Run `npm ci`, `npm run test:all`, `npm run test:adapter`, `npm run typecheck`, `npm run build`, `npm run build:vinext` and `npm audit --audit-level=high` with Node 22.23 or later in the 22.x line. Use placeholder public build settings and no founder configuration or live credentials. These checks do not prove runtime environment binding, real sign-in, owner-only ingress, or billing enforcement. No deployment is authorized.
