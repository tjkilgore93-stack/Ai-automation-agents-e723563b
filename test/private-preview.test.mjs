import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {verifySource,verifyHosted,verifyApproval,candidate,branch} from "../scripts/verify-private-preview.mjs";
const read = file => JSON.parse(readFileSync(file, "utf8"));
const registry = read("release/registry.json");
const config = read("wrangler.jsonc");
const tree = "e52b887a6dfdff4893535d8d178f4baebd0c91d2";
const context = {GITHUB_ACTOR:"tjkilgore93-stack",GITHUB_TRIGGERING_ACTOR:"tjkilgore93-stack",
 GITHUB_REF:"refs/heads/refactor/hyperfya-layout",GITHUB_EVENT_NAME:"workflow_dispatch",GITHUB_REPOSITORY:registry.repository};
test("manual founder dispatch requires the pinned source",()=>{
 verifySource(context,candidate,tree);
 for(const key of Object.keys(context)) assert.throws(()=>verifySource({...context,[key]:"other"},candidate,tree));
 assert.throws(()=>verifySource(context,"main",tree));
 assert.throws(()=>verifySource(context,candidate,"other"));
});
test("typed input alone cannot release the blocked API",()=>{
 assert.throws(()=>verifyApproval(registry,config,candidate));
 const fixture=structuredClone(registry);
 fixture.previewApprovalSha=candidate;
 assert.throws(()=>verifyApproval(fixture,config,candidate),/root-funnel/);
 const api=fixture.applications.find(a=>a.id==="root-funnel");
 api.status=api.target.readiness="verified";
 api.preview.enabled=api.target.deployEnabled=true;
 api.blockers=[];
 verifyApproval(fixture,config,candidate);
 for(const v of ["", "main", "2775eb7"]) assert.throws(()=>verifyApproval(fixture,config,v));
});
const founder="owner@example.invalid";
const policy={id:"83f6ba22-156d-44f8-a437-1fdbfb146800",decision:"allow",include:[{email:{email:founder}}]};
const app={domain:"*.hyperfya.pages.dev",type:"self_hosted",policies:[{id:policy.id}]};
const pages={name:"hyperfya",subdomain:"hyperfya.pages.dev",production_branch:"feat/hyperfya-automation-engine",
 deployment_configs:{preview:{d1_databases:{HYPERFYA_DB:{id:config.env.preview.d1_databases[0].database_id}}},production:{}}};
test("expected preview only",()=>verifyHosted(pages,app,policy,founder));
for(const [name,change] of Object.entries({
 production:p=>p.production_branch=branch,
 wrongProject:p=>p.name="other",
 wrongDB:p=>p.deployment_configs.preview.d1_databases.HYPERFYA_DB.id="other",
 productionDB:p=>p.deployment_configs.production.d1_databases={HYPERFYA_DB:{}},
 integration:p=>p.deployment_configs.preview.env_vars={RESEND_API_KEY:{}},
 wrongDomain:(_,a)=>a.domain="hyperfya.pages.dev",
 extraPolicy:(_,a)=>a.policies.push({id:"extra"}),
 bypass:(_,a,r)=>r.decision="bypass",
 extraIdentity:(_,a,r)=>r.include.push({everyone:{}}),
 wrongIdentity:(_,a,r)=>r.include[0].email.email="other@example.invalid"
})) test("reject "+name,()=>{
 const [p,a,r]=structuredClone([pages,app,policy]);
 change(p,a,r);assert.throws(()=>verifyHosted(p,a,r,founder));
});
