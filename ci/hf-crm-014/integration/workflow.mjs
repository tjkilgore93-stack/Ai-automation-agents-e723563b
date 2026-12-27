// Offline-only integration harness. No transport, network client, or production credentials.
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {createIntakeHandler} from '../ci/hyperfya-crm-postgres17/intake-handler.mjs';
import {qualifyLead} from '../lead-agent/qualification.js';
export const digest = value => createHash('sha256').update(value).digest('hex');
const day = ms => new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).format(ms);
export function nextBusinessDay(date,n=5) {
  const d=new Date(date+'T12:00:00Z');
  while(n>0){d.setUTCDate(d.getUTCDate()+1);if(d.getUTCDay()!==0&&d.getUTCDay()!==6)n--;}
  return d.toISOString().slice(0,10);
}
const weekend = date => [0,6].includes(new Date(date+'T12:00:00Z').getUTCDay());
const fail = code => {throw new Error(code)};
const exact = d => digest(JSON.stringify([d.tenant,d.lead_id,d.recipient,d.subject,d.body,d.revision,d.step]));
export function openHarness({path,secret,sources,principals,clock=Date.now}) {
  // Fixed, synthetic trusted fixture registry, not a real user authentication provider.
  const registry = new Map(sources.map(s=>[digest(s.token),{tenant:s.tenant,origin:s.origin}]));
  const actors = new Map(principals.map(p=>[p.token,{tenant:p.tenant,role:p.role,id:p.id}]));
  const db=new DatabaseSync(path);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS leads(tenant TEXT,id TEXT,identity TEXT,email TEXT,phone TEXT,message TEXT,consent INTEGER,eligibility TEXT DEFAULT 'unknown',suppression TEXT,PRIMARY KEY(tenant,id),UNIQUE(tenant,identity));
  CREATE TABLE IF NOT EXISTS events(tenant TEXT,source TEXT,event_key TEXT,payload_hash TEXT,lead_id TEXT,PRIMARY KEY(tenant,source,event_key),FOREIGN KEY(tenant,lead_id) REFERENCES leads(tenant,id));
  CREATE TABLE IF NOT EXISTS drafts(tenant TEXT,id TEXT,lead_id TEXT,recipient TEXT,subject TEXT,body TEXT,revision INTEGER,step INTEGER,state TEXT,approved_hash TEXT,approved_by TEXT,PRIMARY KEY(tenant,id),UNIQUE(tenant,lead_id,step),FOREIGN KEY(tenant,lead_id) REFERENCES leads(tenant,id));
  CREATE TABLE IF NOT EXISTS receipts(tenant TEXT,draft_id TEXT,lead_id TEXT,step INTEGER,local_day TEXT,approved_hash TEXT,PRIMARY KEY(tenant,draft_id),UNIQUE(tenant,lead_id,step),FOREIGN KEY(tenant,draft_id) REFERENCES drafts(tenant,id));`);
  const get=(sql,...args)=>db.prepare(sql).get(...args);
  const run=(sql,...args)=>db.prepare(sql).run(...args);
  const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const value=fn();db.exec('COMMIT');return value}catch(e){db.exec('ROLLBACK');throw e}};
  const actor=(token,founder=false)=>{const p=actors.get(token);if(!p||(founder&&p.role!=='founder'))fail('forbidden');return p};
  const lead=(p,id)=>get('SELECT * FROM leads WHERE tenant=? AND id=?',p.tenant,id)||fail('not_found');
  const draft=(p,id)=>get('SELECT * FROM drafts WHERE tenant=? AND id=?',p.tenant,id)||fail('not_found');
  const allowed=l=>{if(l.suppression)fail('suppressed');if(!l.email||l.consent!==1||l.eligibility!=='verified')fail('not_eligible')};
  const progress=(p,l)=>get('SELECT count(*) AS count,max(local_day) AS last FROM receipts WHERE tenant=? AND lead_id=?',p.tenant,l.id);
  const rpc=async(name,a)=>{
    if(name!=='create_integrated_organization_lead')return {error:{code:'42501'}};
    const source=registry.get(a.p_source_key_hash);
    if(!source||source.origin!==a.p_origin)return {error:{code:'42501'}};
    return tx(()=>{
      const tenant=source.tenant;
      const hash=digest(JSON.stringify(a));
      const before=get('SELECT * FROM events WHERE tenant=? AND source=? AND event_key=?',tenant,a.p_source_key_hash,a.p_idempotency_key);
      if(before)return before.payload_hash===hash?{data:before.lead_id,error:null}:{error:{code:'22023'}};
      const identity=a.p_email?'email:'+a.p_email:'phone:'+a.p_phone.replace(/[^0-9+]/g,'');
      let l=get('SELECT id FROM leads WHERE tenant=? AND identity=?',tenant,identity);
      if(!l){l={id:randomUUID()};run('INSERT INTO leads(tenant,id,identity,email,phone,message,consent) VALUES(?,?,?,?,?,?,?)',tenant,l.id,identity,a.p_email,a.p_phone,a.p_message??'',Number(a.p_service_consent===true))}
      run('INSERT INTO events VALUES(?,?,?,?,?)',tenant,a.p_source_key_hash,a.p_idempotency_key,hash,l.id);
      return {data:l.id,error:null};
    });
  };
  return Object.freeze({
    intake:createIntakeHandler({secret,rpc}),
    readLead(token,id){return {...lead(actor(token),id)}},
    // Synthetic eligibility assertion only: never infer from the intake consent.
    verifyEligibility(token,id,verified){const p=actor(token,true);return tx(()=>{const l=lead(p,id);if(l.suppression)fail('suppressed');const next=verified===true?'verified':'unknown';run('UPDATE leads SET eligibility=? WHERE tenant=? AND id=?',next,p.tenant,id);if(l.eligibility!==next)run("UPDATE drafts SET state='draft',revision=revision+1,approved_hash=NULL,approved_by=NULL WHERE tenant=? AND lead_id=? AND state='approved'",p.tenant,id)})},
    createDraft(token,id){const p=actor(token);return tx(()=>{
      const l=lead(p,id);allowed(l);const {count,last}=progress(p,l);
      if(count>=3)fail('followup_limit');
      if(last&&day(clock())<nextBusinessDay(last))fail('not_due');
      const prior=get('SELECT * FROM drafts WHERE tenant=? AND lead_id=? AND step=?',p.tenant,id,count);if(prior)return {...prior};
      // Deterministic template; no LLM call or unsanitized inbound text in the outbound body.
      const qualification=qualifyLead({email:l.email,consent:true,problem:l.message.slice(0,1200),businessType:'Home services',desiredOutcome:'Request a callback'});
      if(!qualification.requiresHumanApproval||qualification.maySendCustomerMessage)fail('qualification_policy');
      const d={tenant:p.tenant,id:randomUUID(),lead_id:id,recipient:l.email,subject:count?'Following up on your inquiry':'Thanks for your inquiry',body:count?'Would you still like to discuss your request?':'Thanks for reaching out. Would you like to arrange a callback?',revision:1,step:count,state:'draft'};
      run('INSERT INTO drafts(tenant,id,lead_id,recipient,subject,body,revision,step,state) VALUES(?,?,?,?,?,?,?,?,?)',d.tenant,d.id,d.lead_id,d.recipient,d.subject,d.body,d.revision,d.step,d.state);
      return {...d};
    })},
    readDraft(token,id){return {...draft(actor(token),id)}},
    edit(token,id,subject,body){const p=actor(token);return tx(()=>{const d=draft(p,id);allowed(lead(p,d.lead_id));if(d.state==='simulated')fail('already_simulated');if(typeof subject!=='string'||typeof body!=='string'||!subject.trim()||!body.trim()||subject.length>200||body.length>4000||/[\r\n]/.test(subject))fail('invalid_draft');run("UPDATE drafts SET subject=?,body=?,revision=revision+1,state='draft',approved_hash=NULL,approved_by=NULL WHERE tenant=? AND id=?",subject,body,p.tenant,id);return {...draft(p,id)}})},
    fingerprint(token,id){return exact(draft(actor(token),id))},
    approve(token,id,hash){const p=actor(token,true);return tx(()=>{const d=draft(p,id);allowed(lead(p,d.lead_id));if(d.state!=='draft')fail('not_draft');if(exact(d)!==hash)fail('stale_review');run("UPDATE drafts SET state='approved',approved_hash=?,approved_by=? WHERE tenant=? AND id=?",hash,p.id,p.tenant,id)})},
    suppress(token,id,reason){const p=actor(token,true);if(!['reply','bounce','opt_out'].includes(reason))fail('invalid_reason');return tx(()=>{lead(p,id);run("UPDATE leads SET suppression=coalesce(suppression,?),eligibility='unknown' WHERE tenant=? AND id=?",reason,p.tenant,id);run("UPDATE drafts SET state='blocked',approved_hash=NULL,approved_by=NULL WHERE tenant=? AND lead_id=? AND state!='simulated'",p.tenant,id)})},
    // Deliberately records only a synthetic receipt. There is no send capability.
    simulate(token,id,hash){const p=actor(token,true);return tx(()=>{
      const d=draft(p,id),l=lead(p,d.lead_id);allowed(l);
      if(d.state!=='approved'||!d.approved_by||d.approved_hash!==hash||exact(d)!==hash)fail('approval_required');
      const today=day(clock()),{count,last}=progress(p,l);
      if(weekend(today))fail('weekend');
      if(count>=3||d.step!==count)fail('followup_limit');
      if(last&&today<nextBusinessDay(last))fail('not_due');
      if(get('SELECT count(*) AS n FROM receipts WHERE local_day=?',today).n>=10)fail('daily_limit');
      run('INSERT INTO receipts VALUES(?,?,?,?,?,?)',p.tenant,id,l.id,d.step,today,hash);
      run("UPDATE drafts SET state='simulated' WHERE tenant=? AND id=?",p.tenant,id);
      return Object.freeze({simulated:true,externalSend:false,day:today,step:d.step});
    })},
    close(){db.close()}
  });
}
