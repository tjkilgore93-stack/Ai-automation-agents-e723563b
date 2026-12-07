begin;
select plan(16);

insert into auth.users (id,aud,role,email,encrypted_password,created_at,updated_at)
values
 ('11111111-1111-4111-8111-111111111111','authenticated','authenticated','approval-owner@example.test','',now(),now()),
 ('22222222-2222-4222-8222-222222222222','authenticated','authenticated','approval-other@example.test','',now(),now()),
 ('33333333-3333-4333-8333-333333333333','authenticated','authenticated','approval-customer@example.test','',now(),now())
on conflict (id) do nothing;

insert into public.workspaces (id,name,slug,status)
values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Approval A','approval-a','active'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','Approval B','approval-b','active')
on conflict (id) do nothing;

insert into public.workspace_memberships (workspace_id,user_id,role,status)
values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','owner','active'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','22222222-2222-4222-8222-222222222222','owner','active'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','33333333-3333-4333-8333-333333333333','customer','active')
on conflict (workspace_id,user_id) do nothing;

insert into public.leads (id,workspace_id,email,status)
values
 ('12121212-1212-4121-8121-121212121212','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','approval-lead@example.test','new'),
 ('34343434-3434-4343-8343-343434343434','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','no-consent@example.test','new');

insert into public.lead_consents (workspace_id,lead_id,channel,purpose,granted,captured_from)
values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','12121212-1212-4121-8121-121212121212','email','service_response',true,'website');

insert into public.message_deliveries (
 id,workspace_id,lead_id,channel,purpose,recipient,subject,body,status,idempotency_key
)
values
 ('abababab-abab-4aba-8aba-abababababab','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','12121212-1212-4121-8121-121212121212','email','service_response','approval-lead@example.test','Thanks','We received your request.','pending_approval','approval-delivery-a'),
 ('cdcdcdcd-cdcd-4cdc-8dcd-cdcdcdcdcdcd','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','34343434-3434-4343-8343-343434343434','email','service_response','no-consent@example.test','Thanks','We received your request.','pending_approval','approval-delivery-no-consent');

select ok(
 not has_function_privilege('anon','public.approve_workspace_message_delivery(uuid,uuid)','EXECUTE')
 and has_function_privilege('authenticated','public.approve_workspace_message_delivery(uuid,uuid)','EXECUTE')
 and (select prosecdef and proconfig @> array['search_path=""']
      from pg_proc where oid='public.approve_workspace_message_delivery(uuid,uuid)'::regprocedure),
 'approval RPC is authenticated-only, security-definer, and search-path pinned'
);
select ok(
 not has_function_privilege('anon','public.reject_workspace_message_delivery(uuid,uuid)','EXECUTE')
 and has_function_privilege('authenticated','public.reject_workspace_message_delivery(uuid,uuid)','EXECUTE')
 and (select prosecdef and proconfig @> array['search_path=""']
      from pg_proc where oid='public.reject_workspace_message_delivery(uuid,uuid)'::regprocedure),
 'rejection RPC is authenticated-only, security-definer, and search-path pinned'
);
select ok(
 exists(select 1 from pg_trigger
  where tgname='automation_jobs_mark_message_delivery_failed' and not tgisinternal),
 'exhausted delivery jobs transition their message record to failed'
);

set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select set_config('request.jwt.claim.role','authenticated',true);
select lives_ok(
 $$select public.approve_workspace_message_delivery(
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'abababab-abab-4aba-8aba-abababababab'
 )$$,
 'active workspace owner can approve a consented email draft'
);
select is(
 (select status from public.message_deliveries where id='abababab-abab-4aba-8aba-abababababab'),
 'approved',
 'approved delivery moves to approved state'
);
select is(
 (select approved_by from public.message_deliveries where id='abababab-abab-4aba-8aba-abababababab'),
 '11111111-1111-4111-8111-111111111111'::uuid,
 'approval is attributed to the authenticated workspace owner'
);
select is(
 (select count(*)::integer from public.automation_jobs
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    and job_type='send_approved_message'),
 1,
 'approval atomically queues one delivery job'
);
select is(
 (select payload->>'delivery_id' from public.automation_jobs
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    and job_type='send_approved_message'),
 'abababab-abab-4aba-8aba-abababababab',
 'delivery job is bound to the approved message record'
);
select lives_ok(
 $$select public.approve_workspace_message_delivery(
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'abababab-abab-4aba-8aba-abababababab'
 )$$,
 'repeated approval request is idempotent'
);
select is(
 (select count(*)::integer from public.automation_jobs
  where workspace_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    and idempotency_key='message.approved:abababab-abab-4aba-8aba-abababababab'),
 1,
 'repeated approval does not duplicate the delivery job'
);
select throws_ok(
 $$select public.approve_workspace_message_delivery(
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'cdcdcdcd-cdcd-4cdc-8dcd-cdcdcdcdcdcd'
 )$$,
 '42501',
 'CONSENT_REQUIRED',
 'a message without current channel-purpose consent cannot be approved'
);
select lives_ok(
 $$select public.reject_workspace_message_delivery(
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'cdcdcdcd-cdcd-4cdc-8dcd-cdcdcdcdcdcd'
 )$$,
 'workspace owner can reject an unapproved draft'
);
select is(
 (select status from public.message_deliveries where id='cdcdcdcd-cdcd-4cdc-8dcd-cdcdcdcdcdcd'),
 'cancelled',
 'rejected message is permanently cancelled'
);
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','33333333-3333-4333-8333-333333333333',true);
select set_config('request.jwt.claim.role','authenticated',true);
select throws_ok(
 $$select public.approve_workspace_message_delivery(
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'abababab-abab-4aba-8aba-abababababab'
 )$$,
 '42501',
 'WORKSPACE_OWNER_REQUIRED',
 'customer membership cannot approve message deliveries'
);
select throws_ok(
 $$select public.reject_workspace_message_delivery(
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'abababab-abab-4aba-8aba-abababababab'
 )$$,
 '42501',
 'WORKSPACE_OWNER_REQUIRED',
 'customer membership cannot reject message deliveries'
);
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
select set_config('request.jwt.claim.role','authenticated',true);
select throws_ok(
 $$select public.approve_workspace_message_delivery(
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'abababab-abab-4aba-8aba-abababababab'
 )$$,
 '42501',
 'WORKSPACE_OWNER_REQUIRED',
 'another workspace owner cannot approve a message in tenant A'
);
reset role;

select * from finish();
rollback;
