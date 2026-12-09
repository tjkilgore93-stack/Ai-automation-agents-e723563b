-- Smoke checks for the exact profiles and workspace_roles migrations committed
-- in this repository. This intentionally does not claim to replace the missing
-- 43-assertion tenant pgTAP suite or test invitation/tenant behavior.
DO $$
DECLARE
  profiles_rls boolean;
  workspace_roles_rls boolean;
  profiles_policy_count integer;
  workspace_roles_policy_count integer;
BEGIN
  SELECT relrowsecurity INTO profiles_rls
  FROM pg_class WHERE oid = 'public.profiles'::regclass;
  IF profiles_rls IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'RLS is not enabled on public.profiles';
  END IF;

  SELECT relrowsecurity INTO workspace_roles_rls
  FROM pg_class WHERE oid = 'public.workspace_roles'::regclass;
  IF workspace_roles_rls IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'RLS is not enabled on public.workspace_roles';
  END IF;

  SELECT count(*) INTO profiles_policy_count
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'profiles'
    AND policyname IN (
      'profiles_select_own', 'profiles_insert_own',
      'profiles_update_own', 'profiles_delete_own'
    );
  IF profiles_policy_count <> 4 THEN
    RAISE EXCEPTION 'Expected 4 committed profiles policies; found %', profiles_policy_count;
  END IF;

  SELECT count(*) INTO workspace_roles_policy_count
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'workspace_roles'
    AND policyname = 'workspace_roles_select_own';
  IF workspace_roles_policy_count <> 1 THEN
    RAISE EXCEPTION 'Expected committed own-row workspace role policy; found %', workspace_roles_policy_count;
  END IF;

  IF NOT has_table_privilege('authenticated', 'public.workspace_roles', 'SELECT') THEN
    RAISE EXCEPTION 'authenticated must be able to read workspace role rows subject to RLS';
  END IF;
  IF has_table_privilege('authenticated', 'public.workspace_roles', 'INSERT')
     OR has_table_privilege('authenticated', 'public.workspace_roles', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.workspace_roles', 'DELETE') THEN
    RAISE EXCEPTION 'authenticated unexpectedly has workspace role write privileges';
  END IF;
END
$$;
