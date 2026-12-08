-- Disposable CI-only Supabase compatibility scaffold.
-- This database is created for one workflow run and contains no production data.
create extension if not exists pgcrypto;
create extension if not exists pgtap with schema public;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin bypassrls;
  end if;
end
$;

alter role service_role bypassrls;

create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key,
  aud text,
  role text,
  email text unique,
  encrypted_password text,
  email_confirmed_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz
);

create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;

-- CI-only simulation of permissive hosted-platform defaults.
-- The default-privileges migration must remove these grants.
alter default privileges for role postgres in schema public
  grant all on tables to anon, authenticated;

-- public.workspace_roles is created by the timestamped migration
-- 20261203014324_create_workspace_roles.sql. Do not pre-create it here:
-- doing so would mask the real migration schema during CI.
