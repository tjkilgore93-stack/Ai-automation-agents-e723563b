"""Same non-networked disposable cluster; observe actual lock contention."""
import importlib.util,pathlib,sys
# Fixture runner copies this file into concurrency/ on execution; use sibling.
spec=importlib.util.spec_from_file_location("prior",pathlib.Path(__file__).with_name("approval-races.py"))
prior=importlib.util.module_from_spec(spec);spec.loader.exec_module(prior)
pg=prior.Pg(sys.argv[1]);q=prior.quoted
A,OA=prior.A,prior.OA
session="SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub',"+q(OA)+",true);"
read=session+"SELECT public.hf_prospect_register_read("+q(A)+");"
pg.race("register founder suspension","UPDATE public.workspace_roles SET status='suspended' WHERE user_id="+q(OA)+";",read,"42501",holder_role=False,waiter_role=False)
pg.sql("UPDATE public.workspace_roles SET status='active' WHERE user_id="+q(OA)+";")
pg.race("register organization membership revocation","UPDATE public.organization_memberships SET status='suspended' WHERE organization_id="+q(A)+" AND user_id="+q(OA)+";",read,"42501",holder_role=False,waiter_role=False)
pg.sql("UPDATE public.organization_memberships SET status='active' WHERE organization_id="+q(A)+" AND user_id="+q(OA)+";")
print("PASS: register authorization revocation lock races",flush=True)
