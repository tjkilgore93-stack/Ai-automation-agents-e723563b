begin;
select plan(19);

insert into auth.users (id,aud,role,email,encrypted_password,created_at,updated_at)
values
 ('11111111-1111-4111-8111-111111111111','authenticated','authenticated','lifecycle-a@example.test','',now(),now()),
 ('22222222-2222-4222-8222-222222222222','authenticated','authenticated','lifecycle-b@example.test','',now(),now()),
 ('33333333-3333-4333-8333-333333333333','authenticated','authenticated','lifecycle-customer@example.test','',now(),now())
on conflict (id) do nothing;

insert into public.workspaces (id,name,slug,status)
values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Lifecycle A','lifecycle-a','active'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','Lifecycle B','lifecycle-b','active')
on conflict (id) do nothing;

insert into public.workspace_memberships (workspace_id,user_id,role,status)
values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','owner','active'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','22222222-2222-4222-8222-222222222222','owner','active'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','33333333-3333-4333-8333-333333333333','customer','active')
on conflict (workspace_id,user_id) do nothing;

insert into public.leads (id,workspace_id,email,status)
values
 ('12121212-1212-4121-8121-121212121212','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','lifecycle-lead@example.test','new'),
 ('13131313-1313-4131-8131-131313131313','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','qualified-lead@example.test','new');

select ok(
 not has_function_privilege('anon','public.update_workspace_lead_status(uuid,uuid,text)','EXECUTE')
 and has_function_privilege('authenticated','public.update_workspace_lead_status(uuid,uuid,text)','EXECUTE')
 and not (select prosecdef from pg_proc where oid='public.update_workspace_lead_status(uuid,uuid,text)'::regprocedure),
 'status update RPC is authenticated-only and uses invoker security'
);
select ok(
 (select proconfig @> array['search_path=""'] and prosrc ilike '%lead.status_changed%'
  from pg_proc where oid='public.update_workspace_lead_status(uuid,uuid,text)'::regprocedure),
 'status update pins search_path and records a timeline event'
);
select ok(
 not has_function_privilege('anon','public.add_workspace_lead_note(uuid,uuid,text)','EXECUTE')
 and has_function_privilege('authenticated','public.add_workspace_lead_note(uuid,uuid,text)','EXECUTE')
 and not (select prosecdef from pg_proc where oid='public.add_workspace_lead_note(uuid,uuid,text)'::regprocedure),
 'note creation RPC is authenticated-only and uses invoker security'
);
select ok(
 (select proconfig @> array['search_path=""'] and prosrc ilike '%lead.note_added%'
  from pg_proc where oid='public.add_workspace_lead_note(uuid,uuid,text)'::regprocedure),
 'note creation pins search_path and records a timeline event'
);

set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select set_config('request.jwt.claim.role','authenticated',true);
select lives_ok(
 $select public.update_workspace_lead_status(
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '12121212-1212-4121-8121-121212121212',
   'contacted'
 )$,
 'workspace owner can move a lead to contacted'
);
select lives_ok(
 $select public.update_workspace_lead_status(
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '13131313-1313-4131-8131-131313131313',
   'qualified'
 )$,
 'workspace owner can move a lead directly to qualified'
);
select ok(
 (select last_contacted_at is not null from public.leads
  where id='13131313-1313-4131-8131-131313131313'),
 'advancing directly to qualified records the first-contact timestamp'
);
select is(
 (select status from public.leads where id='12121212-1212-4121-8121-121212121212'),
 'contacted',
 'lead status changes inside the selected workspace'
);
select is(
 (select count(*)::integer from public.lead_events where lead_id='12121212-1212-4121-8121-121212121212' and event_type='lead.status_changed'),
 1,
 'status transition creates exactly one timeline event'
);
select is(
 (select details->>'from' from public.lead_events where lead_id='12121212-1212-4121-8121-121212121212' and event_type='lead.status_changed' limit 1),
 'new',
 'status event records the previous stage'
);
select is(
 (select details->>'to' from public.lead_events where event_type='lead.status_changed' limit 1),
 'contacted',
 'status event records the new stage'
);
select lives_ok(
 $$select public.add_workspace_lead_note(
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '12121212-1212-4121-8121-121212121212',
   'Called and left a voicemail.'
 )$$,
 'workspace owner can add an internal lead note'
);
select is(
 (select count(*)::integer from public.lead_notes where lead_id='12121212-1212-4121-8121-121212121212'),
 1,
 'internal note is stored against the selected lead'
);
select is(
 (select count(*)::integer from public.lead_events where event_type='lead.note_added'),
 1,
 'note creation produces one timeline event'
);
select throws_ok(
 $$select public.update_workspace_lead_status(
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '12121212-1212-4121-8121-121212121212',
   'admin'
 )$$,
 '22023',
 'INVALID_LEAD_STATUS',
 'unsupported pipeline stages are rejected'
);
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
select set_config('request.jwt.claim.role','authenticated',true);
select throws_ok(
 $$select public.update_workspace_lead_status(
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '12121212-1212-4121-8121-121212121212',
   'won'
 )$$,
 'P0002',
 'LEAD_NOT_FOUND',
 'a different tenant cannot transition another workspace lead'
);
select throws_ok(
 $$select public.add_workspace_lead_note(
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '12121212-1212-4121-8121-121212121212',
   'Cross-tenant note'
 )$$,
 'P0002',
 'LEAD_NOT_FOUND',
 'a different tenant cannot add notes to another workspace lead'
);
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','33333333-3333-4333-8333-333333333333',true);
select set_config('request.jwt.claim.role','authenticated',true);
select throws_ok(
 $$select public.update_workspace_lead_status(
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '12121212-1212-4121-8121-121212121212',
   'won'
 )$$,
 'P0002',
 'LEAD_NOT_FOUND',
 'customer membership cannot transition CRM leads'
);
select is(
 (select count(*)::integer from public.lead_notes),
 0,
 'customer membership cannot read internal lead notes'
);
reset role;

select * from finish();
rollback;
