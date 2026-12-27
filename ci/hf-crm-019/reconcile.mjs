// Diagnostic reconciliation only: no network, proof issuance, mutation or approval.
import {createHash} from 'node:crypto'
const MAX_AGE=24*60*60*1000
const numeric=v=>typeof v==='string'&&/^[1-9][0-9]*$/.test(v)
const email=v=>typeof v==='string'&&v===v.trim().toLowerCase()&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)
const time=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(v)?Date.parse(v):NaN
const result=(reason,disposition='HOLD',providerStatus='unknown',digest=null)=>({reason,disposition,providerStatus,digest,canSend:false,canApprove:false,canIssueProof:false})
const stop=row=>row.priorHardBounce===true||row.reply===true||row.optOut===true
// Envelope is a proposed internal trusted capture contract, NOT a HubSpot response.
// Never construct it from client data; an authenticated credential/account binding is prerequisite.
// A digest guards accidental corruption; it is not a signature or evidence of authentic origin.
export function reconcile(row,policy,capture,now=Date.now()){
 if(stop(row))return result('STOP_SIGNAL','SUPPRESS')
 if(!email(row.email))return result('CHANNEL_UNVERIFIED')
 if(!policy||!numeric(policy.portalId)||!numeric(policy.subscriptionId)||!Number.isSafeInteger(policy.brandId)||policy.brandId<0)return result('POLICY_UNCONFIGURED')
 if(!capture)return result('PROVIDER_EVIDENCE_UNAVAILABLE')
 if(capture.source!=='hubspot-2026-09'||capture.organizationId!==row.organizationId||capture.recipient!==row.email||capture.contactRevision!==row.contactRevision||capture.contactId!==row.contactId||!numeric(row.contactId)||capture.portalId!==policy.portalId||capture.subscriptionId!==policy.subscriptionId||capture.brandId!==policy.brandId)return result('EVIDENCE_BINDING_MISMATCH')
 if(!Number.isSafeInteger(row.contactRevision)||row.contactRevision<=0||!Number.isFinite(now))return result('EVIDENCE_INVALID')
 const observed=time(capture.observedAt)
 if(!Number.isFinite(observed)||observed>now||now-observed>=MAX_AGE)return result('EVIDENCE_STALE')
 // Global and type responses must originate independently from an authorized capture adapter.
 // Unknown, duplicates, ambiguity, missing source or partial responses fail closed.
 const global=capture.globalResponse
 const complete=v=>v?.status==='COMPLETE'&&Array.isArray(v.results)&&(!v.errors||Array.isArray(v.errors)&&v.errors.length===0)&&(v.numErrors===undefined||v.numErrors===0)
 // HubSpot documents an empty successful global results array when no global opt-out exists.
 const globalKnown=complete(global)
 if(globalKnown&&global.results.some(x=>x?.channel==='EMAIL'&&x.subscriberIdString===row.email&&x.status==='UNSUBSCRIBED'&&(x.wideStatusType==='PORTAL_WIDE'||x.wideStatusType==='BUSINESS_UNIT_WIDE'&&x.businessUnitId===policy.brandId)))return result('PROVIDER_OPT_OUT','SUPPRESS','unsubscribed')
 const statuses=capture.typeResponse
 if(!complete(statuses))return result('EVIDENCE_INCOMPLETE')
 const match=statuses.results.filter(x=>x?.channel==='EMAIL'&&x.subscriberIdString===row.email&&String(x.subscriptionId)===policy.subscriptionId)
 if(match.some(x=>x.status==='UNSUBSCRIBED'))return result('PROVIDER_OPT_OUT','SUPPRESS','unsubscribed')
 if(match.length!==1)return result(match.length?'EVIDENCE_CONFLICT':'TYPE_STATUS_MISSING')
 const x=match[0],updated=time(x.timestamp)
 if(x.status==='NOT_SPECIFIED')return result('TYPE_NOT_SPECIFIED')
 if(!globalKnown||global.results.length!==0)return result('GLOBAL_STATUS_UNKNOWN')
 if(x.status!=='SUBSCRIBED'||typeof x.source!=='string'||!x.source.trim()||!Number.isFinite(updated)||updated>observed)return result('EVIDENCE_INVALID')
 // No claim of eligibility: even a fully matched observation is still held.
 const digest=createHash('sha256').update(JSON.stringify([capture.source,capture.organizationId,capture.portalId,capture.brandId,capture.subscriptionId,capture.recipient,capture.contactId,capture.contactRevision,capture.observedAt,capture.globalResponse,capture.typeResponse])).digest('hex')
 return result('SUBSCRIPTION_OBSERVED_REVIEW_REQUIRED','HOLD','subscribed',digest)
}
