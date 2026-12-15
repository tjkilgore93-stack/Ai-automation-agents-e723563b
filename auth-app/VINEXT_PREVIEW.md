# Hyperfya Auth — isolated vinext candidate

Source: feature branch commit `57b29b33057e6ac167bd1809709e0b2052bfb922`. This is a review-only port onto main, not a deployment. The original Next.js path is retained. No application source, Supabase migrations, auth callbacks, root funnel files, or deployment workflow are changed.

## Runtime and reproducible validation

Use Node 22.23.0 or newer in the 22.x series (the locked `cf` package requires it). Do not run this build in 32-bit iSH. Use an existing supported workstation or approved existing CI capacity. The lockfile resolves vinext 1.4.8, Vite 8.3.7, @vinext/cloudflare 1.5.1 and React/React DOM/RSC 19.3.1. Dependency ranges and locked transitive packages are preserved from the source branch; the root Node engine now matches `cf`.

From `auth-app/`, with no production credentials and with explicitly isolated preview configuration if required:

```sh
node --version
npm ci --no-audit --no-fund
npm audit --audit-level=high
npm run test:all
npm run typecheck
npm run build
npm run build:vinext
```

Do not run `npm run deploy:vinext` during this verification. The Worker name is `hyperfya-auth-preview`, with no custom route configured in this candidate. That name alone does not establish privacy. Verify dedicated preview account/project, owner-only access, disabled or protected workers.dev/preview URLs, exact trusted callback origin, and separate test database before any hosted deployment. Do not use shared or production data. The existing main workflow is manual and does not currently execute the vinext build/deploy path; a separately reviewed build-only gate is required. The source branch's request-Origin signup override is deliberately not ported: retain the configured `NEXT_PUBLIC_SITE_URL` as the trusted callback base.

## Acceptance

- Lockfile install, audit, unit tests, typecheck, both builds and local Worker smoke tests pass against this exact candidate.
- Verify server-side identity, session cookies, redirect handling, security headers, tenant isolation, unauthenticated and non-owner denial, and iPhone navigation. No live signup/email or production migration during local acceptance.
- Record actual outcomes and commit SHA. Do not infer deployed status from source or static checks. Only deploy after explicit approval and independently verified isolation and rollback.
