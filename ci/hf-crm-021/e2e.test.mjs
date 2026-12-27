import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer,request} from 'node:http'
import {spawn,execFileSync} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import {A,B,E,token,verifyAuth,sessionCookie} from './auth-fixture.mjs'
const secret=process.env.HF_CRM_021_SECRET,socket=process.env.HF_CRM_021_HTTP_SOCKET,container=process.env.HF_CRM_021_PG_CONTAINER
assert.ok(secret?.length>=32&&socket?.startsWith(process.env.RUNNER_TEMP+'/')&&container==='hf-crm-021-pg','disposable environment required')
const O='10000000-0000-4000-8000-000000000001',F='10000000-0000-4000-8000-000000000002'
const bearer=(sub,overrides)=>'Bearer '+token(secret,sub,overrides)
const execSql=sql=>execFileSync('docker',['exec','--user','postgres',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-h','/fixture-pg','-p','55439','-U','hf_test','-d','postgres','-c',sql],{encoding:'utf8',timeout:10000}).trim()
const api=(path,{authorization,method='GET',body,headers={}}={})=>new Promise((resolve,reject)=>{
 const req=request({socketPath:socket,path,method,headers:{...(authorization?{authorization}:{}),...(body?{'content-type':'application/json'}:{}),...headers},timeout:8000},res=>{
  let s='';res.setEncoding('utf8');res.on('data',v=>s+=v);res.on('end',()=>{let json;try{json=JSON.parse(s)}catch{json=null}resolve({status:res.statusCode,json,text:s})})
 });req.on('error',reject);req.on('timeout',()=>req.destroy(Error('socket timeout')));req.end(body?JSON.stringify(body):undefined)
})
const rpc=(auth,org)=>api('/rpc/hf_prospect_register_read',{authorization:auth,method:'POST',body:{p_org:org}})
const count=()=>execSql("SELECT count(*)||':'||(SELECT count(*) FROM outreach_private.subscription_proof)||':'||(SELECT count(*) FROM outreach_private.drafts) FROM prospect_private.prospects")
test('compiled dashboard -> independently JWT-verifying PostgREST -> actual PostgreSQL RLS',{timeout:120000},async t=>{
 let ready=false
 for(let i=0;i<60;i++){try{const r=await api('/workspace_roles?select=role',{authorization:bearer(A)});if(r.status===200){ready=true;break}}catch{}await delay(500)}
 assert.ok(ready,'PostgREST database readiness failed')
 const before=count(),authz=bearer(A),other=bearer(B),emp=bearer(E)
 const result=await rpc(authz,O);assert.equal(result.status,200,result.text);assert.equal(result.json.organizationId,O);assert.equal(result.json.rows.length,2);assert.equal(result.json.rows.find(x=>x.id==='SYN-A').providerStatus,'subscribed');assert.equal(result.json.rows.find(x=>x.id==='SYN-STOP').disposition,'SUPPRESS');assert.equal(result.json.canSend,false);assert.equal(result.json.canApprove,false);assert.equal(result.json.canIssueProof,false);assert.doesNotMatch(result.text,/@example.invalid|digest|Synthetic database prospect B/)
 const deny=async(r,caption)=>{const x=await r;assert.ok([401,403,404,406].includes(x.status),caption+': '+x.status+' '+x.text.slice(0,200));assert.doesNotMatch(x.text,/Synthetic database prospect [AB]/)}
 await deny(rpc(authz,F),'direct foreign RPC');await deny(rpc(emp,O),'employee owner RPC');await deny(rpc(undefined,O),'anonymous RPC')
 await deny(rpc('Bearer '+token('forged-key',A),O),'forged JWT signature')
 await deny(rpc(bearer(A,{exp:1}),O),'expired JWT')
 await deny(rpc(bearer(A,{aud:'not-authenticated'}),O),'wrong JWT audience')
 await deny(rpc(bearer(A,{role:'service_role'}),O),'ungranted service role')
 await deny(api('/prospects',{authorization:authz,headers:{'Accept-Profile':'prospect_private'}}),'private schema exposure')
 await deny(api('/workspace_roles?user_id=eq.'+A,{authorization:authz,method:'PATCH',body:{status:'suspended'}}),'direct role mutation')
 const otherResult=await rpc(other,F);assert.equal(otherResult.status,200,otherResult.text);assert.match(otherResult.text,/Synthetic database prospect B/);assert.doesNotMatch(otherResult.text,/Synthetic database prospect A/)
 const calls=[];let verifiedAuth=0
 const server=createServer(async(req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1')
  if(u.pathname==='/auth/v1/.well-known/jwks.json'){res.setHeader('content-type','application/json');return res.end('{"keys":[]}')}
  if(u.pathname==='/auth/v1/user'){
   const c=verifyAuth(secret,req.headers.authorization)
   res.setHeader('content-type','application/json')
   if(!c){res.statusCode=401;return res.end(JSON.stringify({code:'bad_jwt',msg:'Invalid synthetic token'}))}
   verifiedAuth++;return res.end(JSON.stringify({id:c.sub,aud:c.aud,role:c.role,email:c.email,app_metadata:{provider:'email'},user_metadata:{},created_at:'2026-01-01T00:00:00Z'}))
  }
  if(u.pathname.startsWith('/rest/v1/')){
   const path=u.pathname.slice('/rest/v1'.length)+u.search
   calls.push({method:req.method,path:u.pathname})
   // Forward request and status exactly, including JWT; never manufacture database response.
   const headers={...req.headers};delete headers.host;delete headers.connection
   const upstream=request({socketPath:socket,path,method:req.method,headers,timeout:8000},reply=>{const h={...reply.headers};delete h.connection;res.writeHead(reply.statusCode,h);reply.pipe(res)})
   upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end('fixture upstream unavailable')})
   upstream.on('timeout',()=>upstream.destroy());req.pipe(upstream);return
  }
  res.writeHead(404);res.end('unhandled synthetic fixture route')
 })
 await new Promise((ok,bad)=>{server.once('error',bad);server.listen(54391,'127.0.0.1',ok)})
 let logs=''
 const child=spawn(process.execPath,['node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p','54392'],{cwd:'auth-app',env:{PATH:process.env.PATH,HOME:process.env.HOME,NEXT_PUBLIC_SUPABASE_URL:'http://127.0.0.1:54391',NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_ci_placeholder',HYPERFYA_OUTREACH_REVIEW_UI:'true',HYPERFYA_PROSPECT_REGISTER_UI:'true',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe']})
 child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d)
 t.after(async()=>{if(child.exitCode===null){child.kill();await Promise.race([new Promise(ok=>child.once('exit',ok)),delay(3000)]);if(child.exitCode===null)child.kill('SIGKILL')}server.closeAllConnections();await new Promise(ok=>server.close(ok))})
 const url=org=>'http://127.0.0.1:54392/dashboard/outreach-review?organizationId='+org
 const page=(org,ck)=>fetch(url(org),{headers:ck?{cookie:ck}:{},redirect:'manual',signal:AbortSignal.timeout(8000)})
 let r
 for(let i=0;i<60;i++){if(child.exitCode!==null)break;try{r=await page(O);break}catch{await delay(500)}}
 assert.ok(r,'Next start failed: '+logs.slice(-2000))
 assert.notEqual(r.status,200);assert.doesNotMatch(await r.text(),/Synthetic database prospect A/)
 r=await page(O,sessionCookie(secret,A));assert.equal(r.status,200,logs.slice(-2000));let html=await r.text()
 assert.match(html,/Synthetic database prospect A/);assert.match(html,/Synthetic stopped prospect/);assert.doesNotMatch(html,/Synthetic database prospect B|Record founder review|Save draft revision|a@example.invalid/)
 assert.ok(verifiedAuth>0,'auth verification endpoint not exercised')
 assert.ok(calls.some(x=>x.method==='POST'&&x.path==='/rest/v1/rpc/hf_prospect_register_read'))
 r=await page(F,sessionCookie(secret,A));html=await r.text();assert.doesNotMatch(html,/Synthetic database prospect [AB]/);assert.match(html,/Prospect register unavailable/)
 r=await page(F,sessionCookie(secret,B));assert.equal(r.status,200);html=await r.text();assert.match(html,/Synthetic database prospect B/);assert.doesNotMatch(html,/Synthetic database prospect A/)
 r=await page(O,sessionCookie(secret,E));assert.notEqual(r.status,200);assert.doesNotMatch(await r.text(),/Synthetic database prospect A/)
 r=await page(O,sessionCookie(secret,A,token('bad',A)));assert.notEqual(r.status,200);assert.doesNotMatch(await r.text(),/Synthetic database prospect A/)
 // Deliberate isolated administrator fixture change; proves UI is backed by actual live fixture rows.
 execSql("UPDATE prospect_private.prospects SET business='Synthetic changed by database fixture',stop_reason='reply' WHERE organization_id='"+O+"' AND id='SYN-A'")
 r=await page(O,sessionCookie(secret,A));assert.equal(r.status,200);html=await r.text();assert.match(html,/Synthetic changed by database fixture/);assert.doesNotMatch(html,/Synthetic database prospect A/);assert.match(html,/Suppressed/)
 assert.equal((await rpc(authz,O)).json.rows.find(x=>x.id==='SYN-A').disposition,'SUPPRESS')
 execSql("UPDATE public.organization_memberships SET status='suspended' WHERE organization_id='"+O+"' AND user_id='"+A+"'")
 await deny(rpc(authz,O),'revoked membership RPC')
 r=await page(O,sessionCookie(secret,A));assert.doesNotMatch(await r.text(),/Synthetic changed by database fixture/)
 execSql("UPDATE public.organization_memberships SET status='active' WHERE organization_id='"+O+"' AND user_id='"+A+"'; UPDATE public.workspace_roles SET status='suspended' WHERE user_id='"+A+"'")
 await deny(rpc(authz,O),'suspended founder RPC')
 r=await page(O,sessionCookie(secret,A));assert.notEqual(r.status,200);assert.doesNotMatch(await r.text(),/Synthetic changed by database fixture/)
 assert.equal(count(),before,'fixture row counts or proof/draft counts changed')
 console.log('PASS: compiled dashboard -> authentic signed synthetic JWT -> real PostgREST -> PG17 RLS; cross-tenant, denied writes, revocation, DB change visible, no proof/draft creation')
})
