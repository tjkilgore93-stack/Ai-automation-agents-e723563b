#!/usr/bin/env bash
set -Eeuo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MIGRATION="$ROOT/../../migrations/20261212000100_create_personal_organization_foundation.sql"
OUT="${ARTIFACT_DIR:-$ROOT/artifacts}"
mkdir -p "$OUT"
command -v psql >/dev/null
MAINTENANCE_URL="$DATABASE_URL"
recreate_db() {
 local db="$1"
 psql "$MAINTENANCE_URL" -X -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS $db WITH (FORCE)" >/dev/null
 psql "$MAINTENANCE_URL" -X -v ON_ERROR_STOP=1 -c "CREATE DATABASE $db" >/dev/null
}
server_version="$(psql "$DATABASE_URL" -X -Atqc 'SHOW server_version_num')"
expected_major="${EXPECTED_PG_MAJOR:-16}"
[[ "$server_version" == "$expected_major"* ]] || { echo "PostgreSQL $expected_major server required; got $server_version"; exit 1; }

run_db() {
 local db="$1" force="$2"
 local url="${DATABASE_URL%/*}/$db"
 recreate_db "$db"
 export DATABASE_URL="$url"
 psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f "$ROOT/bootstrap.sql" >"$OUT/$db-bootstrap.log" 2>&1
 if [[ "$force" == "yes" ]]; then
   psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -c 'ALTER TABLE public.organizations FORCE ROW LEVEL SECURITY; ALTER TABLE public.organization_memberships FORCE ROW LEVEL SECURITY;' >"$OUT/$db-force-rls.log" 2>&1
 fi
 if [[ "$force" == "yes" ]]; then
   set +e
   psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -f "$ROOT/assertions.sql" >"$OUT/$db-assertions.log" 2>&1
   status=$?
   set -e
   if [[ "$status" -eq 0 ]] || ! grep -q '42501' "$OUT/$db-assertions.log"; then
     echo "FORCE RLS comparison did not produce the expected owner-policy denial (SQLSTATE 42501)" >&2
     return 1
   fi
   echo "FORCE RLS result: expected SQLSTATE 42501 for SECURITY DEFINER trigger owner without an applicable INSERT policy" >>"$OUT/$db-assertions.log"
   psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f "$ROOT/force-rls-claims.sql" >"$OUT/$db-force-rls-claims.log" 2>&1
 else
   psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f "$ROOT/assertions.sql" >"$OUT/$db-assertions.log" 2>&1
 fi
}

# Foundation baseline is exercised independently with ordinary RLS and FORCE RLS.
run_db mcp_stage1_ordinary no
run_db mcp_stage1_force yes
export DATABASE_URL="${DATABASE_URL%/*}/mcp_stage1_ordinary"
"$ROOT/concurrency.sh" >"$OUT/concurrency.log" 2>&1

# Clean install: create only auth prerequisites, then apply the exact migration.
clean_db=mcp_stage1_clean
recreate_db "$clean_db"
clean_url="${DATABASE_URL%/*}/$clean_db"
psql "$clean_url" -X -v ON_ERROR_STOP=1 <<'SQL' >"$OUT/clean-prerequisites.log" 2>&1
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid PRIMARY KEY,email text UNIQUE,created_at timestamptz NOT NULL DEFAULT now());
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.sub',true),'' )::uuid,
                 (NULLIF(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid)::uuid
$$;
INSERT INTO auth.users(id,email) VALUES
 ('60000000-0000-0000-0000-000000000001','clean-install@test.invalid');
SQL
psql "$clean_url" -X -v ON_ERROR_STOP=1 -f "$MIGRATION" >"$OUT/clean-migration.log" 2>&1
psql "$clean_url" -X -v ON_ERROR_STOP=1 -c "DO \$\$ BEGIN IF (SELECT count(*) FROM public.organizations WHERE created_by='60000000-0000-0000-0000-000000000001')<>1 OR (SELECT count(*) FROM public.organization_memberships WHERE user_id='60000000-0000-0000-0000-000000000001' AND role='owner' AND status='active')<>1 THEN RAISE EXCEPTION 'clean install backfill failed'; END IF; END \$\$;" >"$OUT/clean-assertions.log" 2>&1

# Drift suite runs one disposable database per mutation. The current migration
# is expected to abort before catalog changes. If it accepts a drift or mutates
# any catalog object, the suite fails and preserves both snapshots.
"$ROOT/run-drift-suite.sh" >"$OUT/drift-suite.log" 2>&1

echo "PostgreSQL $expected_major isolation harness passed; see artifacts in $OUT"
