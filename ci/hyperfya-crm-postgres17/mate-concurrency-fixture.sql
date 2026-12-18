-- Synthetic committed fixture for two competing consent writes.
INSERT INTO public.crm_lead_sources(id,organization_id,name,source_key_hash,enabled,allowed_origins)
VALUES('30000000-0000-4000-8000-000000000093','10000000-0000-4000-8000-000000000001','Mate concurrency',repeat('3',64),true,ARRAY['https://a.example']);
INSERT INTO public.crm_leads(id,organization_id,source_id,event_key,email,service_requested,message,origin,service_consent)
VALUES('40000000-0000-4000-8000-000000000093','10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000093','mate-concurrent-01','test@example.invalid','Consulting','Need support','https://a.example',true);
SET ROLE service_role;
SELECT mate_private.record_consent('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000093',0,true,'50000000-0000-4000-8000-000000000093');
RESET ROLE;
