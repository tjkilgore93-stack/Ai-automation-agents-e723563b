-- Synthetic fixtures only; all test data rolls back.
BEGIN;
INSERT INTO public.crm_lead_sources(id,organization_id,name,source_key_hash,enabled,allowed_origins)
VALUES('30000000-0000-4000-8000-000000000091','10000000-0000-4000-8000-000000000001','Mate A',repeat('1',64),true,ARRAY['https://a.example']),
('30000000-0000-4000-8000-000000000092','10000000-0000-4000-8000-000000000002','Mate B',repeat('2',64),true,ARRAY['https://b.example']);
INSERT INTO public.crm_leads(id,organization_id,source_id,event_key,email,service_requested,message,origin,service_consent,marketing_consent)
VALUES('40000000-0000-4000-8000-000000000091','10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000091','mate-fixture-00001','test@example.invalid','Consulting','Need project support next week','https://a.example',true,true),
('40000000-0000-4000-8000-000000000092','10000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000092','mate-fixture-00002','test@example.invalid','Consulting','Hello','https://b.example',true,false);
SET LOCAL ROLE service_role;
DO $$
DECLARE a uuid:='20000000-0000-4000-8000-000000000001'; b uuid:='20000000-0000-4000-8000-000000000002'; suspended uuid:='20000000-0000-4000-8000-000000000003';
 org uuid:='10000000-0000-4000-8000-000000000001'; other uuid:='10000000-0000-4000-8000-000000000002';
 l uuid:='40000000-0000-4000-8000-000000000091'; foreign_lead uuid:='40000000-0000-4000-8000-000000000092';
 evidence uuid:='50000000-0000-4000-8000-000000000091'; snap jsonb; id uuid;
BEGIN
 BEGIN PERFORM mate_private.load_snapshot(a,org,l); RAISE EXCEPTION 'default enabled'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF mate_private.set_enabled(a,org,true)<>1 THEN RAISE EXCEPTION 'setting revision'; END IF;
 BEGIN PERFORM mate_private.load_snapshot(a,org,l); RAISE EXCEPTION 'marketing consent bypass'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM mate_private.record_consent(b,org,l,0,true,evidence); RAISE EXCEPTION 'cross-tenant grant'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM mate_private.record_consent(a,org,foreign_lead,0,true,evidence); RAISE EXCEPTION 'foreign lead grant'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM mate_private.record_consent(suspended,org,l,0,true,evidence); RAISE EXCEPTION 'suspended grant'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM mate_private.record_consent(a,org,l,0,true,NULL); RAISE EXCEPTION 'missing evidence'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 IF mate_private.record_consent(a,org,l,0,true,evidence)<>1 THEN RAISE EXCEPTION 'consent revision'; END IF;
 BEGIN PERFORM mate_private.record_consent(a,org,l,0,false,evidence); RAISE EXCEPTION 'stale revision accepted'; EXCEPTION WHEN serialization_failure THEN NULL; END;
 snap:=mate_private.load_snapshot(a,org,l);
 IF snap ? 'email' OR snap ? 'phone' OR snap ? 'firstName' OR (snap->>'consentRevision')::int<>1 THEN RAISE EXCEPTION 'snapshot contract'; END IF;
 id:=mate_private.save_assessment(a,org,l,1,1,snap->>'snapshotHash',true,true,true,false);
 IF id IS NULL OR mate_private.save_assessment(a,org,l,1,1,snap->>'snapshotHash',true,true,true,false) IS DISTINCT FROM id THEN RAISE EXCEPTION 'replay failed'; END IF;
 BEGIN PERFORM mate_private.save_assessment(a,org,l,1,1,snap->>'snapshotHash',false,true,true,false); RAISE EXCEPTION 'changed replay accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN PERFORM mate_private.save_assessment(a,org,l,1,1,repeat('0',64),true,true,true,false); RAISE EXCEPTION 'wrong hash accepted'; EXCEPTION WHEN serialization_failure THEN NULL; END;
 IF mate_private.current_assessment(a,org,l)->>'id' IS DISTINCT FROM id::text THEN RAISE EXCEPTION 'current assessment missing'; END IF;
 BEGIN PERFORM mate_private.current_assessment(b,org,l); RAISE EXCEPTION 'foreign assessment read'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF mate_private.record_consent(a,org,l,1,false,evidence)<>2 THEN RAISE EXCEPTION 'revoke failed'; END IF;
 BEGIN PERFORM mate_private.save_assessment(a,org,l,1,1,snap->>'snapshotHash',true,true,true,false); RAISE EXCEPTION 'save after revoke'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM mate_private.current_assessment(a,org,l); RAISE EXCEPTION 'read after revoke'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF mate_private.record_consent(a,org,l,2,true,evidence)<>3 OR mate_private.current_assessment(a,org,l) IS NOT NULL THEN RAISE EXCEPTION 'old assessment revived'; END IF;
 snap:=mate_private.load_snapshot(a,org,l);
 PERFORM mate_private.save_assessment(a,org,l,3,1,snap->>'snapshotHash',true,true,true,false);
 IF mate_private.set_enabled(a,org,false)<>2 OR mate_private.set_enabled(a,org,true)<>3 THEN RAISE EXCEPTION 'setting epoch'; END IF;
 IF mate_private.current_assessment(a,org,l) IS NOT NULL THEN RAISE EXCEPTION 'disabled assessment revived'; END IF;
 IF has_table_privilege(current_user,'mate_private.consent_events','INSERT,UPDATE,DELETE') OR has_table_privilege(current_user,'mate_private.assessments','SELECT,INSERT,UPDATE,DELETE') THEN RAISE EXCEPTION 'direct service table grant'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF (SELECT count(*) FROM mate_private.consent_events)<>3 OR (SELECT count(*) FROM mate_private.assessments)<>2 THEN RAISE EXCEPTION 'audit counts'; END IF;
END $$;
-- Resolve the function while the fixture role can name objects in the private schema.
SELECT set_config('hyperfya.test_record_consent_oid',
 'mate_private.record_consent(uuid,uuid,uuid,bigint,boolean,uuid)'::regprocedure::oid::text,true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 IF has_schema_privilege(current_user,'mate_private','USAGE') OR has_function_privilege(current_user,current_setting('hyperfya.test_record_consent_oid')::oid,'EXECUTE') THEN RAISE EXCEPTION 'browser privilege'; END IF;
 BEGIN
  PERFORM mate_private.record_consent(NULL::uuid,NULL::uuid,NULL::uuid,0::bigint,false,NULL::uuid);
  RAISE EXCEPTION 'private consent function callable by browser';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE anon;
DO $$ BEGIN IF has_schema_privilege(current_user,'mate_private','USAGE') THEN RAISE EXCEPTION 'anon privilege'; END IF; END $$;
RESET ROLE;
ROLLBACK;
SELECT 'PASS: Mate consent history, revocation, stale snapshots, idempotence, tenant and privilege isolation.' AS result;
