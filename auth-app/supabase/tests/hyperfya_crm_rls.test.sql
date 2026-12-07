begin;
select plan(37);

insert into auth.users (id, aud, role, email, encrypted_password, created_at, updated_at)
values
 ('33333333-3333-4333-8333-333333333333','authenticated','authenticated','crm-customer@example.test','',now(),now())
on conflict (id) do nothing;

insert into public.workspace_memberships (workspace_id,user_id,role,status)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','33333333-3333-4333-8333-333333333333','customer','active')
on conflict (workspace_id,user_id) do nothing;

insert into public.lead_sources (id,workspace_id,name,source_type,source_key_hash)
values
 ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Website','website',repeat('a',64)),
 ('ffffffff-ffff-4fff-8fff-ffffffffffff','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','Referral','referral',repeat('b',64))
on conflict (id) do nothing;

insert into public.leads (id,workspace_id,source_id,email,first_name,status,assigned_to_user_id)
values
 ('12121212-1212-4121-8121-121212121212','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','lead-a@example.test','Lead','new','11111111-1111-4111-8111-111111111111'),
 ('34343434-3434-4343-8343-343434343434','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','ffffffff-ffff-4fff-8fff-ffffffffffff','lead-b@example.test','Lead','new','22222222-2222-4222-8222-222222222222')
on conflict (id) do nothing;

insert into public.lead_events (workspace_id,lead_id,event_type,actor_user_id)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','12121212-1212-4121-8121-121212121212','lead.created','11111111-1111-4111-8111-111111111111');
insert into public.lead_notes (workspace_id,lead_id,author_user_id,body)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','12121212-1212-4121-8121-121212121212','11111111-1111-4111-8111-111111111111','Internal note');
insert into public.lead_consents (workspace_id,lead_id,channel,purpose,granted,captured_from)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','12121212-1212-4121-8121-121212121212','email','service_response',true,'website');

select has_table('public','lead_sources','lead sources table exists');
select has_table('public','leads','leads table exists');
select has_table('public','lead_events','lead events table exists');
select has_table('public','lead_notes','lead notes table exists');
select has_table('public','lead_consents','lead consents table exists');

select ok(
 (select bool_and(c.relrowsecurity) from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relname in ('lead_sources','leads','lead_events','lead_notes','lead_consents')),
 'all CRM tables have row-level security enabled'
);
select ok(
 not has_table_privilege('anon','public.leads','SELECT')
 and not has_table_privilege('anon','public.lead_sources','SELECT')
 and not has_table_privilege('anon','public.lead_events','SELECT')
 and not has_table_privilege('anon','public.lead_notes','SELECT')
 and not has_table_privilege('anon','public.lead_consents','SELECT'),
 'anonymous role cannot read CRM tables'
);
select ok(
 has_table_privilege('authenticated','public.leads','SELECT')
 and has_table_privilege('authenticated','public.leads','INSERT')
 and has_table_privilege('authenticated','public.leads','UPDATE')
 and not has_table_privilege('authenticated','public.leads','DELETE'),
 'authenticated CRM operators have no hard-delete grant on leads'
);
select ok(
 not has_table_privilege('authenticated','public.lead_events','UPDATE')
 and not has_table_privilege('authenticated','public.lead_events','DELETE')
 and not has_table_privilege('authenticated','public.lead_notes','UPDATE')
 and not has_table_privilege('authenticated','public.lead_notes','DELETE')
 and not has_table_privilege('authenticated','public.lead_consents','UPDATE')
 and not has_table_privilege('authenticated','public.lead_consents','DELETE'),
 'events, notes, and consent history are append-only for client sessions'
);
select ok(
 has_table_privilege('service_role','public.leads','SELECT')
 and has_table_privilege('service_role','public.leads','INSERT')
 and has_table_privilege('service_role','public.leads','UPDATE')
 and has_table_privilege('service_role','public.lead_events','INSERT')
 and not has_table_privilege('service_role','public.lead_events','UPDATE')
 and not has_table_privilege('service_role','public.lead_events','DELETE')
 and not has_table_privilege('service_role','public.lead_notes','UPDATE')
 and not has_table_privilege('service_role','public.lead_notes','DELETE')
 and not has_table_privilege('service_role','public.lead_consents','UPDATE')
 and not has_table_privilege('service_role','public.lead_consents','DELETE'),
 'server service role can append but cannot rewrite CRM history or consent'
);
select ok(
 (select prosecdef and proconfig @> array['search_path=""'] from pg_proc
  where oid='private.is_active_workspace_operator(uuid)'::regprocedure),
 'CRM operator helper is security-definer with an empty search path'
);
select ok(
 not has_function_privilege('anon','private.is_active_workspace_operator(uuid)','EXECUTE')
 and has_function_privilege('authenticated','private.is_active_workspace_operator(uuid)','EXECUTE'),
 'CRM operator helper is not callable by anonymous sessions'
);
select ok(
 exists(select 1 from pg_policies where schemaname='public' and tablename='leads'
  and policyname='leads_operator_access' and cmd='ALL'),
 'lead access policy restricts all operations to active workspace operators'
);
select ok(
 exists(select 1 from pg_policies where schemaname='public' and tablename='lead_consents'
  and policyname='lead_consents_operator_append' and cmd='INSERT'),
 'consent append policy requires an active workspace operator'
);
select ok(
 exists(select 1 from pg_constraint where conrelid='public.leads'::regclass
  and contype='f' and pg_get_constraintdef(oid) ilike '%workspace_id, source_id%'),
 'lead source relationship is constrained to the same workspace'
);
select ok(
 exists(select 1 from pg_constraint where conrelid='public.leads'::regclass
  and contype='f' and pg_get_constraintdef(oid) ilike '%workspace_id, assigned_to_user_id%'),
 'lead assignment relationship is constrained to the same workspace'
);
select ok(
 exists(select 1 from pg_constraint where conrelid='public.lead_events'::regclass
  and contype='f' and pg_get_constraintdef(oid) ilike '%workspace_id, lead_id%'),
 'lead events cannot reference a lead in another workspace'
);
select ok(
 exists(select 1 from pg_constraint where conrelid='public.lead_notes'::regclass
  and contype='f' and pg_get_constraintdef(oid) ilike '%workspace_id, lead_id%')
 and exists(select 1 from pg_constraint where conrelid='public.lead_consents'::regclass
  and contype='f' and pg_get_constraintdef(oid) ilike '%workspace_id, lead_id%'),
 'notes and consent records are constrained to their parent lead workspace'
);
select ok(
 exists(select 1 from pg_indexes where schemaname='public' and indexname='leads_workspace_status_created_idx')
 and exists(select 1 from pg_indexes where schemaname='public' and indexname='lead_events_workspace_lead_time_idx'),
 'CRM workspace pipeline and event timeline indexes exist'
);
select ok(
 exists(select 1 from pg_constraint where conrelid='public.leads'::regclass
  and contype='c' and pg_get_constraintdef(oid) ilike '%status%new%contacted%qualified%booked%won%lost%disqualified%'),
 'lead pipeline status values are constrained'
);
select ok(
 exists(select 1 from pg_constraint where conrelid='public.lead_consents'::regclass
  and contype='c' and pg_get_constraintdef(oid) ilike '%channel%email%sms%phone%'),
 'communication channels are constrained to supported values'
);
select ok(
 exists(select 1 from pg_constraint where conrelid='public.leads'::regclass
  and contype='c' and pg_get_constraintdef(oid) ilike '%char_length(btrim(email))%')
 and exists(select 1 from pg_constraint where conrelid='public.leads'::regclass
  and contype='c' and pg_get_constraintdef(oid) ilike '%char_length(btrim(phone))%'),
 'lead contact fields enforce bounded valid email or phone data'
);
select ok(
 not has_function_privilege('anon','public.create_workspace_lead(uuid,uuid,text,text,text,text,text,text,text)','EXECUTE')
 and has_function_privilege('authenticated','public.create_workspace_lead(uuid,uuid,text,text,text,text,text,text,text)','EXECUTE')
 and not (select prosecdef from pg_proc where oid='public.create_workspace_lead(uuid,uuid,text,text,text,text,text,text,text)'::regprocedure),
 'lead creation RPC is authenticated-only and uses invoker security'
);
select ok(
 (select proconfig @> array['search_path=""']
   and prosrc ilike '%lead.created%'
   and prosrc ilike '%insert into public.lead_events%'
  from pg_proc where oid='public.create_workspace_lead(uuid,uuid,text,text,text,text,text,text,text)'::regprocedure),
 'lead creation pins search_path and writes the initial event in the same transaction'
);

set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select set_config('request.jwt.claim.role','authenticated',true);
select lives_ok(
 $select public.create_workspace_lead(
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
   'API', 'Created', 'api-created@example.test', null, null, 'HVAC repair', null
 )$,
 'tenant A operator can create a lead and its initial event atomically'
);
select is((select count(*)::integer from public.leads),2,'tenant A operator sees only tenant A leads including the new lead');
select is((select count(*)::integer from public.lead_sources),1,'tenant A operator sees only tenant A sources');
select is((select count(*)::integer from public.lead_events),2,'tenant A operator sees only tenant A events including the creation event');
select is((select count(*)::integer from public.lead_notes),1,'tenant A operator sees only tenant A notes');
select is((select count(*)::integer from public.lead_consents),1,'tenant A operator sees only tenant A consent records');
select is((select count(*)::integer from public.leads where id='34343434-3434-4343-8343-343434343434'),0,'tenant A cannot read tenant B lead by identifier');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
select set_config('request.jwt.claim.role','authenticated',true);
select is((select count(*)::integer from public.leads),1,'tenant B operator sees only tenant B leads');
select is((select count(*)::integer from public.leads where id='12121212-1212-4121-8121-121212121212'),0,'tenant B cannot read tenant A lead by identifier');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','33333333-3333-4333-8333-333333333333',true);
select set_config('request.jwt.claim.role','authenticated',true);
select is((select count(*)::integer from public.leads),0,'customer membership cannot read CRM leads');
select is((select count(*)::integer from public.lead_sources),0,'customer membership cannot read lead sources');
select is((select count(*)::integer from public.lead_notes),0,'customer membership cannot read internal notes');
select is((select count(*)::integer from public.lead_consents),0,'customer membership cannot read consent records');
reset role;

select * from finish();
rollback;
