import test from 'node:test';
import assert from 'node:assert/strict';
import {handleUnsubscribe} from '../lib/unsubscribe-confirmation.mjs';

function fixture() {
  const email='pilot@example.invalid', token='synthetic-token';
  const store={leads:[{email}]};
  let writes=0, mutations=0;
  const deps={
    isEmail: e=>e===email,
    isValidAccessToken:(e,t)=>e===email&&t===token,
    readRawBody:async req=>req.body,
    withStoreMutation:async fn=>{mutations++;return fn()},
    loadStore:async()=>store,
    saveStore:async()=>{writes++},
    json:(res,status,body)=>{res.status=status;res.body=body;}
  };
  async function call(method, params, body='', type='application/x-www-form-urlencoded') {
    const response={headers:{},setHeader(k,v){this.headers[k]=v},writeHead(s,h){this.status=s;Object.assign(this.headers,h)},end(b){this.body=b}};
    await handleUnsubscribe({method,headers:{'content-type':type},body},new URL('https://example.invalid/api/unsubscribe?'+params),response,deps);
    return response;
  }
  const query=new URLSearchParams({email,token}).toString();
  return {call,query,store,get writes(){return writes},get mutations(){return mutations}};
}
test('GET link preview cannot mutate opt-out state',async()=>{
 const f=fixture();const r=await f.call('GET',f.query);assert.equal(r.status,200);assert.match(r.body,/method="post"/);assert.equal(f.writes,0);assert.equal(f.mutations,0);assert.equal(f.store.leads[0].unsubscribedAt,undefined);
});
test('confirmed POST marks opted out and repeated POST is idempotent',async()=>{
 const f=fixture();const body=f.query+'&confirm=yes';assert.equal((await f.call('POST','',body)).status,200);const stamp=f.store.leads[0].unsubscribedAt;assert.ok(stamp);assert.equal((await f.call('POST','',body)).status,200);assert.equal(f.store.leads[0].unsubscribedAt,stamp);assert.equal(f.writes,1);
});
test('POST without explicit confirmation is rejected without mutation',async()=>{
 const f=fixture();assert.equal((await f.call('POST','',f.query)).status,400);assert.equal(f.mutations,0);
});
test('bad token cannot modify record',async()=>{
 const f=fixture();assert.equal((await f.call('POST','','email=pilot%40example.invalid&token=wrong&confirm=yes')).status,401);assert.equal(f.mutations,0);
});
test('duplicate form fields cannot modify record',async()=>{
 const f=fixture();assert.equal((await f.call('POST','',f.query+'&confirm=yes&email=other%40example.invalid')).status,400);assert.equal(f.mutations,0);
});
test('non-form POST rejected before mutation',async()=>{
 const f=fixture();assert.equal((await f.call('POST','',f.query+'&confirm=yes','application/json')).status,415);assert.equal(f.mutations,0);
});
