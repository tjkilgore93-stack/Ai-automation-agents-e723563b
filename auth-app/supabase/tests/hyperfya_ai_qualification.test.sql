begin;
select plan(17);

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

set local role service_role;
insert into public.lead_ai_assessments (
 workspace_id,lead_id,model,prompt_version,input_hash,summary,service_category,urgency,
 confidence,qualification_questions,recommended_next_action,response_draft,safety_escalation
)
values (
 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','12121212-1212-4121-8121-121212121212',
 'gpt-6-luna','hvac-v1',repeat('a',64),
 'Customer reports no heat and requests HVAC repair.',
 'Heating repair','urgent',0.92,
 '["Is anyone in the home medically vulnerable?","Is the system making unusual noises?"]'::jsonb,
 'Have a qualified technician contact the customer promptly.',
 'Thanks for contacting us. We received your heating repair request and will follow up shortly.',
 false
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
