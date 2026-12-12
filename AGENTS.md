# Hyperfya repository instructions

## Project context
This repository contains multiple Hyperfya surfaces. The root is the legacy/static funnel and Cloudflare Pages candidate. The authentication application lives in `auth-app/` and has its own package manifest and lockfile. Read the relevant package scripts, configuration, tests, and workflow before changing a surface.

## Authority and safety boundaries
- The founder is the final authority. Human approval is required before production deployment, production DNS changes, production secret changes, destructive operations, customer-data access, migrations against shared/production databases, or spending.
- Work in the current feature branch unless explicitly instructed otherwise. Do not merge branches or open/merge a production release without explicit approval.
- Preview deployments must remain isolated and use dedicated preview resources. Never repoint preview configuration at production resources.
- Preserve the separate Ingestion Engine Supabase project. The Hyperfya Auth Supabase project is `yxrspvibmnfgnytijedd`; do not substitute the older Ingestion Engine project.
- Do not create Cloudflare API tokens. Do not request that the founder paste secrets into chat, issues, commits, terminal output, or logs.
- Never print, echo, serialize, or commit secret values. Use environment variables and platform secret stores; logs may report only whether a required variable is present.
- Do not alter production DNS, custom domains, routes, Workers, Pages projects, customer data, or production infrastructure as part of preview work.
- Do not claim an operation succeeded until its tool/command result confirms success.

## Working method
1. Inspect `git status --short --branch`, current branch, recent commits, and relevant files before editing.
2. Preserve unrelated user changes. Never reset, clean, force-push, or overwrite unreviewed work.
3. Make the smallest coherent change. Explain the reason and list touched files.
4. Run the narrowest relevant tests first, then typecheck/build/security checks where practical.
5. Review `git diff --check` and the complete diff before committing.
6. Report exact failures and distinguish code failures from missing credentials, permissions, account configuration, or unavailable infrastructure.
7. Prefer reproducible commands, lockfiles, pinned GitHub Actions by full commit SHA, and documented runtime versions.

## Hyperfya auth preview
- Auth app path: `auth-app/`.
- Preview Worker: `hyperfya-auth-preview`.
- Preview workflow: `.github/workflows/hyperfya-auth-preview-deploy.yml`.
- Preview workflow is intended to run automatically on matching pushes to `feat/hyperfya-auth-vinext-preview` and deploy only the isolated auth preview.
- The workflow uses GitHub environment `cloudflare-preview` secrets named exactly `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Never read or expose their values.
- Cloudflare user API token verification uses `/user/tokens/verify`. A 401 is a credential problem, not a reason to change the endpoint or create another token.
- Supabase public build configuration must use the Hyperfya Auth preview project and publishable key only. Never place a service-role key in client-visible or public build configuration.
- Run auth checks using scripts in `auth-app/package.json`; use `npm ci` with its lockfile.

## Cloudflare and deployment
- Use Cloudflare documentation and installed Cloudflare Skills/MCP for current platform behavior. Verify the target account, zone, environment, and resource before proposing or performing a write.
- Use Wrangler for local development and explicitly isolated preview resources.
- A successful local build is not proof of a successful remote deployment. Verify deployment output and the resulting preview URL/status.
- Keep production deployment, DNS changes, and shared/production migrations disabled unless the founder explicitly approves the exact operation.

## Communication
- Be concise and operational. State what was inspected, changed, tested, and what remains blocked.
- Never report secrets, secret fragments, access tokens, or private customer data.
