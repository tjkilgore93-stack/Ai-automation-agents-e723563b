import assert from 'node:assert/strict';
import {verifyAccess,authenticatedHandler} from './access.mjs';
const keys=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk={...await crypto.subtle.exportKey('jwk',keys.publicKey),kid:'test',alg:'RS256',use:'sig'};
const env={CF_ACCESS_ISSUER:'https://example.cloudflareaccess.com',CF_ACCESS_AUD:'test-audience',CF_ACCESS_OWNER_SUB:'test-owner'};
const now=1700000000;
const claims={iss:env.CF_ACCESS_ISSUER,aud:[env.CF_ACCESS_AUD],sub:env.CF_ACCESS_OWNER_SUB,iat:now-10,exp:now+60};
const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
async function token(overrides={},head={}){
 const body=enc({alg:'RS256',kid:'test',...head})+'.'+enc({...claims,...overrides});
 return body+'.'+Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',keys.privateKey,new TextEncoder().encode(body))).toString('base64url');
}
const req=t=>new Request('https://preview.example.test/',{headers:{'Cf-Access-Jwt-Assertion':t,'oai-authenticated-user-id':'forged'}});
const fetchKeys=async url=>{assert.equal(url,env.CF_ACCESS_ISSUER+'/cdn-cgi/access/certs');return Response.json({keys:[jwk]})};
const valid=await token();
assert.equal(await verifyAccess(req(valid),env,fetchKeys,now),'cf-access:test-owner');
for(const overrides of [{exp:now},{iat:now+31},{nbf:now+1},{sub:'other'},{aud:['wrong']},{iss:'https://wrong.cloudflareaccess.com'}]){
 assert.equal(await verifyAccess(req(await token(overrides)),env,fetchKeys,now),null);
}
for(const head of [{alg:'none'},{kid:'unknown'},{crit:['unknown']}]){
 assert.equal(await verifyAccess(req(await token({},head)),env,fetchKeys,now),null);
}
const [h,p,s]=valid.split('.');
assert.equal(await verifyAccess(req(h+'.'+enc({...claims,exp:now+120})+'.'+s),env,fetchKeys,now),null);
assert.equal(await verifyAccess(req(valid),{},fetchKeys,now),null);
assert.equal(await verifyAccess(req(valid),env,async()=>{throw Error('offline')},now),null);
assert.equal(await verifyAccess(req(valid),env,async()=>Response.json({keys:[jwk,jwk]}),now),null);
let called=false;
const wrapped=authenticatedHandler({fetch(){called=true;return new Response('unexpected')}});
assert.equal((await wrapped.fetch(new Request('https://preview.example.test/',{headers:{'oai-authenticated-user-id':'forged'}}),env)).status,403);
assert.equal(called,false);
console.log('Cloudflare Access: 15 authorization scenarios passed');
