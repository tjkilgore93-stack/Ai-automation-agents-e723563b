INSERT INTO public.crm_lead_sources(id,organization_id,name,source_key_hash,enabled,allowed_origins)
 VALUES('30000000-0000-4000-8000-000000000096','10000000-0000-4000-8000-000000000001','R4 concurrent assessment',repeat('6',64),true,ARRAY['https://a.example']);
INSERT INTO public.crm_leads(id,organization_id,source_id,event_key,email,service_requested,message,origin,service_consent)
 VALUES('40000000-0000-4000-8000-000000000096','10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000096','r4-assessment-concurrent','r4@example.invalid','Consulting','R4 concurrent fixture','https://a.example',true);
SET ROLE service_role;
DO $r4$ BEGIN
 IF mate_private.set_enabled('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',true)<>1
 OR mate_private.record_consent('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000096',0,true,'50000000-0000-4000-8000-000000000096')<>1
 THEN RAISE EXCEPTION 'R4 concurrency positive fixture'; END IF;
END $r4$;
RESET ROLE;
