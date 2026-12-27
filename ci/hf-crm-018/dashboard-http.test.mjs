import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {createHmac} from 'node:crypto'
import {spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
const actor='20000000-0000-4000-8000-000000000001',org='10000000-0000-4000-8000-000000000001',lead='40000000-0000-4000-8000-000000000095',draft='50000000-0000-4000-8000-000000000095',hash='a'.repeat(64)
const origin='http://127.0.0.1:54392',path='/dashboard/outreach-review'
const b64=x=>Buffer.from(JSON.stringify(x)).toString('base64url')
const now=Math.floor(Date.now()/1000)
const user={id:actor,aud:'authenticated',role:'authenticated',email:'founder@example.invalid',app_metadata:{provider:'email'},user_metadata:{},created_at:new Date().toISOString()}
const unsigned=b64({alg:'HS256',typ:'JWT'})+'.'+b64({sub:actor,aud:'authenticated',role:'authenticated',email:user.email,iat:now,exp:now+3600,iss:'http://127.0.0.1:54391/auth/v1'})
const token=unsigned+'.'+createHmac('sha256','synthetic-fixture-key-not-production').update(unsigned).digest('base64url')
const cookie='sb-127-auth-token=base64-'+b64({access_token:token,refresh_token:'synthetic-refresh-token',expires_at:now+3600,expires_in:3600,token_type:'bearer',user})
let currentRole='founder',status='held',reviewRecorded=false,revision=1
const calls=[]
const saved=()=>({id:draft,revision,recipient:'pilot@example.invalid',subject:'Synthetic subject',body:'Synthetic body',fingerprint:hash,current:true,reviewRecorded})
const scope={organizationId:org,leadId:lead,canSend:false}
function actionName(html,caption) {
 const form=[...html.matchAll(/<form\b[\s\S]*?<\/form>/g)].map(x=>x[0]).find(x=>x.includes(caption))
 assert.ok(form,'missing form '+caption)
 const name=form.match(/name="(\$ACTION_ID_[^"]+)"/)?.[1]
 assert.ok(name,'missing unbound action identifier '+caption)
 return name
}
test('compiled authenticated dashboard and actual server actions over loopback, mock Supabase only',{timeout:120000},async t=>{
 const server=createServer(async(req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1');let raw='';for await(const c of req)raw+=c
  res.setHeader('content-type','application/json')
  const respond=(x,code=200)=>{res.statusCode=code;res.end(JSON.stringify(x))}
  if(req.headers.authorization!=='Bearer '+token)return respond({message:'synthetic unauthorized',code:'bad_jwt'},401)
  if(u.pathname==='/auth/v1/user')return respond(user)
  if(u.pathname==='/rest/v1/workspace_roles')return respond({role:currentRole,status:'active'})
  if(u.pathname==='/rest/v1/organization_memberships')return respond([{role:'owner',status:'active',organization:{id:org,name:'Synthetic workspace'}}])
  if(u.pathname.startsWith('/rest/v1/rpc/')){
   const name=u.pathname.split('/').at(-1),body=JSON.parse(raw)
   calls.push({name,body})
   if(body.p_org!==org||body.p_lead!==lead||currentRole!=='founder')return respond({code:'42501',message:'synthetic denied'},403)
   if(name==='hf_review_read')return respond({...scope,status,draft:status==='held'?null:saved()})
   if(name==='hf_review_save'&&status==='ready'){revision++;return respond({...scope,...saved()})}
   if(name==='hf_review_approve'&&status==='ready'&&body.p_draft===draft&&body.p_fingerprint===hash){reviewRecorded=true;return respond({...scope,id:draft,revision,reviewRecorded:true})}
   return respond({code:'42501',message:'synthetic denied'},403)
  }
  return respond({code:'PGRST404',message:'unexpected fixture path'},404)
 })
 await new Promise((ok,bad)=>{server.once('error',bad);server.listen(54391,'127.0.0.1',ok)})
 let logs=''
 const child=spawn(process.execPath,['node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p','54392'],{cwd:'auth-app',env:{PATH:process.env.PATH,HOME:process.env.HOME,NEXT_PUBLIC_SUPABASE_URL:'http://127.0.0.1:54391',NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_ci_placeholder',HYPERFYA_OUTREACH_REVIEW_UI:'true',HYPERFYA_CI_SYNTHETIC_REGISTER:'true',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe']})
 child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d)
 t.after(async()=>{if(child.exitCode===null){child.kill();await Promise.race([new Promise(ok=>child.once('exit',ok)),delay(3000)]);if(child.exitCode===null)child.kill('SIGKILL')}server.closeAllConnections();await new Promise(ok=>server.close(ok))})
 const url=origin+path+'?'+new URLSearchParams({organizationId:org,leadId:lead})
 const get=(u=url,cookieValue=cookie)=>fetch(u,{headers:cookieValue?{cookie:cookieValue}:{},redirect:'manual',signal:AbortSignal.timeout(8000)})
 let r
 for(let i=0;i<60;i++){if(child.exitCode!==null)break;try{r=await get(url,'');break}catch{await delay(500)}}
 assert.ok(r,'Next start failed: '+logs.slice(-2000))
 assert.notEqual(r.status,200,'anonymous dashboard must not serve review');assert.doesNotMatch(await r.text(),/Synthetic prospect 01/)
 assert.equal(calls.length,0)
 currentRole='employee';r=await get();assert.ok([302,303,307,308].includes(r.status),'employee redirect '+r.status+' '+(await r.text()).slice(0,300));assert.equal(calls.length,0)
 currentRole='founder';r=await get();assert.equal(r.status,200,'founder status '+logs.slice(-1500));let html=await r.text()
 assert.match(html,/Held: current subscription evidence/);assert.doesNotMatch(html,/Record founder review|Save draft revision/)
 assert.equal(calls.at(-1).name,'hf_review_read')
 assert.match(html,/Founding Pilot prospect register/);assert.match(html,/Synthetic prospect 01/);assert.match(html,/Synthetic prospect 15/);assert.match(html,/14(?:<!-- -->)? held/);assert.match(html,/1(?:<!-- -->)? suppressed/);assert.match(html,/Held — verify channel/);assert.match(html,/Suppressed — stop signal/);assert.doesNotMatch(html,/synthetic-1@example.invalid/);
 const noLead=origin+path+'?'+new URLSearchParams({organizationId:org}); const noLeadCalls=calls.length; r=await get(noLead);assert.equal(r.status,200);html=await r.text();assert.match(html,/Synthetic prospect 01/);assert.doesNotMatch(html,/Record founder review|Save draft revision/);assert.equal(calls.length,noLeadCalls,'read-only register must not invoke review RPC');
 const n=calls.length;r=await get(origin+path+'?'+new URLSearchParams({organizationId:actor,leadId:lead}));assert.equal(r.status,200);html=await r.text();assert.match(html,/Review unavailable or changed/);assert.match(html,/Prospect register unavailable/);assert.doesNotMatch(html,/Synthetic prospect 01/);assert.equal(calls.length,n)
 status='ready';r=await get();html=await r.text();assert.match(html,/Synthetic subject/);assert.match(html,/Exact saved revision/);assert.match(html,/Record founder review/);assert.doesNotMatch(html,/>Send (?:message|email)</i)
 const post=async(name,fields)=>{const body=new FormData();body.set(name,'');for(const [k,v] of Object.entries(fields))body.set(k,v);return fetch(url,{method:'POST',redirect:'manual',headers:{cookie,origin},body,signal:AbortSignal.timeout(8000)})}
 const save=actionName(html,'Save draft revision')
 r=await post(save,{organizationId:org,leadId:lead,revision:'1',subject:'Synthetic edited',body:'Synthetic edited body'})
 assert.equal(r.status,303,'save status '+r.status+'; last RPC '+calls.at(-1)?.name+'; '+logs.slice(-1500))
 assert.deepEqual(calls.at(-1),{name:'hf_review_save',body:{p_org:org,p_lead:lead,p_revision:1,p_subject:'Synthetic edited',p_body:'Synthetic edited body'}})
 r=await get();html=await r.text();const approve=actionName(html,'Record founder review')
 r=await post(approve,{organizationId:org,leadId:lead,draftId:draft,fingerprint:hash,confirmed:'yes'})
 assert.equal(r.status,303,'approve status '+r.status+' '+logs.slice(-1500))
 assert.deepEqual(calls.at(-1),{name:'hf_review_approve',body:{p_org:org,p_lead:lead,p_draft:draft,p_fingerprint:hash}})
 r=await get();assert.match(await r.text(),/Current review recorded. Sending disabled/)
 const before=calls.length;currentRole='employee'
 r=await post(approve,{organizationId:org,leadId:lead,draftId:draft,fingerprint:hash,confirmed:'yes'})
 assert.ok([303,307,308].includes(r.status));assert.equal(calls.length,before,'revoked founder reached RPC')
 r=await get(noLead);assert.ok([302,303,307,308].includes(r.status));assert.doesNotMatch(await r.text(),/Synthetic prospect 01/);assert.equal(calls.length,before);
 console.log('PASS: real compiled Next proxy/page/server actions, synthetic authenticated session, employee/foreign denial, hold, exact draft save/review, role revocation; no sending')
})
