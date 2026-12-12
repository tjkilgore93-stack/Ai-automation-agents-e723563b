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
MIGRATION="$ROOT/../../migrations/20261212000100_create_personal_organization_foundation.sql"
OUT="${ARTIFACT_DIR:-$ROOT/artifacts}"
mkdir -p "$OUT"
failed=0
record_failure() {
  echo "$1" | tee -a "$OUT/drift-failures.log"
  failed=1
}
for scenario in missing_column unexpected_column wrong_type wrong_nullability missing_fk missing_unique wrong_policy wrong_owner wrong_check_definition wrong_lookup_index public_select_grant; do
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
    wrong_check_definition) psql "$url" -X -v ON_ERROR_STOP=1 -c 'ALTER TABLE public.organizations DROP CONSTRAINT organizations_name_check; ALTER TABLE public.organizations ADD CONSTRAINT organizations_name_check CHECK (char_length(name) <= 120)' >>"$OUT/$scenario-setup.log" 2>&1 ;;
    wrong_lookup_index) psql "$url" -X -v ON_ERROR_STOP=1 -c 'DROP INDEX public.organization_memberships_user_lookup; CREATE INDEX organization_memberships_user_lookup ON public.organization_memberships (status, organization_id, user_id)' >>"$OUT/$scenario-setup.log" 2>&1 ;;
    public_select_grant) psql "$url" -X -v ON_ERROR_STOP=1 -c 'GRANT SELECT ON public.organizations TO PUBLIC' >>"$OUT/$scenario-setup.log" 2>&1 ;;
  esac
  psql "$url" -X -v ON_ERROR_STOP=1 -f "$ROOT/drift-tests.sql" -v snapshot_path="$OUT/$scenario-before.json" >"$OUT/$scenario-before.log" 2>&1
  set +e
  psql "$url" -X -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -f "$MIGRATION" >"$OUT/$scenario-migration.log" 2>&1
  status=$?
  set -e
  psql "$url" -X -v ON_ERROR_STOP=1 -f "$ROOT/drift-tests.sql" -v snapshot_path="$OUT/$scenario-after.json" >"$OUT/$scenario-after.log" 2>&1
  if [[ "$status" -eq 0 ]]; then
    record_failure "$scenario: migration accepted drift; expected SQLSTATE 55000"
  elif ! grep -q '55000' "$OUT/$scenario-migration.log"; then
    record_failure "$scenario: expected SQLSTATE 55000 but received another failure"
  fi
  if [[ ! -s "$OUT/$scenario-before.json" || ! -s "$OUT/$scenario-after.json" ]]; then
    record_failure "$scenario: missing before/after catalog snapshot"
  elif ! cmp -s "$OUT/$scenario-before.json" "$OUT/$scenario-after.json"; then
    record_failure "$scenario: catalog changed after failed migration"
  fi
done
if [[ "$failed" -ne 0 ]]; then
  exit 1
fi
