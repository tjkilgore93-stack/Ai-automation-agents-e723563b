-- Transactional fixture; rollback leaves no inserted data.
BEGIN;
DO $$ BEGIN
 IF has_table_privilege('authenticated','prospect_private.prospects','SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('service_role','prospect_private.observations','SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('hf_prospect_reader','prospect_private.prospects','INSERT,UPDATE,DELETE,TRUNCATE') THEN RAISE EXCEPTION 'base-table bypass'; END IF;
 IF has_function_privilege('anon','public.hf_prospect_register_read(uuid)','EXECUTE') OR has_function_privilege('service_role','public.hf_prospect_register_read(uuid)','EXECUTE') THEN RAISE EXCEPTION 'unauthorized RPC grant'; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hf_prospect_reader' AND (rolsuper OR rolbypassrls OR rolcanlogin)) THEN RAISE EXCEPTION 'overprivileged reader'; END IF;
 IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='prospect_private' AND c.relkind='r' AND c.relrowsecurity AND c.relforcerowsecurity)<>3 THEN RAISE EXCEPTION 'RLS missing'; END IF;
END $$;
-- prior founder race leaves OA active; ensure second owner is an employee for the denial case.
INSERT INTO public.workspace_roles(user_id,role,status) VALUES('20000000-0000-4000-8000-000000000002','employee','active') ON CONFLICT(user_id) DO UPDATE SET role='employee',status='active';
INSERT INTO prospect_private.policy VALUES('10000000-0000-4000-8000-000000000001','123',0,'456'),('10000000-0000-4000-8000-000000000002','124',0,'456');
INSERT INTO prospect_private.prospects(organization_id,id,business,sector,recipient,provider_contact_id,contact_revision,stop_reason)
SELECT '10000000-0000-4000-8000-000000000001'::uuid,'SYN-'||i,'Synthetic '||i,'HVAC',CASE WHEN i=5 THEN NULL ELSE 'synthetic-'||i||'@example.invalid' END,'7'||i,1,CASE WHEN i=6 THEN 'bounce' END FROM generate_series(1,8) i;
INSERT INTO prospect_private.prospects VALUES('10000000-0000-4000-8000-000000000002','SYN-1','Foreign secret','Plumbing','foreign@example.invalid','800',1,NULL);
INSERT INTO prospect_private.observations SELECT p.organization_id,p.id,'123',0,'456',p.recipient,p.provider_contact_id,CASE WHEN p.id='SYN-3' THEN 2 ELSE 1 END,'hubspot-2026-09',CASE WHEN p.id='SYN-2' THEN 'unsubscribed' WHEN p.id='SYN-7' THEN 'conflict' ELSE 'subscribed' END,'clear',CASE WHEN p.id='SYN-4' THEN clock_timestamp()-interval '25 hours' ELSE clock_timestamp()-interval '1 minute' END,repeat('a',64) FROM prospect_private.prospects p WHERE p.organization_id='10000000-0000-4000-8000-000000000001' AND p.id NOT IN ('SYN-5','SYN-8');
INSERT INTO outreach_private.contact_state(organization_id,recipient,revision,eligible,stop_reason) VALUES('10000000-0000-4000-8000-000000000001','synthetic-8@example.invalid',1,false,'reply');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000001',true);
DO $$ DECLARE r jsonb; x jsonb; BEGIN
 r:=public.hf_prospect_register_read('10000000-0000-4000-8000-000000000001');
 IF jsonb_array_length(r->'rows')<>8 OR r->>'canSend'<>'false' OR r->>'canApprove'<>'false' OR r::text LIKE '%@example.invalid%' OR r::text LIKE '%Foreign secret%' OR r::text LIKE '%digest%' THEN RAISE EXCEPTION 'projection leak'; END IF;
 FOR x IN SELECT value FROM jsonb_array_elements(r->'rows') LOOP
 IF x->>'canIssueProof'<>'false' OR x->>'canApprove'<>'false' OR x->>'canSend'<>'false' THEN RAISE EXCEPTION 'authorization leak'; END IF;
 IF x->>'reason' IS DISTINCT FROM (CASE x->>'id' WHEN 'SYN-1' THEN 'SUBSCRIPTION_OBSERVED_REVIEW_REQUIRED' WHEN 'SYN-2' THEN 'PROVIDER_OPT_OUT' WHEN 'SYN-3' THEN 'EVIDENCE_BINDING_MISMATCH' WHEN 'SYN-4' THEN 'EVIDENCE_STALE' WHEN 'SYN-5' THEN 'CHANNEL_UNVERIFIED' WHEN 'SYN-6' THEN 'STOP_SIGNAL' WHEN 'SYN-7' THEN 'EVIDENCE_CONFLICT' WHEN 'SYN-8' THEN 'STOP_SIGNAL' END) THEN RAISE EXCEPTION 'wrong assessment %',x; END IF;
 END LOOP;
 BEGIN PERFORM public.hf_prospect_register_read('10000000-0000-4000-8000-000000000002'); RAISE EXCEPTION 'foreign scope allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM 1 FROM prospect_private.prospects; RAISE EXCEPTION 'direct read allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN UPDATE prospect_private.prospects SET business='tampered'; RAISE EXCEPTION 'direct write allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000002',true);
 BEGIN PERFORM public.hf_prospect_register_read('10000000-0000-4000-8000-000000000002'); RAISE EXCEPTION 'employee owner allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000001',true);
END $$;
RESET ROLE;
-- Test the policy itself as dedicated reader; no authenticated role can assume it.
SET LOCAL ROLE hf_prospect_reader;
DO $$ BEGIN
 IF (SELECT count(*) FROM prospect_private.prospects)<>8 THEN RAISE EXCEPTION 'RLS scope leak'; END IF;
 BEGIN UPDATE prospect_private.prospects SET business='tampered'; RAISE EXCEPTION 'reader write allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
UPDATE public.workspace_roles SET status='suspended' WHERE user_id='20000000-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
DO $$ BEGIN BEGIN PERFORM public.hf_prospect_register_read('10000000-0000-4000-8000-000000000001'); RAISE EXCEPTION 'suspended founder allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END; END $$;
RESET ROLE;
ROLLBACK;
SELECT 'PASS: private prospect register RLS, scoped RPC, no mutations, safe projection, hold/suppression';
