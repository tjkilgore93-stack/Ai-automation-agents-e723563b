begin;

select plan(13);

select has_table('public', 'workspaces', 'workspaces table exists');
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
      and policyname = 'workspace_memberships_select_own'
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

select * from finish();
rollback;
