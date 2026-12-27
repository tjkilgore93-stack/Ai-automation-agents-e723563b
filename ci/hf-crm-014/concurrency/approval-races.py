"""Review-only PG17 concurrency suite. No remote connections or actual sends."""
import json, os, pathlib, re, stat, subprocess, sys, tempfile, time, uuid

A = "10000000-0000-4000-8000-000000000001"
B = "10000000-0000-4000-8000-000000000002"
OA = "20000000-0000-4000-8000-000000000001"
OB = "20000000-0000-4000-8000-000000000002"
E = "90000000-0000-4000-8000-000000000001"
SOURCE = "30000000-0000-4000-8000-000000000089"
PORT = "55439"

def quoted(v):
    return "'" + str(v).replace("'", "''") + "'"

def args(*items):
    return ",".join("NULL" if x is None else "true" if x is True else "false" if x is False else str(x) if type(x) is int else quoted(x) for x in items)

def call(name,*items):
    assert name in ["record_contact","save_draft","approve_draft"]
    return "SELECT outreach_private."+name+"("+args(*items)+");"

def require(condition, message):
    if not condition:
        raise AssertionError(message)

def validate_socket(path):
    path = pathlib.Path(path)
    require(path.is_absolute() and path.parent == pathlib.Path("/tmp") and path.name.startswith("hf-crm-013-pg."), "refusing non-fixture socket")
    require(path.resolve() == path and path.stat().st_uid == os.getuid() and stat.S_IMODE(path.stat().st_mode) == 0o700, "unsafe fixture path")
    require((path/"fixture-marker").read_text().strip() == "HF-CRM-013-disposable", "fixture marker absent")
    require(stat.S_ISSOCK((path/(".s.PGSQL."+PORT)).stat().st_mode), "private socket absent")
    return path

class Pg:
    def __init__(self,path):
        self.path = validate_socket(path)
        self.base = ["psql","-X","-qAt","-v","ON_ERROR_STOP=1","-v","VERBOSITY=verbose","-h",str(self.path),"-p",PORT,"-U","hf_test","-d","postgres"]
        self.env = {"PATH":os.environ["PATH"],"LC_ALL":"C"}
        require(self.sql("SELECT current_user || ':' || current_database() || ':' || current_setting('server_version_num')") .startswith("hf_test:postgres:17"), "wrong test identity/server")
        require(self.sql("SELECT inet_server_addr() IS NULL") == "t", "not a Unix socket")
    def sql(self, text, role=False):
        prefix = "SET ROLE service_role;\n" if role else ""
        p = subprocess.run(self.base,input=prefix+text,text=True,capture_output=True,env=self.env,timeout=15)
        if p.returncode:
            raise RuntimeError("SQL failed: "+p.stderr)
        return p.stdout.strip()
    def start(self, name, file):
        env = dict(self.env,PGAPPNAME=name)
        return subprocess.Popen(self.base,stdin=subprocess.PIPE,stdout=file,stderr=subprocess.STDOUT,env=env,text=True)
    def race(self, label, first, second, expected=None, holder_role=True, waiter_role=True):
        # Hold the first transaction open; do not release until PostgreSQL reports
        # a real blocking relationship. No sleep-based ordering assumption.
        token = uuid.uuid4().hex[:12]
        holder_name,waiter_name = "hf013-h-"+token,"hf013-w-"+token
        with tempfile.TemporaryDirectory(dir=self.path) as tmp:
            hpath,wpath = pathlib.Path(tmp)/"holder.log",pathlib.Path(tmp)/"waiter.log"
            with hpath.open("w") as hl,wpath.open("w") as wl:
                h=w=None
                try:
                    h=self.start(holder_name,hl)
                    h.stdin.write("BEGIN;\nSET LOCAL lock_timeout='10s';\n"+("SET LOCAL ROLE service_role;\n" if holder_role else "")+first+"\n\\echo HOLDER_READY\n");h.stdin.flush()
                    self.wait_until(lambda:"HOLDER_READY" in hpath.read_text(), lambda:h.poll() is not None, "holder not ready")
                    w=self.start(waiter_name,wl)
                    w.stdin.write("BEGIN;\nSET LOCAL lock_timeout='10s';\n"+("SET LOCAL ROLE service_role;\n" if waiter_role else "")+second+"\nCOMMIT;\n");w.stdin.close()
                    blocking = "SELECT EXISTS(SELECT 1 FROM pg_stat_activity w JOIN pg_stat_activity h ON h.pid=ANY(pg_blocking_pids(w.pid)) WHERE w.application_name="+quoted(waiter_name)+" AND h.application_name="+quoted(holder_name)+" AND w.wait_event_type='Lock');"
                    self.wait_until(lambda:self.sql(blocking)=="t",lambda:w.poll() is not None,"no actual PostgreSQL blocking observed")
                    h.stdin.write("COMMIT;\n\\q\n");h.stdin.flush();h.stdin.close()
                    hr=h.wait(timeout=15);wr=w.wait(timeout=15)
                    require(hr==0,"holder failure: "+hpath.read_text())
                    output=wpath.read_text()
                    if expected:
                        require(wr!=0 and re.search(r"ERROR:\s+"+expected+r":",output) is not None,"wrong waiter outcome: "+output)
                    else:
                        require(wr==0,"waiter failure: "+output)
                    print(json.dumps({"case":label,"observed_lock":True,"holder_exit":hr,"waiter_exit":wr,"expected_sqlstate":expected,"outcome":"PASS"}),flush=True)
                finally:
                    for p in (h,w):
                        if p is not None and p.poll() is None:
                            p.kill();p.wait(timeout=5)
    @staticmethod
    def wait_until(predicate,exited,message):
        end=time.monotonic()+7
        while time.monotonic()<end:
            if predicate():return
            if exited():break
            time.sleep(.05)
        raise RuntimeError(message)

def main(path):
    pg=Pg(path)
    pg.sql("INSERT INTO public.crm_lead_sources(id,organization_id,name,source_key_hash,enabled,allowed_origins,rate_limit_per_minute) VALUES("+args(SOURCE,A,"HF013 synthetic source","9"*64,True)+",ARRAY['https://a.example'],120);",role=True)
    def lead(case, suffix="1"):
        return pg.sql("SELECT public.create_integrated_organization_lead("+args("9"*64,"hf013-"+case+"-event-"+suffix,"https://a.example",None,None,case+"@example.invalid",None,None,None,None,True,False)+");",role=True)
    def eligible(l):
        require(pg.sql(call("record_contact",OA,A,l,0,True,None,E),role=True)=="1","initial eligibility")
    def draft(l,rev=0,subject="Synthetic draft"):
        return json.loads(pg.sql(call("save_draft",OA,A,l,rev,subject,"Synthetic body"),role=True))
    def approve(l,d):
        return call("approve_draft",OA,A,l,d["id"],d["fingerprint"])
    def count(sql,n):
        require(pg.sql(sql)==str(n),"unexpected durable count: "+sql)

    l=lead("edit-race");eligible(l);d=draft(l)
    pg.race("competing edits",call("save_draft",OA,A,l,1,"Winner","Synthetic"),call("save_draft",OA,A,l,1,"Loser","Synthetic"),"40001")
    count("SELECT count(*) FROM outreach_private.drafts WHERE lead_id="+quoted(l)+" AND revision=2 AND subject='Winner';",1)

    l=lead("approval-replay");eligible(l);d=draft(l)
    pg.race("identical approval replay",approve(l,d),approve(l,d))
    count("SELECT count(*) FROM outreach_private.approvals WHERE draft_id="+quoted(d["id"])+";",1)

    l=lead("stale-review");eligible(l);d=draft(l)
    pg.race("edit invalidates waiting approval",call("save_draft",OA,A,l,1,"New revision","Synthetic"),approve(l,d),"40001")
    count("SELECT count(*) FROM outreach_private.approvals WHERE draft_id="+quoted(d["id"])+";",0)

    l=lead("suppression-race");eligible(l);d=draft(l)
    pg.race("opt-out defeats waiting approval",call("record_contact",OA,A,l,1,False,"opt_out",E),approve(l,d),"40001")
    count("SELECT count(*) FROM outreach_private.approvals WHERE draft_id="+quoted(d["id"])+";",0)
    count("SELECT count(*) FROM outreach_private.contact_state WHERE organization_id="+quoted(A)+" AND recipient='suppression-race@example.invalid' AND NOT eligible AND stop_reason='opt_out';",1)

    l=lead("duplicate-race","1");l2=lead("duplicate-race","2");eligible(l)
    pg.race("canonical recipient duplicate draft",call("save_draft",OA,A,l,0,"Winner","Synthetic"),call("save_draft",OA,A,l2,0,"Loser","Synthetic"),"23505")
    count("SELECT count(*) FROM outreach_private.drafts WHERE organization_id="+quoted(A)+" AND recipient='duplicate-race@example.invalid';",1)

    l=lead("membership-revocation");eligible(l);d=draft(l)
    revocation="UPDATE public.organization_memberships SET status='suspended' WHERE organization_id="+quoted(A)+" AND user_id="+quoted(OA)+";"
    pg.race("membership revocation defeats waiting approval",revocation,approve(l,d),"42501",holder_role=False)
    count("SELECT count(*) FROM outreach_private.approvals WHERE draft_id="+quoted(d["id"])+";",0)
    pg.sql("UPDATE public.organization_memberships SET status='active' WHERE organization_id="+quoted(A)+" AND user_id="+quoted(OA)+";")

    l=lead("approval-before-stop");eligible(l);d=draft(l)
    pg.race("historical review remains after later bounce",approve(l,d),call("record_contact",OA,A,l,1,False,"bounce",E))
    count("SELECT count(*) FROM outreach_private.approvals a JOIN outreach_private.drafts d ON (a.organization_id,a.draft_id)=(d.organization_id,d.id) JOIN outreach_private.contact_state c ON (d.organization_id,d.recipient)=(c.organization_id,c.recipient) WHERE d.id="+quoted(d["id"])+" AND NOT c.eligible AND c.stop_reason='bounce' AND d.contact_revision<c.revision;",1)
    print("PASS: seven actual lock-contention cases and durable assertions; no send capability",flush=True)

if __name__=="__main__":
    if len(sys.argv)!=2:raise SystemExit("Usage: approval-races.py PRIVATE_FIXTURE_SOCKET")
    main(sys.argv[1])
