import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
const secret='ci-ingest-only-'.padEnd(48,'s');
const token='ci-source-only-'.padEnd(48,'t');
const key='sb_secret_ci_fake_only_not_a_real_key';
const uuid='12345678-1234-4234-8234-123456789abc';
const headers={authorization:'Bearer '+secret,origin:'https://a.example','idempotency-key':'ci-next-event-00001','content-type':'application/json'};
const data={sourceToken:token,consent:true,email:'SAMPLE@example.invalid'};
const calls=[];
let child, logs='';
test('compiled Next.js intake route and real Supabase client HTTP transport (mock upstream)',{timeout:90000},async t=>{
 const server=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  calls.push({url:req.url,method:req.method,headers:req.headers,body:raw});
  res.setHeader('content-type','application/json');
  if(req.url==='/rest/v1/rpc/create_integrated_organization_lead'&&req.method==='POST'){
   const input=JSON.parse(raw);
   if(input.p_origin!=='https://a.example'){res.statusCode=403;res.end(JSON.stringify({code:'42501',message:'synthetic rejection'}));return;}
   res.end(JSON.stringify(uuid));return;
  }
  res.statusCode=401;res.end(JSON.stringify({code:'PGRST301',message:'synthetic unauthorized'}));
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(54391,'127.0.0.1',resolve);});
 t.after(async()=>{if(child&&child.exitCode===null){child.kill();await Promise.race([new Promise(resolve=>child.once('exit',resolve)),delay(3000)]);if(child.exitCode===null)child.kill('SIGKILL');}server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 child=spawn(process.execPath,['node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p','54392'],{cwd:'apps/auth',env:{...process.env,NEXT_PUBLIC_SUPABASE_URL:'http://127.0.0.1:54391',NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_ci_placeholder',SUPABASE_SECRET_KEY:key,HYPERFYA_LEAD_INGEST_SECRET:secret,NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe']});
 child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
 const url='http://127.0.0.1:54392/api/integrations/lead-intake';
 const send=(body=data,h=headers)=>fetch(url,{method:'POST',headers:h,body:JSON.stringify(body),redirect:'manual',signal:AbortSignal.timeout(5000)});
 let ready=false;
 for(let i=0;i<50;i++){if(child.exitCode!==null)break;try{const r=await send(data,{...headers,authorization:'Bearer wrong'});assert.equal(r.status,401);ready=true;break;}catch(e){if(e.code==='ERR_ASSERTION')throw e;await delay(500);}}
 assert.ok(ready,'Next server did not become ready: '+logs.slice(-2000));
 assert.equal(calls.length,0,'invalid auth must not reach upstream');
 let r=await send({...data,organizationId:uuid});assert.equal(r.status,400);assert.equal(calls.length,0);
 r=await send({...data,consent:false});assert.equal(r.status,400);assert.equal(calls.length,0);
 r=await send();assert.equal(r.status,201);assert.deepEqual(await r.json(),{leadId:uuid});assert.equal(r.headers.get('cache-control'),'no-store');
 assert.equal(calls.length,1);
 assert.equal(calls[0].headers.apikey,key);
 assert.deepEqual(JSON.parse(calls[0].body),{p_source_key_hash:createHash('sha256').update(token).digest('hex'),p_idempotency_key:headers['idempotency-key'],p_origin:headers.origin,p_first_name:null,p_last_name:null,p_email:'sample@example.invalid',p_phone:null,p_company:null,p_service_requested:null,p_message:null,p_service_consent:true,p_marketing_consent:false});
 r=await send();assert.equal(r.status,201);assert.deepEqual(JSON.parse(calls[0].body),JSON.parse(calls[1].body));
 r=await send(data,{...headers,origin:'https://wrong.example'});assert.equal(r.status,403);
 assert.equal(calls.length,3);
 for(const path of ['/api/v1/me','/api/integrations/lead-intake-extra']){
  r=await fetch('http://127.0.0.1:54392'+path,{redirect:'manual',signal:AbortSignal.timeout(5000)});
  assert.equal(r.status,401,'protected path must remain protected: '+path);
 }
 assert.equal(calls.length,3,'no unauthenticated upstream calls');
 console.log('PASS: compiled Next.js HTTP intake, exact proxy exception, protected adjacent routes, RPC mapping and replay identity.');
});
