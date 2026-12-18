import test from "node:test";
import assert from "node:assert/strict";
import {createVercelGatewayMockProvider as create} from "../lib/ai-runtime/vercel-gateway-provider.mjs";
import {createLocalRuntime} from "../lib/ai-runtime/runtime.mjs";
const opt={enabled:true,mode:"mock",contextWindow:4096,maxOutputTokens:64};
const payload=()=>({id:"mock-1",choices:[{finish_reason:"stop",message:{role:"assistant",content:"Review"}}],usage:{prompt_tokens:8,completion_tokens:3,total_tokens:11}});
const resp=(p=payload(),status=200)=>({status,async json(){return p}});
const make=transport=>create({...opt,transport});
const messages=[{role:"user",content:"Synthetic inquiry"}];
const profile=p=>({id:"mock",provider:"vercel-gateway-mock",model:"openai/gpt-4o-mini",inputUsdPerMillionTokens:1,outputUsdPerMillionTokens:2,capabilities:p.capabilities});
const req=(overrides={})=>({requestId:"r",tenantId:"t",actorId:"a",agentId:"mate",idempotencyKey:"i",modelProfile:"mock",messages,limits:{maxOutputTokens:64,maxCostUsd:0.01,tenantBudgetUsd:0.02},...overrides});
test("default and live mode disabled; transport required",()=>{
  assert.throws(()=>create(),{code:"GATEWAY_DISABLED"});
  assert.throws(()=>create({...opt,mode:"live",transport(){}}),{code:"GATEWAY_DISABLED"});
  assert.throws(()=>create(opt),{code:"GATEWAY_CONFIG"});
});
test("fixed endpoint/model and exact capped payload without credentials",async()=>{
  const p=make(async(url,init)=>{
    assert.equal(url,"https://ai-gateway.vercel.sh/v1/chat/completions");
    assert.equal(init.method,"POST");assert.equal(init.redirect,"error");
    assert.deepEqual(init.headers,{"content-type":"application/json"});
    assert.deepEqual(JSON.parse(init.body),{model:"openai/gpt-4o-mini",messages,max_tokens:64,stream:false});
    return resp();
  });
  const r=await p.generate({messages,model:"override"});
  assert.deepEqual(r.usage,{inputTokens:8,outputTokens:3});assert.equal(r.output,"Review");
  assert.equal(p.capabilities.toolCalling,false);
});
test("invalid roles and cancelled requests never dispatch",async()=>{
  const p=make(async()=>assert.fail());
  await assert.rejects(p.generate({messages:[{role:"tool",content:"x"}]}),{code:"INVALID_MESSAGES"});
  await assert.rejects(p.generate({messages,signal:AbortSignal.abort()}),{code:"CANCELLED"});
});
for(const [name,mutate,code] of [
  ["missing usage",p=>delete p.usage,"GATEWAY_USAGE"],
  ["fractional usage",p=>p.usage.prompt_tokens=.5,"GATEWAY_USAGE"],
  ["output cap",p=>p.usage.completion_tokens=65,"GATEWAY_USAGE"],
  ["context overflow",p=>p.usage.prompt_tokens=4096,"GATEWAY_USAGE"],
  ["inconsistent total",p=>p.usage.total_tokens=99,"GATEWAY_USAGE"],
  ["tool call",p=>p.choices[0].message.tool_calls=[{id:"x"}],"GATEWAY_RESPONSE"],
  ["multiple choices",p=>p.choices.push(p.choices[0]),"GATEWAY_RESPONSE"],
  ["empty output",p=>p.choices[0].message.content=" ","GATEWAY_RESPONSE"],
]) test("rejects "+name,async()=>{const p=payload();mutate(p);await assert.rejects(make(async()=>resp(p)).generate({messages}),{code});});
test("sanitized errors and no retry",async()=>{
  let n=0;const p=make(async()=>{n++;throw Error("private-fixture")});
  await assert.rejects(p.generate({messages}),e=>e.code==="GATEWAY_TRANSPORT"&&!e.message.includes("private-fixture"));
  assert.equal(n,1);await assert.rejects(make(async()=>resp(null,429)).generate({messages}),{code:"GATEWAY_HTTP"});
});
test("profile mismatch",()=>{const p=make(async()=>assert.fail());assert.throws(()=>createLocalRuntime({provider:p,profile:{...profile(p),model:"other"}}),{code:"PROVIDER_PROFILE_MISMATCH"});});
test("full-context reserve blocks low budget before dispatch",async()=>{
  const p=make(async()=>assert.fail()),r=createLocalRuntime({provider:p,profile:profile(p)});
  await assert.rejects(r.run(req({limits:{...req().limits,maxCostUsd:.0001}})),{code:"REQUEST_BUDGET_EXCEEDED"});
});
test("reconcile valid usage",async()=>{
  const p=make(async()=>resp()),r=createLocalRuntime({provider:p,profile:profile(p)}),v=await r.run(req());
  assert.equal(v.cost.maximumReservedUsd,4224/1e6);assert.equal(v.cost.actualUsd,14/1e6);assert.deepEqual(v.toolCalls,[]);assert.equal(r.ledger.snapshot("t").reservedUsd,0);
});
test("unknown usage retains reservation and denies duplicate",async()=>{
  let n=0;const p=make(async()=>{n++;const x=payload();delete x.usage;return resp(x)}),r=createLocalRuntime({provider:p,profile:profile(p)});
  await assert.rejects(r.run(req()),{code:"GATEWAY_USAGE"});assert.equal(r.ledger.snapshot("t").reservedUsd,4224/1e6);
  await assert.rejects(r.run(req()),{code:"DUPLICATE_REQUEST"});assert.equal(n,1);
});
test("pre-cancelled runtime releases reservation",async()=>{
  const p=make(async()=>assert.fail()),r=createLocalRuntime({provider:p,profile:profile(p)});
  await assert.rejects(r.run(req(),{signal:AbortSignal.abort()}),{code:"CANCELLED"});assert.equal(r.ledger.snapshot("t").reservedUsd,0);
});
