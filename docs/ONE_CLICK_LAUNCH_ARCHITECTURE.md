# Hyperfya One-Click Launch — Architecture V1

**Status:** Design baseline / preview-first implementation plan  
**Owner:** Founder, Dynafuse Inc.  
**Source repository:** `tjkilgore93-stack/Ai-automation-agents-e723563b`  
**Branch:** `docs/hyperfya-one-click-launch-v1`  
**Production status:** No production changes authorized by this document.

## 1. Objective

Provide one release controller for the Hyperfya ecosystem. The controller inventories applications, validates their dependencies, builds and tests each independently, deploys isolated previews, and presents an evidence-backed release plan. Production deployment remains a separate, explicit founder authorization step.

"One click" means one orchestrated release request, not an unconditional deploy. The controller must fail closed when an application, environment, dependency, credential reference, data boundary, or rollback plan is unknown.

## 2. Verified inventory and boundaries

Inventory below reflects read-only repository, GitHub, Supabase, and Render inspection on 2026-12-10. It is not a claim that every deployment target is currently healthy.

| Component | Verified source / runtime | Current state | Release treatment |
|---|---|---|---|
| Root funnel | `Ai-automation-agents-e723563b`; Node.js 22+; root `server.js` | Node HTTP service; JSON store at `data/store.json`; Stripe and Resend integrations | Keep on Render until persistent data recovery and replacement storage are verified |
| Public landing assets | Same repository; root HTML/CSS/JS copied to `dist/` by `scripts/build-pages.mjs` | Static build exists; separate from the Node API | Preview-only Pages build; no domain/DNS cutover |
| Hyperfya Auth | `auth-app/`; Next.js 16.4.2; Node.js 22+; Supabase | Separate app; project ID `yxrspvibmnfgnytijedd` | Validate Cloudflare Workers compatibility in isolated preview before selecting production host |
| Hyperfy world/runtime | Separate runtime project; canonical upstream is `hyperfy-xyz/hyperfy` | Not validated as part of this release inventory | Separate service; do not substitute an account fork or deploy until source, runtime, persistence, and host are verified |
| Hyperfya Auth database | Supabase project `yxrspvibmnfgnytijedd` | Active project inspected; migrations and advisors inspected | No production migrations from the launch controller |
| Ingestion Engine | Separate Supabase project / repository boundary | Explicitly protected | Excluded from all automated changes and deployments |
| Render funnel service | Render service `srv-dajs25h42hec73fn6nkg` | Suspended by billing; 1 GB persistent disk mounted at `/opt/render/project/src/data`; auto-deploy configured for `main` | Preserve service and disk; no resume, suspend, disk operation, or configuration mutation |
| Render linked source | `https://github.com/tjkilgore93-stack/ai-agent-automation-funnel` | GitHub lookup returned 404 in the connected account; distinct from the accessible `Ai-automation-agents-e723563b` repository | Hard blocker: resolve repository identity/access before trusting source-to-deploy provenance |

### Verified configuration hazards

1. Root `wrangler.jsonc` contains a placeholder D1 database ID. It is not deploy-ready.
2. The existing Pages workflow runs `d1 migrations apply ... --remote` before deploying. This must not be part of an automatic all-app release path.
3. Root funnel data is persisted in a JSON file on the Render disk. Git history does not establish that lead, order, subscription, or webhook records have been recovered.
4. Render service has auto-deploy enabled for commits to `main`. A later billing reactivation could make a future main-branch commit deploy automatically. Do not change Render settings in this phase.
5. Auth README documents Cloudflare Workers as the intended candidate, but also contains older Vercel deployment checklist text. Resolve the contradictory instructions and validate the beta adapter before choosing a production target.
6. The Auth CI workflow uses a placeholder publishable key for build validation. That is not a live credential and does not prove preview authentication works.
7. The latest inspected GitHub Actions run on the main repository ended with conclusion `action_required`; the reason must be investigated before treating CI as a dependable release gate.

## 3. Hybrid target architecture

- **GitHub:** source of truth, pull requests, CI, immutable commit references, release evidence.
- **Cloudflare Pages:** static landing preview and edge delivery where the static build is appropriate.
- **Cloudflare Workers:** isolated Auth preview only after Next.js 16 compatibility validation. Do not overwrite the existing public website Worker.
- **Render:** preserve the existing Node funnel service and persistent disk until a verified data migration and cutover plan exists.
- **Supabase:** Hyperfya Auth database and identity. Keep Ingestion Engine project isolated. No production schema changes from the controller.
- **Dedicated runtime host:** Hyperfy world only after its canonical source and runtime needs are verified.
- **Stripe / Resend:** application integrations. Use test-mode credentials in preview and keep provider secrets in their approved secret stores.

Each application has its own build root, runtime, environment variable contract, preview endpoint, health checks, release record, and rollback procedure. A monorepo layout is not assumed; the current root and `auth-app/` remain separate deployable units.

## 4. Controller components

### 4.1 Inventory registry

A version-controlled registry records, per application:

- repository URL and approved source ref;
- root directory and runtime version;
- build, test, and artifact commands;
- provider and preview target;
- required environment variable **names** and secret-store references (never secret values);
- dependencies and release ordering;
- health checks, acceptance tests, data classification, and rollback method;
- explicit excluded resources and owner approval requirements.

Registry entries begin as `discovered`, then become `verified` only after an owner-reviewed source/target match.

### 4.2 Release orchestrator

A release request pins every source to an immutable commit SHA and creates a release manifest. It executes these stages:

1. Discover: verify repository, branch, commit, app root, target, and permissions.
2. Preflight: check required variable names, environment separation, provider availability, quotas, and protected-resource exclusions without printing secret values.
3. Build: install from lockfiles and build each app in an isolated job.
4. Test: run unit, integration, type, build, auth, payment-mock, and route acceptance suites as applicable.
5. Security: dependency audit, secret scan, static analysis, artifact provenance, least-privilege review, and policy checks.
6. Preview: deploy only to isolated preview targets using preview credentials and non-production data.
7. Verify: run health checks and application-level smoke tests against each preview.
8. Plan: produce a release summary containing commits, artifact digests, test evidence, differences, risks, expected provider actions, and rollback plan.
9. Authorize: require a new, explicit founder approval bound to this exact release manifest and target.
10. Deploy: only after approval, deploy in dependency order with health gates between components.
11. Observe / rollback: monitor post-deploy health; stop subsequent releases on failure and execute only a pre-approved, tested rollback procedure.

### 4.3 Release state machine

`DRAFT → PREFLIGHTED → BUILT → TESTED → SECURITY_VERIFIED → PREVIEW_DEPLOYED → PREVIEW_VERIFIED → AWAITING_FOUNDER_APPROVAL → APPROVED → DEPLOYING → HEALTHY`

Any failed or unknown condition transitions to `BLOCKED`. A changed commit, target, environment, migration, or artifact invalidates the prior approval and requires a new release manifest and approval.

### 4.4 Approval policy

The controller may automatically perform read-only discovery, local builds, tests, static analysis, and isolated preview deployments when their targets and credentials are verified.

It must stop for explicit founder approval before:
- any production deployment or production traffic shift;
- production DNS, custom-domain, routing, or Worker binding changes;
- production database migrations or customer-data movement;
- destructive, irreversible, or permission-changing operations;
- resuming or changing paid services, increasing resource plans, or incurring new spend;
- changing billing, payment provider configuration, or live webhooks;
- touching the Ingestion Engine project or any resource not in the approved registry.

Approval is per release, exact commit set, target, migration set, and action. General project approval is not a standing production authorization.

## 5. Release ordering and dependency graph

1. Repository and source provenance checks.
2. Shared build/test tooling and static landing preview.
3. Auth preview runtime compatibility and Supabase auth acceptance tests.
4. Funnel preview only after the Render data/persistence boundary is understood; until then, run tests and build without a production-data dependency.
5. Hyperfy runtime validation as a separately managed service.
6. Cross-application integration smoke tests.
7. Founder release review.
8. Production release, only if separately approved.

A component failure blocks dependent components, not unrelated read-only checks. The controller must not infer that a successful static build proves a database, payment webhook, authentication callback, or production service is healthy.

## 6. Data and rollback requirements

- Preserve Render's existing 1 GB disk and its contents. No deletion, recreation, mount changes, or migration until a verified export, integrity check, backup, and restore test exist.
- Treat Render's JSON store as potentially containing business-critical leads, orders, subscriptions, and processed webhook IDs.
- Preview must use isolated storage and test Stripe/Resend credentials. Never point preview at production records.
- For any later storage migration, define record counts, checksums, idempotency, replay protection, reconciliation, cutover window, and tested restore path before approval.
- Roll back application artifacts to the last known-good immutable commit. Database rollback must be a separately reviewed forward-fix or restore plan; do not assume schema rollback is safe.
- Retain release manifests, build artifacts, approval records, health evidence, and incident logs.

## 7. Initial implementation milestones

### M0 — Inventory and safety baseline
- Resolve Render repository mismatch.
- Confirm exact app/repository mapping and canonical Hyperfy source.
- Capture service/disk metadata and data-retention constraints without accessing secret values or customer records.
- Confirm preview targets and secret-store ownership.

### M1 — Preview-only controller
- Add validated app registry and schema.
- Add workflow that validates the registry and produces a release manifest.
- Build/test applications independently.
- Add preview deployment jobs only for verified preview targets.
- Explicitly exclude production secrets, DNS, remote production migrations, Render resume, and paid plan changes.

### M2 — Verification and audit
- Add health checks, smoke tests, security checks, artifact digest, approval record, and rollback metadata.
- Make failures block dependent jobs.
- Add release summary suitable for mobile review.

### M3 — Production gate (disabled by default)
- Implement exact-manifest founder approval.
- Add environment/target binding and approval expiry/invalidation.
- Add staged deployment and post-deploy verification.
- Keep production execution disabled until the founder separately approves the concrete release and recovery plan.

## 8. Acceptance criteria for V1

- Registry validation rejects unknown repositories, branches, app roots, providers, and environment names.
- Every build is pinned to a commit SHA and uses the app's lockfile.
- Preview secrets and data are demonstrably separate from production.
- No workflow can apply remote production migrations as an incidental build step.
- Production deploy jobs are disabled or fail closed without a valid, release-specific founder approval.
- A changed source SHA or target invalidates approval.
- The Render service and persistent disk remain unchanged during M0/M1.
- Ingestion Engine project remains untouched.
- Each preview has a verified health endpoint and app-specific smoke tests.
- The release record contains exact test outcomes, artifact digests, unresolved risks, and rollback instructions.
- The controller never reports success for a skipped, unavailable, or unverified check.

## 9. Current blockers / decisions

| Blocker | Required resolution |
|---|---|
| Render source repository returns 404 in connected GitHub context | Restore access or confirm the correct repository URL and permissions |
| Render service is billing-suspended | Founder reviews billing separately; controller must not resume it |
| Render persistent disk contains unknown business data | Owner-approved data recovery and restore evidence before migration |
| D1 database ID is placeholder | Create/identify an isolated preview D1 target only after account/target verification |
| Existing Pages workflow applies remote migrations | Replace with separated local/preview/production migration gates in a reviewed change |
| Auth hosting docs conflict; vinext is beta | Run compatibility assessment and preview tests before selecting host |
| GitHub Actions latest run requires action | Diagnose runner/account/workflow prerequisite |
| Hyperfy canonical runtime not included in current connected repo inventory | Verify upstream source and service requirements before registering deployment |

## 10. Explicit non-actions in this phase

No production deployment, DNS change, production database migration, Render resume/suspend/configuration change, persistent disk operation, customer-data read/copy, secret-value retrieval, billing change, purchase, or Ingestion Engine modification is authorized by this architecture.
