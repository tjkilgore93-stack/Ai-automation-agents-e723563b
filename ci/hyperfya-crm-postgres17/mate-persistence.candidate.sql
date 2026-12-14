-- REVIEW ONLY. Apply only after the tested organization CRM in disposable PostgreSQL.
BEGIN;
CREATE SCHEMA mate_private;
REVOKE ALL ON SCHEMA mate_private FROM PUBLIC,anon,authenticated,service_role;
GRANT USAGE ON SCHEMA mate_private TO service_role;

CREATE TABLE mate_private.settings (
 organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE RESTRICT,
 enabled boolean NOT NULL DEFAULT false,
 revision bigint NOT NULL DEFAULT 1 CHECK(revision>0)
);
CREATE TABLE mate_private.consent_state (
 organization_id uuid NOT NULL,
 lead_id uuid NOT NULL,
 revision bigint NOT NULL DEFAULT 0 CHECK(revision>=0),
 granted boolean NOT NULL DEFAULT false,
 PRIMARY KEY(organization_id,lead_id),
 FOREIGN KEY(organization_id,lead_id) REFERENCES public.crm_leads(organization_id,id) ON DELETE RESTRICT
);
CREATE TABLE mate_private.consent_events (
 organization_id uuid NOT NULL, lead_id uuid NOT NULL,
 revision bigint NOT NULL CHECK(revision>0),
 granted boolean NOT NULL, evidence_id uuid NOT NULL,
 recorded_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(organization_id,lead_id,revision),
 FOREIGN KEY(organization_id,lead_id) REFERENCES mate_private.consent_state(organization_id,lead_id) ON DELETE RESTRICT
);
CREATE TABLE mate_private.assessments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL, lead_id uuid NOT NULL,
 consent_revision bigint NOT NULL, setting_revision bigint NOT NULL CHECK(setting_revision>0),
 snapshot_hash text NOT NULL CHECK(snapshot_hash ~ '^[0-9a-f]{64}$'),
 rubric_version text NOT NULL CHECK(rubric_version='business-intake-v1'),
 has_service boolean NOT NULL, has_scope boolean NOT NULL, has_timing boolean NOT NULL,
 caution boolean NOT NULL,
 recorded_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(organization_id,lead_id,consent_revision) REFERENCES mate_private.consent_events(organization_id,lead_id,revision) ON DELETE RESTRICT,
 UNIQUE(organization_id,lead_id,consent_revision,setting_revision,snapshot_hash,rubric_version)
);
ALTER TABLE mate_private.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE mate_private.consent_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE mate_private.consent_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE mate_private.assessments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA mate_private FROM PUBLIC,anon,authenticated,service_role;

-- Privileged functions are deliberately confined to a non-exposed schema.
-- Only the trusted server role can invoke entry points. Its actor argument
-- MUST originate from a verified user session, not a browser request body.
CREATE FUNCTION mate_private.lock_operator(p_actor uuid,p_org uuid) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM 1 FROM public.organization_memberships
 WHERE organization_id=p_org AND user_id=p_actor AND status='active' AND role IN ('owner','admin') FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'mate_not_authorized' USING ERRCODE='42501'; END IF;
END $$;
CREATE FUNCTION mate_private.lock_lead(p_org uuid,p_lead uuid) RETURNS public.crm_leads
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE l public.crm_leads%ROWTYPE;
BEGIN
 SELECT * INTO l FROM public.crm_leads WHERE organization_id=p_org AND id=p_lead FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'mate_not_authorized' USING ERRCODE='42501'; END IF;
 RETURN l;
END $$;
CREATE FUNCTION mate_private.snapshot_hash(l public.crm_leads) RETURNS text
 LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(l.organization_id,l.id,l.service_requested,l.message)::text,'UTF8')),'hex')
$$;
CREATE FUNCTION mate_private.set_enabled(p_actor uuid,p_org uuid,p_enabled boolean) RETURNS bigint
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE rev bigint;
BEGIN
 PERFORM mate_private.lock_operator(p_actor,p_org);
 IF p_enabled IS NULL THEN RAISE EXCEPTION 'invalid_setting' USING ERRCODE='22023'; END IF;
 INSERT INTO mate_private.settings AS s(organization_id,enabled) VALUES(p_org,p_enabled)
 ON CONFLICT(organization_id) DO UPDATE SET enabled=excluded.enabled,
 revision=CASE WHEN s.enabled IS DISTINCT FROM excluded.enabled THEN s.revision+1 ELSE s.revision END
 RETURNING revision INTO rev;
 RETURN rev;
END $$;
CREATE FUNCTION mate_private.record_consent(p_actor uuid,p_org uuid,p_lead uuid,p_expected_revision bigint,p_granted boolean,p_evidence_id uuid) RETURNS bigint
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s mate_private.consent_state%ROWTYPE; rev bigint;
BEGIN
 PERFORM mate_private.lock_operator(p_actor,p_org);
 PERFORM mate_private.lock_lead(p_org,p_lead);
 IF p_expected_revision IS NULL OR p_expected_revision<0 OR p_granted IS NULL OR p_evidence_id IS NULL THEN
  RAISE EXCEPTION 'invalid_consent' USING ERRCODE='22023';
 END IF;
 INSERT INTO mate_private.consent_state(organization_id,lead_id) VALUES(p_org,p_lead)
 ON CONFLICT(organization_id,lead_id) DO NOTHING;
 SELECT * INTO s FROM mate_private.consent_state WHERE organization_id=p_org AND lead_id=p_lead FOR UPDATE;
 IF s.revision<>p_expected_revision THEN RAISE EXCEPTION 'stale_consent' USING ERRCODE='40001'; END IF;
 rev:=s.revision+1;
 INSERT INTO mate_private.consent_events(organization_id,lead_id,revision,granted,evidence_id,recorded_by)
 VALUES(p_org,p_lead,rev,p_granted,p_evidence_id,p_actor);
 UPDATE mate_private.consent_state SET revision=rev,granted=p_granted WHERE organization_id=p_org AND lead_id=p_lead;
 RETURN rev;
END $$;
-- Holds membership, setting, lead and consent locks until transaction end.
-- Returned text is server-only; no direct contact fields are returned.
CREATE FUNCTION mate_private.load_snapshot(p_actor uuid,p_org uuid,p_lead uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE cfg mate_private.settings%ROWTYPE; s mate_private.consent_state%ROWTYPE; l public.crm_leads%ROWTYPE;
BEGIN
 PERFORM mate_private.lock_operator(p_actor,p_org);
 SELECT * INTO cfg FROM mate_private.settings WHERE organization_id=p_org FOR SHARE;
 IF NOT FOUND OR cfg.enabled IS NOT TRUE THEN RAISE EXCEPTION 'mate_disabled' USING ERRCODE='42501'; END IF;
 l:=mate_private.lock_lead(p_org,p_lead);
 SELECT * INTO s FROM mate_private.consent_state WHERE organization_id=p_org AND lead_id=p_lead FOR SHARE;
 IF NOT FOUND OR s.granted IS NOT TRUE THEN RAISE EXCEPTION 'ai_consent_required' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('organizationId',p_org,'leadId',p_lead,'consentRevision',s.revision,
 'settingRevision',cfg.revision,'snapshotHash',mate_private.snapshot_hash(l),
 'serviceRequested',l.service_requested,'message',l.message);
END $$;
CREATE FUNCTION mate_private.save_assessment(p_actor uuid,p_org uuid,p_lead uuid,p_consent_revision bigint,p_setting_revision bigint,p_snapshot_hash text,
 p_has_service boolean,p_has_scope boolean,p_has_timing boolean,p_caution boolean) RETURNS uuid
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE snap jsonb; prior mate_private.assessments%ROWTYPE; result_id uuid;
BEGIN
 snap:=mate_private.load_snapshot(p_actor,p_org,p_lead);
 IF p_consent_revision IS DISTINCT FROM (snap->>'consentRevision')::bigint OR p_setting_revision IS DISTINCT FROM (snap->>'settingRevision')::bigint
 OR p_snapshot_hash IS DISTINCT FROM snap->>'snapshotHash' THEN RAISE EXCEPTION 'stale_assessment' USING ERRCODE='40001'; END IF;
 IF p_has_service IS NULL OR p_has_scope IS NULL OR p_has_timing IS NULL OR p_caution IS NULL THEN RAISE EXCEPTION 'invalid_assessment' USING ERRCODE='22023'; END IF;
 INSERT INTO mate_private.assessments(organization_id,lead_id,consent_revision,setting_revision,snapshot_hash,rubric_version,has_service,has_scope,has_timing,caution,recorded_by)
 VALUES(p_org,p_lead,p_consent_revision,p_setting_revision,p_snapshot_hash,'business-intake-v1',p_has_service,p_has_scope,p_has_timing,p_caution,p_actor)
 ON CONFLICT(organization_id,lead_id,consent_revision,setting_revision,snapshot_hash,rubric_version) DO NOTHING RETURNING id INTO result_id;
 IF result_id IS NOT NULL THEN RETURN result_id; END IF;
 SELECT * INTO prior FROM mate_private.assessments WHERE organization_id=p_org AND lead_id=p_lead AND consent_revision=p_consent_revision
 AND setting_revision=p_setting_revision AND snapshot_hash=p_snapshot_hash AND rubric_version='business-intake-v1';
 IF NOT FOUND OR ROW(prior.has_service,prior.has_scope,prior.has_timing,prior.caution) IS DISTINCT FROM ROW(p_has_service,p_has_scope,p_has_timing,p_caution) THEN
  RAISE EXCEPTION 'assessment_conflict' USING ERRCODE='22023';
 END IF;
 RETURN prior.id;
END $$;
CREATE FUNCTION mate_private.current_assessment(p_actor uuid,p_org uuid,p_lead uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE snap jsonb; result jsonb;
BEGIN
 snap:=mate_private.load_snapshot(p_actor,p_org,p_lead);
 SELECT jsonb_build_object('id',a.id,'rubricVersion',a.rubric_version,'hasService',a.has_service,'hasScope',a.has_scope,'hasTiming',a.has_timing,
 'caution',a.caution,'requiresHumanReview',true,'canSend',false)
 INTO result FROM mate_private.assessments a WHERE a.organization_id=p_org AND a.lead_id=p_lead
 AND a.consent_revision=(snap->>'consentRevision')::bigint AND a.setting_revision=(snap->>'settingRevision')::bigint AND a.snapshot_hash=snap->>'snapshotHash';
 RETURN result;
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA mate_private FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION mate_private.set_enabled(uuid,uuid,boolean),
 mate_private.record_consent(uuid,uuid,uuid,bigint,boolean,uuid),
 mate_private.load_snapshot(uuid,uuid,uuid),
 mate_private.save_assessment(uuid,uuid,uuid,bigint,bigint,text,boolean,boolean,boolean,boolean),
 mate_private.current_assessment(uuid,uuid,uuid) TO service_role;
COMMIT;
