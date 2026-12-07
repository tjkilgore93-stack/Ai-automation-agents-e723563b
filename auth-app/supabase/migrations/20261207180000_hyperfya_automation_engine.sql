-- Tenant-scoped automation queue and approval-gated message drafts.
-- Workflows and templates start disabled/draft. No outbound message is sent by this migration.

create or replace function private.is_active_workspace_owner(p_workspace_id uuid)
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
       and membership.role = 'owner'
       and membership.status = 'active'
       and workspace.status = 'active'
  );
$$;
revoke all on function private.is_active_workspace_owner(uuid) from public, anon;
grant execute on function private.is_active_workspace_owner(uuid) to authenticated;

create table if not exists public.automation_workflows (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  trigger_event text not null check (trigger_event in ('lead.created', 'lead.status_changed', 'lead.note_added', 'lead.reply_received', 'lead.consent_changed')),
  job_type text not null check (job_type in ('response_draft', 'followup_draft', 'qualification_summary')),
  enabled boolean not null default false,
  config jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, name)
);

create table if not exists public.automation_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id uuid not null,
  workflow_id uuid,
  job_type text not null check (job_type in ('response_draft', 'followup_draft', 'qualification_summary', 'send_approved_message')),
  status text not null default 'pending' check (status in ('pending', 'running', 'completed', 'failed', 'cancelled')),
  scheduled_at timestamptz not null default now(),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 5 check (max_attempts between 1 and 10),
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 200),
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  lease_expires_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (workspace_id, id),
  unique (workspace_id, idempotency_key),
  foreign key (workspace_id, lead_id) references public.leads(workspace_id, id) on delete cascade,
  foreign key (workspace_id, workflow_id) references public.automation_workflows(workspace_id, id) on delete set null (workflow_id)
);

create table if not exists public.automation_executions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  job_id uuid not null,
  attempt_number integer not null check (attempt_number > 0),
  status text not null check (status in ('started', 'succeeded', 'failed', 'cancelled')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  error_code text,
  result jsonb not null default '{}'::jsonb check (jsonb_typeof(result) = 'object'),
  unique (workspace_id, id),
  unique (workspace_id, job_id, attempt_number),
  foreign key (workspace_id, job_id) references public.automation_jobs(workspace_id, id) on delete cascade
);

create table if not exists public.message_templates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  channel text not null check (channel in ('email', 'sms')),
  purpose text not null check (purpose in ('service_response', 'marketing', 'appointment_updates')),
  subject text,
  body text not null check (char_length(btrim(body)) between 1 and 10000),
  status text not null default 'draft' check (status in ('draft', 'active', 'archived')),
  requires_approval boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, name, channel, purpose)
);

create table if not exists public.message_deliveries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id uuid not null,
  job_id uuid,
  channel text not null check (channel in ('email', 'sms')),
  purpose text not null check (purpose in ('service_response', 'marketing', 'appointment_updates')),
  recipient text not null check (char_length(btrim(recipient)) between 3 and 320),
  subject text,
  body text not null check (char_length(btrim(body)) between 1 and 10000),
  status text not null default 'pending_approval'
    check (status in ('pending_approval', 'approved', 'sending', 'sent', 'failed', 'cancelled')),
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 200),
  provider text,
  provider_message_id text,
  created_by uuid references auth.users(id) on delete set null,
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  sent_at timestamptz,
  failure_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, idempotency_key),
  foreign key (workspace_id, lead_id) references public.leads(workspace_id, id) on delete cascade,
  foreign key (workspace_id, job_id) references public.automation_jobs(workspace_id, id) on delete set null (job_id)
);

create index if not exists automation_workflows_workspace_enabled_idx
  on public.automation_workflows (workspace_id, enabled, trigger_event);
create index if not exists automation_jobs_due_idx
  on public.automation_jobs (status, scheduled_at, lease_expires_at)
  where status in ('pending', 'running');
create index if not exists automation_jobs_workspace_lead_idx
  on public.automation_jobs (workspace_id, lead_id, created_at desc);
create index if not exists automation_executions_workspace_job_idx
  on public.automation_executions (workspace_id, job_id, attempt_number desc);
create index if not exists message_templates_workspace_status_idx
  on public.message_templates (workspace_id, status, channel, purpose);
create index if not exists message_deliveries_workspace_status_idx
  on public.message_deliveries (workspace_id, status, created_at desc);

alter table public.automation_workflows enable row level security;
alter table public.automation_jobs enable row level security;
alter table public.automation_executions enable row level security;
alter table public.message_templates enable row level security;
alter table public.message_deliveries enable row level security;

revoke all on table public.automation_workflows, public.automation_jobs, public.automation_executions,
  public.message_templates, public.message_deliveries from public, anon, authenticated, service_role;

grant select on table public.automation_workflows to authenticated;
grant insert, update on table public.automation_workflows to authenticated;
grant select on table public.automation_jobs, public.automation_executions, public.message_templates,
  public.message_deliveries to authenticated;
grant insert, update on table public.message_templates to authenticated;

grant select, insert, update on table public.automation_workflows, public.automation_jobs,
  public.automation_executions, public.message_templates, public.message_deliveries to service_role;

create policy automation_workflows_operator_read on public.automation_workflows
  for select to authenticated using ((select private.is_active_workspace_operator(workspace_id)));
create policy automation_workflows_owner_insert on public.automation_workflows
  for insert to authenticated with check ((select private.is_active_workspace_owner(workspace_id)));
create policy automation_workflows_owner_update on public.automation_workflows
  for update to authenticated
  using ((select private.is_active_workspace_owner(workspace_id)))
  with check ((select private.is_active_workspace_owner(workspace_id)));

create policy automation_jobs_operator_read on public.automation_jobs
  for select to authenticated using ((select private.is_active_workspace_operator(workspace_id)));
create policy automation_executions_operator_read on public.automation_executions
  for select to authenticated using ((select private.is_active_workspace_operator(workspace_id)));

create policy message_templates_operator_read on public.message_templates
  for select to authenticated using ((select private.is_active_workspace_operator(workspace_id)));
create policy message_templates_owner_insert on public.message_templates
  for insert to authenticated with check ((select private.is_active_workspace_owner(workspace_id)));
create policy message_templates_owner_update on public.message_templates
  for update to authenticated
  using ((select private.is_active_workspace_owner(workspace_id)))
  with check ((select private.is_active_workspace_owner(workspace_id)));

create policy message_deliveries_operator_read on public.message_deliveries
  for select to authenticated using ((select private.is_active_workspace_operator(workspace_id)));

create or replace function public.set_automation_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $
begin
  new.updated_at = clock_timestamp();
  return new;
end;
$;
revoke all on function public.set_automation_updated_at() from public, anon, authenticated;

create trigger automation_workflows_set_updated_at before update on public.automation_workflows
for each row execute function public.set_automation_updated_at();
create trigger automation_jobs_set_updated_at before update on public.automation_jobs
for each row execute function public.set_automation_updated_at();
create trigger message_templates_set_updated_at before update on public.message_templates
for each row execute function public.set_automation_updated_at();
create trigger message_deliveries_set_updated_at before update on public.message_deliveries
for each row execute function public.set_automation_updated_at();

create or replace function private.seed_workspace_automation_defaults()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.automation_workflows (workspace_id, name, trigger_event, job_type, enabled, config)
  values
    (new.id, 'Immediate lead response draft', 'lead.created', 'response_draft', false,
      jsonb_build_object('requires_approval', true, 'delay_seconds', 0, 'template_name', 'Default lead response')),
    (new.id, '24-hour follow-up draft', 'lead.created', 'followup_draft', false,
      jsonb_build_object('requires_approval', true, 'delay_seconds', 86400, 'template_name', 'Default follow-up'))
  on conflict (workspace_id, name) do nothing;

  insert into public.message_templates (workspace_id, name, channel, purpose, subject, body, status, requires_approval)
  values
    (
      new.id, 'Default lead response', 'email', 'service_response',
      'We received your request',
      'Hi {{first_name}}, thank you for contacting {{business_name}}. We received your inquiry about {{service_requested}}. A member of our team will review it and follow up shortly.',
      'draft', true
    ),
    (
      new.id, 'Default follow-up', 'email', 'service_response',
      'Following up on your request',
      'Hi {{first_name}}, we are following up on your {{service_requested}} inquiry with {{business_name}}. Reply to this email if you would like us to arrange the next step.',
      'draft', true
    )
  on conflict (workspace_id, name, channel, purpose) do nothing;
  return new;
end;
$$;
revoke all on function private.seed_workspace_automation_defaults() from public, anon, authenticated;

create trigger workspaces_seed_automation_defaults
after insert on public.workspaces
for each row execute function private.seed_workspace_automation_defaults();

insert into public.automation_workflows (workspace_id, name, trigger_event, job_type, enabled, config)
select workspace.id, workflow.name, 'lead.created', workflow.job_type, false, workflow.config
from public.workspaces as workspace
cross join (values
  ('Immediate lead response draft', 'response_draft', jsonb_build_object('requires_approval', true, 'delay_seconds', 0, 'template_name', 'Default lead response')),
  ('24-hour follow-up draft', 'followup_draft', jsonb_build_object('requires_approval', true, 'delay_seconds', 86400, 'template_name', 'Default follow-up'))
) as workflow(name, job_type, config)
where workspace.status = 'active'
on conflict (workspace_id, name) do nothing;

insert into public.message_templates (workspace_id, name, channel, purpose, subject, body, status, requires_approval)
select workspace.id, template.name, 'email', 'service_response', template.subject, template.body, 'draft', true
from public.workspaces as workspace
cross join (values
  ('Default lead response', 'We received your request', 'Hi {{first_name}}, thank you for contacting {{business_name}}. We received your inquiry about {{service_requested}}. A member of our team will review it and follow up shortly.'),
  ('Default follow-up', 'Following up on your request', 'Hi {{first_name}}, we are following up on your {{service_requested}} inquiry with {{business_name}}. Reply to this email if you would like us to arrange the next step.')
) as template(name, subject, body)
where workspace.status = 'active'
on conflict (workspace_id, name, channel, purpose) do nothing;

create or replace function private.enqueue_lead_automation_jobs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  workflow_row record;
  v_delay_seconds integer;
begin
  for workflow_row in
    select workflow.id, workflow.job_type, workflow.config
      from public.automation_workflows as workflow
     where workflow.workspace_id = new.workspace_id
       and workflow.enabled = true
       and workflow.trigger_event = 'lead.created'
  loop
    v_delay_seconds := case
      when coalesce(workflow_row.config->>'delay_seconds', '') ~ '^[0-9]{1,7}
$$;
revoke all on function private.enqueue_lead_automation_jobs() from public, anon, authenticated;

create trigger leads_enqueue_automation_jobs
after insert on public.leads
for each row execute function private.enqueue_lead_automation_jobs();

create or replace function private.cancel_followups_on_lead_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status in ('contacted', 'qualified', 'booked', 'won', 'lost', 'disqualified') and new.status is distinct from old.status then
    with cancelled_jobs as (
      update public.automation_jobs
         set status = 'cancelled', lease_expires_at = null, completed_at = now(),
             last_error = 'LEAD_STATUS_CHANGED_FOLLOWUP_CANCELLED'
       where workspace_id = new.workspace_id
         and lead_id = new.id
         and job_type in ('followup_draft', 'send_approved_message')
         and status in ('pending', 'running')
      returning workspace_id, id, attempts
    )
    update public.automation_executions as execution
       set status = 'cancelled', finished_at = now(), error_code = 'LEAD_STATUS_TERMINATED_FOLLOWUP'
      from cancelled_jobs
     where execution.workspace_id = cancelled_jobs.workspace_id
       and execution.job_id = cancelled_jobs.id
       and execution.attempt_number = cancelled_jobs.attempts
       and execution.status = 'started';

    update public.message_deliveries as delivery
       set status = 'cancelled', failure_reason = 'LEAD_STATUS_TERMINATED_FOLLOWUP'
      from public.automation_jobs as job
     where job.workspace_id = new.workspace_id
       and job.lead_id = new.id
       and job.job_type = 'send_approved_message'
       and job.status = 'cancelled'
       and delivery.workspace_id = job.workspace_id
       and delivery.id = nullif(job.payload->>'delivery_id', '')::uuid
       and delivery.status in ('approved', 'sending');
  end if;
  return new;
end;
$;
revoke all on function private.cancel_followups_on_lead_status() from public, anon, authenticated;

create trigger leads_cancel_followups_on_status
after update of status on public.leads
for each row execute function private.cancel_followups_on_lead_status();

create or replace function private.cancel_jobs_on_consent_revocation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.granted = false then
    with cancelled_jobs as (
      update public.automation_jobs
         set status = 'cancelled', lease_expires_at = null, completed_at = now(),
             last_error = 'CONSENT_REVOKED'
       where workspace_id = new.workspace_id
         and lead_id = new.lead_id
         and payload->>'purpose' = new.purpose
         and (new.purpose = 'ai_processing' or payload->>'channel' = new.channel)
         and status in ('pending', 'running')
      returning workspace_id, id, attempts
    )
    update public.automation_executions as execution
       set status = 'cancelled', finished_at = now(), error_code = 'CONSENT_REVOKED'
      from cancelled_jobs
     where execution.workspace_id = cancelled_jobs.workspace_id
       and execution.job_id = cancelled_jobs.id
       and execution.attempt_number = cancelled_jobs.attempts
       and execution.status = 'started';

    update public.message_deliveries
       set status = 'cancelled', failure_reason = 'CONSENT_REVOKED'
     where workspace_id = new.workspace_id
       and lead_id = new.lead_id
       and channel = new.channel
       and purpose = new.purpose
       and status in ('pending_approval', 'approved', 'sending');
  end if;
  return new;
end;
$$;
revoke all on function private.cancel_jobs_on_consent_revocation() from public, anon, authenticated;

create trigger lead_consents_cancel_jobs
after insert on public.lead_consents
for each row execute function private.cancel_jobs_on_consent_revocation();

create or replace function public.claim_automation_jobs(p_limit integer default 10)
returns setof public.automation_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_limit is null or p_limit < 1 or p_limit > 25 then
    raise exception 'INVALID_CLAIM_LIMIT' using errcode = '22023';
  end if;

  with expired_jobs as (
    update public.automation_jobs
       set status = 'failed', lease_expires_at = null,
           last_error = 'MAX_ATTEMPTS_EXCEEDED', completed_at = now()
     where status = 'running'
       and lease_expires_at < now()
       and attempts >= max_attempts
    returning workspace_id, id, attempts
  )
  update public.automation_executions as execution
     set status = 'failed', finished_at = now(), error_code = 'MAX_ATTEMPTS_EXCEEDED'
    from expired_jobs
   where execution.workspace_id = expired_jobs.workspace_id
     and execution.job_id = expired_jobs.id
     and execution.attempt_number = expired_jobs.attempts
     and execution.status = 'started';

  return query
  with candidates as (
    select job.id
      from public.automation_jobs as job
     where (
       (job.status = 'pending' and job.scheduled_at <= now())
       or (job.status = 'running' and job.lease_expires_at < now())
     )
       and job.attempts < job.max_attempts
     order by job.scheduled_at, job.created_at
     for update skip locked
     limit p_limit
  ),
  claimed as (
    update public.automation_jobs as job
       set status = 'running',
           attempts = job.attempts + 1,
           lease_expires_at = now() + interval '2 minutes',
           last_error = null
      from candidates
     where job.id = candidates.id
    returning job.*
  ),
  execution_rows as (
    insert into public.automation_executions (workspace_id, job_id, attempt_number, status)
    select workspace_id, id, attempts, 'started'
      from claimed
    on conflict (workspace_id, job_id, attempt_number) do nothing
    returning id
  )
  select claimed.* from claimed;
end;
$$;
revoke all on function public.claim_automation_jobs(integer) from public, anon, authenticated;
grant execute on function public.claim_automation_jobs(integer) to service_role;

create or replace function public.complete_automation_job(
  p_workspace_id uuid,
  p_job_id uuid,
  p_result jsonb default '{}'::jsonb
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt integer;
begin
  update public.automation_jobs
     set status = 'completed', lease_expires_at = null, completed_at = now(),
         payload = payload || jsonb_build_object('result', coalesce(p_result, '{}'::jsonb))
   where workspace_id = p_workspace_id and id = p_job_id and status = 'running'
   returning attempts into v_attempt;

  if not found then return false; end if;

  update public.automation_executions
     set status = 'succeeded', finished_at = now(), result = coalesce(p_result, '{}'::jsonb)
   where workspace_id = p_workspace_id and job_id = p_job_id and attempt_number = v_attempt;

  return true;
end;
$$;
revoke all on function public.complete_automation_job(uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.complete_automation_job(uuid,uuid,jsonb) to service_role;

create or replace function public.fail_automation_job(
  p_workspace_id uuid,
  p_job_id uuid,
  p_error_code text,
  p_retry_delay_seconds integer default 60
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt integer;
begin
  if p_retry_delay_seconds is null or p_retry_delay_seconds < 1 or p_retry_delay_seconds > 3600 then
    raise exception 'INVALID_RETRY_DELAY' using errcode = '22023';
  end if;

  update public.automation_jobs
     set status = case when attempts >= max_attempts then 'failed' else 'pending' end,
         scheduled_at = now() + make_interval(secs => p_retry_delay_seconds),
         lease_expires_at = null,
         last_error = left(coalesce(p_error_code, 'UNKNOWN_ERROR'), 120)
   where workspace_id = p_workspace_id and id = p_job_id and status = 'running'
   returning attempts into v_attempt;

  if not found then return false; end if;

  update public.automation_executions
     set status = 'failed', finished_at = now(),
         error_code = left(coalesce(p_error_code, 'UNKNOWN_ERROR'), 120)
   where workspace_id = p_workspace_id and job_id = p_job_id and attempt_number = v_attempt;

  return true;
end;
$$;
revoke all on function public.fail_automation_job(uuid,uuid,text,integer) from public, anon, authenticated;
grant execute on function public.fail_automation_job(uuid,uuid,text,integer) to service_role;

        then least((workflow_row.config->>'delay_seconds')::integer, 604800)
      else 0
    end;

    insert into public.automation_jobs (
      workspace_id, lead_id, workflow_id, job_type, scheduled_at, idempotency_key, payload
    )
    values (
      new.workspace_id, new.id, workflow_row.id, workflow_row.job_type,
      now() + make_interval(secs => v_delay_seconds),
      'lead.created:' || new.id::text || ':' || workflow_row.id::text,
      jsonb_build_object(
        'channel', 'email',
        'purpose', 'service_response',
        'requires_approval', true,
        'template_name', coalesce(workflow_row.config->>'template_name', 'Default lead response')
      )
    )
    on conflict (workspace_id, idempotency_key) do nothing;
  end loop;
  return new;
end;
$$;
revoke all on function private.enqueue_lead_automation_jobs() from public, anon, authenticated;

create trigger leads_enqueue_automation_jobs
after insert on public.leads
for each row execute function private.enqueue_lead_automation_jobs();

create or replace function private.cancel_followups_on_lead_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status in ('booked', 'won', 'lost', 'disqualified') and new.status is distinct from old.status then
    with cancelled_jobs as (
      update public.automation_jobs
         set status = 'cancelled', lease_expires_at = null, completed_at = now(),
             last_error = 'LEAD_STATUS_TERMINATED_FOLLOWUP'
       where workspace_id = new.workspace_id
         and lead_id = new.id
         and job_type in ('followup_draft', 'send_approved_message')
         and status in ('pending', 'running')
      returning workspace_id, id, attempts
    )
    update public.automation_executions as execution
       set status = 'cancelled', finished_at = now(), error_code = 'LEAD_STATUS_TERMINATED_FOLLOWUP'
      from cancelled_jobs
     where execution.workspace_id = cancelled_jobs.workspace_id
       and execution.job_id = cancelled_jobs.id
       and execution.attempt_number = cancelled_jobs.attempts
       and execution.status = 'started';

    update public.message_deliveries as delivery
       set status = 'cancelled', failure_reason = 'LEAD_STATUS_TERMINATED_FOLLOWUP'
      from public.automation_jobs as job
     where job.workspace_id = new.workspace_id
       and job.lead_id = new.id
       and job.job_type = 'send_approved_message'
       and job.status = 'cancelled'
       and delivery.workspace_id = job.workspace_id
       and delivery.id = nullif(job.payload->>'delivery_id', '')::uuid
       and delivery.status in ('approved', 'sending');
  end if;
  return new;
end;
$;
revoke all on function private.cancel_followups_on_lead_status() from public, anon, authenticated;

create trigger leads_cancel_followups_on_status
after update of status on public.leads
for each row execute function private.cancel_followups_on_lead_status();

create or replace function private.cancel_jobs_on_consent_revocation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.granted = false then
    with cancelled_jobs as (
      update public.automation_jobs
         set status = 'cancelled', lease_expires_at = null, completed_at = now(),
             last_error = 'CONSENT_REVOKED'
       where workspace_id = new.workspace_id
         and lead_id = new.lead_id
         and payload->>'channel' = new.channel
         and payload->>'purpose' = new.purpose
         and status in ('pending', 'running')
      returning workspace_id, id, attempts
    )
    update public.automation_executions as execution
       set status = 'cancelled', finished_at = now(), error_code = 'CONSENT_REVOKED'
      from cancelled_jobs
     where execution.workspace_id = cancelled_jobs.workspace_id
       and execution.job_id = cancelled_jobs.id
       and execution.attempt_number = cancelled_jobs.attempts
       and execution.status = 'started';

    update public.message_deliveries
       set status = 'cancelled', failure_reason = 'CONSENT_REVOKED'
     where workspace_id = new.workspace_id
       and lead_id = new.lead_id
       and channel = new.channel
       and purpose = new.purpose
       and status in ('pending_approval', 'approved', 'sending');
  end if;
  return new;
end;
$$;
revoke all on function private.cancel_jobs_on_consent_revocation() from public, anon, authenticated;

create trigger lead_consents_cancel_jobs
after insert on public.lead_consents
for each row execute function private.cancel_jobs_on_consent_revocation();

create or replace function public.claim_automation_jobs(p_limit integer default 10)
returns setof public.automation_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_limit is null or p_limit < 1 or p_limit > 25 then
    raise exception 'INVALID_CLAIM_LIMIT' using errcode = '22023';
  end if;

  with expired_jobs as (
    update public.automation_jobs
       set status = 'failed', lease_expires_at = null,
           last_error = 'MAX_ATTEMPTS_EXCEEDED', completed_at = now()
     where status = 'running'
       and lease_expires_at < now()
       and attempts >= max_attempts
    returning workspace_id, id, attempts
  )
  update public.automation_executions as execution
     set status = 'failed', finished_at = now(), error_code = 'MAX_ATTEMPTS_EXCEEDED'
    from expired_jobs
   where execution.workspace_id = expired_jobs.workspace_id
     and execution.job_id = expired_jobs.id
     and execution.attempt_number = expired_jobs.attempts
     and execution.status = 'started';

  return query
  with candidates as (
    select job.id
      from public.automation_jobs as job
     where (
       (job.status = 'pending' and job.scheduled_at <= now())
       or (job.status = 'running' and job.lease_expires_at < now())
     )
       and job.attempts < job.max_attempts
     order by job.scheduled_at, job.created_at
     for update skip locked
     limit p_limit
  ),
  claimed as (
    update public.automation_jobs as job
       set status = 'running',
           attempts = job.attempts + 1,
           lease_expires_at = now() + interval '2 minutes',
           last_error = null
      from candidates
     where job.id = candidates.id
    returning job.*
  ),
  execution_rows as (
    insert into public.automation_executions (workspace_id, job_id, attempt_number, status)
    select workspace_id, id, attempts, 'started'
      from claimed
    on conflict (workspace_id, job_id, attempt_number) do nothing
    returning id
  )
  select claimed.* from claimed;
end;
$$;
revoke all on function public.claim_automation_jobs(integer) from public, anon, authenticated;
grant execute on function public.claim_automation_jobs(integer) to service_role;

create or replace function public.complete_automation_job(
  p_workspace_id uuid,
  p_job_id uuid,
  p_result jsonb default '{}'::jsonb
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt integer;
begin
  update public.automation_jobs
     set status = 'completed', lease_expires_at = null, completed_at = now(),
         payload = payload || jsonb_build_object('result', coalesce(p_result, '{}'::jsonb))
   where workspace_id = p_workspace_id and id = p_job_id and status = 'running'
   returning attempts into v_attempt;

  if not found then return false; end if;

  update public.automation_executions
     set status = 'succeeded', finished_at = now(), result = coalesce(p_result, '{}'::jsonb)
   where workspace_id = p_workspace_id and job_id = p_job_id and attempt_number = v_attempt;

  return true;
end;
$$;
revoke all on function public.complete_automation_job(uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.complete_automation_job(uuid,uuid,jsonb) to service_role;

create or replace function public.fail_automation_job(
  p_workspace_id uuid,
  p_job_id uuid,
  p_error_code text,
  p_retry_delay_seconds integer default 60
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt integer;
begin
  if p_retry_delay_seconds is null or p_retry_delay_seconds < 1 or p_retry_delay_seconds > 3600 then
    raise exception 'INVALID_RETRY_DELAY' using errcode = '22023';
  end if;

  update public.automation_jobs
     set status = case when attempts >= max_attempts then 'failed' else 'pending' end,
         scheduled_at = now() + make_interval(secs => p_retry_delay_seconds),
         lease_expires_at = null,
         last_error = left(coalesce(p_error_code, 'UNKNOWN_ERROR'), 120)
   where workspace_id = p_workspace_id and id = p_job_id and status = 'running'
   returning attempts into v_attempt;

  if not found then return false; end if;

  update public.automation_executions
     set status = 'failed', finished_at = now(),
         error_code = left(coalesce(p_error_code, 'UNKNOWN_ERROR'), 120)
   where workspace_id = p_workspace_id and job_id = p_job_id and attempt_number = v_attempt;

  return true;
end;
$$;
revoke all on function public.fail_automation_job(uuid,uuid,text,integer) from public, anon, authenticated;
grant execute on function public.fail_automation_job(uuid,uuid,text,integer) to service_role;
