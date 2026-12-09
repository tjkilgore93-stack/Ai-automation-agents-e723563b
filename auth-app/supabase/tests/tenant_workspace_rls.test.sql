begin;

select plan(43);

-- Disposable fixtures: the surrounding transaction rolls these back.
insert into auth.users (id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'tenant-a@example.test', '', now(), now()),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'tenant-b@example.test', '', now(), now())
on conflict (id) do nothing;

insert into public.workspaces (id, name, slug, status)
values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Tenant A', 'tenant-a-rls-test', 'active'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Tenant B', 'tenant-b-rls-test', 'active'),
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'Suspended Membership', 'tenant-c-rls-test', 'active'),
  ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'Suspended Workspace', 'tenant-d-rls-test', 'suspended')
on conflict (id) do nothing;

insert into public.workspace_memberships (workspace_id, user_id, role, status)
values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'owner', 'active'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '22222222-2222-4222-8222-222222222222', 'owner', 'active'),
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '11111111-1111-4111-8111-111111111111', 'employee', 'suspended'),
  ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', '11111111-1111-4111-8111-111111111111', 'customer', 'active')
on conflict (workspace_id, user_id) do nothing;



select has_table('public', 'workspaces', 'workspaces table exists');

select has_table('public', 'workspace_audit_events', 'workspace audit outbox exists');
select ok(
  (select c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname = 'workspace_audit_events'),
  'workspace audit outbox has row-level security enabled'
);
select ok(
  not has_table_privilege('anon', 'public.workspace_audit_events', 'SELECT')
  and not has_table_privilege('anon', 'public.workspace_audit_events', 'INSERT')
  and not has_table_privilege('authenticated', 'public.workspace_audit_events', 'SELECT')
  and not has_table_privilege('authenticated', 'public.workspace_audit_events', 'INSERT'),
  'anonymous and authenticated roles cannot access audit outbox'
);
select ok(
  has_table_privilege('service_role', 'public.workspace_audit_events', 'SELECT')
  and has_table_privilege('service_role', 'public.workspace_audit_events', 'INSERT')
  and not has_table_privilege('service_role', 'public.workspace_audit_events', 'UPDATE')
  and not has_table_privilege('service_role', 'public.workspace_audit_events', 'DELETE'),
  'service role can append and read audit events but cannot rewrite them'
);
select ok(
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'workspace_audit_events'
      and column_name = 'request_id'
  ),
  'audit outbox records an idempotency request id'
);
select ok(
  exists (
    select 1 from pg_indexes
    where schemaname = 'public' and tablename = 'workspace_audit_events'
      and indexdef ilike '%request_id%' and indexdef ilike '%unique%'
  ),
  'audit request id is unique'
);

select has_table('public', 'workspace_memberships', 'workspace memberships table exists');

select ok(
  (select c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname = 'workspaces'),
  'workspaces has row-level security enabled'
);
select ok(
  (select c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname = 'workspace_memberships'),
  'workspace_memberships has row-level security enabled'
);

select ok(
  has_table_privilege('authenticated', 'public.workspaces', 'SELECT'),
  'authenticated can select workspaces subject to RLS'
);
select ok(
  has_table_privilege('authenticated', 'public.workspace_memberships', 'SELECT'),
  'authenticated can select memberships subject to RLS'
);
select ok(
  not has_table_privilege('authenticated', 'public.workspaces', 'INSERT')
  and not has_table_privilege('authenticated', 'public.workspaces', 'UPDATE')
  and not has_table_privilege('authenticated', 'public.workspaces', 'DELETE'),
  'authenticated cannot mutate workspaces directly'
);
select ok(
  not has_table_privilege('authenticated', 'public.workspace_memberships', 'INSERT')
  and not has_table_privilege('authenticated', 'public.workspace_memberships', 'UPDATE')
  and not has_table_privilege('authenticated', 'public.workspace_memberships', 'DELETE'),
  'authenticated cannot mutate memberships directly'
);
select ok(
  not has_table_privilege('anon', 'public.workspaces', 'SELECT')
  and not has_table_privilege('anon', 'public.workspace_memberships', 'SELECT'),
  'anonymous users cannot read tenant tables'
);

select ok(
  exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'workspaces'
      and policyname = 'workspaces_select_member'
      and cmd = 'SELECT'
      and roles @> array['authenticated']::name[]
  ),
  'workspace select policy is restricted to authenticated role'
);
select ok(
  exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'workspace_memberships'
      and policyname = 'workspace_memberships_select_own_or_owner_roster'
      and cmd = 'SELECT'
      and roles @> array['authenticated']::name[]
  ),
  'membership select policy is restricted to authenticated role'
);

select ok(
  (select prosecdef from pg_proc
   where oid = 'public.is_active_workspace_member(uuid)'::regprocedure),
  'membership predicate uses a security-definer function'
);
select ok(
  (select proconfig @> array['search_path=""'] from pg_proc
   where oid = 'public.is_active_workspace_member(uuid)'::regprocedure),
  'membership predicate pins an empty search_path'
);



select ok(
  not has_function_privilege('anon', 'public.provision_tenant_workspace(text,text,uuid,uuid)', 'EXECUTE'),
  'anonymous role cannot execute tenant provisioning'
);
select ok(
  not has_function_privilege('authenticated', 'public.provision_tenant_workspace(text,text,uuid,uuid)', 'EXECUTE'),
  'authenticated role cannot execute tenant provisioning'
);
select ok(
  has_function_privilege('service_role', 'public.provision_tenant_workspace(text,text,uuid,uuid)', 'EXECUTE')
  and not (select prosecdef from pg_proc where oid = 'public.provision_tenant_workspace(text,text,uuid,uuid)'::regprocedure),
  'service role can execute tenant provisioning through an invoker function'
);


select ok(
  not has_function_privilege('anon', 'public.set_workspace_membership_status(uuid,uuid,text,uuid,uuid)', 'EXECUTE'),
  'anonymous role cannot change workspace memberships'
);
select ok(
  not has_function_privilege('authenticated', 'public.set_workspace_membership_status(uuid,uuid,text,uuid,uuid)', 'EXECUTE'),
  'authenticated role cannot change workspace memberships'
);
select ok(
  has_function_privilege('service_role', 'public.set_workspace_membership_status(uuid,uuid,text,uuid,uuid)', 'EXECUTE')
  and not (select prosecdef from pg_proc where oid = 'public.set_workspace_membership_status(uuid,uuid,text,uuid,uuid)'::regprocedure),
  'service role can invoke trusted membership lifecycle through an invoker function'
);
select ok(
  exists (
    select 1 from pg_proc
    where proname = 'set_workspace_membership_status'
      and prosrc ilike '%for update%'
      and prosrc ilike '%last_active_owner%'
  ),
  'membership lifecycle serializes owner changes and protects the last owner'
);

select has_table('public', 'workspace_invitations', 'workspace invitations table exists');
select ok(
  (select c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname = 'workspace_invitations'),
  'workspace invitations has row-level security enabled'
);
select ok(
  not has_table_privilege('anon', 'public.workspace_invitations', 'SELECT')
  and not has_table_privilege('authenticated', 'public.workspace_invitations', 'SELECT')
  and has_table_privilege('service_role', 'public.workspace_invitations', 'SELECT')
  and has_table_privilege('service_role', 'public.workspace_invitations', 'INSERT')
  and has_table_privilege('service_role', 'public.workspace_invitations', 'UPDATE')
  and not has_table_privilege('service_role', 'public.workspace_invitations', 'DELETE'),
  'invitation table denies clients and gives service role only select, insert, and update'
);
select ok(
  not has_function_privilege('anon', 'public.create_workspace_invitation(uuid,uuid,text,text,text,timestamptz,uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.create_workspace_invitation(uuid,uuid,text,text,text,timestamptz,uuid)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.create_workspace_invitation(uuid,uuid,text,text,text,timestamptz,uuid)', 'EXECUTE'),
  'only service role can execute invitation creation'
);
select ok(
  not has_function_privilege('anon', 'public.accept_workspace_invitation(text,uuid,text,uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.accept_workspace_invitation(text,uuid,text,uuid)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.accept_workspace_invitation(text,uuid,text,uuid)', 'EXECUTE'),
  'only service role can execute invitation acceptance'
);
select ok(
  not has_function_privilege('anon', 'public.revoke_workspace_invitation(uuid,uuid,uuid,uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.revoke_workspace_invitation(uuid,uuid,uuid,uuid)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.revoke_workspace_invitation(uuid,uuid,uuid,uuid)', 'EXECUTE'),
  'only service role can execute invitation revocation'
);
select ok(
  not has_function_privilege('anon', 'public.list_workspace_invitations(uuid,uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.list_workspace_invitations(uuid,uuid)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.list_workspace_invitations(uuid,uuid)', 'EXECUTE'),
  'only service role can execute invitation listing'
);
select ok(
  (select prosecdef and proconfig @> array['search_path=""'] from pg_proc
   where oid = 'public.is_active_workspace_owner(uuid)'::regprocedure),
  'owner roster policy helper is security-definer with empty search_path'
);
select ok(
  not (select prosecdef from pg_proc
   where oid = 'public.create_workspace_invitation(uuid,uuid,text,text,text,timestamptz,uuid)'::regprocedure)
  and not (select prosecdef from pg_proc
   where oid = 'public.accept_workspace_invitation(text,uuid,text,uuid)'::regprocedure)
  and not (select prosecdef from pg_proc
   where oid = 'public.revoke_workspace_invitation(uuid,uuid,uuid,uuid)'::regprocedure)
  and not (select prosecdef from pg_proc
   where oid = 'public.list_workspace_invitations(uuid,uuid)'::regprocedure),
  'service-role invitation RPCs use invoker security'
);
select ok(
  (select prosrc ilike '%invitation_rate_limited%' and prosrc ilike '%interval ''1 hour''%'
   from pg_proc where oid = 'public.create_workspace_invitation(uuid,uuid,text,text,text,timestamptz,uuid)'::regprocedure),
  'invitation creation enforces a database-side hourly rate limit'
);
select ok(
  (select prosrc ilike '%p_user_email%' and prosrc ilike '%invitation_email_mismatch%'
   from pg_proc where oid = 'public.accept_workspace_invitation(text,uuid,text,uuid)'::regprocedure),
  'invitation acceptance compares the Auth Admin-verified email with the stored invitation'
);
select ok(
  (select bool_and(prosrc ilike '%workspace.invitation_%')
   from pg_proc where proname in ('create_workspace_invitation', 'revoke_workspace_invitation', 'accept_workspace_invitation')),
  'invitation lifecycle records transactional audit events'
);
select ok(
  exists (select 1 from pg_policies where schemaname = 'public'
    and tablename = 'workspace_memberships'
    and policyname = 'workspace_memberships_select_own_or_owner_roster'
    and cmd = 'SELECT' and roles @> array['authenticated']::name[]),
  'owner roster policy is restricted to authenticated sessions'
);

set local role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
select set_config('request.jwt.claim.role', 'authenticated', true);
select is(
  (select count(*)::integer from public.workspaces),
  1,
  'tenant A sees only its own active workspace'
);
select is(
  (select count(*)::integer from public.workspace_memberships),
  3,
  'tenant A sees only its own membership rows'
);
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
select set_config('request.jwt.claim.role', 'authenticated', true);
select is(
  (select count(*)::integer from public.workspaces),
  1,
  'tenant B sees only its own active workspace'
);
select is(
  (select count(*)::integer from public.workspace_memberships),
  1,
  'tenant B cannot read tenant A membership rows'
);
reset role;

select * from finish();
rollback;
