-- Current workspace authorization state.
-- Authenticated users may read only their own role. They cannot insert,
-- update, or delete role assignments; trusted service-role administration
-- is required for provisioning, promotion, demotion, or suspension.

create table if not exists public.workspace_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('founder', 'employee')),
  status text not null default 'active' check (status in ('active', 'suspended')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.workspace_roles enable row level security;

revoke all on table public.workspace_roles from public, anon, authenticated;
grant select on table public.workspace_roles to authenticated;
grant all on table public.workspace_roles to service_role;

drop policy if exists workspace_roles_select_own on public.workspace_roles;
create policy workspace_roles_select_own
  on public.workspace_roles
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create or replace function public.set_workspace_roles_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists workspace_roles_set_updated_at on public.workspace_roles;
create trigger workspace_roles_set_updated_at
  before update on public.workspace_roles
  for each row execute function public.set_workspace_roles_updated_at();
