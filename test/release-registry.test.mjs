import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateRegistry } from "../scripts/validate-release-registry.mjs";

const registry = JSON.parse(
  readFileSync(new URL("../release/registry.json", import.meta.url), "utf8")
);

test("accepts the current fail-closed application registry", () => {
  const result = validateRegistry(registry);
  assert.deepEqual(result.errors, []);
  assert.equal(registry.policy.productionDeploymentEnabled, false);
  assert.equal(registry.policy.productionMigrationsEnabled, false);
  assert.equal(registry.policy.customerDataAccessEnabled, false);
});

test("rejects enabling production deployment", () => {
  const candidate = structuredClone(registry);
  candidate.policy.productionDeploymentEnabled = true;
  assert.match(validateRegistry(candidate).errors.join("\n"), /Production deployment must remain disabled/);
});

test("allows only an explicitly verified isolated Cloudflare Pages Preview deployment", () => {
  const candidate = structuredClone(registry);
  const app = candidate.applications.find((item) => item.id === "landing-pages");
  app.status = "verified";
  app.target.readiness = "verified";
  app.target.deployEnabled = true;
  app.preview.enabled = true;
  assert.deepEqual(validateRegistry(candidate).errors, []);
  assert.equal(candidate.policy.productionDeploymentEnabled, false);
  assert.equal(candidate.policy.productionMigrationsEnabled, false);
  assert.equal(candidate.policy.customerDataAccessEnabled, false);
});

test("rejects preview deployment for an unverified application", () => {
  const candidate = structuredClone(registry);
  candidate.applications[0].preview = {
    enabled: true,
    provider: "render",
    target: "preview-service"
  };
  candidate.applications[0].target.environment = "preview";
  assert.match(validateRegistry(candidate).errors.join("\n"), /preview deployment requires verified status/);
});

test("rejects remote or production commands", () => {
  const candidate = structuredClone(registry);
  candidate.applications[1].commands.migrate = "wrangler d1 migrations apply --remote";
  assert.match(validateRegistry(candidate).errors.join("\n"), /prohibited remote\/production\/deploy operation/);
});

test("rejects environment values where names are expected", () => {
  const candidate = structuredClone(registry);
  candidate.applications[0].requiredEnvironmentVariableNames[0] = "STRIPE_SECRET_KEY=sk_live_example";
  assert.match(validateRegistry(candidate).errors.join("\n"), /uppercase names only/);
});

test("rejects duplicate app identifiers and unsafe root paths", () => {
  const candidate = structuredClone(registry);
  candidate.applications[1].id = candidate.applications[0].id;
  candidate.applications[2].source.rootDir = "../outside";
  const errors = validateRegistry(candidate).errors.join("\n");
  assert.match(errors, /duplicate application id/);
  assert.match(errors, /approved app-root allowlist/);
});

test("rejects lockfile paths that escape the repository", () => {
  const candidate = structuredClone(registry);
  candidate.applications[0].source.lockfile = "../outside/package-lock.json";
  assert.match(
    validateRegistry(candidate, { repoRoot: "/tmp/hyperfya-repo" }).errors.join("\n"),
    /lockfile path must remain inside the repository/
  );
});

test("rejects unknown repositories, refs, providers, and environments", () => {
  const candidate = structuredClone(registry);
  candidate.applications[0].source.ref = "unreviewed-branch";
  candidate.applications[1].target.provider = "unknown-host";
  candidate.applications[2].target.environment = "staging";
  const errors = validateRegistry(candidate).errors.join("\n");
  assert.match(errors, /approved branch allowlist/);
  assert.match(errors, /approved provider allowlist/);
  assert.match(errors, /approved environment/);
});

test("requires protected resources to remain excluded", () => {
  const candidate = structuredClone(registry);
  candidate.excludedResources = [];
  assert.match(validateRegistry(candidate).errors.join("\n"), /Required protected resource exclusion is missing/);
});

test("rejects attempts to register the protected Ingestion Engine repository", () => {
  const candidate = structuredClone(registry);
  candidate.applications[0].source.repository = "tjkilgore93-stack/Ingestion-engine";
  assert.match(validateRegistry(candidate).errors.join("\n"), /source repository must match the approved repository/);
});

test("Auth registry matches the locked runtime and reviewed Worker configuration", () => {
  const app = registry.applications.find((item) => item.id === "auth-app");
  const config = readFileSync(new URL("../apps/auth/cloudflare.config.ts", import.meta.url), "utf8");
  const pkg = JSON.parse(readFileSync(new URL("../apps/auth/package.json", import.meta.url), "utf8"));
  assert.equal(app.source.lockfile, "apps/auth/package-lock.json");
  assert.equal(app.runtime.minimumVersion, "22.23.0");
  assert.ok(pkg.engines.node.includes("^22.23.0"));
  assert.ok(config.includes('name: "' + app.target.workerName + '"'));
  assert.equal(app.preview.target, app.target.workerName);
  assert.equal(app.target.deployEnabled, false);
  assert.equal(app.preview.enabled, false);
});
for (const [name, mutate, message] of [
  ["wrong Worker", a => a.target.workerName = "hyperfya-auth", /Auth preview target/],
  ["wrong runtime", a => a.runtime.minimumVersion = "22.0.0", /Auth requires the committed lockfile/],
  ["unlocked install", a => a.commands.install = "npm install", /Auth requires the committed lockfile/],
  ["premature deployment", a => { a.target.deployEnabled = true; a.preview.enabled = true; }, /Auth preview must remain blocked/],
]) test("rejects Auth " + name, () => {
  const candidate = structuredClone(registry);
  mutate(candidate.applications.find(a => a.id === "auth-app"));
  assert.match(validateRegistry(candidate).errors.join("\n"), message);
});
