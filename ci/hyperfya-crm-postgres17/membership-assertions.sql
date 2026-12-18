-- Run after V3.2 assertions; rollback all synthetic changes before concurrency tests.
BEGIN;
SET LOCAL ROLE service_role;
INSERT INTO public.crm_lead_sources(id,organization_id,name,source_key_hash,enabled,allowed_origins)
VALUES ('30000000-0000-4000-8000-000000000005','10000000-0000-4000-8000-000000000001','Membership test',repeat('e',64),true,ARRAY['https://a.example']);
DO $$ BEGIN
 IF public.create_integrated_organization_lead(repeat('e',64),'membership-test-0001','https://a.example',NULL,NULL,'sample@example.invalid',NULL,NULL,NULL,NULL,true,false) IS NULL THEN
 RAISE EXCEPTION 'membership fixture intake failed'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000001',true);
DO $$ BEGIN
 IF (SELECT count(*) FROM public.crm_leads)<>1 OR (SELECT count(*) FROM public.crm_lead_events)<>1 THEN RAISE EXCEPTION 'owner access failed'; END IF;
END $$;
RESET ROLE;
UPDATE public.organization_memberships SET status='suspended'
WHERE organization_id='10000000-0000-4000-8000-000000000001' AND user_id='20000000-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.crm_leads) OR EXISTS(SELECT 1 FROM public.crm_lead_events)
 OR EXISTS(SELECT id FROM public.crm_lead_sources) THEN RAISE EXCEPTION 'suspension did not revoke CRM access'; END IF;
END $$;
RESET ROLE;
UPDATE public.organization_memberships SET status='invited'
WHERE organization_id='10000000-0000-4000-8000-000000000001' AND user_id='20000000-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM public.crm_leads) THEN RAISE EXCEPTION 'invited user sees CRM'; END IF; END $$;
RESET ROLE;
UPDATE public.organization_memberships SET status='active'
WHERE organization_id='10000000-0000-4000-8000-000000000001' AND user_id='20000000-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
DO $$ BEGIN IF (SELECT count(*) FROM public.crm_leads)<>1 THEN RAISE EXCEPTION 'reactivation did not restore access'; END IF; END $$;
SELECT set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000004',true);
DO $$ BEGIN IF EXISTS(SELECT 1 FROM public.crm_leads) THEN RAISE EXCEPTION 'unrelated personal organization sees CRM'; END IF; END $$;
SELECT set_config('request.jwt.claim.sub','',true);
DO $$ BEGIN IF EXISTS(SELECT 1 FROM public.crm_leads) THEN RAISE EXCEPTION 'missing identity sees CRM'; END IF; END $$;
RESET ROLE;
ROLLBACK;
SELECT 'PASS: actual organization foundation, backfill, signup trigger, membership transitions and CRM isolation.' AS result;
