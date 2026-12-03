# Hyperfya Shared Workspace Foundation

## Status

**Architecture and implementation checkpoint.** This document records the approved product direction, the first role-gated dashboard implementation, and the remaining security/data gates. Repository changes include application routes and a proposed workspace-role migration; no SQL has been applied to the production Supabase project, no production data or settings have changed, and no application has been deployed.

## Product decision

Hyperfya will provide one shared workspace for Dynafuse Inc. with individual accounts for the founder and employees. Team collaboration and task progress should be visible by default where relevant, while personal, compensation, credential, and sensitive customer information remains restricted.

The founder has company-wide administrative authority. Authentication, authorization, and billing remain separate systems. Founder access must not depend on a Stripe subscription or customer billing state.

## Existing baseline

- The repository contains a separate Next.js App Router application under `auth-app/`.
- The auth app uses Supabase SSR, cookie-based sessions, and server-side `supabase.auth.getClaims()` validation.
- The existing `profiles` table stores per-user display names and has user-scoped RLS policies.
- The current profile model is one profile per user. A separate `workspace_roles` table is now defined by a repository migration for founder/employee role and active/suspended status; organization memberships, projects, and task assignments remain unimplemented.
- Existing Supabase Auth project: `yxrspvibmnfgnytijedd`.
- The separate Ingestion Engine project is explicitly out of scope and must not be modified.
- Existing sign-in, sign-up, profile, and logout behavior must be preserved.

## Proposed first-release role model

Use a closed role enum and a centralized permission map. Do not accept roles or permissions from client-submitted fields.

| Capability | Founder / Owner | Employee |
|---|---:|---:|
| View company workspace | Yes | Yes, scoped to work |
| View shared team projects and task status | All | Assigned/shared |
| Create and assign tasks | Yes | No, unless specifically delegated |
| Manage projects | All | Assigned projects, as permitted |
| Invite, hire, or onboard employees | Yes | No |
| Change employee roles or permissions | Yes | No |
| Suspend or remove employee access | Yes | No |
| View customer records | All | Explicitly assigned / role-scoped |
| View company financials | All | No by default |
| View compensation and payroll | Yes | Own records only, where provided |
| Manage security and integrations | Yes | No, unless specifically delegated |
| Transfer or revoke founder ownership | Controlled founder-only process | No |

**Initial authority rule:** the founder retains exclusive authority over hiring, invitations, onboarding, role assignment, permission changes, and employee offboarding. Employees cannot invite additional people, create accounts for others, promote colleagues, or expand their own access. Do not provision Admin or Manager privileges in the first release. Those roles may be considered later only after the founder explicitly approves a delegation policy.

The founder is a company-level authority, not merely an organization role that an ordinary admin can grant. The first founder identity must be bootstrapped through a reviewed, server-side administrative process; never infer it from GitHub identity or a client-supplied email/role.

## Visibility and privacy rules

1. Shared project/task visibility is the default for work assigned to a team.
2. Each task has an accountable owner, status, due date, and project/team association.
3. Employee personal records, compensation, payroll, credentials, private notes, and sensitive HR matters are private by default.
4. Customer information is visible only to roles and employees with a business need.
5. Access must be denied by default when an explicit permission is absent.
6. The UI may hide unavailable actions for clarity, but server authorization and database RLS are the actual security boundary.
7. Employee offboarding must revoke sessions/access and reassign owned work without deleting business history.

## Proposed data model (additive)

- `organizations`: company/workspace identity and metadata.
- `organization_memberships`: user-to-organization relationship, closed role, and active/invited/suspended status.
- `teams`: optional functional groups within an organization.
- `team_memberships`: user membership in a team.
- `projects`: organization-owned project metadata.
- `project_memberships`: scoped project access.
- `tasks`: organization/project/team references, assignee, creator, due date, status, and timestamps.
- `audit_events`: append-only record of privileged changes and access-sensitive operations.

Keep `profiles` as user-private profile data. Do not overload it as an organization membership or permission table. All tenant-owned records require a non-null organization foreign key.

## Authorization flow

1. Validate the Supabase session on the server using `getClaims()`.
2. Derive the actor ID only from the verified `sub` claim.
3. Resolve active organization membership and role from trusted database state.
4. Check the requested operation against centralized permission rules.
5. Use user-scoped Supabase clients so RLS remains enforced.
6. Enforce tenant and privacy boundaries in RLS, not only in UI code.
7. Record privileged actions in a durable audit trail.
8. Never trust client-provided user IDs, role names, owner flags, membership status, or entitlement state.

## Database security requirements

Before introducing shared business data:

- Enable RLS on every organization-owned table.
- Ensure anonymous users cannot read or mutate private workspace data.
- Prevent members from changing their own role, status, or organization membership.
- Prevent employees from granting roles, changing membership status, inviting users, or expanding their own access.
- Do not provision elevated admin/manager roles in the initial release.
- Ensure an organization cannot exist without an active owner.
- Protect the last active owner against concurrent removal, suspension, or demotion.
- Prevent ordinary updates from changing a resource's organization ID.
- Keep membership lookup policies nonrecursive and narrowly scoped.
- Make privileged mutations and their audit events atomic.
- Test cross-tenant access, nested queries, storage, and API routes.
- Do not place a Supabase service-role/secret key in browser code or `NEXT_PUBLIC_*` variables.

## Implementation sequence

### Phase 0 — confirm the foundation
- Preserve the current auth app and profiles.
- Confirm the deployment target and runtime before selecting migration mechanics.
- Review current auth tests and baseline build/typecheck.
- Confirm founder identity through a secure out-of-band process before provisioning founder privileges.

### Phase 1 — organization and founder authorization
- Prepare additive SQL for organizations, memberships, role constraints, RLS, and audit events.
- Add transactional organization/initial-owner provisioning.
- Add server-side authorization helpers and negative tests.
- Test against a disposable/local Supabase environment first.
- Ensure only the founder can invite, onboard, suspend, remove, or change employee permissions.
- Review exact SQL and test results before any application to the existing Auth project.

### Phase 2 — employee workspace
- Add founder-controlled invitations and employee membership lifecycle; employees cannot invite or onboard other users.
- Add teams and project membership.
- Add task assignment, shared progress, and activity history.
- Add employee offboarding and work reassignment.

### Phase 3 — private founder administration
- Add a founder-only overview for leads, sales, subscriptions, and business operations.
- Keep payroll, compensation, and sensitive employee records in restricted modules.
- Keep customer billing and founder authorization independent.

### Phase 4 — rollout
- Verify all critical auth, role, RLS, privacy, and audit tests.
- Deploy to preview and test with separate founder, employee, and unauthorized accounts.
- Require explicit review before production migration, DNS changes, or deployment.
- Preserve rollback paths and existing projects until migration is verified.

## Acceptance criteria

- A logged-out user cannot access workspace data.
- An authenticated user without membership cannot access company data.
- Members can collaborate on shared projects and see relevant task progress.
- Members cannot access payroll, compensation, credentials, or private employee records.
- Employees cannot access company-wide administration or founder-only analytics.
- Employees cannot invite users, change roles, or expand permissions.
- Only the founder can manage employee invitations, onboarding, role assignments, and offboarding.
- Founder permissions remain available independently of Stripe subscription status.
- Cross-organization reads and writes fail at the database boundary.
- Revoked/suspended membership loses access on the next authorized request.
- Every privileged role, membership, and sensitive administrative change is auditable.
- Existing login/profile functionality remains intact.


## Analytics route and conversion-metrics review (supplied proposal)

**Review status: design review only; the supplied Express route is not integrated.** The supplied `analyticsRoutes.ts` is an Express/PostgreSQL implementation, but this repository uses a Next.js App Router auth application and has no Express dependency, no equivalent Express analytics route, and no `conversion_metrics`, `users`, or `user_scopes` schema/migration. The existing Next.js founder/employee route shells are separate UI entry points and currently show no live metrics. Adding the supplied Express route to `auth-app` would introduce a second server architecture and unverified data model, so it is intentionally not copied into the application.

### Findings to resolve before implementation

1. **Migration safety:** adding `attempts_count DEFAULT 0` together with `CHECK (attempts_count >= conversions_count)` can fail when legacy rows already have positive conversions. Inspect the actual table definition and data first. Backfill from a real attempts source where available; otherwise any `GREATEST(conversions_count, 0)` backfill is only a consistency baseline, not a claim about historical attempts. Add/validate the constraint in a staged migration and verify behavior when the column already exists but its constraint does not.
2. **Role authority:** `req.user?.role === 'FOUNDER'` is safe only if the role is derived from verified server-side identity and trusted database membership—not request payloads or client-controlled metadata. The approved first-release model has only Founder/Owner and Employee; there are no Admin or Manager roles. Employees must never receive leaderboard access.
3. **RLS context:** verify that `attachRlsContext` binds the verified actor identity to the same transaction/connection used for each query, uses transaction-local settings, and cannot leak identity between pooled connections. Confirm the query client is not a service-role client or another RLS-bypassing path.
4. **Scope enforcement:** employees must be hard-bound to their own verified user ID. Only the founder may request global data or select an employee. Reject invalid target IDs and unknown roles; never interpret a missing employee scope as global access. Database RLS must independently enforce the same boundary.
5. **Leaderboard aggregation:** joining raw metrics to multiple `user_scopes` rows before aggregation can duplicate metric rows and inflate totals. Aggregate metrics and scope codes independently, then join the aggregates.
6. **Metric semantics:** define whether `success_rating` is row-weighted or should be weighted by attempts/conversions. Define whether `attributed_revenue` is gross or net of refunds; a nonnegative check is appropriate only if negative adjustments are represented elsewhere.
7. **Numeric precision:** PostgreSQL `NUMERIC` values should remain decimal strings or be handled with a decimal library for financial calculations; avoid converting revenue totals to JavaScript `Number` before calculation.
8. **Range validation:** use an own-property check for accepted range keys rather than `rangeKey in RANGE_DAYS`, which also accepts inherited object properties.
9. **Time boundaries:** define the reporting timezone and whether date ranges include today. `CURRENT_DATE` and `generate_series` depend on database date/time semantics; align all summary and daily-pulse queries.
10. **Runtime/error handling:** confirm request type declarations, parameterized query helper behavior, route mounting, async error propagation, and the actual database schema before writing an Express route. None of these route dependencies are present in the current auth app baseline.

### Required tests before code or migration

- Employee A cannot read Employee B's metrics, even with a forged target ID.
- Employee cannot request global metrics or the leaderboard.
- Founder can read global metrics and a specifically selected employee's metrics.
- Unauthenticated, suspended, and non-member actors are denied.
- Missing/invalid RLS context fails closed; pooled-connection reuse cannot retain another actor's context.
- Multiple scope rows do not inflate leaderboard totals.
- Legacy conversion rows migrate without violating the attempts invariant.
- Empty date ranges return a complete zero-filled daily series.
- Invalid/inherited range keys are rejected.
- Revenue calculations preserve decimal precision and follow the documented gross/net definition.

### Integration decision

Do not add the supplied Express route or its SQL to the current Next.js/Supabase auth app. First decide whether analytics belongs in the existing Next.js application or a separately deployed Express service. Then design against the real schema and trusted authorization model, reuse the existing auth boundary where appropriate, and add only missing files/migrations after confirming there is no equivalent implementation. No production database, Supabase settings, DNS, or deployment changes are authorized by this review.


## Analytics placement decision

**Approved direction:** build analytics inside the existing `auth-app/` Next.js dashboard. Do not introduce a parallel Express server or duplicate authentication stack for this feature.

### Dashboard surfaces

- **Founder-only analytics view:** company-wide funnel performance, conversion totals/rates, attributed revenue, time-series trends, and (only if explicitly approved) an employee performance comparison.
- **Employee dashboard:** only the employee's own permitted work/activity metrics. No company-wide revenue, other employees' metrics, or leaderboard.
- **Existing overview:** keep the current workspace overview and profile experience intact; role-specific navigation is now rendered from current server-side database authorization. The analytics route shells remain data-disconnected until metric-source and RLS work is complete.

### Authorization contract

- Resolve the signed-in actor from the existing server-side Supabase session using `getClaims()`; derive identity from the verified `sub` claim.
- Resolve Founder/Owner or Employee authority from trusted server-side database records. Do not trust a role, user ID, or target employee ID supplied by the browser.
- Founder-only queries must reject employees at the server boundary, even when an employee manually requests the URL or calls the route directly.
- Employee metrics must be bound to the verified actor ID. Ignore or reject client-supplied scope overrides.
- Enforce row access in PostgreSQL RLS as a second, independent boundary. Do not use a service-role client for user-facing analytics queries.
- Founder company-wide access must be explicit in the policy and query design; do not create broad employee read access to make the dashboard easier to build.
- Founder access must remain independent of customer subscription/billing status.

### Implementation sequence

1. Inventory the real event, lead, funnel, conversion, and revenue sources already in the repository and connected database. Reuse existing sources; do not create parallel tables for data that already exists.
2. Confirm metric definitions: what counts as an attempt, conversion, attributed revenue, refund, and reporting day/timezone.
3. Design the smallest additive schema/query change only for metrics that cannot be derived reliably from existing records.
4. Add server-only analytics data access and role checks to the existing Next.js app. Keep database queries parameterized and use verified actor context.
5. Add RLS policies and negative tests before rendering sensitive metrics.
6. Build a founder-only analytics page and a separately scoped employee view. Avoid loading founder-only data into shared client components or serialized page props.
7. Verify existing auth/profile routes and the current build/typecheck/test suite remain intact.

### Acceptance tests

- Employee cannot load founder analytics by URL, server action, route handler, or modified request parameters.
- Employee A cannot query Employee B's metrics by changing an ID.
- Employee receives only their own authorized metrics.
- Founder can view company-wide analytics and, if enabled, inspect an employee's metrics.
- Anonymous, non-member, and suspended users are denied.
- RLS denies cross-user and cross-organization access even if an application query is accidentally too broad.
- Founder-only figures never appear in employee HTML, serialized props, API responses, or shared client caches.
- Existing login, signup, profile update, logout, and dashboard overview continue to work.

### Scope boundary

This is an architecture decision, not permission to deploy or alter the production Supabase project. The Next.js founder and employee route shells, role-specific navigation, and a proposed `workspace_roles` SQL migration now exist in the repository. The migration has not been applied to Supabase. No analytics metric tables, live analytics queries, or production analytics UI are connected yet. Source-of-truth data inventory and schema verification remain prerequisites, and any production migration remains a separate explicit approval gate.


## Initial dashboard implementation checkpoint

The repository includes role-gated dashboard entry points in the existing Next.js app:

- `/dashboard/analytics` requires the current database role `founder`.
- `/dashboard/my-performance` requires the current database role `employee`.
- The shared dashboard builds role-specific navigation from the same live database role lookup.
- JWT `sub` is used only to establish the authenticated identity. JWT role claims are not used for authorization.
- The new `workspace_roles` table migration defines a closed role set (`founder`, `employee`) and status (`active`, `suspended`). Authenticated users receive SELECT-only access to their own row; role writes are reserved for trusted service-role administration.
- Role parsing and authentication-error classification have automated tests and are included in CI.
- Auth verification failures are distinguished from rejected sessions. Invalid sessions redirect to login; upstream/network failures are logged and return a temporary 503 response rather than masquerading as a login problem.
- Analytics pages are excluded from the shared 720px account-page width constraint.

**Provisioning and rollout are still gated.** The migration is committed to source control but has not been applied to the Supabase Auth project. No role rows have been provisioned. Before access can be granted, apply the migration in a reviewed environment and provision the founder role through a trusted administrative process; do not allow browser self-assignment.

**Metrics are not connected yet.** The auth Supabase project has no analytics source tables. The funnel's lead/order/subscription data is stored separately in a local JSON store, not in a durable shared database. Both analytics pages therefore continue to show an explicit unconnected-data state rather than fabricated metrics.

This checkpoint improves live role revocation for subsequent authorized requests because the server reads the current database row on every request. Database RLS protects the role row from user writes. It does not yet implement analytics metric RLS or data queries. No production Supabase migration, role assignment, DNS change, or deployment was performed.
