begin;
select plan(54);

insert into auth.users (id,aud,role,email,encrypted_password,created_at,updated_at)
values
 ('11111111-1111-4111-8111-111111111111','authenticated','authenticated','automation-a@example.test','',now(),now()),
 ('22222222-2222-4222-8222-222222222222','authenticated','authenticated','automation-b@example.test','',now(),now()),
 ('33333333-3333-4333-8333-333333333333','authenticated','authenticated','automation-customer@example.test','',now(),now())
on conflict (id) do nothing;

insert into public.workspaces (id,name,slug,status)
values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Automation A','automation-a','active'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','Automation B','automation-b','active')
on conflict (id) do nothing;

insert into public.workspace_memberships (workspace_id,user_id,role,status)
values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','owner','active'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','22222222-2222-4222-8222-222222222222','owner','active'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','33333333-3333-4333-8333-333333333333','customer','active')
on conflict (workspace_id,user_id) do nothing;

select has_table('public','automation_workflows','automation workflow table exists');
select has_table('public','automation_jobs','automation job queue exists');
select has_table('public','automation_executions','automation execution history exists');
select has_table('public','message_templates','message templates exist');
select has_table('public','message_deliveries','message delivery records exist');

select ok(
 (select bool_and(relrowsecurity) from pg_class where relname in
  ('automation_workflows','automation_jobs','automation_executions','message_templates','message_deliveries')),
 'all automation and messaging tables have RLS enabled'
);
select ok(
 not has_table_privilege('anon','public.automation_workflows','SELECT')
 and not has_table_privilege('anon','public.automation_jobs','SELECT')
 and not has_table_privilege('anon','public.message_deliveries','SELECT'),
 'anonymous role cannot read automation or message records'
);
select ok(
 not has_table_privilege('authenticated','public.automation_jobs','INSERT')
 and not has_table_privilege('authenticated','public.automation_jobs','UPDATE'),
 'authenticated clients cannot enqueue or mutate automation jobs directly'
);
select ok(
 not has_table_privilege('authenticated','public.message_deliveries','INSERT')
 and not has_table_privilege('authenticated','public.message_deliveries','UPDATE'),
 'authenticated clients cannot forge or mutate message deliveries directly'
);
select ok(
 has_table_privilege('service_role','public.automation_jobs','INSERT')
 and has_table_privilege('service_role','public.automation_jobs','UPDATE')
 and not has_table_privilege('service_role','public.automation_jobs','DELETE'),
 'service role can process jobs without hard-delete privileges'
);
select ok(
 not has_function_privilege('authenticated','public.claim_automation_jobs(integer)','EXECUTE')
 and has_function_privilege('service_role','public.claim_automation_jobs(integer)','EXECUTE'),
 'only service role can claim automation jobs'
);
select ok(
 not has_function_privilege('authenticated','public.complete_automation_job(uuid,uuid,jsonb)','EXECUTE')
 and has_function_privilege('service_role','public.complete_automation_job(uuid,uuid,jsonb)','EXECUTE'),
 'only service role can complete automation jobs'
);
select ok(
 not has_function_privilege('authenticated','public.fail_automation_job(uuid,uuid,text,integer)','EXECUTE')
 and has_function_privilege('service_role','public.fail_automation_job(uuid,uuid,text,integer)','EXECUTE'),
 'only service role can schedule automation retries'
);
select ok(
 (select prosecdef and proconfig @> array['search_path=""']
  from pg_proc where oid='private.is_active_workspace_owner(uuid)'::regprocedure),
 'owner policy helper is security-definer with a pinned search path'
);

select is(
 (select count(*)::integer from public.automation_workflows
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and name='Immediate lead response draft'),
 1,
 'new workspace receives one default lead-response workflow'
);
select is(
 (select count(*)::integer from public.automation_workflows
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and name='24-hour follow-up draft'),
 1,
 'new workspace receives one default 24-hour follow-up workflow'
);
select is(
 (select count(*)::integer from public.automation_workflows
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and name='AI lead qualification'),
 1,
 'new workspace receives one default AI qualification workflow'
);
select is(
 (select enabled from public.automation_workflows
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and name='AI lead qualification'),
 false,
 'AI qualification remains disabled until explicit owner configuration'
);
select is(
 (select enabled from public.automation_workflows
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and name='24-hour follow-up draft'),
 false,
 'default follow-up workflow is disabled until owner configuration'
);
select is(
 (select status from public.message_templates
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and name='Default follow-up'),
 'draft',
 'default follow-up template is a draft and cannot be sent'
);
select is(
 (select enabled from public.automation_workflows
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and name='Immediate lead response draft'),
 false,
 'default lead-response workflow is disabled until owner configuration'
);
select is(
 (select status from public.message_templates
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and name='Default lead response'),
 'draft',
 'default response template is a draft and cannot be sent'
);
select is(
 (select requires_approval from public.message_templates
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and name='Default lead response'),
 true,
 'default response template requires human approval'
);

set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select set_config('request.jwt.claim.role','authenticated',true);
select is(
 (select count(*)::integer from public.automation_workflows
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
 3,
 'active workspace owner can read all three workflow configurations'
);
select lives_ok(
 $update public.automation_workflows set enabled=true
   where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
     and name in ('Immediate lead response draft','24-hour follow-up draft','AI lead qualification')$,
 'workspace owner can enable the lead-response workflow'
);
select lives_ok(
 $$$select public.create_workspace_lead(
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', null,
   'Automation', 'Lead', 'automation-lead@example.test', null,
   null, 'HVAC repair', 'No heat'
 )$$,
 'new lead creation succeeds with enabled automation workflow'
);
select is(
 (select count(*)::integer from public.automation_jobs
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and job_type='response_draft'),
 1,
 'lead-created trigger atomically enqueues one response draft job'
);
select is(
 (select count(*)::integer from public.automation_jobs
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and job_type='qualification_summary'),
 0,
 'AI qualification is not queued without explicit AI-processing consent'
);
select is(
 (select count(*)::integer from public.automation_jobs
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and job_type='followup_draft'),
 1,
 'lead-created trigger atomically enqueues one delayed follow-up draft job'
);
select ok(
 (select scheduled_at between now() + interval '23 hours' and now() + interval '25 hours'
  from public.automation_jobs
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    and job_type='followup_draft' limit 1),
 'follow-up job is scheduled approximately 24 hours after lead creation'
);
select is(
 (select payload->>'template_name' from public.automation_jobs
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and job_type='followup_draft'),
 'Default follow-up',
 'follow-up job selects its dedicated draft template'
);
select is(
 (select payload->>'requires_approval' from public.automation_jobs
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and job_type='response_draft'),
 'true',
 'queued response job requires approval'
);
select is(
 (select count(*)::integer from public.automation_jobs
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    and idempotency_key like 'lead.created:%'),
 2,
 'both lead-created jobs have stable workspace-scoped idempotency keys'
);
select id as automation_lead_id from public.leads
 where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
   and email='automation-lead@example.test' limit 1
\gset
select lives_ok(
 format('select public.create_workspace_lead(%L::uuid, null, %L, %L, %L, null, null, %L, %L)',
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Followup', 'Cancel',
   'followup-cancel@example.test', 'HVAC repair', 'Already contacted'),
 'a second lead can enter the follow-up lifecycle'
);
select id as followup_lead_id from public.leads
 where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
   and email='followup-cancel@example.test' limit 1
\gset
reset role;

insert into public.message_deliveries (
  workspace_id, lead_id, channel, purpose, recipient, subject, body, status, idempotency_key
)
values (
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', :'automation_lead_id'::uuid,
  'email', 'service_response', 'automation-lead@example.test',
  'Approved draft', 'A test draft awaiting approval.', 'pending_approval',
  'delivery:' || :'automation_lead_id'
);
set local role service_role;
insert into public.automation_executions (workspace_id, job_id, attempt_number, status)
select workspace_id, id, 1, 'started'
  from public.automation_jobs
 where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
   and job_type='response_draft'
 limit 1
on conflict (workspace_id, job_id, attempt_number) do nothing;
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select set_config('request.jwt.claim.role','authenticated',true);
select lives_ok(
 format('insert into public.lead_consents (workspace_id,lead_id,channel,purpose,granted,captured_from) values (%L::uuid,%L::uuid,%L,%L,true,%L)',
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', :'followup_lead_id', 'email', 'ai_processing', 'manual'),
 'workspace owner can grant explicit AI-processing consent'
);
select is(
 (select count(*)::integer from public.automation_jobs
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    and lead_id=:'followup_lead_id'::uuid and job_type='qualification_summary'),
 1,
 'AI consent trigger enqueues one qualification job'
);
select lives_ok(
 format('insert into public.lead_consents (workspace_id,lead_id,channel,purpose,granted,captured_from) values (%L::uuid,%L::uuid,%L,%L,false,%L)',
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', :'followup_lead_id', 'phone', 'ai_processing', 'manual'),
 'workspace owner can revoke AI-processing consent from a different channel'
);
select is(
 (select status from public.automation_jobs
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    and lead_id=:'followup_lead_id'::uuid and job_type='qualification_summary'),
 'cancelled',
 'AI-processing consent revocation cancels qualification jobs regardless of contact channel'
);
select lives_ok(
 format('select public.update_workspace_lead_status(%L::uuid, %L::uuid, %L)',
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', :'followup_lead_id', 'contacted'),
 'first contact can be recorded for a follow-up lead'
);
select is(
 (select status from public.automation_jobs
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    and lead_id=:'followup_lead_id'::uuid and job_type='followup_draft'),
 'cancelled',
 'first contact cancels the scheduled follow-up job'
);
select lives_ok(
 format('select public.update_workspace_lead_status(%L::uuid, %L::uuid, %L)',
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', :'automation_lead_id', 'booked'),
 'workspace owner can book the lead'
);
select is(
 (select status from public.automation_jobs
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    and lead_id=:'automation_lead_id'::uuid and job_type='followup_draft'),
 'cancelled',
 'booking a lead cancels pending follow-up jobs'
);
select lives_ok(
 format('insert into public.lead_consents (workspace_id,lead_id,channel,purpose,granted,captured_from) values (%L::uuid,%L::uuid,%L,%L,false,%L)',
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', :'automation_lead_id', 'email', 'service_response', 'manual'),
 'workspace owner can record an email service-response consent revocation'
);
select is(
 (select status from public.automation_jobs
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    and lead_id=:'automation_lead_id'::uuid and job_type='response_draft'),
 'cancelled',
 'revoking matching consent cancels pending response jobs'
);
select is(
 (select count(*)::integer from public.lead_consents
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    and lead_id=:'automation_lead_id'::uuid and granted=false),
 1,
 'consent revocation remains in the append-only consent ledger'
);
select is(
 (select status from public.message_deliveries
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    and idempotency_key='delivery:' || :'automation_lead_id'),
 'cancelled',
 'consent revocation cancels an already queued message draft'
);
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','33333333-3333-4333-8333-333333333333',true);
select set_config('request.jwt.claim.role','authenticated',true);
select is((select count(*)::integer from public.automation_workflows),0,'customer membership cannot read automation workflows');
select is((select count(*)::integer from public.automation_jobs),0,'customer membership cannot read automation jobs');
select is((select count(*)::integer from public.message_templates),0,'customer membership cannot read message templates');
select is((select count(*)::integer from public.automation_executions),0,'customer membership cannot read automation executions');
select is((select count(*)::integer from public.message_deliveries),0,'customer membership cannot read message deliveries');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
select set_config('request.jwt.claim.role','authenticated',true);
select is((select count(*)::integer from public.automation_jobs),0,'tenant B cannot read tenant A automation jobs');
select is((select count(*)::integer from public.automation_executions),0,'tenant B cannot read tenant A automation executions');
select is((select count(*)::integer from public.message_deliveries),0,'tenant B cannot read tenant A message deliveries');
reset role;

select * from finish();
rollback;
