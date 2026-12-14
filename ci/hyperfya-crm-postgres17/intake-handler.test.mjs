import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createIntakeHandler} from './intake-handler.mjs';
const secret='test-only-secret-'.padEnd(40,'s');
const token='test-only-token-'.padEnd(40,'t');
const id='12345678-1234-4234-8234-123456789abc';
const input={sourceToken:token,consent:true,email:'  EXAMPLE@example.invalid  '};
const headers={authorization:'Bearer '+secret,origin:'https://a.example','idempotency-key':'test-event-00000001','content-type':'application/json'};
function req(body=input,overrides={},method='POST',raw=false) {
 return new Request('https://crm.example/api/integrations/lead-intake',{method,headers:{...headers,...overrides},...(method==='GET'?{}:{body:raw?body:JSON.stringify(body)})});
}
let calls;
function make(result={data:id,error:null}) {
 calls=[];
 return createIntakeHandler({secret,rpc:async (...args)=>{calls.push(args);if(result instanceof Error)throw result;return result;}});
}
test('valid Python-compatible payload invokes organization RPC with exact mapped fields',async()=>{
 const response=await make()(req());
 assert.equal(response.status,201);
 assert.deepEqual(await response.json(),{leadId:id});
 assert.equal(response.headers.get('cache-control'),'no-store');
 assert.deepEqual(calls,[['create_integrated_organization_lead',{
 p_source_key_hash:createHash('sha256').update(token).digest('hex'),
 p_idempotency_key:headers['idempotency-key'],p_origin:headers.origin,p_first_name:null,p_last_name:null,
 p_email:'example@example.invalid',p_phone:null,p_company:null,p_service_requested:null,p_message:null,
 p_service_consent:true,p_marketing_consent:false}]]);
});
for(const [name,body,head,method,status,raw] of [
 ['wrong secret',input,{authorization:'Bearer wrong'},'POST',401],
 ['missing bearer',input,{authorization:secret},'POST',401],
 ['GET',input,{},'GET',405],
 ['insecure origin',input,{origin:'http://a.example'},'POST',400],
 ['origin with path',input,{origin:'https://a.example/path'},'POST',400],
 ['missing key',input,{'idempotency-key':''},'POST',400],
 ['invalid key',input,{'idempotency-key':'illegal key 00000000'},'POST',400],
 ['wrong media type',input,{'content-type':'text/plain'},'POST',415],
 ['invalid JSON','{',{},'POST',400,true],
 ['invalid shape',[],{},'POST',400],
 ['workspace injection',{...input,workspaceId:id},{},'POST',400],
 ['organization injection',{...input,organizationId:id},{},'POST',400],
 ['source hash injection',{...input,p_source_key_hash:'a'.repeat(64)},{},'POST',400],
 ['missing consent',{...input,consent:undefined},{},'POST',400],
 ['false consent',{...input,consent:false},{},'POST',400],
 ['string marketing consent',{...input,marketingConsent:'true'},{},'POST',400],
 ['invalid token',{...input,sourceToken:'short'},{},'POST',400],
 ['missing contact',{...input,email:null},{},'POST',400],
 ['invalid email',{...input,email:'bad'},{},'POST',400],
 ['invalid phone',{...input,phone:'abc1234'},{},'POST',400],
 ['field too long',{...input,firstName:'x'.repeat(81)},{},'POST',400],
 ['nonstring field',{...input,company:42},{},'POST',400],
 ['oversized multibyte body',{...input,message:'界'.repeat(4500)},{},'POST',413],
 ]) test(name,async()=>{const r=await make()(req(body,head,method,raw));assert.equal(r.status,status);assert.equal(calls.length,0);});
test('missing server config fails closed',async()=>{
 const r=await createIntakeHandler({secret:'short',rpc:()=>assert.fail()})(req());assert.equal(r.status,503);
});
test('phone-only and marketing true',async()=>{
 const r=await make()(req({...input,email:null,phone:'+1 555 010 1234',marketingConsent:true}));
 assert.equal(r.status,201);assert.equal(calls[0][1].p_marketing_consent,true);
});
for(const [name,result,status] of [
 ['disabled source',{error:{code:'42501',message:token}},403],
 ['conflict',{error:{code:'22023',message:secret}},400],
 ['constraint failure',{error:{code:'23514',message:token}},400],
 ['rate limit',{data:null,error:null},429],
 ['database failure',{error:{code:'XX000',message:secret}},503],
 ['thrown exception',new Error(secret),503],
 ['invalid UUID',{data:'not-a-uuid'},503],
 ['missing result',null,503],
 ]) test(name,async()=>{const r=await make(result)(req());assert.equal(r.status,status);assert.equal(calls.length,1);const body=await r.text();assert.ok(!body.includes(secret)&&!body.includes(token));});
test('replay preserves event key and normalized request',async()=>{
 const handler=make();assert.equal((await handler(req())).status,201);assert.equal((await handler(req())).status,201);assert.deepEqual(calls[0],calls[1]);
});
