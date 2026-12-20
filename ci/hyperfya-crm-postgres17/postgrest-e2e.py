"""Test-only loopback transport bridge. Never use as a production API."""
import base64
import hmac
import contextlib
import hashlib
import http.client
import http.server
import json
import os
from pathlib import Path
import re
import ssl
import subprocess
import sys
import threading
import time

from intake import Intake
from secure_sync import HTTPS, Receipts

ROOT = Path(sys.argv[1])
SECRET = 'ci-e2e-secret-'.ljust(48, 's')
TOKEN_A = 'ci-e2e-source-a-'.ljust(48, 'a')
TOKEN_B = 'ci-e2e-source-b-'.ljust(48, 'b')
JWT_SECRET = (ROOT/'jwt-secret').read_text().strip().encode()
REST_IP = (ROOT/'rest-ip').read_text().strip()
def jwt(role, sub=None, secret=JWT_SECRET):
    def b64(value): return base64.urlsafe_b64encode(value).rstrip(b'=')
    header=b64(b'{"alg":"HS256","typ":"JWT"}')
    claims={'role':role,'exp':int(time.time())+600}
    if sub: claims['sub']=sub
    payload=b64(json.dumps(claims,separators=(',',':')).encode())
    sig=b64(hmac.new(secret,header+b'.'+payload,hashlib.sha256).digest())
    return (header+b'.'+payload+b'.'+sig).decode()
KEY = jwt('service_role')
ORG_A = '10000000-0000-4000-8000-000000000001'
ORG_B = '10000000-0000-4000-8000-000000000002'
PATH = '/api/integrations/lead-intake'
ENDPOINT = 'https://127.0.0.1:54393' + PATH
FIELDS = ['p_source_key_hash','p_idempotency_key','p_origin','p_first_name','p_last_name',
          'p_email','p_phone','p_company','p_service_requested','p_message',
          'p_service_consent','p_marketing_consent']

def sql(statement, **variables):
    args = ['docker','exec','-i','hf-crm-e2e','psql','-X','-qAt',
            '-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose','-h','/tmp',
            '-p','55439','-U','hf_test','-d','postgres']
    for k,v in variables.items():
        args.extend(['-v',k+'='+v])
    return subprocess.run(args,input=statement,text=True,capture_output=True,timeout=15)

def query(statement, **variables):
    result = sql(statement,**variables)
    if result.returncode:
        raise RuntimeError('test SQL failed: '+result.stderr[:500])
    return result.stdout.strip()

def hash_token(token):
    return hashlib.sha256(token.encode()).hexdigest()

query("""SET ROLE service_role;
INSERT INTO public.crm_lead_sources(organization_id,name,source_key_hash,enabled,allowed_origins)
VALUES (:'org_a','E2E A',:'hash_a',true,ARRAY['https://a.example']),
       (:'org_b','E2E B',:'hash_b',true,ARRAY['https://b.example']);""",
       org_a=ORG_A,org_b=ORG_B,hash_a=hash_token(TOKEN_A),hash_b=hash_token(TOKEN_B))

# Path-only gateway shim: no SQL execution, role switching, or response fabrication.
# PostgREST itself validates JWTs, maps named parameters and executes RPCs.
calls=[]
class Bridge(http.server.BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_POST(self):
        if self.path!='/rest/v1/rpc/create_integrated_organization_lead':
            self.send_error(404); return
        n=int(self.headers.get('Content-Length','0'))
        if not 0<n<=20000: self.send_error(413); return
        calls.append(1)
        upstream=http.client.HTTPConnection(REST_IP,3000,timeout=10)
        try:
            forwarded={k:self.headers[k] for k in ('Authorization','Content-Type') if k in self.headers}
            upstream.request('POST','/rpc/create_integrated_organization_lead',self.rfile.read(n),forwarded)
            response=upstream.getresponse(); body=response.read(20000)
            self.send_response(response.status)
            self.send_header('Content-Type',response.getheader('Content-Type','application/json'))
            self.send_header('Content-Length',str(len(body))); self.end_headers(); self.wfile.write(body)
        finally: upstream.close()

def rest(method,path,token=None,data=None):
    conn=http.client.HTTPConnection(REST_IP,3000,timeout=10)
    headers={'Content-Type':'application/json'}
    if token: headers['Authorization']='Bearer '+token
    try:
        conn.request(method,path, None if data is None else json.dumps(data),headers)
        response=conn.getresponse(); body=response.read(20000)
        return response.status,json.loads(body)
    finally: conn.close()

class TLSProxy(http.server.BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_POST(self):
        if self.path!=PATH: self.send_error(404); return
        n=int(self.headers.get('Content-Length','0'))
        if not 0<n<=12000: self.send_error(413); return
        upstream=http.client.HTTPConnection('127.0.0.1',54392,timeout=10)
        try:
            upstream.request('POST',PATH,self.rfile.read(n),{k:self.headers[k] for k in ('Authorization','Origin','Idempotency-Key','Content-Type')})
            response=upstream.getresponse(); body=response.read(20000)
            self.send_response(response.status)
            self.send_header('Content-Type',response.getheader('Content-Type','application/json'))
            self.send_header('Content-Length',str(len(body))); self.end_headers(); self.wfile.write(body)
        finally: upstream.close()

@contextlib.contextmanager
def server(handler,port,tls=False):
    s=http.server.ThreadingHTTPServer(('127.0.0.1',port),handler)
    if tls:
        ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(ROOT/'cert.pem',ROOT/'key.pem')
        s.socket=ctx.wrap_socket(s.socket,server_side=True)
    worker=threading.Thread(target=s.serve_forever,daemon=True); worker.start()
    try: yield
    finally: s.shutdown(); s.server_close(); worker.join(timeout=5)

ctx=ssl.create_default_context(cafile=str(ROOT/'cert.pem'))
transport=HTTPS(ENDPOINT,timeout=15,context=ctx)
def client(token=TOKEN_A,origin='https://a.example',secret=SECRET):
    return Intake(transport,secret,token,origin)

def check_count(count):
    assert query('SELECT count(*) FROM public.crm_leads;')==str(count)
    assert query('SELECT count(*) FROM public.crm_lead_events;')==str(count)

with server(Bridge,54391), server(TLSProxy,54393,True), (ROOT/'next.log').open('w+') as log:
    env={**os.environ,'NEXT_PUBLIC_SUPABASE_URL':'http://127.0.0.1:54391',
         'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY':'sb_publishable_ci_placeholder',
         'SUPABASE_SECRET_KEY':'','SUPABASE_SERVICE_ROLE_KEY':KEY,'HYPERFYA_LEAD_INGEST_SECRET':SECRET,'NEXT_TELEMETRY_DISABLED':'1'}
    proc=subprocess.Popen(['node','node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p','54392'],cwd='apps/auth',env=env,stdout=log,stderr=subprocess.STDOUT)
    try:
        row={'event_id':'e2e-python-event-0001','email':' SAMPLE@example.invalid ','firstName':'Jamie','consent':True,'marketingConsent':False}
        for _ in range(50):
            if proc.poll() is not None: break
            status,_=client(secret='wrong-ci-secret-'.ljust(48,'x')).submit(row,apply=True)
            if status=='denied': break
            time.sleep(.5)
        else: raise AssertionError('Next.js route never ready')
        assert proc.poll() is None
        assert len(calls)==0
        check_count(0)
        a=client()
        receipts=Receipts(ROOT/'receipts-a',ENDPOINT,a)
        assert receipts.submit(row)==('planned',None)
        check_count(0)
        status,lead_id=receipts.submit(row,apply=True)
        assert status=='accepted' and lead_id
        assert query("SELECT id FROM public.crm_leads;")==lead_id
        check_count(1)
        assert query("SELECT count(*) FROM public.crm_leads WHERE organization_id=:'org' AND email='sample@example.invalid' AND service_consent AND NOT marketing_consent;",org=ORG_A)=='1'
        assert receipts.submit(row,apply=True)==('already_accepted',lead_id)
        assert len(calls)==1
        assert a.submit(row,apply=True)==('accepted',lead_id) # actual server replay
        check_count(1)
        assert a.submit({**row,'firstName':'Changed'},apply=True)==('rejected',None)
        assert client(origin='https://b.example').submit(row,apply=True)==('denied',None)
        assert client(token='unknown-source-'.ljust(48,'z')).submit(row,apply=True)==('denied',None)
        try: a.submit({**row,'consent':False},apply=True)
        except ValueError: pass
        else: raise AssertionError('missing consent accepted by client')
        check_count(1)
        b=client(TOKEN_B,'https://b.example')
        status,other=b.submit({**row,'marketingConsent':True},apply=True)
        assert status=='accepted' and other!=lead_id
        check_count(2)
        assert query("SELECT count(*) FROM public.crm_leads WHERE organization_id=:'org' AND marketing_consent AND service_consent;",org=ORG_B)=='1'
        for user,expected in [('20000000-0000-4000-8000-000000000001',lead_id),('20000000-0000-4000-8000-000000000002',other)]:
            visible=query("SET ROLE authenticated;\nSET request.jwt.claim.sub TO :'uid';\nSELECT id FROM public.crm_leads;",uid=user)
            assert visible==expected
        assert query("SET ROLE authenticated;\nSET request.jwt.claim.sub TO '20000000-0000-4000-8000-000000000003';\nSELECT count(*) FROM public.crm_leads;")=='0'
        # Real PostgREST role/JWT tests, not SQL SET ROLE substitutes.
        a_jwt=jwt('authenticated','20000000-0000-4000-8000-000000000001')
        b_jwt=jwt('authenticated','20000000-0000-4000-8000-000000000002')
        suspended=jwt('authenticated','20000000-0000-4000-8000-000000000003')
        for signed,expected in [(a_jwt,[{'id':lead_id}]),(b_jwt,[{'id':other}]),(suspended,[])]:
            status,body=rest('GET','/crm_leads?select=id',signed)
            assert (status,body)==(200,expected),(status,body)
        assert rest('GET','/crm_leads?select=id')[0] in (401,403)
        forged=jwt('authenticated','20000000-0000-4000-8000-000000000001',b'wrong-signing-secret-that-is-at-least-32-bytes')
        assert rest('GET','/crm_leads?select=id',forged)[0]==401
        assert rest('GET','/crm_lead_sources?select=source_key_hash',a_jwt)[0] in (401,403)
        rpc_data={field:None for field in FIELDS}
        rpc_data.update(p_source_key_hash=hash_token(TOKEN_A),p_idempotency_key='forbidden-event-0001',p_origin='https://a.example',p_email='sample@example.invalid',p_service_consent=True,p_marketing_consent=False)
        for signed in (None,a_jwt,b_jwt):
            assert rest('POST','/rpc/create_integrated_organization_lead',signed,rpc_data)[0] in (401,403,404)
        check_count(2)
        print('PASS: real PostgREST JWT verification, role grants, named RPC arguments, Python HTTPS, compiled Next.js, replay, consent and two-organization RLS.')

    finally:
        proc.terminate()
        try: proc.wait(timeout=5)
        except subprocess.TimeoutExpired: proc.kill(); proc.wait()
