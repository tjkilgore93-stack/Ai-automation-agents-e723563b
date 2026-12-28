-- Test-only transaction after the original Mate persistence fixtures.
-- Two real synthetic tenant records; no production migration.
BEGIN;
INSERT INTO public.crm_lead_sources(id,organization_id,name,source_key_hash,enabled,allowed_origins) VALUES
 ('30000000-0000-4000-8000-000000000094','10000000-0000-4000-8000-000000000001','R4 A',repeat('4',64),true,ARRAY['https://a.example']),
 ('30000000-0000-4000-8000-000000000095','10000000-0000-4000-8000-000000000002','R4 B',repeat('5',64),true,ARRAY['https://b.example']);
INSERT INTO public.crm_leads(id,organization_id,source_id,event_key,email,service_requested,message,origin,service_consent) VALUES
 ('40000000-0000-4000-8000-000000000094','10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000094','r4-tenant-a-fixture','r4a@example.invalid','Consulting','R4 tenant A','https://a.example',true),
 ('40000000-0000-4000-8000-000000000095','10000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000095','r4-tenant-b-fixture','r4b@example.invalid','Consulting','R4 tenant B','https://b.example',true);

SET LOCAL ROLE service_role;
DO $r4$
DECLARE
 a uuid := '20000000-0000-4000-8000-000000000001';
 b uuid := '20000000-0000-4000-8000-000000000002';
 oa uuid := '10000000-0000-4000-8000-000000000001';
 ob uuid := '10000000-0000-4000-8000-000000000002';
 la uuid := '40000000-0000-4000-8000-000000000094';
 lb uuid := '40000000-0000-4000-8000-000000000095';
 s jsonb; aid uuid; bid uuid;
BEGIN
 IF mate_private.set_enabled(a,oa,true)<>1 OR mate_private.set_enabled(b,ob,true)<>1 THEN RAISE EXCEPTION 'R4 settings fixture'; END IF;
 IF mate_private.record_consent(a,oa,la,0,true,'50000000-0000-4000-8000-000000000094')<>1
 OR mate_private.record_consent(b,ob,lb,0,true,'50000000-0000-4000-8000-000000000095')<>1 THEN RAISE EXCEPTION 'R4 consent fixture'; END IF;
 s:=mate_private.load_snapshot(a,oa,la);
 PERFORM set_config('hyperfya.r4_hash',s->>'snapshotHash',true);
 aid:=mate_private.save_assessment(a,oa,la,1,1,s->>'snapshotHash',true,true,true,false);
 s:=mate_private.load_snapshot(b,ob,lb);
 bid:=mate_private.save_assessment(b,ob,lb,1,1,s->>'snapshotHash',true,true,true,false);
 IF aid IS NULL OR bid IS NULL OR aid=bid THEN RAISE EXCEPTION 'R4 positive assessment fixture'; END IF;
 IF mate_private.current_assessment(a,oa,la)->>'id' IS DISTINCT FROM aid::text THEN RAISE EXCEPTION 'R4 owner baseline'; END IF;
END
$r4$;

SELECT set_config('hyperfya.r4_org','10000000-0000-4000-8000-000000000001',true),
 set_config('hyperfya.r4_lead','40000000-0000-4000-8000-000000000094',true),
 set_config('hyperfya.r4_include_setting','true',true);
SELECT set_config('hyperfya.r4_actor','20000000-0000-4000-8000-000000000002',true),set_config('hyperfya.r4_scenario','foreign-owner',true);
\ir r4-mate-denial-check.sql
SELECT set_config('hyperfya.r4_actor','',true),set_config('hyperfya.r4_scenario','missing-actor',true);
\ir r4-mate-denial-check.sql
SELECT set_config('hyperfya.r4_actor','20000000-0000-4000-8000-000000000001',true),
 set_config('hyperfya.r4_lead','40000000-0000-4000-8000-000000000095',true),
 set_config('hyperfya.r4_include_setting','false',true),set_config('hyperfya.r4_scenario','foreign-lead',true);
\ir r4-mate-denial-check.sql
SELECT set_config('hyperfya.r4_lead','40000000-0000-4000-8000-000000000094',true),set_config('hyperfya.r4_include_setting','true',true);

RESET ROLE;
UPDATE public.organization_memberships SET status='active',role='member'
 WHERE organization_id='10000000-0000-4000-8000-000000000001' AND user_id='20000000-0000-4000-8000-000000000003';
SET LOCAL ROLE service_role;
SELECT set_config('hyperfya.r4_actor','20000000-0000-4000-8000-000000000003',true),set_config('hyperfya.r4_scenario','active-member-not-operator',true);
\ir r4-mate-denial-check.sql
RESET ROLE;
UPDATE public.organization_memberships SET role='admin'
 WHERE organization_id='10000000-0000-4000-8000-000000000001' AND user_id='20000000-0000-4000-8000-000000000003';
SET LOCAL ROLE service_role;
DO $r4$ BEGIN
 IF mate_private.current_assessment('20000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000094') IS NULL
 THEN RAISE EXCEPTION 'R4 admin positive control'; END IF;
END $r4$;
RESET ROLE;
UPDATE public.organization_memberships SET status='suspended'
 WHERE organization_id='10000000-0000-4000-8000-000000000001' AND user_id='20000000-0000-4000-8000-000000000001';
SET LOCAL ROLE service_role;
SELECT set_config('hyperfya.r4_actor','20000000-0000-4000-8000-000000000001',true),set_config('hyperfya.r4_scenario','suspended-owner',true);
\ir r4-mate-denial-check.sql
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000001',true);
DO $r4$ BEGIN
 IF EXISTS(SELECT 1 FROM public.crm_leads) OR EXISTS(SELECT id FROM public.crm_lead_sources)
 THEN RAISE EXCEPTION 'R4 suspended identity sees records'; END IF;
END $r4$;
RESET ROLE;
UPDATE public.organization_memberships SET status='invited'
 WHERE organization_id='10000000-0000-4000-8000-000000000001' AND user_id='20000000-0000-4000-8000-000000000001';
SET LOCAL ROLE service_role;
SELECT set_config('hyperfya.r4_scenario','invited-owner',true);
\ir r4-mate-denial-check.sql
RESET ROLE;
DELETE FROM public.organization_memberships WHERE organization_id='10000000-0000-4000-8000-000000000001' AND user_id='20000000-0000-4000-8000-000000000001';
SET LOCAL ROLE service_role;
SELECT set_config('hyperfya.r4_scenario','deleted-membership',true);
\ir r4-mate-denial-check.sql
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000001',true);
DO $r4$ BEGIN
 IF EXISTS(SELECT 1 FROM public.crm_leads) OR EXISTS(SELECT id FROM public.crm_lead_sources)
 THEN RAISE EXCEPTION 'R4 deleted member sees records'; END IF;
END $r4$;
SELECT set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000002',true);
DO $r4$ BEGIN
 IF (SELECT count(*) FROM public.crm_leads WHERE id='40000000-0000-4000-8000-000000000095')<>1
 OR EXISTS(SELECT 1 FROM public.crm_leads WHERE id='40000000-0000-4000-8000-000000000094')
 THEN RAISE EXCEPTION 'R4 tenant B isolation/positive control'; END IF;
END $r4$;
RESET ROLE;
INSERT INTO public.organization_memberships(organization_id,user_id,role,status)
 VALUES('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','owner','active');
DO $r4$ BEGIN
 IF (SELECT count(*) FROM mate_private.settings WHERE enabled AND revision=1)<>2
 OR (SELECT count(*) FROM mate_private.consent_state WHERE granted AND revision=1)<>2
 OR (SELECT count(*) FROM mate_private.consent_events)<>2
 OR (SELECT count(*) FROM mate_private.assessments)<>2
 THEN RAISE EXCEPTION 'R4 denial side effects or lost valid fixture'; END IF;
END $r4$;
UPDATE public.crm_leads SET message='R4 edited snapshot' WHERE id='40000000-0000-4000-8000-000000000094';
SET LOCAL ROLE service_role;
DO $r4$
DECLARE a uuid:='20000000-0000-4000-8000-000000000001'; o uuid:='10000000-0000-4000-8000-000000000001'; l uuid:='40000000-0000-4000-8000-000000000094';
BEGIN
 IF mate_private.current_assessment(a,o,l) IS NOT NULL THEN RAISE EXCEPTION 'R4 changed lead revived assessment'; END IF;
 BEGIN
  PERFORM mate_private.save_assessment(a,o,l,1,1,current_setting('hyperfya.r4_hash'),true,true,true,false);
  RAISE EXCEPTION 'R4 old snapshot accepted';
 EXCEPTION WHEN serialization_failure THEN
  IF SQLERRM<>'stale_assessment' THEN RAISE EXCEPTION 'R4 incorrect stale-snapshot rejection'; END IF;
 END;
END $r4$;
RESET ROLE;
ROLLBACK;
SELECT 'R4_PASS authorization matrix: 34 explicit Mate function denials, tenant isolation, no denial mutation, stale snapshot' AS result;
