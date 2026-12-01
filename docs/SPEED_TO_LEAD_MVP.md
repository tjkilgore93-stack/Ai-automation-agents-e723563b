# Hyperfya Speed-to-Lead MVP

Status: implementation specification; no production changes.

## Objective

Deliver a founder-first CRM and a repeatable Speed-to-Lead workflow that can be demonstrated to a first local service-business pilot. Start with Hyperfya's own prospecting and discovery records. Preserve tenant isolation so the same workflow can later serve multiple customer businesses.

## Verified repository baseline

- Canonical repository: `tjkilgore93-stack/Ai-automation-agents-e723563b`.
- Root `server.js` is the existing Node.js funnel. Its `POST /api/leads` handler currently accepts an email address, requires `consent: true`, stores scorecard leads in the root JSON store, and may send the existing scorecard email through Resend.
- Root `/api/checkout`, `/api/subscription/checkout`, `/api/stripe/webhook`, `/api/course-access`, `/api/unsubscribe`, and health routes are existing contracts and must remain compatible.
- `auth-app/` is a separate Next.js 16 + Supabase application. It currently authenticates users and protects the `profiles` table. Its founder/employee workspace role is read only from verified JWT `app_metadata`.
- The founder analytics page explicitly reports that lead records are still held by the separate Node.js service and that the Supabase auth project currently contains only the protected profiles table.
- The auth app's configured Supabase project is Hyperfya Auth, project ref `yxrspvibmnfgnytijedd`. The older Ingestion Engine project is out of scope and must not be modified.
- Keep the root funnel and auth app as separate deployable surfaces. Do not consolidate apps, change DNS, or alter production deployment configuration in this work.

## Product scope for the first pilot

1. Founder CRM for prospecting and discovery.
2. Business/contact records and manually logged calls or conversations.
3. A customer lead-capture form for one pilot workflow.
4. Lead acknowledgment, qualification fields, and owner handoff.
5. A simple activity timeline and operational metrics.
6. Human approval for outbound messages and consequential actions.

Phone outreach begins as manual activity logging. Do not add telephony in the first release.

## API compatibility and intake

- Preserve the existing public `POST /api/leads` scorecard contract and its consent/unsubscribe behavior.
- Add service-inquiry support as a backward-compatible, explicitly validated payload path; do not silently reinterpret existing scorecard submissions.
- Server code assigns the internal tenant/workspace identifier. Never trust a browser-supplied tenant ID, workspace ID, role, or owner ID.
- Reject malformed payloads, oversized requests, unsupported fields where appropriate, and invalid contact details.
- Apply rate limiting and abuse controls before public launch.
- Record consent purpose, source, timestamp, and opt-out state where applicable. Do not send marketing messages merely because a person submitted a service inquiry.
- Keep personal data out of logs and error responses.

## Data model direction

Use the Hyperfya Auth Supabase project as the CRM/auth foundation, after schema review and migration design. The older Ingestion Engine project is explicitly excluded.

Proposed logical entities (final SQL names and constraints require migration review):

- `workspaces`: tenant boundary and business profile.
- `workspace_members`: membership and role mapping; founder/employee roles must be server-controlled.
- `business_contacts`: prospects and customer contacts scoped to a workspace.
- `leads`: inquiry details, source, consent metadata, status, assigned owner, and timestamps.
- `lead_events`: append-only activity timeline for capture, acknowledgment, qualification, handoff, status changes, and human actions.
- `workflow_runs`: execution state, idempotency key, result, error category, and timestamps.
- `integrations`: approved integration configuration references; never store provider secrets in browser-readable rows.

Every tenant-owned row must carry a non-null workspace identifier and have RLS policies for both reads and writes. Membership must be checked against authenticated identity. Public intake must use a server-trusted tenant mapping, not a client-supplied tenant value.

## Workflow

1. Receive an inquiry from the approved website form or lead source.
2. Validate, normalize, rate-limit, and assign the server-configured tenant.
3. Persist the lead and an initial event.
4. Prepare an acknowledgment using an approved template.
5. Send only when the pilot's channel, consent, and provider configuration permit it; otherwise show a prepared preview and queue human follow-up.
6. Capture qualification details: service type, location, urgency, preferred contact method, and customer-provided notes.
7. Notify the authorized owner and record the handoff.
8. Record subsequent human actions and outcome.
9. Expose response-time and follow-up metrics from persisted events, not fabricated demo data.

## Integrations

- Cal.com: accept discovery/intro booking webhooks for the founder's configured Cal.com account only after verifying the provider's signature scheme, event allowlist, replay/idempotency handling, and tenant mapping.
- Email/SMS: do not assume an SMS provider. Select and configure one only after pilot requirements, consent rules, costs, and credentials are verified.
- Phone: manual CRM activity logging only in the initial release.
- Stripe: do not modify checkout or subscription billing as part of this CRM foundation.

## Security requirements

- Validate Supabase JWT claims server-side for authenticated dashboard actions.
- Founder-only routes require verified `app_metadata.workspace_role === 'founder'`; never authorize from user-editable metadata or form fields.
- Use RLS as the data boundary, not merely UI filtering.
- Keep any server-side database secret in server-only deployment secrets. Never expose it through `NEXT_PUBLIC_*`, browser code, logs, or third-party voice systems.
- Verify webhook signatures against raw request bytes where the provider requires it.
- Make webhook and workflow processing idempotent.
- Add rate limits, input validation, least-privilege access, audit events, and safe error handling.
- Define data retention and deletion behavior before accepting real customer data.

## Acceptance criteria

- Existing root funnel tests continue to pass without changing legacy scorecard behavior.
- Legacy `POST /api/leads` payloads continue to receive the same validation and response semantics.
- New service inquiry submissions cannot select or spoof a tenant.
- A user from workspace A cannot read or mutate workspace B's contacts, leads, events, or workflow runs, including through direct API requests.
- Employee access is restricted to explicitly granted workspace capabilities; founder-only administration is separately enforced.
- Duplicate webhook deliveries do not create duplicate leads, events, notifications, or bookings.
- Consent and opt-out rules are enforced before outbound communication.
- Every workflow transition is auditable and can be retried safely.
- The UI clearly distinguishes prepared, queued, sent, failed, and human-completed actions.
- No sample/demo records are presented as real customer or revenue metrics.

## Delivery sequence

### Phase 0 — Schema and contract review
Inspect all current Supabase migrations, auth role provisioning, root lead tests, deployment roots, and existing lead/booking contracts. Confirm the target project ref before any database change.

### Phase 1 — Isolated schema and tests
Create additive migrations and RLS tests in an isolated branch/preview environment. Do not apply migrations to production.

### Phase 2 — Founder CRM
Add founder-only prospect/contact views and manual call/discovery logging. Keep employee access out until explicit permission rules are implemented.

### Phase 3 — Public inquiry intake
Extend `POST /api/leads` without breaking scorecard behavior; add service inquiry validation, tenant assignment, persistence, rate limits, and integration tests.

### Phase 4 — Workflow and handoff
Add acknowledgment preparation, qualification, owner notifications, event timeline, retries, and idempotency. Enable actual delivery only after pilot consent and credentials are configured.

### Phase 5 — Pilot verification
Use synthetic test data in preview. Test tenant isolation, consent, unsubscribe, webhook replay, failure recovery, audit history, and mobile usability. Obtain explicit approval before production rollout.

## Explicit exclusions

- No changes to production DNS, hosting, deployment roots, or production secrets.
- No modifications to the older Ingestion Engine Supabase project.
- No changes to existing Stripe checkout/subscription behavior.
- No telephony integration in the first pilot.
- No autonomous outbound marketing or AI-generated promises to customers.
- No merge to `main` or production deployment without explicit approval.


## Phase 0 review findings — repository cross-check

Reviewed the current `main` branch on 2026-12-01 and compared the CRM proposal with the existing workspace and tenant-authorization designs.

### Verified migration and authorization baseline

- The existing profile migration is `auth-app/supabase/migrations/202610200001_create_profiles_with_owner_rls.sql`; migrations belong under `auth-app/supabase/migrations/`, not a new root-level migration folder.
- That migration creates only `public.profiles`, enables RLS, and restricts each authenticated user to their own profile using `auth.uid()`.
- `auth-app/lib/supabase/server.ts` creates a user-scoped SSR client using the publishable key and request cookies.
- `auth-app/lib/supabase/proxy.ts` refreshes sessions and checks signed-in status; protected dashboard pages also verify claims server-side.
- `getWorkspaceRole()` accepts only `founder` and `employee` from verified `app_metadata`. Existing tests reject user-editable metadata and malformed role claims.
- The README explicitly says no roles are currently provisioned and there is no trusted provisioning process in this code. Founder/employee dashboard links therefore do not imply a usable, provisioned founder account.
- No CRM, organization, membership, lead-event, or workflow-run tables exist in the current Auth migration.

### Design reconciliation

The repository has two related but not identical proposals: the shared Dynafuse workspace design (Founder/Owner + Employee) and a generic multi-organization tenant authorization design (Owner/Admin/Member). For this first CRM release, use the already approved Dynafuse company workspace role model: Founder/Owner and Employee only. Do not introduce Admin or Manager. Keep the schema capable of tenant scoping, but do not expand the product into a general organization-management system in this MVP.

### Required gates before writing/applying SQL

1. Confirm the exact initial founder identity through an out-of-band, trusted provisioning process. Do not infer identity from a GitHub account, email guess, client form, user metadata, or the current chat.
2. Design organization creation and initial-owner membership as one atomic transaction. A company workspace must never commit without an active owner.
3. Use database-backed membership as the authorization source for CRM records. Existing `app_metadata.workspace_role` may gate the dashboard entry point but is not, by itself, proof of membership in a tenant.
4. Resolve membership-RLS recursion using the existing tenant-authorization design's narrowly scoped helper requirements. Do not write a naïve policy that queries the membership table through its own RLS policy.
5. Ensure owner/role/status mutations and their append-only audit outbox records are atomic; protect the last active owner under concurrent operations.
6. Keep tenant ownership immutable on ordinary updates. Any future transfer must be a separate, privileged, audited database function.
7. Build and run negative RLS tests in a disposable/local Supabase environment before considering a preview migration.
8. Confirm the Supabase CLI/local environment and migration workflow. Do not apply a migration to project `yxrspvibmnfgnytijedd` without separate explicit approval.

### Updated implementation decision

Proceed with a reviewed additive migration draft in `auth-app/supabase/migrations/` only after the owner bootstrap and policy design are settled. The first database slice should contain only the minimum company workspace/membership foundation plus CRM contacts, leads, and append-only lead events. Defer integrations, invitations, employee self-service, and workflow automation until the database boundary has passing negative tests.

No SQL has been applied to Supabase. No founder role has been provisioned. No production data, secrets, DNS, deployments, or billing settings have been changed.


## Live Supabase Auth project read-only verification — 2026-12-01

Read-only inspection was performed against the configured project `yxrspvibmnfgnytijedd` (Hyperfya Auth).

- Project status: `ACTIVE_HEALTHY`; PostgreSQL 17.11.0.003.
- Public schema contains exactly one table: `public.profiles` (0 rows), with RLS enabled.
- Migration history contains one migration: `20261020100936 / create_profiles_with_owner_rls`.
- Live `pg_policies` inspection confirms four profile policies: own-row SELECT, INSERT, UPDATE, DELETE, all scoped to `auth.uid()`; UPDATE has both `USING` and `WITH CHECK`.
- Supabase security checks returned complete with no warning-level findings.
- No CRM/workspace tables or founder provisioning records were created or changed by this inspection.
- Other Supabase projects were not queried or modified.

### Current platform constraint

Supabase's 2026-04-28 Data API change states that new public tables are no longer automatically exposed to the Data/GraphQL API, with enforcement on all projects from 2026-10-30. Any future CRM migration must explicitly review table grants and Data API exposure in addition to RLS. Do not assume that creating a table makes it available to the browser client.

### Safe next test environment

The configured Auth project is healthy, but no separate CRM test database is currently established. A Supabase development branch is the preferred isolated test target before creating/applying DDL. The quoted branch compute cost for the current Supabase organization is USD $0.01344 per hour. This is a recurring hourly cost while the branch exists/runs; obtain explicit user approval before creating it. Do not merge a branch into production without separate explicit approval.

## Supabase isolation constraint update — 2026-12-01

A development branch was requested for the Hyperfya Auth project after the user approved the quoted hourly cost. Supabase returned that branching is supported only on the Pro plan or above. No branch was created and no database changes were made.

Do not upgrade the plan or use the live Auth project as a substitute test database without a separate decision. The fallback is a disposable local Supabase stack if Docker and the Supabase CLI are available in a controlled development environment. Their availability has not yet been verified.

The detailed, non-executable schema/RLS design and negative-test matrix are in `docs/CRM_TENANT_SECURITY_DESIGN.md`. The next implementation gate is to verify local tooling and then create a migration draft only after bootstrap and RLS design review. Production remains untouched.
