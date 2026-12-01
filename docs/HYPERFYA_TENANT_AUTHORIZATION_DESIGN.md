# Hyperfya Tenant Authorization Design

## Status

**Design proposal only. No SQL has been applied, no tables have been created, and no Supabase project has been modified.**

This document is the security prerequisite for agent runs, shared workspaces, team collaboration, and tenant-scoped retrieval.

## Current verified baseline

- Auth app: `auth-app/`, Next.js App Router, Supabase SSR.
- Server-side identity validation: `supabase.auth.getClaims()`; the authenticated subject is read from the verified `sub` claim.
- The current `public.profiles` table has a primary key referencing `auth.users(id)` and owner-only RLS policies using `auth.uid()`.
- The current profile model is one profile per user. It does not model organizations or memberships.
- The auth app uses the publishable Supabase key with user-scoped SSR sessions; its README states that no service-role key is used.
- Existing Auth project: `yxrspvibmnfgnytijedd`. The separate Ingestion Engine project is out of scope and must not be changed.

## Design goals

1. A user may belong to more than one organization.
2. An organization may have multiple users with distinct roles.
3. Every shared resource has exactly one owning organization.
4. Membership and role decisions are derived from trusted database state, not client-submitted claims.
5. RLS enforces tenant boundaries even if an API route is accidentally permissive.
6. The first release supports a small, understandable role model.
7. Existing personal profiles and sign-in behavior continue to work unchanged.

## Proposed data model

### `organizations`

| Field | Purpose |
|---|---|
| `id` | UUID primary key |
| `name` | Display name, bounded length |
| `slug` | Optional normalized unique URL identifier |
| `created_by` | Auth user who created the organization |
| `created_at`, `updated_at` | Audit timestamps |

Organization names and slugs are mutable metadata, not authorization credentials.

### `organization_memberships`

| Field | Purpose |
|---|---|
| `id` | UUID primary key |
| `organization_id` | Owning organization |
| `user_id` | References `auth.users(id)` |
| `role` | `owner`, `admin`, or `member` |
| `status` | `active`, `invited`, or `suspended` |
| `created_at`, `updated_at` | Audit timestamps |

Enforce a unique membership per `(organization_id, user_id)`. Only active memberships authorize normal resource access. A user can be a member of several organizations.

### `organization_invitations` (later, optional)

Invitation workflow should be a separate phase. Store a hash of a high-entropy, single-use token, invited email, intended role, expiry, creator, and accepted/revoked timestamps. Never store the raw invitation token. Do not create an invitation endpoint until email delivery, rate limiting, enumeration resistance, and acceptance tests are designed.

### Tenant-owned resource tables (future)

Every tenant-owned agent, automation, run, knowledge source, and evidence record must have a non-null `organization_id` foreign key. The API must not allow a client to move an existing resource to another organization by changing this field.

User-private profile data remains in `profiles`; it should not be copied into organization tables.

## Role model

| Capability | Owner | Admin | Member |
|---|---:|---:|---:|
| View organization and members | Yes | Yes | Yes |
| Manage organization settings | Yes | Yes | No |
| Invite/remove members | Yes | Yes* | No |
| Change member roles | Yes | Limited* | No |
| Transfer ownership | Yes** | No | No |
| Create and run agents | Yes | Yes | Yes, subject to agent permissions |
| Manage billing | Yes | No | No |

`*` Admins cannot grant owner role, remove the last owner, or change another owner's role. Exact invitation/removal policy must be finalized before implementation.

`**` Ownership transfer requires explicit confirmation, audit logging, and a transaction that preserves at least one active owner.

Do not treat role names as arbitrary strings in application logic. Define a closed enum and a centralized permission map. Organization roles are not equivalent to individual agent/tool permissions.

## Trusted authorization flow

1. Verify the Supabase session server-side using `getClaims()`.
2. Derive `actorId` only from the verified `sub` claim.
3. Resolve the requested organization by querying membership with the user-scoped Supabase client.
4. Require `status = active`; read role from the database row.
5. Authorize the requested operation against a centralized permission rule.
6. Query or mutate tenant resources using a user-scoped client so RLS remains active.
7. Write audit events for privileged changes and agent/tool execution decisions.
8. Return only data the actor is authorized to see.

A client may send an organization identifier to express which workspace it wants to open. That identifier is a selector, not proof of membership. Never trust client-supplied `user_id`, role, owner flag, tenant membership, or entitlement.

## RLS design principles

- Enable RLS on every tenant-owned table.
- Require `organization_id` on every tenant-owned record.
- A row is visible only when the current `auth.uid()` has an active membership in that row's organization.
- Write policies must enforce the same tenant membership and role requirements in both `USING` and `WITH CHECK` as applicable.
- Prevent users from changing `organization_id` on existing rows unless a dedicated, audited transfer operation exists.
- Index membership lookup columns, including `(user_id, organization_id, status)` and the unique `(organization_id, user_id)` key.
- Prefer straightforward RLS predicates that can be reviewed and tested. If a security-definer helper is considered for policy performance, review its owner, grants, fixed `search_path`, row visibility, and privilege escalation risks before use.
- Revoke unnecessary table privileges from `anon`; grant only required operations to `authenticated`.
- RLS is not a substitute for API-level permission checks or safe business logic.

## Required negative tests

Before applying a migration or exposing tenant APIs, prove all of the following:

1. Anonymous callers cannot read or mutate organizations, memberships, or tenant resources.
2. User A cannot read User B's private profile.
3. A user with no membership cannot read any resource in the organization.
4. A suspended or invited membership grants no ordinary resource access.
5. A member cannot change their own role or status.
6. An admin cannot grant owner privileges or remove the last active owner.
7. A member of Organization A cannot read, update, delete, or re-parent resources belonging to Organization B.
8. A user who belongs to A and B sees only the data for the selected authorized organization.
9. Forged request-body `user_id`, `role`, `organization_id`, and `owner` fields cannot bypass authorization.
10. Cross-tenant joins, nested selects, storage objects, retrieval results, and tool calls preserve the same boundary.
11. Ownership transfer is atomic and leaves the organization with at least one active owner.
12. Revoked or suspended membership stops access on the next authorized request; do not rely on stale client role state.

## Migration and rollout sequence

1. Review this design and settle the owner/admin/member permission matrix.
2. Produce additive SQL for `organizations` and `organization_memberships`; do not alter or drop `profiles`.
3. Add indexes, constraints, RLS policies, grants, and database tests.
4. Test against a disposable Supabase project or isolated local Supabase environment first.
5. Review the exact migration diff and test output before any application to the existing Auth project.
6. Add server-side organization selection and authorization helpers without changing existing login/signup/profile behavior.
7. Add tenant-owned agent tables only after the membership foundation is accepted.
8. Add audit events and invitation workflow in separate, reviewable changes.
9. Roll out behind disabled feature flags or an inaccessible preview until cross-tenant negative tests pass.

## Explicit approval gates

Separate approval is required before:
- Applying any migration to `yxrspvibmnfgnytijedd`.
- Changing existing profile data or RLS policies.
- Adding service-role credentials or privileged database access.
- Sending invitations or other external communications.
- Exposing agent execution or customer-data endpoints.
- Changing production DNS, deployment settings, or customer-facing behavior.

The older Ingestion Engine project `lgjrafyujlzifbruvshl` is not a target for this design or its migrations.

## Open decisions before implementation

- Should every new account automatically receive a personal organization, or should organizations be created only when a user starts a workspace?
- Should one user be allowed to create multiple organizations at launch?
- What exact admin powers should be allowed for member removal and invitations?
- Is billing attached to the organization or to an individual user? Recommendation: organization-level billing, with owner-only management, but this must align with the actual billing system before implementation.
- Which organization actions require re-authentication or an additional approval step?

## Acceptance criteria

This design is ready to become a migration proposal only when the role matrix and open decisions are resolved, the SQL is additive and reviewed, and automated negative tests demonstrate tenant isolation. No production migration should be inferred from approval of this design document alone.
