-- Workspace invitation lifecycle primitives for Hyperfya.
-- All mutations are trusted server operations; no client table grants are issued.
-- Raw invitation tokens must be generated and hashed by server code. Only the hash is stored.

create table if not exists public.workspace_invitations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  email text not null check (email = lower(btrim(email)) and char_length(email) between 3 and 320),
  role text not null check (role in ('employee', 'customer')),
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'revoked', 'expired')),
  invited_by uuid not null references auth.users(id) on delete restrict,
  accepted_by uuid references auth.users(id) on delete restrict,
  request_id uuid not null unique,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  created_at timestamptz not null default now(),
  check ((status = 'accepted') = (accepted_at is not null)),
  check ((status = 'accepted') = (accepted_by is not null))
);

create unique index if not exists workspace_invitations_one_pending_email_idx
  on public.workspace_invitations (workspace_id, email)
  where status = 'pending';

create index if not exists workspace_invitations_workspace_status_idx
  on public.workspace_invitations (workspace_id, status, created_at desc);

alter table public.workspace_invitations enable row level security;
revoke all on table public.workspace_invitations from public, anon, authenticated, service_role;
grant select, insert, update on table public.workspace_invitations to service_role;

alter table public.workspace_audit_events
  drop constraint if exists workspace_audit_events_action_check;
alter table public.workspace_audit_events
  drop constraint if exists workspace_audit_events_resource_type_check;
alter table public.workspace_audit_events
  add constraint workspace_audit_events_resource_type_check
  check (resource_type in ('workspace', 'membership', 'invitation'));

alter table public.workspace_audit_events
  add constraint workspace_audit_events_action_check
  check (action in (
    'workspace.created',
    'workspace.member_suspended',
    'workspace.member_reactivated',
    'workspace.invitation_created',
    'workspace.invitation_revoked',
    'workspace.invitation_accepted'
  ));

-- Create an invitation after verifying an active owner in the target workspace.
-- p_token_hash is SHA-256(raw_token); the raw token must never reach the database.
create or replace function public.create_workspace_invitation(
  p_workspace_id uuid,
  p_actor_user_id uuid,
  p_email text,
  p_role text,
  p_token_hash text,
  p_expires_at timestamptz,
  p_request_id uuid
)
returns table (invitation_id uuid, invitation_email text, invitation_role text, invitation_expires_at timestamptz, already_created boolean)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_email text;
  v_invitation public.workspace_invitations%rowtype;
begin
  if p_workspace_id is null or p_actor_user_id is null or p_request_id is null then
    raise exception 'INVALID_INVITATION_REQUEST' using errcode = '22023';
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

  select * into v_invitation
    from public.workspace_invitations
   where request_id = p_request_id;
  if found then
    if v_invitation.invited_by <> p_actor_user_id
       or v_invitation.workspace_id <> p_workspace_id then
      raise exception 'REQUEST_ID_ALREADY_USED' using errcode = '23505';
    end if;
    return query select v_invitation.id, v_invitation.email, v_invitation.role, v_invitation.expires_at, true;
    return;
  end if;

  if (
    select count(*)
      from public.workspace_invitations as recent_invitation
     where recent_invitation.workspace_id = p_workspace_id
       and recent_invitation.invited_by = p_actor_user_id
       and recent_invitation.created_at > now() - interval '1 hour'
  ) >= 20 then
    raise exception 'INVITATION_RATE_LIMITED' using errcode = '54000';
  end if;

  v_email := lower(btrim(coalesce(p_email, '')));
  if char_length(v_email) not between 3 and 320
     or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'INVALID_INVITATION_EMAIL' using errcode = '22023';
  end if;
  if p_role is null or p_role not in ('employee', 'customer') then
    raise exception 'INVALID_INVITATION_ROLE' using errcode = '22023';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'INVALID_INVITATION_TOKEN' using errcode = '22023';
  end if;
  if p_expires_at is null or p_expires_at <= now()
     or p_expires_at > now() + interval '30 days' then
    raise exception 'INVALID_INVITATION_EXPIRY' using errcode = '22023';
  end if;

  update public.workspace_invitations
     set status = 'expired'
   where workspace_id = p_workspace_id
     and email = v_email
     and status = 'pending'
     and expires_at <= now();

  insert into public.workspace_invitations (
    workspace_id, email, role, token_hash, invited_by, request_id, expires_at
  )
  values (
    p_workspace_id, v_email, p_role, p_token_hash, p_actor_user_id, p_request_id, p_expires_at
  )
  returning * into v_invitation;

  insert into public.workspace_audit_events (
    workspace_id, actor_user_id, action, resource_type, resource_id, request_id, details
  )
  values (
    p_workspace_id, p_actor_user_id, 'workspace.invitation_created',
    'invitation', v_invitation.id, p_request_id,
    jsonb_build_object('role', p_role, 'expires_at', p_expires_at)
  );

  return query select v_invitation.id, v_invitation.email, v_invitation.role, v_invitation.expires_at, false;
end;
$$;

revoke all on function public.create_workspace_invitation(uuid, uuid, text, text, text, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.create_workspace_invitation(uuid, uuid, text, text, text, timestamptz, uuid) to service_role;

-- Accept only for the authenticated, email-confirmed account matching the invite.
-- The membership role comes from the stored invitation, never from the caller.
create or replace function public.accept_workspace_invitation(
  p_token_hash text,
  p_user_id uuid,
  p_user_email text,
  p_request_id uuid
)
returns table (membership_id uuid, workspace_id uuid, membership_role text, already_accepted boolean)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_invitation public.workspace_invitations%rowtype;
  v_email text;
  v_membership_id uuid;
  v_existing public.workspace_audit_events%rowtype;
begin
  if p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}$'
     or p_user_id is null or p_request_id is null then
    raise exception 'INVALID_INVITATION_ACCEPTANCE' using errcode = '22023';
  end if;

  select * into v_existing
    from public.workspace_audit_events
   where request_id = p_request_id;
  if found then
    if v_existing.actor_user_id <> p_user_id
       or v_existing.action <> 'workspace.invitation_accepted'
       or v_existing.resource_type <> 'membership' then
      raise exception 'REQUEST_ID_ALREADY_USED' using errcode = '23505';
    end if;
    return query
      select membership.id, membership.workspace_id, membership.role, true
        from public.workspace_memberships as membership
       where membership.id = v_existing.resource_id;
    return;
  end if;

  v_email := lower(btrim(coalesce(p_user_email, '')));
  if char_length(v_email) not between 3 and 320
     or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
  select * into v_invitation
    from public.workspace_invitations as invitation
   where invitation.token_hash = p_token_hash
   for update;
  if not found then
    raise exception 'INVITATION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_invitation.status <> 'pending' then
    raise exception 'INVITATION_NOT_PENDING' using errcode = '42501';
  end if;
  if v_invitation.expires_at <= now() then
    raise exception 'INVITATION_EXPIRED' using errcode = '42501';
  end if;
  if v_invitation.email <> v_email then
    raise exception 'INVITATION_EMAIL_MISMATCH' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.workspaces as workspace
     where workspace.id = v_invitation.workspace_id
       and workspace.status = 'active'
  ) then
    raise exception 'WORKSPACE_NOT_ACTIVE' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.workspace_memberships as existing_membership
     where existing_membership.workspace_id = v_invitation.workspace_id
       and existing_membership.user_id = p_user_id
  ) then
    raise exception 'USER_ALREADY_MEMBER' using errcode = '23505';
  end if;

  insert into public.workspace_memberships (workspace_id, user_id, role, status)
  values (v_invitation.workspace_id, p_user_id, v_invitation.role, 'active')
  returning id into v_membership_id;

  update public.workspace_invitations
     set status = 'accepted', accepted_by = p_user_id, accepted_at = now()
   where id = v_invitation.id;

  insert into public.workspace_audit_events (
    workspace_id, actor_user_id, action, resource_type, resource_id, request_id, details
  )
  values (
    v_invitation.workspace_id, p_user_id, 'workspace.invitation_accepted',
    'membership', v_membership_id, p_request_id,
    jsonb_build_object('invitation_id', v_invitation.id, 'role', v_invitation.role)
  );

  return query select v_membership_id, v_invitation.workspace_id, v_invitation.role, false;
end;
$$;

revoke all on function public.accept_workspace_invitation(text, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.accept_workspace_invitation(text, uuid, text, uuid) to service_role;

-- Revoke a pending invitation without exposing direct table mutation to clients.
create or replace function public.revoke_workspace_invitation(
  p_workspace_id uuid,
  p_invitation_id uuid,
  p_actor_user_id uuid,
  p_request_id uuid
)
returns table (invitation_id uuid, invitation_status text, already_revoked boolean)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_invitation public.workspace_invitations%rowtype;
  v_existing public.workspace_audit_events%rowtype;
begin
  if p_workspace_id is null or p_invitation_id is null
     or p_actor_user_id is null or p_request_id is null then
    raise exception 'INVALID_INVITATION_REVOCATION' using errcode = '22023';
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
    select 1 from public.workspace_memberships as membership
     where membership.workspace_id = p_workspace_id
       and membership.user_id = p_actor_user_id
       and membership.role = 'owner'
       and membership.status = 'active'
  ) then
    raise exception 'WORKSPACE_OWNER_REQUIRED' using errcode = '42501';
  end if;

  select * into v_existing
    from public.workspace_audit_events
   where request_id = p_request_id;
  if found then
    if v_existing.actor_user_id <> p_actor_user_id
       or v_existing.workspace_id <> p_workspace_id
       or v_existing.resource_type <> 'invitation'
       or v_existing.action <> 'workspace.invitation_revoked' then
      raise exception 'REQUEST_ID_ALREADY_USED' using errcode = '23505';
    end if;
    return query select v_existing.resource_id, 'revoked'::text, true;
    return;
  end if;

  select * into v_invitation
    from public.workspace_invitations as invitation
   where invitation.id = p_invitation_id
     and invitation.workspace_id = p_workspace_id
   for update;
  if not found then
    raise exception 'INVITATION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_invitation.status <> 'pending' then
    raise exception 'INVITATION_NOT_PENDING' using errcode = '42501';
  end if;

  update public.workspace_invitations
     set status = 'revoked'
   where id = v_invitation.id;

  insert into public.workspace_audit_events (
    workspace_id, actor_user_id, action, resource_type, resource_id, request_id, details
  )
  values (
    p_workspace_id, p_actor_user_id, 'workspace.invitation_revoked',
    'invitation', v_invitation.id, p_request_id,
    jsonb_build_object('role', v_invitation.role)
  );

  return query select v_invitation.id, 'revoked'::text, false;
end;
$$;

revoke all on function public.revoke_workspace_invitation(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.revoke_workspace_invitation(uuid, uuid, uuid, uuid) to service_role;


-- Active owners may inspect the member roster for their own workspace.
create or replace function public.is_active_workspace_owner(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.workspace_memberships as membership
      join public.workspaces as workspace on workspace.id = membership.workspace_id
     where membership.workspace_id = p_workspace_id
       and membership.user_id = (select auth.uid())
       and membership.role = 'owner'
       and membership.status = 'active'
       and workspace.status = 'active'
  );
$$;
revoke all on function public.is_active_workspace_owner(uuid) from public, anon;
grant execute on function public.is_active_workspace_owner(uuid) to authenticated;

drop policy if exists workspace_memberships_select_own on public.workspace_memberships;
create policy workspace_memberships_select_own_or_owner_roster
  on public.workspace_memberships
  for select
  to authenticated
  using (
    (select auth.uid()) = user_id
    or (select public.is_active_workspace_owner(workspace_id))
  );

-- Owner-scoped invitation listing. No raw token or token hash is returned.
create or replace function public.list_workspace_invitations(
  p_workspace_id uuid,
  p_actor_user_id uuid
)
returns table (
  invitation_id uuid,
  invitation_email text,
  invitation_role text,
  invitation_status text,
  invitation_expires_at timestamptz,
  invitation_created_at timestamptz
)
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_workspace_id is null or p_actor_user_id is null then
    raise exception 'INVALID_INVITATION_LIST_REQUEST' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.workspaces as workspace
     where workspace.id = p_workspace_id and workspace.status = 'active'
  ) or not exists (
    select 1 from public.workspace_memberships as membership
     where membership.workspace_id = p_workspace_id
       and membership.user_id = p_actor_user_id
       and membership.role = 'owner'
       and membership.status = 'active'
  ) then
    raise exception 'WORKSPACE_OWNER_REQUIRED' using errcode = '42501';
  end if;

  return query
    select invitation.id, invitation.email, invitation.role, invitation.status,
           invitation.expires_at, invitation.created_at
      from public.workspace_invitations as invitation
     where invitation.workspace_id = p_workspace_id
     order by invitation.created_at desc
     limit 100;
end;
$$;
revoke all on function public.list_workspace_invitations(uuid, uuid) from public, anon, authenticated;
grant execute on function public.list_workspace_invitations(uuid, uuid) to service_role;
 then
    raise exception 'CONFIRMED_ACCOUNT_REQUIRED' using errcode = '42501';
  end if;

  select * into v_invitation
    from public.workspace_invitations as invitation
   where invitation.token_hash = p_token_hash
   for update;
  if not found then
    raise exception 'INVITATION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_invitation.status <> 'pending' then
    raise exception 'INVITATION_NOT_PENDING' using errcode = '42501';
  end if;
  if v_invitation.expires_at <= now() then
    raise exception 'INVITATION_EXPIRED' using errcode = '42501';
  end if;
  if v_invitation.email <> v_email then
    raise exception 'INVITATION_EMAIL_MISMATCH' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.workspaces as workspace
     where workspace.id = v_invitation.workspace_id
       and workspace.status = 'active'
  ) then
    raise exception 'WORKSPACE_NOT_ACTIVE' using errcode = '42501';
  end if;

  insert into public.workspace_memberships (workspace_id, user_id, role, status)
  values (v_invitation.workspace_id, p_user_id, v_invitation.role, 'active')
  returning id into v_membership_id;

  update public.workspace_invitations
     set status = 'accepted', accepted_by = p_user_id, accepted_at = now()
   where id = v_invitation.id;

  insert into public.workspace_audit_events (
    workspace_id, actor_user_id, action, resource_type, resource_id, request_id, details
  )
  values (
    v_invitation.workspace_id, p_user_id, 'workspace.invitation_accepted',
    'membership', v_membership_id, p_request_id,
    jsonb_build_object('invitation_id', v_invitation.id, 'role', v_invitation.role)
  );

  return query select v_membership_id, v_invitation.workspace_id, v_invitation.role, false;
end;
$$;

revoke all on function public.accept_workspace_invitation(text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.accept_workspace_invitation(text, uuid, uuid) to service_role;

-- Revoke a pending invitation without exposing direct table mutation to clients.
create or replace function public.revoke_workspace_invitation(
  p_workspace_id uuid,
  p_invitation_id uuid,
  p_actor_user_id uuid,
  p_request_id uuid
)
returns table (invitation_id uuid, invitation_status text, already_revoked boolean)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_invitation public.workspace_invitations%rowtype;
  v_existing public.workspace_audit_events%rowtype;
begin
  if p_workspace_id is null or p_invitation_id is null
     or p_actor_user_id is null or p_request_id is null then
    raise exception 'INVALID_INVITATION_REVOCATION' using errcode = '22023';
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
    select 1 from public.workspace_memberships as membership
     where membership.workspace_id = p_workspace_id
       and membership.user_id = p_actor_user_id
       and membership.role = 'owner'
       and membership.status = 'active'
  ) then
    raise exception 'WORKSPACE_OWNER_REQUIRED' using errcode = '42501';
  end if;

  select * into v_existing
    from public.workspace_audit_events
   where request_id = p_request_id;
  if found then
    if v_existing.actor_user_id <> p_actor_user_id
       or v_existing.workspace_id <> p_workspace_id
       or v_existing.resource_type <> 'invitation'
       or v_existing.action <> 'workspace.invitation_revoked' then
      raise exception 'REQUEST_ID_ALREADY_USED' using errcode = '23505';
    end if;
    return query select v_existing.resource_id, 'revoked'::text, true;
    return;
  end if;

  select * into v_invitation
    from public.workspace_invitations as invitation
   where invitation.id = p_invitation_id
     and invitation.workspace_id = p_workspace_id
   for update;
  if not found then
    raise exception 'INVITATION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_invitation.status <> 'pending' then
    raise exception 'INVITATION_NOT_PENDING' using errcode = '42501';
  end if;

  update public.workspace_invitations
     set status = 'revoked'
   where id = v_invitation.id;

  insert into public.workspace_audit_events (
    workspace_id, actor_user_id, action, resource_type, resource_id, request_id, details
  )
  values (
    p_workspace_id, p_actor_user_id, 'workspace.invitation_revoked',
    'invitation', v_invitation.id, p_request_id,
    jsonb_build_object('role', v_invitation.role)
  );

  return query select v_invitation.id, 'revoked'::text, false;
end;
$$;

revoke all on function public.revoke_workspace_invitation(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.revoke_workspace_invitation(uuid, uuid, uuid, uuid) to service_role;


-- Active owners may inspect the member roster for their own workspace.
create or replace function public.is_active_workspace_owner(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.workspace_memberships as membership
      join public.workspaces as workspace on workspace.id = membership.workspace_id
     where membership.workspace_id = p_workspace_id
       and membership.user_id = (select auth.uid())
       and membership.role = 'owner'
       and membership.status = 'active'
       and workspace.status = 'active'
  );
$$;
revoke all on function public.is_active_workspace_owner(uuid) from public, anon;
grant execute on function public.is_active_workspace_owner(uuid) to authenticated;

drop policy if exists workspace_memberships_select_own on public.workspace_memberships;
create policy workspace_memberships_select_own_or_owner_roster
  on public.workspace_memberships
  for select
  to authenticated
  using (
    (select auth.uid()) = user_id
    or (select public.is_active_workspace_owner(workspace_id))
  );

-- Owner-scoped invitation listing. No raw token or token hash is returned.
create or replace function public.list_workspace_invitations(
  p_workspace_id uuid,
  p_actor_user_id uuid
)
returns table (
  invitation_id uuid,
  invitation_email text,
  invitation_role text,
  invitation_status text,
  invitation_expires_at timestamptz,
  invitation_created_at timestamptz
)
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_workspace_id is null or p_actor_user_id is null then
    raise exception 'INVALID_INVITATION_LIST_REQUEST' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.workspaces as workspace
     where workspace.id = p_workspace_id and workspace.status = 'active'
  ) or not exists (
    select 1 from public.workspace_memberships as membership
     where membership.workspace_id = p_workspace_id
       and membership.user_id = p_actor_user_id
       and membership.role = 'owner'
       and membership.status = 'active'
  ) then
    raise exception 'WORKSPACE_OWNER_REQUIRED' using errcode = '42501';
  end if;

  return query
    select invitation.id, invitation.email, invitation.role, invitation.status,
           invitation.expires_at, invitation.created_at
      from public.workspace_invitations as invitation
     where invitation.workspace_id = p_workspace_id
     order by invitation.created_at desc
     limit 100;
end;
$$;
revoke all on function public.list_workspace_invitations(uuid, uuid) from public, anon, authenticated;
grant execute on function public.list_workspace_invitations(uuid, uuid) to service_role;
