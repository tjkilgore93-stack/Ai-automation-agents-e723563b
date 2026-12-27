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
let currentRole='founder',status='held',reviewRecorded=false,revision=1,wrongResult=false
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
test('compiled PostgreSQL register adapter over loopback RPC mock, synthetic data only',{timeout:120000},async t=>{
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
   if(name==='hf_prospect_register_read'){
    if(body.p_org!==org||currentRole!=='founder')return respond({code:'42501',message:'synthetic denied'},403)
    const rows=[{id:'SYN-1',business:'Synthetic PostgreSQL prospect',sector:'HVAC',channel:'email',disposition:'HOLD',reason:'SUBSCRIPTION_OBSERVED_REVIEW_REQUIRED',providerStatus:'subscribed',canSend:false,canApprove:false,canIssueProof:false}]
    return respond({organizationId:wrongResult?actor:org,rows,canSend:false,canApprove:false,canIssueProof:false})
   }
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
 const child=spawn(process.execPath,['node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p','54392'],{cwd:'auth-app',env:{PATH:process.env.PATH,HOME:process.env.HOME,NEXT_PUBLIC_SUPABASE_URL:'http://127.0.0.1:54391',NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_ci_placeholder',HYPERFYA_OUTREACH_REVIEW_UI:'true',HYPERFYA_PROSPECT_REGISTER_UI:'true',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe']})
 child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d)
 t.after(async()=>{if(child.exitCode===null){child.kill();await Promise.race([new Promise(ok=>child.once('exit',ok)),delay(3000)]);if(child.exitCode===null)child.kill('SIGKILL')}server.closeAllConnections();await new Promise(ok=>server.close(ok))})
 const url=origin+path+'?'+new URLSearchParams({organizationId:org})
 const get=(u=url,cookieValue=cookie)=>fetch(u,{headers:cookieValue?{cookie:cookieValue}:{},redirect:'manual',signal:AbortSignal.timeout(8000)})
 let r
 for(let i=0;i<60;i++){if(child.exitCode!==null)break;try{r=await get(url,'');break}catch{await delay(500)}}
 assert.ok(r,'Next start failed: '+logs.slice(-2000))
 assert.notEqual(r.status,200,'anonymous dashboard must not serve review');assert.doesNotMatch(await r.text(),/Synthetic prospect 01/)
 assert.equal(calls.length,0)
 currentRole='employee';r=await get();assert.ok([302,303,307,308].includes(r.status),'employee redirect '+r.status+' '+(await r.text()).slice(0,300));assert.equal(calls.length,0)
 currentRole='founder';r=await get();assert.equal(r.status,200);let html=await r.text()
 assert.match(html,/Synthetic PostgreSQL prospect/);assert.doesNotMatch(html,/Record founder review|Save draft revision|>Send (?:message|email)</i)
 assert.deepEqual(calls,[{name:'hf_prospect_register_read',body:{p_org:org}}])
 const before=calls.length;r=await get(origin+path+'?'+new URLSearchParams({organizationId:actor}));assert.equal(r.status,200);html=await r.text()
 assert.match(html,/Prospect register unavailable/);assert.doesNotMatch(html,/Synthetic PostgreSQL prospect/);assert.equal(calls.length,before)
 wrongResult=true;r=await get();assert.equal(r.status,200);html=await r.text();assert.match(html,/Prospect register unavailable/);assert.doesNotMatch(html,/Synthetic PostgreSQL prospect/)
 wrongResult=false;currentRole='employee';const n=calls.length;r=await get();assert.ok([302,303,307,308].includes(r.status));assert.doesNotMatch(await r.text(),/Synthetic PostgreSQL prospect/);assert.equal(calls.length,n)
 console.log('PASS: compiled private register page and scoped read RPC adapter, mock provider only')
})
