-- Disposable PostgreSQL 16 fixture for the personal-organization foundation.
-- Intentionally creates the foundation schema/trigger but does NOT run backfill.
\set ON_ERROR_STOP on
CREATE EXTENSION IF NOT EXISTS pgcrypto;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='stage1_owner') THEN CREATE ROLE stage1_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (
  id uuid PRIMARY KEY,
  email text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE
AS $$
  SELECT COALESCE(
    NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid,
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
  )::uuid
$$;
GRANT USAGE ON SCHEMA auth TO authenticated,stage1_owner;
GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated,stage1_owner;

CREATE TABLE public.organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  slug text UNIQUE CHECK (slug IS NULL OR char_length(slug) BETWEEN 3 AND 120),
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.organization_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner','admin','member')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','invited','suspended')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id,user_id)
);
CREATE INDEX organization_memberships_user_lookup
  ON public.organization_memberships(user_id,organization_id,status);

ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_memberships ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.organizations, public.organization_memberships FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.organizations, public.organization_memberships TO authenticated;

CREATE OR REPLACE FUNCTION public.is_active_org_member(target_organization_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.organization_memberships m
    WHERE m.organization_id=target_organization_id
      AND m.user_id=(SELECT auth.uid()) AND m.status='active'
  )
$$;
REVOKE ALL ON FUNCTION public.is_active_org_member(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_active_org_member(uuid) TO authenticated;

CREATE POLICY organization_membership_select_self ON public.organization_memberships
  FOR SELECT TO authenticated USING ((SELECT auth.uid())=user_id);
CREATE POLICY organizations_select_active_member ON public.organizations
  FOR SELECT TO authenticated USING (public.is_active_org_member(id));

CREATE OR REPLACE FUNCTION public.provision_personal_organization()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE new_organization_id uuid;
BEGIN
  INSERT INTO public.organizations(name,slug,created_by)
  VALUES ('Personal Workspace','personal-'||replace(NEW.id::text,'-',''),NEW.id)
  RETURNING id INTO new_organization_id;
  INSERT INTO public.organization_memberships(organization_id,user_id,role,status)
  VALUES(new_organization_id,NEW.id,'owner','active');
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.provision_personal_organization() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER auth_users_provision_personal_org
  AFTER INSERT ON auth.users FOR EACH ROW
  EXECUTE FUNCTION public.provision_personal_organization();

GRANT USAGE,CREATE ON SCHEMA public TO stage1_owner;
GRANT USAGE ON SCHEMA auth TO stage1_owner;
ALTER TABLE public.organizations OWNER TO stage1_owner;
ALTER TABLE public.organization_memberships OWNER TO stage1_owner;
ALTER FUNCTION public.is_active_org_member(uuid) OWNER TO stage1_owner;
ALTER FUNCTION public.provision_personal_organization() OWNER TO stage1_owner;
REVOKE CREATE ON SCHEMA public FROM stage1_owner;

-- Deliberately no existing-user backfill in this fixture.
