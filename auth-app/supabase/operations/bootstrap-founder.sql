-- MANUAL ONE-TIME FOUNDER BOOTSTRAP
-- Run only in the intended Hyperfya Auth project after the founder has
-- completed email-confirmed signup. Replace the placeholder with the exact
-- verified login email. Review the target project before executing.
--
-- This is an operational seed script, NOT an automatically applied migration.
-- It intentionally refuses to run if an active founder already exists or the
-- user is missing / already has a workspace_roles row.

do $$
declare
  v_founder_user_id uuid;
begin
  select id
    into strict v_founder_user_id
    from auth.users
   where lower(email) = lower('REPLACE_WITH_VERIFIED_FOUNDER_EMAIL');

  if exists (
    select 1
      from public.workspace_roles
     where role = 'founder'
       and status = 'active'
  ) then
    raise exception 'ACTIVE_FOUNDER_ALREADY_EXISTS';
  end if;

  insert into public.workspace_roles (user_id, role, status)
  values (v_founder_user_id, 'founder', 'active');
exception
  when no_data_found then
    raise exception 'FOUNDER_AUTH_USER_NOT_FOUND';
  when too_many_rows then
    raise exception 'FOUNDER_EMAIL_NOT_UNIQUE';
end;
$$;
