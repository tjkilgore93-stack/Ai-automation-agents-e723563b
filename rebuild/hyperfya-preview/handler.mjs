async function signupRef(user,email){
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([user,email])))
 return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')
}
const evidenceStatuses=['Unreviewed','Supported','Overstated','Contradicted','Insufficient']
function validEvidence(e){
 if(!e||typeof e!=='object'||Array.isArray(e)||Object.keys(e).length!==4||!evidenceStatuses.includes(e.verdict))return false
 const nonblank=(s,n)=>typeof s==='string'&&s.length<=n&&s.trim()===s&&s.length>0
 if(!nonblank(e.claim,400)||!nonblank(e.excerpt,1000)||!nonblank(e.url,1000))return false
 if(/[\s\u0000-\u001f\u007f]/u.test(e.url)||!/^https:\/\//i.test(e.url))return false
 try{const u=new URL(e.url);return u.protocol==='https:'&&Boolean(u.hostname)&&!u.username&&!u.password}catch{return false}
}
// Limit the stream before parsing; a text()/json() call would buffer an unbounded request.
async function readJSON(request,limit){
 const reader=request.body?.getReader()
 if(!reader)return {status:400}
 const decoder=new TextDecoder('utf-8',{fatal:true})
 let raw='',size=0
 try{
  while(true){
   const {done,value}=await reader.read()
   if(done)break
   size+=value.byteLength
   if(size>limit){void reader.cancel().catch(()=>{});return {status:413}}
   raw+=decoder.decode(value,{stream:true})
  }
  return {value:JSON.parse(raw+decoder.decode())}
 }catch{return {status:400}}
}
const sameEvidence=(a,b)=>!a&&!b||Boolean(a&&b&&['claim','excerpt','url','verdict'].every(k=>a[k]===b[k]))
export default {async fetch(request,env){
 const user=request.headers.get('oai-authenticated-user-id')
 const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}
 if(!user)return new Response('Sign in to open your private preview.',{status:401,headers})
 const path=new URL(request.url).pathname
 if(path.startsWith('/api/')){
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(user))
  const expected=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')
  if(request.headers.get('X-Preview-Account')!==expected)return Response.json({error:'account_changed'},{status:412,headers})
 }
 if(path==='/api/paper-search'){
  const reply=(value,status=200)=>Response.json(value,{headers,status})
  if(request.method!=='POST')return reply({},405)
  if(request.headers.get('origin')!==new URL(request.url).origin||
     request.headers.get('content-type')!=='application/json'||!request.headers.has('X-Preview-Account'))return reply({},403)
  if(env?.PAPER_SEARCH_ENABLED!=='true')return reply({error:'paper_search_disabled'},503)
  const parsed=await readJSON(request,1024)
  if(parsed.status)return reply({},parsed.status)
  const input=parsed.value
  const query=typeof input?.query==='string'?input.query.trim():''
  if(!input||Object.keys(input).length!==1||!query||query.length>160||/[\u0000-\u001f\u007f]/u.test(query))return reply({},422)
  const endpoint=new URL('https://www.ebi.ac.uk/europepmc/webservices/rest/search')
  endpoint.search=new URLSearchParams({query,format:'json',resultType:'lite',pageSize:'5'})
  try{
   const response=await fetch(endpoint,{headers:{Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(8000)})
   if(!response.ok)throw Error('upstream')
   const rows=(await response.json())?.resultList?.result
   if(!Array.isArray(rows))throw Error('invalid response')
   const results=rows.slice(0,5).flatMap(r=>{
    if(!r||typeof r.source!=='string'||!/^[A-Z]{2,8}$/.test(r.source)||typeof r.id!=='string'||!/^[A-Za-z0-9_-]{1,48}$/.test(r.id)||
       typeof r.title!=='string'||!r.title.trim())return []
    const title=r.title.trim().slice(0,300)
    return [{title,url:'https://europepmc.org/article/'+r.source+'/'+r.id,preprint:r.source==='PPR'}]
   })
   return reply({results})
  }catch{return reply({error:'paper_search_unavailable'},502)}
 }
 if(path==='/api/role-preview'){
  const reply=(data,status=200)=>Response.json(data,{headers,status})
  if(request.method!=='GET')return reply({},405)
  if(!env?.DB)return reply({},503)
  const q=new URL(request.url).searchParams
  if(!['workspace','person','rev'].every(k=>/^\d+$/.test(q.get(k)||'')))return reply({},400)
  const row=await env.DB.prepare('SELECT revision,payload FROM workspace_snapshots WHERE owner_id=?').bind(user).first()
  if(!row||row.revision!==Number(q.get('rev')))return reply({},409)
  const w=JSON.parse(row.payload)[Number(q.get('workspace'))],i=Number(q.get('person'))
  const person=w?.people?.[i]
  if(!person)return reply({},404)
  const role=person[1],jobs=w.jobs||[]
  const visible=role===0?jobs:role===1?jobs.filter(j=>j[1]===i+1):[]
  const counted=role===2?jobs:visible
  return reply({role:['Manager','Contributor','Viewer'][role],total:counted.length,completed:counted.filter(j=>j[2]).length,tasks:visible.map(j=>({title:j[0],done:j[2],due:j[3]||''}))})
 }
 if(path==='/api/reviews'){
  const reply=(v,status=200)=>Response.json(v,{headers,status})
  if(!env?.DB)return reply({},503)
  const db=env.DB
  if(!['GET','POST'].includes(request.method))return reply({},405)
  if(request.method==='POST'&&(request.headers.get('origin')!==new URL(request.url).origin||request.headers.get('content-type')!=='application/json'))return reply({},403)
  const row=await db.prepare('SELECT revision,payload FROM workspace_snapshots WHERE owner_id=?').bind(user).first()
  const spaces=row?JSON.parse(row.payload):[]
  if(request.method==='GET'){
   const refs=new Set()
   if(spaces.some(w=>w.crm?.some(r=>r.ref&&r.draft))){
    const entries=await db.prepare('SELECT email FROM preview_leads WHERE owner_id=?').bind(user).all()
    for(const e of entries.results)refs.add(await signupRef(user,e.email))
   }
   return reply({rev:row?.revision||0,workspaces:spaces.map(w=>(w.crm||[]).filter(r=>r.draft).map(r=>({
    id:r.id,status:r.status,canApprove:r.evidence?.verdict==='Supported',signup:r.ref?(refs.has(r.ref)?'updates-only':'missing'):'unlinked'
   })))})
  }
  const parsed=await readJSON(request,512)
  if(parsed.status)return reply({},parsed.status)
  const input=parsed.value
  const {workspace,id,decision,rev}=input||{}
  if(!Number.isInteger(workspace)||workspace<0||typeof id!=='string'||!['Approved','Rejected'].includes(decision))return reply({},422)
  if(!row||row.revision!==rev)return reply({},409)
  const w=spaces[workspace],r=w?.crm?.find(x=>x.id===id),d=w?.deals.find(x=>x[6]===id)
  if(!r||!d)return reply({},404)
  if(r.status!=='Pending'||!r.draft.trim())return reply({},409)
  if(decision==='Approved'&&r.evidence?.verdict!=='Supported')return reply({error:'evidence_not_supported'},422)
  r.status=decision;d[5]=decision==='Approved'
  r.events.unshift([new Date().toISOString(),'Draft '+decision.toLowerCase()+' · no delivery'])
  r.events=r.events.slice(0,40)
  const updated=await db.prepare('UPDATE workspace_snapshots SET revision=revision+1,payload=? WHERE owner_id=? AND revision=?').bind(JSON.stringify(spaces),user,rev).run()
  if(!updated.meta.changes)return reply({},409)
  return reply({rev:rev+1,spaces})
 }
 if(path==='/api/leads'||path==='/api/account'){
  const reply=(data,status=200)=>Response.json(data,{headers,status})
  const db=env?.DB,account=path==='/api/account'
  if(!db)return reply({},503)
  try{
   if(request.method==='GET'){
    if(account)return reply({account:await db.prepare('SELECT display_name,created_at FROM preview_accounts WHERE owner_id=?').bind(user).first()||null})
    const result=await db.prepare('SELECT email,purpose,consent_at FROM preview_leads WHERE owner_id=? ORDER BY consent_at DESC,email LIMIT 101').bind(user).all()
    const leads=await Promise.all(result.results.slice(0,100).map(async row=>{
     return {...row,ref:await signupRef(user,row.email)}
    }))
    return reply({leads,more:result.results.length>100})
   }
   if(request.headers.get('origin')!==new URL(request.url).origin||request.headers.get('content-type')!=='application/json')return reply({},403)
   if(request.method!=='POST'&&(account||request.method!=='DELETE'))return reply({},405)
   const parsed=await readJSON(request,1024)
   if(parsed.status)return reply({},parsed.status)
   const data=parsed.value
   if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).some(k=>!(account?['name']:['email','consent']).includes(k)))return reply({},400)
   if(account){
    const name=typeof data.name==='string'?data.name.trim():''
    if(!name||name.length>40)return reply({},422)
    await db.prepare('INSERT INTO preview_accounts(owner_id,display_name) VALUES(?,?) ON CONFLICT(owner_id) DO UPDATE SET display_name=excluded.display_name').bind(user,name).run()
    return reply({name})
   }
   const email=typeof data.email==='string'?data.email.trim().toLowerCase():''
   if(email.length>254||!/^\S+@[^\s@]+\.[^\s@]+$/.test(email)||email.split('@').length!==2)return reply({},422)
   if(request.method==='DELETE'){
    await db.prepare('DELETE FROM preview_leads WHERE owner_id=? AND email=?').bind(user,email).run()
    return reply({removed:true})
   }
   if(data.consent!==true)return reply({},422)
   await db.prepare('INSERT INTO preview_leads(owner_id,email,purpose,consent_at) VALUES(?,?,?,?) ON CONFLICT(owner_id,email) DO UPDATE SET consent_at=excluded.consent_at,purpose=excluded.purpose').bind(user,email,'Hyperfya product and launch updates',new Date().toISOString()).run()
   return reply({saved:true},201)
  }catch{return reply({},503)}
 }
 if(path==='/api/test-checkout'){
  const reply=(data,status=200)=>Response.json(data,{headers,status})
  const secret=env?.STRIPE_SANDBOX_SECRET
  // Only the trusted server configuration can designate complimentary access.
  const founderId=env?.HYPERFYA_FOUNDER_USER_ID
  const founderConfigured=typeof founderId==='string'&&founderId.trim()===founderId&&founderId.length>0
  const isComplimentary=founderConfigured&&user===founderId
  const ready=founderConfigured&&!isComplimentary&&typeof secret==='string'&&/^sk_test_[a-zA-Z0-9]+$/.test(secret)
  if(request.method==='GET')return reply({ready,isComplimentary,founderConfigured})
  const origin=new URL(request.url).origin
  if(request.method!=='POST'||request.headers.get('origin')!==origin||request.headers.get('content-type')!=='application/json')return reply({},403)
  if(isComplimentary)return reply({error:'complimentary_founder_access'},409)
  if(!ready)return reply({},503)
  const parsed=await readJSON(request,1024)
  if(parsed.status)return reply({},parsed.status)
  const {plan,attempt}=parsed.value||{}
  if(!['Starter','Growth'].includes(plan)||typeof attempt!=='string'||!/^[0-9a-f-]{36}$/.test(attempt))return reply({},422)
  const body=new URLSearchParams({mode:'subscription','subscription_data[trial_period_days]':'7','line_items[0][quantity]':'1','line_items[0][price_data][currency]':'usd','line_items[0][price_data][recurring][interval]':'month','line_items[0][price_data][product_data][name]':'Hyperfya '+plan,'line_items[0][price_data][unit_amount]':plan==='Starter'?'4900':'14900',success_url:origin+'/dashboard.html#billing/returned',cancel_url:origin+'/dashboard.html#billing/canceled'})
  try{
   const r=await fetch('https://api.stripe.com/v1/checkout/sessions',{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+secret,'Idempotency-Key':await signupRef(user,attempt)},body})
   if(!r.ok)return reply({},502)
   const session=await r.json()
   if(session.livemode!==false||!session.id?.startsWith('cs_test_')||new URL(session.url).origin!=='https://checkout.stripe.com')return reply({},502)
   return reply({url:session.url})
  }catch{return reply({},502)}
 }
 if(path==='/api/workspaces'){
 const reply=(value,status=200)=>Response.json(value,{headers,status})
 if(!env?.DB)return reply({error:'Storage unavailable'},503)
 const db=env.DB
 if(request.method==='GET'){
 const row=await db.prepare('SELECT revision,payload FROM workspace_snapshots WHERE owner_id=?').bind(user).first()
 return reply(row?{rev:row.revision,spaces:JSON.parse(row.payload)}:{rev:0,spaces:null})
 }
 if(request.method!=='PUT'||request.headers.get('origin')!==new URL(request.url).origin||request.headers.get('content-type')!=='application/json')return reply({},403)
 const parsed=await readJSON(request,400000)
 if(parsed.status)return reply({},parsed.status)
 const {rev,spaces}=parsed.value||{}
 const str=(s,n)=>typeof s==='string'&&s.trim().length>0&&s.length<=n
 const deal=d=>Array.isArray(d)&&[5,6,7].includes(d.length)&&str(d[0],50)&&str(d[1],30)&&Number.isSafeInteger(d[2])&&d[2]>0&&d[2]<=99999999&&Number.isInteger(d[3])&&d[3]>=0&&d[3]<=3&&str(d[4],60)&&(d.length===5||typeof d[5]==='boolean')&&(d.length<7||typeof d[6]==='string'&&/^[a-f0-9-]{36}$/.test(d[6]))
 if(!Number.isSafeInteger(rev)||rev<0||!Array.isArray(spaces)||!spaces.length||spaces.length>100||!spaces.every(s=>s&&str(s.name,40)&&Array.isArray(s.deals)&&s.deals.every(deal)))return reply({},422)
 const valid=p=>p&&str(p.owner,40)&&str(p.industry,60)&&Number.isSafeInteger(p.goal)&&p.goal>0&&p.goal<=999999999&&['Solo','2–5','6–10','11+'].includes(p.size)&&Object.keys(p).length===4
 if(spaces.some(s=>s.profile!==undefined&&!valid(s.profile)))return reply({},422)
 const date=x=>x===''||typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x
 for(const {people=[],jobs=[],rules,billing=[]} of spaces){
  if(!Array.isArray(billing)||billing.length>100||!billing.every(r=>r&&Object.keys(r).length===5&&str(r.name,50)&&['Starter','Growth'].includes(r.plan)&&['Active','Trial','Canceled'].includes(r.status)&&Number.isSafeInteger(r.paid)&&r.paid>=0&&r.until&&date(r.until)))return reply({},422)
  if(rules!==undefined&&(!Array.isArray(rules)||rules.length!==3||!rules.every(x=>typeof x==='boolean')))return reply({},422)
  if(!Array.isArray(people)||people.length>50||!people.every(p=>Array.isArray(p)&&p.length===2&&str(p[0],40)&&[0,1,2].includes(p[1])))return reply({},422)
  if(!Array.isArray(jobs)||jobs.length>300||!jobs.every(j=>Array.isArray(j)&&[3,4,5].includes(j.length)&&(j.length<4||date(j[3]))&&(j.length<5||typeof j[4]==='string'&&/^[a-f0-9-]{36}-[012]$/.test(j[4]))&&str(j[0],120)&&Number.isInteger(j[1])&&j[1]>=0&&j[1]<=people.length&&typeof j[2]==='boolean'))return reply({},422)
 }
 for(const {deals,crm=[]} of spaces){
  const identifiers=deals.map(d=>d[6]).filter(Boolean)
  const ids=new Set(identifiers)
  if(ids.size!==identifiers.length)return reply({},422)
  if(!Array.isArray(crm)||crm.length>ids.size)return reply({},422)
  for(const r of crm){
   if(!r||!ids.delete(r.id)||!['Manual','Signup','Referral','Website','Other'].includes(r.source)||!date(r.booking)||!['None','Pending','Approved','Rejected'].includes(r.status)||typeof r.draft!=='string'||r.draft.length>2000)return reply({},422)
   if(r.evidence!==undefined&&(!r.draft.trim()||!validEvidence(r.evidence)))return reply({error:'invalid_evidence'},422)
   if(r.ref!==undefined&&(typeof r.ref!=='string'||!/^[a-f0-9]{64}$/.test(r.ref)))return reply({},422)
   if(!Array.isArray(r.events)||r.events.length>40||!r.events.every(e=>Array.isArray(e)&&e.length===2&&str(e[0],30)&&Number.isFinite(Date.parse(e[0]))&&str(e[1],400)))return reply({},422)
  }
 }

 // HF-CRM-007: native directory records, scoped to the existing owner snapshot.
 for(const {contacts=[],companies=[]} of spaces){
  const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x)
  const optional=(x,n)=>typeof x==='string'&&x.length<=n
  if(!Array.isArray(companies)||companies.length>500||!Array.isArray(contacts)||contacts.length>1000)return reply({error:'invalid_directory'},422)
  const companyIds=new Set(),contactIds=new Set(),emails=new Set()
  for(const c of companies){
   if(!c||Object.keys(c).length!==3||!uuid(c.id)||companyIds.has(c.id)||!str(c.name,120)||!optional(c.website,254))return reply({error:'invalid_company'},422)
   if(c.website){try{const u=new URL(c.website);if(!['https:','http:'].includes(u.protocol)||u.username||u.password)return reply({error:'invalid_website'},422)}catch{return reply({error:'invalid_website'},422)}}
   companyIds.add(c.id)
  }
  for(const c of contacts){
   if(!c||Object.keys(c).length!==5||!uuid(c.id)||contactIds.has(c.id)||!str(c.name,120)||!optional(c.email,254)||!optional(c.phone,40)||!(c.companyId===null||companyIds.has(c.companyId)))return reply({error:'invalid_contact'},422)
   if(c.email){const email=c.email.trim().toLowerCase();if(email!==c.email||!/^\S+@[^\s@]+\.[^\s@]+$/.test(email)||email.split('@').length!==2||emails.has(email))return reply({error:'invalid_or_duplicate_email'},422);emails.add(email)}
   contactIds.add(c.id)
  }
 }
 const finalStates=['Approved','Rejected']
 if(spaces.some(w=>w.crm?.some(r=>finalStates.includes(r.status)))){
  const before=await db.prepare('SELECT revision,payload FROM workspace_snapshots WHERE owner_id=?').bind(user).first()
  if(!before||before.revision!==rev)return reply({},409)
  const prior=JSON.parse(before.payload)
  for(const [i,w] of spaces.entries()){
   const old=prior[i]
   for(const r of w.crm||[]){
    if(!finalStates.includes(r.status))continue
    const priorDraft=old?.crm?.find(x=>x.id===r.id)
    const previous=old?.deals.find(d=>d[6]===r.id)
    const current=w.deals.find(d=>d[6]===r.id)
    if(!previous||!priorDraft||priorDraft.status!==r.status||priorDraft.draft!==r.draft||priorDraft.ref!==r.ref||!sameEvidence(priorDraft.evidence,r.evidence)||[0,1,2,3].some(k=>previous[k]!==current[k]))return reply({},422)
   }
  }
 }
 const data=JSON.stringify(spaces.map(({name,deals,profile,people,jobs,rules,billing,crm,contacts,companies})=>({name,deals,profile,people,jobs,rules,billing,crm,contacts,companies})))
 const result=rev===0?await db.prepare('INSERT INTO workspace_snapshots(owner_id,revision,payload) VALUES(?,1,?) ON CONFLICT(owner_id) DO NOTHING').bind(user,data).run():await db.prepare('UPDATE workspace_snapshots SET revision=revision+1,payload=? WHERE owner_id=? AND revision=?').bind(data,user,rev).run()
 return result.meta.changes===1?reply({rev:rev+1}):reply({error:'Newer version available'},409)
 }
 if(path==='/profile'){
 const key=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(user)))).map(x=>x.toString(16).padStart(2,'0')).join('')
 return Response.json({key},{headers})
 }
 const file=path==='/'?'/index.html':path==='/dashboard'?'/dashboard.html':path
 if(!Object.hasOwn(files,file))return new Response('Missing page',{status:404,headers})
 headers['Content-Type']=({'js':'text/javascript','css':'text/css','html':'text/html'})[file.split('.').pop()]+'; charset=utf-8'
 return new Response(files[file],{headers})
}}
