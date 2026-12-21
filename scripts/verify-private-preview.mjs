import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkPagesPreview } from "./check-pages-preview.mjs";

export const candidate = "2775eb7afc1a986ad51401222def864fc37dd576";
const tree = "e52b887a6dfdff4893535d8d178f4baebd0c91d2";
export const branch = "preview-" + candidate;
const project = "hyperfya";
function requireCheck(condition, message) {
  if (!condition) throw new Error(message);
}

export function verifySource(env, head, files) {
  requireCheck(env.GITHUB_REPOSITORY === "tjkilgore93-stack/Ai-automation-agents-e723563b" &&
    env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
    env.GITHUB_REF === "refs/heads/refactor/hyperfya-layout" &&
    env.GITHUB_ACTOR === "tjkilgore93-stack" && env.GITHUB_TRIGGERING_ACTOR === env.GITHUB_ACTOR,
    "Only a manual founder dispatch on the review branch is allowed");
  requireCheck(head === candidate && files === tree, "Unexpected preview revision");
}

export function verifyApproval(registry, config, confirmation) {
  requireCheck(confirmation === candidate && registry.previewApprovalSha === candidate,
    "Founder confirmation and release approval must identify the reviewed commit");
  const errors = checkPagesPreview(registry, config);
  requireCheck(!errors.length, errors.join("; "));
}

export function verifyHosted(pages, app, policy, founder) {
  requireCheck(pages.name === project && pages.subdomain === "hyperfya.pages.dev" &&
    pages.production_branch === "feat/hyperfya-automation-engine" &&
    pages.production_branch !== branch, "Unexpected Pages project or production branch");
  const preview = pages.deployment_configs?.preview;
  const production = pages.deployment_configs?.production;
  requireCheck(preview?.d1_databases?.HYPERFYA_DB?.id === "997e7344-50c6-4919-948a-00a97b655015" &&
    Object.keys(preview.d1_databases).length === 1 && production &&
    !Object.keys(production.d1_databases ?? {}).length, "Unexpected D1 binding");
  requireCheck(!Object.keys(preview.env_vars ?? {}).some(name => /STRIPE|RESEND|COURSE_ACCESS_SECRET/.test(name)),
    "Live integrations must remain disconnected");
  requireCheck(app.type === "self_hosted" && app.domain === "*.hyperfya.pages.dev" &&
    app.policies?.length === 1 && app.policies[0].id === policy.id &&
    policy.id === "83f6ba22-156d-44f8-a437-1fdbfb146800" &&
    policy.decision === "allow" && policy.include?.length === 1 &&
    typeof founder === "string" && /^[^@\s]+@[^@\s]+$/.test(founder) &&
    policy.include[0].email?.email?.toLowerCase() === founder.toLowerCase(),
    "Founder-only Access could not be confirmed");
}

async function main() {
  const env = process.env;
  const git = ref => execFileSync("git", ["-C", "candidate", "rev-parse", ref], {encoding:"utf8"}).trim();
  verifySource(env, git("HEAD"), git("HEAD^{tree}"));
  if (process.argv[2] === "source") return;
  const json = path => JSON.parse(readFileSync(path, "utf8"));
  verifyApproval(json("release/registry.json"), json("candidate/wrangler.jsonc"), env.APPROVED_SHA);
  if (process.argv[2] === "approval") return;
  requireCheck(process.argv[2] === "hosted", "Unexpected check");
  const id = env.CLOUDFLARE_ACCOUNT_ID;
  requireCheck(/^[a-f0-9]{32}$/.test(id) && env.CLOUDFLARE_API_TOKEN, "Missing Cloudflare credentials");
  async function get(path) {
    const response = await fetch("https://api.cloudflare.com/client/v4/accounts/" + id + path, {
      headers: {Authorization: "Bearer " + env.CLOUDFLARE_API_TOKEN}, redirect: "error", signal: AbortSignal.timeout(15000)
    });
    const data = await response.json();
    requireCheck(response.ok && data.success && data.result, "Cloudflare read failed for " + path);
    return data.result;
  }
  verifyHosted(await get("/pages/projects/hyperfya"),
    await get("/access/apps/7d1c1a02-680b-426a-b1d1-6e4c18a7544d"),
    await get("/access/policies/83f6ba22-156d-44f8-a437-1fdbfb146800"), env.FOUNDER_EMAIL);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
