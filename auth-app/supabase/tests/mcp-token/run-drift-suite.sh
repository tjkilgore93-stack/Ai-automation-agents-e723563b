#!/usr/bin/env bash
set -Eeuo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MAINTENANCE_URL="$DATABASE_URL"
recreate_db() {
 local db="$1"
 psql "$MAINTENANCE_URL" -X -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS $db WITH (FORCE)" >/dev/null
 psql "$MAINTENANCE_URL" -X -v ON_ERROR_STOP=1 -c "CREATE DATABASE $db" >/dev/null
}
MIGRATION="$ROOT/../../migrations/202612120001_create_personal_organization_foundation.sql"
OUT="${ARTIFACT_DIR:-$ROOT/artifacts}"
mkdir -p "$OUT"
failed=0
record_failure() { echo "$1" | tee -a "$OUT/drift-failures.log"; failed=1; }
for scenario in missing_column unexpected_column wrong_type wrong_nullability missing_fk missing_unique wrong_policy wrong_owner; do
 db="mcp_drift_$scenario"
 recreate_db "$db"
 url="${DATABASE_URL%/*}/$db"
 psql "$url" -X -v ON_ERROR_STOP=1 -f "$ROOT/bootstrap.sql" >"$OUT/$scenario-setup.log" 2>&1
 psql "$url" -X -v ON_ERROR_STOP=1 -c 'ALTER TABLE public.organizations OWNER TO postgres; ALTER TABLE public.organization_memberships OWNER TO postgres; ALTER FUNCTION public.is_active_org_member(uuid) OWNER TO postgres; ALTER FUNCTION public.provision_personal_organization() OWNER TO postgres;' >>"$OUT/$scenario-setup.log" 2>&1
 case "$scenario" in
  missing_column) psql "$url" -X -v ON_ERROR_STOP=1 -c 'ALTER TABLE public.organizations DROP COLUMN name' >>"$OUT/$scenario-setup.log" 2>&1 ;;
  unexpected_column) psql "$url" -X -v ON_ERROR_STOP=1 -c 'ALTER TABLE public.organizations ADD COLUMN drift_extra text' >>"$OUT/$scenario-setup.log" 2>&1 ;;
  wrong_type) psql "$url" -X -v ON_ERROR_STOP=1 -c 'ALTER TABLE public.organizations ALTER COLUMN name TYPE varchar(120)' >>"$OUT/$scenario-setup.log" 2>&1 ;;
  wrong_nullability) psql "$url" -X -v ON_ERROR_STOP=1 -c 'ALTER TABLE public.organizations ALTER COLUMN name DROP NOT NULL' >>"$OUT/$scenario-setup.log" 2>&1 ;;
  missing_fk) psql "$url" -X -v ON_ERROR_STOP=1 -c 'ALTER TABLE public.organization_memberships DROP CONSTRAINT organization_memberships_organization_id_fkey' >>"$OUT/$scenario-setup.log" 2>&1 ;;
  missing_unique) psql "$url" -X -v ON_ERROR_STOP=1 -c 'ALTER TABLE public.organization_memberships DROP CONSTRAINT organization_memberships_organization_id_user_id_key' >>"$OUT/$scenario-setup.log" 2>&1 ;;
  wrong_policy) psql "$url" -X -v ON_ERROR_STOP=1 -c 'DROP POLICY organization_membership_select_self ON public.organization_memberships; CREATE POLICY organization_membership_select_self ON public.organization_memberships FOR SELECT TO authenticated USING (true)' >>"$OUT/$scenario-setup.log" 2>&1 ;;
  wrong_owner) psql "$url" -X -v ON_ERROR_STOP=1 -c 'ALTER TABLE public.organizations OWNER TO anon' >>"$OUT/$scenario-setup.log" 2>&1 ;;
 esac
 psql "$url" -X -v ON_ERROR_STOP=1 -f "$ROOT/drift-tests.sql" -v snapshot_path="$OUT/$scenario-before.json" >"$OUT/$scenario-before.log" 2>&1
 set +e
 psql "$url" -X -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -f "$MIGRATION" >"$OUT/$scenario-migration.log" 2>&1
 status=$?
 set -e
 psql "$url" -X -v ON_ERROR_STOP=1 -f "$ROOT/drift-tests.sql" -v snapshot_path="$OUT/$scenario-after.json" >"$OUT/$scenario-after.log" 2>&1
 if [[ "$status" -eq 0 ]]; then echo "$scenario: migration accepted drift (expected fail-closed rejection)" | tee -a "$OUT/drift-failures.log"; exit 1; fi
 if [[ ! -s "$OUT/$scenario-before.json" || ! -s "$OUT/$scenario-after.json" ]]; then echo "$scenario: missing catalog snapshot" | tee -a "$OUT/drift-failures.log"; exit 1; fi
 cmp -s "$OUT/$scenario-before.json" "$OUT/$scenario-after.json" || { echo "$scenario: catalog changed after failed migration" | tee -a "$OUT/drift-failures.log"; exit 1; }
 case "$scenario" in
  missing_column) grep -q '42703' "$OUT/$scenario-migration.log" || { echo "$scenario: expected SQLSTATE 42703" | tee -a "$OUT/drift-failures.log"; exit 1; } ;;
  missing_unique) grep -q '42P10' "$OUT/$scenario-migration.log" || { echo "$scenario: expected SQLSTATE 42P10" | tee -a "$OUT/drift-failures.log"; exit 1; } ;;
  *) grep -q '55000' "$OUT/$scenario-migration.log" || { echo "$scenario: expected explicit drift SQLSTATE 55000, got another failure" | tee -a "$OUT/drift-failures.log"; exit 1; } ;;
 esac
done
