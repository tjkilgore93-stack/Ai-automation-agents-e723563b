-- REVIEW ONLY, after workspace_roles, organization CRM and HF-CRM-014 approval candidate.
-- No sender, automatic migration, evidence writer or production connection.
BEGIN;
CREATE TABLE outreach_private.subscription_proof (
 id uuid PRIMARY KEY,
 organization_id uuid NOT NULL,
 recipient text NOT NULL,
 contact_revision bigint NOT NULL CHECK(contact_revision>0),
 channel text NOT NULL CHECK(channel='email'),
 source text NOT NULL CHECK(source='hubspot'),
 status text NOT NULL CHECK(status='subscribed'),
 source_digest text NOT NULL CHECK(source_digest ~ '^[0-9a-f]{64}$'),
 verified_at timestamptz NOT NULL,
 valid_until timestamptz NOT NULL CHECK(valid_until>verified_at AND valid_until<=verified_at+interval '24 hours'),
 FOREIGN KEY(organization_id,recipient) REFERENCES outreach_private.contact_state(organization_id,recipient) ON DELETE RESTRICT
);
ALTER TABLE outreach_private.subscription_proof ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON outreach_private.subscription_proof FROM PUBLIC,anon,authenticated,service_role;

-- Identity comes from verified JWT, never an actor argument. Lock both roles.
CREATE FUNCTION outreach_private.require_founder(p_org uuid) RETURNS uuid
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid();
BEGIN
 PERFORM 1 FROM public.workspace_roles WHERE user_id=actor AND role='founder' AND status='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'outreach_not_authorized' USING ERRCODE='42501'; END IF;
 PERFORM outreach_private.lock_owner(actor,p_org);
 RETURN actor;
END $$;
CREATE FUNCTION outreach_private.proof_current(c outreach_private.contact_state) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF c.eligible IS NOT TRUE OR c.stop_reason IS NOT NULL OR c.evidence_id IS NULL THEN RETURN false; END IF;
 PERFORM 1 FROM outreach_private.subscription_proof p WHERE p.id=c.evidence_id AND p.organization_id=c.organization_id
 AND p.recipient=c.recipient AND p.contact_revision=c.revision AND p.status='subscribed'
 AND p.verified_at<=clock_timestamp() AND p.valid_until>clock_timestamp() FOR SHARE;
 RETURN FOUND;
END $$;
CREATE FUNCTION public.hf_review_read(p_org uuid,p_lead uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid; l public.crm_leads%ROWTYPE; c outreach_private.contact_state%ROWTYPE; d outreach_private.drafts%ROWTYPE; ready boolean; current_review boolean;
BEGIN
 actor:=outreach_private.require_founder(p_org);
 l:=outreach_private.lock_lead(p_org,p_lead);
 SELECT * INTO c FROM outreach_private.contact_state WHERE organization_id=p_org AND recipient=lower(btrim(l.email)) FOR SHARE;
 ready:=FOUND AND outreach_private.proof_current(c);
 IF ready IS NOT TRUE THEN RETURN jsonb_build_object('organizationId',p_org,'leadId',p_lead,'status','held','draft',NULL,'canSend',false); END IF;
 SELECT * INTO d FROM outreach_private.drafts WHERE organization_id=p_org AND lead_id=p_lead FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('organizationId',p_org,'leadId',p_lead,'status','ready','draft',NULL,'canSend',false); END IF;
 current_review:=d.contact_revision=c.revision AND d.lead_snapshot_hash=outreach_private.lead_hash(l) AND EXISTS(
 SELECT 1 FROM outreach_private.approvals a WHERE a.organization_id=p_org AND a.draft_id=d.id AND a.draft_revision=d.revision
 AND a.fingerprint=outreach_private.fingerprint(d) AND a.approved_by=actor);
 RETURN jsonb_build_object('organizationId',p_org,'leadId',p_lead,'status','ready','draft',jsonb_build_object(
 'id',d.id,'revision',d.revision,'recipient',d.recipient,'subject',d.subject,'body',d.body,'fingerprint',outreach_private.fingerprint(d),'reviewRecorded',current_review,
 'current',d.contact_revision=c.revision AND d.lead_snapshot_hash=outreach_private.lead_hash(l)),'canSend',false);
END $$;
CREATE FUNCTION public.hf_review_save(p_org uuid,p_lead uuid,p_revision bigint,p_subject text,p_body text) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid; l public.crm_leads%ROWTYPE; c outreach_private.contact_state%ROWTYPE; result jsonb;
BEGIN
 actor:=outreach_private.require_founder(p_org);
 l:=outreach_private.lock_lead(p_org,p_lead);
 SELECT * INTO c FROM outreach_private.contact_state WHERE organization_id=p_org AND recipient=lower(btrim(l.email)) FOR UPDATE;
 IF NOT FOUND OR outreach_private.proof_current(c) IS NOT TRUE THEN RAISE EXCEPTION 'subscription_unverified' USING ERRCODE='42501'; END IF;
 result:=outreach_private.save_draft(actor,p_org,p_lead,p_revision,p_subject,p_body);
 RETURN result||jsonb_build_object('organizationId',p_org,'leadId',p_lead);
END $$;
CREATE FUNCTION public.hf_review_approve(p_org uuid,p_lead uuid,p_draft uuid,p_fingerprint text) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid; l public.crm_leads%ROWTYPE; c outreach_private.contact_state%ROWTYPE; result jsonb;
BEGIN
 actor:=outreach_private.require_founder(p_org);
 l:=outreach_private.lock_lead(p_org,p_lead);
 SELECT * INTO c FROM outreach_private.contact_state WHERE organization_id=p_org AND recipient=lower(btrim(l.email)) FOR UPDATE;
 IF NOT FOUND OR outreach_private.proof_current(c) IS NOT TRUE THEN RAISE EXCEPTION 'subscription_unverified' USING ERRCODE='42501'; END IF;
 result:=outreach_private.approve_draft(actor,p_org,p_lead,p_draft,p_fingerprint);
 IF NOT EXISTS(SELECT 1 FROM outreach_private.approvals a WHERE a.organization_id=p_org AND a.draft_id=p_draft AND a.draft_revision=(result->>'revision')::bigint AND a.approved_by=actor AND a.fingerprint=p_fingerprint) THEN RAISE EXCEPTION 'review_actor_mismatch' USING ERRCODE='42501'; END IF;
 RETURN result||jsonb_build_object('organizationId',p_org,'leadId',p_lead);
END $$;
REVOKE ALL ON FUNCTION outreach_private.require_founder(uuid),outreach_private.proof_current(outreach_private.contact_state) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.hf_review_read(uuid,uuid),public.hf_review_save(uuid,uuid,bigint,text,text),public.hf_review_approve(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.hf_review_read(uuid,uuid),public.hf_review_save(uuid,uuid,bigint,text,text),public.hf_review_approve(uuid,uuid,uuid,text) TO authenticated;
-- Remove service-role direct draft/approve access once wrappers are installed.
REVOKE EXECUTE ON FUNCTION outreach_private.save_draft(uuid,uuid,uuid,bigint,text,text),outreach_private.approve_draft(uuid,uuid,uuid,uuid,text) FROM service_role;
COMMIT;
