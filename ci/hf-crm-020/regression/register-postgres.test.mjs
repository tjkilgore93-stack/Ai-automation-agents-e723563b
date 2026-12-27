import test from 'node:test'
import assert from 'node:assert/strict'
import {createPostgresRegister} from '../overlay/auth-app/lib/outreach-review/register-postgres.mjs'
const org='10000000-0000-4000-8000-000000000001',foreign='10000000-0000-4000-8000-000000000002'
const row={id:'SYN-1',business:'Synthetic',sector:'HVAC',channel:'email',disposition:'HOLD',reason:'SUBSCRIPTION_OBSERVED_REVIEW_REQUIRED',providerStatus:'subscribed',canSend:false,canApprove:false,canIssueProof:false}
const response={organizationId:org,rows:[row],canSend:false,canApprove:false,canIssueProof:false}
const reader=(r=response,enabled=true)=>createPostgresRegister({enabled,founderReview:{context:async()=>[{id:org}]},rpc:async(name,params)=>{assert.equal(name,'hf_prospect_register_read');assert.deepEqual(params,{p_org:org});return r}})
test('exact safe RPC projection',async()=>assert.deepEqual(await reader().list(org),[row]))
test('disabled register rejects',async()=>assert.rejects(reader(response,false).list(org),/register_denied/))
test('foreign organization rejects before RPC',async()=>{let calls=0;const r=createPostgresRegister({enabled:true,founderReview:{context:async()=>[{id:org}]},rpc:async()=>{calls++;return response}});await assert.rejects(r.list(foreign),/register_denied/);assert.equal(calls,0)})
test('foreign result rejects',async()=>assert.rejects(reader({...response,organizationId:foreign}).list(org),/register_denied/))
test('raw recipient field rejects entire response',async()=>assert.rejects(reader({...response,rows:[{...row,email:'synthetic@example.invalid'}]}).list(org),/register_denied/))
test('forged send permission rejects',async()=>assert.rejects(reader({...response,rows:[{...row,canSend:true}]}).list(org),/register_denied/))
test('duplicate rows reject',async()=>assert.rejects(reader({...response,rows:[row,row]}).list(org),/register_denied/))
test('conflicting result reason rejects',async()=>assert.rejects(reader({...response,rows:[{...row,disposition:'SUPPRESS'}]}).list(org),/register_denied/))
