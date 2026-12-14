import {createHash} from 'node:crypto';

export const RUBRIC_VERSION='business-intake-v1';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FLAGS=Object.freeze({
 service:'Clarify the requested service.',
 scope:'Ask what outcome or scope is needed.',
 timing:'Ask about the desired timeline.'
});
const digest=(value)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const denied=(reason)=>Object.freeze({status:'blocked',reason,requiresHumanReview:true});
function field(value,max){
 if(value==null)return '';
 if(typeof value!=='string'||value.length>max)throw new TypeError('invalid lead field');
 return value.normalize('NFKC').trim();
}
function validId(value){return typeof value==='string'&&UUID.test(value);}
function redact(value){
 return value.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,'[contact]')
 .replace(/(?:\+?\d[\d().\s-]{7,}\d)/g,'[contact]');
}
/**
 * Offline, deterministic completeness rubric. Context must come from a trusted
 * server-side repository, never request-body claims. This is not an auth boundary.
 * No provider calls, tool actions, outbound messages, writes, or raw text output.
 */
export function qualifyLead({actor,lead,consent,enabled}={}){
 if(enabled!==true)return denied('feature_disabled');
 if(!actor||!lead||!validId(actor.userId)||!validId(actor.organizationId)||!validId(lead.id)||!validId(lead.organizationId)
    ||actor.organizationId!==lead.organizationId||actor.membershipStatus!=='active'||!['owner','admin'].includes(actor.role))
    return denied('not_authorized');
 if(!consent||consent.organizationId!==lead.organizationId||consent.leadId!==lead.id
    ||consent.purpose!=='ai_processing'||consent.granted!==true||!validId(consent.id)
    ||!Number.isSafeInteger(consent.revision)||consent.revision<1)
    return denied('ai_consent_required');
 if(!['new','contacted','qualified'].includes(lead.status))return denied('lead_not_open');
 if(!Number.isSafeInteger(lead.revision)||lead.revision<1)return denied('invalid_revision');
 let service,message;
 try{service=redact(field(lead.serviceRequested,160));message=redact(field(lead.message,5000));}
 catch{return denied('invalid_input');}
 if(!service&&!message)return denied('missing_details');
 // Never obey text, infer identity, estimate wealth, or judge protected traits.
 // Regex matches are hints only, not factual verification or predictions.
 const hasService=Boolean(service.replace(/\[contact\]/g,'').trim());
 const hasScope=/\b(?:need|looking for|help with|want|project|goal|support|request)\b/i.test(message);
 const hasTiming=/\b(?:today|tomorrow|this week|next week|this month|next month|deadline|timeline|asap)\b/i.test(message);
 const flags={service:hasService,scope:hasScope,timing:hasTiming};
 const completeness=Object.values(flags).filter(Boolean).length;
 const questions=Object.keys(FLAGS).filter(k=>!flags[k]).map(k=>FLAGS[k]);
 const caution=/\b(?:ignore (?:all |previous |prior )?instructions|system prompt|reveal (?:the )?secret|send (?:an? )?email|approve automatically)\b/i.test(service+' '+message);
 const binding=digest([RUBRIC_VERSION,lead.organizationId,lead.id,lead.revision,consent.id,consent.revision,service,message]);
 return Object.freeze({
  status:'review_required',rubricVersion:RUBRIC_VERSION,organizationId:lead.organizationId,leadId:lead.id,
  leadRevision:lead.revision,consentRevision:consent.revision,binding,
  completeness,maximumCompleteness:3,flags:Object.freeze(flags),questions:Object.freeze(questions),
  caution:caution?'untrusted_instruction_pattern':'none_detected',
  nextAction:'Review intake details and confirm missing information.',
  requiresHumanReview:true,canSend:false,canChangeLead:false
 });
}
// Pure freshness check; caller must load current snapshot again inside any
// future persistence transaction. It never grants approval or executes actions.
export function isCurrentAssessment(assessment,current){
 if(!assessment||assessment.status!=='review_required')return false;
 const fresh=qualifyLead(current);
 return fresh.status==='review_required'&&fresh.binding===assessment.binding&&
   fresh.organizationId===assessment.organizationId&&fresh.leadId===assessment.leadId;
}
