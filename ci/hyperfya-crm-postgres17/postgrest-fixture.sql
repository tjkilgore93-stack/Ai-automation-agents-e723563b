-- Test-only roles and JWT claims shim; never apply to production.
CREATE ROLE hf_authenticator LOGIN NOINHERIT PASSWORD 'ci-only-rest-password';
GRANT anon, authenticated, service_role TO hf_authenticator;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub',
                 nullif(current_setting('request.jwt.claim.sub',true),''))::uuid
$$;
