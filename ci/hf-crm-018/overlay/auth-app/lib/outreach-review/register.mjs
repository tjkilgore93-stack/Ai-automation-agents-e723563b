// Server-side read-only presentation contract. Never produces proof or dispatch approval.
// readScopedRegister must be implemented against a private, organization-scoped data source.
// The caller must supply the existing verified founderReview context; never browser data.
export function createRegisterReader({founderReview, readScopedRegister}) {
 return Object.freeze({async list(organizationId) {
  const owned=await founderReview.context()
  if(typeof organizationId!=='string'||!owned.some(o=>o.id===organizationId)) throw Error('register_denied')
  const rows=await readScopedRegister(organizationId)
  if(!Array.isArray(rows)||rows.length>1000) throw Error('register_unavailable')
  const ids=new Set()
  return rows.map(r=>{
   if(!r||r.organizationId!==organizationId||typeof r.id!=='string'||!r.id||ids.has(r.id)||typeof r.business!=='string'||!r.business.trim()) throw Error('register_invalid')
   ids.add(r.id)
   const suppressed=r.priorHardBounce===true||r.reply===true||r.optOut===true||r.subscriptionStatus==='unsubscribed'
   return {id:r.id,business:r.business,sector:typeof r.sector==='string'?r.sector:'Unverified',
    channel:r.email?'email':'unverified',
    disposition:suppressed?'SUPPRESS':'HOLD',
    reason:suppressed?'STOP_SIGNAL':!r.email?'CHANNEL_UNVERIFIED':'AUTHORITATIVE_PROOF_REQUIRED',
    // An observational register never vouches for provider-origin evidence.
    canSend:false,canApprove:false}
  })
 }})
}
