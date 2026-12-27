import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openHarness,nextBusinessDay} from './workflow.mjs';
const secret='synthetic-secret-'.padEnd(40,'x'), sourceA='synthetic-a-'.padEnd(40,'a'), sourceB='synthetic-b-'.padEnd(40,'b');
const originA='https://a.example.invalid',originB='https://b.example.invalid';
const founderA='fake-founder-a',founderB='fake-founder-b',workerA='fake-worker-a';
const setup=t=>{
 const dir=mkdtempSync(join(tmpdir(),'hf-crm-011-'));let now=Date.parse('2026-12-21T16:00:00Z');
 const settings={path:join(dir,'synthetic.sqlite'),secret,sources:[{token:sourceA,tenant:'a',origin:originA},{token:sourceB,tenant:'b',origin:originB}],principals:[{token:founderA,tenant:'a',role:'founder',id:'founder-a'},{token:founderB,tenant:'b',role:'founder',id:'founder-b'},{token:workerA,tenant:'a',role:'worker',id:'worker-a'}],clock:()=>now};
 const handles=[];const open=()=>{const h=openHarness(settings);handles.push(h);return h};let h=open();
 t.after(()=>{for(const h of handles){try{h.close()}catch{}}rmSync(dir,{recursive:true,force:true})});
 const intake=(key='synthetic-event-0001',email='pilot@example.invalid',more={},tenant='a',handle=h)=>handle.intake(new Request('https://internal.example.invalid/intake',{method:'POST',headers:{authorization:'Bearer '+secret,origin:tenant==='a'?originA:originB,'idempotency-key':key,'content-type':'application/json'},body:JSON.stringify({sourceToken:tenant==='a'?sourceA:sourceB,email,consent:true,message:'Synthetic inquiry about service scheduling',...more})}));
 const make=async(key,email,tenant='a')=>{const r=await intake(key,email,{},tenant);assert.equal(r.status,201);return (await r.json()).leadId};
 const prepare=async(key,email,tenant='a')=>{const who=tenant==='a'?founderA:founderB;const id=await make(key,email,tenant);h.verifyEligibility(who,id,true);let d=h.createDraft(who,id);const hash=h.fingerprint(who,d.id);h.approve(who,d.id,hash);return {id,d,hash,who}};
 return {h,intake,make,prepare,open,setTime:v=>{now=Date.parse(v)},reopen:()=>{h.close();h=open();return h}};
};
test('integrated intake -> verified eligibility -> draft -> exact founder approval -> synthetic receipt',async t=>{
 const f=setup(t),{id,d,hash}=await f.prepare();assert.equal(f.h.readLead(founderA,id).email,'pilot@example.invalid');assert.equal(f.h.readDraft(founderA,d.id).state,'approved');assert.deepEqual(f.h.simulate(founderA,d.id,hash),{simulated:true,externalSend:false,day:'2026-12-21',step:0});
});
test('missing subscription eligibility holds even consented inbound lead',async t=>{const f=setup(t),id=await f.make();assert.throws(()=>f.h.createDraft(founderA,id),/not_eligible/)});
test('same event replay after database reopen returns same persisted lead',async t=>{const f=setup(t),id=await f.make();f.reopen();assert.equal(await f.make(),id)});
test('same event key changed payload conflicts rather than mutating data',async t=>{const f=setup(t),id=await f.make();assert.equal((await f.intake(undefined,'other@example.invalid')).status,400);assert.equal(f.h.readLead(founderA,id).email,'pilot@example.invalid')});
test('new event for same normalized email resolves to existing lead',async t=>{const f=setup(t),id=await f.make();assert.equal(await f.make('synthetic-event-0002',' PILOT@EXAMPLE.INVALID '),id)});
test('two database handles replay against same persistent unique key',async t=>{const f=setup(t),other=f.open();const [a,b]=await Promise.all([f.intake(),f.intake(undefined,undefined,{},'a',other)]);assert.equal(a.status,201);assert.equal(b.status,201);assert.equal((await a.json()).leadId,(await b.json()).leadId)});
test('source token cannot be used with another registered origin',async t=>{const f=setup(t);assert.equal((await f.intake(undefined,undefined,{sourceToken:sourceB})).status,403)});
test('identical email and event key are isolated between tenants',async t=>{const f=setup(t),a=await f.make(),b=await f.make(undefined,undefined,'b');assert.notEqual(a,b);assert.throws(()=>f.h.readLead(founderB,a),/not_found/);assert.throws(()=>f.h.readLead(founderA,b),/not_found/)});
test('unauthenticated and cross-tenant draft access blocked',async t=>{const f=setup(t),{id,d,hash}=await f.prepare();assert.throws(()=>f.h.readLead('fake',id),/forbidden/);for(const op of [()=>f.h.readDraft(founderB,d.id),()=>f.h.edit(founderB,d.id,'x','y'),()=>f.h.approve(founderB,d.id,hash),()=>f.h.simulate(founderB,d.id,hash),()=>f.h.suppress(founderB,id,'reply')])assert.throws(op,/not_found/)});
test('worker cannot approve, simulate, verify eligibility or suppress',async t=>{const f=setup(t),{id,d,hash}=await f.prepare();for(const op of [()=>f.h.approve(workerA,d.id,hash),()=>f.h.simulate(workerA,d.id,hash),()=>f.h.verifyEligibility(workerA,id,true),()=>f.h.suppress(workerA,id,'reply')])assert.throws(op,/forbidden/)});
test('approval missing denies simulation',async t=>{const f=setup(t),id=await f.make();f.h.verifyEligibility(founderA,id,true);const d=f.h.createDraft(workerA,id);assert.throws(()=>f.h.simulate(founderA,d.id,f.h.fingerprint(founderA,d.id)),/approval_required/)});
test('edit invalidates approval and stale fingerprint cannot be reapproved',async t=>{const f=setup(t),{d,hash}=await f.prepare();f.h.edit(workerA,d.id,'Edited','Edited body');assert.throws(()=>f.h.simulate(founderA,d.id,hash),/approval_required/);assert.throws(()=>f.h.approve(founderA,d.id,hash),/stale_review/);const current=f.h.fingerprint(founderA,d.id);f.h.approve(founderA,d.id,current);assert.equal(f.h.simulate(founderA,d.id,current).externalSend,false)});
test('wrong fingerprint denied',async t=>{const f=setup(t),{d}=await f.prepare();assert.throws(()=>f.h.simulate(founderA,d.id,'bogus'),/approval_required/)});
test('revoked then restored eligibility invalidates existing approval',async t=>{const f=setup(t),{id,d,hash}=await f.prepare();f.h.verifyEligibility(founderA,id,false);assert.throws(()=>f.h.simulate(founderA,d.id,hash),/not_eligible/);f.h.verifyEligibility(founderA,id,true);assert.throws(()=>f.h.simulate(founderA,d.id,hash),/approval_required/)});
for(const reason of ['reply','bounce','opt_out'])test('stop on '+reason+' before approved simulation and remain stopped on replay',async t=>{const f=setup(t),{id,d,hash}=await f.prepare();f.h.suppress(founderA,id,reason);assert.equal(await f.make(),id);assert.throws(()=>f.h.simulate(founderA,d.id,hash),/suppressed/);assert.throws(()=>f.h.createDraft(founderA,id),/suppressed/);assert.throws(()=>f.h.verifyEligibility(founderA,id,true),/suppressed/)});
test('receipt is one-use across restart',async t=>{const f=setup(t),{d,hash}=await f.prepare();f.h.simulate(founderA,d.id,hash);assert.throws(()=>f.reopen().simulate(founderA,d.id,hash),/approval_required/)});
test('followups require five weekdays and have maximum two',async t=>{const f=setup(t),{id,d,hash}=await f.prepare();f.h.simulate(founderA,d.id,hash);f.setTime('2026-12-27T18:00:00Z');assert.throws(()=>f.h.createDraft(founderA,id),/not_due/);for(const [date,step] of [['2026-12-28T16:00:00Z',1],['2027-01-04T16:00:00Z',2]]){f.setTime(date);const d=f.h.createDraft(workerA,id),h=f.h.fingerprint(founderA,d.id);f.h.approve(founderA,d.id,h);assert.equal(f.h.simulate(founderA,d.id,h).step,step)}f.setTime('2027-01-11T16:00:00Z');assert.throws(()=>f.h.createDraft(founderA,id),/followup_limit/)});
test('weekends do not count; no weekend simulated sending',async t=>{const f=setup(t),{d,hash}=await f.prepare();assert.equal(nextBusinessDay('2026-12-25'),'2027-01-01');f.setTime('2026-12-26T16:00:00Z');assert.throws(()=>f.h.simulate(founderA,d.id,hash),/weekend/)});
test('global daily cap 10 across tenants, resets on next Central weekday',async t=>{const f=setup(t);let last;for(let i=0;i<11;i++){const x=await f.prepare('synthetic-event-'+String(i).padStart(4,'0'),'pilot'+i+'@example.invalid',i%2?'a':'b');if(i<10)f.h.simulate(x.who,x.d.id,x.hash);else last=x}assert.throws(()=>f.h.simulate(last.who,last.d.id,last.hash),/daily_limit/);f.setTime('2026-12-22T05:59:00Z');assert.throws(()=>f.h.simulate(last.who,last.d.id,last.hash),/daily_limit/);f.setTime('2026-12-22T06:00:00Z');assert.equal(f.h.simulate(last.who,last.d.id,last.hash).day,'2026-12-22')});
test('phone only intake retained but email draft prohibited',async t=>{const f=setup(t),r=await f.intake(undefined,null,{phone:'+1 555 010 1234'});assert.equal(r.status,201);const {leadId}=await r.json();f.h.verifyEligibility(founderA,leadId,true);assert.throws(()=>f.h.createDraft(founderA,leadId),/not_eligible/)});
test('submission consent false rejected by original intake module',async t=>{const f=setup(t);assert.equal((await f.intake(undefined,undefined,{consent:false})).status,400)});
test('duplicate draft creation returns same draft and no additional message',async t=>{const f=setup(t),id=await f.make();f.h.verifyEligibility(founderA,id,true);assert.equal(f.h.createDraft(founderA,id).id,f.h.createDraft(workerA,id).id)});

test('four independent worker threads contend for one durable intake event',async t=>{
 const {Worker}=await import('node:worker_threads');
 const {DatabaseSync}=await import('node:sqlite');
 const dir=mkdtempSync(join(tmpdir(),'hf-crm-011-concurrent-'));
 const settings={path:join(dir,'synthetic.sqlite'),secret,sources:[{token:sourceA,tenant:'a',origin:originA}],principals:[]};
 openHarness(settings).close();
 const barrier=new SharedArrayBuffer(8),shared=new Int32Array(barrier);
 const workers=[];t.after(async()=>{await Promise.all(workers.map(w=>w.terminate()));rmSync(dir,{recursive:true,force:true})});
 let ready=0,release;
 const allReady=new Promise(r=>release=r);
 const results=Array.from({length:4},()=>new Promise((resolve,reject)=>{
  const w=new Worker(new URL('./replay-worker.mjs',import.meta.url),{workerData:{settings,barrier,sourceToken:sourceA}});workers.push(w);
  let result;
  w.on('error',reject);w.on('exit',code=>{if(code!==0||!result)reject(new Error('worker exit '+code+' or missing result'));else resolve(result)});
  w.on('message',m=>{if(m.ready){if(++ready===4)release()}else result=m});
 }));
 const timeout=setTimeout(()=>{Atomics.store(shared,1,1);Atomics.notify(shared,1);release()},5000);
 await allReady;clearTimeout(timeout);assert.equal(Atomics.load(shared,0),4);
 Atomics.store(shared,1,1);Atomics.notify(shared,1,4);
 const r=await Promise.all(results);assert.ok(r.every(x=>x.status===201));assert.equal(new Set(r.map(x=>x.body.leadId)).size,1);
 const db=new DatabaseSync(settings.path);try{db.exec('PRAGMA busy_timeout=5000');assert.equal(db.prepare('SELECT count(*) AS n FROM leads').get().n,1);assert.equal(db.prepare('SELECT count(*) AS n FROM events').get().n,1)}finally{db.close()}
});
test('four independent OS processes contend for one durable intake event',async t=>{
 const {fork}=await import('node:child_process');
 const {DatabaseSync}=await import('node:sqlite');
 const dir=mkdtempSync(join(tmpdir(),'hf-crm-011-process-'));
 const settings={path:join(dir,'synthetic.sqlite'),secret,sources:[{token:sourceA,tenant:'a',origin:originA}],principals:[]};
 openHarness(settings).close();
 const children=[];let ready=0;let releaseReady;const allReady=new Promise(r=>releaseReady=r);
 t.after(async()=>{for(const c of children)if(c.exitCode===null&&c.signalCode===null)c.kill();await Promise.all(children.map(c=>c.exitCode!==null||c.signalCode!==null?Promise.resolve():new Promise(r=>c.once('exit',r))));rmSync(dir,{recursive:true,force:true})});
 const pending=Array.from({length:4},()=>new Promise((resolve,reject)=>{
  const c=fork(new URL('./replay-process.mjs',import.meta.url),[],{stdio:['ignore','ignore','ignore','ipc']});children.push(c);
  let result;
  c.on('error',reject);c.on('exit',code=>{if(code!==0||!result)reject(Error('process exit '+code+' or missing result'));else resolve(result)});
  c.on('message',m=>{if(m.ready){if(++ready===4)releaseReady()}else if(m.error)reject(Error(m.error));else result=m});
  c.send({settings,sourceToken:sourceA});
 }));
 const timer=setTimeout(releaseReady,5000);await allReady;clearTimeout(timer);assert.equal(ready,4);
 for(const c of children)c.send('go');
 const results=await Promise.all(pending);assert.ok(results.every(x=>x.status===201));assert.equal(new Set(results.map(x=>x.body.leadId)).size,1);
 const db=new DatabaseSync(settings.path);try{db.exec('PRAGMA busy_timeout=5000');assert.equal(db.prepare('SELECT count(*) AS n FROM leads').get().n,1);assert.equal(db.prepare('SELECT count(*) AS n FROM events').get().n,1)}finally{db.close()}
});
test('reply after first receipt prevents all subsequent followups',async t=>{const f=setup(t),{id,d,hash}=await f.prepare();f.h.simulate(founderA,d.id,hash);f.h.suppress(founderA,id,'reply');f.setTime('2027-01-11T16:00:00Z');assert.throws(()=>f.h.createDraft(founderA,id),/suppressed/)});
