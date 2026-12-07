-- Hyperfya tenant-scoped CRM data foundation.
-- This migration is additive. It does not alter the public lead funnel or billing tables.
-- All CRM records are workspace-bound and inaccessible to customer-role members.

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

create or replace function private.is_active_workspace_operator(p_workspace_id uuid)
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
       and membership.role in ('owner', 'employee')
       and membership.status = 'active'
       and workspace.status = 'active'
  );
$$;

revoke all on function private.is_active_workspace_operator(uuid) from public, anon;
grant execute on function private.is_active_workspace_operator(uuid) to authenticated;

create table if not exists public.lead_sources (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (name ~ '[^[:space:]]' and char_length(name) between 1 and 100),
  source_type text not null check (source_type in ('website', 'referral', 'advertising', 'manual', 'integration')),
  source_key_hash text check (source_key_hash is null or source_key_hash ~ '^[a-f0-9]{64}$'),
  status text not null default 'active' check (status in ('active', 'disabled')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, source_key_hash)
);

create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  source_id uuid,
  first_name text,
  last_name text,
  email text,
  phone text,
  company text,
  service_requested text,
  message text,
  status text not null default 'new'
    check (status in ('new', 'contacted', 'qualified', 'booked', 'won', 'lost', 'disqualified')),
  priority text not null default 'normal'
    check (priority in ('low', 'normal', 'high', 'urgent')),
  assigned_to_user_id uuid,
  created_by uuid references auth.users(id) on delete set null,
  last_contacted_at timestamptz,
  booked_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, source_id)
    references public.lead_sources(workspace_id, id) on delete restrict,
  foreign key (workspace_id, assigned_to_user_id)
    references public.workspace_memberships(workspace_id, user_id) on delete restrict,
  check (
    (email is not null and char_length(btrim(email)) between 3 and 320)
    or (phone is not null and char_length(btrim(phone)) between 7 and 40)
  ),
  check (email is null or (char_length(btrim(email)) between 3 and 320 and email = lower(btrim(email)))),
  check (phone is null or char_length(btrim(phone)) between 7 and 40),
  check (first_name is null or char_length(btrim(first_name)) <= 80),
  check (last_name is null or char_length(btrim(last_name)) <= 80),
  check (company is null or char_length(btrim(company)) <= 160),
  check (service_requested is null or char_length(btrim(service_requested)) <= 160),
  check (message is null or char_length(message) <= 5000)
);

create table if not exists public.lead_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id uuid not null,
  event_type text not null check (event_type ~ '^[a-z][a-z0-9_.-]{1,79}$'),
  actor_user_id uuid references auth.users(id) on delete set null,
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  occurred_at timestamptz not null default now(),
  foreign key (workspace_id, lead_id)
    references public.leads(workspace_id, id) on delete cascade
);

create table if not exists public.lead_notes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id uuid not null,
  author_user_id uuid not null references auth.users(id) on delete restrict,
  body text not null check (char_length(btrim(body)) between 1 and 10000),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, lead_id)
    references public.leads(workspace_id, id) on delete cascade
);

create table if not exists public.lead_consents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id uuid not null,
  channel text not null check (channel in ('email', 'sms', 'phone')),
  purpose text not null check (purpose in ('service_response', 'marketing', 'appointment_updates')),
  granted boolean not null,
  captured_from text not null check (captured_from in ('website', 'manual', 'import', 'integration')),
  evidence jsonb not null default '{}'::jsonb check (jsonb_typeof(evidence) = 'object'),
  captured_at timestamptz not null default now(),
  foreign key (workspace_id, lead_id)
    references public.leads(workspace_id, id) on delete cascade
);

create index if not exists lead_sources_workspace_status_idx
  on public.lead_sources (workspace_id, status, created_at desc);
create index if not exists leads_workspace_status_created_idx
  on public.leads (workspace_id, status, created_at desc);
create index if not exists leads_workspace_assignee_status_idx
  on public.leads (workspace_id, assigned_to_user_id, status, created_at desc);
create index if not exists leads_workspace_email_idx
  on public.leads (workspace_id, email) where email is not null;
create index if not exists leads_workspace_phone_idx
  on public.leads (workspace_id, phone) where phone is not null;
create index if not exists lead_events_workspace_lead_time_idx
  on public.lead_events (workspace_id, lead_id, occurred_at desc);
create index if not exists lead_notes_workspace_lead_time_idx
  on public.lead_notes (workspace_id, lead_id, created_at desc);
create index if not exists lead_consents_workspace_lead_channel_idx
  on public.lead_consents (workspace_id, lead_id, channel, purpose, captured_at desc);

alter table public.lead_sources enable row level security;
alter table public.leads enable row level security;
alter table public.lead_events enable row level security;
alter table public.lead_notes enable row level security;
alter table public.lead_consents enable row level security;

revoke all on table public.lead_sources from public, anon, authenticated, service_role;
revoke all on table public.leads from public, anon, authenticated, service_role;
revoke all on table public.lead_events from public, anon, authenticated, service_role;
revoke all on table public.lead_notes from public, anon, authenticated, service_role;
revoke all on table public.lead_consents from public, anon, authenticated, service_role;

grant select, insert, update on table public.lead_sources to authenticated;
grant select, insert, update on table public.leads to authenticated;
grant select, insert on table public.lead_events to authenticated;
grant select, insert on table public.lead_notes to authenticated;
grant select, insert on table public.lead_consents to authenticated;

grant select, insert, update on table public.lead_sources to service_role;
grant select, insert, update on table public.leads to service_role;
grant select, insert on table public.lead_events to service_role;
grant select, insert on table public.lead_notes to service_role;
grant select, insert on table public.lead_consents to service_role;

create policy lead_sources_operator_access on public.lead_sources
  for all to authenticated
  using ((select private.is_active_workspace_operator(workspace_id)))
  with check ((select private.is_active_workspace_operator(workspace_id)));

create policy leads_operator_access on public.leads
  for all to authenticated
  using ((select private.is_active_workspace_operator(workspace_id)))
  with check ((select private.is_active_workspace_operator(workspace_id)));

create policy lead_events_operator_read on public.lead_events
  for select to authenticated
  using ((select private.is_active_workspace_operator(workspace_id)));
create policy lead_events_operator_append on public.lead_events
  for insert to authenticated
  with check (
    (select private.is_active_workspace_operator(workspace_id))
    and (actor_user_id is null or actor_user_id = (select auth.uid()))
  );

create policy lead_notes_operator_read on public.lead_notes
  for select to authenticated
  using ((select private.is_active_workspace_operator(workspace_id)));
create policy lead_notes_operator_append on public.lead_notes
  for insert to authenticated
  with check (
    (select private.is_active_workspace_operator(workspace_id))
    and author_user_id = (select auth.uid())
  );

create policy lead_consents_operator_read on public.lead_consents
  for select to authenticated
  using ((select private.is_active_workspace_operator(workspace_id)));
create policy lead_consents_operator_append on public.lead_consents
  for insert to authenticated
  with check ((select private.is_active_workspace_operator(workspace_id)));

create or replace function public.set_crm_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = clock_timestamp();
  return new;
end;
$$;

drop trigger if exists lead_sources_set_updated_at on public.lead_sources;
create trigger lead_sources_set_updated_at
  before update on public.lead_sources
  for each row execute function public.set_crm_updated_at();

drop trigger if exists leads_set_updated_at on public.leads;
create trigger leads_set_updated_at
  before update on public.leads
  for each row execute function public.set_crm_updated_at();

-- CRM history and consent are append-only for authenticated application roles.
revoke update, delete, truncate on table public.lead_events from authenticated;
revoke update, delete, truncate on table public.lead_notes from authenticated;
revoke update, delete, truncate on table public.lead_consents from authenticated;

-- Authenticated CRM lead creation is atomic with its initial timeline event.
-- The caller cannot supply created_by, status, or priority.
create or replace function public.create_workspace_lead(
  p_workspace_id uuid,
  p_source_id uuid,
  p_first_name text,
  p_last_name text,
  p_email text,
  p_phone text,
  p_company text,
  p_service_requested text,
  p_message text
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_lead_id uuid;
  v_email text := lower(nullif(btrim(coalesce(p_email, '')), ''));
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
begin
  if (select auth.uid()) is null then
    raise exception 'AUTHENTICATION_REQUIRED' using errcode = '42501';
  end if;
  if v_email is null and v_phone is null then
    raise exception 'LEAD_CONTACT_REQUIRED' using errcode = '22023';
  end if;

  insert into public.leads (
    workspace_id, source_id, first_name, last_name, email, phone,
    company, service_requested, message, created_by
  )
  values (
    p_workspace_id, p_source_id,
    nullif(btrim(coalesce(p_first_name, '')), ''),
    nullif(btrim(coalesce(p_last_name, '')), ''),
    v_email, v_phone,
    nullif(btrim(coalesce(p_company, '')), ''),
    nullif(btrim(coalesce(p_service_requested, '')), ''),
    nullif(btrim(coalesce(p_message, '')), ''),
    (select auth.uid())
  )
  returning id into v_lead_id;

  insert into public.lead_events (
    workspace_id, lead_id, event_type, actor_user_id, details
  )
  values (
    p_workspace_id, v_lead_id, 'lead.created', (select auth.uid()),
    jsonb_build_object('source_id', p_source_id)
  );

  return v_lead_id;
end;
$$;

revoke all on function public.create_workspace_lead(uuid,uuid,text,text,text,text,text,text,text) from public, anon;
grant execute on function public.create_workspace_lead(uuid,uuid,text,text,text,text,text,text,text) to authenticated;
