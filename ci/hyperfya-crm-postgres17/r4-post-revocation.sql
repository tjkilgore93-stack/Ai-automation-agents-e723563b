BEGIN;
-- Bootstrap reads the valid, already persisted hash before changing to the
-- trusted server role. Deliberately issue a correctly formed stale request.
SELECT set_config('hyperfya.r4_hash',(SELECT snapshot_hash FROM mate_private.assessments WHERE lead_id='40000000-0000-4000-8000-000000000096'),true);
SET LOCAL ROLE service_role;
SELECT set_config('hyperfya.r4_actor','20000000-0000-4000-8000-000000000001',true),
 set_config('hyperfya.r4_org','10000000-0000-4000-8000-000000000001',true),
 set_config('hyperfya.r4_lead','40000000-0000-4000-8000-000000000096',true),
 set_config('hyperfya.r4_include_setting','true',true),set_config('hyperfya.r4_scenario','committed-revocation-fresh-session',true);
\ir r4-mate-denial-check.sql
RESET ROLE;
COMMIT;
