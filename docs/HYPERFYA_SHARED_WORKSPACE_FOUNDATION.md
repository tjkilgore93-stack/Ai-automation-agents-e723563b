# Hyperfya Shared Workspace Foundation

## Status

**Architecture proposal only.** This document records the approved product direction and proposes a safe implementation sequence. It does not apply SQL, change Supabase settings, alter production data, or deploy an application.

## Product decision

Hyperfya will provide one shared workspace for Dynafuse Inc. with individual accounts for the founder and employees. Team collaboration and task progress should be visible by default where relevant, while personal, compensation, credential, and sensitive customer information remains restricted.

The founder has company-wide administrative authority. Authentication, authorization, and billing remain separate systems. Founder access must not depend on a Stripe subscription or customer billing state.

## Existing baseline

- The repository contains a separate Next.js App Router application under `auth-app/`.
- The auth app uses Supabase SSR, cookie-based sessions, and server-side `supabase.auth.getClaims()` validation.
- The existing `profiles` table stores per-user display names and has user-scoped RLS policies.
- The current profile model is one profile per user; it does not yet model organizations, memberships, employee roles, projects, or task assignments.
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
- Deploy to preview and test with separate founder, admin, manager, member, and unauthorized accounts.
- Require explicit review before production migration, DNS changes, or deployment.
- Preserve rollback paths and existing projects until migration is verified.

## Acceptance criteria

- A logged-out user cannot access workspace data.
- An authenticated user without membership cannot access company data.
- Members can collaborate on shared projects and see relevant task progress.
- Members cannot access payroll, compensation, credentials, or private employee records.
- Managers cannot access company-wide administration unless explicitly granted.
- Employees cannot invite users, change roles, or expand permissions.
- Only the founder can manage employee invitations, onboarding, role assignments, and offboarding.
- Founder permissions remain available independently of Stripe subscription status.
- Cross-organization reads and writes fail at the database boundary.
- Revoked/suspended membership loses access on the next authorized request.
- Every privileged role, membership, and sensitive administrative change is auditable.
- Existing login/profile functionality remains intact.
