\set ON_ERROR_STOP on
-- Seed users 1-3 as pre-existing accounts before backfill. Suppress the new-user
-- trigger only for this seed phase; re-enable it before the backfill and User 4.
-- User 2 already owns the expected personal org; User 3 has an external org only.
ALTER TABLE auth.users DISABLE TRIGGER auth_users_provision_personal_org;
INSERT INTO auth.users(id,email) VALUES
 ('10000000-0000-0000-0000-000000000001','u1@test.invalid'),
 ('10000000-0000-0000-0000-000000000002','u2@test.invalid'),
 ('10000000-0000-0000-0000-000000000003','u3@test.invalid'),
 ('10000000-0000-0000-0000-000000000005','u5@test.invalid');
INSERT INTO public.organizations(id,name,slug,created_by) VALUES
 ('20000000-0000-0000-0000-000000000002','User 2 Personal','personal-10000000000000000000000000000002','10000000-0000-0000-0000-000000000002'),
 ('20000000-0000-0000-0000-000000000003','User 3 External','external-user-3','10000000-0000-0000-0000-000000000003'),
 ('20000000-0000-0000-0000-000000000005','User 5 Personal','personal-10000000000000000000000000000005','10000000-0000-0000-0000-000000000005'),
 ('30000000-0000-0000-0000-000000000005','User 5 External','external-user-5','10000000-0000-0000-0000-000000000005');
INSERT INTO public.organization_memberships(organization_id,user_id,role,status) VALUES
 ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','owner','active'),
 ('20000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000003','member','active'),
 ('30000000-0000-0000-0000-000000000005','10000000-0000-0000-0000-000000000005','member','active');
ALTER TABLE auth.users ENABLE TRIGGER auth_users_provision_personal_org;

CREATE TEMP TABLE backfill_counts(pass text PRIMARY KEY, organizations bigint, memberships bigint);
INSERT INTO backfill_counts VALUES ('before',
 (SELECT count(*) FROM public.organizations),(SELECT count(*) FROM public.organization_memberships));

-- Exact backfill block from the current foundation migration.
INSERT INTO public.organizations(name,slug,created_by)
SELECT 'Personal Workspace','personal-'||replace(u.id::text,'-',''),u.id
FROM auth.users u
WHERE NOT EXISTS (
  SELECT 1 FROM public.organization_memberships existing_membership
  WHERE existing_membership.user_id=u.id
)
ON CONFLICT(slug) DO NOTHING;
INSERT INTO public.organization_memberships(organization_id,user_id,role,status)
SELECT o.id,o.created_by,'owner','active'
FROM public.organizations o
WHERE o.created_by IS NOT NULL
 AND o.slug='personal-'||replace(o.created_by::text,'-','')
 AND NOT EXISTS (
   SELECT 1 FROM public.organization_memberships existing_membership
   WHERE existing_membership.user_id=o.created_by
 )
ON CONFLICT(organization_id,user_id) DO NOTHING;
INSERT INTO backfill_counts VALUES ('after_pass_1',
 (SELECT count(*) FROM public.organizations),(SELECT count(*) FROM public.organization_memberships));

-- Second exact pass proves idempotency.
INSERT INTO public.organizations(name,slug,created_by)
SELECT 'Personal Workspace','personal-'||replace(u.id::text,'-',''),u.id
FROM auth.users u
WHERE NOT EXISTS (
  SELECT 1 FROM public.organization_memberships existing_membership
  WHERE existing_membership.user_id=u.id
)
ON CONFLICT(slug) DO NOTHING;
INSERT INTO public.organization_memberships(organization_id,user_id,role,status)
SELECT o.id,o.created_by,'owner','active'
FROM public.organizations o
WHERE o.created_by IS NOT NULL
 AND o.slug='personal-'||replace(o.created_by::text,'-','')
 AND NOT EXISTS (
   SELECT 1 FROM public.organization_memberships existing_membership
   WHERE existing_membership.user_id=o.created_by
 )
ON CONFLICT(organization_id,user_id) DO NOTHING;
INSERT INTO backfill_counts VALUES ('after_pass_2',
 (SELECT count(*) FROM public.organizations),(SELECT count(*) FROM public.organization_memberships));

DO $$
DECLARE b backfill_counts%ROWTYPE; p1 backfill_counts%ROWTYPE; p2 backfill_counts%ROWTYPE;
BEGIN
 SELECT * INTO b FROM backfill_counts WHERE pass='before';
 SELECT * INTO p1 FROM backfill_counts WHERE pass='after_pass_1';
 SELECT * INTO p2 FROM backfill_counts WHERE pass='after_pass_2';
 IF p1.organizations-b.organizations <> 1 OR p1.memberships-b.memberships <> 1 THEN
   RAISE EXCEPTION 'User 1 backfill delta incorrect: before %, pass1 %',b,p1;
 END IF;
 IF p2.organizations<>p1.organizations OR p2.memberships<>p1.memberships THEN
   RAISE EXCEPTION 'Backfill is not idempotent: pass1 %, pass2 %',p1,p2;
 END IF;
 RAISE NOTICE 'backfill counts: before=(%,%), after_pass_1=(%,%), after_pass_2=(%,%)',b.organizations,b.memberships,p1.organizations,p1.memberships,p2.organizations,p2.memberships;
 IF (SELECT count(*) FROM public.organizations
     WHERE created_by='10000000-0000-0000-0000-000000000001'
       AND slug='personal-'||replace('10000000-0000-0000-0000-000000000001','-','')) <> 1 THEN
   RAISE EXCEPTION 'User 1 personal organization predicate failed';
 END IF;
 IF (SELECT count(*) FROM public.organization_memberships m
     JOIN public.organizations o ON o.id=m.organization_id
     WHERE m.user_id='10000000-0000-0000-0000-000000000001'
       AND m.role='owner' AND m.status='active'
       AND o.created_by='10000000-0000-0000-0000-000000000001'
       AND o.slug='personal-'||replace('10000000-0000-0000-0000-000000000001','-','')) <> 1
    OR (SELECT count(*) FROM public.organization_memberships
        WHERE user_id='10000000-0000-0000-0000-000000000001') <> 1 THEN
   RAISE EXCEPTION 'User 1 must have exactly one personal owner membership and one total membership';
 END IF;
 IF (SELECT count(*) FROM public.organizations
     WHERE created_by='10000000-0000-0000-0000-000000000003'
       AND slug='personal-'||replace('10000000-0000-0000-0000-000000000003','-','')) <> 0
    OR (SELECT count(*) FROM public.organizations
        WHERE id='20000000-0000-0000-0000-000000000003'
          AND created_by='10000000-0000-0000-0000-000000000003'
          AND slug='external-user-3') <> 1
    OR (SELECT count(*) FROM public.organization_memberships
        WHERE organization_id='20000000-0000-0000-0000-000000000003'
          AND user_id='10000000-0000-0000-0000-000000000003') <> 1
    OR (SELECT count(*) FROM public.organization_memberships
        WHERE user_id='10000000-0000-0000-0000-000000000003') <> 1 THEN
   RAISE EXCEPTION 'User 3 external-org/no-personal-org invariant failed';
 END IF;
 IF (SELECT count(*) FROM public.organizations WHERE id='20000000-0000-0000-0000-000000000002'
       AND slug='personal-'||replace('10000000-0000-0000-0000-000000000002','-','')) <> 1
    OR (SELECT count(*) FROM public.organization_memberships
        WHERE organization_id='20000000-0000-0000-0000-000000000002'
          AND user_id='10000000-0000-0000-0000-000000000002'
          AND role='owner' AND status='active') <> 1 THEN
   RAISE EXCEPTION 'User 2 pre-seeded organization/membership changed';
 END IF;
 IF (SELECT count(*) FROM public.organizations
     WHERE id='20000000-0000-0000-0000-000000000005'
       AND slug='personal-'||replace('10000000-0000-0000-0000-000000000005','-','')) <> 1
    OR (SELECT count(*) FROM public.organization_memberships
        WHERE organization_id='20000000-0000-0000-0000-000000000005'
          AND user_id='10000000-0000-0000-0000-000000000005') <> 0
    OR (SELECT count(*) FROM public.organization_memberships
        WHERE organization_id='30000000-0000-0000-0000-000000000005'
          AND user_id='10000000-0000-0000-0000-000000000005'
          AND role='member' AND status='active') <> 1
    OR (SELECT count(*) FROM public.organization_memberships
        WHERE user_id='10000000-0000-0000-0000-000000000005') <> 1 THEN
   RAISE EXCEPTION 'User 5 existing external membership/personal-org invariant failed';
 END IF;
END $$;

-- User 4 is inserted only after both backfill passes; the trigger must provision
-- exactly one personal organization and exactly one active owner membership.
INSERT INTO auth.users(id,email) VALUES
 ('10000000-0000-0000-0000-000000000004','u4@test.invalid');
DO $$
BEGIN
 IF (SELECT count(*) FROM public.organizations
     WHERE created_by='10000000-0000-0000-0000-000000000004'
       AND slug='personal-'||replace('10000000-0000-0000-0000-000000000004','-','')) <> 1
 OR (SELECT count(*) FROM public.organization_memberships
     WHERE user_id='10000000-0000-0000-0000-000000000004'
       AND role='owner' AND status='active') <> 1
 OR (SELECT count(*) FROM public.organization_memberships
     WHERE user_id='10000000-0000-0000-0000-000000000004') <> 1 THEN
   RAISE EXCEPTION 'User 4 trigger did not create exactly one personal owner membership';
 END IF;
END $$;

-- Verify both supported JWT claim encodings enforce row isolation.
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',false);
SELECT set_config('request.jwt.claims','',false);
DO $$ BEGIN
 IF (SELECT count(*) FROM public.organization_memberships WHERE user_id='10000000-0000-0000-0000-000000000003') <> 0 THEN
   RAISE EXCEPTION 'sub claim leaked another user membership';
 END IF;
 IF (SELECT count(*) FROM public.organizations WHERE created_by='10000000-0000-0000-0000-000000000003') <> 0 THEN
   RAISE EXCEPTION 'sub claim leaked another user organization';
 END IF;
END $$;
RESET ROLE;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','',false);
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000002","role":"authenticated"}',false);
DO $$ BEGIN
 IF (SELECT count(*) FROM public.organization_memberships WHERE user_id='10000000-0000-0000-0000-000000000001') <> 0 THEN
   RAISE EXCEPTION 'claims JSON leaked another user membership';
 END IF;
 IF (SELECT count(*) FROM public.organization_memberships WHERE user_id='10000000-0000-0000-0000-000000000002') <> 1 THEN
   RAISE EXCEPTION 'claims JSON did not return own membership';
 END IF;
END $$;
RESET ROLE;

-- Duplicate slug and duplicate organization/user key must produce 23505 exactly.
DO $$
DECLARE state text;
BEGIN
 BEGIN
   INSERT INTO public.organizations(name,slug,created_by)
   VALUES('duplicate','personal-10000000000000000000000000000001',
          '10000000-0000-0000-0000-000000000001');
   RAISE EXCEPTION 'duplicate slug unexpectedly succeeded';
 EXCEPTION WHEN unique_violation THEN GET STACKED DIAGNOSTICS state=RETURNED_SQLSTATE;
 END;
 IF state IS DISTINCT FROM '23505' THEN RAISE EXCEPTION 'duplicate slug SQLSTATE %, expected 23505',state; END IF;
 RAISE NOTICE 'duplicate slug SQLSTATE=%',state;
 RAISE NOTICE 'duplicate_slug: SQLSTATE=% expected=23505',state;
 BEGIN
   INSERT INTO public.organization_memberships(organization_id,user_id,role,status)
   VALUES('20000000-0000-0000-0000-000000000002',
          '10000000-0000-0000-0000-000000000002','owner','active');
   RAISE EXCEPTION 'duplicate membership key unexpectedly succeeded';
 EXCEPTION WHEN unique_violation THEN GET STACKED DIAGNOSTICS state=RETURNED_SQLSTATE;
 END;
 IF state IS DISTINCT FROM '23505' THEN RAISE EXCEPTION 'duplicate membership SQLSTATE %, expected 23505',state; END IF;
 RAISE NOTICE 'duplicate membership SQLSTATE=%',state;
 RAISE NOTICE 'duplicate_membership_key: SQLSTATE=% expected=23505',state;
END $$;
