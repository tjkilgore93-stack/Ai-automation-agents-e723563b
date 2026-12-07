-- Public intake is server-to-server only. Source credentials are random tokens;
-- only SHA-256 hashes are stored. The public API never accepts a workspace ID.
create unique index if not exists lead_sources_source_key_hash_global_idx
  on public.lead_sources (source_key_hash)
  where source_key_hash is not null;

create table if not exists public.lead_intake_requests (
  workspace_id uuid not null,
  request_id uuid not null,
  source_id uuid not null,
  lead_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, request_id),
  foreign key (workspace_id, source_id)
    references public.lead_sources(workspace_id, id) on delete restrict,
  foreign key (workspace_id, lead_id)
    references public.leads(workspace_id, id) on delete cascade
);

create table if not exists public.lead_intake_rate_limits (
  workspace_id uuid not null,
  source_id uuid not null,
  ip_hash text not null check (ip_hash ~ '^[a-f0-9]{64}$'),
  window_started_at timestamptz not null,
  request_count integer not null check (request_count between 1 and 31),
  primary key (workspace_id, source_id, ip_hash),
  foreign key (workspace_id, source_id)
    references public.lead_sources(workspace_id, id) on delete cascade
);

alter table public.lead_intake_requests enable row level security;
alter table public.lead_intake_rate_limits enable row level security;

revoke all on table public.lead_intake_requests, public.lead_intake_rate_limits
  from public, anon, authenticated, service_role;
grant select, insert on table public.lead_intake_requests to service_role;
grant select, insert, update on table public.lead_intake_rate_limits to service_role;

create or replace function public.create_public_workspace_lead(
  p_source_key_hash text,
  p_request_id uuid,
  p_ip_hash text,
  p_first_name text,
  p_last_name text,
  p_email text,
  p_phone text,
  p_company text,
  p_service_requested text,
  p_message text,
  p_email_service_response_consent boolean,
  p_email_marketing_consent boolean default false
)
returns table (
  result_lead_id uuid,
  result_workspace_id uuid,
  result_duplicate boolean,
  result_rate_limited boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source public.lead_sources%rowtype;
  v_workspace_status text;
  v_existing public.lead_intake_requests%rowtype;
  v_email text := lower(nullif(btrim(coalesce(p_email, '')), ''));
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  v_count integer;
  v_lead_id uuid;
begin
  if p_source_key_hash is null or p_source_key_hash !~ '^[a-f0-9]{64}$'
     or p_ip_hash is null or p_ip_hash !~ '^[a-f0-9]{64}$'
     or p_request_id is null
     or p_email_service_response_consent is null
     or p_email_marketing_consent is null then
    raise exception 'INVALID_PUBLIC_LEAD_REQUEST' using errcode = '22023';
  end if;
  if v_email is null and v_phone is null then
    raise exception 'LEAD_CONTACT_REQUIRED' using errcode = '22023';
  end if;
  if v_email is not null and (
    char_length(v_email) not between 3 and 320
    or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
  ) then
    raise exception 'INVALID_LEAD_EMAIL' using errcode = '22023';
  end if;
  if v_phone is not null and char_length(v_phone) not between 7 and 40 then
    raise exception 'INVALID_LEAD_PHONE' using errcode = '22023';
  end if;
  if char_length(coalesce(p_first_name, '')) > 80
     or char_length(coalesce(p_last_name, '')) > 80
     or char_length(coalesce(p_company, '')) > 160
     or char_length(coalesce(p_service_requested, '')) > 160
     or char_length(coalesce(p_message, '')) > 5000 then
    raise exception 'INVALID_LEAD_FIELDS' using errcode = '22023';
  end if;

  select source.* into v_source
    from public.lead_sources as source
   where source.source_key_hash = p_source_key_hash
     and source.status = 'active'
   for update;
  if not found then
    raise exception 'LEAD_SOURCE_UNAVAILABLE' using errcode = '42501';
  end if;

  select workspace.status into v_workspace_status
    from public.workspaces as workspace
   where workspace.id = v_source.workspace_id;
  if v_workspace_status <> 'active' then
    raise exception 'LEAD_SOURCE_UNAVAILABLE' using errcode = '42501';
  end if;

  select * into v_existing
    from public.lead_intake_requests as request
   where request.workspace_id = v_source.workspace_id
     and request.request_id = p_request_id;
  if found then
    if v_existing.source_id <> v_source.id then
      raise exception 'REQUEST_ID_ALREADY_USED' using errcode = '23505';
    end if;
    return query select v_existing.lead_id, v_existing.workspace_id, true, false;
    return;
  end if;

  insert into public.lead_intake_rate_limits (
    workspace_id, source_id, ip_hash, window_started_at, request_count
  )
  values (v_source.workspace_id, v_source.id, p_ip_hash, clock_timestamp(), 1)
  on conflict (workspace_id, source_id, ip_hash) do update
    set request_count = case
          when public.lead_intake_rate_limits.window_started_at < clock_timestamp() - interval '1 minute'
            then 1
          else least(public.lead_intake_rate_limits.request_count + 1, 31)
        end,
        window_started_at = case
          when public.lead_intake_rate_limits.window_started_at < clock_timestamp() - interval '1 minute'
            then clock_timestamp()
          else public.lead_intake_rate_limits.window_started_at
        end
  returning request_count into v_count;

  if v_count > 30 then
    return query select null::uuid, v_source.workspace_id, false, true;
    return;
  end if;

  insert into public.leads (
    workspace_id, source_id, first_name, last_name, email, phone,
    company, service_requested, message, status, priority
  )
  values (
    v_source.workspace_id, v_source.id,
    nullif(btrim(coalesce(p_first_name, '')), ''),
    nullif(btrim(coalesce(p_last_name, '')), ''),
    v_email, v_phone,
    nullif(btrim(coalesce(p_company, '')), ''),
    nullif(btrim(coalesce(p_service_requested, '')), ''),
    nullif(btrim(coalesce(p_message, '')), ''),
    'new', 'normal'
  )
  returning id into v_lead_id;

  insert into public.lead_events (
    workspace_id, lead_id, event_type, actor_user_id, details
  )
  values (
    v_source.workspace_id, v_lead_id, 'lead.created', null,
    jsonb_build_object('source_id', v_source.id, 'intake', 'server_to_server')
  );

  if v_email is not null then
    insert into public.lead_consents (
      workspace_id, lead_id, channel, purpose, granted, captured_from, evidence
    )
    values
      (v_source.workspace_id, v_lead_id, 'email', 'service_response',
       p_email_service_response_consent, 'integration',
       jsonb_build_object('request_id', p_request_id, 'source_id', v_source.id)),
      (v_source.workspace_id, v_lead_id, 'email', 'marketing',
       p_email_marketing_consent, 'integration',
       jsonb_build_object('request_id', p_request_id, 'source_id', v_source.id));
  end if;

  insert into public.lead_intake_requests (
    workspace_id, request_id, source_id, lead_id
  )
  values (v_source.workspace_id, p_request_id, v_source.id, v_lead_id);

  return query select v_lead_id, v_source.workspace_id, false, false;
end;
$$;

revoke all on function public.create_public_workspace_lead(
  text, uuid, text, text, text, text, text, text, text, text, boolean, boolean
) from public, anon, authenticated;
grant execute on function public.create_public_workspace_lead(
  text, uuid, text, text, text, text, text, text, text, text, boolean, boolean
) to service_role;

-- Analytics are computed from persisted CRM records, not placeholders or estimates.
create or replace function public.get_workspace_lead_analytics(p_workspace_id uuid)
returns table (
  total_leads bigint,
  new_leads bigint,
  contacted_leads bigint,
  qualified_leads bigint,
  booked_leads bigint,
  won_leads bigint,
  lost_leads bigint,
  leads_last_30_days bigint,
  booked_last_30_days bigint,
  median_response_minutes numeric,
  win_conversion_percent numeric
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'AUTHENTICATION_REQUIRED' using errcode = '42501';
  end if;
  if not private.is_active_workspace_operator(p_workspace_id) then
    raise exception 'WORKSPACE_ACCESS_DENIED' using errcode = '42501';
  end if;

  return query
  select
    count(*)::bigint,
    count(*) filter (where lead.status = 'new')::bigint,
    count(*) filter (where lead.status = 'contacted')::bigint,
    count(*) filter (where lead.status = 'qualified')::bigint,
    count(*) filter (where lead.status = 'booked')::bigint,
    count(*) filter (where lead.status = 'won')::bigint,
    count(*) filter (where lead.status = 'lost')::bigint,
    count(*) filter (where lead.created_at >= now() - interval '30 days')::bigint,
    count(*) filter (where lead.booked_at >= now() - interval '30 days')::bigint,
    percentile_cont(0.5) within group (
      order by extract(epoch from (lead.last_contacted_at - lead.created_at)) / 60.0
    ) filter (where lead.last_contacted_at is not null and lead.last_contacted_at >= lead.created_at)::numeric,
    case when count(*) = 0 then 0::numeric
      else round((count(*) filter (where lead.status = 'won')::numeric / count(*)::numeric) * 100, 1)
    end
  from public.leads as lead
  where lead.workspace_id = p_workspace_id;
end;
$$;

revoke all on function public.get_workspace_lead_analytics(uuid) from public, anon;
grant execute on function public.get_workspace_lead_analytics(uuid) to authenticated;
