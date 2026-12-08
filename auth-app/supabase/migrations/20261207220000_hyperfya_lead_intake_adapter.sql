-- Server-to-server public website intake. Source tokens are stored only as SHA-256
-- hashes; workspace resolution and consent capture happen inside one transaction.

alter table public.lead_sources
  add column if not exists public_intake_enabled boolean not null default false,
  add column if not exists allowed_origins text[] not null default '{}',
  add column if not exists rate_limit_per_minute integer not null default 20
    check (rate_limit_per_minute between 1 and 120);

alter table public.leads
  add column if not exists intake_idempotency_key text;

alter table public.leads
  add constraint leads_workspace_intake_idempotency_key_unique
  unique (workspace_id, intake_idempotency_key);

-- Keep the source-token hash server-only while allowing owner dashboard reads.
revoke select on table public.lead_sources from authenticated;
grant select (
  id, workspace_id, name, source_type, status, created_by, created_at, updated_at,
  public_intake_enabled, allowed_origins, rate_limit_per_minute
) on table public.lead_sources to authenticated;

create unique index if not exists lead_sources_source_key_hash_global_idx
  on public.lead_sources (source_key_hash)
  where source_key_hash is not null;

create index if not exists leads_workspace_source_created_idx
  on public.leads (workspace_id, source_id, created_at desc);

create table if not exists public.lead_intake_rate_limits (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  source_id uuid not null,
  bucket_start timestamptz not null,
  request_count integer not null default 0 check (request_count >= 0),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, source_id, bucket_start),
  foreign key (workspace_id, source_id)
    references public.lead_sources(workspace_id, id) on delete cascade
);

alter table public.lead_intake_rate_limits enable row level security;
revoke all on table public.lead_intake_rate_limits from public, anon, authenticated, service_role;
grant select, insert, update on table public.lead_intake_rate_limits to service_role;

create table if not exists public.lead_intake_idempotency (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  idempotency_key text not null check (char_length(idempotency_key) between 16 and 200),
  source_id uuid not null,
  lead_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, idempotency_key),
  foreign key (workspace_id, source_id) references public.lead_sources(workspace_id, id) on delete cascade,
  foreign key (workspace_id, lead_id) references public.leads(workspace_id, id) on delete cascade
);

alter table public.lead_intake_idempotency enable row level security;
revoke all on table public.lead_intake_idempotency from public, anon, authenticated, service_role;
grant select, insert on table public.lead_intake_idempotency to service_role;

drop function if exists public.create_integrated_workspace_lead(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean);

create or replace function public.create_integrated_workspace_lead(
  p_source_key_hash text,
  p_idempotency_key text,
  p_origin text,
  p_first_name text,
  p_last_name text,
  p_email text,
  p_phone text,
  p_company text,
  p_service_requested text,
  p_message text,
  p_service_consent boolean,
  p_marketing_consent boolean default false,
  p_ai_processing_consent boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source_id uuid;
  v_workspace_id uuid;
  v_rate_limit integer;
  v_bucket timestamptz := date_trunc('minute', now());
  v_request_count integer;
  v_lead_id uuid;
  v_email text := lower(nullif(btrim(coalesce(p_email, '')), ''));
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  v_channel text;
begin
  if p_source_key_hash is null or p_source_key_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'INTAKE_SOURCE_UNAVAILABLE' using errcode = '42501';
  end if;
  if p_idempotency_key is null or char_length(p_idempotency_key) not between 16 and 200 then
    raise exception 'INVALID_IDEMPOTENCY_KEY' using errcode = '22023';
  end if;
  if p_origin is null or char_length(p_origin) > 255 then
    raise exception 'INTAKE_ORIGIN_REQUIRED' using errcode = '22023';
  end if;
  if p_service_consent is not true then
    raise exception 'SERVICE_RESPONSE_CONSENT_REQUIRED' using errcode = '42501';
  end if;
  if v_email is null and v_phone is null then
    raise exception 'LEAD_CONTACT_REQUIRED' using errcode = '22023';
  end if;
  if v_email is not null and (char_length(v_email) > 320 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+) then
    raise exception 'INVALID_LEAD_EMAIL' using errcode = '22023';
  end if;
  if v_phone is not null and (char_length(v_phone) > 40 or v_phone !~ '^[+0-9(). -]{7,40}$') then
    raise exception 'INVALID_LEAD_PHONE' using errcode = '22023';
  end if;

  select source.id, source.workspace_id, source.rate_limit_per_minute
    into v_source_id, v_workspace_id, v_rate_limit
    from public.lead_sources as source
    join public.workspaces as workspace on workspace.id = source.workspace_id
   where source.source_key_hash = p_source_key_hash
     and source.status = 'active'
     and source.public_intake_enabled = true
     and p_origin = any(source.allowed_origins)
     and workspace.status = 'active'
   limit 1;
  if not found then
    raise exception 'INTAKE_SOURCE_UNAVAILABLE' using errcode = '42501';
  end if;

  select request.lead_id into v_lead_id
    from public.lead_intake_idempotency as request
   where request.workspace_id = v_workspace_id
     and request.idempotency_key = p_idempotency_key;
  if found then return v_lead_id; end if;

  -- Preserve compatibility with requests created before the idempotency ledger.
  select lead.id into v_lead_id
    from public.leads as lead
   where lead.workspace_id = v_workspace_id
     and lead.intake_idempotency_key = p_idempotency_key;
  if found then
    insert into public.lead_intake_idempotency (workspace_id, idempotency_key, source_id, lead_id)
    values (v_workspace_id, p_idempotency_key, v_source_id, v_lead_id)
    on conflict (workspace_id, idempotency_key) do nothing;
    return v_lead_id;
  end if;

  perform pg_advisory_xact_lock(hashtext(v_source_id::text));

  -- Recheck after acquiring the source lock to serialize concurrent retries.
  select request.lead_id into v_lead_id
    from public.lead_intake_idempotency as request
   where request.workspace_id = v_workspace_id
     and request.idempotency_key = p_idempotency_key;
  if found then return v_lead_id; end if;

  insert into public.lead_intake_rate_limits (workspace_id, source_id, bucket_start, request_count)
  values (v_workspace_id, v_source_id, v_bucket, 1)
  on conflict (workspace_id, source_id, bucket_start)
  do update set request_count = public.lead_intake_rate_limits.request_count + 1,
                updated_at = now()
  returning request_count into v_request_count;
  if v_request_count > v_rate_limit then return null; end if;

  delete from public.lead_intake_rate_limits
   where bucket_start < now() - interval '1 day';

  -- A new idempotency key for an existing contact is a new submission, not a
  -- duplicate lead. It can append affirmative consent evidence without
  -- turning an unchecked optional box into a revocation.
  select lead.id into v_lead_id
    from public.leads as lead
   where lead.workspace_id = v_workspace_id
     and lead.source_id = v_source_id
     and ((v_email is not null and lead.email = v_email)
       or (v_email is null and v_phone is not null and lead.phone = v_phone))
   order by lead.created_at desc, lead.id desc
   limit 1
   for update;

  v_channel := case when v_email is not null then 'email' else 'phone' end;

  if v_lead_id is not null then
    update public.leads
       set first_name = coalesce(nullif(btrim(coalesce(p_first_name, '')), ''), first_name),
           last_name = coalesce(nullif(btrim(coalesce(p_last_name, '')), ''), last_name),
           phone = coalesce(v_phone, phone),
           company = coalesce(nullif(btrim(coalesce(p_company, '')), ''), company),
           service_requested = coalesce(nullif(btrim(coalesce(p_service_requested, '')), ''), service_requested),
           message = coalesce(nullif(btrim(coalesce(p_message, '')), ''), message)
     where workspace_id = v_workspace_id and id = v_lead_id;

    insert into public.lead_events (workspace_id, lead_id, event_type, actor_user_id, details)
    values (
      v_workspace_id, v_lead_id, 'lead.intake_updated', null,
      jsonb_build_object(
        'source_id', v_source_id, 'origin', p_origin,
        'marketing_consent_submitted', coalesce(p_marketing_consent, false),
        'ai_processing_consent_submitted', coalesce(p_ai_processing_consent, false)
      )
    );

    insert into public.lead_consents (workspace_id, lead_id, channel, purpose, granted, captured_from)
    values (v_workspace_id, v_lead_id, v_channel, 'service_response', true, 'website');

    if p_marketing_consent is true then
      insert into public.lead_consents (workspace_id, lead_id, channel, purpose, granted, captured_from)
      values (v_workspace_id, v_lead_id, v_channel, 'marketing', true, 'website');
    end if;
    if p_ai_processing_consent is true then
      insert into public.lead_consents (workspace_id, lead_id, channel, purpose, granted, captured_from)
      values (v_workspace_id, v_lead_id, v_channel, 'ai_processing', true, 'website');
    end if;

    insert into public.lead_intake_idempotency (workspace_id, idempotency_key, source_id, lead_id)
    values (v_workspace_id, p_idempotency_key, v_source_id, v_lead_id);
    return v_lead_id;
  end if;

  insert into public.leads (
    workspace_id, source_id, first_name, last_name, email, phone, company,
    service_requested, message, status, priority, intake_idempotency_key
  )
  values (
    v_workspace_id, v_source_id,
    nullif(btrim(coalesce(p_first_name, '')), ''),
    nullif(btrim(coalesce(p_last_name, '')), ''),
    v_email, v_phone,
    nullif(btrim(coalesce(p_company, '')), ''),
    nullif(btrim(coalesce(p_service_requested, '')), ''),
    nullif(btrim(coalesce(p_message, '')), ''),
    'new', 'normal', p_idempotency_key
  )
  on conflict (workspace_id, intake_idempotency_key) do nothing
  returning id into v_lead_id;

  if v_lead_id is null then
    select lead.id into v_lead_id
      from public.leads as lead
     where lead.workspace_id = v_workspace_id
       and lead.intake_idempotency_key = p_idempotency_key;
    return v_lead_id;
  end if;

  insert into public.lead_intake_idempotency (workspace_id, idempotency_key, source_id, lead_id)
  values (v_workspace_id, p_idempotency_key, v_source_id, v_lead_id);

  insert into public.lead_events (workspace_id, lead_id, event_type, actor_user_id, details)
  values (
    v_workspace_id, v_lead_id, 'lead.created', null,
    jsonb_build_object('source_id', v_source_id, 'origin', p_origin)
  );

  insert into public.lead_consents (workspace_id, lead_id, channel, purpose, granted, captured_from)
  values (v_workspace_id, v_lead_id, v_channel, 'service_response', true, 'website');

  insert into public.lead_consents (workspace_id, lead_id, channel, purpose, granted, captured_from)
  values (v_workspace_id, v_lead_id, v_channel, 'marketing', coalesce(p_marketing_consent, false), 'website');

  insert into public.lead_consents (workspace_id, lead_id, channel, purpose, granted, captured_from)
  values (v_workspace_id, v_lead_id, v_channel, 'ai_processing', coalesce(p_ai_processing_consent, false), 'website');

  return v_lead_id;
end;
$$;

revoke all on function public.create_integrated_workspace_lead(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean) from public, anon, authenticated;
grant execute on function public.create_integrated_workspace_lead(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean) to service_role;
) then
    raise exception 'INVALID_LEAD_EMAIL' using errcode = '22023';
  end if;
  if v_phone is not null and (char_length(v_phone) > 40 or v_phone !~ '^[+0-9(). -]{7,40}$') then
    raise exception 'INVALID_LEAD_PHONE' using errcode = '22023';
  end if;

  select source.id, source.workspace_id, source.rate_limit_per_minute
    into v_source_id, v_workspace_id, v_rate_limit
    from public.lead_sources as source
    join public.workspaces as workspace on workspace.id = source.workspace_id
   where source.source_key_hash = p_source_key_hash
     and source.status = 'active'
     and source.public_intake_enabled = true
     and p_origin = any(source.allowed_origins)
     and workspace.status = 'active'
   limit 1;
  if not found then
    raise exception 'INTAKE_SOURCE_UNAVAILABLE' using errcode = '42501';
  end if;

  select request.lead_id into v_lead_id
    from public.lead_intake_idempotency as request
   where request.workspace_id = v_workspace_id
     and request.idempotency_key = p_idempotency_key;
  if found then return v_lead_id; end if;

  -- Preserve compatibility with requests created before the idempotency ledger.
  select lead.id into v_lead_id
    from public.leads as lead
   where lead.workspace_id = v_workspace_id
     and lead.intake_idempotency_key = p_idempotency_key;
  if found then
    insert into public.lead_intake_idempotency (workspace_id, idempotency_key, source_id, lead_id)
    values (v_workspace_id, p_idempotency_key, v_source_id, v_lead_id)
    on conflict (workspace_id, idempotency_key) do nothing;
    return v_lead_id;
  end if;

  perform pg_advisory_xact_lock(hashtext(v_source_id::text));

  -- Recheck after acquiring the source lock to serialize concurrent retries.
  select request.lead_id into v_lead_id
    from public.lead_intake_idempotency as request
   where request.workspace_id = v_workspace_id
     and request.idempotency_key = p_idempotency_key;
  if found then return v_lead_id; end if;

  insert into public.lead_intake_rate_limits (workspace_id, source_id, bucket_start, request_count)
  values (v_workspace_id, v_source_id, v_bucket, 1)
  on conflict (workspace_id, source_id, bucket_start)
  do update set request_count = public.lead_intake_rate_limits.request_count + 1,
                updated_at = now()
  returning request_count into v_request_count;
  if v_request_count > v_rate_limit then return null; end if;

  delete from public.lead_intake_rate_limits
   where bucket_start < now() - interval '1 day';

  -- A new idempotency key for an existing contact is a new submission, not a
  -- duplicate lead. It can append affirmative consent evidence without
  -- turning an unchecked optional box into a revocation.
  select lead.id into v_lead_id
    from public.leads as lead
   where lead.workspace_id = v_workspace_id
     and lead.source_id = v_source_id
     and ((v_email is not null and lead.email = v_email)
       or (v_email is null and v_phone is not null and lead.phone = v_phone))
   order by lead.created_at desc, lead.id desc
   limit 1
   for update;

  v_channel := case when v_email is not null then 'email' else 'phone' end;

  if v_lead_id is not null then
    update public.leads
       set first_name = coalesce(nullif(btrim(coalesce(p_first_name, '')), ''), first_name),
           last_name = coalesce(nullif(btrim(coalesce(p_last_name, '')), ''), last_name),
           phone = coalesce(v_phone, phone),
           company = coalesce(nullif(btrim(coalesce(p_company, '')), ''), company),
           service_requested = coalesce(nullif(btrim(coalesce(p_service_requested, '')), ''), service_requested),
           message = coalesce(nullif(btrim(coalesce(p_message, '')), ''), message)
     where workspace_id = v_workspace_id and id = v_lead_id;

    insert into public.lead_events (workspace_id, lead_id, event_type, actor_user_id, details)
    values (
      v_workspace_id, v_lead_id, 'lead.intake_updated', null,
      jsonb_build_object(
        'source_id', v_source_id, 'origin', p_origin,
        'marketing_consent_submitted', coalesce(p_marketing_consent, false),
        'ai_processing_consent_submitted', coalesce(p_ai_processing_consent, false)
      )
    );

    insert into public.lead_consents (workspace_id, lead_id, channel, purpose, granted, captured_from)
    values (v_workspace_id, v_lead_id, v_channel, 'service_response', true, 'website');

    if p_marketing_consent is true then
      insert into public.lead_consents (workspace_id, lead_id, channel, purpose, granted, captured_from)
      values (v_workspace_id, v_lead_id, v_channel, 'marketing', true, 'website');
    end if;
    if p_ai_processing_consent is true then
      insert into public.lead_consents (workspace_id, lead_id, channel, purpose, granted, captured_from)
      values (v_workspace_id, v_lead_id, v_channel, 'ai_processing', true, 'website');
    end if;

    insert into public.lead_intake_idempotency (workspace_id, idempotency_key, source_id, lead_id)
    values (v_workspace_id, p_idempotency_key, v_source_id, v_lead_id);
    return v_lead_id;
  end if;

  insert into public.leads (
    workspace_id, source_id, first_name, last_name, email, phone, company,
    service_requested, message, status, priority, intake_idempotency_key
  )
  values (
    v_workspace_id, v_source_id,
    nullif(btrim(coalesce(p_first_name, '')), ''),
    nullif(btrim(coalesce(p_last_name, '')), ''),
    v_email, v_phone,
    nullif(btrim(coalesce(p_company, '')), ''),
    nullif(btrim(coalesce(p_service_requested, '')), ''),
    nullif(btrim(coalesce(p_message, '')), ''),
    'new', 'normal', p_idempotency_key
  )
  on conflict (workspace_id, intake_idempotency_key) do nothing
  returning id into v_lead_id;

  if v_lead_id is null then
    select lead.id into v_lead_id
      from public.leads as lead
     where lead.workspace_id = v_workspace_id
       and lead.intake_idempotency_key = p_idempotency_key;
    return v_lead_id;
  end if;

  insert into public.lead_intake_idempotency (workspace_id, idempotency_key, source_id, lead_id)
  values (v_workspace_id, p_idempotency_key, v_source_id, v_lead_id);

  insert into public.lead_events (workspace_id, lead_id, event_type, actor_user_id, details)
  values (
    v_workspace_id, v_lead_id, 'lead.created', null,
    jsonb_build_object('source_id', v_source_id, 'origin', p_origin)
  );

  insert into public.lead_consents (workspace_id, lead_id, channel, purpose, granted, captured_from)
  values (v_workspace_id, v_lead_id, v_channel, 'service_response', true, 'website');

  insert into public.lead_consents (workspace_id, lead_id, channel, purpose, granted, captured_from)
  values (v_workspace_id, v_lead_id, v_channel, 'marketing', coalesce(p_marketing_consent, false), 'website');

  insert into public.lead_consents (workspace_id, lead_id, channel, purpose, granted, captured_from)
  values (v_workspace_id, v_lead_id, v_channel, 'ai_processing', coalesce(p_ai_processing_consent, false), 'website');

  return v_lead_id;
end;
$$;

revoke all on function public.create_integrated_workspace_lead(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean) from public, anon, authenticated;
grant execute on function public.create_integrated_workspace_lead(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean) to service_role;
