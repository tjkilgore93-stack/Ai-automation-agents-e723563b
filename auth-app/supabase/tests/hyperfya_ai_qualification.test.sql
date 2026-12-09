begin;
select plan(50);

insert into auth.users (id,aud,role,email,encrypted_password,created_at,updated_at)
values
 ('11111111-1111-4111-8111-111111111111','authenticated','authenticated','ai-owner@example.test','',now(),now()),
 ('22222222-2222-4222-8222-222222222222','authenticated','authenticated','ai-other@example.test','',now(),now()),
 ('33333333-3333-4333-8333-333333333333','authenticated','authenticated','ai-customer@example.test','',now(),now())
on conflict (id) do nothing;

insert into public.workspaces (id,name,slug,status)
values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','AI A','ai-a','active'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','AI B','ai-b','active')
on conflict (id) do nothing;

insert into public.workspace_memberships (workspace_id,user_id,role,status)
values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','owner','active'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','22222222-2222-4222-8222-222222222222','owner','active'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','33333333-3333-4333-8333-333333333333','customer','active')
on conflict (workspace_id,user_id) do nothing;

insert into public.leads (id,workspace_id,email,status,service_requested,message)
values
 ('12121212-1212-4121-8121-121212121212','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','ai-lead@example.test','new','HVAC repair','No heat in the home.'),
 ('34343434-3434-4343-8343-343434343434','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','other-ai-lead@example.test','new','HVAC repair','No cooling.');

select has_table('public','lead_ai_assessments','AI assessment table exists');
select has_column('public','lead_ai_assessments','input_hash','AI assessment stores a stable input hash');
select has_column('public','lead_ai_assessments','response_draft','AI assessment stores a reviewable response suggestion');

select has_table('public','lead_ai_usage_daily','AI usage counter table exists');
select has_table('public','lead_ai_usage_reservations','AI usage reservation ledger exists');
select ok(
 (select relrowsecurity from pg_class where oid='public.lead_ai_usage_reservations'::regclass)
 and not has_table_privilege('anon','public.lead_ai_usage_reservations','SELECT')
 and not has_table_privilege('authenticated','public.lead_ai_usage_reservations','SELECT')
 and has_table_privilege('service_role','public.lead_ai_usage_reservations','SELECT')
 and has_table_privilege('service_role','public.lead_ai_usage_reservations','INSERT')
 and has_table_privilege('service_role','public.lead_ai_usage_reservations','UPDATE'),
 'AI usage reservations are private to the server role'
);
select ok(
 not has_function_privilege('anon','public.claim_lead_ai_usage_slot_for_job(uuid,uuid,integer,integer)','EXECUTE')
 and not has_function_privilege('authenticated','public.claim_lead_ai_usage_slot_for_job(uuid,uuid,integer,integer)','EXECUTE')
 and has_function_privilege('service_role','public.claim_lead_ai_usage_slot_for_job(uuid,uuid,integer,integer)','EXECUTE'),
 'only the server role can reserve usage for a claimed AI job'
);
select ok(
 not has_function_privilege('anon','public.release_lead_ai_usage_slot_for_job(uuid,uuid,integer)','EXECUTE')
 and not has_function_privilege('authenticated','public.release_lead_ai_usage_slot_for_job(uuid,uuid,integer)','EXECUTE')
 and has_function_privilege('service_role','public.release_lead_ai_usage_slot_for_job(uuid,uuid,integer)','EXECUTE'),
 'only the server role can release an unspent AI usage reservation'
);
select has_table('public','lead_ai_processing_runs','AI processing authorization audit table exists');
select ok(
 (select relrowsecurity from pg_class where oid='public.lead_ai_processing_runs'::regclass)
 and not has_table_privilege('anon','public.lead_ai_processing_runs','SELECT')
 and not has_table_privilege('authenticated','public.lead_ai_processing_runs','SELECT')
 and has_table_privilege('service_role','public.lead_ai_processing_runs','SELECT')
 and has_table_privilege('service_role','public.lead_ai_processing_runs','UPDATE'),
 'AI processing run records are private to the server role'
);
select ok(
 not has_function_privilege('anon','public.authorize_lead_ai_processing(uuid,uuid,uuid,integer,text)','EXECUTE')
 and not has_function_privilege('authenticated','public.authorize_lead_ai_processing(uuid,uuid,uuid,integer,text)','EXECUTE')
 and has_function_privilege('service_role','public.authorize_lead_ai_processing(uuid,uuid,uuid,integer,text)','EXECUTE'),
 'only the server role can authorize an AI provider dispatch'
);
select ok(
 (select prosecdef and proconfig @> array['search_path=""']
  from pg_proc where oid='public.authorize_lead_ai_processing(uuid,uuid,uuid,integer,text)'::regprocedure),
 'AI provider dispatch authorization is security-definer with pinned search path'
);
select ok(
 (select relrowsecurity from pg_class where oid='public.lead_ai_usage_daily'::regclass),
 'AI usage counters have RLS enabled'
);
select ok(
 not has_table_privilege('authenticated','public.lead_ai_usage_daily','SELECT')
 and not has_table_privilege('authenticated','public.lead_ai_usage_daily','INSERT')
 and has_table_privilege('service_role','public.lead_ai_usage_daily','SELECT')
 and has_table_privilege('service_role','public.lead_ai_usage_daily','INSERT')
 and has_table_privilege('service_role','public.lead_ai_usage_daily','UPDATE'),
 'only the server role can access daily AI usage counters'
);
select ok(
 not has_function_privilege('anon','public.claim_lead_ai_usage_slot(uuid,integer)','EXECUTE')
 and not has_function_privilege('authenticated','public.claim_lead_ai_usage_slot(uuid,integer)','EXECUTE')
 and has_function_privilege('service_role','public.claim_lead_ai_usage_slot(uuid,integer)','EXECUTE'),
 'only the server role can reserve an AI usage slot'
);
select ok(
 (select prosecdef and proconfig @> array['search_path=""']
  from pg_proc where oid='public.claim_lead_ai_usage_slot(uuid,integer)'::regprocedure),
 'AI usage reservation is atomic and security-definer with pinned search path'
);

select ok(
 exists(select 1 from pg_constraint
  where conrelid='public.lead_consents'::regclass
    and conname='lead_consents_purpose_check'
    and pg_get_constraintdef(oid) like '%ai_processing%'),
 'consent ledger recognizes a distinct AI-processing purpose'
);
select ok(
 (select relrowsecurity from pg_class where oid='public.lead_ai_assessments'::regclass),
 'AI assessments have RLS enabled'
);
select ok(
 not has_table_privilege('anon','public.lead_ai_assessments','SELECT'),
 'anonymous role cannot read AI assessments'
);
select ok(
 has_table_privilege('authenticated','public.lead_ai_assessments','SELECT')
 and not has_table_privilege('authenticated','public.lead_ai_assessments','INSERT')
 and not has_table_privilege('authenticated','public.lead_ai_assessments','UPDATE'),
 'workspace users can read but cannot forge or edit AI assessments'
);
select ok(
 has_table_privilege('service_role','public.lead_ai_assessments','SELECT')
 and has_table_privilege('service_role','public.lead_ai_assessments','INSERT')
 and has_table_privilege('service_role','public.lead_ai_assessments','UPDATE')
 and not has_table_privilege('service_role','public.lead_ai_assessments','DELETE'),
 'server role has only the required assessment data privileges'
);
select ok(
 exists(select 1 from pg_constraint where conrelid='public.lead_ai_assessments'::regclass
  and conname='lead_ai_assessments_workspace_id_lead_id_input_hash_key' and contype='u'),
 'assessment results are idempotent per lead input hash'
);
select ok(
 not exists(select 1 from information_schema.columns
  where table_schema='public' and table_name='lead_ai_assessments'
    and column_name in ('email','phone','first_name','last_name','contact_details')),
 'AI assessment records do not store direct contact identifiers'
);
select ok(
 (select prosecdef and proconfig @> array['search_path=""']
  from pg_proc where oid='private.enqueue_ai_qualification_for_consent()'::regprocedure),
 'AI consent enqueue trigger is security-definer with pinned search path'
);
select ok(
 (select prosecdef and proconfig @> array['search_path=""']
  from pg_proc where oid='private.enqueue_ai_qualification_for_enabled_workflow()'::regprocedure),
 'workflow enable trigger is security-definer with pinned search path'
);
select is(
 (select count(*)::integer from public.automation_workflows
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and name='AI lead qualification'),
 1,
 'workspace receives one AI qualification workflow'
);
select is(
 (select enabled from public.automation_workflows
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and name='AI lead qualification'),
 false,
 'AI qualification workflow is disabled by default'
);

update public.automation_workflows
   set enabled=true
 where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
   and name='AI lead qualification';

insert into public.lead_consents (workspace_id,lead_id,channel,purpose,granted,captured_from)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','12121212-1212-4121-8121-121212121212','email','ai_processing',true,'manual');
update public.automation_jobs
   set status='running', attempts=1, lease_expires_at=now() + interval '2 minutes'
 where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
   and lead_id='12121212-1212-4121-8121-121212121212'
   and job_type='qualification_summary';

select ok(
 not has_function_privilege('anon','public.save_lead_ai_assessment(uuid,uuid,text,text,text,text,text,text,text,numeric,jsonb,text,text,boolean)','EXECUTE')
 and not has_function_privilege('authenticated','public.save_lead_ai_assessment(uuid,uuid,text,text,text,text,text,text,text,numeric,jsonb,text,text,boolean)','EXECUTE')
 and has_function_privilege('service_role','public.save_lead_ai_assessment(uuid,uuid,text,text,text,text,text,text,text,numeric,jsonb,text,text,boolean)','EXECUTE'),
 'only the server role can save AI assessments'
);
select ok(
 (select prosecdef and proconfig @> array['search_path=""']
  from pg_proc where oid='public.save_lead_ai_assessment(uuid,uuid,text,text,text,text,text,text,text,numeric,jsonb,text,text,boolean)'::regprocedure),
 'assessment persistence rechecks consent in a pinned security-definer function'
);

set local role service_role;
select is(
 (select authorized_channel from public.authorize_lead_ai_processing(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '12121212-1212-4121-8121-121212121212',
  (select id from public.automation_jobs
    where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      and lead_id='12121212-1212-4121-8121-121212121212'
      and job_type='qualification_summary' limit 1),
  1, 'gpt-6.2-sol'
 )),
 'email',
 'AI dispatch authorization records the latest granted channel for a claimed job'
);
select is(
 (select count(*)::integer from public.lead_events
  where lead_id='12121212-1212-4121-8121-121212121212'
    and event_type='lead.ai_processing_started'),
 1,
 'AI dispatch authorization writes a processing-start audit event'
);
select is(
 public.claim_lead_ai_usage_slot('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',1),
 true,
 'first AI assessment slot is available within the workspace daily cap'
);
select is(
 public.claim_lead_ai_usage_slot('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',1),
 false,
 'workspace daily cap blocks a second AI assessment slot'
);
select is(
 public.claim_lead_ai_usage_slot('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',1),
 true,
 'AI usage cap is isolated per workspace'
);

insert into public.automation_jobs (
 workspace_id, lead_id, job_type, status, attempts, scheduled_at,
 idempotency_key, payload, lease_expires_at
)
values (
 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
 '34343434-3434-4343-8343-343434343434',
 'qualification_summary', 'running', 1, now(),
 'ai-usage-reservation-test', '{}'::jsonb, now() + interval '2 minutes'
);

select is(
 public.claim_lead_ai_usage_slot_for_job(
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  (select id from public.automation_jobs where idempotency_key='ai-usage-reservation-test'),
  1, 3
 ),
 true,
 'job-scoped quota reservation succeeds for a claimed AI job'
);
select is(
 public.claim_lead_ai_usage_slot_for_job(
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  (select id from public.automation_jobs where idempotency_key='ai-usage-reservation-test'),
  1, 3
 ),
 true,
 'repeating a reservation for the same attempt is idempotent'
);
select is(
 (select usage_count from public.lead_ai_usage_daily
  where workspace_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    and usage_date=(now() at time zone 'UTC')::date),
 2,
 'an idempotent reservation increments the daily counter only once'
);
select is(
 public.release_lead_ai_usage_slot_for_job(
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  (select id from public.automation_jobs where idempotency_key='ai-usage-reservation-test'),
  1
 ),
 true,
 'an unspent job reservation can be released'
);
select is(
 (select usage_count from public.lead_ai_usage_daily
  where workspace_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    and usage_date=(now() at time zone 'UTC')::date),
 1,
 'releasing an unspent reservation restores one quota slot'
);
select is(
 public.release_lead_ai_usage_slot_for_job(
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  (select id from public.automation_jobs where idempotency_key='ai-usage-reservation-test'),
  1
 ),
 false,
 'releasing the same reservation twice is a no-op'
);
select is(
 (select usage_count from public.lead_ai_usage_daily
  where workspace_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    and usage_date=(now() at time zone 'UTC')::date),
 1,
 'repeated release cannot decrement the daily counter twice'
);
select is(
 public.claim_lead_ai_usage_slot_for_job(
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  (select id from public.automation_jobs where idempotency_key='ai-usage-reservation-test'),
  1, 3
 ),
 false,
 'a released reservation cannot be reclaimed in the same attempt'
);
select public.save_lead_ai_assessment(
 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','12121212-1212-4121-8121-121212121212',
 'email','gpt-6.2-sol','hvac-v1',repeat('a',64),
 'Customer reports no heat and requests HVAC repair.',
 'Heating repair','urgent',0.92,
 '["Is anyone in the home medically vulnerable?","Is the system making unusual noises?"]'::jsonb,
 'Have a qualified technician contact the customer promptly.',
 'Thanks for contacting us. We received your heating repair request and will follow up shortly.',
 false
) as assessment_id
\gset
select is(
 (select count(*)::integer from public.lead_events
  where lead_id='12121212-1212-4121-8121-121212121212' and event_type='lead.ai_assessed'),
 1,
 'saving an AI assessment writes one timeline event'
);
select is(
 public.save_lead_ai_assessment(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','12121212-1212-4121-8121-121212121212',
  'email','gpt-6.2-sol','hvac-v1',repeat('a',64),
  'Customer reports no heat and requests HVAC repair.',
  'Heating repair','urgent',0.92,
  '["Is anyone in the home medically vulnerable?","Is the system making unusual noises?"]'::jsonb,
  'Have a qualified technician contact the customer promptly.',
  'Thanks for contacting us. We received your heating repair request and will follow up shortly.',
  false
 ),
 :'assessment_id'::uuid,
 'repeated assessment input returns the same assessment record'
);
select is(
 (select count(*)::integer from public.lead_events
  where lead_id='12121212-1212-4121-8121-121212121212' and event_type='lead.ai_assessed'),
 1,
 'idempotent assessment replay does not duplicate the timeline event'
);
reset role;

insert into public.lead_consents (workspace_id,lead_id,channel,purpose,granted,captured_from)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','12121212-1212-4121-8121-121212121212','phone','ai_processing',false,'manual');
select is(
 (select status from public.lead_ai_processing_runs
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    and lead_id='12121212-1212-4121-8121-121212121212'
    and attempt_number=1),
 'revoked_during_processing',
 'revocation during an authorized provider run is recorded'
);
set local role service_role;
select throws_ok(
 $$select public.save_lead_ai_assessment(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','12121212-1212-4121-8121-121212121212',
  'email','gpt-6.2-sol','hvac-v1',repeat('b',64),
  'Customer reports no heat.','Heating repair','urgent',0.92,
  '[]'::jsonb,'Have a technician call.','Thanks for contacting us.',false
 )$$,
 '42501',
 'AI_PROCESSING_CONSENT_REQUIRED',
 'assessment persistence rejects a revoked AI-processing consent'
);
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select set_config('request.jwt.claim.role','authenticated',true);
select is(
 (select count(*)::integer from public.lead_ai_assessments
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
 1,
 'workspace owner can read their AI assessment'
);
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','33333333-3333-4333-8333-333333333333',true);
select set_config('request.jwt.claim.role','authenticated',true);
select is(
 (select count(*)::integer from public.lead_ai_assessments),
 0,
 'customer membership cannot read AI assessments'
);
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
select set_config('request.jwt.claim.role','authenticated',true);
select is(
 (select count(*)::integer from public.lead_ai_assessments),
 0,
 'another workspace owner cannot read tenant A AI assessments'
);
reset role;

select * from finish();
rollback;
