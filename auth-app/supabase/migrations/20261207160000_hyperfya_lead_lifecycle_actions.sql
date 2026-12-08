-- Atomic CRM lifecycle operations: status changes and internal notes always
-- produce their corresponding timeline event in the same transaction.

create or replace function public.update_workspace_lead_status(
  p_workspace_id uuid,
  p_lead_id uuid,
  p_new_status text
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_old_status text;
begin
  if (select auth.uid()) is null then
    raise exception 'AUTHENTICATION_REQUIRED' using errcode = '42501';
  end if;
  if p_new_status is null or p_new_status not in (
    'new', 'contacted', 'qualified', 'booked', 'won', 'lost', 'disqualified'
  ) then
    raise exception 'INVALID_LEAD_STATUS' using errcode = '22023';
  end if;

  select lead.status into v_old_status
    from public.leads as lead
   where lead.id = p_lead_id
     and lead.workspace_id = p_workspace_id
   for update;

  if not found then
    raise exception 'LEAD_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_old_status = p_new_status then
    return p_lead_id;
  end if;

  update public.leads
     set status = p_new_status,
         last_contacted_at = case
           when p_new_status in ('contacted', 'qualified', 'booked', 'won', 'lost') then coalesce(last_contacted_at, now())
           else last_contacted_at
         end,
         booked_at = case
           when p_new_status in ('booked', 'won') then coalesce(booked_at, now())
           when p_new_status in ('new', 'contacted', 'qualified') then null
           else booked_at
         end,
         closed_at = case
           when p_new_status in ('won', 'lost', 'disqualified') then coalesce(closed_at, now())
           else null
         end
   where id = p_lead_id
     and workspace_id = p_workspace_id;

  insert into public.lead_events (
    workspace_id, lead_id, event_type, actor_user_id, details
  )
  values (
    p_workspace_id, p_lead_id, 'lead.status_changed', (select auth.uid()),
    jsonb_build_object('from', v_old_status, 'to', p_new_status)
  );

  return p_lead_id;
end;
$$;

revoke all on function public.update_workspace_lead_status(uuid,uuid,text) from public, anon;
grant execute on function public.update_workspace_lead_status(uuid,uuid,text) to authenticated;

create or replace function public.add_workspace_lead_note(
  p_workspace_id uuid,
  p_lead_id uuid,
  p_body text
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_note_id uuid;
  v_body text := btrim(coalesce(p_body, ''));
begin
  if (select auth.uid()) is null then
    raise exception 'AUTHENTICATION_REQUIRED' using errcode = '42501';
  end if;
  if char_length(v_body) not between 1 and 10000 then
    raise exception 'INVALID_LEAD_NOTE' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.leads as lead
     where lead.id = p_lead_id and lead.workspace_id = p_workspace_id
  ) then
    raise exception 'LEAD_NOT_FOUND' using errcode = 'P0002';
  end if;

  insert into public.lead_notes (workspace_id, lead_id, author_user_id, body)
  values (p_workspace_id, p_lead_id, (select auth.uid()), v_body)
  returning id into v_note_id;

  insert into public.lead_events (
    workspace_id, lead_id, event_type, actor_user_id, details
  )
  values (
    p_workspace_id, p_lead_id, 'lead.note_added', (select auth.uid()),
    jsonb_build_object('note_id', v_note_id)
  );

  return v_note_id;
end;
$$;

revoke all on function public.add_workspace_lead_note(uuid,uuid,text) from public, anon;
grant execute on function public.add_workspace_lead_note(uuid,uuid,text) to authenticated;
