-- Human approval gates every customer message. Approval atomically queues a
-- provider delivery job; rejection permanently cancels the draft.

create or replace function public.approve_workspace_message_delivery(
  p_workspace_id uuid,
  p_delivery_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_delivery public.message_deliveries%rowtype;
  v_consent boolean;
begin
  if (select auth.uid()) is null then
    raise exception 'AUTHENTICATION_REQUIRED' using errcode = '42501';
  end if;
  if not private.is_active_workspace_owner(p_workspace_id) then
    raise exception 'WORKSPACE_OWNER_REQUIRED' using errcode = '42501';
  end if;

  select delivery.* into v_delivery
    from public.message_deliveries as delivery
   where delivery.workspace_id = p_workspace_id
     and delivery.id = p_delivery_id
   for update;

  if not found then
    raise exception 'MESSAGE_DELIVERY_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_delivery.status in ('approved', 'sending', 'sent') then
    return v_delivery.id;
  end if;
  if v_delivery.status <> 'pending_approval' then
    raise exception 'MESSAGE_DELIVERY_NOT_APPROVABLE' using errcode = '22023';
  end if;

  select consent.granted into v_consent
    from public.lead_consents as consent
   where consent.workspace_id = p_workspace_id
     and consent.lead_id = v_delivery.lead_id
     and consent.channel = v_delivery.channel
     and consent.purpose = v_delivery.purpose
   order by consent.captured_at desc
   limit 1;

  if coalesce(v_consent, false) is not true then
    raise exception 'CONSENT_REQUIRED' using errcode = '42501';
  end if;

  update public.message_deliveries
     set status = 'approved',
         approved_by = (select auth.uid()),
         approved_at = now(),
         failure_reason = null
   where workspace_id = p_workspace_id
     and id = p_delivery_id;

  insert into public.automation_jobs (
    workspace_id, lead_id, job_type, status, idempotency_key, payload
  )
  values (
    p_workspace_id, v_delivery.lead_id, 'send_approved_message', 'pending',
    'message.approved:' || v_delivery.id::text,
    jsonb_build_object(
      'delivery_id', v_delivery.id,
      'channel', v_delivery.channel,
      'purpose', v_delivery.purpose
    )
  )
  on conflict (workspace_id, idempotency_key) do nothing;

  return v_delivery.id;
end;
$$;
revoke all on function public.approve_workspace_message_delivery(uuid,uuid) from public, anon;
grant execute on function public.approve_workspace_message_delivery(uuid,uuid) to authenticated;

create or replace function public.reject_workspace_message_delivery(
  p_workspace_id uuid,
  p_delivery_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  if (select auth.uid()) is null then
    raise exception 'AUTHENTICATION_REQUIRED' using errcode = '42501';
  end if;
  if not private.is_active_workspace_owner(p_workspace_id) then
    raise exception 'WORKSPACE_OWNER_REQUIRED' using errcode = '42501';
  end if;

  select delivery.status into v_status
    from public.message_deliveries as delivery
   where delivery.workspace_id = p_workspace_id
     and delivery.id = p_delivery_id
   for update;

  if not found then
    raise exception 'MESSAGE_DELIVERY_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_status = 'cancelled' then
    return p_delivery_id;
  end if;
  if v_status <> 'pending_approval' then
    raise exception 'MESSAGE_DELIVERY_NOT_REJECTABLE' using errcode = '22023';
  end if;

  update public.message_deliveries
     set status = 'cancelled', failure_reason = 'REJECTED_BY_WORKSPACE_OWNER'
   where workspace_id = p_workspace_id
     and id = p_delivery_id;

  return p_delivery_id;
end;
$$;
revoke all on function public.reject_workspace_message_delivery(uuid,uuid) from public, anon;
grant execute on function public.reject_workspace_message_delivery(uuid,uuid) to authenticated;

create or replace function private.mark_message_delivery_failed_from_job()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_delivery_id uuid;
begin
  if new.job_type = 'send_approved_message'
     and new.status = 'failed'
     and old.status is distinct from new.status then
    v_delivery_id := nullif(new.payload->>'delivery_id', '')::uuid;
    if v_delivery_id is not null then
      update public.message_deliveries
         set status = 'failed',
             failure_reason = coalesce(new.last_error, 'AUTOMATION_JOB_FAILED')
       where workspace_id = new.workspace_id
         and id = v_delivery_id
         and status in ('approved', 'sending');
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.mark_message_delivery_failed_from_job() from public, anon, authenticated;

create trigger automation_jobs_mark_message_delivery_failed
after update of status on public.automation_jobs
for each row
when (new.status = 'failed' and old.status is distinct from new.status and new.job_type = 'send_approved_message')
execute function private.mark_message_delivery_failed_from_job();
