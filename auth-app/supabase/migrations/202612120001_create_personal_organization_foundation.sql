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
exception
  when unique_violation then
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
  from public.organization_memberships membership
  where membership.user_id = users.id
    and membership.status = 'active'
);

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
    from public.organization_memberships membership
    where membership.organization_id = organizations.id
      and membership.user_id = organizations.created_by
  );
