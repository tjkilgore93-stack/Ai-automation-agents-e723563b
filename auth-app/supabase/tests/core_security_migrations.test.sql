begin;

-- Verify default privileges against a table created after all migrations.
create table public.ci_default_privilege_probe (
  id integer primary key
);

select plan(23);

-- Profiles migration: structure, RLS, grants, and ownership policies.
select ok(
  to_regclass('public.profiles') is not null,
  'profiles table exists'
);

select ok(
  (select relrowsecurity from pg_class
   where oid = 'public.profiles'::regclass),
  'profiles has row-level security enabled'
);

select ok(
  not has_table_privilege('anon', 'public.profiles', 'SELECT')
  and not has_table_privilege('anon', 'public.profiles', 'INSERT')
  and not has_table_privilege('anon', 'public.profiles', 'UPDATE')
  and not has_table_privilege('anon', 'public.profiles', 'DELETE'),
  'anonymous users have no profiles table privileges'
);

select ok(
  has_table_privilege('authenticated', 'public.profiles', 'SELECT')
  and has_table_privilege('authenticated', 'public.profiles', 'INSERT')
  and has_table_privilege('authenticated', 'public.profiles', 'UPDATE')
  and has_table_privilege('authenticated', 'public.profiles', 'DELETE'),
  'authenticated users have the intended profiles table grants'
);

select ok(
  exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'profiles'
      and policyname = 'profiles_select_own'
      and cmd = 'SELECT'
      and roles @> array['authenticated']::name[]
      and qual ilike '%auth.uid%'
      and qual ilike '%id%'
  ),
  'profiles SELECT policy restricts reads to the signed-in user'
);

select ok(
  exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'profiles'
      and policyname = 'profiles_insert_own'
      and cmd = 'INSERT'
      and roles @> array['authenticated']::name[]
      and with_check ilike '%auth.uid%'
      and with_check ilike '%id%'
  ),
  'profiles INSERT policy binds inserted rows to the signed-in user'
);

select ok(
  exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'profiles'
      and policyname = 'profiles_update_own'
      and cmd = 'UPDATE'
      and roles @> array['authenticated']::name[]
      and qual ilike '%auth.uid%'
      and qual ilike '%id%'
      and with_check ilike '%auth.uid%'
      and with_check ilike '%id%'
  ),
  'profiles UPDATE policy checks row ownership before and after updates'
);

select ok(
  exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'profiles'
      and policyname = 'profiles_delete_own'
      and cmd = 'DELETE'
      and roles @> array['authenticated']::name[]
      and qual ilike '%auth.uid%'
      and qual ilike '%id%'
  ),
  'profiles DELETE policy restricts deletion to the signed-in user'
);

select ok(
  exists (
    select 1 from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%char_length(display_name)%120%'
  ),
  'profiles display_name has a 120-character limit'
);

select ok(
  exists (
    select 1 from pg_trigger
    where tgrelid = 'public.profiles'::regclass
      and tgname = 'profiles_set_updated_at'
      and not tgisinternal
  ),
  'profiles updated_at trigger exists'
);

select ok(
  (select proconfig @> array['search_path=""']
   from pg_proc
   where oid = 'public.set_profiles_updated_at()'::regprocedure),
  'profiles timestamp function pins an empty search_path'
);

-- Workspace roles migration: the real schema must be present, not a bootstrap substitute.
select ok(
  to_regclass('public.workspace_roles') is not null,
  'workspace_roles table exists'
);

select ok(
  exists (
    select 1 from pg_constraint
    where conrelid = 'public.workspace_roles'::regclass
      and contype = 'p'
      and pg_get_constraintdef(oid) = 'PRIMARY KEY (user_id)'
  ),
  'workspace_roles uses user_id as its primary key'
);

select ok(
  exists (
    select 1 from pg_constraint
    where conrelid = 'public.workspace_roles'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%founder%'
      and pg_get_constraintdef(oid) ilike '%employee%'
  ),
  'workspace_roles restricts roles to founder and employee'
);

select ok(
  exists (
    select 1 from pg_constraint
    where conrelid = 'public.workspace_roles'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%active%'
      and pg_get_constraintdef(oid) ilike '%suspended%'
  ),
  'workspace_roles restricts status to active and suspended'
);

select ok(
  (select relrowsecurity from pg_class
   where oid = 'public.workspace_roles'::regclass),
  'workspace_roles has row-level security enabled'
);

select ok(
  not has_table_privilege('anon', 'public.workspace_roles', 'SELECT')
  and not has_table_privilege('anon', 'public.workspace_roles', 'INSERT')
  and not has_table_privilege('anon', 'public.workspace_roles', 'UPDATE')
  and not has_table_privilege('anon', 'public.workspace_roles', 'DELETE'),
  'anonymous users have no workspace_roles privileges'
);

select ok(
  has_table_privilege('authenticated', 'public.workspace_roles', 'SELECT')
  and not has_table_privilege('authenticated', 'public.workspace_roles', 'INSERT')
  and not has_table_privilege('authenticated', 'public.workspace_roles', 'UPDATE')
  and not has_table_privilege('authenticated', 'public.workspace_roles', 'DELETE'),
  'authenticated users can only select workspace_roles'
);

select ok(
  has_table_privilege('service_role', 'public.workspace_roles', 'SELECT')
  and has_table_privilege('service_role', 'public.workspace_roles', 'INSERT')
  and has_table_privilege('service_role', 'public.workspace_roles', 'UPDATE')
  and has_table_privilege('service_role', 'public.workspace_roles', 'DELETE'),
  'service_role has the intended workspace_roles administration privileges'
);

select ok(
  exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'workspace_roles'
      and policyname = 'workspace_roles_select_own'
      and cmd = 'SELECT'
      and roles @> array['authenticated']::name[]
      and qual ilike '%auth.uid%'
      and qual ilike '%user_id%'
  ),
  'workspace_roles SELECT policy restricts reads to the signed-in user'
);

select ok(
  exists (
    select 1 from pg_trigger
    where tgrelid = 'public.workspace_roles'::regclass
      and tgname = 'workspace_roles_set_updated_at'
      and not tgisinternal
  ),
  'workspace_roles updated_at trigger exists'
);

select ok(
  (select proconfig @> array['search_path=""']
   from pg_proc
   where oid = 'public.set_workspace_roles_updated_at()'::regprocedure),
  'workspace_roles timestamp function pins an empty search_path'
);

-- Default privileges migration: verify effective grants on a newly created table.
select ok(
  not has_table_privilege('anon', 'public.ci_default_privilege_probe', 'SELECT')
  and not has_table_privilege('anon', 'public.ci_default_privilege_probe', 'INSERT')
  and not has_table_privilege('authenticated', 'public.ci_default_privilege_probe', 'SELECT')
  and not has_table_privilege('authenticated', 'public.ci_default_privilege_probe', 'INSERT'),
  'new public tables do not automatically grant anon or authenticated access'
);

select * from finish();
rollback;
