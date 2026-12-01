# Hyperfya CRM Tenant Security Design

Status: design review artifact only. Not executable SQL. No database objects have been created.

## 1. Scope and invariants

This design covers the first CRM database slice only:

- One company workspace for Dynafuse / Hyperfya.
- Membership roles: `founder` and `employee` only.
- Business contacts, leads, and an append-only lead activity timeline.
- Tenant isolation enforced by PostgreSQL RLS, not UI filtering.

Hard invariants:

1. Every tenant-owned row has a non-null `workspace_id`.
2. A user can access a tenant row only while they have an active membership in that exact workspace.
3. JWT `app_metadata.workspace_role` may gate founder UI routes, but it is not a substitute for a database membership check.
4. The browser cannot choose or change `workspace_id`, membership role, owner identity, or audit actor.
5. A workspace cannot be initialized without exactly one active founder/owner.
6. Ordinary updates cannot transfer a row between workspaces.
7. Lead events are append-only to application users; corrections are represented by a new event, not mutation/deletion.
8. No provider credentials or service-role secrets are stored in browser-readable rows.

## 2. Minimal relational model

### `workspaces`

- `id uuid primary key`
- `name text not null`
- `created_at timestamptz not null default now()`
- `created_by uuid not null references auth.users(id)`

Do not add a free-form owner_id that can diverge from membership. Ownership is represented by the founder membership row.

### `workspace_members`

- `workspace_id uuid not null references workspaces(id)`
- `user_id uuid not null references auth.users(id)`
- `role text not null check (role in ('founder','employee'))`
- `status text not null check (status in ('active','suspended','revoked'))`
- `created_at timestamptz not null default now()`
- `created_by uuid not null references auth.users(id)`
- Primary key: (`workspace_id`, `user_id`)

The first release does not include invitations, self-service role changes, or multiple founders unless explicitly designed and tested later.

### `business_contacts`

- `id uuid primary key`
- `workspace_id uuid not null references workspaces(id)`
- `name text not null`
- `business_name text`
- `email text`
- `phone text`
- `notes text`
- `created_at`, `updated_at timestamptz not null`

### `leads`

- `id uuid primary key`
- `workspace_id uuid not null references workspaces(id)`
- `contact_id uuid null`
- `source text not null`
- `service_type text`
- `service_location text`
- `urgency text`
- `preferred_contact_method text`
- `status text not null`
- `assigned_to uuid null references auth.users(id)`
- `consent_purpose text`
- `consent_source text`
- `consented_at timestamptz`
- `opted_out_at timestamptz`
- `created_at`, `updated_at timestamptz not null`

Use a composite foreign key from (`workspace_id`, `contact_id`) to (`business_contacts.workspace_id`, `business_contacts.id`) so a lead cannot reference another tenant's contact. Add a matching unique constraint on the contact pair.

### `lead_events`

- `id uuid primary key`
- `workspace_id uuid not null`
- `lead_id uuid not null`
- `event_type text not null`
- `actor_user_id uuid null references auth.users(id)`
- `payload jsonb not null default '{}'`
- `created_at timestamptz not null default now()`

Use a composite foreign key (`workspace_id`, `lead_id`) to `leads(workspace_id,id)`. Do not store secrets or unnecessary sensitive content in payload. No UPDATE or DELETE grant/policy for authenticated users.

## 3. RLS authorization pattern

Enable RLS on every tenant table. The policy predicate must check an active membership for `auth.uid()` and the row's `workspace_id`.

Avoid a policy on `workspace_members` that recursively queries `workspace_members` under its own RLS. Preferred implementation is a narrowly scoped SQL helper function owned by a trusted database role:

- fixed empty `search_path`; schema-qualify every object reference;
- `SECURITY DEFINER` only where required to read membership without recursive RLS;
- set `row_security = off` inside the function only if the function owner is confirmed to bypass RLS and the table is not forced-RLS;
- return only a boolean membership/role result, never membership rows;
- revoke EXECUTE from PUBLIC and anon; grant only to authenticated where required;
- accept workspace UUID as an argument, but always derive the user ID from `auth.uid()` inside the function;
- include active status in every authorization decision.

Before use, verify function owner, privileges, FORCE ROW LEVEL SECURITY behavior, and effective grants in the disposable database. If those properties cannot be proven, do not ship this helper.

Policy intent:

| Table | SELECT | INSERT | UPDATE | DELETE |
|---|---|---|---|---|
| workspaces | active member | trusted bootstrap only | founder only, restricted columns | denied |
| workspace_members | self and founder-visible membership data | trusted provisioning only | trusted role-management function only | denied |
| business_contacts | active member | active member | active member; workspace_id immutable | founder/authorized employee only if deletion is later required |
| leads | active member | server intake path; authenticated manual create only if explicitly scoped | active member; workspace_id immutable | denied |
| lead_events | active member | trusted server function / service path | denied | denied |

Do not implement the table until the product's employee capabilities are explicitly specified. Default employee permissions should be least-privilege.

## 4. Bootstrap and owner lifecycle

Initial workspace creation must be one atomic database transaction:

1. A trusted operator identifies the founder through an out-of-band verified identity process.
2. A privileged, narrowly scoped bootstrap function creates the workspace.
3. The same transaction inserts the founder's active membership.
4. The transaction verifies exactly one active founder membership before commit.
5. A failed membership insert rolls back workspace creation.

The bootstrap function must not be executable by anon or authenticated browser roles. Invoke it only from a trusted server-side administrative path with a server-only credential. Do not infer the founder from a GitHub username, email guess, client-supplied ID, or editable user metadata.

Any future role/status change must lock the workspace row, validate the actor's authority, preserve at least one active founder, and write an audit record in the same transaction. Concurrency tests must prove two simultaneous owner-removal attempts cannot remove the last active founder.

## 5. Tenant assignment and immutable ownership

- Public lead intake resolves workspace from server configuration or a verified server-side host-to-tenant mapping.
- Ignore and reject client-supplied `workspace_id`, `owner_id`, and role fields.
- Add database triggers or column-level update restrictions so ordinary updates cannot change `workspace_id`.
- A future transfer is a separate privileged function with authorization, audit event, and explicit tests.
- Use composite foreign keys for every relationship between tenant-owned tables.

## 6. Grants and Data API exposure

RLS and SQL grants are separate controls. For each new table:

- explicitly revoke default/public/anon privileges;
- grant only the required operations to authenticated or the trusted server role;
- verify the actual Supabase Data API exposure configuration for this project;
- do not assume a public-schema table is automatically available to the browser;
- do not grant authenticated INSERT/UPDATE on audit events or membership administration merely for UI convenience.

The existing `profiles` migration is the style baseline for explicit table grants and RLS, but CRM policies must be membership-backed rather than own-row-only.

## 7. Negative security test matrix

Use two synthetic users (A and B) and two synthetic workspaces (A and B). Run tests as the actual anon/authenticated database roles, not as postgres or service_role.

| Test | Expected result |
|---|---|
| User A selects own workspace and lead | allowed |
| User A selects workspace B lead | zero rows |
| User A directly selects workspace B contact by ID | zero rows |
| User A updates workspace B lead by ID | zero rows / no mutation |
| User A inserts row with workspace B ID | denied |
| User A changes own row's workspace_id from A to B | denied |
| User A forges founder in user_metadata | no privilege increase |
| User A has founder JWT claim but no active membership | denied |
| Suspended/revoked member reads tenant data | denied |
| Employee attempts founder-only membership mutation | denied |
| Authenticated user updates/deletes a lead event | denied |
| Lead references a contact from another workspace | foreign-key failure |
| Public intake supplies workspace_id / role / owner_id | rejected or ignored; server tenant mapping wins |
| Duplicate intake idempotency key | one lead and one initial event |
| Two concurrent attempts to remove the last founder | at least one rejected; one active founder remains |
| Unauthenticated request reads CRM tables | denied |
| Anonymous request invokes bootstrap or role-management function | denied |
| Browser role attempts access to service-only integration secrets | denied |

Also test SELECT, INSERT, UPDATE, and DELETE separately. A passing SELECT test does not prove write isolation.

## 8. Local test environment fallback

The paid Supabase development branch could not be created because the current organization plan does not support branching. Do not upgrade or incur a new recurring cost without a separate decision.

Preferred fallback:

1. Check whether Docker and Supabase CLI are available in a controlled development environment.
2. If available, start a disposable local Supabase stack and apply migrations there.
3. Run the full negative RLS matrix using synthetic identities and role switching.
4. Capture test output and migration diff in this repository.
5. If Docker/CLI is unavailable, keep the migration as an un-applied draft and do not substitute the live Auth project as a test database.

Local environment availability has not yet been verified.

## 9. Release gates

No migration is ready to apply until all are true:

- founder identity and trusted bootstrap path are documented;
- schema and policy SQL pass review;
- local/disposable database tests pass, including negative cross-tenant tests;
- grants and Data API exposure are verified;
- employee capabilities are explicit;
- rollback/recovery plan exists;
- production change receives separate explicit approval.

## 10. Current status

- This document is a design artifact, not executable SQL.
- No Supabase branch was created; current plan does not support branching.
- No SQL was applied to Hyperfya Auth.
- No roles or memberships were provisioned.
- The older Ingestion Engine project remains out of scope.
