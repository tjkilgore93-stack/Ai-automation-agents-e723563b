-- Job-scoped AI usage reservations make quota claims idempotent per worker attempt.
-- A reservation is released only when no provider request was dispatched.

create table if not exists public.lead_ai_usage_reservations (
  workspace_id uuid not null,
  job_id uuid not null,
  attempt_number integer not null check (attempt_number between 1 and 10),
  usage_date date not null,
  status text not null default 'reserved' check (status in ('reserved', 'released')),
  created_at timestamptz not null default pg_catalog.now(),
  released_at timestamptz,
  primary key (workspace_id, job_id, attempt_number),
  foreign key (workspace_id, job_id)
    references public.automation_jobs(workspace_id, id) on delete cascade,
  check ((status = 'reserved' and released_at is null)
      or (status = 'released' and released_at is not null))
);

alter table public.lead_ai_usage_reservations enable row level security;
revoke all on table public.lead_ai_usage_reservations from public, anon, authenticated, service_role;
grant select, insert, update on table public.lead_ai_usage_reservations to service_role;

create index if not exists lead_ai_usage_reservations_workspace_date_idx
  on public.lead_ai_usage_reservations (workspace_id, usage_date, status);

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
  v_existing_status text;
  v_usage_date date := (pg_catalog.now() at time zone 'UTC')::date;
  v_claimed boolean := false;
begin
  if p_workspace_id is null or p_job_id is null
     or p_attempt_number is null or p_attempt_number < 1 or p_attempt_number > 10
     or p_daily_limit is null or p_daily_limit < 1 or p_daily_limit > 1000 then
    raise exception 'AI_USAGE_RESERVATION_INVALID' using errcode = '22023';
  end if;

  -- Serialize duplicate calls for the same tenant/job/attempt without
  -- blocking unrelated jobs or workspaces.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_workspace_id::text || ':' || p_job_id::text || ':' || p_attempt_number::text,
      0
    )
  );

  perform 1
    from public.automation_jobs as job
   where job.workspace_id = p_workspace_id
     and job.id = p_job_id
     and job.job_type = 'qualification_summary'
     and job.status = 'running'
     and job.attempts = p_attempt_number
   for update;
  if not found then
    raise exception 'AI_USAGE_JOB_NOT_CLAIMED' using errcode = '42501';
  end if;

  select reservation.status into v_existing_status
    from public.lead_ai_usage_reservations as reservation
   where reservation.workspace_id = p_workspace_id
     and reservation.job_id = p_job_id
     and reservation.attempt_number = p_attempt_number
   for update;

  if found then
    return v_existing_status = 'reserved';
  end if;

  insert into public.lead_ai_usage_daily as usage (
    workspace_id, usage_date, usage_count
  )
  values (p_workspace_id, v_usage_date, 1)
  on conflict (workspace_id, usage_date)
  do update set
    usage_count = usage.usage_count + 1,
    updated_at = pg_catalog.now()
  where usage.usage_count < p_daily_limit
  returning true into v_claimed;

  if coalesce(v_claimed, false) is not true then
    return false;
  end if;

  insert into public.lead_ai_usage_reservations (
    workspace_id, job_id, attempt_number, usage_date, status
  )
  values (p_workspace_id, p_job_id, p_attempt_number, v_usage_date, 'reserved');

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
  if p_workspace_id is null or p_job_id is null
     or p_attempt_number is null or p_attempt_number < 1 or p_attempt_number > 10 then
    raise exception 'AI_USAGE_RESERVATION_INVALID' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_workspace_id::text || ':' || p_job_id::text || ':' || p_attempt_number::text,
      0
    )
  );

  update public.lead_ai_usage_reservations
     set status = 'released',
         released_at = pg_catalog.now()
   where workspace_id = p_workspace_id
     and job_id = p_job_id
     and attempt_number = p_attempt_number
     and status = 'reserved'
  returning usage_date into v_usage_date;

  if not found then
    return false;
  end if;

  update public.lead_ai_usage_daily
     set usage_count = pg_catalog.greatest(usage_count - 1, 0),
         updated_at = pg_catalog.now()
   where workspace_id = p_workspace_id
     and usage_date = v_usage_date;

  return true;
end;
$$;

revoke all on function public.release_lead_ai_usage_slot_for_job(uuid,uuid,integer)
  from public, anon, authenticated;
grant execute on function public.release_lead_ai_usage_slot_for_job(uuid,uuid,integer)
  to service_role;
