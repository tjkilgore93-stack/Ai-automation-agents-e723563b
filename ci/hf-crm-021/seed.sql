-- Synthetic-only auth and PostgREST fixture. Exact application migrations are loaded first.
BEGIN;
CREATE ROLE hf21_authenticator LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
GRANT anon,authenticated TO hf21_authenticator;
-- Real PostgREST populates request.jwt.claims after independent JWT verification.
-- Supabase-compatible fixture only; deliberately no fallback to caller-specified legacy GUC.
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT nullif(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub','')::uuid
$$;
INSERT INTO public.workspace_roles(user_id,role,status) VALUES
 ('20000000-0000-4000-8000-000000000001','founder','active'),
 ('20000000-0000-4000-8000-000000000002','founder','active'),
 ('20000000-0000-4000-8000-000000000003','employee','active');
UPDATE public.organization_memberships SET role='owner',status='active'
 WHERE organization_id='10000000-0000-4000-8000-000000000001' AND user_id='20000000-0000-4000-8000-000000000003';
INSERT INTO prospect_private.policy VALUES
 ('10000000-0000-4000-8000-000000000001','123',0,'456'),
 ('10000000-0000-4000-8000-000000000002','124',0,'456');
INSERT INTO prospect_private.prospects VALUES
 ('10000000-0000-4000-8000-000000000001','SYN-A','Synthetic database prospect A','HVAC','a@example.invalid','789',1,NULL),
 ('10000000-0000-4000-8000-000000000001','SYN-STOP','Synthetic stopped prospect','Plumbing','stop@example.invalid','790',1,'bounce'),
 ('10000000-0000-4000-8000-000000000002','SYN-B','Synthetic database prospect B','Electrical','b@example.invalid','791',1,NULL);
INSERT INTO prospect_private.observations VALUES
 ('10000000-0000-4000-8000-000000000001','SYN-A','123',0,'456','a@example.invalid','789',1,'hubspot-2026-09','subscribed','clear',clock_timestamp()-interval '1 minute',repeat('a',64));
COMMIT;
