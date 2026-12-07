-- Tenant-scoped workspace foundation for Hyperfya.
-- Provisioning and membership changes are service-role operations only.
-- Client sessions can read only their own memberships and workspaces they belong to.

create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  slug text not null unique check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  status text not null default 'active' check (status in ('active', 'suspended')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.workspace_memberships (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('admin', 'employee', 'customer')),
  status text not null default 'active' check (status in ('active', 'suspended')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, user_id)
);

create index if not exists workspace_memberships_user_status_idx
  on public.workspace_memberships (user_id, status);
create index if not exists workspace_memberships_workspace_status_idx
  on public.workspace_memberships (workspace_id, status);

alter table public.workspaces enable row level security;
alter table public.workspace_memberships enable row level security;

revoke all on table public.workspaces from public, anon, authenticated;
revoke all on table public.workspace_memberships from public, anon, authenticated;
grant select on table public.workspaces to authenticated;
grant select on table public.workspace_memberships to authenticated;
grant all on table public.workspaces to service_role;
grant all on table public.workspace_memberships to service_role;

create or replace function public.is_active_workspace_member(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.workspace_memberships as membership
    join public.workspaces as workspace
      on workspace.id = membership.workspace_id
    where membership.workspace_id = p_workspace_id
      and membership.user_id = (select auth.uid())
      and membership.status = 'active'
      and workspace.status = 'active'
  );
$$;

revoke all on function public.is_active_workspace_member(uuid) from public, anon;
grant execute on function public.is_active_workspace_member(uuid) to authenticated;

drop policy if exists workspaces_select_member on public.workspaces;
create policy workspaces_select_member
  on public.workspaces
  for select
  to authenticated
  using ((select public.is_active_workspace_member(id)));

drop policy if exists workspace_memberships_select_own on public.workspace_memberships;
create policy workspace_memberships_select_own
  on public.workspace_memberships
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create or replace function public.set_workspace_foundation_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists workspaces_set_updated_at on public.workspaces;
create trigger workspaces_set_updated_at
  before update on public.workspaces
  for each row execute function public.set_workspace_foundation_updated_at();

drop trigger if exists workspace_memberships_set_updated_at on public.workspace_memberships;
create trigger workspace_memberships_set_updated_at
  before update on public.workspace_memberships
  for each row execute function public.set_workspace_foundation_updated_at();
