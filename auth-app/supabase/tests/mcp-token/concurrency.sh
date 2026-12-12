#!/usr/bin/env bash
set -Eeuo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"
psqlq=(psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -At)

# Replace only the function body in this disposable database. The existing
# auth.users trigger remains attached to the production function name and path.
# The test version performs the real writes, verifies them, advances a
# non-transactional marker, then injects P0001.
"${psqlq[@]}" <<'SQL'
CREATE SEQUENCE public.harness_seq_trigger_marker START 1;
GRANT USAGE ON SEQUENCE public.harness_seq_trigger_marker TO stage1_owner;
CREATE OR REPLACE FUNCTION public.provision_personal_organization()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE new_organization_id uuid;
BEGIN
 INSERT INTO public.organizations(name,slug,created_by)
 VALUES('Personal Workspace','personal-'||replace(NEW.id::text,'-',''),NEW.id)
 RETURNING id INTO new_organization_id;
 INSERT INTO public.organization_memberships(organization_id,user_id,role,status)
 VALUES(new_organization_id,NEW.id,'owner','active');
 IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id=new_organization_id)
    OR NOT EXISTS (SELECT 1 FROM public.organization_memberships WHERE organization_id=new_organization_id AND user_id=NEW.id) THEN
   RAISE EXCEPTION 'trigger writes not visible before marker';
 END IF;
 PERFORM nextval('public.harness_seq_trigger_marker');
 RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='injected trigger failure after verified writes';
 RETURN NEW;
END;
$$;
DO $$
DECLARE before_marker bigint; after_marker bigint; state text;
BEGIN
 before_marker:=nextval('public.harness_seq_trigger_marker');
 BEGIN
   INSERT INTO auth.users(id,email) VALUES('40000000-0000-0000-0000-000000000001','rollback-trigger@test.invalid');
 EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS state=RETURNED_SQLSTATE;
 END;
 SELECT last_value INTO after_marker FROM public.harness_seq_trigger_marker;
 IF state IS DISTINCT FROM 'P0001' THEN RAISE EXCEPTION 'trigger failure state %, expected P0001',state; END IF;
 IF after_marker<=before_marker THEN RAISE EXCEPTION 'trigger marker did not advance'; END IF;
 IF EXISTS(SELECT 1 FROM auth.users WHERE id='40000000-0000-0000-0000-000000000001')
 OR EXISTS(SELECT 1 FROM public.organizations WHERE created_by='40000000-0000-0000-0000-000000000001')
 OR EXISTS(SELECT 1 FROM public.organization_memberships WHERE user_id='40000000-0000-0000-0000-000000000001') THEN
   RAISE EXCEPTION 'trigger rollback left partial rows';
 END IF;
 RAISE NOTICE 'trigger_rollback: SQLSTATE=% marker_before=% marker_after=% auth_users=0 organizations=0 memberships=0',
   state,before_marker,after_marker;
END;
$$;

-- Restore the exact production trigger function body before proceeding.
CREATE OR REPLACE FUNCTION public.provision_personal_organization()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE new_organization_id uuid;
BEGIN
 INSERT INTO public.organizations(name,slug,created_by)
 VALUES('Personal Workspace','personal-'||replace(NEW.id::text,'-',''),NEW.id)
 RETURNING id INTO new_organization_id;
 INSERT INTO public.organization_memberships(organization_id,user_id,role,status)
 VALUES(new_organization_id,NEW.id,'owner','active');
 RETURN NEW;
END;
$$;
DROP SEQUENCE public.harness_seq_trigger_marker;
DO $$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM pg_trigger
   WHERE tgrelid='auth.users'::regclass
     AND tgname='auth_users_provision_personal_org'
     AND tgfoid='public.provision_personal_organization()'::regprocedure
     AND NOT tgisinternal
 ) THEN
   RAISE EXCEPTION 'auth.users trigger was not preserved/restored';
 END IF;
END;
$$;
SQL

# Mid-backfill rollback: a seeded existing user has no personal organization.
# Both organization and membership writes must be visible before nextval/P0001.
"${psqlq[@]}" <<'SQL'
CREATE SEQUENCE public.harness_seq_backfill_marker START 1;
ALTER TABLE auth.users DISABLE TRIGGER auth_users_provision_personal_org;
INSERT INTO auth.users(id,email) VALUES('50000000-0000-0000-0000-000000000005','rollback-backfill@test.invalid');
ALTER TABLE auth.users ENABLE TRIGGER auth_users_provision_personal_org;
DO $$
DECLARE before_marker bigint; after_marker bigint; state text; org_id uuid;
BEGIN
 before_marker:=nextval('public.harness_seq_backfill_marker');
 BEGIN
   INSERT INTO public.organizations(name,slug,created_by)
   SELECT 'Personal Workspace','personal-'||replace(users.id::text,'-',''),users.id
   FROM auth.users users
   WHERE users.id='50000000-0000-0000-0000-000000000005'
     AND NOT EXISTS (
       SELECT 1 FROM public.organization_memberships existing_membership
       WHERE existing_membership.user_id=users.id
     )
   ON CONFLICT(slug) DO NOTHING;
   INSERT INTO public.organization_memberships(organization_id,user_id,role,status)
   SELECT organizations.id,organizations.created_by,'owner','active'
   FROM public.organizations
   WHERE organizations.created_by='50000000-0000-0000-0000-000000000005'
     AND organizations.slug='personal-'||replace(organizations.created_by::text,'-','')
     AND NOT EXISTS (
       SELECT 1 FROM public.organization_memberships existing_membership
       WHERE existing_membership.user_id=organizations.created_by
     )
   ON CONFLICT(organization_id,user_id) DO NOTHING;
   SELECT id INTO org_id FROM public.organizations
   WHERE created_by='50000000-0000-0000-0000-000000000005'
     AND slug='personal-'||replace('50000000-0000-0000-0000-000000000005','-','');
   IF NOT EXISTS(SELECT 1 FROM public.organizations WHERE id=org_id)
      OR NOT EXISTS(SELECT 1 FROM public.organization_memberships WHERE organization_id=org_id AND user_id='50000000-0000-0000-0000-000000000005') THEN
     RAISE EXCEPTION 'pre-marker organization/membership writes missing';
   END IF;
   PERFORM nextval('public.harness_seq_backfill_marker');
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='injected mid-backfill failure';
 EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS state=RETURNED_SQLSTATE;
 END;
 SELECT last_value INTO after_marker FROM public.harness_seq_backfill_marker;
 IF state IS DISTINCT FROM 'P0001' THEN RAISE EXCEPTION 'backfill failure state %, expected P0001',state; END IF;
 IF after_marker<=before_marker THEN RAISE EXCEPTION 'backfill marker did not advance'; END IF;
 IF EXISTS(SELECT 1 FROM public.organizations WHERE created_by='50000000-0000-0000-0000-000000000005')
    OR EXISTS(SELECT 1 FROM public.organization_memberships WHERE user_id='50000000-0000-0000-0000-000000000005') THEN
   RAISE EXCEPTION 'mid-backfill rollback left partial organization or membership';
 END IF;
 RAISE NOTICE 'mid_backfill_rollback: SQLSTATE=% marker_before=% marker_after=% organizations=0 memberships=0',
   state,before_marker,after_marker;
END;
$$;
DROP SEQUENCE public.harness_seq_backfill_marker;
SQL

# Concurrent duplicate slug race: one transaction commits; the other must
# fail with exact SQLSTATE 23505. Both sessions use seeded valid user IDs.
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
set +e
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -q -c "BEGIN; INSERT INTO public.organizations(name,slug,created_by) VALUES('race A','race-concurrent-slug','10000000-0000-0000-0000-000000000001'); SELECT pg_sleep(0.4); COMMIT" >"$tmp/a.log" 2>&1 &
a=$!
sleep 0.05
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -q -c "INSERT INTO public.organizations(name,slug,created_by) VALUES('race B','race-concurrent-slug','10000000-0000-0000-0000-000000000002')" >"$tmp/b.log" 2>&1
b_status=$?
wait "$a"; a_status=$?
set -e
if [[ "$a_status" -eq 0 && "$b_status" -ne 0 ]]; then loser="$tmp/b.log"; winner=A; loser_name=B
elif [[ "$b_status" -eq 0 && "$a_status" -ne 0 ]]; then loser="$tmp/a.log"; winner=B; loser_name=A
else cat "$tmp"/*.log; echo "Expected exactly one concurrent insert to fail"; exit 1; fi
grep -q '23505' "$loser" || { cat "$tmp"/*.log; echo "Concurrent loser did not report SQLSTATE 23505"; exit 1; }
echo "concurrent_slug_race: winner=$winner loser=$loser_name SQLSTATE=23505"
