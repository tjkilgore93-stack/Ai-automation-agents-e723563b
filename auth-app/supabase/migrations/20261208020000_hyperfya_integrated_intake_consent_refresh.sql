-- Preserve one website CRM lead per source/contact while appending explicit
-- consent changes as immutable evidence instead of creating duplicate leads.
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
  p_ai_processing_consent boolean default false,
  p_marketing_consent_revoked boolean default false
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
  v_existing_consent boolean;
  v_consent_changed boolean := false;
  v_updated_purposes text[] := '{}'::text[];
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
  if p_marketing_consent is true and p_marketing_consent_revoked is true then
    raise exception 'INVALID_MARKETING_CONSENT_OPERATION' using errcode = '22023';
  end if;
  if v_email is null and v_phone is null then
    raise exception 'LEAD_CONTACT_REQUIRED' using errcode = '22023';
  end if;
  if v_email is not null and (char_length(v_email) > 320 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') then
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

  -- Serialize requests from this source before checking both the request key
  -- and the existing-contact key. This prevents concurrent consent refreshes
  -- from racing into two separate lead inserts.
  perform pg_advisory_xact_lock(hashtext(v_source_id::text));

  select lead.id into v_lead_id
    from public.leads as lead
   where lead.workspace_id = v_workspace_id
     and lead.intake_idempotency_key = p_idempotency_key;

  if found then
    return v_lead_id;
  end if;

  -- The public funnel maintains one record per email address. A later form
  -- submission can carry a newly granted consent with a new idempotency key;
  -- reuse that source-owned lead and append only actual consent changes.
  select lead.id into v_lead_id
    from public.leads as lead
   where lead.workspace_id = v_workspace_id
     and lead.source_id = v_source_id
     and (
       (v_email is not null and lead.email = v_email)
       or (v_email is null and v_phone is not null and lead.phone = v_phone)
     )
   order by lead.created_at desc, lead.id
   limit 1;

  if found then
    v_channel := case when v_email is not null then 'email' else 'phone' end;

    select consent.granted into v_existing_consent
      from public.lead_consents as consent
     where consent.workspace_id = v_workspace_id
       and consent.lead_id = v_lead_id
       and consent.purpose = 'service_response'
     order by consent.captured_at desc, consent.id desc
     limit 1;
    if not found or v_existing_consent is distinct from true then
      insert into public.lead_consents (
        workspace_id, lead_id, channel, purpose, granted, captured_from, captured_at
      ) values (v_workspace_id, v_lead_id, v_channel, 'service_response', true, 'website', clock_timestamp());
      v_consent_changed := true;
      v_updated_purposes := array_append(v_updated_purposes, 'service_response');
    end if;

    select consent.granted into v_existing_consent
      from public.lead_consents as consent
     where consent.workspace_id = v_workspace_id
       and consent.lead_id = v_lead_id
       and consent.purpose = 'marketing'
       and consent.channel = v_channel
     order by consent.captured_at desc, consent.id desc
     limit 1;
    if p_marketing_consent is true and (not found or v_existing_consent is distinct from true) then
      insert into public.lead_consents (
        workspace_id, lead_id, channel, purpose, granted, captured_from, captured_at
      ) values (v_workspace_id, v_lead_id, v_channel, 'marketing', true, 'website', clock_timestamp());
      v_consent_changed := true;
      v_updated_purposes := array_append(v_updated_purposes, 'marketing');
    elsif p_marketing_consent_revoked is true and (not found or v_existing_consent is distinct from false) then
      insert into public.lead_consents (
        workspace_id, lead_id, channel, purpose, granted, captured_from, captured_at
      ) values (v_workspace_id, v_lead_id, v_channel, 'marketing', false, 'website', clock_timestamp());
      v_consent_changed := true;
      v_updated_purposes := array_append(v_updated_purposes, 'marketing');
    end if;

    select consent.granted into v_existing_consent
      from public.lead_consents as consent
     where consent.workspace_id = v_workspace_id
       and consent.lead_id = v_lead_id
       and consent.purpose = 'ai_processing'
     order by consent.captured_at desc, consent.id desc
     limit 1;
    if p_ai_processing_consent is true and (not found or v_existing_consent is distinct from true) then
      insert into public.lead_consents (
        workspace_id, lead_id, channel, purpose, granted, captured_from, captured_at
      ) values (v_workspace_id, v_lead_id, v_channel, 'ai_processing', true, 'website', clock_timestamp());
      v_consent_changed := true;
      v_updated_purposes := array_append(v_updated_purposes, 'ai_processing');
    end if;

    if v_consent_changed then
      insert into public.lead_events (workspace_id, lead_id, event_type, actor_user_id, details)
      values (
        v_workspace_id, v_lead_id, 'lead.consent_updated', null,
        jsonb_build_object(
          'source_id', v_source_id,
          'origin', p_origin,
          'updated_purposes', to_jsonb(v_updated_purposes)
        )
      );
    end if;

    return v_lead_id;
  end if;
  insert into public.lead_intake_rate_limits (workspace_id, source_id, bucket_start, request_count)
  values (v_workspace_id, v_source_id, v_bucket, 1)
  on conflict (workspace_id, source_id, bucket_start)
  do update set request_count = public.lead_intake_rate_limits.request_count + 1,
                updated_at = now()
  returning request_count into v_request_count;

  if v_request_count > v_rate_limit then
    return null;
  end if;

  delete from public.lead_intake_rate_limits
   where bucket_start < now() - interval '1 day';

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

  insert into public.lead_events (workspace_id, lead_id, event_type, actor_user_id, details)
  values (
    v_workspace_id, v_lead_id, 'lead.created', null,
    jsonb_build_object('source_id', v_source_id, 'origin', p_origin)
  );

  v_channel := case when v_email is not null then 'email' else 'phone' end;
  insert into public.lead_consents (
    workspace_id, lead_id, channel, purpose, granted, captured_from
  )
  values (v_workspace_id, v_lead_id, v_channel, 'service_response', true, 'website');

  insert into public.lead_consents (
    workspace_id, lead_id, channel, purpose, granted, captured_from
  )
  values (v_workspace_id, v_lead_id, v_channel, 'marketing', coalesce(p_marketing_consent, false), 'website');

  insert into public.lead_consents (
    workspace_id, lead_id, channel, purpose, granted, captured_from
  )
  values (v_workspace_id, v_lead_id, v_channel, 'ai_processing', coalesce(p_ai_processing_consent, false), 'website');

  return v_lead_id;
end;
$$;

revoke all on function public.create_integrated_workspace_lead(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean,boolean) from public, anon, authenticated;
grant execute on function public.create_integrated_workspace_lead(text,text,text,text,text,text,text,text,text,text,boolean,boolean,boolean,boolean) to service_role;
