begin;
select plan(39);

select has_table('public','lead_intake_rate_limits','lead intake rate-limit ledger exists');
select ok(
 exists(select 1 from information_schema.columns
  where table_schema='public' and table_name='leads' and column_name='intake_idempotency_key'),
 'lead records store an intake idempotency key'
);
select ok(
 exists(select 1 from pg_constraint where conrelid='public.leads'::regclass
  and conname='leads_workspace_intake_idempotency_key_unique' and contype='u'),
 'intake idempotency is unique within a workspace'
);
select ok(
 exists(select 1 from pg_indexes where schemaname='public'
  and indexname='lead_sources_source_key_hash_global_idx'),
 'source token hashes are globally unique'
);
select ok(
 (select relrowsecurity from pg_class where oid='public.lead_intake_rate_limits'::regclass),
 'rate-limit ledger has RLS enabled'
);
select ok(
 not has_table_privilege('anon','public.lead_intake_rate_limits','SELECT')
 and not has_table_privilege('authenticated','public.lead_intake_rate_limits','SELECT'),
 'browser roles cannot inspect rate-limit counters'
);
select ok(
 not has_function_privilege('anon','public.create_integrated_workspace_lead(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean,boolean)','EXECUTE')
 and not has_function_privilege('authenticated','public.create_integrated_workspace_lead(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean,boolean)','EXECUTE')
 and has_function_privilege('service_role','public.create_integrated_workspace_lead(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean,boolean)','EXECUTE'),
 'only server service role can create integrated public leads'
);
select ok(
 not has_column_privilege('authenticated','public.lead_sources','source_key_hash','SELECT')
 and has_column_privilege('authenticated','public.lead_sources','name','SELECT'),
 'workspace clients can read source settings but not source token hashes'
);
select ok(
 (select prosecdef and proconfig @> array['search_path=""']
  from pg_proc where oid='public.create_integrated_workspace_lead(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean,boolean)'::regprocedure),
 'integrated lead creation is security-definer with a pinned search path'
);

insert into public.workspaces (id,name,slug,status)
values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Intake A','intake-a','active'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','Intake B','intake-b','active')
on conflict (id) do nothing;

insert into public.lead_sources (
 id,workspace_id,name,source_type,source_key_hash,status,public_intake_enabled,allowed_origins,rate_limit_per_minute
)
values
 ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Website A','website',repeat('a',64),'active',true,array['https://example.com'],20),
 ('ffffffff-ffff-4fff-8fff-ffffffffffff','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','Website B','website',repeat('b',64),'active',true,array['https://example.org'],1)
on conflict (id) do nothing;

set local role service_role;
select public.create_integrated_workspace_lead(
 repeat('a',64),'intake-key-a-0001','https://example.com',
 'Jamie','Lee','JAMIE@EXAMPLE.COM',null,'Example Co','HVAC repair','No heat',
 true,false
) as intake_lead_id
\gset

select is(
 (select count(*)::integer from public.leads
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    and intake_idempotency_key='intake-key-a-0001'),
 1,
 'valid website intake creates exactly one lead'
);
select is(
 (select workspace_id from public.leads where id=:'intake_lead_id'::uuid),
 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
 'workspace is resolved from the server-side source token, not the request body'
);
select is(
 (select source_id from public.leads where id=:'intake_lead_id'::uuid),
 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid,
 'lead is attributed to its configured source'
);
select is(
 (select status from public.leads where id=:'intake_lead_id'::uuid),
 'new',
 'website intake starts in the new pipeline stage'
);
select is(
 (select priority from public.leads where id=:'intake_lead_id'::uuid),
 'normal',
 'website intake cannot choose an elevated priority'
);
select is(
 (select email from public.leads where id=:'intake_lead_id'::uuid),
 'jamie@example.com',
 'website intake normalizes email casing and whitespace'
);
select is(
 (select captured_from from public.lead_consents
  where lead_id=:'intake_lead_id'::uuid and purpose='service_response'),
 'website',
 'website consent records preserve their capture source'
);
select is(
 (select count(*)::integer from public.lead_events
  where lead_id=:'intake_lead_id'::uuid and event_type='lead.created'),
 1,
 'website intake creates one initial timeline event'
);
select is(
 (select count(*)::integer from public.lead_consents where lead_id=:'intake_lead_id'::uuid),
 3,
 'website intake records service-response, marketing, and AI-processing consent choices'
);
select is(
 (select granted from public.lead_consents
  where lead_id=:'intake_lead_id'::uuid and purpose='service_response'),
 true,
 'service-response consent is recorded as granted'
);
select is(
 (select granted from public.lead_consents
  where lead_id=:'intake_lead_id'::uuid and purpose='marketing'),
 false,
 'marketing consent remains false unless explicitly opted in'
);
select is(
 (select granted from public.lead_consents
  where lead_id=:'intake_lead_id'::uuid and purpose='ai_processing'),
 false,
 'AI processing consent remains false unless separately opted in'
);
select public.create_integrated_workspace_lead(
 repeat('a',64),'intake-key-a-ai-0001','https://example.com',
 'AI','Consented','ai-consent@example.com',null,'Example Co','HVAC repair','No heat',
 true,false,true
) as ai_consent_lead_id
\gset
select is(
 (select granted from public.lead_consents
  where lead_id=:'ai_consent_lead_id'::uuid and purpose='ai_processing'),
 true,
 'separate explicit AI-processing consent is recorded when selected'
);
select is(
 public.create_integrated_workspace_lead(
  repeat('a',64),'intake-key-a-0001','https://example.com',
  'Jamie','Lee','jamie@example.com',null,'Example Co','HVAC repair','No heat',
  true,false
 ),
 :'intake_lead_id'::uuid,
 'replayed idempotency key returns the original lead'
);
select is(
 (select count(*)::integer from public.leads
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    and intake_idempotency_key='intake-key-a-0001'),
 1,
 'idempotent replay does not create a duplicate lead'
);

insert into public.lead_consents (workspace_id, lead_id, channel, purpose, granted, captured_from, captured_at)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', :'intake_lead_id'::uuid, 'sms', 'marketing', true, 'manual', clock_timestamp());

select public.create_integrated_workspace_lead(
 repeat('a',64),'intake-key-a-refresh-0001','https://example.com',
 'Jamie','Lee','jamie@example.com',null,'Example Co','HVAC repair','No heat',
 true,true,true
) as refreshed_lead_id
\gset
select is(
 :'refreshed_lead_id'::uuid,
 :'intake_lead_id'::uuid,
 'changed consent from the same website source reuses the existing CRM lead'
);
select is(
 (select count(*)::integer from public.leads
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    and source_id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
    and email='jamie@example.com'),
 1,
 'consent refresh does not create a duplicate source/contact lead'
);
select is(
 (select granted from public.lead_consents
  where lead_id=:'intake_lead_id'::uuid and purpose='marketing' and channel='email'
  order by captured_at desc, id desc limit 1),
 true,
 'email marketing opt-in is appended despite a newer SMS grant'
);
select is(
 (select granted from public.lead_consents
  where lead_id=:'intake_lead_id'::uuid and purpose='ai_processing'
  order by captured_at desc, id desc limit 1),
 true,
 'AI-processing opt-in is appended to the existing lead consent history'
);
select is(
 (select count(*)::integer from public.lead_consents where lead_id=:'intake_lead_id'::uuid),
 6,
 'consent refresh appends only the two changed purpose records'
);
select is(
 (select count(*)::integer from public.lead_events
  where lead_id=:'intake_lead_id'::uuid and event_type='lead.consent_updated'),
 1,
 'consent refresh writes one immutable timeline event'
);
select public.create_integrated_workspace_lead(
 repeat('a',64),'intake-key-a-unchecked-0001','https://example.com',
 'Jamie','Lee','jamie@example.com',null,'Example Co','HVAC repair','No heat',
 true,false,false
);
select is(
 (select granted from public.lead_consents
  where lead_id=:'intake_lead_id'::uuid and purpose='marketing' and channel='email'
  order by captured_at desc, id desc limit 1),
 true,
 'unchecked returning marketing consent leaves the previous grant unchanged'
);
select is(
 (select granted from public.lead_consents
  where lead_id=:'intake_lead_id'::uuid and purpose='ai_processing'
  order by captured_at desc, id desc limit 1),
 true,
 'unchecked returning AI consent leaves the previous grant unchanged'
);
select public.create_integrated_workspace_lead(
 repeat('a',64),'intake-key-a-revoked-0001','https://example.com',
 'Jamie','Lee','jamie@example.com',null,'Example Co','HVAC repair','No heat',
 true,false,false,true
);
select is(
 (select granted from public.lead_consents
  where lead_id=:'intake_lead_id'::uuid and purpose='marketing' and channel='email'
  order by captured_at desc, id desc limit 1),
 false,
 'explicit marketing revocation appends a denied email consent'
);
select throws_ok(
 $$select public.create_integrated_workspace_lead(
   repeat('a',64),'intake-key-a-0002','https://evil.example',
   'Bad','Origin','bad@example.com',null,null,null,null,true,false
 )$$,
 '42501',
 'INTAKE_SOURCE_UNAVAILABLE',
 'unapproved website origins cannot use the source token'
);
select throws_ok(
 $$select public.create_integrated_workspace_lead(
   repeat('a',64),'intake-key-a-0003','https://example.com',
   'No','Consent','no-consent@example.com',null,null,null,null,false,false
 )$$,
 '42501',
 'SERVICE_RESPONSE_CONSENT_REQUIRED',
 'service-response consent is mandatory for website intake'
);
select throws_ok(
 $$select public.create_integrated_workspace_lead(
   repeat('a',64),'intake-key-a-0004','https://example.com',
   'Bad','Email','invalid-email',null,null,null,null,true,false
 )$$,
 '22023',
 'INVALID_LEAD_EMAIL',
 'invalid email addresses are rejected'
);

select public.create_integrated_workspace_lead(
 repeat('b',64),'intake-key-b-0001','https://example.org',
 'Rate','Limited','rate@example.org',null,null,null,null,true,false
) as rate_lead_id
\gset
select is(
 public.create_integrated_workspace_lead(
  repeat('b',64),'intake-key-b-0002','https://example.org',
  'Rate','Limited','rate2@example.org',null,null,null,null,true,false
 ),
 null::uuid,
 'source rate limit returns a throttled result without creating a lead'
);
select is(
 (select request_count from public.lead_intake_rate_limits
  where workspace_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    and source_id='ffffffff-ffff-4fff-8fff-ffffffffffff'
    and bucket_start=date_trunc('minute',now())),
 2,
 'rate-limit counter persists the rejected request'
);
update public.lead_sources set status='disabled', public_intake_enabled=false
 where id='ffffffff-ffff-4fff-8fff-ffffffffffff';
select throws_ok(
 $$select public.create_integrated_workspace_lead(
   repeat('b',64),'intake-key-b-0003','https://example.org',
   'Disabled','Source','disabled@example.org',null,null,null,null,true,false
 )$$,
 '42501',
 'INTAKE_SOURCE_UNAVAILABLE',
 'disabled lead sources reject new intake'
);
reset role;

select * from finish();
rollback;
