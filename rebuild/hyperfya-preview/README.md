# Hyperfya Business OS • private preview 14 (review candidate)

This directory is an additive candidate for tjkilgore93-stack/Ai-automation-agents-e723563b under rebuild/hyperfya-preview. It preserves the existing rebuild/funnel-v1 service. Source snapshot 838cffa5130b415d7a9b6a1ab30bf1c16aa89d83. The proposed GitHub workflow runs verification only. No live data, credentials or deployment settings are included.

## Verify locally
Use Bash and Node 24. From this directory run the following commands.

    bash scripts/build.sh
    node scripts/validate-artifact.mjs
    node scripts/check.mjs

The build only replaces this directory's generated dist folder. Tests use in-memory SQLite, fake users, a simulated DOM and mocked Stripe. They never require real credentials. The placeholder manifest is for local builds only.

## Integration boundaries
The private Worker requires trusted ChatGPT Sites sign-in and its DB binding. Never expose the Worker behind a server that accepts identity headers from clients. The private account profile is optional and does not provide an independent password login. Workspace snapshots are scoped by account with revision checks. The signup inbox is account-wide. Linked deals use a pseudonymous reference, not an email address. Removing a signup leaves deal notes and history. Draft approval records a decision only.

The separate Node/PostgreSQL candidate at PR 111 (321025cbdffc955070dc076a93984b6b2980fb1c) owns its own orders, webhooks and outbox. Never run its migrations on the preview DB. Before integrating, select one verified identity and membership system, reconcile consent and deletion rules, define the payment event and entitlement contract, and test in separate staging with Stripe sandbox and a fake email provider. Keep customer registration, shared workspaces, external messaging and billing disabled until reviewed. Verify on two real devices before rollout.

## Acceptance walkthrough
Submit a sample update request. Open the lead inbox and create a deal for the current workspace. Open its pipeline card, add a note and meeting date, then save. Save a follow-up for review. Approve it, change its stage and confirm review is required again. Inspect Reports for the meeting and won value by source. Reload and verify that another workspace does not inherit the deal.

## Message reviews
The server checks the current account, snapshot revision and pending draft before recording a decision. No message delivery is implemented. Update signup status is informational only. Decisions from earlier versions are retained. Test stale decisions and consent removal in isolation.

## Version 13 foundation
Team role previews use the signed-in owner's saved snapshot. Manager sees all task titles, Contributor sees assigned titles and Viewer sees summary counts only. These are simulated views. No grants, shared access or invitations are issued. Dashboard requests carry an account fingerprint to detect a changed sign-in. Trusted authentication still comes from the hosting platform.

Run bash scripts/verify.sh in this directory to execute the same checks as CI. The generated review archive has no live hosting identity. The workflow uploads that archive and its SHA-256 digest for three days. No publishing step is present.

## Version 14 evidence and review hardening

A draft can carry one factual claim, an HTTPS source URL, a supporting passage and an owner-entered assessment. Approval requires Supported evidence, including drafts without earlier evidence. This is manual assessment, not automated fact checking. Edits require fresh review. Controls are locked during a pending decision and quoted company labels are escaped.

Paper-link import accepts Europe PMC article and arXiv abstract URLs. Direct paper search is off unless PAPER_SEARCH_ENABLED is explicitly true; keep it off until an isolated hosted check. No message is sent, live billing enabled, shared access granted, or production database changed. Run the existing Node 24 verification workflow. See PAPER-SEARCH.md and PLATFORM-RELEASE.md.

## Owner-preview request hardening

Every API request must match the fingerprint obtained from the trusted identity endpoint.
The landing page captures that fingerprint when loaded, rejecting saves after account
switching. JSON bodies are limited by streamed byte counts before parsing. Duplicate
deal identifiers within a workspace are rejected rather than ambiguously linked to reviews.

Run the regular verification script, then the optional real-browser test using Playwright
and a locally installed Chromium binary:

    bash scripts/verify.sh
    CHROMIUM_PATH=/path/to/chromium node scripts/mobile-smoke.mjs

The browser test uses a loopback-only HTTP server, disposable SQLite and simulated
identity. The hosted identity provider and cloud DB are not exercised by this test.

## Founder checkout protection

The optional test checkout is disabled until the trusted server environment specifies
HYPERFYA_FOUNDER_USER_ID. The verified founder receives complimentary access and
checkout POST returns 409 before contacting Stripe. Other identities may use a
configured test-mode key only. Stripe idempotency keys are scoped to the authenticated
identity and the attempt UUID; the UI never grants complimentary status itself.
Sample subscription simulations remain available and are not real payments or trials.
No live provider, identity setting or billing configuration is changed by this patch.
