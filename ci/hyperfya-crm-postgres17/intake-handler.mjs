import { createHash, timingSafeEqual } from 'node:crypto';
const LIMITS = {firstName:80,lastName:80,email:320,phone:40,company:160,serviceRequested:160,message:5000};
const ALLOWED = new Set([...Object.keys(LIMITS),'sourceToken','consent','marketingConsent']);
const KEY = /^[A-Za-z0-9._:/-]{16,200}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function reply(status, body) {
  return Response.json(body,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
}
function error(status,code) { return reply(status,{error:code}); }
async function readBody(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('invalid_body');
  const chunks=[]; let size=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if(done) break;
      size+=value.byteLength;
      if(size>12000) { void reader.cancel().catch(()=>{}); throw new Error('payload_too_large'); }
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  } finally { reader.releaseLock(); }
}
export function createIntakeHandler({secret,rpc}) {
  return async function POST(request) {
    if(request.method!=='POST') return error(405,'method_not_allowed');
    if(typeof secret!=='string'||Buffer.byteLength(secret)<32||typeof rpc!=='function') return error(503,'lead_intake_not_configured');
    const auth=request.headers.get('authorization')||'';
    const supplied=Buffer.from(auth.startsWith('Bearer ')?auth.slice(7):'');
    const expected=Buffer.from(secret);
    if(supplied.length!==expected.length||!timingSafeEqual(expected,supplied)) return error(401,'unauthorized');
    const origin=request.headers.get('origin');
    try { const url=new URL(origin); if(url.protocol!=='https:'||url.origin!==origin||origin.length>255) throw Error(); }
    catch { return error(400,'invalid_origin'); }
    const key=request.headers.get('idempotency-key')||'';
    if(!KEY.test(key)) return error(400,'invalid_idempotency_key');
    if((request.headers.get('content-type')||'').split(';')[0].trim().toLowerCase()!=='application/json') return error(415,'application_json_required');
    let input;
    try { input=await readBody(request); } catch(e) { return e.message==='payload_too_large'?error(413,'payload_too_large'):error(400,'invalid_body'); }
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!ALLOWED.has(k))) return error(400,'invalid_fields');
    if(input.consent!==true||(input.marketingConsent!==undefined&&typeof input.marketingConsent!=='boolean')) return error(400,'invalid_consent');
    if(typeof input.sourceToken!=='string'||! /^[\x21-\x7e]{32,128}$/.test(input.sourceToken)) return error(400,'invalid_source_token');
    const contact={};
    for(const [field,limit] of Object.entries(LIMITS)) {
      const value=input[field];
      if(value!==undefined&&value!==null&&typeof value!=='string') return error(400,'invalid_contact');
      const normalized=value?.trim()||null;
      if(normalized&&normalized.length>limit) return error(400,'invalid_contact');
      contact[field]=normalized;
    }
    if(!contact.email&&!contact.phone) return error(400,'contact_required');
    if(contact.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email)) return error(400,'invalid_email');
    if(contact.phone&&!/^[+0-9(). -]{7,40}$/.test(contact.phone)) return error(400,'invalid_phone');
    try {
      const result=await rpc('create_integrated_organization_lead',{
        p_source_key_hash:createHash('sha256').update(input.sourceToken).digest('hex'),
        p_idempotency_key:key,p_origin:origin,p_first_name:contact.firstName,p_last_name:contact.lastName,
        p_email:contact.email?.toLowerCase()??null,p_phone:contact.phone,p_company:contact.company,
        p_service_requested:contact.serviceRequested,p_message:contact.message,
        p_service_consent:true,p_marketing_consent:input.marketingConsent===true
      });
      if(!result||typeof result!=='object') return error(503,'lead_intake_unavailable');
      if(result.error) {
        if(result.error.code==='42501') return error(403,'intake_source_unavailable');
        if(result.error.code==='22023'||result.error.code==='23514') return error(400,'invalid_lead');
        return error(503,'lead_intake_unavailable');
      }
      if(result.data===null) return error(429,'source_rate_limit_exceeded');
      if(typeof result.data!=='string'||!UUID.test(result.data)) return error(503,'lead_intake_unavailable');
      return reply(201,{leadId:result.data});
    } catch { return error(503,'lead_intake_unavailable'); }
  };
}
