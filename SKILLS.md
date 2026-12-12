# Skills and Repository Architecture

## Source of truth

Use these documents and manifests in this order:

- `package.json` and app-specific package manifests: scripts, dependencies, and runtime declarations.
- `.env.example` and `auth-app/.env.example`: environment variable names and defaults.
- `README.md` and app README files: supported setup and local commands.
- `docs/MULTI_APP_MIGRATION.md`: staged application migration steps.
- `docs/ENGINEERING_HANDBOOK.md`: repository-wide engineering and deployment conventions.
- `SKILLS.md`: agent guidance, current layout, and change discipline.

When documentation conflicts with executable configuration or source code, pause and verify; do not silently overwrite established behavior.

## Current implementation

The repository is not currently a monorepo. It contains:

- A Node.js 22+ AI Agent Automation Bootcamp funnel at the repository root, implemented by `app.js`, `server.js`, `package.json`, and the existing test suite.
- A Next.js 16, TypeScript, and Supabase auth application in `auth-app/`.
- Hyperfya landing-page files and assets at the repository root.
- GitHub Actions workflows and deployment configuration for the existing structure.
- Additional components and documents outside the three main web surfaces; inspect them before making broad moves or assumptions.

Do not assume `apps/landing/` or `apps/auth/` exist. They are migration targets, not checked-in application paths.

## Target layout

```text
Ai-automation-agents/
├── apps/
│   ├── landing/       # Verified Hyperfya landing implementation
│   └── auth/          # Next.js + Supabase auth app
├── docs/
├── .github/workflows/
├── package.json       # Existing root funnel, retained independently
└── SKILLS.md
```

This target remains unimplemented. Move files only after the migration inventory and exit conditions in `docs/MULTI_APP_MIGRATION.md` are satisfied.

## Tools and runtimes

- Root funnel: Node.js 22 or newer and npm.
- Auth app: use the engines, scripts, dependencies, and lockfile declared in `auth-app/package.json`.
- Supabase: auth app identity and database configuration. Use preview/staging projects and credentials for non-production testing.
- Stripe and Resend: root funnel server-only integrations. Keep secrets in deployment secret stores.
- GitHub Actions: CI, verification, and release automation.
- Landing page: verify its actual entry point and build method before assigning a framework or package manifest.

## Working rules

- Identify the affected application before changing files: root funnel, landing app, auth app, shared docs, or CI/deployment configuration.
- Keep the root funnel operational throughout restructuring. Preserve its scripts, environment contract, behavior, tests, and deployment configuration unless the task explicitly changes it.
- Treat the landing implementation as unknown until its files and build behavior are inventoried. Move only verified landing assets and source files.
- Preserve app package manifests and lockfile strategies until an explicit workspace decision is reviewed.
- Make migration moves in focused pull requests. Update imports, asset URLs, workflow working directories, path filters, deployment roots, callbacks, and documentation in the same change as the move.
- Keep `main` canonical and use short-lived `feature/*`, `fix/*`, or `docs/*` branches.
- Keep environment secrets out of source control and examples. Use placeholders and provider/GitHub secret stores.
- Distinguish target architecture from implemented architecture in every documentation change.
- Update this file and the engineering handbook when architecture or repository conventions materially change.

## Change quality gates

Before completion, run the smallest relevant checks and increase scope when shared behavior is affected:

1. Root funnel: `npm test` and relevant `.github/workflows` checks.
2. Auth app: inspect `auth-app/package.json`, then run its declared lint/typecheck/test/build scripts.
3. Landing app: use the verified implementation-specific build or validation command.
4. CI/deployment: verify working directories, path filters, build roots, environment names, redirects, and callback URLs.
5. Secrets: confirm no `.env`, credentials, keys, or generated build artifacts were added.
6. Behavior: exercise critical funnel, auth, or landing flows in preview before production rollout.

Do not claim production readiness solely because a merge or build succeeded.

## Documentation map

- `README.md`: repository overview and root application usage.
- `auth-app/README.md`: current auth app setup and behavior.
- `docs/ENGINEERING_HANDBOOK.md`: tools, environments, quality gates, branching, security, and deployment practices.
- `docs/MULTI_APP_MIGRATION.md`: staged migration plan and pull request checklist.
