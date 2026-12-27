-- DISPOSABLE TEST CANDIDATE ONLY. No writer, sender or proof issuance.
BEGIN;
CREATE ROLE hf_prospect_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
CREATE SCHEMA prospect_private;
REVOKE ALL ON SCHEMA prospect_private FROM PUBLIC,anon,authenticated,service_role;
GRANT USAGE ON SCHEMA prospect_private,outreach_private TO hf_prospect_reader;
GRANT EXECUTE ON FUNCTION outreach_private.require_founder(uuid) TO hf_prospect_reader;
CREATE TABLE prospect_private.policy (
 organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE RESTRICT,
 portal_id text NOT NULL CHECK(portal_id ~ '^[1-9][0-9]*$'),
 brand_id bigint NOT NULL CHECK(brand_id>=0),
 subscription_id text NOT NULL CHECK(subscription_id ~ '^[1-9][0-9]*$')
);
CREATE TABLE prospect_private.prospects (
 organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
 id text NOT NULL CHECK(length(id) BETWEEN 1 AND 80),
 business text NOT NULL CHECK(length(btrim(business)) BETWEEN 1 AND 200),
 sector text NOT NULL CHECK(length(sector) BETWEEN 1 AND 80),
 recipient text CHECK(recipient=lower(btrim(recipient)) AND length(recipient) BETWEEN 3 AND 320 AND recipient ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
 provider_contact_id text CHECK(provider_contact_id ~ '^[1-9][0-9]*$'),
 contact_revision bigint NOT NULL CHECK(contact_revision>0),
 stop_reason text CHECK(stop_reason IN ('reply','bounce','opt_out')),
 PRIMARY KEY(organization_id,id)
);
-- Normalized diagnostic observation; no write role or mapping to subscription_proof.
-- Source capture authentication still must be separately certified, no positive status permits approval.
CREATE TABLE prospect_private.observations (
 organization_id uuid NOT NULL, prospect_id text NOT NULL,
 portal_id text NOT NULL CHECK(portal_id ~ '^[1-9][0-9]*$'),
 brand_id bigint NOT NULL CHECK(brand_id>=0),
 subscription_id text NOT NULL CHECK(subscription_id ~ '^[1-9][0-9]*$'),
 recipient text NOT NULL CHECK(recipient=lower(btrim(recipient))),
 provider_contact_id text NOT NULL CHECK(provider_contact_id ~ '^[1-9][0-9]*$'),
 contact_revision bigint NOT NULL CHECK(contact_revision>0),
 source text NOT NULL CHECK(source='hubspot-2026-09'),
 type_status text NOT NULL CHECK(type_status IN ('subscribed','unsubscribed','not_specified','unknown','conflict')),
 global_status text NOT NULL CHECK(global_status IN ('clear','unsubscribed','unknown','conflict')),
 observed_at timestamptz NOT NULL,
 digest text NOT NULL CHECK(digest ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(organization_id,prospect_id),
 FOREIGN KEY(organization_id,prospect_id) REFERENCES prospect_private.prospects(organization_id,id) ON DELETE RESTRICT
);
ALTER TABLE prospect_private.policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE prospect_private.policy FORCE ROW LEVEL SECURITY;
ALTER TABLE prospect_private.prospects ENABLE ROW LEVEL SECURITY;
ALTER TABLE prospect_private.prospects FORCE ROW LEVEL SECURITY;
ALTER TABLE prospect_private.observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE prospect_private.observations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA prospect_private FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON ALL TABLES IN SCHEMA prospect_private TO hf_prospect_reader;

-- Read-only policy helper; caller identity is always auth.uid(). RPC additionally locks both
-- auth rows using the prior certified authority, so a concurrent revocation wins before read.
CREATE FUNCTION prospect_private.scope_allowed(p_org uuid) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.workspace_roles w JOIN public.organization_memberships m ON m.user_id=w.user_id
 WHERE w.user_id=auth.uid() AND w.role='founder' AND w.status='active' AND m.organization_id=p_org AND m.role='owner' AND m.status='active')
$$;
REVOKE ALL ON FUNCTION prospect_private.scope_allowed(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION prospect_private.scope_allowed(uuid) TO hf_prospect_reader;
CREATE POLICY founder_read_policy ON prospect_private.policy FOR SELECT TO hf_prospect_reader USING(prospect_private.scope_allowed(organization_id));
CREATE POLICY founder_read_prospect ON prospect_private.prospects FOR SELECT TO hf_prospect_reader USING(prospect_private.scope_allowed(organization_id));
CREATE POLICY founder_read_observation ON prospect_private.observations FOR SELECT TO hf_prospect_reader USING(prospect_private.scope_allowed(organization_id));

-- Read existing sticky CRM stop state without granting raw contact_state access.
CREATE FUNCTION prospect_private.current_stop(p_org uuid,p_recipient text) RETURNS text
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s text;
BEGIN
 PERFORM outreach_private.require_founder(p_org);
 SELECT stop_reason INTO s FROM outreach_private.contact_state WHERE organization_id=p_org AND recipient=p_recipient FOR SHARE;
 RETURN s;
END $$;
REVOKE ALL ON FUNCTION prospect_private.current_stop(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION prospect_private.current_stop(uuid,text) TO hf_prospect_reader;

CREATE FUNCTION public.hf_prospect_register_read(p_org uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE output jsonb; n integer; checked_at timestamptz;
BEGIN
 PERFORM outreach_private.require_founder(p_org);
 -- Use a single projection snapshot and independently check sticky contact stops.
 -- SELECT FOR SHARE requires UPDATE privilege, intentionally absent from narrow role. Instead, a
 -- consistent single SELECT snapshot is used for projection; next read rechecks authorization.
 checked_at:=clock_timestamp();
 SELECT count(*) INTO n FROM (SELECT 1 FROM prospect_private.prospects WHERE organization_id=p_org LIMIT 1001) q;
 IF n>1000 THEN RAISE EXCEPTION 'register_unavailable' USING ERRCODE='54000'; END IF;
 WITH facts AS MATERIALIZED (
 SELECT p.id,p.business,p.sector,p.recipient,
 CASE WHEN p.stop_reason IS NOT NULL OR prospect_private.current_stop(p.organization_id,p.recipient) IS NOT NULL THEN 'STOP_SIGNAL'
 WHEN p.recipient IS NULL THEN 'CHANNEL_UNVERIFIED'
 WHEN q.organization_id IS NULL THEN 'POLICY_UNCONFIGURED'
 WHEN o.organization_id IS NULL THEN 'PROVIDER_EVIDENCE_UNAVAILABLE'
 WHEN p.provider_contact_id IS NULL OR o.recipient IS DISTINCT FROM p.recipient OR o.provider_contact_id IS DISTINCT FROM p.provider_contact_id
 OR o.contact_revision IS DISTINCT FROM p.contact_revision OR o.portal_id IS DISTINCT FROM q.portal_id
 OR o.brand_id IS DISTINCT FROM q.brand_id OR o.subscription_id IS DISTINCT FROM q.subscription_id THEN 'EVIDENCE_BINDING_MISMATCH'
 WHEN o.observed_at>checked_at OR o.observed_at<=checked_at-interval '24 hours' THEN 'EVIDENCE_STALE'
 WHEN o.type_status='unsubscribed' OR o.global_status='unsubscribed' THEN 'PROVIDER_OPT_OUT'
 WHEN o.type_status='conflict' OR o.global_status='conflict' THEN 'EVIDENCE_CONFLICT'
 WHEN o.type_status='not_specified' THEN 'TYPE_NOT_SPECIFIED'
 WHEN o.global_status<>'clear' THEN 'GLOBAL_STATUS_UNKNOWN'
 WHEN o.type_status='subscribed' THEN 'SUBSCRIPTION_OBSERVED_REVIEW_REQUIRED'
 ELSE 'PROVIDER_EVIDENCE_UNAVAILABLE' END AS reason
 FROM prospect_private.prospects p
 LEFT JOIN prospect_private.policy q ON q.organization_id=p.organization_id
 LEFT JOIN prospect_private.observations o ON o.organization_id=p.organization_id AND o.prospect_id=p.id
 WHERE p.organization_id=p_org ORDER BY p.id LIMIT 1001
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'business',business,'sector',sector,
 'channel',CASE WHEN recipient IS NULL THEN 'unverified' ELSE 'email' END,
 'disposition',CASE WHEN reason IN ('STOP_SIGNAL','PROVIDER_OPT_OUT') THEN 'SUPPRESS' ELSE 'HOLD' END,
 'reason',reason,'providerStatus',CASE WHEN reason='PROVIDER_OPT_OUT' THEN 'unsubscribed' WHEN reason='SUBSCRIPTION_OBSERVED_REVIEW_REQUIRED' THEN 'subscribed' ELSE 'unknown' END,
 'canSend',false,'canApprove',false,'canIssueProof',false) ORDER BY id),'[]'::jsonb) INTO output FROM facts;
 IF jsonb_array_length(output)>1000 THEN RAISE EXCEPTION 'register_unavailable' USING ERRCODE='54000'; END IF;
 RETURN jsonb_build_object('organizationId',p_org,'rows',output,'canSend',false,'canApprove',false,'canIssueProof',false);
END $$;
ALTER FUNCTION public.hf_prospect_register_read(uuid) OWNER TO hf_prospect_reader;
REVOKE ALL ON FUNCTION public.hf_prospect_register_read(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.hf_prospect_register_read(uuid) TO authenticated;
COMMIT;
