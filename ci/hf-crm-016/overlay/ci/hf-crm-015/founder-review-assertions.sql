-- Unexecuted SQL assertions for disposable PG17 only.
-- After original foundation, workspace_roles, CRM, HF-CRM-014 approval and new wrapper.
BEGIN;
DO $$ BEGIN
 IF has_table_privilege('authenticated','outreach_private.subscription_proof','SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('service_role','outreach_private.subscription_proof','INSERT,UPDATE,DELETE') THEN RAISE EXCEPTION 'proof gate bypass'; END IF;
 IF has_function_privilege('anon','public.hf_review_read(uuid,uuid)','EXECUTE') OR has_function_privilege('service_role','outreach_private.approve_draft(uuid,uuid,uuid,uuid,text)','EXECUTE') THEN RAISE EXCEPTION 'privileged entry bypass'; END IF;
END $$;
INSERT INTO public.workspace_roles(user_id,role,status) VALUES
 ('20000000-0000-4000-8000-000000000001','founder','active'),
 ('20000000-0000-4000-8000-000000000002','employee','active');
INSERT INTO public.crm_lead_sources(id,organization_id,name,source_key_hash,enabled,allowed_origins)
VALUES('30000000-0000-4000-8000-000000000095','10000000-0000-4000-8000-000000000001','Synthetic',repeat('4',64),true,ARRAY['https://a.example']);
INSERT INTO public.crm_leads(id,organization_id,source_id,event_key,email,origin,service_consent)
VALUES('40000000-0000-4000-8000-000000000095','10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000095','hf015-review-test-01','review@example.invalid','https://a.example',true);
INSERT INTO outreach_private.contact_state(organization_id,recipient,revision,eligible,evidence_id)
VALUES('10000000-0000-4000-8000-000000000001','review@example.invalid',1,true,'90000000-0000-4000-8000-000000000095');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000001',true);
DO $$ DECLARE o uuid:='10000000-0000-4000-8000-000000000001';l uuid:='40000000-0000-4000-8000-000000000095';BEGIN
 IF public.hf_review_read(o,l)->>'status'<>'held' THEN RAISE EXCEPTION 'evidence UUID accepted alone'; END IF;
 BEGIN PERFORM public.hf_review_save(o,l,0,'Synthetic','Body'); RAISE EXCEPTION 'unverified proof allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
-- Administrator-only synthetic fixture insertion; no authenticated writer exists.
INSERT INTO outreach_private.subscription_proof(id,organization_id,recipient,contact_revision,channel,source,status,source_digest,verified_at,valid_until)
VALUES('90000000-0000-4000-8000-000000000095','10000000-0000-4000-8000-000000000001','review@example.invalid',1,'email','hubspot','subscribed',repeat('a',64),clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 hour');
SET LOCAL ROLE authenticated;
DO $$ DECLARE o uuid:='10000000-0000-4000-8000-000000000001';l uuid:='40000000-0000-4000-8000-000000000095'; d jsonb;r jsonb;BEGIN
 d:=public.hf_review_save(o,l,0,'Synthetic','Body');
 r:=public.hf_review_approve(o,l,(d->>'id')::uuid,d->>'fingerprint');
 IF r->>'canSend'<>'false' OR r->>'reviewRecorded'<>'true' THEN RAISE EXCEPTION 'invalid review'; END IF;
 IF public.hf_review_read(o,l)#>>'{draft,reviewRecorded}'<>'true' THEN RAISE EXCEPTION 'current review missing'; END IF;
 PERFORM set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000002',true);
 BEGIN PERFORM public.hf_review_read(o,l); RAISE EXCEPTION 'employee bypass'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000001',true);
END $$;
RESET ROLE;
UPDATE outreach_private.subscription_proof SET verified_at=clock_timestamp()-interval '2 hours',valid_until=clock_timestamp()-interval '1 hour' WHERE id='90000000-0000-4000-8000-000000000095';
SET LOCAL ROLE authenticated;
DO $$ DECLARE o uuid:='10000000-0000-4000-8000-000000000001';l uuid:='40000000-0000-4000-8000-000000000095';BEGIN
 IF public.hf_review_read(o,l)->>'status'<>'held' THEN RAISE EXCEPTION 'expired evidence permitted'; END IF;
END $$;
RESET ROLE;
UPDATE public.workspace_roles SET status='suspended' WHERE user_id='20000000-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 BEGIN PERFORM public.hf_review_read('10000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000095'); RAISE EXCEPTION 'suspended founder bypass'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
ROLLBACK;
SELECT 'PASS: authenticated founder review assertions' AS result;
