-- Serialize the final AI-provider dispatch authorization with consent writes.
-- A revocation committed before this transition blocks dispatch. Once the run
-- reaches dispatching, the external request is considered in flight; a later
-- revocation cannot retract data already authorized for transmission.
alter table public.lead_ai_processing_runs
  drop constraint if exists lead_ai_processing_runs_status_check;
alter table public.lead_ai_processing_runs
  add constraint lead_ai_processing_runs_status_check
  check (status in ('started', 'dispatching', 'completed', 'revoked_during_processing', 'failed'));

create or replace function private.lock_ai_processing_consent_subject()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.purpose = 'ai_processing' then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        new.workspace_id::text || ':' || new.lead_id::text || ':ai_processing',
        0
      )
    );
  end if;
  return new;
end;
$$;
revoke all on function private.lock_ai_processing_consent_subject() from public, anon, authenticated;

create trigger lead_consents_lock_ai_processing_subject
before insert on public.lead_consents
for each row execute function private.lock_ai_processing_consent_subject();

create or replace function public.begin_lead_ai_provider_dispatch(
  p_workspace_id uuid,
  p_lead_id uuid,
  p_job_id uuid,
  p_attempt_number integer,
  p_processing_run_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_consent_id uuid;
  v_channel text;
  v_granted boolean;
  v_run record;
  v_job_running boolean;
begin
  if p_attempt_number is null or p_attempt_number < 1 or p_attempt_number > 10
     or p_processing_run_id is null then
    raise exception 'AI_PROVIDER_DISPATCH_INVALID' using errcode = '22023';
  end if;

  -- The BEFORE INSERT consent trigger takes this same transaction-scoped lock.
  -- This makes the final consent decision serializable against new grants/revocations.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_workspace_id::text || ':' || p_lead_id::text || ':ai_processing',
      0
    )
  );

  select job.status = 'running' and job.attempts = p_attempt_number
    into v_job_running
    from public.automation_jobs as job
   where job.workspace_id = p_workspace_id
     and job.id = p_job_id
     and job.lead_id = p_lead_id
     and job.job_type = 'qualification_summary'
   for update;
  if coalesce(v_job_running, false) is not true then
    raise exception 'AI_PROCESSING_JOB_NOT_CLAIMED' using errcode = '42501';
  end if;

  select consent.id, consent.channel, consent.granted
    into v_consent_id, v_channel, v_granted
    from public.lead_consents as consent
   where consent.workspace_id = p_workspace_id
     and consent.lead_id = p_lead_id
     and consent.purpose = 'ai_processing'
   order by consent.captured_at desc, consent.id desc
   limit 1;

  select run.*
    into v_run
    from public.lead_ai_processing_runs as run
   where run.workspace_id = p_workspace_id
     and run.lead_id = p_lead_id
     and run.job_id = p_job_id
     and run.attempt_number = p_attempt_number
     and run.id = p_processing_run_id
   for update;

  if not found then
    raise exception 'AI_PROCESSING_RUN_NOT_FOUND' using errcode = '42501';
  end if;

  if coalesce(v_granted, false) is not true
     or v_channel not in ('email', 'phone', 'sms')
     or v_consent_id is distinct from v_run.consent_id then
    raise exception 'AI_PROCESSING_CONSENT_REQUIRED' using errcode = '42501';
  end if;

  if v_run.status = 'started' then
    update public.lead_ai_processing_runs
       set status = 'dispatching'
     where workspace_id = p_workspace_id
       and id = p_processing_run_id
       and status = 'started';
  elsif v_run.status <> 'dispatching' then
    raise exception 'AI_PROCESSING_ATTEMPT_ALREADY_FINISHED' using errcode = '42501';
  end if;

  return true;
end;
$$;

revoke all on function public.begin_lead_ai_provider_dispatch(uuid,uuid,uuid,integer,uuid) from public, anon, authenticated;
grant execute on function public.begin_lead_ai_provider_dispatch(uuid,uuid,uuid,integer,uuid) to service_role;
