import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync,chmodSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {reconcile} from './reconcile.mjs'
import {createPrivateRegister} from './private-source.mjs'
const org='10000000-0000-4000-8000-000000000001',foreign='10000000-0000-4000-8000-000000000002',actor='20000000-0000-4000-8000-000000000001',employee='20000000-0000-4000-8000-000000000002'
const now=Date.parse('2026-12-27T16:00:00Z'),policy={portalId:'123',brandId:0,subscriptionId:'456'},row={organizationId:org,email:'synthetic@example.invalid',contactId:'789',contactRevision:4}
const capture={source:'hubspot-2026-09',organizationId:org,portalId:policy.portalId,brandId:0,subscriptionId:policy.subscriptionId,recipient:row.email,contactId:row.contactId,contactRevision:4,observedAt:'2026-12-27T15:00:00Z',globalResponse:{status:'COMPLETE',results:[]},typeResponse:{status:'COMPLETE',results:[{subscriberIdString:row.email,channel:'EMAIL',subscriptionId:456,status:'SUBSCRIBED',source:'synthetic test',timestamp:'2026-12-26T12:00:00Z'}]}}
function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'hf-crm-019-'));chmodSync(root,0o700)
 const path=join(root,'private.sqlite');const db=new DatabaseSync(path)
 db.exec(readFileSync(new URL('./schema.synthetic.sql',import.meta.url),'utf8'))
 db.prepare('INSERT INTO workspace_roles VALUES(?,?,?)').run(actor,'founder','active');db.prepare('INSERT INTO workspace_roles VALUES(?,?,?)').run(employee,'employee','active')
 for(const u of [actor,employee])db.prepare('INSERT INTO organization_memberships VALUES(?,?,?,?)').run(org,u,'owner','active')
 db.prepare('INSERT INTO register_policy VALUES(?,?,?,?)').run(org,policy.portalId,0,policy.subscriptionId)
 for(const o of [org,foreign])db.prepare('INSERT INTO prospects VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(o,'SYN-01',o===org?'Synthetic prospect':'Foreign secret','HVAC',row.email,row.contactId,4,0,0,0,JSON.stringify(capture))
 db.close();chmodSync(path,0o600);t.after(()=>rmSync(root,{recursive:true,force:true}))
 const reader=(who=actor)=>createPrivateRegister({databasePath:path,verifyUser:async()=>({userId:who}),clock:()=>now})
 const edit=(sql,...args)=>{const w=new DatabaseSync(path);try{w.prepare(sql).run(...args)}finally{w.close()}}
 return {path,reader,edit}
}
const decision=(c=capture,r=row,p=policy,n=now)=>reconcile(r,p,c,n)
test('exact current subscribed evidence is only an observation: no approval or proof',()=>{const d=decision();assert.equal(d.providerStatus,'subscribed');assert.equal(d.disposition,'HOLD');assert.match(d.digest,/^[0-9a-f]{64}$/);assert.equal(d.canSend,false);assert.equal(d.canApprove,false);assert.equal(d.canIssueProof,false)})
test('missing evidence held',()=>assert.equal(decision(null).reason,'PROVIDER_EVIDENCE_UNAVAILABLE'))
test('missing policy held',()=>assert.equal(decision(capture,row,null).reason,'POLICY_UNCONFIGURED'))
for(const [key,value] of Object.entries({portalId:'124',brandId:1,subscriptionId:'457',organizationId:foreign,recipient:'other@example.invalid',contactRevision:3,contactId:'790',source:'untrusted'}))test('wrong '+key+' held',()=>assert.equal(decision({...capture,[key]:value}).reason,'EVIDENCE_BINDING_MISMATCH'))
test('24h boundary expires',()=>assert.equal(decision(capture,row,policy,Date.parse('2026-12-28T15:00:00Z')).reason,'EVIDENCE_STALE'))
test('future observation held',()=>assert.equal(decision({...capture,observedAt:'2026-12-27T17:00:00Z'}).reason,'EVIDENCE_STALE'))
test('partial response held',()=>assert.equal(decision({...capture,typeResponse:{...capture.typeResponse,status:'PENDING'}}).reason,'EVIDENCE_INCOMPLETE'))
test('missing type held',()=>assert.equal(decision({...capture,typeResponse:{status:'COMPLETE',results:[]}}).reason,'TYPE_STATUS_MISSING'))
test('duplicate matching rows held',()=>assert.equal(decision({...capture,typeResponse:{status:'COMPLETE',results:[...capture.typeResponse.results,...capture.typeResponse.results]}}).reason,'EVIDENCE_CONFLICT'))
const status=s=>({...capture,typeResponse:{status:'COMPLETE',results:[{...capture.typeResponse.results[0],status:s}]}})
test('not specified held',()=>assert.equal(decision(status('NOT_SPECIFIED')).reason,'TYPE_NOT_SPECIFIED'))
test('type unsubscribed suppresses',()=>assert.equal(decision(status('UNSUBSCRIBED')).disposition,'SUPPRESS'))
test('global unsubscribe suppresses',()=>assert.equal(decision({...capture,globalResponse:{status:'COMPLETE',results:[{channel:'EMAIL',subscriberIdString:row.email,status:'UNSUBSCRIBED',wideStatusType:'PORTAL_WIDE'}]}}).disposition,'SUPPRESS'))
test('global not specified holds',()=>assert.equal(decision({...capture,globalResponse:{status:'COMPLETE',results:[{channel:'EMAIL',subscriberIdString:row.email,status:'NOT_SPECIFIED',wideStatusType:'PORTAL_WIDE'}]}}).reason,'GLOBAL_STATUS_UNKNOWN'))
for(const flag of ['priorHardBounce','reply','optOut'])test(flag+' takes precedence',()=>assert.equal(decision(capture,{...row,[flag]:true}).disposition,'SUPPRESS'))
test('invalid channel held',()=>assert.equal(decision(capture,{...row,email:null}).reason,'CHANNEL_UNVERIFIED'))
test('actual read-only DB owner sees only own tenant with no addresses, no proof output',async t=>{const f=fixture(t);const before=readFileSync(f.path);const r=await f.reader().list(org);assert.equal(r.length,1);assert.equal(r[0].business,'Synthetic prospect');assert.equal(r[0].providerStatus,'subscribed');assert.equal(r[0].canApprove,false);assert.equal('email'in r[0],false);assert.equal('digest'in r[0],false);assert.deepEqual(readFileSync(f.path),before)})
test('foreign tenant rejected',async t=>{const f=fixture(t);await assert.rejects(f.reader().list(foreign),/register_denied/)})
test('employee owner rejected',async t=>{const f=fixture(t);await assert.rejects(f.reader(employee).list(org),/register_denied/)})
test('invalid identity rejected',async t=>{const f=fixture(t);await assert.rejects(f.reader('fake').list(org),/register_denied/)})
test('membership revoked on next read',async t=>{const f=fixture(t);await f.reader().list(org);f.edit('UPDATE organization_memberships SET status=? WHERE user_id=?','revoked',actor);await assert.rejects(f.reader().list(org),/register_denied/)})
test('global founder suspended on next read',async t=>{const f=fixture(t);await f.reader().list(org);f.edit('UPDATE workspace_roles SET status=? WHERE user_id=?','suspended',actor);await assert.rejects(f.reader().list(org),/register_denied/)})
test('stale recipient revision held at storage boundary',async t=>{const f=fixture(t);f.edit('UPDATE prospects SET contact_revision=5 WHERE organization_id=?',org);assert.equal((await f.reader().list(org))[0].reason,'EVIDENCE_BINDING_MISMATCH')})
test('malformed stored evidence held',async t=>{const f=fixture(t);f.edit('UPDATE prospects SET capture_json=? WHERE organization_id=?','not json',org);assert.equal((await f.reader().list(org))[0].reason,'PROVIDER_EVIDENCE_UNAVAILABLE')})
test('stored bounce suppresses despite positive observation',async t=>{const f=fixture(t);f.edit('UPDATE prospects SET hard_bounce=1 WHERE organization_id=?',org);assert.equal((await f.reader().list(org))[0].disposition,'SUPPRESS')})

test('global incomplete or error response holds',()=>assert.equal(decision({...capture,globalResponse:{status:'COMPLETE',results:[],numErrors:1}}).reason,'GLOBAL_STATUS_UNKNOWN'))
test('type error metadata holds',()=>assert.equal(decision({...capture,typeResponse:{...capture.typeResponse,numErrors:1}}).reason,'EVIDENCE_INCOMPLETE'))
test('wrong global recipient does not establish clear result',()=>assert.equal(decision({...capture,globalResponse:{status:'COMPLETE',results:[{channel:'EMAIL',subscriberIdString:'other@example.invalid',status:'UNSUBSCRIBED',wideStatusType:'PORTAL_WIDE'}]}}).reason,'GLOBAL_STATUS_UNKNOWN'))
test('global opt-out dominates incomplete type response',()=>assert.equal(decision({...capture,typeResponse:{status:'PENDING'},globalResponse:{status:'COMPLETE',results:[{channel:'EMAIL',subscriberIdString:row.email,status:'UNSUBSCRIBED',wideStatusType:'PORTAL_WIDE'}]}}).disposition,'SUPPRESS'))
test('matching brand-wide opt-out suppresses',()=>assert.equal(decision({...capture,globalResponse:{status:'COMPLETE',results:[{channel:'EMAIL',subscriberIdString:row.email,status:'UNSUBSCRIBED',wideStatusType:'BUSINESS_UNIT_WIDE',businessUnitId:0}]}}).disposition,'SUPPRESS'))
