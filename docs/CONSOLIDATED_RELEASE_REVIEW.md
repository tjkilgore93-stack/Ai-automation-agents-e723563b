# Hyperfya consolidated release review — 2026-12-15

Review-only branch based on main cc37a923d793e995860cabfa7674a1be36ef1975. Combines the exact changed paths from #117 (Cloudflare token preflight), #118 (vinext adapter), #119 (Node unsubscribe), and #120 (organization CRM test kit). All four source PRs were one commit ahead, zero behind main and had no overlapping changed paths. No source PR is merged or closed.

## What is combined

- Auth preview manual token preflight and locked vinext configuration.
- Root Node unsubscribe confirmation and regression test.
- Organization CRM and Mate SQL review candidates, intake overlay, Python sync, and isolated test harness.
- One isolated verification workflow for root tests, static Pages build, PostgreSQL 17 isolation, Next.js build, loopback HTTP, Python and real PostgREST tests, npm audit, vinext build, and deterministic review packaging.

The CRM route is installed only into the disposable test checkout, not tracked application routes. The SQL candidate remains outside automatic migrations. Neither customer AI consent capture nor provider dispatch is enabled. The root funnel, auth app and CRM test kit remain distinct surfaces; this is a single source branch, not a single deployed service. The deterministic archive is the auth/CRM review package, not a complete deployment archive of the monorepo.

## Integrity and acceptance

The original packager pinned the prior auth tree. The new exact expected tree is 9b89441e9301e9186218c27418d843a41d585e06, calculated from the original pinned tree and the six #118 auth blobs. Do not bypass this check. Overlay and archive hashes stay unchanged. The manifest distinguishes prior verified integration evidence from the current untested commit.

Prior isolated run 49349669571 succeeded on the older CRM candidate, not this combined branch. The consolidated workflow is absent from main, so workflow_dispatch cannot start it yet. A push trigger is limited to this exact review branch and this workflow file, to initiate a test-only run without merging. GitHub repository visibility was confirmed public; standard hosted runners are free under GitHub's published terms. Require every job to pass. Account-level runner allocation may still fail. The separate deployment workflows remain manual-only. Review the exact SHA and failures before any merge. The token preflight uses real credentials only in its separate manually triggered deployment workflow; do not dispatch that workflow as part of the build-only gate. Verify owner-only access, trusted origins, isolated database and rollback before any hosted release. No production deployment, migration, secret rotation, DNS, billing or customer data access is authorized by this review.

## Staging configuration follow-up

Previously tested commit: 8ff8843f23132086a4095af74dfc8afeb6122d75 (run 49478591510, all three jobs passed). The registry now describes the candidate Worker hyperfya-auth-preview, committed Auth lockfile and minimum Node 22.23.0 within 22.x. Worker existence and privacy are not verified. Auth target remains explicitly blocked; validation rejects premature activation. Both build workflows use the committed lockfile and loopback build placeholders; the credential preflight stays manual and is not part of automated tests. No deploy command is added. The consolidated workflow validates the registry before root tests. No auth-app tree, migration or test-kit SQL changes; the previous tree guard remains unchanged. Fresh CI required for this follow-up commit.
