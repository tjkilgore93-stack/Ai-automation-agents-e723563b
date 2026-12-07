-- Tenant-scoped workspace foundation for Hyperfya.
-- Provisioning and membership changes are service-role operations only.
-- Client sessions can read only their own memberships and workspaces they belong to.

create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name ~ '[^[:space:]]' and char_length(name) between 1 and 120),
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
  role text not null check (role in ('owner', 'employee', 'customer')),
  status text not null default 'active' check (status in ('active', 'suspended')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, user_id)
);


create table if not exists public.workspace_audit_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete restrict,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  action text not null check (action in ('workspace.created', 'workspace.member_suspended', 'workspace.member_reactivated')),
  resource_type text not null check (resource_type in ('workspace', 'membership')),
  resource_id uuid not null,
  request_id uuid not null unique,
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now()
);

create index if not exists workspace_audit_events_workspace_created_idx
  on public.workspace_audit_events (workspace_id, created_at desc);
create index if not exists workspace_audit_events_actor_created_idx
  on public.workspace_audit_events (actor_user_id, created_at desc);

create index if not exists workspace_memberships_user_status_idx
  on public.workspace_memberships (user_id, status);
create index if not exists workspace_memberships_workspace_status_idx
  on public.workspace_memberships (workspace_id, status);

alter table public.workspaces enable row level security;
alter table public.workspace_memberships enable row level security;
alter table public.workspace_audit_events enable row level security;

revoke all on table public.workspaces from public, anon, authenticated;
revoke all on table public.workspace_memberships from public, anon, authenticated;
revoke all on table public.workspace_audit_events from public, anon, authenticated, service_role;
grant select on table public.workspaces to authenticated;
grant select on table public.workspace_memberships to authenticated;
grant all on table public.workspaces to service_role;
grant all on table public.workspace_memberships to service_role;
grant select, insert on table public.workspace_audit_events to service_role;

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
  new.updated_at = clock_timestamp();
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


-- Atomic trusted provisioning: the caller must be a server-side service-role
-- client. The application action separately verifies the signed-in founder's
-- current workspace_roles row before invoking this RPC.
create or replace function public.provision_tenant_workspace(
  p_name text,
  p_slug text,
  p_founder_user_id uuid,
  p_request_id uuid
)
returns table (workspace_id uuid, workspace_name text, workspace_slug text)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_existing public.workspace_audit_events%rowtype;
begin
  if p_request_id is null then
    raise exception 'INVALID_REQUEST_ID' using errcode = '22023';
  end if;
  if p_founder_user_id is null then
    raise exception 'INVALID_FOUNDER' using errcode = '22023';
  end if;
  if not exists (
    select 1
    from public.workspace_roles as founder_role
    where founder_role.user_id = p_founder_user_id
      and founder_role.role = 'founder'
      and founder_role.status = 'active'
  ) then
    raise exception 'FOUNDER_NOT_AUTHORIZED' using errcode = '42501';
  end if;

  select * into v_existing
  from public.workspace_audit_events
  where request_id = p_request_id;

  if found then
    if v_existing.actor_user_id <> p_founder_user_id then
      raise exception 'REQUEST_ID_ALREADY_USED' using errcode = '23505';
    end if;
    return query
      select w.id, w.name, w.slug
      from public.workspaces as w
      where w.id = v_existing.workspace_id;
    return;
  end if;

  if p_name is null or p_name !~ '[^[:space:]]' or char_length(p_name) not between 1 and 120 then
    raise exception 'INVALID_WORKSPACE_NAME' using errcode = '22023';
  end if;
  if p_slug is null or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
    raise exception 'INVALID_WORKSPACE_SLUG' using errcode = '22023';
  end if;
  insert into public.workspaces (name, slug, created_by)
  values (btrim(p_name), p_slug, p_founder_user_id)
  returning id into v_workspace_id;

  insert into public.workspace_memberships (workspace_id, user_id, role, status)
  values (v_workspace_id, p_founder_user_id, 'owner', 'active');

  insert into public.workspace_audit_events (
    workspace_id, actor_user_id, action, resource_type, resource_id, request_id, details
  )
  values (
    v_workspace_id, p_founder_user_id, 'workspace.created', 'workspace',
    v_workspace_id, p_request_id, jsonb_build_object('slug', p_slug)
  );

  return query
    select w.id, w.name, w.slug
    from public.workspaces as w
    where w.id = v_workspace_id;
end;
$$;

revoke all on function public.provision_tenant_workspace(text, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.provision_tenant_workspace(text, text, uuid, uuid) to service_role;


-- Owner-controlled membership status changes. Locking the parent workspace
-- serializes owner-affecting changes so concurrent requests cannot suspend
-- the last active owner. Membership rows are never hard-deleted here.
create or replace function public.set_workspace_membership_status(
  p_workspace_id uuid,
  p_target_user_id uuid,
  p_new_status text,
  p_actor_user_id uuid,
  p_request_id uuid
)
returns table (membership_id uuid, membership_status text)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_membership public.workspace_memberships%rowtype;
  v_existing public.workspace_audit_events%rowtype;
  v_active_owner_count integer;
  v_action text;
begin
  if p_request_id is null or p_workspace_id is null or p_target_user_id is null or p_actor_user_id is null then
    raise exception 'INVALID_MEMBERSHIP_REQUEST' using errcode = '22023';
  end if;
  if p_new_status is null or p_new_status not in ('active', 'suspended') then
    raise exception 'INVALID_MEMBERSHIP_STATUS' using errcode = '22023';
  end if;

  perform 1
    from public.workspaces as workspace
   where workspace.id = p_workspace_id
     and workspace.status = 'active'
   for update;
  if not found then
    raise exception 'WORKSPACE_NOT_ACTIVE' using errcode = '42501';
  end if;

  if not exists (
    select 1
      from public.workspace_memberships as actor_membership
     where actor_membership.workspace_id = p_workspace_id
       and actor_membership.user_id = p_actor_user_id
       and actor_membership.role = 'owner'
       and actor_membership.status = 'active'
  ) then
    raise exception 'WORKSPACE_OWNER_REQUIRED' using errcode = '42501';
  end if;

  select * into v_existing
    from public.workspace_audit_events
   where request_id = p_request_id;
  if found then
    if v_existing.actor_user_id <> p_actor_user_id
       or v_existing.workspace_id <> p_workspace_id
       or v_existing.resource_type <> 'membership' then
      raise exception 'REQUEST_ID_ALREADY_USED' using errcode = '23505';
    end if;
    return query
      select membership.id, membership.status
        from public.workspace_memberships as membership
       where membership.id = v_existing.resource_id;
    return;
  end if;

  select * into v_membership
    from public.workspace_memberships as membership
   where membership.workspace_id = p_workspace_id
     and membership.user_id = p_target_user_id
   for update;
  if not found then
    raise exception 'MEMBERSHIP_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_membership.status = p_new_status then
    return query select v_membership.id, v_membership.status;
    return;
  end if;

  if v_membership.role = 'owner' and p_new_status = 'suspended' then
    select count(*) into v_active_owner_count
      from public.workspace_memberships as membership
     where membership.workspace_id = p_workspace_id
       and membership.role = 'owner'
       and membership.status = 'active';
    if v_active_owner_count <= 1 then
      raise exception 'LAST_ACTIVE_OWNER' using errcode = '42501';
    end if;
  end if;

  update public.workspace_memberships as membership
     set status = p_new_status
   where membership.id = v_membership.id;

  v_action := case
    when p_new_status = 'suspended' then 'workspace.member_suspended'
    else 'workspace.member_reactivated'
  end;

  insert into public.workspace_audit_events (
    workspace_id, actor_user_id, action, resource_type, resource_id, request_id, details
  )
  values (
    p_workspace_id, p_actor_user_id, v_action, 'membership', v_membership.id,
    p_request_id, jsonb_build_object('role', v_membership.role, 'status', p_new_status)
  );

  return query select v_membership.id, p_new_status;
end;
$$;

revoke all on function public.set_workspace_membership_status(uuid, uuid, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.set_workspace_membership_status(uuid, uuid, text, uuid, uuid) to service_role;
