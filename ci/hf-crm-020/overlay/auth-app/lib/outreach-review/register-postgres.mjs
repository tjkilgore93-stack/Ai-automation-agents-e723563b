const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const reasons=new Set(['STOP_SIGNAL','CHANNEL_UNVERIFIED','POLICY_UNCONFIGURED','PROVIDER_EVIDENCE_UNAVAILABLE','EVIDENCE_BINDING_MISMATCH','EVIDENCE_STALE','PROVIDER_OPT_OUT','EVIDENCE_CONFLICT','TYPE_NOT_SPECIFIED','GLOBAL_STATUS_UNKNOWN','SUBSCRIPTION_OBSERVED_REVIEW_REQUIRED'])
const fields=['id','business','sector','channel','disposition','reason','providerStatus','canSend','canApprove','canIssueProof']
const deny=()=>{throw Error('register_denied')}
export function createPostgresRegister({enabled,founderReview,rpc}){
 return Object.freeze({async list(org){
  if(enabled!==true||typeof org!=='string'||!UUID.test(org))deny()
  if(!(await founderReview.context()).some(o=>o.id===org))deny()
  const ret=await rpc('hf_prospect_register_read',{p_org:org})
  if(!ret||ret.organizationId!==org||ret.canSend!==false||ret.canApprove!==false||ret.canIssueProof!==false||!Array.isArray(ret.rows)||ret.rows.length>1000||Object.keys(ret).length!==5)deny()
  const seen=new Set()
  return ret.rows.map(r=>{
   if(!r||Object.keys(r).length!==fields.length||fields.some(k=>!Object.hasOwn(r,k))||typeof r.id!=='string'||!r.id||seen.has(r.id)||typeof r.business!=='string'||typeof r.sector!=='string'||!['email','unverified'].includes(r.channel)||!reasons.has(r.reason)||r.canSend!==false||r.canApprove!==false||r.canIssueProof!==false)deny()
   seen.add(r.id)
   if(r.disposition!==(r.reason==='STOP_SIGNAL'||r.reason==='PROVIDER_OPT_OUT'?'SUPPRESS':'HOLD')||r.providerStatus!==(r.reason==='PROVIDER_OPT_OUT'?'unsubscribed':r.reason==='SUBSCRIPTION_OBSERVED_REVIEW_REQUIRED'?'subscribed':'unknown'))deny()
   return Object.fromEntries(fields.map(k=>[k,r[k]]))
  })
 }})
}
