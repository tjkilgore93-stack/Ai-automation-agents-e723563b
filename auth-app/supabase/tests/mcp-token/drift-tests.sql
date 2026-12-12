\set ON_ERROR_STOP on
-- Normalized catalog snapshot used before and after each isolated drift probe.
-- JSONB aggregation is set-based and deliberately excludes OIDs, xids, and stats.
CREATE OR REPLACE FUNCTION public.harness_catalog_snapshot()
RETURNS jsonb LANGUAGE sql STABLE AS $$
WITH
cols AS (
 SELECT table_schema,table_name,ordinal_position,column_name,udt_schema,udt_name,
        is_nullable,column_default
 FROM information_schema.columns
 WHERE table_schema='public' AND table_name IN ('organizations','organization_memberships')
 ORDER BY table_name,ordinal_position
),
cons AS (
 SELECT c.conrelid::regclass::text AS relation,c.conname,c.contype,
        pg_get_constraintdef(c.oid,true) AS definition
 FROM pg_constraint c
 WHERE c.conrelid IN ('public.organizations'::regclass,'public.organization_memberships'::regclass)
 ORDER BY 1,2
),
idx AS (
 SELECT schemaname,tablename,indexname,indexdef FROM pg_indexes
 WHERE schemaname='public' AND tablename IN ('organizations','organization_memberships')
 ORDER BY tablename,indexname
),
rels AS (
 SELECT c.relname,pg_get_userbyid(c.relowner) AS owner,c.relrowsecurity,c.relforcerowsecurity
 FROM pg_class c WHERE c.oid IN ('public.organizations'::regclass,'public.organization_memberships'::regclass)
 ORDER BY c.relname
),
pol AS (
 SELECT schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check
 FROM pg_policies WHERE schemaname='public'
   AND tablename IN ('organizations','organization_memberships')
 ORDER BY tablename,policyname
),
trg AS (
 SELECT t.tgrelid::regclass::text AS trigger_relation,t.tgname,pg_get_triggerdef(t.oid,true) AS definition,
        n.nspname AS function_schema,p.proname AS function_name,
        pg_get_userbyid(p.proowner) AS function_owner,p.prosecdef,p.proconfig,
        pg_get_functiondef(p.oid) AS function_definition,
        COALESCE(
          (SELECT jsonb_agg(DISTINCT jsonb_build_object('grantor',x.grantor,'grantee',x.grantee,
                    'privilege',x.privilege_type,'grantable',x.is_grantable)
                    ORDER BY jsonb_build_object('grantor',x.grantor,'grantee',x.grantee,
                    'privilege',x.privilege_type,'grantable',x.is_grantable))
           FROM (
             SELECT a.grantor,a.grantee,a.privilege_type,a.is_grantable
             FROM aclexplode(p.proacl) a WHERE p.proacl IS NOT NULL
             UNION ALL
             SELECT a.grantor,a.grantee,a.privilege_type,a.is_grantable
             FROM aclexplode(COALESCE(
               (SELECT d.defaclacl FROM pg_default_acl d WHERE d.defaclrole=p.proowner
                 AND d.defaclobjtype='f' AND d.defaclnamespace=0),
               acldefault('f',p.proowner))) a WHERE p.proacl IS NULL
             UNION ALL
             SELECT a.grantor,a.grantee,a.privilege_type,a.is_grantable
             FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
             WHERE p.proacl IS NULL AND d.defaclrole=p.proowner AND d.defaclobjtype='f'
               AND d.defaclnamespace=p.pronamespace
           ) x),
          '[]'::jsonb) AS effective_acl_set,
        COALESCE(
          (SELECT jsonb_agg(jsonb_build_object('schema',d.defaclnamespace,
                    'acl',d.defaclacl::text) ORDER BY d.defaclnamespace)
           FROM pg_default_acl d
           WHERE d.defaclrole=p.proowner AND d.defaclobjtype='f'
             AND d.defaclnamespace IN (0,p.pronamespace)),
          '[]'::jsonb) AS matching_default_acl
 FROM pg_trigger t
 JOIN pg_proc p ON p.oid=t.tgfoid
 JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE t.tgrelid IN ('public.organizations'::regclass,'public.organization_memberships'::regclass,'auth.users'::regclass)
   AND NOT t.tgisinternal
 ORDER BY t.tgname
)
SELECT jsonb_build_object(
 'columns',(SELECT COALESCE(jsonb_agg(to_jsonb(cols)),'[]') FROM cols),
 'constraints',(SELECT COALESCE(jsonb_agg(to_jsonb(cons)),'[]') FROM cons),
 'indexes',(SELECT COALESCE(jsonb_agg(to_jsonb(idx)),'[]') FROM idx),
 'relations',(SELECT COALESCE(jsonb_agg(to_jsonb(rels)),'[]') FROM rels),
 'policies',(SELECT COALESCE(jsonb_agg(to_jsonb(pol)),'[]') FROM pol),
 'triggers',(SELECT COALESCE(jsonb_agg(to_jsonb(trg)),'[]') FROM trg)
)
$$;

-- CI invokes this file with -v snapshot_path=... before and after a failed
-- migration attempt. The shell runner compares canonical JSON bytes and fails
-- closed if either snapshot is missing or differs.
\if :{?snapshot_path}
\pset format unaligned
\pset tuples_only on
SELECT public.harness_catalog_snapshot() \g :snapshot_path
\endif
