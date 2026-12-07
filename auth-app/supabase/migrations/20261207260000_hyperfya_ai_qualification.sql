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
      jsonb_build_object('model', 'gpt-6-luna', 'prompt_version', 'hvac-v1'))
  on conflict (workspace_id, name) do nothing;
  return new;
end;
$$;
revoke all on function private.seed_workspace_automation_defaults() from public, anon, authenticated;

insert into public.automation_workflows (workspace_id, name, trigger_event, job_type, enabled, config)
select workspace.id, 'AI lead qualification', 'lead.created', 'qualification_summary', false,
  jsonb_build_object('model', 'gpt-6-luna', 'prompt_version', 'hvac-v1')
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
        'channel', case when new.email is not null then 'email' else 'phone' end,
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
