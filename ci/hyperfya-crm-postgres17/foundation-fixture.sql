-- Run after the exact organization foundation migration.
DO $$ BEGIN
 IF (SELECT count(*) FROM public.organizations)<>3
 OR (SELECT count(*) FROM public.organization_memberships WHERE role='owner' AND status='active')<>3
 THEN RAISE EXCEPTION 'personal organization backfill failed'; END IF;
 IF EXISTS (SELECT 1 FROM auth.users u WHERE NOT EXISTS
 (SELECT 1 FROM public.organizations o JOIN public.organization_memberships m ON m.organization_id=o.id
 WHERE o.created_by=u.id AND o.slug='personal-'||replace(u.id::text,'-','') AND m.user_id=u.id AND m.role='owner' AND m.status='active'))
 THEN RAISE EXCEPTION 'backfill ownership mismatch'; END IF;
END $$;
-- New signup exercises the real trigger.
INSERT INTO auth.users VALUES ('20000000-0000-4000-8000-000000000004');
DO $$ BEGIN
 IF (SELECT count(*) FROM public.organizations)<>4
 OR NOT EXISTS (SELECT 1 FROM public.organizations o JOIN public.organization_memberships m ON m.organization_id=o.id
 WHERE o.created_by='20000000-0000-4000-8000-000000000004' AND o.slug='personal-20000000000040008000000000000004'
 AND m.user_id=o.created_by AND m.role='owner' AND m.status='active')
 THEN RAISE EXCEPTION 'signup trigger failed'; END IF;
END $$;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000004',false);
DO $$ BEGIN
 IF (SELECT count(*) FROM public.organizations)<>1 OR (SELECT count(*) FROM public.organization_memberships)<>1
 THEN RAISE EXCEPTION 'foundation RLS failed'; END IF;
 IF has_table_privilege(current_user,'public.organization_memberships','INSERT,UPDATE,DELETE')
 OR has_table_privilege(current_user,'public.organizations','INSERT,UPDATE,DELETE')
 THEN RAISE EXCEPTION 'foundation write grant exposed'; END IF;
END $$;
RESET ROLE;
-- Two shared organizations retain the identifiers expected by the V3.2 tests.
INSERT INTO public.organizations(id,name,slug,created_by) VALUES
 ('10000000-0000-4000-8000-000000000001','Synthetic A','synthetic-a','20000000-0000-4000-8000-000000000001'),
 ('10000000-0000-4000-8000-000000000002','Synthetic B','synthetic-b','20000000-0000-4000-8000-000000000002');
INSERT INTO public.organization_memberships(organization_id,user_id,role,status) VALUES
 ('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','owner','active'),
 ('10000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002','owner','active'),
 ('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000003','member','suspended');
SELECT set_config('request.jwt.claim.sub','',false);
