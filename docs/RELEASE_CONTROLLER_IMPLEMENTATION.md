# Hyperfya Release Controller — Implementation Notes

**Status:** Initial build-only slice; not a deployment controller yet.  
**Implementation branch:** `feat/hyperfya-release-controller-v1`  
**Architecture baseline:** [ONE_CLICK_LAUNCH_ARCHITECTURE.md](ONE_CLICK_LAUNCH_ARCHITECTURE.md)

## Implemented

- `release/registry.json` records the root funnel, static landing assets, and Auth app as discovered applications.
- The registry contains environment-variable names only; it contains no secret values.
- `scripts/validate-release-registry.mjs` enforces disabled production deployment, disabled production migrations, disabled customer-data access, founder approval, approved repository, branch, app-root, provider, and environment allowlists, protected-resource exclusions, environment-variable name format, and preview verification gates.
- `test/release-registry.test.mjs` tests the core safety invariants and is included in the root `npm test` command.
- Corrects a double-escaped email-validation regex in the root API and adds a regression test. It also corrects two Stripe test price IDs that did not match the API's accepted format and updates one stale email-delivery assertion.
- `.github/workflows/hyperfya-preview-release-controller.yml` runs manually or on matching pull requests targeting `main` and is build/evidence only. It validates the registry, installs from the root lockfile, runs root tests, builds static landing assets, generates a candidate Auth lockfile from exact pinned versions, installs with `npm ci`, runs Auth runtime/workspace/error tests, type-checks and builds with placeholder public configuration, and uploads the candidate lockfile as a review artifact, and uploads a commit-bound release record and static build artifact. All third-party actions are pinned to full commit SHAs.

## Deliberate limits

The workflow performs **no preview deployment** because no preview target is currently verified. It does not invoke the existing Pages deployment workflow, apply D1 migrations, access customer data, retrieve secret values, resume or reconfigure Render, change DNS, or deploy production.

Passing registry validation proves only that the safety metadata is internally consistent. It does not establish provider readiness, preview health, or production readiness.

## Remaining blockers

1. Root Render source provenance is unresolved; the configured source URL returned 404 in the connected GitHub context.
2. `auth-app/package-lock.json` is not yet committed. The workflow now generates and tests a candidate lockfile and uploads it for review; committing that artifact remains a separate review step.
3. The Pages configuration contains a placeholder D1 database ID, and its separate deployment workflow applies remote migrations.
4. Auth hosting compatibility and an isolated Worker preview remain unverified.
5. The Render service is billing-suspended; its persistent disk remains protected and untouched.

## Next gates

1. Verify the Render service's intended GitHub repository without changing its service or disk.
2. Add and review a reproducible Auth lockfile using the current pinned package versions.
3. Resolve an isolated Pages preview database/configuration without using production D1.
4. Validate the Auth Worker compatibility path and preview callback flow.
5. Only then enable an isolated preview deployment step for the specific verified application.

Production deployment, DNS changes, production migrations, customer-data movement, paid-service changes, and any Ingestion Engine operation remain separately gated by explicit founder approval for the exact action.
