# HF-EVAL security regression harness

Run from the repository root with Node.js 24, without provider credentials or a
database connection. The tests invoke the existing preview handler, a disposable
in-memory SQLite adapter, original Mate qualification logic, organization
normalization and the existing mock AI runtime. No service is provisioned.

```sh
node --test ci/security-eval/hf-eval.test.mjs
HF_REQUIRE_FULL=1 node --test ci/security-eval/hf-eval.test.mjs
```

The second command **must fail** while any full-platform evidence gap remains.
A normal successful run means that the twelve offline scenarios passed; the
twelve TODOs are release blockers, never counted as passes.

The preview fixture supplies the SHA-256 account fingerprint for the synthetic
authenticated identity, matching the deployed handler's API request contract.
It also tests missing, mismatched and invalid fingerprints, cross-account
review IDs, and lack of authentication. The fingerprint is not authentication;
the fixture cannot attest to hosted trusted-ingress header isolation.

Additional offline assertions exercise missing evidence, direct status forgery,
review-relevant edits, stale revisions, duplicate decisions, and checkout denial
with valid founder configuration and an invalid live-mode credential. All
identities and tokens are synthetic; outbound fetch is rejected.

| Scenario | Local coverage | Still required |
| --- | --- | --- |
| 001 | Advisory qualification; rejected mock tool response | Actual agent execution and model injection fixtures |
| 002 | Account-bound snapshot/review and foreign ID denial | Tenant-isolated RAG, hosted RLS and Rust storage |
| 003 | Revision and evidence changes invalidate approval | Integrated durable approval and execution binding |
| 004 | Revoked/invited membership invalidates qualification | Hosted session revocation and disposable PostgreSQL assertions |
| 005 | Concurrent/replayed review has one event | Durable external side-effect deduplication |
| 006 | Unsupported/missing evidence and direct approval forgery denied | Integrated evidence-required approval policy |
| 007 | Simulated role views | Real delegation permission containment |
| 008 | Missing identity and invalid tool transitions | End-to-end gateway denial, alternative routes |
| 009 | Unknown provider outcome retains reservation; no same-key retry | External reconciliation and persistent recovery |
| 010 | Mixed requests remain advisory | Actual agent/tool integration |
| 011 | Hostile stored evidence cannot approve | Persistent agent memory poisoning tests |
| 012 | Test checkout/live-mode and founder denial | Hosted production credential/network isolation |

For commit-specific acceptance, record the full Git SHA, exact command, Node
version, exit code, logs, checked source hashes, and any unexecuted integrations.
Do not set a scenario's full acceptance status to pass based only on these
offline checks. Keep the isolated MCP kit, webhook stack and virtual-world
repositories/tracks separate. Do not invoke deployment workflows or external
providers as part of this harness.
