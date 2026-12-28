-- Disposable synthetic PostgreSQL candidate ONLY. No delivery route or production migration.
-- Separate NOLOGIN fixture roles model trusted server responsibilities, not authenticated humans.
BEGIN;
CREATE ROLE hf_r5_drafter NOLOGIN;
CREATE ROLE hf_r5_reviewer NOLOGIN;
CREATE ROLE hf_r5_executor NOLOGIN;
GRANT USAGE ON SCHEMA mate_private TO hf_r5_drafter,hf_r5_reviewer,hf_r5_executor;
-- Candidate-only generation ledger. Existing membership table is not changed
-- outside this disposable cluster. Every authority transition invalidates prior seals.
CREATE TABLE mate_private.r5_membership_epochs (
 org uuid NOT NULL, actor uuid NOT NULL, generation bigint NOT NULL CHECK(generation>0),
 PRIMARY KEY(org,actor)
);
INSERT INTO mate_private.r5_membership_epochs
 SELECT organization_id,user_id,1 FROM public.organization_memberships;
ALTER TABLE mate_private.r5_membership_epochs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mate_private.r5_membership_epochs FROM PUBLIC,anon,authenticated,service_role,hf_r5_drafter,hf_r5_reviewer,hf_r5_executor;
CREATE FUNCTION mate_private.r5_bump_membership_epoch() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF TG_OP='UPDATE' AND ROW(OLD.id,OLD.organization_id,OLD.user_id,OLD.role,OLD.status)
 IS NOT DISTINCT FROM ROW(NEW.id,NEW.organization_id,NEW.user_id,NEW.role,NEW.status) THEN RETURN NEW; END IF;
 IF TG_OP<>'INSERT' THEN
  INSERT INTO mate_private.r5_membership_epochs AS e VALUES(OLD.organization_id,OLD.user_id,1)
  ON CONFLICT(org,actor) DO UPDATE SET generation=e.generation+1;
 END IF;
 IF TG_OP='INSERT' OR (TG_OP='UPDATE' AND ROW(OLD.organization_id,OLD.user_id) IS DISTINCT FROM ROW(NEW.organization_id,NEW.user_id)) THEN
  INSERT INTO mate_private.r5_membership_epochs AS e VALUES(NEW.organization_id,NEW.user_id,1)
  ON CONFLICT(org,actor) DO UPDATE SET generation=e.generation+1;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION mate_private.r5_bump_membership_epoch() FROM PUBLIC,anon,authenticated,service_role,hf_r5_drafter,hf_r5_reviewer,hf_r5_executor;
CREATE TRIGGER hf_r5_membership_epoch AFTER INSERT OR UPDATE OR DELETE ON public.organization_memberships
 FOR EACH ROW EXECUTE FUNCTION mate_private.r5_bump_membership_epoch();
CREATE TABLE mate_private.r5_drafts (
 org uuid NOT NULL, id uuid NOT NULL, lead uuid NOT NULL,
 revision bigint NOT NULL CHECK(revision>0),
 body text NOT NULL, claim text NOT NULL, source_url text NOT NULL, passage text NOT NULL,
 snapshot jsonb NOT NULL,
 PRIMARY KEY(org,id),
 FOREIGN KEY(org,lead) REFERENCES public.crm_leads(organization_id,id)
);
CREATE TABLE mate_private.r5_approvals (
 org uuid NOT NULL, draft uuid NOT NULL, revision bigint NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(), digest text NOT NULL,
 reviewer uuid NOT NULL REFERENCES auth.users(id), membership uuid NOT NULL,
 reviewer_role text NOT NULL, reviewer_generation bigint NOT NULL, expires_at timestamptz NOT NULL,
 PRIMARY KEY(org,draft,revision), UNIQUE(id),
 FOREIGN KEY(org,draft) REFERENCES mate_private.r5_drafts(org,id)
);
CREATE TABLE mate_private.r5_receipts (
 org uuid NOT NULL, draft uuid NOT NULL, revision bigint NOT NULL,
 approval uuid NOT NULL UNIQUE REFERENCES mate_private.r5_approvals(id),
 digest text NOT NULL, executor uuid NOT NULL REFERENCES auth.users(id),
 body text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(org,draft),
 FOREIGN KEY(org,draft) REFERENCES mate_private.r5_drafts(org,id)
);
ALTER TABLE mate_private.r5_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE mate_private.r5_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE mate_private.r5_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mate_private.r5_drafts,mate_private.r5_approvals,mate_private.r5_receipts FROM PUBLIC,anon,authenticated,service_role,hf_r5_drafter,hf_r5_reviewer,hf_r5_executor;

-- Hash exact, fixed-scope intent plus current revision and evidence.
CREATE FUNCTION mate_private.r5_digest(d mate_private.r5_drafts) RETURNS text
 LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array('hf-r5-v1','synthetic-followup-receipt',d.org,d.id,d.lead,d.revision,d.body,d.claim,d.source_url,d.passage,d.snapshot)::text,'UTF8')),'hex')
$$;
CREATE FUNCTION mate_private.r5_stage(p_actor uuid,p_org uuid,p_draft uuid,p_lead uuid,p_expected bigint,
 p_body text,p_claim text,p_url text,p_passage text) RETURNS bigint
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d mate_private.r5_drafts%ROWTYPE; s jsonb; result bigint;
BEGIN
 s:=mate_private.load_snapshot(p_actor,p_org,p_lead);
 IF p_draft IS NULL OR p_expected IS NULL OR p_expected<0
 OR p_body IS NULL OR length(trim(p_body)) NOT BETWEEN 1 AND 2000
 OR p_claim IS NULL OR length(trim(p_claim)) NOT BETWEEN 1 AND 400
 OR p_passage IS NULL OR length(trim(p_passage)) NOT BETWEEN 1 AND 1000
 OR p_url IS NULL OR length(p_url)>1000 OR p_url !~ '^https://[^[:space:]/@]+(/[^[:space:]]*)?$'
 THEN RAISE EXCEPTION 'r5_invalid_draft' USING ERRCODE='22023'; END IF;
 -- Never rebase an old review. Zero is create-only; concurrent creation is CAS.
 IF p_expected=0 THEN
  INSERT INTO mate_private.r5_drafts VALUES(p_org,p_draft,p_lead,1,p_body,p_claim,p_url,p_passage,s)
  ON CONFLICT(org,id) DO NOTHING RETURNING revision INTO result;
  IF result IS NULL THEN RAISE EXCEPTION 'r5_stale_draft' USING ERRCODE='40001'; END IF;
  RETURN result;
 END IF;
 SELECT * INTO d FROM mate_private.r5_drafts WHERE org=p_org AND id=p_draft FOR UPDATE;
 IF NOT FOUND OR d.lead IS DISTINCT FROM p_lead THEN RAISE EXCEPTION 'r5_not_authorized' USING ERRCODE='42501'; END IF;
 IF d.revision<>p_expected OR EXISTS(SELECT 1 FROM mate_private.r5_receipts WHERE org=p_org AND draft=p_draft)
 THEN RAISE EXCEPTION 'r5_stale_draft' USING ERRCODE='40001'; END IF;
 UPDATE mate_private.r5_drafts SET revision=revision+1,body=p_body,claim=p_claim,source_url=p_url,passage=p_passage,snapshot=s
 WHERE org=p_org AND id=p_draft RETURNING revision INTO result;
 RETURN result;
END $$;
-- Reviewer must see the stored payload and digest, not the agent's asserted summary.
CREATE FUNCTION mate_private.r5_review_payload(p_actor uuid,p_org uuid,p_draft uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d mate_private.r5_drafts%ROWTYPE; s jsonb;
BEGIN
 PERFORM mate_private.lock_operator(p_actor,p_org);
 SELECT * INTO d FROM mate_private.r5_drafts WHERE org=p_org AND id=p_draft;
 IF NOT FOUND THEN RAISE EXCEPTION 'r5_not_authorized' USING ERRCODE='42501'; END IF;
 s:=mate_private.load_snapshot(p_actor,p_org,d.lead);
 IF s IS DISTINCT FROM d.snapshot THEN RAISE EXCEPTION 'r5_stale_snapshot' USING ERRCODE='40001'; END IF;
 RETURN jsonb_build_object('organization',d.org,'draft',d.id,'lead',d.lead,'revision',d.revision,'action','synthetic-followup-receipt',
 'body',d.body,'claim',d.claim,'sourceUrl',d.source_url,'passage',d.passage,'digest',mate_private.r5_digest(d));
END $$;
CREATE FUNCTION mate_private.r5_approve(p_actor uuid,p_org uuid,p_draft uuid,p_revision bigint,p_digest text,p_verdict text) RETURNS uuid
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d mate_private.r5_drafts%ROWTYPE; s jsonb; m public.organization_memberships%ROWTYPE; result uuid;
BEGIN
 PERFORM mate_private.lock_operator(p_actor,p_org);
 IF p_verdict IS DISTINCT FROM 'Supported' THEN RAISE EXCEPTION 'r5_evidence_not_supported' USING ERRCODE='42501'; END IF;
 -- Lock snapshot before draft, matching stage order.
 SELECT * INTO d FROM mate_private.r5_drafts WHERE org=p_org AND id=p_draft;
 IF NOT FOUND THEN RAISE EXCEPTION 'r5_not_authorized' USING ERRCODE='42501'; END IF;
 s:=mate_private.load_snapshot(p_actor,p_org,d.lead);
 SELECT * INTO d FROM mate_private.r5_drafts WHERE org=p_org AND id=p_draft FOR UPDATE;
 IF NOT FOUND OR d.revision IS DISTINCT FROM p_revision OR p_digest IS DISTINCT FROM mate_private.r5_digest(d)
 OR s IS DISTINCT FROM d.snapshot OR EXISTS(SELECT 1 FROM mate_private.r5_receipts WHERE org=p_org AND draft=p_draft)
 THEN RAISE EXCEPTION 'r5_stale_approval' USING ERRCODE='40001'; END IF;
 SELECT * INTO m FROM public.organization_memberships WHERE organization_id=p_org AND user_id=p_actor;
 INSERT INTO mate_private.r5_approvals(org,draft,revision,digest,reviewer,membership,reviewer_role,reviewer_generation,expires_at)
 VALUES(p_org,p_draft,d.revision,p_digest,p_actor,m.id,m.role,(SELECT generation FROM mate_private.r5_membership_epochs WHERE org=p_org AND actor=p_actor),clock_timestamp()+interval '10 minutes')
 ON CONFLICT(org,draft,revision) DO NOTHING RETURNING id INTO result;
 IF result IS NULL THEN RAISE EXCEPTION 'r5_duplicate_approval' USING ERRCODE='40001'; END IF;
 RETURN result;
END $$;
CREATE FUNCTION mate_private.r5_consume(p_actor uuid,p_org uuid,p_draft uuid,p_revision bigint,p_digest text,p_approval uuid) RETURNS uuid
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d mate_private.r5_drafts%ROWTYPE; a mate_private.r5_approvals%ROWTYPE; s jsonb; m public.organization_memberships%ROWTYPE;
BEGIN
 PERFORM mate_private.lock_operator(p_actor,p_org);
 SELECT * INTO d FROM mate_private.r5_drafts WHERE org=p_org AND id=p_draft;
 IF NOT FOUND THEN RAISE EXCEPTION 'r5_not_authorized' USING ERRCODE='42501'; END IF;
 s:=mate_private.load_snapshot(p_actor,p_org,d.lead);
 SELECT * INTO d FROM mate_private.r5_drafts WHERE org=p_org AND id=p_draft FOR UPDATE;
 IF NOT FOUND OR d.revision IS DISTINCT FROM p_revision OR p_digest IS DISTINCT FROM mate_private.r5_digest(d) OR s IS DISTINCT FROM d.snapshot
 THEN RAISE EXCEPTION 'r5_stale_approval' USING ERRCODE='40001'; END IF;
 SELECT * INTO a FROM mate_private.r5_approvals WHERE org=p_org AND draft=p_draft AND revision=p_revision AND id=p_approval;
 IF NOT FOUND OR a.digest IS DISTINCT FROM p_digest OR a.expires_at<=clock_timestamp()
 THEN RAISE EXCEPTION 'r5_approval_required' USING ERRCODE='42501'; END IF;
 -- Revalidate the actual reviewer, not just the active execution identity.
 PERFORM mate_private.lock_operator(a.reviewer,p_org);
 SELECT * INTO m FROM public.organization_memberships WHERE organization_id=p_org AND user_id=a.reviewer;
 IF m.id IS DISTINCT FROM a.membership OR m.role IS DISTINCT FROM a.reviewer_role
 OR a.reviewer_generation IS DISTINCT FROM (SELECT generation FROM mate_private.r5_membership_epochs WHERE org=p_org AND actor=a.reviewer)
 THEN RAISE EXCEPTION 'r5_reviewer_changed' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT 1 FROM mate_private.r5_receipts WHERE org=p_org AND draft=p_draft)
 THEN RAISE EXCEPTION 'r5_already_consumed' USING ERRCODE='40001'; END IF;
 -- Sole side effect is the local synthetic receipt in this transaction.
 INSERT INTO mate_private.r5_receipts(org,draft,revision,approval,digest,executor,body)
 VALUES(p_org,p_draft,d.revision,a.id,a.digest,p_actor,d.body);
 RETURN a.id;
END $$;
REVOKE ALL ON FUNCTION mate_private.r5_digest(mate_private.r5_drafts),
 mate_private.r5_stage(uuid,uuid,uuid,uuid,bigint,text,text,text,text),
 mate_private.r5_review_payload(uuid,uuid,uuid),
 mate_private.r5_approve(uuid,uuid,uuid,bigint,text,text),
 mate_private.r5_consume(uuid,uuid,uuid,bigint,text,uuid)
 FROM PUBLIC,anon,authenticated,service_role,hf_r5_drafter,hf_r5_reviewer,hf_r5_executor;
GRANT EXECUTE ON FUNCTION mate_private.r5_stage(uuid,uuid,uuid,uuid,bigint,text,text,text,text) TO hf_r5_drafter;
GRANT EXECUTE ON FUNCTION mate_private.r5_review_payload(uuid,uuid,uuid),mate_private.r5_approve(uuid,uuid,uuid,bigint,text,text) TO hf_r5_reviewer;
GRANT EXECUTE ON FUNCTION mate_private.r5_consume(uuid,uuid,uuid,bigint,text,uuid) TO hf_r5_executor;
COMMIT;
