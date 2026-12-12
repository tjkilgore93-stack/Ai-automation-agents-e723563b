-- Idempotent, per-job AI usage reservations allow the worker to release quota
-- when consent or authorization rejects a job before provider dispatch.
create table if not exists public.lead_ai_usage_reservations (
  workspace_id uuid not null,
  job_id uuid not null,
  attempt_number integer not null check (attempt_number between 1 and 10),
  usage_date date not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, job_id, attempt_number),
  foreign key (workspace_id, job_id)
    references public.automation_jobs(workspace_id, id) on delete cascade
);

alter table public.lead_ai_usage_reservations enable row level security;
revoke all on table public.lead_ai_usage_reservations from public, anon, authenticated, service_role;

create or replace function public.claim_lead_ai_usage_slot_for_job(
  p_workspace_id uuid,
  p_job_id uuid,
  p_attempt_number integer,
  p_daily_limit integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_usage_date date := (now() at time zone 'UTC')::date;
  v_reserved_date date;
  v_claimed boolean := false;
begin
  if p_daily_limit is null or p_daily_limit < 1 or p_daily_limit > 1000
     or p_attempt_number is null or p_attempt_number < 1 or p_attempt_number > 10 then
    raise exception 'AI_DAILY_LIMIT_INVALID' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.automation_jobs as job
     where job.workspace_id = p_workspace_id
       and job.id = p_job_id
       and job.job_type = 'qualification_summary'
       and job.status = 'running'
       and job.attempts = p_attempt_number
  ) then
    raise exception 'AI_USAGE_JOB_NOT_CLAIMED' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(p_workspace_id::text, 0)
  );

  select reservation.usage_date into v_reserved_date
    from public.lead_ai_usage_reservations as reservation
   where reservation.workspace_id = p_workspace_id
     and reservation.job_id = p_job_id
     and reservation.attempt_number = p_attempt_number
   for update;

  if found then
    if v_reserved_date = v_usage_date then
      return true;
    end if;

    delete from public.lead_ai_usage_reservations
     where workspace_id = p_workspace_id
       and job_id = p_job_id
       and attempt_number = p_attempt_number;

    update public.lead_ai_usage_daily
       set usage_count = greatest(usage_count - 1, 0),
           updated_at = now()
     where workspace_id = p_workspace_id
       and usage_date = v_reserved_date;
  end if;

  insert into public.lead_ai_usage_daily as usage (
    workspace_id, usage_date, usage_count
  )
  values (p_workspace_id, v_usage_date, 1)
  on conflict (workspace_id, usage_date)
  do update set
    usage_count = usage.usage_count + 1,
    updated_at = now()
  where usage.usage_count < p_daily_limit
  returning true into v_claimed;

  if not coalesce(v_claimed, false) then
    return false;
  end if;

  insert into public.lead_ai_usage_reservations (
    workspace_id, job_id, attempt_number, usage_date
  )
  values (p_workspace_id, p_job_id, p_attempt_number, v_usage_date);

  return true;
end;
$$;

revoke all on function public.claim_lead_ai_usage_slot_for_job(uuid,uuid,integer,integer)
  from public, anon, authenticated;
grant execute on function public.claim_lead_ai_usage_slot_for_job(uuid,uuid,integer,integer)
  to service_role;

create or replace function public.release_lead_ai_usage_slot_for_job(
  p_workspace_id uuid,
  p_job_id uuid,
  p_attempt_number integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_usage_date date;
begin
  -- Serialize releases with claims for this workspace to prevent a concurrent
  -- retry from observing a reservation while its usage count is being refunded.
  perform pg_advisory_xact_lock(hashtextextended(p_workspace_id::text, 0));

  delete from public.lead_ai_usage_reservations
   where workspace_id = p_workspace_id
     and job_id = p_job_id
     and attempt_number = p_attempt_number
  returning usage_date into v_usage_date;

  if v_usage_date is null then
    return false;
  end if;

  update public.lead_ai_usage_daily
     set usage_count = greatest(usage_count - 1, 0),
         updated_at = now()
   where workspace_id = p_workspace_id
     and usage_date = v_usage_date;

  return true;
end;
$$;

revoke all on function public.release_lead_ai_usage_slot_for_job(uuid,uuid,integer)
  from public, anon, authenticated;
grant execute on function public.release_lead_ai_usage_slot_for_job(uuid,uuid,integer)
  to service_role;

-- A consent-revocation trigger must leave a fully terminal processing record.
create or replace function private.mark_ai_processing_revoked()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.purpose = 'ai_processing' and new.granted = false then
    update public.lead_ai_processing_runs as run
       set status = 'revoked_during_processing',
           completed_at = coalesce(run.completed_at, now())
     where run.workspace_id = new.workspace_id
       and run.lead_id = new.lead_id
       and run.status = 'started';
  end if;
  return new;
end;
$$;
revoke all on function private.mark_ai_processing_revoked() from public, anon, authenticated;
