-- Refuse partial or drifted existing foundations before any DDL.
DO $$
DECLARE
  mismatch_count integer;
BEGIN
  IF to_regclass('public.organizations') IS NULL
     AND to_regclass('public.organization_memberships') IS NULL THEN
    -- On a clean install, protect CREATE OR REPLACE and DROP TRIGGER from
    -- taking over same-named objects that predate this migration.
    IF to_regprocedure('public.is_active_org_member(uuid)') IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='foundation collision: public.is_active_org_member(uuid) already exists';
    END IF;
    IF to_regprocedure('public.provision_personal_organization()') IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='foundation collision: public.provision_personal_organization() already exists';
    END IF;
    IF to_regclass('auth.users') IS NOT NULL AND EXISTS (
      SELECT 1 FROM pg_trigger
      WHERE tgrelid='auth.users'::regclass
        AND tgname='auth_users_provision_personal_org'
        AND NOT tgisinternal
    ) THEN
      RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='foundation collision: auth.users trigger auth_users_provision_personal_org already exists';
    END IF;
    RETURN;
  END IF;
  IF to_regclass('public.organizations') IS NULL
     OR to_regclass('public.organization_memberships') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='foundation drift: only one foundation table exists';
  END IF;

  SELECT count(*) INTO mismatch_count
  FROM (VALUES
    ('organizations','id','uuid','NO'),('organizations','name','text','NO'),
    ('organizations','slug','text','YES'),('organizations','created_by','uuid','NO'),
    ('organizations','created_at','timestamptz','NO'),('organizations','updated_at','timestamptz','NO'),
    ('organization_memberships','id','uuid','NO'),('organization_memberships','organization_id','uuid','NO'),
    ('organization_memberships','user_id','uuid','NO'),('organization_memberships','role','text','NO'),
    ('organization_memberships','status','text','NO'),('organization_memberships','created_at','timestamptz','NO'),
    ('organization_memberships','updated_at','timestamptz','NO')
  ) AS expected(table_name,column_name,udt_name,is_nullable)
  FULL JOIN (
    SELECT table_name,column_name,udt_name,is_nullable
    FROM information_schema.columns
    WHERE table_schema='public' AND table_name IN ('organizations','organization_memberships')
  ) actual USING (table_name,column_name)
  WHERE expected.column_name IS NULL OR actual.column_name IS NULL
     OR expected.udt_name IS DISTINCT FROM actual.udt_name
     OR expected.is_nullable IS DISTINCT FROM actual.is_nullable;
  IF mismatch_count <> 0 THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE=format('foundation drift: %s column differences',mismatch_count);
  END IF;

  SELECT count(*) INTO mismatch_count
  FROM (VALUES
    ('organizations','organizations_pkey','p'),('organizations','organizations_name_check','c'),
    ('organizations','organizations_slug_check','c'),('organizations','organizations_slug_key','u'),
    ('organizations','organizations_created_by_fkey','f'),
    ('organization_memberships','organization_memberships_pkey','p'),
    ('organization_memberships','organization_memberships_organization_id_fkey','f'),
    ('organization_memberships','organization_memberships_user_id_fkey','f'),
    ('organization_memberships','organization_memberships_role_check','c'),
    ('organization_memberships','organization_memberships_status_check','c'),
    ('organization_memberships','organization_memberships_organization_id_user_id_key','u')
  ) AS expected(table_name,constraint_name,constraint_type)
  FULL JOIN (
    SELECT CASE WHEN conrelid='public.organizations'::regclass THEN 'organizations'
                ELSE 'organization_memberships' END AS table_name,
           conname AS constraint_name,contype AS constraint_type
    FROM pg_constraint
    WHERE conrelid IN ('public.organizations'::regclass,'public.organization_memberships'::regclass)
  ) actual USING (table_name,constraint_name)
  WHERE expected.constraint_name IS NULL OR actual.constraint_name IS NULL
     OR expected.constraint_type IS DISTINCT FROM actual.constraint_type;
  IF mismatch_count <> 0 THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE=format('foundation drift: %s constraint differences',mismatch_count);
  END IF;

  -- Validate constraint semantics, not merely names and types.
  IF EXISTS (
    SELECT 1 FROM pg_constraint c
    WHERE c.conrelid IN ('public.organizations'::regclass,'public.organization_memberships'::regclass)
      AND (
        (c.conname='organizations_name_check' AND
          pg_get_expr(c.conbin,c.conrelid) !~* 'char_length\\(name\\).*>= 1.*char_length\\(name\\).*<= 120')
        OR (c.conname='organizations_slug_check' AND
          pg_get_expr(c.conbin,c.conrelid) !~* 'slug IS NULL.*char_length\\(slug\\).*>= 3.*char_length\\(slug\\).*<= 120')
        OR (c.conname='organization_memberships_role_check' AND
          pg_get_expr(c.conbin,c.conrelid) !~* 'role = ANY.*owner.*admin.*member')
        OR (c.conname='organization_memberships_status_check' AND
          pg_get_expr(c.conbin,c.conrelid) !~* 'status = ANY.*active.*invited.*suspended')
        OR (c.conname='organizations_pkey' AND c.conkey <>
          ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=c.conrelid AND attname='id')]::smallint[])
        OR (c.conname='organizations_slug_key' AND c.conkey <>
          ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=c.conrelid AND attname='slug')]::smallint[])
        OR (c.conname='organization_memberships_pkey' AND c.conkey <>
          ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=c.conrelid AND attname='id')]::smallint[])
        OR (c.conname='organization_memberships_organization_id_user_id_key' AND c.conkey <>
          ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=c.conrelid AND attname='organization_id'),
                (SELECT attnum FROM pg_attribute WHERE attrelid=c.conrelid AND attname='user_id')]::smallint[])
        OR (c.conname='organizations_created_by_fkey' AND
          (c.confrelid<>'auth.users'::regclass OR c.confdeltype<>'r'
           OR c.conkey<>ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=c.conrelid AND attname='created_by')]::smallint[]
           OR c.confkey<>ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=c.confrelid AND attname='id')]::smallint[]))
        OR (c.conname='organization_memberships_organization_id_fkey' AND
          (c.confrelid<>'public.organizations'::regclass OR c.confdeltype<>'c'
           OR c.conkey<>ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=c.conrelid AND attname='organization_id')]::smallint[]
           OR c.confkey<>ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=c.confrelid AND attname='id')]::smallint[]))
        OR (c.conname='organization_memberships_user_id_fkey' AND
          (c.confrelid<>'auth.users'::regclass OR c.confdeltype<>'c'
           OR c.conkey<>ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=c.conrelid AND attname='user_id')]::smallint[]
           OR c.confkey<>ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=c.confrelid AND attname='id')]::smallint[]))
      )
  ) THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='foundation drift: constraint definitions differ';
  END IF;

  -- Require the lookup index to have precisely the expected btree key order,
  -- with no expression, predicate, uniqueness, or included columns.
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class idx ON idx.oid=i.indexrelid
    JOIN pg_am am ON am.oid=idx.relam
    WHERE i.indrelid='public.organization_memberships'::regclass
      AND idx.relname='organization_memberships_user_lookup'
      AND am.amname='btree' AND NOT i.indisunique AND i.indisvalid
      AND i.indpred IS NULL AND i.indexprs IS NULL
      AND i.indnkeyatts=3 AND i.indnatts=3
      AND (SELECT array_agg(a.attname ORDER BY k.ordinality)
           FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum,ordinality)
           JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum)
          = ARRAY['user_id','organization_id','status']::name[]
  ) THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='foundation drift: membership lookup index missing or changed';
  END IF;

  SELECT count(*) INTO mismatch_count
  FROM pg_class c
  WHERE c.oid IN ('public.organizations'::regclass,'public.organization_memberships'::regclass)
    AND c.relkind='r' AND c.relrowsecurity AND NOT c.relforcerowsecurity
    AND pg_get_userbyid(c.relowner)=current_user;
  IF mismatch_count <> 2 THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='foundation drift: table owner or RLS mode mismatch';
  END IF;

  SELECT count(*) INTO mismatch_count
  FROM pg_policies
  WHERE schemaname='public' AND tablename IN ('organizations','organization_memberships');
  IF mismatch_count <> 2 OR EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='organization_memberships'
      AND (policyname<>'organization_membership_select_self' OR cmd<>'SELECT'
        OR permissive<>'PERMISSIVE' OR roles<>ARRAY['authenticated']::name[]
        OR qual NOT ILIKE '%auth.uid%' OR qual NOT ILIKE '%user_id%'
        OR with_check IS NOT NULL OR qual ILIKE '%true%' OR qual ILIKE '% OR %')
  ) OR EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='organizations'
      AND (policyname<>'organizations_select_active_member' OR cmd<>'SELECT'
        OR permissive<>'PERMISSIVE' OR roles<>ARRAY['authenticated']::name[]
        OR qual NOT ILIKE '%is_active_org_member%'
        OR with_check IS NOT NULL OR qual ILIKE '%true%' OR qual ILIKE '% OR %')
  ) THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='foundation drift: RLS policies differ from expected active-member policies';
  END IF;

  IF to_regclass('auth.users') IS NULL OR NOT EXISTS (
    SELECT 1
    FROM pg_trigger t
    JOIN pg_proc p ON p.oid=t.tgfoid
    JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE t.tgrelid='auth.users'::regclass
      AND t.tgname='auth_users_provision_personal_org'
      AND NOT t.tgisinternal
      AND n.nspname='public' AND p.proname='provision_personal_organization'
      AND p.prosecdef AND pg_get_userbyid(p.proowner)=current_user
      AND p.proconfig @> ARRAY['search_path=""']::text[]
      AND pg_get_triggerdef(t.oid,true) ILIKE '%AFTER INSERT%'
      AND pg_get_triggerdef(t.oid,true) ILIKE '%FOR EACH ROW%'
      AND p.prosrc ILIKE '%insert into public.organizations%'
      AND p.prosrc ILIKE '%insert into public.organization_memberships%'
      AND p.prosrc ILIKE '%new.id%'
  ) THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='foundation drift: auth.users trigger or trigger function differs';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
    WHERE p.oid=to_regprocedure('public.is_active_org_member(uuid)')
      AND p.prosecdef AND pg_get_userbyid(p.proowner)=current_user
      AND p.proconfig @> ARRAY['search_path=""']::text[]
      AND p.prosrc ILIKE '%public.organization_memberships%'
      AND p.prosrc ILIKE '%auth.uid%'
      AND p.prosrc ILIKE '%status%'
      AND p.prosrc ILIKE '%active%'
  ) THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='foundation drift: active-membership function differs';
  END IF;

  -- Table ACLs must expose SELECT only to authenticated users; no
  -- PUBLIC/anon access and no authenticated writes.
  IF EXISTS (
    SELECT 1
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) acl
    WHERE c.oid IN ('public.organizations'::regclass,'public.organization_memberships'::regclass)
      AND (
        (acl.grantee=0)
        OR (acl.grantee=(SELECT oid FROM pg_roles WHERE rolname='anon'))
        OR (acl.grantee=(SELECT oid FROM pg_roles WHERE rolname='authenticated')
            AND acl.privilege_type<>'SELECT')
      )
  ) OR EXISTS (
    SELECT 1
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) acl
    WHERE c.oid IN ('public.organizations'::regclass,'public.organization_memberships'::regclass)
      AND acl.grantee=(SELECT oid FROM pg_roles WHERE rolname='authenticated')
      AND acl.privilege_type<>'SELECT'
  ) OR EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename IN ('organizations','organization_memberships')
      AND policyname NOT IN ('organizations_select_active_member','organization_membership_select_self')
  ) OR EXISTS (
    SELECT 1
    FROM (VALUES ('organizations'),('organization_memberships')) AS expected(table_name)
    WHERE NOT EXISTS (
      SELECT 1 FROM pg_class c
      CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) acl
      WHERE c.oid=('public.'||expected.table_name)::regclass
        AND acl.grantee=(SELECT oid FROM pg_roles WHERE rolname='authenticated')
        AND acl.privilege_type='SELECT'
    )
  ) THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='foundation drift: table ACLs or unexpected policies differ';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) acl
    WHERE p.oid IN (to_regprocedure('public.is_active_org_member(uuid)'),
                    to_regprocedure('public.provision_personal_organization()'))
      AND acl.grantee IN (0,(SELECT oid FROM pg_roles WHERE rolname='anon'))
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) acl
    WHERE p.oid=to_regprocedure('public.is_active_org_member(uuid)')
      AND acl.grantee=(SELECT oid FROM pg_roles WHERE rolname='authenticated')
      AND acl.privilege_type='EXECUTE'
  ) OR EXISTS (
    SELECT 1 FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) acl
    WHERE p.oid=to_regprocedure('public.provision_personal_organization()')
      AND acl.grantee=(SELECT oid FROM pg_roles WHERE rolname='authenticated')
  ) THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='foundation drift: security-definer function ACLs differ';
  END IF;
END;
$$;

-- Personal organization foundation.
-- This migration is additive and deliberately remains unapplied until an
-- explicit Supabase environment rollout is reviewed and approved.

create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 120),
  slug text unique check (slug is null or char_length(slug) between 3 and 120),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.organization_memberships (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'member')),
  status text not null default 'active' check (status in ('active', 'invited', 'suspended')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, user_id)
);

create index if not exists organization_memberships_user_lookup
  on public.organization_memberships (user_id, organization_id, status);

alter table public.organizations enable row level security;
alter table public.organization_memberships enable row level security;

revoke all on table public.organizations from public, anon, authenticated;
revoke all on table public.organization_memberships from public, anon, authenticated;

grant select on table public.organizations to authenticated;
grant select on table public.organization_memberships to authenticated;

drop policy if exists organization_membership_select_self on public.organization_memberships;
create policy organization_membership_select_self
  on public.organization_memberships
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create or replace function public.is_active_org_member(target_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.organization_memberships membership
    where membership.organization_id = target_organization_id
      and membership.user_id = (select auth.uid())
      and membership.status = 'active'
  );
$$;

revoke all on function public.is_active_org_member(uuid) from public, anon;
grant execute on function public.is_active_org_member(uuid) to authenticated;

drop policy if exists organizations_select_active_member on public.organizations;
create policy organizations_select_active_member
  on public.organizations
  for select
  to authenticated
  using (public.is_active_org_member(id));

create or replace function public.provision_personal_organization()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_organization_id uuid;
begin
  insert into public.organizations (name, slug, created_by)
  values ('Personal Workspace', 'personal-' || replace(new.id::text, '-', ''), new.id)
  returning id into new_organization_id;

  insert into public.organization_memberships
    (organization_id, user_id, role, status)
  values
    (new_organization_id, new.id, 'owner', 'active');

  return new;
end;
$$;

revoke all on function public.provision_personal_organization() from public, anon, authenticated;

drop trigger if exists auth_users_provision_personal_org on auth.users;
create trigger auth_users_provision_personal_org
  after insert on auth.users
  for each row execute function public.provision_personal_organization();

-- Existing-user backfill. It creates at most one personal organization per
-- existing account and is safe to rerun after a partial rollout.
insert into public.organizations (name, slug, created_by)
select
  'Personal Workspace',
  'personal-' || replace(users.id::text, '-', ''),
  users.id
from auth.users users
where not exists (
  select 1
  from public.organization_memberships existing_membership
  where existing_membership.user_id = users.id
)
on conflict (slug) do nothing;

insert into public.organization_memberships
  (organization_id, user_id, role, status)
select
  organizations.id,
  organizations.created_by,
  'owner',
  'active'
from public.organizations organizations
where organizations.created_by is not null
  and organizations.slug = 'personal-' || replace(organizations.created_by::text, '-', '')
  and not exists (
    select 1
    from public.organization_memberships existing_membership
    where existing_membership.user_id = organizations.created_by
  )
on conflict (organization_id, user_id) do nothing;
