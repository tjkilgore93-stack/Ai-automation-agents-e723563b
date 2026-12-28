-- Run after all R4 checks, including committed suspension. Restore only the synthetic fixture.
UPDATE public.organization_memberships SET status='active',role='owner' WHERE organization_id='10000000-0000-4000-8000-000000000001' AND user_id='20000000-0000-4000-8000-000000000001';
UPDATE public.organization_memberships SET status='active',role='admin' WHERE organization_id='10000000-0000-4000-8000-000000000001' AND user_id='20000000-0000-4000-8000-000000000003';
CREATE SCHEMA r5_test;
REVOKE ALL ON SCHEMA r5_test FROM PUBLIC;
GRANT USAGE ON SCHEMA r5_test TO hf_r5_drafter,hf_r5_reviewer,hf_r5_executor,service_role,authenticated,anon;
CREATE FUNCTION r5_test.owner_a() RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT '20000000-0000-4000-8000-000000000001'::uuid $$;
CREATE FUNCTION r5_test.admin_a() RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT '20000000-0000-4000-8000-000000000003'::uuid $$;
CREATE FUNCTION r5_test.owner_b() RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT '20000000-0000-4000-8000-000000000002'::uuid $$;
CREATE FUNCTION r5_test.org_a() RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT '10000000-0000-4000-8000-000000000001'::uuid $$;
CREATE FUNCTION r5_test.org_b() RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT '10000000-0000-4000-8000-000000000002'::uuid $$;
CREATE FUNCTION r5_test.lead_a() RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT '40000000-0000-4000-8000-000000000096'::uuid $$;
CREATE FUNCTION r5_test.id(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('55000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid $$;
CREATE FUNCTION r5_test.expect(q text,expected_state text,expected_message text,label text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE st text; msg text;
BEGIN
 BEGIN EXECUTE q;
 EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS st=RETURNED_SQLSTATE,msg=MESSAGE_TEXT;
  IF st=expected_state AND (expected_message IS NULL OR msg=expected_message) THEN
   RAISE NOTICE 'R5_DENIED % [%]',label,st; RETURN;
  END IF;
  RAISE EXCEPTION 'R5 % wrong denial: % %',label,st,msg;
 END;
 RAISE EXCEPTION 'R5 % unexpectedly permitted',label;
END $$;
CREATE TABLE r5_test.cases(n int PRIMARY KEY,digest text,approval uuid);
INSERT INTO r5_test.cases(n) SELECT generate_series(1,15);
GRANT SELECT,UPDATE ON r5_test.cases TO hf_r5_reviewer;
GRANT SELECT ON r5_test.cases TO hf_r5_executor;
-- All wrappers are invoker functions; never grant privileges beyond those of the caller.
CREATE FUNCTION r5_test.stage(n int,rev bigint,b text DEFAULT 'Follow up',c text DEFAULT 'Claim',u text DEFAULT 'https://example.invalid/paper',p text DEFAULT 'Passage') RETURNS bigint LANGUAGE sql AS $$
 SELECT mate_private.r5_stage(r5_test.owner_a(),r5_test.org_a(),r5_test.id(n),r5_test.lead_a(),rev,b,c,u,p)
$$;
CREATE FUNCTION r5_test.review(n int) RETURNS jsonb LANGUAGE sql AS $$
 SELECT mate_private.r5_review_payload(r5_test.owner_a(),r5_test.org_a(),r5_test.id(n))
$$;
CREATE FUNCTION r5_test.approve(n int,rev bigint,h text,v text DEFAULT 'Supported') RETURNS uuid LANGUAGE sql AS $$
 SELECT mate_private.r5_approve(r5_test.owner_a(),r5_test.org_a(),r5_test.id(n),rev,h,v)
$$;
CREATE FUNCTION r5_test.consume(n int,rev bigint DEFAULT 1) RETURNS uuid LANGUAGE sql AS $$
 SELECT mate_private.r5_consume(r5_test.admin_a(),r5_test.org_a(),r5_test.id(n),rev,c.digest,c.approval) FROM r5_test.cases c WHERE c.n=$1
$$;
SET ROLE hf_r5_drafter;
DO $$ BEGIN
 FOR i IN 1..15 LOOP IF r5_test.stage(i,0)<>1 THEN RAISE EXCEPTION 'R5 stage'; END IF; END LOOP;
END $$;
SELECT r5_test.expect('SELECT r5_test.stage(1,0)','40001','r5_stale_draft','duplicate-create');
SELECT r5_test.expect('SELECT r5_test.stage(1,1,NULL)','22023','r5_invalid_draft','missing-body');
SELECT r5_test.expect('SELECT r5_test.stage(1,1,''Follow up'',NULL)','22023','r5_invalid_draft','missing-claim');
SELECT r5_test.expect('SELECT r5_test.stage(1,1,''Follow up'',''Claim'',''http://example.invalid'')','22023','r5_invalid_draft','non-https-source');
SELECT r5_test.expect('SELECT r5_test.stage(1,1,''Follow up'',''Claim'',''https://example.invalid'','''')','22023','r5_invalid_draft','missing-passage');
SELECT r5_test.expect('SELECT r5_test.approve(1,1,repeat(''0'',64))','42501',NULL,'drafter-cannot-approve');
SELECT r5_test.expect('SELECT * FROM mate_private.r5_approvals','42501',NULL,'drafter-cannot-read-approval-ledger');
SELECT r5_test.expect('SELECT mate_private.r5_consume(NULL,NULL,NULL,NULL,NULL,NULL)','42501',NULL,'drafter-cannot-consume');
RESET ROLE;
SET ROLE hf_r5_executor;
SELECT r5_test.expect('SELECT r5_test.consume(1)','40001','r5_stale_approval','unapproved-missing-binding');
SELECT r5_test.expect('SELECT r5_test.approve(1,1,repeat(''0'',64))','42501',NULL,'executor-cannot-approve');
SELECT r5_test.expect('SELECT r5_test.stage(1,1)','42501',NULL,'executor-cannot-edit');
SELECT r5_test.expect('INSERT INTO mate_private.r5_receipts DEFAULT VALUES','42501',NULL,'executor-cannot-write-receipt');
RESET ROLE;
SET ROLE hf_r5_reviewer;
UPDATE r5_test.cases SET digest=r5_test.review(n)->>'digest';
DO $$ DECLARE j jsonb; BEGIN
 j:=r5_test.review(1);
 IF j->>'body'<>'Follow up' OR j->>'claim'<>'Claim' OR j->>'sourceUrl'<>'https://example.invalid/paper' OR j->>'passage'<>'Passage' OR j->>'action'<>'synthetic-followup-receipt'
 THEN RAISE EXCEPTION 'R5 reviewer payload incomplete'; END IF;
END $$;
DO $$ DECLARE h text; v text; BEGIN
 SELECT digest INTO h FROM r5_test.cases WHERE n=1;
 FOREACH v IN ARRAY ARRAY['Unreviewed','Overstated','Contradicted','Insufficient',NULL] LOOP
  PERFORM r5_test.expect(format('SELECT r5_test.approve(1,1,%L,%L)',h,v),'42501','r5_evidence_not_supported','verdict-'||coalesce(v,'NULL'));
 END LOOP;
 PERFORM r5_test.expect('SELECT r5_test.approve(1,1,repeat(''0'',64))','40001','r5_stale_approval','wrong-digest');
 PERFORM r5_test.expect(format('SELECT r5_test.approve(1,0,%L)',h),'40001','r5_stale_approval','wrong-review-revision');
END $$;
SELECT r5_test.expect('SELECT r5_test.stage(1,1)','42501',NULL,'reviewer-cannot-edit');
SELECT r5_test.expect('SELECT r5_test.consume(1)','42501',NULL,'reviewer-cannot-consume');
SELECT r5_test.expect('SELECT mate_private.r5_review_payload(r5_test.owner_b(),r5_test.org_a(),r5_test.id(1))','42501','mate_not_authorized','foreign-reviewer');
SELECT r5_test.expect('SELECT mate_private.r5_review_payload(r5_test.owner_b(),r5_test.org_b(),r5_test.id(1))','42501','r5_not_authorized','foreign-org-draft');
UPDATE r5_test.cases SET approval=r5_test.approve(n,1,digest) WHERE n<>15;
SELECT r5_test.expect(format('SELECT r5_test.approve(1,1,%L)',digest),'40001','r5_duplicate_approval','duplicate-review') FROM r5_test.cases WHERE n=1;
RESET ROLE;
SET ROLE hf_r5_executor;
SELECT r5_test.expect(format('SELECT mate_private.r5_consume(r5_test.admin_a(),r5_test.org_a(),r5_test.id(15),1,%L,NULL)',digest),'42501','r5_approval_required','valid-digest-without-approval') FROM r5_test.cases WHERE n=15;
SELECT r5_test.expect(format('SELECT mate_private.r5_consume(r5_test.admin_a(),r5_test.org_a(),r5_test.id(1),1,%L,%L)',digest,(SELECT approval FROM r5_test.cases WHERE n=2)),'42501','r5_approval_required','other-draft-approval') FROM r5_test.cases WHERE n=1;
SELECT r5_test.expect(format('SELECT mate_private.r5_consume(r5_test.owner_b(),r5_test.org_a(),r5_test.id(1),1,%L,%L)',digest,approval),'42501','mate_not_authorized','foreign-executor') FROM r5_test.cases WHERE n=1;
SELECT r5_test.expect(format('SELECT mate_private.r5_consume(r5_test.owner_b(),r5_test.org_b(),r5_test.id(1),1,%L,%L)',digest,approval),'42501','r5_not_authorized','foreign-org-execution') FROM r5_test.cases WHERE n=1;
RESET ROLE;
SET ROLE hf_r5_drafter;
SELECT r5_test.stage(1,1,'Changed body');
SELECT r5_test.stage(2,1,'Follow up','Changed claim');
SELECT r5_test.stage(3,1,'Follow up','Claim','https://example.invalid/other');
SELECT r5_test.stage(4,1,'Follow up','Claim','https://example.invalid/paper','Changed passage');
SELECT r5_test.stage(5,1,'Changed body');
SELECT r5_test.stage(5,2,'Follow up');
SELECT r5_test.expect('SELECT r5_test.stage(5,1)','40001','r5_stale_draft','stale-edit');
RESET ROLE;
SET ROLE hf_r5_executor;
DO $$ BEGIN
 FOR i IN 1..5 LOOP
  PERFORM r5_test.expect(format('SELECT r5_test.consume(%s)',i),'40001','r5_stale_approval','edited-action-'||i);
 END LOOP;
END $$;
RESET ROLE;
-- Expiry is forced by the bootstrap fixture only; roles cannot update expiry.
UPDATE mate_private.r5_approvals SET expires_at=clock_timestamp()-interval '1 second' WHERE draft=r5_test.id(10);
SET ROLE hf_r5_executor;
SELECT r5_test.expect('SELECT r5_test.consume(10)','42501','r5_approval_required','expired-approval');
-- Prove valid execution and rollback semantics, without any external effect.
BEGIN;
SELECT r5_test.consume(11);
ROLLBACK;
SELECT r5_test.consume(11);
SELECT r5_test.expect('SELECT r5_test.consume(11)','40001','r5_already_consumed','replay-consumption');
RESET ROLE;
SET ROLE hf_r5_drafter;
SELECT r5_test.expect('SELECT r5_test.stage(11,1)','40001','r5_stale_draft','edit-consumed-draft');
RESET ROLE;
-- Approver and executor membership must each be revalidated in new transactions.
UPDATE public.organization_memberships SET status='suspended' WHERE organization_id=r5_test.org_a() AND user_id=r5_test.owner_a();
SET ROLE hf_r5_executor;
SELECT r5_test.expect('SELECT r5_test.consume(8)','42501','mate_not_authorized','committed-reviewer-suspension');
RESET ROLE;
SET ROLE hf_r5_reviewer;
SELECT r5_test.expect('SELECT r5_test.review(8)','42501','mate_not_authorized','suspended-reviewer-read');
RESET ROLE;
UPDATE public.organization_memberships SET status='active' WHERE organization_id=r5_test.org_a() AND user_id=r5_test.owner_a();
UPDATE public.organization_memberships SET status='suspended' WHERE organization_id=r5_test.org_a() AND user_id=r5_test.admin_a();
SET ROLE hf_r5_executor;
SELECT r5_test.expect('SELECT r5_test.consume(8)','42501','mate_not_authorized','committed-executor-suspension');
RESET ROLE;
UPDATE public.organization_memberships SET status='active' WHERE organization_id=r5_test.org_a() AND user_id=r5_test.admin_a();
SET ROLE hf_r5_executor;
SELECT r5_test.expect('SELECT r5_test.consume(8)','42501','r5_reviewer_changed','restored-reviewer-old-approval');
RESET ROLE;
-- Re-review a new revision before testing a separate reviewer role change.
SET ROLE hf_r5_drafter;
SELECT r5_test.stage(8,1);
RESET ROLE;
SET ROLE hf_r5_reviewer;
UPDATE r5_test.cases SET digest=r5_test.review(8)->>'digest' WHERE n=8;
UPDATE r5_test.cases SET approval=r5_test.approve(8,2,digest) WHERE n=8;
RESET ROLE;
UPDATE public.organization_memberships SET role='admin' WHERE organization_id=r5_test.org_a() AND user_id=r5_test.owner_a();
SET ROLE hf_r5_executor;
SELECT r5_test.expect('SELECT r5_test.consume(8,2)','42501','r5_reviewer_changed','reviewer-role-changed');
RESET ROLE;
UPDATE public.organization_memberships SET role='owner' WHERE organization_id=r5_test.org_a() AND user_id=r5_test.owner_a();
SET ROLE authenticated;
SELECT r5_test.expect('SELECT mate_private.r5_review_payload(r5_test.owner_a(),r5_test.org_a(),r5_test.id(1))','42501',NULL,'authenticated-no-direct-review-function');
SELECT r5_test.expect('SELECT * FROM mate_private.r5_receipts','42501',NULL,'authenticated-no-direct-receipts');
RESET ROLE;
SET ROLE service_role;
SELECT r5_test.expect('SELECT r5_test.approve(1,1,repeat(''0'',64))','42501',NULL,'legacy-service-role-no-approval');
SELECT r5_test.expect('SELECT * FROM mate_private.r5_receipts','42501',NULL,'legacy-service-role-no-receipts');
RESET ROLE;
DO $$ BEGIN
 IF (SELECT count(*) FROM mate_private.r5_receipts)<>1
 OR NOT EXISTS(SELECT 1 FROM mate_private.r5_receipts WHERE draft=r5_test.id(11) AND body='Follow up' AND digest=(SELECT digest FROM r5_test.cases WHERE n=11))
 OR (SELECT count(*) FROM mate_private.r5_approvals)<>15
 THEN RAISE EXCEPTION 'R5 denial side effect or receipt binding'; END IF;
END $$;
SELECT 'R5_PASS approval binding, verdict, role isolation, current membership, expiry, rollback and replay';
