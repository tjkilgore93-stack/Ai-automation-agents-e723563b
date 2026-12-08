-- Explicit consent gates AI processing. Contact details are never copied into
-- the model input or assessment record.

alter table public.lead_consents
  drop constraint if exists lead_consents_purpose_check;
alter table public.lead_consents
  add constraint lead_consents_purpose_check
  check (purpose in ('service_response', 'marketing', 'appointment_updates', 'ai_processing'));

create table if not exists public.lead_ai_assessments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id uuid not null,
  model text not null check (char_length(model) between 1 and 100),
  prompt_version text not null check (char_length(prompt_version) between 1 and 80),
  input_hash text not null check (input_hash ~ '^[a-f0-9]{64}$'),
  summary text not null check (char_length(summary) between 1 and 2000),
  service_category text not null check (char_length(service_category) between 1 and 120),
  urgency text not null check (urgency in ('emergency', 'urgent', 'routine', 'unknown')),
  confidence numeric(4,3) not null check (confidence between 0 and 1),
  qualification_questions jsonb not null default '[]'::jsonb
    check (jsonb_typeof(qualification_questions) = 'array' and jsonb_array_length(qualification_questions) <= 5),
  recommended_next_action text not null check (char_length(recommended_next_action) between 1 and 1000),
  response_draft text not null check (char_length(response_draft) between 1 and 3000),
  safety_escalation boolean not null default false,
  status text not null default 'suggested' check (status in ('suggested', 'reviewed', 'dismissed')),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, lead_id, input_hash),
  foreign key (workspace_id, lead_id) references public.leads(workspace_id, id) on delete cascade
);

create index if not exists lead_ai_assessments_workspace_lead_created_idx
  on public.lead_ai_assessments (workspace_id, lead_id, created_at desc);

alter table public.lead_ai_assessments enable row level security;
revoke all on table public.lead_ai_assessments from public, anon, authenticated, service_role;
grant select on table public.lead_ai_assessments to authenticated;
grant select, insert, update on table public.lead_ai_assessments to service_role;

create policy lead_ai_assessments_operator_read
  on public.lead_ai_assessments
  for select to authenticated
  using (private.is_active_workspace_operator(workspace_id));

create or replace function public.save_lead_ai_assessment(
  p_workspace_id uuid,
  p_lead_id uuid,
  p_channel text,
  p_model text,
  p_prompt_version text,
  p_input_hash text,
  p_summary text,
  p_service_category text,
  p_urgency text,
  p_confidence numeric,
  p_qualification_questions jsonb,
  p_recommended_next_action text,
  p_response_draft text,
  p_safety_escalation boolean
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_consent boolean;
  v_assessment_id uuid;
  v_created boolean := false;
begin
  if not exists (
    select 1
      from public.leads as lead
     where lead.workspace_id = p_workspace_id
       and lead.id = p_lead_id
       and lead.status not in ('booked', 'won', 'lost', 'disqualified')
  ) then
    raise exception 'LEAD_NOT_OPEN' using errcode = '42501';
  end if;

  -- AI-processing consent is purpose-wide: a revocation on any channel wins.
  select consent.granted into v_consent
    from public.lead_consents as consent
   where consent.workspace_id = p_workspace_id
     and consent.lead_id = p_lead_id
     and consent.purpose = 'ai_processing'
   order by consent.captured_at desc, consent.id desc
   limit 1;

  if coalesce(v_consent, false) is not true then
    raise exception 'AI_PROCESSING_CONSENT_REQUIRED' using errcode = '42501';
  end if;

  insert into public.lead_ai_assessments (
    workspace_id, lead_id, model, prompt_version, input_hash, summary,
    service_category, urgency, confidence, qualification_questions,
    recommended_next_action, response_draft, safety_escalation
  )
  values (
    p_workspace_id, p_lead_id, p_model, p_prompt_version, p_input_hash, p_summary,
    p_service_category, p_urgency, p_confidence, p_qualification_questions,
    p_recommended_next_action, p_response_draft, p_safety_escalation
  )
  on conflict (workspace_id, lead_id, input_hash) do nothing
  returning id into v_assessment_id;

  if v_assessment_id is not null then
    v_created := true;
  else
    select assessment.id into v_assessment_id
      from public.lead_ai_assessments as assessment
     where assessment.workspace_id = p_workspace_id
       and assessment.lead_id = p_lead_id
       and assessment.input_hash = p_input_hash;
  end if;

  if v_created then
    insert into public.lead_events (workspace_id, lead_id, event_type, actor_user_id, details)
    values (
      p_workspace_id, p_lead_id, 'lead.ai_assessed', null,
      jsonb_build_object(
        'assessment_id', v_assessment_id,
        'urgency', p_urgency,
        'safety_escalation', p_safety_escalation,
        'model', p_model
      )
    );
  end if;

  return v_assessment_id;
end;
$$;
revoke all on function public.save_lead_ai_assessment(uuid,uuid,text,text,text,text,text,text,text,numeric,jsonb,text,text,boolean) from public, anon, authenticated;
grant execute on function public.save_lead_ai_assessment(uuid,uuid,text,text,text,text,text,text,text,numeric,jsonb,text,text,boolean) to service_role;

-- Add a disabled qualification workflow to new and existing workspaces.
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
      jsonb_build_object('requires_approval', true, 'delay_seconds', 86400, 'template_name', 'Default follow-up')),
    (new.id, 'AI lead qualification', 'lead.created', 'qualification_summary', false,
      jsonb_build_object('model', 'gpt-6.2-sol', 'prompt_version', 'hvac-v1'))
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

insert into public.automation_workflows (workspace_id, name, trigger_event, job_type, enabled, config)
select workspace.id, 'AI lead qualification', 'lead.created', 'qualification_summary', false,
  jsonb_build_object('model', 'gpt-6.2-sol', 'prompt_version', 'hvac-v1')
from public.workspaces as workspace
where workspace.status = 'active'
on conflict (workspace_id, name) do nothing;

-- Qualification jobs are created only after explicit AI-processing consent.
create or replace function private.enqueue_ai_qualification_for_consent()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  workflow_row record;
begin
  if new.purpose = 'ai_processing' and new.granted = true then
    for workflow_row in
      select workflow.id
        from public.automation_workflows as workflow
       where workflow.workspace_id = new.workspace_id
         and workflow.enabled = true
         and workflow.job_type = 'qualification_summary'
         and workflow.trigger_event = 'lead.created'
    loop
      insert into public.automation_jobs (
        workspace_id, lead_id, workflow_id, job_type, scheduled_at, idempotency_key, payload
      )
      values (
        new.workspace_id, new.lead_id, workflow_row.id, 'qualification_summary', now(),
        'lead.ai_qualification:' || new.id::text || ':' || workflow_row.id::text,
        jsonb_build_object('channel', new.channel, 'purpose', 'ai_processing')
      )
      on conflict (workspace_id, idempotency_key) do nothing;
    end loop;
  end if;
  return new;
end;
$$;
revoke all on function private.enqueue_ai_qualification_for_consent() from public, anon, authenticated;

create trigger lead_consents_enqueue_ai_qualification
after insert on public.lead_consents
for each row execute function private.enqueue_ai_qualification_for_consent();

create or replace function private.enqueue_ai_qualification_for_enabled_workflow()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  consent_row record;
begin
  if new.enabled = true and old.enabled is distinct from new.enabled
     and new.job_type = 'qualification_summary' then
    for consent_row in
      select distinct on (consent.lead_id)
        consent.lead_id, consent.id, consent.channel, consent.granted
      from public.lead_consents as consent
      where consent.workspace_id = new.workspace_id
        and consent.purpose = 'ai_processing'
      order by consent.lead_id, consent.captured_at desc, consent.id desc
    loop
      if consent_row.granted = true then
        insert into public.automation_jobs (
          workspace_id, lead_id, workflow_id, job_type, scheduled_at, idempotency_key, payload
        )
        values (
          new.workspace_id, consent_row.lead_id, new.id, 'qualification_summary', now(),
          'lead.ai_qualification:' || consent_row.id::text || ':' || new.id::text,
          jsonb_build_object('channel', consent_row.channel, 'purpose', 'ai_processing')
        )
        on conflict (workspace_id, idempotency_key) do nothing;
      end if;
    end loop;
  end if;
  return new;
end;
$$;
revoke all on function private.enqueue_ai_qualification_for_enabled_workflow() from public, anon, authenticated;

create trigger automation_workflows_enqueue_ai_qualification
after update of enabled on public.automation_workflows
for each row execute function private.enqueue_ai_qualification_for_enabled_workflow();

-- The generic lead-created enqueue loop handles response/follow-up drafts only.
create or replace function private.enqueue_lead_automation_jobs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  workflow_row record;
  v_delay_seconds integer;
  v_channel text := case when new.email is not null then 'email' else 'phone' end;
begin
  for workflow_row in
    select workflow.id, workflow.job_type, workflow.config
      from public.automation_workflows as workflow
     where workflow.workspace_id = new.workspace_id
       and workflow.enabled = true
       and workflow.trigger_event = 'lead.created'
       and workflow.job_type in ('response_draft', 'followup_draft')
       and new.email is not null
  loop
    v_delay_seconds := case
      when coalesce(workflow_row.config->>'delay_seconds', '') ~ '^[0-9]{1,7}$'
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
        'channel', v_channel,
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


-- Reserve a bounded number of model calls per workspace and UTC day.
create table public.lead_ai_usage_daily (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  usage_date date not null,
  usage_count integer not null default 0 check (usage_count >= 0),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, usage_date)
);

alter table public.lead_ai_usage_daily enable row level security;
revoke all on table public.lead_ai_usage_daily from public, anon, authenticated;
grant select, insert, update on table public.lead_ai_usage_daily to service_role;

create or replace function public.claim_lead_ai_usage_slot(
  p_workspace_id uuid,
  p_daily_limit integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_claimed boolean := false;
begin
  if p_daily_limit is null or p_daily_limit < 1 or p_daily_limit > 1000 then
    raise exception 'AI_DAILY_LIMIT_INVALID' using errcode = '22023';
  end if;

  insert into public.lead_ai_usage_daily as usage (
    workspace_id, usage_date, usage_count
  )
  values (
    p_workspace_id, (now() at time zone 'UTC')::date, 1
  )
  on conflict (workspace_id, usage_date)
  do update set
    usage_count = usage.usage_count + 1,
    updated_at = now()
  where usage.usage_count < p_daily_limit
  returning true into v_claimed;

  return coalesce(v_claimed, false);
end;
$$;

revoke all on function public.claim_lead_ai_usage_slot(uuid,integer) from public, anon, authenticated;
grant execute on function public.claim_lead_ai_usage_slot(uuid,integer) to service_role;


-- Record the authorization boundary immediately before a model request is sent.
-- Revocation after this point is recorded; it cannot retract data already sent
-- to an external provider, but it prevents the resulting assessment from saving.
create table if not exists public.lead_ai_processing_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  lead_id uuid not null,
  job_id uuid not null,
  attempt_number integer not null check (attempt_number between 1 and 10),
  consent_id uuid not null,
  channel text not null check (channel in ('email', 'phone', 'sms')),
  model text not null check (char_length(model) between 1 and 100),
  status text not null default 'started'
    check (status in ('started', 'completed', 'revoked_during_processing', 'failed')),
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (workspace_id, id),
  unique (workspace_id, job_id, attempt_number),
  foreign key (workspace_id, lead_id) references public.leads(workspace_id, id) on delete cascade,
  foreign key (workspace_id, job_id) references public.automation_jobs(workspace_id, id) on delete cascade
);

alter table public.lead_ai_processing_runs enable row level security;
revoke all on table public.lead_ai_processing_runs from public, anon, authenticated, service_role;
grant select, insert, update on table public.lead_ai_processing_runs to service_role;

create or replace function public.authorize_lead_ai_processing(
  p_workspace_id uuid,
  p_lead_id uuid,
  p_job_id uuid,
  p_attempt_number integer,
  p_model text
)
returns table (processing_run_id uuid, authorized_channel text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job_id uuid;
  v_consent_id uuid;
  v_channel text;
  v_granted boolean;
  v_run_id uuid;
  v_run_status text;
  v_created boolean := false;
begin
  if p_attempt_number is null or p_attempt_number < 1 or p_attempt_number > 10
     or p_model is null or char_length(p_model) not between 1 and 100 then
    raise exception 'AI_PROCESSING_AUTHORIZATION_INVALID' using errcode = '22023';
  end if;

  select job.id into v_job_id
    from public.automation_jobs as job
   where job.workspace_id = p_workspace_id
     and job.lead_id = p_lead_id
     and job.id = p_job_id
     and job.job_type = 'qualification_summary'
     and job.status = 'running'
     and job.attempts = p_attempt_number;
  if not found then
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

  if coalesce(v_granted, false) is not true
     or v_channel not in ('email', 'phone', 'sms') then
    raise exception 'AI_PROCESSING_CONSENT_REQUIRED' using errcode = '42501';
  end if;

  insert into public.lead_ai_processing_runs (
    workspace_id, lead_id, job_id, attempt_number, consent_id, channel, model, status
  )
  values (
    p_workspace_id, p_lead_id, p_job_id, p_attempt_number, v_consent_id, v_channel, p_model, 'started'
  )
  on conflict (workspace_id, job_id, attempt_number) do nothing
  returning id into v_run_id;

  if v_run_id is not null then
    v_created := true;
  else
    select run.id, run.status, run.channel
      into v_run_id, v_run_status, v_channel
      from public.lead_ai_processing_runs as run
     where run.workspace_id = p_workspace_id
       and run.job_id = p_job_id
       and run.attempt_number = p_attempt_number;
    if v_run_status <> 'started' then
      raise exception 'AI_PROCESSING_ATTEMPT_ALREADY_FINISHED' using errcode = '42501';
    end if;
  end if;

  if v_created then
    insert into public.lead_events (workspace_id, lead_id, event_type, actor_user_id, details)
    values (
      p_workspace_id, p_lead_id, 'lead.ai_processing_started', null,
      jsonb_build_object(
        'processing_run_id', v_run_id,
        'consent_id', v_consent_id,
        'channel', v_channel,
        'model', p_model,
        'attempt_number', p_attempt_number
      )
    );
  end if;

  return query select v_run_id, v_channel;
end;
$$;

revoke all on function public.authorize_lead_ai_processing(uuid,uuid,uuid,integer,text) from public, anon, authenticated;
grant execute on function public.authorize_lead_ai_processing(uuid,uuid,uuid,integer,text) to service_role;

create or replace function private.mark_ai_processing_revoked()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.purpose = 'ai_processing' and new.granted = false then
    update public.lead_ai_processing_runs
       set status = 'revoked_during_processing'
     where workspace_id = new.workspace_id
       and lead_id = new.lead_id
       and status = 'started';
  end if;
  return new;
end;
$$;
revoke all on function private.mark_ai_processing_revoked() from public, anon, authenticated;

create trigger lead_consents_mark_ai_processing_revoked
after insert on public.lead_consents
for each row execute function private.mark_ai_processing_revoked();
