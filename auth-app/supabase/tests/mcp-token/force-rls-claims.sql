\set ON_ERROR_STOP on
-- Under FORCE RLS, the table owner/SECURITY DEFINER owner is subject to RLS.
-- Membership self-read must still honor both supported JWT claim formats.
-- The active-org helper is expected to fail closed because its definer owner
-- has no matching membership SELECT policy under FORCE RLS.
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',false);
SELECT set_config('request.jwt.claims','',false);
DO $$
BEGIN
 IF (SELECT count(*) FROM public.organization_memberships WHERE user_id='10000000-0000-0000-0000-000000000001') <> 1
 OR (SELECT count(*) FROM public.organization_memberships WHERE user_id='10000000-0000-0000-0000-000000000003') <> 0 THEN
   RAISE EXCEPTION 'FORCE RLS sub claim membership isolation failed';
 END IF;
 IF (SELECT count(*) FROM public.organizations) <> 0 THEN
   RAISE EXCEPTION 'FORCE RLS active-org helper unexpectedly exposed organizations';
 END IF;
 RAISE NOTICE 'force_rls_sub_claim: own_memberships=1 foreign_memberships=0 visible_organizations=0';
END;
$$;
RESET ROLE;

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','',false);
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000002","role":"authenticated"}',false);
DO $$
BEGIN
 IF (SELECT count(*) FROM public.organization_memberships WHERE user_id='10000000-0000-0000-0000-000000000002') <> 1
 OR (SELECT count(*) FROM public.organization_memberships WHERE user_id='10000000-0000-0000-0000-000000000001') <> 0 THEN
   RAISE EXCEPTION 'FORCE RLS claims JSON membership isolation failed';
 END IF;
 IF (SELECT count(*) FROM public.organizations) <> 0 THEN
   RAISE EXCEPTION 'FORCE RLS active-org helper unexpectedly exposed organizations';
 END IF;
 RAISE NOTICE 'force_rls_claims_json: own_memberships=1 foreign_memberships=0 visible_organizations=0';
END;
$$;
RESET ROLE;
