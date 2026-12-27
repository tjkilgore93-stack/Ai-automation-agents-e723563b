-- REVIEW ONLY. Unnumbered additive candidate, after exact organization CRM.
-- No send, dispatch, contact import, external API or scheduled job.
BEGIN;
CREATE SCHEMA outreach_private;
REVOKE ALL ON SCHEMA outreach_private FROM PUBLIC,anon,authenticated,service_role;
GRANT USAGE ON SCHEMA outreach_private TO service_role;

-- Scope by canonical contact within organization, not lead event. This prevents
-- a new intake event for the same email from bypassing recorded suppression.
CREATE TABLE outreach_private.contact_state (
 organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
 recipient text NOT NULL CHECK(recipient=lower(btrim(recipient)) AND char_length(recipient) BETWEEN 3 AND 320),
 revision bigint NOT NULL DEFAULT 0 CHECK(revision>=0),
 eligible boolean NOT NULL DEFAULT false,
 stop_reason text CHECK(stop_reason IN ('reply','bounce','opt_out')),
 evidence_id uuid,
 PRIMARY KEY(organization_id,recipient),
 CHECK(NOT eligible OR (evidence_id IS NOT NULL AND stop_reason IS NULL))
);
CREATE TABLE outreach_private.contact_events (
 organization_id uuid NOT NULL, recipient text NOT NULL, revision bigint NOT NULL CHECK(revision>0),
 eligible boolean NOT NULL, stop_reason text, evidence_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(organization_id,recipient,revision),
 FOREIGN KEY(organization_id,recipient) REFERENCES outreach_private.contact_state(organization_id,recipient) ON DELETE RESTRICT
);
CREATE TABLE outreach_private.drafts (
 organization_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(),
 lead_id uuid NOT NULL, recipient text NOT NULL,
 subject text NOT NULL CHECK(char_length(btrim(subject)) BETWEEN 1 AND 200 AND subject !~ '[\r\n]'),
 body text NOT NULL CHECK(char_length(btrim(body)) BETWEEN 1 AND 4000),
 revision bigint NOT NULL CHECK(revision>0),
 contact_revision bigint NOT NULL CHECK(contact_revision>0),
 lead_snapshot_hash text NOT NULL CHECK(lead_snapshot_hash ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(organization_id,id),
 UNIQUE(organization_id,lead_id), UNIQUE(organization_id,recipient),
 FOREIGN KEY(organization_id,lead_id) REFERENCES public.crm_leads(organization_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(organization_id,recipient) REFERENCES outreach_private.contact_state(organization_id,recipient) ON DELETE RESTRICT
);
CREATE TABLE outreach_private.approvals (
 organization_id uuid NOT NULL, draft_id uuid NOT NULL, draft_revision bigint NOT NULL,
 fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
 approved_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(organization_id,draft_id,draft_revision),
 FOREIGN KEY(organization_id,draft_id) REFERENCES outreach_private.drafts(organization_id,id) ON DELETE RESTRICT
);
ALTER TABLE outreach_private.contact_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE outreach_private.contact_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE outreach_private.drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE outreach_private.approvals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA outreach_private FROM PUBLIC,anon,authenticated,service_role;

-- Same privilege pattern as mate_private, but owner only. Actor MUST come from a
-- verified server session, not arbitrary request data. No browser RPC is exposed.
CREATE FUNCTION outreach_private.lock_owner(p_actor uuid,p_org uuid) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM 1 FROM public.organization_memberships
 WHERE organization_id=p_org AND user_id=p_actor AND status='active' AND role='owner' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'outreach_not_authorized' USING ERRCODE='42501'; END IF;
END $$;
CREATE FUNCTION outreach_private.lock_lead(p_org uuid,p_lead uuid) RETURNS public.crm_leads
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE l public.crm_leads%ROWTYPE;
BEGIN
 SELECT * INTO l FROM public.crm_leads WHERE organization_id=p_org AND id=p_lead FOR SHARE;
 IF NOT FOUND OR l.email IS NULL OR l.service_consent IS NOT TRUE THEN RAISE EXCEPTION 'outreach_lead_unavailable' USING ERRCODE='42501'; END IF;
 RETURN l;
END $$;
CREATE FUNCTION outreach_private.lead_hash(l public.crm_leads) RETURNS text
 LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT encode(sha256(convert_to(to_jsonb(l)::text,'UTF8')),'hex')
$$;
CREATE FUNCTION outreach_private.lock_contact(p_org uuid,p_email text) RETURNS outreach_private.contact_state
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c outreach_private.contact_state%ROWTYPE;
BEGIN
 INSERT INTO outreach_private.contact_state(organization_id,recipient) VALUES(p_org,p_email)
 ON CONFLICT(organization_id,recipient) DO NOTHING;
 SELECT * INTO STRICT c FROM outreach_private.contact_state WHERE organization_id=p_org AND recipient=p_email FOR UPDATE;
 RETURN c;
END $$;
CREATE FUNCTION outreach_private.fingerprint(d outreach_private.drafts) RETURNS text
 LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(d.organization_id,d.id,d.lead_id,d.recipient,d.subject,d.body,d.revision,d.contact_revision,d.lead_snapshot_hash)::text,'UTF8')),'hex')
$$;
-- Evidence UUID is a reference only, not proof of subscription. Trusted server
-- must verify channel evidence before recording eligible=true. Suppression is sticky.
CREATE FUNCTION outreach_private.record_contact(p_actor uuid,p_org uuid,p_lead uuid,p_expected_revision bigint,p_eligible boolean,p_stop_reason text,p_evidence uuid) RETURNS bigint
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE l public.crm_leads%ROWTYPE; c outreach_private.contact_state%ROWTYPE; rev bigint;
BEGIN
 PERFORM outreach_private.lock_owner(p_actor,p_org);
 l:=outreach_private.lock_lead(p_org,p_lead);
 c:=outreach_private.lock_contact(p_org,lower(btrim(l.email)));
 IF p_expected_revision IS DISTINCT FROM c.revision THEN RAISE EXCEPTION 'stale_contact' USING ERRCODE='40001'; END IF;
 IF p_eligible IS NULL OR p_evidence IS NULL OR (p_stop_reason IS NOT NULL AND p_stop_reason NOT IN ('reply','bounce','opt_out')) OR (p_eligible AND p_stop_reason IS NOT NULL) THEN
  RAISE EXCEPTION 'invalid_contact_evidence' USING ERRCODE='22023'; END IF;
 IF c.stop_reason IS NOT NULL AND p_eligible THEN RAISE EXCEPTION 'contact_suppressed' USING ERRCODE='42501'; END IF;
 rev:=c.revision+1;
 UPDATE outreach_private.contact_state SET revision=rev,eligible=p_eligible,stop_reason=coalesce(c.stop_reason,p_stop_reason),evidence_id=p_evidence
 WHERE organization_id=p_org AND recipient=c.recipient;
 INSERT INTO outreach_private.contact_events(organization_id,recipient,revision,eligible,stop_reason,evidence_id,actor_id)
 VALUES(p_org,c.recipient,rev,p_eligible,coalesce(c.stop_reason,p_stop_reason),p_evidence,p_actor);
 RETURN rev;
END $$;
-- A draft is exactly one initial-response review record per lead, not a sequence.
CREATE FUNCTION outreach_private.save_draft(p_actor uuid,p_org uuid,p_lead uuid,p_expected_revision bigint,p_subject text,p_body text) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE l public.crm_leads%ROWTYPE; c outreach_private.contact_state%ROWTYPE; d outreach_private.drafts%ROWTYPE; rev bigint;
BEGIN
 PERFORM outreach_private.lock_owner(p_actor,p_org);
 l:=outreach_private.lock_lead(p_org,p_lead);
 c:=outreach_private.lock_contact(p_org,lower(btrim(l.email)));
 IF NOT c.eligible OR c.stop_reason IS NOT NULL THEN RAISE EXCEPTION 'contact_not_eligible' USING ERRCODE='42501'; END IF;
 SELECT * INTO d FROM outreach_private.drafts WHERE organization_id=p_org AND lead_id=p_lead FOR UPDATE;
 rev:=coalesce(d.revision,0);
 IF p_expected_revision IS DISTINCT FROM rev THEN RAISE EXCEPTION 'stale_draft' USING ERRCODE='40001'; END IF;
 IF p_subject IS NULL OR p_body IS NULL THEN RAISE EXCEPTION 'invalid_draft' USING ERRCODE='22023'; END IF;
 IF rev=0 THEN
  INSERT INTO outreach_private.drafts(organization_id,lead_id,recipient,subject,body,revision,contact_revision,lead_snapshot_hash)
  VALUES(p_org,p_lead,c.recipient,p_subject,p_body,1,c.revision,outreach_private.lead_hash(l)) RETURNING * INTO d;
 ELSE
  UPDATE outreach_private.drafts SET recipient=c.recipient,subject=p_subject,body=p_body,revision=rev+1,contact_revision=c.revision,lead_snapshot_hash=outreach_private.lead_hash(l)
  WHERE organization_id=p_org AND id=d.id RETURNING * INTO d;
 END IF;
 RETURN jsonb_build_object('id',d.id,'revision',d.revision,'recipient',d.recipient,'subject',d.subject,'body',d.body,'fingerprint',outreach_private.fingerprint(d),'canSend',false);
END $$;
CREATE FUNCTION outreach_private.approve_draft(p_actor uuid,p_org uuid,p_lead uuid,p_draft uuid,p_fingerprint text) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE l public.crm_leads%ROWTYPE; c outreach_private.contact_state%ROWTYPE; d outreach_private.drafts%ROWTYPE;
BEGIN
 PERFORM outreach_private.lock_owner(p_actor,p_org);
 l:=outreach_private.lock_lead(p_org,p_lead);
 c:=outreach_private.lock_contact(p_org,lower(btrim(l.email)));
 SELECT * INTO d FROM outreach_private.drafts WHERE organization_id=p_org AND id=p_draft AND lead_id=p_lead FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'outreach_draft_unavailable' USING ERRCODE='42501'; END IF;
 IF NOT c.eligible OR c.stop_reason IS NOT NULL OR d.recipient IS DISTINCT FROM c.recipient OR d.contact_revision<>c.revision
 OR d.lead_snapshot_hash IS DISTINCT FROM outreach_private.lead_hash(l) OR p_fingerprint IS DISTINCT FROM outreach_private.fingerprint(d) THEN
  RAISE EXCEPTION 'stale_or_ineligible_review' USING ERRCODE='40001'; END IF;
 INSERT INTO outreach_private.approvals(organization_id,draft_id,draft_revision,fingerprint,approved_by)
 VALUES(p_org,d.id,d.revision,p_fingerprint,p_actor)
 ON CONFLICT(organization_id,draft_id,draft_revision) DO NOTHING;
 RETURN jsonb_build_object('id',d.id,'revision',d.revision,'reviewRecorded',true,'canSend',false);
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA outreach_private FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION outreach_private.record_contact(uuid,uuid,uuid,bigint,boolean,text,uuid),
 outreach_private.save_draft(uuid,uuid,uuid,bigint,text,text),
 outreach_private.approve_draft(uuid,uuid,uuid,uuid,text) TO service_role;
COMMIT;
