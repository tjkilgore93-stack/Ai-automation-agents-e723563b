#!/usr/bin/env bash
set -Eeuo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"
psqlq=(psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -qAt)

# Trigger rollback: execute the real trigger body, record a non-transactional
# marker only after both writes are visible in the transaction, then inject P0001.
"${psqlq[@]}" <<'SQL'
CREATE TEMP SEQUENCE seq_trigger_marker START 1;
CREATE OR REPLACE FUNCTION public.harness_trigger_failure()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE org_id uuid; marker bigint;
BEGIN
 INSERT INTO public.organizations(name,slug,created_by)
 VALUES('Personal Workspace','personal-'||replace(NEW.id::text,'-',''),NEW.id)
 RETURNING id INTO org_id;
 INSERT INTO public.organization_memberships(organization_id,user_id,role,status)
 VALUES(org_id,NEW.id,'owner','active');
 IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id=org_id)
    OR NOT EXISTS (SELECT 1 FROM public.organization_memberships WHERE organization_id=org_id AND user_id=NEW.id) THEN
   RAISE EXCEPTION 'trigger writes not visible before marker';
 END IF;
 marker:=nextval('pg_temp.seq_trigger_marker');
 RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='injected trigger failure after writes';
END $$;
DROP TRIGGER auth_users_provision_personal_org ON auth.users;
CREATE TRIGGER auth_users_provision_personal_org AFTER INSERT ON auth.users
 FOR EACH ROW EXECUTE FUNCTION public.harness_trigger_failure();
DO $$
DECLARE before_marker bigint; after_marker bigint; state text;
BEGIN
 before_marker:=nextval('pg_temp.seq_trigger_marker');
 BEGIN
   INSERT INTO auth.users(id,email) VALUES('40000000-0000-0000-0000-000000000001','rollback-trigger@test.invalid');
 EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS state=RETURNED_SQLSTATE;
 END;
 SELECT last_value INTO after_marker FROM pg_temp.seq_trigger_marker;
 IF state IS DISTINCT FROM 'P0001' THEN RAISE EXCEPTION 'trigger failure state %, expected P0001',state; END IF;
 IF after_marker<=before_marker THEN RAISE EXCEPTION 'trigger marker did not advance'; END IF;
 IF EXISTS(SELECT 1 FROM auth.users WHERE id='40000000-0000-0000-0000-000000000001')
 OR EXISTS(SELECT 1 FROM public.organizations WHERE created_by='40000000-0000-0000-0000-000000000001')
 OR EXISTS(SELECT 1 FROM public.organization_memberships WHERE user_id='40000000-0000-0000-0000-000000000001') THEN
   RAISE EXCEPTION 'trigger rollback left partial rows';
 END IF;
END $$;
SQL

# Mid-backfill rollback: writes become visible, marker advances, then P0001;
# savepoint rollback must remove rows while preserving the sequence marker.
"${psqlq[@]}" <<'SQL'
CREATE TEMP SEQUENCE seq_backfill_marker START 1;
-- Seed a disposable existing user without firing the trigger so the test
-- exercises the same unprovisioned-user state handled by the backfill.
ALTER TABLE auth.users DISABLE TRIGGER auth_users_provision_personal_org;
INSERT INTO auth.users(id,email) VALUES('50000000-0000-0000-0000-000000000005','rollback-backfill@test.invalid');
ALTER TABLE auth.users ENABLE TRIGGER auth_users_provision_personal_org;
DO $$
DECLARE before_marker bigint; after_marker bigint; state text; org_id uuid;
BEGIN
 before_marker:=nextval('seq_backfill_marker');
 BEGIN
   INSERT INTO public.organizations(name,slug,created_by)
   VALUES('rollback backfill','personal-50000000000000000000000000000005',
          '50000000-0000-0000-0000-000000000005')
   RETURNING id INTO org_id;
   INSERT INTO public.organization_memberships(organization_id,user_id,role,status)
   VALUES(org_id,'50000000-0000-0000-0000-000000000005','owner','active');
   IF NOT EXISTS(SELECT 1 FROM public.organizations WHERE id=org_id)
      OR NOT EXISTS(SELECT 1 FROM public.organization_memberships WHERE organization_id=org_id AND user_id='50000000-0000-0000-0000-000000000005') THEN
     RAISE EXCEPTION 'pre-marker organization/membership writes missing';
   END IF;
   PERFORM nextval('seq_backfill_marker');
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='injected mid-backfill failure';
 EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS state=RETURNED_SQLSTATE;
 END;
 SELECT last_value INTO after_marker FROM seq_backfill_marker;
 IF state IS DISTINCT FROM 'P0001' THEN RAISE EXCEPTION 'backfill failure state %, expected P0001',state; END IF;
 IF after_marker<=before_marker THEN RAISE EXCEPTION 'backfill marker did not advance'; END IF;
 IF EXISTS(SELECT 1 FROM public.organizations WHERE created_by='50000000-0000-0000-0000-000000000005')
    OR EXISTS(SELECT 1 FROM public.organization_memberships WHERE user_id='50000000-0000-0000-0000-000000000005') THEN
   RAISE EXCEPTION 'mid-backfill rollback left partial organization or membership';
 END IF;
END; $$;
SQL

# Concurrent duplicate slug race: exactly one transaction commits; the other
# must receive 23505. The winner is cleaned up by the disposable database teardown.
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
set +e
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -q -c "BEGIN; INSERT INTO public.organizations(name,slug,created_by) VALUES('race A','race-concurrent-slug','10000000-0000-0000-0000-000000000001'); SELECT pg_sleep(0.4); COMMIT" >"$tmp/a.log" 2>&1 &
a=$!
sleep 0.05
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -q -c "INSERT INTO public.organizations(name,slug,created_by) VALUES('race B','race-concurrent-slug','10000000-0000-0000-0000-000000000002')" >"$tmp/b.log" 2>&1
b_status=$?
wait "$a"; a_status=$?
set -e
if [[ "$a_status" -eq 0 && "$b_status" -ne 0 ]]; then loser="$tmp/b.log"
elif [[ "$b_status" -eq 0 && "$a_status" -ne 0 ]]; then loser="$tmp/a.log"
else cat "$tmp"/*.log; echo "Expected exactly one concurrent insert to fail"; exit 1; fi
grep -Eq '23505|duplicate key value' "$loser" || { cat "$loser"; echo "Concurrent loser did not report unique violation"; exit 1; }
