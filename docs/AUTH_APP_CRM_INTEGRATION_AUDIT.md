# Auth App Integration Audit — Speed-to-Lead CRM

Status: source review only; no application code, SQL, hosted configuration, or production resources changed.

Reviewed on 2026-12-01 against `feature/founder-crm-speed-to-lead`.

## Verified integration points

### Supabase server client

`auth-app/lib/supabase/server.ts` creates a cookie-backed Supabase SSR client using:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`

It does not use a service-role key. Server Components cannot write cookies, and the existing proxy refreshes sessions.

**Integration rule:** ordinary workspace and CRM requests should continue using this user-scoped client so Postgres RLS remains the enforcement boundary. Do not add a service-role client to dashboard request paths.

### Identity validation

The dashboard, founder analytics page, employee performance page, and profile server action call `supabase.auth.getClaims()` and derive the subject from the verified `sub` claim.

**Integration rule:** derive actor identity from verified claims; never accept a user ID, actor ID, or workspace ID from a form or browser payload as authority.

### Current role helper

`auth-app/lib/workspace/access.mjs` reads only `app_metadata.workspace_role` and accepts exactly `founder` or `employee`. Existing tests reject user-editable metadata, top-level role fields, malformed claims, and unknown roles.

**Important limitation:** this is a claim parser and UI/route gate, not a database membership check. The source reviewed does not provision workspace roles or prove that a JWT role corresponds to an active membership row. A role claim alone must not authorize access to tenant-owned CRM records.

### Dashboard and role-specific pages

- `app/dashboard/page.tsx` reads the user's own `profiles.display_name` and displays a notice when no trusted role is present.
- `app/dashboard/analytics/page.tsx` checks the founder claim before rendering an empty analytics state.
- `app/dashboard/my-performance/page.tsx` checks the employee claim before rendering an empty personal-metrics state.
- Neither role-specific page currently queries tenant CRM data.

**Integration rule:** keep the current empty-state behavior until real, authorized data sources exist. Do not substitute sample metrics or unverified data.

### Signup and profile writes

- `app/auth/actions.ts` exposes public email/password signup and stores the submitted display name in user-editable signup metadata.
- `app/dashboard/actions.ts` upserts only the caller's own profile row; the existing profile RLS policy constrains that row to `auth.uid()`.

**Bootstrap implication:** public signup must not automatically create a founder or employee role, workspace, or membership. The submitted display name and user metadata are not trusted authorization inputs. Initial founder provisioning needs a deliberate, operator-controlled, auditable path; employee onboarding needs an invitation/approval path that binds the invited identity to the intended workspace and role.

## Required implementation shape

1. Preserve the existing cookie-backed publishable-key client for user requests.
2. Add tenant-owned tables with non-null workspace ownership and tenant-local foreign-key constraints.
3. Enforce every tenant read/write through active membership checks in Postgres RLS; do not rely on route guards or JWT role claims as the sole authorization control.
4. Ensure the server derives the authenticated actor from verified claims and the active workspace from trusted membership/context, not client-supplied authority.
5. Keep founder/employee roles constrained to the agreed two-role model.
6. Make first-workspace creation and initial founder membership atomic and operator-controlled.
7. Add explicit grants and review Data API exposure for each new table; do not rely on historical default privileges.
8. Test using actual `anon` and `authenticated` database roles with synthetic users, including cross-workspace read/write denials and role-escalation attempts.
9. Preserve the current profiles table, its own-row RLS policies, and existing public funnel/Stripe/Resend behavior.

## Decisions required before executable migration

- **Founder bootstrap authority:** identify the exact initial founder Auth user through an operator-verified identity, without allowing public signup to self-assign founder.
- **Workspace model:** confirm whether the first launch is one Dynafuse/Hyperfya workspace with employees as members, while retaining schema support for future separate customer workspaces.
- **Employee invitation lifecycle:** define who may invite, how the invited email is bound, expiry/revocation behavior, and how role changes are audited.
- **Active workspace selection:** define whether a user can belong to multiple workspaces at launch and, if so, how the server chooses the active workspace without trusting a browser-supplied workspace ID.

These are security and tenancy decisions, not cosmetic implementation details. The migration should not guess them.

## Verification boundaries

- This review inspected repository source only.
- No local Docker/Supabase CLI environment was inspected or started.
- No SQL migration was written or applied.
- No hosted Supabase branch was created; the current plan rejected database branching.
- No Supabase project was linked, upgraded, or modified.
- No production deployment, merge, or PR merge occurred.
