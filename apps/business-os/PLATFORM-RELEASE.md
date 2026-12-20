# Hyperfya Business OS: release gates

This map separates the owner-only preview, staging, and customer launch. It does not authorize a merge or deployment. GitHub is the source of truth for code; the hosted preview is a review surface, not the production database.

| Area | Owner-only preview | Customer release evidence |
| --- | --- | --- |
| Identity and organization | Hosted owner sign-in and account-scoped snapshots; simulated team roles | One canonical organization membership model; invite, join, suspend and revoke tested against a separate staging datastore; no cross-tenant reads or writes |
| Sales and CRM | Lead inbox, consent record, pipeline, deals, meetings, reports | Verify origin, dedupe, consent scope, deletion and retention with test data; prove reports do not treat won deal value as collected revenue |
| Mate and evidence | Workspace summaries, editable drafts, one manually assessed claim and source | Evaluate correctness with known and retrieved evidence, abstention on missing support, and repeated runs over fixtures before enabling autonomous suggestions |
| Team and skills | Planning and simulated role previews | Enforce roles at the API, not just in the view. Triage recommends, Sync reads metadata, Review reads authorized inputs, Release proposes a named action. Neither a skill result nor another agent can grant authority |
| Approval and delivery | Revision-bound decisions; no external send | Bind approval to workspace, actor, recipient, content and expiry; test a fake provider for denial, stale edits, retry, duplicate and uncertain results; require traceable reconciliation |
| Billing and entitlements | Simulated billing and optional Stripe sandbox | Verify sandbox checkout, webhook signatures, test-mode isolation, duplicate events, cancellation, entitlements and reconciliation. Never reuse preview migrations on the production database |
| Deploy and operations | Isolated build and review artifact | Verify staging before opting into production; require exact commit, isolated credentials, mobile walkthrough, health checks and rollback evidence. Keep DNS and mail separate |

## Recommended build order

1. Keep the owner-only workflow working and verify the CI build against its exact commit.
2. Connect the canonical organization identity in isolated staging. Validate memberships before granting any shared access.
3. Migrate CRM and team flows to the canonical tenancy boundary. Verify data migration, rollback, and isolation.
4. Exercise approval, outbox, billing and entitlements with mock or sandbox providers. No live credentials in CI.
5. Open a separately approved pilot only after production readiness and cost are reviewed.

The model can propose actions. A typed server-side policy decides whether to allow each action. Avoid arbitrary shell execution, broad filesystem access, and transitive trust of research, connector or skill output. Only confirmed native state counts as a successful action.
