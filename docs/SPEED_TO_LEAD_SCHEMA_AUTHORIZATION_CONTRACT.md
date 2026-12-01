# Speed-to-Lead CRM — Proposed Schema and Authorization Contract

Status: proposal for review; intentionally non-executable.
Branch: `feature/founder-crm-speed-to-lead`
Date: 2026-12-01

This contract translates the MVP and tenant-security design into a reviewable relational model. It does not create SQL, change Supabase, provision users, or authorize production work.

## 1. Proposed launch decisions

| Topic | Proposed launch default | Boundary |
|---|---|---|
| Initial tenant | One Hyperfya/Dynafuse workspace | Schema remains multi-workspace capable |
| Initial authority | One founder membership created by a controlled operator bootstrap | Public signup can never grant founder |
| Employee access | Invitation/approval only | No self-assigned role or workspace |
| Roles | `founder`, `employee` | No admin/manager role in MVP |
| Active workspace | Resolve from verified active memberships on the server | Never trust a client-supplied workspace ID as authority |
| Database authorization | Active membership checked in Postgres RLS | JWT role is not sufficient |
| Service credentials | No service-role key in browser or ordinary user request paths | Any privileged bootstrap path must be isolated and audited |

These are proposed defaults, not user-approved final policy. The exact initial founder Auth user and invitation workflow still require operator confirmation before provisioning.

## 2. Relational model

All tenant-owned records carry a non-null `workspace_id`. Tenant-owned relationships use composite foreign keys so a record in one workspace cannot reference a parent record in another.

### `workspaces`

- `id uuid primary key`
- `name text not null`
- `slug text unique` (optional if no public slug is needed at launch)
- `status text not null` constrained to the explicitly supported lifecycle values
- `created_at`, `updated_at` timestamps
- No client-controlled owner field; ownership is represented by membership rows.

### `workspace_members`

- `id uuid primary key`
- `workspace_id uuid not null references workspaces`
- `user_id uuid not null references auth.users`
- `role text not null` constrained to `founder` or `employee`
- `status text not null` constrained to invited/active/suspended/removed lifecycle states
- `invited_by uuid` and audit timestamps
- Unique active identity relationship per workspace; exact uniqueness/index design must account for retained invitation history.
- A member may not activate their own founder role or change their own role.

### `business_contacts`

- `id uuid primary key`
- `workspace_id uuid not null`
- Business/contact fields needed by the MVP only; avoid collecting unnecessary personal data.
- `created_by uuid` from verified actor context, not request input
- Composite unique key `(workspace_id, id)` for tenant-local references.

### `leads`

- `id uuid primary key`
- `workspace_id uuid not null`
- Optional `business_contact_id` referencing `business_contacts(workspace_id, id)`
- Lead source, status, owner/assignee where required, and timestamps
- `created_by uuid` derived from trusted actor context for authenticated entry; public intake uses a separately verified server-side intake path.
- Composite unique key `(workspace_id, id)`.

### `lead_events`

- `id uuid primary key`
- `workspace_id uuid not null`
- `lead_id uuid not null` with composite FK `(workspace_id, lead_id)`
- Event type, minimal structured event data, actor identity where known, and creation timestamp
- App users may read events subject to membership policy; ordinary app roles cannot update or delete existing events.
- Append-only behavior must be enforced by privileges and database policy/trigger as appropriate, not merely by hiding UI controls.

### `workflow_runs`

- `id uuid primary key`
- `workspace_id uuid not null`
- Optional `lead_id` with composite tenant-local FK
- Workflow identifier/version, execution state, start/end timestamps, and safe error summary
- No secrets, provider tokens, or raw credentials in run payloads.

### `integrations`

- `id uuid primary key`
- `workspace_id uuid not null`
- Provider, status, non-secret configuration metadata, and timestamps
- Secret material stays in a dedicated secret store or server-only encrypted mechanism; never readable through ordinary client table access.

### Invitation/audit records

The MVP may use a dedicated `workspace_invitations` table if invitations are persisted. It should store a normalized invited email, intended role (employee only for public operational invitation flow), expiry, status, inviter, and a non-reversible token digest—not a raw invitation token. Acceptance must bind the authenticated user's verified email to the invitation and consume it atomically.

A durable `workspace_audit_events` table should record membership creation, role changes, suspension, removal, invitation issue/acceptance/revocation, and founder bootstrap. Audit rows should be append-only for application roles.

## 3. Authorization invariants

1. Every tenant-owned row has exactly one immutable `workspace_id`.
2. A request is authorized only when `auth.uid()` has an active membership in the row's workspace.
3. A JWT `app_metadata.workspace_role` may be used for navigation hints, but database membership is authoritative.
4. Client input cannot select the actor, grant a role, set an inviter, change tenant ownership, or assert an invitation is accepted.
5. Every tenant-local foreign key includes `workspace_id`.
6. Authenticated users cannot read or mutate another workspace's rows, including through joins, nested selects, RPCs, or guessed UUIDs.
7. `lead_events` and audit events are append-only to ordinary application roles.
8. Workspace membership role changes and removals must be serialized so concurrent requests cannot remove/demote the last active founder.
9. Founder bootstrap is one-time, operator-controlled, idempotent, and auditable. It must not be callable by an arbitrary signed-up user.
10. Public lead intake must map to a server-verified workspace context. A submitted `workspace_id` is never sufficient to route a public lead into a tenant.
11. No privileged function may be executable by `anon` or `authenticated` unless its behavior and authorization checks are specifically designed and tested for that exposure.
12. Explicit table grants and Data API exposure are reviewed table-by-table; RLS does not replace least-privilege grants.

## 4. RLS policy pattern

For each tenant-owned table:

- Enable RLS.
- Revoke broad/default privileges first, then grant only required operations to the intended roles.
- SELECT requires an active membership in `workspace_id`.
- INSERT requires active membership and server-derived/validated tenant context; immutable actor and ownership fields must be checked.
- UPDATE requires active membership in the existing row and a WITH CHECK condition preserving tenant ownership.
- DELETE is denied by default for event/audit tables and narrowly permitted for mutable entities only if the product requires it.
- Membership-table policies must avoid recursive self-query behavior. If a narrowly scoped SECURITY DEFINER membership helper is necessary, pin `search_path`, control function owner and execute grants, prevent RLS bypass leakage, and test it under the real application roles.

The final policy SQL must be reviewed against actual Supabase/Postgres role behavior; this document is not a substitute for executable policy tests.

## 5. Bootstrap and invitation transaction requirements

### Founder bootstrap

- Operator verifies the exact existing Auth user identity out of band.
- A privileged, isolated bootstrap operation creates the initial workspace and active founder membership in one transaction.
- It is idempotent and refuses to silently transfer founder authority to another identity.
- It writes an audit event.
- The bootstrap credential/operation is never shipped to the browser and is not a public signup callback.
- No user ID is selected from request body or user-editable metadata.

### Employee invitation

- Only an active founder may invite an employee.
- Invitation role is fixed to `employee` in MVP.
- Acceptance requires a valid, unexpired, unused token digest and a verified Auth email matching the invitation.
- Membership creation and invitation consumption occur atomically.
- Revocation/expiry prevents acceptance.
- Resend/reissue behavior invalidates or safely supersedes the prior token.
- Every lifecycle transition is audited.

## 6. Required negative and concurrency tests

### Tenant isolation
- User A in workspace A cannot select workspace B rows by guessed UUID.
- User A cannot insert, update, delete, or reassign rows in workspace B.
- A lead in workspace A cannot reference a contact in workspace B.
- A workflow run in workspace A cannot reference a lead in workspace B.
- Nested selects and joins do not leak foreign-tenant records.
- Suspended/removed members lose access immediately after the authorization state is effective.

### Identity and role integrity
- Missing or invalid `auth.uid()` has no tenant access.
- `user_metadata`, request JSON, URL parameters, and form fields cannot grant founder/employee roles.
- An employee cannot invite, promote, suspend, or remove members unless an explicitly approved capability is later added.
- A founder cannot remove/demote the final active founder.
- Two concurrent attempts to remove/demote the last two founder memberships cannot leave the workspace without an active founder.
- Public signup creates neither workspace nor privileged membership.

### Invitation/bootstrap
- Wrong verified email cannot accept an invitation.
- Expired, revoked, consumed, malformed, or replayed invitations fail.
- Two concurrent acceptances produce exactly one membership.
- Public callers cannot invoke founder bootstrap.
- Repeated bootstrap for the same verified identity is safe; a different identity is rejected absent a separately approved transfer procedure.

### Append-only and intake
- Authenticated application roles cannot update/delete lead events or audit events.
- Public intake cannot spoof `workspace_id`, `created_by`, or a trusted consent state.
- Existing `POST /api/leads` scorecard behavior remains compatible and is not silently redirected to the CRM schema.
- Duplicate/retried intake requests do not create unintended duplicate records when an idempotency key is part of the contract.

### Privilege and secret handling
- `anon` cannot read tenant tables or execute privileged functions.
- `authenticated` has only explicitly granted table operations.
- Service-role credentials never appear in browser bundles, logs, or user-readable integration rows.
- RPC execute grants are tested independently from table RLS.

## 7. Migration and delivery sequence

1. Confirm the four open policy decisions: exact founder identity, workspace naming/ownership convention, invitation verification mechanism, and multiple-workspace selection behavior.
2. Inventory the current migration directory and Supabase project configuration on the feature branch.
3. Draft one additive migration with explicit grants, RLS, indexes, constraints, helper functions, and comments.
4. Add local SQL tests using synthetic users and actual `anon`/`authenticated` roles.
5. Run existing Auth app checks and root funnel tests.
6. Review migration diff and test output; correct failures before any hosted action.
7. Only after explicit approval, plan a hosted development application path. Do not assume branching is available on the current Supabase plan.
8. Production deployment remains a separate explicit approval gate.

## 8. Existing behavior that must remain unchanged

- `public.profiles` and its own-row RLS policies.
- Supabase SSR cookie session and verified `getClaims()` identity validation.
- Existing root Node.js `POST /api/leads` scorecard intake and its consent/Resend behavior.
- Root checkout, subscription checkout, Stripe webhook, course access, unsubscribe, and health routes.
- Separate deployment boundaries between the root funnel and `auth-app/`.
- The older Ingestion Engine Supabase project is out of scope.

## 9. Current status

- Source integration audit: completed and committed.
- This contract: proposal only.
- Executable SQL: not written.
- Local Supabase stack/tests: not run.
- Hosted Supabase changes: none.
- Production changes, merges, and deployments: none.
