-- Unexecuted candidate assertions: run only in a fresh disposable database.
BEGIN;
DO $$ BEGIN
 IF has_schema_privilege('authenticated','outreach_private','USAGE') OR has_schema_privilege('anon','outreach_private','USAGE') THEN RAISE EXCEPTION 'private schema exposed'; END IF;
 IF has_table_privilege('service_role','outreach_private.drafts','SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('service_role','outreach_private.approvals','SELECT,INSERT,UPDATE,DELETE') THEN RAISE EXCEPTION 'service direct table privilege'; END IF;
 IF has_function_privilege('authenticated','outreach_private.approve_draft(uuid,uuid,uuid,uuid,text)','EXECUTE') THEN RAISE EXCEPTION 'browser approval privilege'; END IF;
END $$;
SET LOCAL ROLE service_role;
INSERT INTO public.crm_lead_sources(id,organization_id,name,source_key_hash,enabled,allowed_origins)
VALUES ('30000000-0000-4000-8000-000000000071','10000000-0000-4000-8000-000000000001','Synthetic A',repeat('7',64),true,ARRAY['https://a.example']),
 ('30000000-0000-4000-8000-000000000072','10000000-0000-4000-8000-000000000002','Synthetic B',repeat('8',64),true,ARRAY['https://b.example']);
DO $$
DECLARE
 a uuid:='10000000-0000-4000-8000-000000000001'; b uuid:='10000000-0000-4000-8000-000000000002';
 oa uuid:='20000000-0000-4000-8000-000000000001'; ob uuid:='20000000-0000-4000-8000-000000000002';
 evidence uuid:='90000000-0000-4000-8000-000000000001';
 l uuid; l2 uuid; other uuid; draft jsonb; changed jsonb; result jsonb;
BEGIN
 l:=public.create_integrated_organization_lead(repeat('7',64),'outreach-event-0001','https://a.example',NULL,NULL,'synthetic@example.invalid',NULL,NULL,NULL,NULL,true,false);
 l2:=public.create_integrated_organization_lead(repeat('7',64),'outreach-event-0002','https://a.example',NULL,NULL,'synthetic@example.invalid',NULL,NULL,NULL,NULL,true,false);
 other:=public.create_integrated_organization_lead(repeat('8',64),'outreach-event-0001','https://b.example',NULL,NULL,'synthetic@example.invalid',NULL,NULL,NULL,NULL,true,false);
 BEGIN PERFORM outreach_private.save_draft(oa,a,l,0,'Draft','Synthetic');RAISE EXCEPTION 'unknown eligibility bypass'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM outreach_private.record_contact(ob,a,l,0,true,NULL,evidence);RAISE EXCEPTION 'cross-tenant actor bypass'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM outreach_private.record_contact(oa,a,other,0,true,NULL,evidence);RAISE EXCEPTION 'cross-tenant lead bypass'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF outreach_private.record_contact(oa,a,l,0,true,NULL,evidence)<>1 THEN RAISE EXCEPTION 'contact revision'; END IF;
 draft:=outreach_private.save_draft(oa,a,l,0,'Draft','Synthetic body');
 IF draft->>'canSend'<>'false' THEN RAISE EXCEPTION 'draft send permission'; END IF;
 BEGIN PERFORM outreach_private.save_draft(oa,a,l2,0,'Duplicate','Synthetic');RAISE EXCEPTION 'duplicate contact draft bypass'; EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN PERFORM outreach_private.approve_draft(oa,a,l,(draft->>'id')::uuid,'bad');RAISE EXCEPTION 'hash bypass'; EXCEPTION WHEN serialization_failure THEN NULL; END;
 result:=outreach_private.approve_draft(oa,a,l,(draft->>'id')::uuid,draft->>'fingerprint');
 IF result->>'reviewRecorded'<>'true' OR result->>'canSend'<>'false' THEN RAISE EXCEPTION 'invalid approval response'; END IF;
 changed:=outreach_private.save_draft(oa,a,l,1,'Edited','Synthetic edited');
 BEGIN PERFORM outreach_private.approve_draft(oa,a,l,(draft->>'id')::uuid,draft->>'fingerprint');RAISE EXCEPTION 'stale approval bypass'; EXCEPTION WHEN serialization_failure THEN NULL; END;
 IF outreach_private.record_contact(oa,a,l,1,false,'opt_out',evidence)<>2 THEN RAISE EXCEPTION 'suppression revision'; END IF;
 BEGIN PERFORM outreach_private.approve_draft(oa,a,l,(changed->>'id')::uuid,changed->>'fingerprint');RAISE EXCEPTION 'suppression approval bypass'; EXCEPTION WHEN serialization_failure THEN NULL; END;
 BEGIN PERFORM outreach_private.record_contact(oa,a,l2,2,true,NULL,evidence);RAISE EXCEPTION 'duplicate lead suppression bypass'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF outreach_private.record_contact(ob,b,other,0,true,NULL,evidence)<>1 THEN RAISE EXCEPTION 'separate tenant contact blocked'; END IF;
 PERFORM outreach_private.save_draft(ob,b,other,0,'Other tenant','Synthetic');
END $$;
RESET ROLE;
-- Owner suspension must revoke even previously authorized server-side calls.
UPDATE public.organization_memberships SET status='suspended' WHERE organization_id='10000000-0000-4000-8000-000000000002' AND user_id='20000000-0000-4000-8000-000000000002';
SET LOCAL ROLE service_role;
DO $$ DECLARE l uuid; BEGIN
 SELECT id INTO l FROM public.crm_leads WHERE organization_id='10000000-0000-4000-8000-000000000002' AND event_key='outreach-event-0001';
 BEGIN PERFORM outreach_private.save_draft('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002',l,1,'Blocked','Synthetic');RAISE EXCEPTION 'suspended owner bypass'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
ROLLBACK;
SELECT 'PASS: review-only outreach candidate assertions' AS result;
