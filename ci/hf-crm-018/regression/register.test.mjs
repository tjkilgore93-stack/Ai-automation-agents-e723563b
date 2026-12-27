import test from 'node:test'
import assert from 'node:assert/strict'
import {createRegisterReader} from '../overlay/auth-app/lib/outreach-review/register.mjs'
const org='org-one', row={organizationId:org,id:'synthetic-1',business:'Synthetic HVAC',sector:'HVAC',email:'example@example.test'}
const reader=(rows,context=async()=>[{id:org}])=>createRegisterReader({founderReview:{context},readScopedRegister:async()=>rows})
test('unknown evidence held',async()=>assert.deepEqual((await reader([row]).list(org))[0],{id:row.id,business:row.business,sector:'HVAC',channel:'email',disposition:'HOLD',reason:'AUTHORITATIVE_PROOF_REQUIRED',canSend:false,canApprove:false}))
test('claimed subscribed never authorizes',async()=>assert.equal((await reader([{...row,subscriptionStatus:'subscribed',canSend:true,canApprove:true}]).list(org))[0].canApprove,false))
for(const flag of ['priorHardBounce','reply','optOut'])test(flag+' suppresses',async()=>assert.equal((await reader([{...row,[flag]:true}]).list(org))[0].disposition,'SUPPRESS'))
test('unsubscribed suppresses',async()=>assert.equal((await reader([{...row,subscriptionStatus:'unsubscribed'}]).list(org))[0].disposition,'SUPPRESS'))
test('unknown channel held',async()=>assert.equal((await reader([{...row,email:null}]).list(org))[0].reason,'CHANNEL_UNVERIFIED'))
test('foreign organization denied before data read',async()=>{let called=false;const r=createRegisterReader({founderReview:{context:async()=>[{id:org}]},readScopedRegister:async()=>{called=true;return []}});await assert.rejects(r.list('other'),/register_denied/);assert.equal(called,false)})
test('founder failure denied before read',async()=>{let called=false;const r=createRegisterReader({founderReview:{context:async()=>{throw Error('review_forbidden')}},readScopedRegister:async()=>{called=true;return []}});await assert.rejects(r.list(org),/review_forbidden/);assert.equal(called,false)})
test('cross-org row rejected',async()=>assert.rejects(reader([{...row,organizationId:'foreign'}]).list(org),/register_invalid/))
test('duplicate row rejected',async()=>assert.rejects(reader([row,row]).list(org),/register_invalid/))
test('malformed dataset rejected',async()=>assert.rejects(reader(null).list(org),/register_unavailable/))
test('no recipient or untrusted proof fields exposed',async()=>{const [r]=await reader([{...row,proofId:'fake',secret:'fake'}]).list(org);assert.equal('email' in r,false);assert.equal('proofId' in r,false);assert.equal('secret' in r,false)})
