begin;
select plan(24);

insert into auth.users (id,aud,role,email,encrypted_password,created_at,updated_at)
values ('11111111-1111-4111-8111-111111111111','authenticated','authenticated','intake-owner@example.test','',now(),now())
on conflict (id) do nothing;

insert into public.workspaces (id,name,slug,status)
values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Intake A','intake-a','active'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','Intake B','intake-b','active')
on conflict (id) do nothing;

insert into public.workspace_memberships (workspace_id,user_id,role,status)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','owner','active')
on conflict (workspace_id,user_id) do nothing;

insert into public.lead_sources (id,workspace_id,name,source_type,source_key_hash)
values ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Public website','website',repeat('c',64))
on conflict (id) do nothing;

select has_table('public','lead_intake_requests','public intake idempotency table exists');
select has_table('public','lead_intake_rate_limits','public intake rate-limit table exists');
select ok(
 (select bool_and(relrowsecurity) from pg_class
  where relname in ('lead_intake_requests','lead_intake_rate_limits')),
 'public intake support tables have row-level security enabled'
);
select ok(
 not has_table_privilege('anon','public.lead_intake_requests','SELECT')
 and not has_table_privilege('anon','public.lead_intake_rate_limits','SELECT'),
 'anonymous clients cannot read intake request or rate-limit records'
);
select ok(
 not has_table_privilege('authenticated','public.lead_intake_requests','SELECT')
 and not has_table_privilege('authenticated','public.lead_intake_rate_limits','SELECT'),
 'authenticated workspace users cannot inspect private intake control records'
);
select ok(
 has_table_privilege('service_role','public.lead_intake_requests','SELECT')
 and has_table_privilege('service_role','public.lead_intake_requests','INSERT')
 and has_table_privilege('service_role','public.lead_intake_rate_limits','UPDATE')
 and not has_table_privilege('service_role','public.lead_intake_requests','DELETE'),
 'service role has least-privilege access to intake control records'
);
select ok(
 has_function_privilege('service_role','public.create_public_workspace_lead(text,uuid,text,text,text,text,text,text,text,text,boolean,boolean)','EXECUTE')
 and not has_function_privilege('authenticated','public.create_public_workspace_lead(text,uuid,text,text,text,text,text,text,text,text,boolean,boolean)','EXECUTE')
 and not has_function_privilege('anon','public.create_public_workspace_lead(text,uuid,text,text,text,text,text,text,text,text,boolean,boolean)','EXECUTE'),
 'public lead creation RPC is executable only by the server service role'
);
select ok(
 has_function_privilege('authenticated','public.get_workspace_lead_analytics(uuid)','EXECUTE')
 and not has_function_privilege('anon','public.get_workspace_lead_analytics(uuid)','EXECUTE'),
 'workspace analytics RPC is available only to authenticated members'
);
select ok(
 exists(select 1 from pg_indexes where schemaname='public' and indexname='lead_sources_source_key_hash_global_idx'),
 'source credentials are globally unique by hash'
);
select ok(
 exists(select 1 from pg_constraint where conrelid='public.lead_intake_requests'::regclass
  and contype='p' and pg_get_constraintdef(oid) ilike '%workspace_id, request_id%'),
 'intake request idempotency is scoped to workspace'
);

set local role service_role;
select ok(
 (select result_lead_id is not null and result_workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid
    and result_duplicate=false and result_rate_limited=false
  from public.create_public_workspace_lead(
   repeat('c',64),'12121212-1212-4121-8121-121212121212',repeat('d',64),
   'First','Lead','lead@example.test',null,'Test HVAC','AC repair','No cooling',true,false
  )),
 'server intake creates a lead only from an active source credential'
);
select is(
 (select count(*)::integer from public.lead_intake_requests
  where request_id='12121212-1212-4121-8121-121212121212'),
 1,
 'successful public intake stores one idempotency record'
);
select is(
 (select count(*)::integer from public.lead_events
  where event_type='lead.created' and details->>'intake'='server_to_server'),
 1,
 'public intake creates a timeline event atomically'
);
select is(
 (select count(*)::integer from public.lead_consents
  where channel='email' and purpose='service_response' and granted=true),
 1,
 'service-response consent is stored as an explicit purpose-specific grant'
);
select is(
 (select count(*)::integer from public.lead_consents
  where channel='email' and purpose='marketing' and granted=false),
 1,
 'service-response consent is not treated as marketing consent'
);
select ok(
 (select result_duplicate=true
  from public.create_public_workspace_lead(
   repeat('c',64),'12121212-1212-4121-8121-121212121212',repeat('d',64),
   'First','Lead','lead@example.test',null,'Test HVAC','AC repair','No cooling',true,false
  )),
 'replayed request IDs return the existing lead instead of creating duplicates'
);
select is(
 (select count(*)::integer from public.leads
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
 1,
 'idempotent replay does not create a second lead'
);

insert into public.lead_intake_rate_limits (workspace_id,source_id,ip_hash,window_started_at,request_count)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',repeat('e',64),clock_timestamp(),30)
on conflict (workspace_id,source_id,ip_hash) do update set request_count=30,window_started_at=clock_timestamp();
select ok(
 (select result_rate_limited=true and result_lead_id is null
  from public.create_public_workspace_lead(
   repeat('c',64),'34343434-3434-4343-8343-343434343434',repeat('e',64),
   'Rate','Limited','rate@example.test',null,null,'HVAC',null,true,false
  )),
 'public intake returns a rate-limit result after the per-source IP threshold'
);

update public.leads
   set status='won',
       last_contacted_at=created_at + interval '10 minutes',
       booked_at=created_at + interval '20 minutes'
 where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select is(
 (select total_leads from public.get_workspace_lead_analytics('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')),
 1::bigint,
 'analytics returns the selected workspace lead total'
);
select is(
 (select won_leads from public.get_workspace_lead_analytics('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')),
 1::bigint,
 'analytics counts won leads from persisted CRM state'
);
select is(
 (select median_response_minutes from public.get_workspace_lead_analytics('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')),
 10::numeric,
 'analytics calculates median time to first contact'
);
select is(
 (select win_conversion_percent from public.get_workspace_lead_analytics('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')),
 100::numeric,
 'analytics calculates win conversion from recorded leads'
);
select throws_ok(
 $$select * from public.get_workspace_lead_analytics('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')$$,
 '42501',
 'WORKSPACE_ACCESS_DENIED',
 'analytics cannot read another workspace without active membership'
);

select * from finish();
rollback;
