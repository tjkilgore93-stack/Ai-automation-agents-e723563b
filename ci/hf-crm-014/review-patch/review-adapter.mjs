// Review-only server seam, not a deployed route or a database client.
// Bind requireVerifiedUser(serverSupabase) from the existing auth-app in future.
// port is an injected server-owned narrow function caller; never accept it from a request.
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function id(v){if(typeof v!=='string'||!uuid.test(v))throw Error('invalid_identifier');return v}
function shape(x,keys){if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).length!==keys.length||keys.some(k=>!Object.hasOwn(x,k)))throw Error('invalid_request')}
const queries=Object.freeze({
 save:'SELECT outreach_private.save_draft($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::text,$6::text) AS result',
 approve:'SELECT outreach_private.approve_draft($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::text) AS result'
});
export function createReviewAdapter({requireVerifiedUser,port}) {
 if(typeof requireVerifiedUser!=='function'||typeof port!=='function')throw Error('unconfigured');
 const identity=async()=>id((await requireVerifiedUser())?.userId);
 const check=(r,type)=>{
  if(!r||typeof r!=='object'||r.canSend!==false||!uuid.test(r.id??'')||!Number.isSafeInteger(r.revision)||r.revision<1)throw Error('invalid_review_result');
  if(type==='save'&&(typeof r.recipient!=='string'||typeof r.subject!=='string'||typeof r.body!=='string'||!/^([a-f0-9]{64})$/.test(r.fingerprint??'')))throw Error('invalid_review_result');
  if(type==='approve'&&r.reviewRecorded!==true)throw Error('invalid_review_result');
  return type==='save'?{id:r.id,revision:r.revision,recipient:r.recipient,subject:r.subject,body:r.body,fingerprint:r.fingerprint,canSend:false}:{id:r.id,revision:r.revision,reviewRecorded:true,canSend:false};
 };
 return Object.freeze({
  async save(input){
   shape(input,['organizationId','leadId','expectedRevision','subject','body']);
   const actor=await identity();
   if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0||typeof input.subject!=='string'||typeof input.body!=='string'||!input.subject.trim()||!input.body.trim()||input.subject.length>200||input.body.length>4000||/[\r\n]/.test(input.subject))throw Error('invalid_draft');
   return check(await port(queries.save,[actor,id(input.organizationId),id(input.leadId),input.expectedRevision,input.subject,input.body]),'save');
  },
  async approve(input){
   shape(input,['organizationId','leadId','draftId','fingerprint']);
   const actor=await identity();
   if(typeof input.fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(input.fingerprint))throw Error('invalid_fingerprint');
   return check(await port(queries.approve,[actor,id(input.organizationId),id(input.leadId),id(input.draftId),input.fingerprint]),'approve');
  }
 });
}
