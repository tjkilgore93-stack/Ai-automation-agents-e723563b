// Server-only adapter candidate. No delivery, provider, service role key, or DB credentials.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HASH=/^[a-f0-9]{64}$/
const invalid=()=>{throw Error('invalid_review_request')}
function identifier(v){if(typeof v!=='string'||!UUID.test(v))invalid();return v}
function shape(input,keys){if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==keys.length||keys.some(k=>!Object.hasOwn(input,k)))invalid()}
function revision(v,min=0){if(!Number.isSafeInteger(v)||v<min)invalid();return v}
function fingerprint(v){if(typeof v!=='string'||!HASH.test(v))invalid();return v}
function draft(d){
 if(!d||typeof d!=='object'||typeof d.recipient!=='string'||typeof d.subject!=='string'||typeof d.body!=='string')throw Error('invalid_review_result')
 return {id:identifier(d.id),revision:revision(d.revision,1),recipient:d.recipient,subject:d.subject,body:d.body,fingerprint:fingerprint(d.fingerprint),reviewRecorded:d.reviewRecorded===true,current:d.current===true}
}
export function createFounderReview({enabled,verifyUser,workspaceRole,organizations,rpc}){
 async function scope(org){
  if(enabled!==true)throw Error('review_disabled')
  const user=identifier((await verifyUser())?.userId)
  if(await workspaceRole(user)!=='founder')throw Error('review_forbidden')
  const owned=(await organizations(user)).filter(x=>x?.role==='owner')
  if(org&&!owned.some(x=>x.id===org))throw Error('review_forbidden')
  return owned.map(x=>({id:identifier(x.id),name:String(x.name)}))
 }
 async function invoke(name,input,extra={}){
  const org=identifier(input.organizationId),lead=identifier(input.leadId)
  await scope(org)
  const result=await rpc(name,{p_org:org,p_lead:lead,...extra})
  if(!result||result.canSend!==false||result.organizationId!==org||result.leadId!==lead)throw Error('invalid_review_result')
  return result
 }
 return Object.freeze({
  async context(){return scope()},
  async read(input){
   shape(input,['organizationId','leadId'])
   const r=await invoke('hf_review_read',input)
   if(!['held','ready'].includes(r.status)||r.status==='held'&&r.draft!==null)throw Error('invalid_review_result')
   return {status:r.status,draft:r.draft===null?null:draft(r.draft),canSend:false}
  },
  async save(input){
   shape(input,['organizationId','leadId','revision','subject','body'])
   if(typeof input.subject!=='string'||!input.subject.trim()||input.subject.length>200||/[\r\n]/.test(input.subject)||typeof input.body!=='string'||!input.body.trim()||input.body.length>4000)invalid()
   const r=await invoke('hf_review_save',input,{p_revision:revision(input.revision),p_subject:input.subject,p_body:input.body})
   return {...draft(r),canSend:false}
  },
  async approve(input){
   shape(input,['organizationId','leadId','draftId','fingerprint','confirmed'])
   if(input.confirmed!==true)invalid()
   const id=identifier(input.draftId)
   const r=await invoke('hf_review_approve',input,{p_draft:id,p_fingerprint:fingerprint(input.fingerprint)})
   if(r.id!==id||r.reviewRecorded!==true)throw Error('invalid_review_result')
   return {id,revision:revision(r.revision,1),reviewRecorded:true,canSend:false}
  }
 })
}
