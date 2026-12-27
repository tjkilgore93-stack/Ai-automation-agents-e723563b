"""Disposable PG17 only; tests actual founder/proof lock races through authenticated role."""
import importlib.util, pathlib, sys, json
spec=importlib.util.spec_from_file_location("prior",pathlib.Path(__file__).with_name("approval-races.py"))
prior=importlib.util.module_from_spec(spec);spec.loader.exec_module(prior)
pg=prior.Pg(sys.argv[1]);q=prior.quoted;args=prior.args;require=prior.require
A,OA=prior.A,prior.OA
source='30000000-0000-4000-8000-000000000096'
pg.sql("INSERT INTO public.workspace_roles(user_id,role,status) VALUES("+args(OA,'founder','active')+");")
pg.sql("INSERT INTO public.crm_lead_sources(id,organization_id,name,source_key_hash,enabled,allowed_origins) VALUES("+args(source,A,'Synthetic founder race','6'*64,True)+",ARRAY['https://a.example']);")
session="SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub',"+q(OA)+",true);"
def authed(sql):
 out=pg.sql("BEGIN; "+session+sql+" COMMIT;")
 return out.splitlines()[-1]
def setup(i):
 lead='40000000-0000-4000-8000-0000000000a'+str(i)
 proof='90000000-0000-4000-8000-0000000000a'+str(i)
 email='founder-race-'+str(i)+'@example.invalid'
 pg.sql("INSERT INTO public.crm_leads(id,organization_id,source_id,event_key,email,origin,service_consent) VALUES("+args(lead,A,source,'founder-race-event-0'+str(i),email,'https://a.example',True)+");")
 pg.sql("INSERT INTO outreach_private.contact_state(organization_id,recipient,revision,eligible,evidence_id) VALUES("+args(A,email,1,True,proof)+");")
 pg.sql("INSERT INTO outreach_private.subscription_proof(id,organization_id,recipient,contact_revision,channel,source,status,source_digest,verified_at,valid_until) VALUES("+args(proof,A,email,1,'email','hubspot','subscribed','a'*64)+",clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 hour');")
 d=json.loads(authed("SELECT public.hf_review_save("+args(A,lead,0,'Synthetic subject','Synthetic body')+");"))
 return lead,proof,d
def approval(lead,d):
 return session+"SELECT public.hf_review_approve("+args(A,lead,d['id'],d['fingerprint'])+");"
def no_approval(d):
 require(pg.sql("SELECT count(*) FROM outreach_private.approvals WHERE draft_id="+q(d['id'])+";")=="0","unexpected review row")
lead,proof,d=setup(1)
pg.race("global founder suspension defeats authenticated approval","UPDATE public.workspace_roles SET status='suspended' WHERE user_id="+q(OA)+";",approval(lead,d),"42501",holder_role=False,waiter_role=False)
no_approval(d)
pg.sql("UPDATE public.workspace_roles SET status='active' WHERE user_id="+q(OA)+";")
lead,proof,d=setup(2)
pg.race("proof expiry update defeats authenticated approval","UPDATE outreach_private.subscription_proof SET verified_at=clock_timestamp()-interval '2 hours',valid_until=clock_timestamp()-interval '1 hour' WHERE id="+q(proof)+";",approval(lead,d),"42501",holder_role=False,waiter_role=False)
no_approval(d)
lead,proof,d=setup(3)
pg.race("proof deletion defeats authenticated approval","DELETE FROM outreach_private.subscription_proof WHERE id="+q(proof)+";",approval(lead,d),"42501",holder_role=False,waiter_role=False)
no_approval(d)
print("PASS: three authenticated founder/proof lock-contention cases, no send capability",flush=True)
