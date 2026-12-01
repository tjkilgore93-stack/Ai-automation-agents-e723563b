# Hyperfya Auth — Local Supabase Test Runbook

Status: preparation guide. No local commands have been run and no database has been started.

## Goal

Create a disposable local Supabase environment for CRM schema and Row Level Security (RLS) testing. The target is the existing `auth-app/` application and its migration directory:

`auth-app/supabase/migrations/`

Do not point local tooling at the hosted Hyperfya Auth project. Do not use the older Ingestion Engine project.

## 1. Prerequisites to verify on the development machine

- Docker Desktop (Windows/macOS) or Docker Engine (Linux), running and able to start containers.
- Supabase CLI available through the project's approved installation method.
- Node.js version 22 or newer for the Auth app.
- Git working tree on branch `feature/founder-crm-speed-to-lead`.
- Sufficient free disk space for local Postgres, Auth, REST, Studio, and supporting containers.

Commands to record versions:

```sh
docker --version
docker info
npx supabase --version
node --version
npm --version
git status --short --branch
```

If Docker is unavailable, stop here. Do not switch to the hosted production Auth database as a substitute.

## 2. Initialize local Supabase configuration carefully

First inspect whether `auth-app/supabase/config.toml` exists. The repository review did not find it on `main`.

If it is still absent, initialize the CLI from the Auth app directory, not the repository root:

```sh
cd auth-app
npx supabase init
```

This creates local Supabase configuration. Review the generated `supabase/config.toml` before starting containers. Do not link the directory to a hosted project and do not run `supabase db push`.

Confirm the existing migration is present:

```sh
ls supabase/migrations
```

Expected existing migration:
`202610200001_create_profiles_with_owner_rls.sql`

## 3. Start a disposable local stack

From `auth-app/`:

```sh
npx supabase start
npx supabase status
```

Record the local API URL, local database URL, and local anon/publishable key from the CLI output in a local-only environment file if the application needs them.

Never commit local secrets, generated credentials, or `.env.local`.

Do not run `supabase link`, `supabase db push`, or commands targeting the hosted project as part of this test runbook.

## 4. Apply only local migrations

After confirming the CLI is operating against its local stack:

```sh
npx supabase db reset
```

This rebuilds the local database from the repository migrations. It is destructive to the local database only. Verify the target is the local container before running it.

Confirm the existing `public.profiles` table and its RLS policies locally before adding CRM DDL.

## 5. Add database tests after the migration draft is reviewed

Create SQL tests under:

`auth-app/supabase/tests/`

Use synthetic identities and records only. The test harness must exercise database access as `anon` and `authenticated`, not merely as `postgres` or `service_role`.

Minimum negative tests:

- Tenant A cannot SELECT tenant B's contacts, leads, or events.
- Tenant A cannot UPDATE or DELETE tenant B's records.
- A user cannot INSERT a row into a workspace without active membership.
- A user cannot move a row to another workspace by changing `workspace_id`.
- A founder JWT claim without an active membership grants no CRM data access.
- User-editable `user_metadata` cannot grant founder permissions.
- Suspended and revoked memberships grant no access.
- Employee cannot perform founder-only membership administration.
- Authenticated users cannot UPDATE or DELETE append-only lead events.
- A lead cannot reference a contact from another workspace.
- Unauthenticated callers cannot execute bootstrap or role-management functions.
- Duplicate intake idempotency keys do not create duplicate leads/events.
- Concurrent owner-removal attempts cannot remove the last active founder.

Do not write a passing test that uses elevated database privileges for the operation under test; elevated setup may create fixtures, but assertions must run under the intended application role and JWT claims.

## 6. Run the existing application checks

From `auth-app/`:

```sh
npm ci
npm run typecheck
npm run test:workspace
npm run test:runtime
npm run build
```

From the repository root, separately preserve the existing funnel checks:

```sh
npm ci
npm test
```

Use the lockfile that is actually present. If `npm ci` fails because no npm lockfile is tracked for that app, do not silently replace it with `npm install`; record the missing-lockfile issue and agree on dependency-lock policy first.

## 7. Evidence to capture

Before calling the local environment ready, record:

- OS and version.
- Docker version and successful `docker info`.
- Supabase CLI version.
- Local `supabase status` output with credentials redacted.
- Migration reset result.
- Existing Auth app test results.
- Database RLS test results, including the identity/role used for each test.
- Confirmation that no hosted project was linked or modified.

Do not paste access tokens, database passwords, service-role keys, or full local connection strings into GitHub issues or commits.

## 8. Stop conditions

Stop and report the blocker if:

- Docker cannot start or has insufficient resources.
- Supabase CLI is unavailable.
- The CLI reports a linked/remote project unexpectedly.
- A command would apply DDL to a hosted project.
- Existing migration history differs from the reviewed baseline.
- A test requires broadening production grants or disabling RLS.
- The proposed security-definer helper cannot be proven to have the intended owner and privilege behavior.

## Current status

- Repository inspection found no tracked `auth-app/supabase/config.toml` on `main`.
- No evidence is available yet that Docker or the Supabase CLI is installed on the user's development machine.
- This guide does not create configuration, start containers, apply migrations, or connect to any hosted project.
- Hosted Hyperfya Auth and the older Ingestion Engine project remain untouched.
