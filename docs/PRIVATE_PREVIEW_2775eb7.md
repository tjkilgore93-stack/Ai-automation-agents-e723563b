# Private landing and API preview

This workflow covers the landing site and Pages Functions only. It does not release the Business OS dashboard or Auth app.

## Manual review

Use the existing Deploy Cloudflare Pages Preview workflow on the refactor/hyperfya-layout branch. Leave approved_sha blank for validation only. The review job has no Cloudflare secrets. It builds the original commit 2775eb7afc1a986ad51401222def864fc37dd576 in a separate checkout. The workflow revision is separate from that application commit.

Do not run the workflow on main for this preview. The current main branch has an older workflow and deployment target. Do not push to preview/hyperfya-landing, which is independently configured for automatic builds.

## Before an actual release

The review branch intentionally has no previewApprovalSha and the API is blocked. Only after explicit founder approval and resolution of blockers may a reviewed change record the application SHA in the top-level previewApprovalSha field in release/registry.json and mark both components verified and preview-enabled. The application source remains pinned. The manual approved_sha input must match that SHA. Recheck owner-only access and available free quotas before any dispatch.

The cloudflare-preview GitHub environment needs FOUNDER_EMAIL, CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN. Verify the existing permissions and environment reviewers first. The hosted check needs read access to the Pages project, Access application and reusable policy. A missing or incompatible API response blocks deployment. Do not grant broader permissions to work around a failure.

## After an approved deployment

Verify the generated deployment URL and branch alias both challenge anonymous visitors on /, /health, /api/health and /api/v1/health. Check founder sign-in, JSON health responses and disabled payment and email integrations. Do not submit forms or run migrations as part of these checks. Record the deployment ID, source SHA and authenticated checks before sign-off.
