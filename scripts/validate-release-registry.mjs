import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const REGISTRY_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "../release/registry.json");
const APPROVED_REPOSITORY = "tjkilgore93-stack/Ai-automation-agents-e723563b";
const APPROVED_REFS = new Set(["main"]);
const APPROVED_ROOT_DIRS = new Set([".", "apps/auth"]);
const APPROVED_PROVIDERS = new Set(["render", "cloudflare-pages", "cloudflare-workers"]);
const APPROVED_ENVIRONMENTS = new Set(["production", "preview"]);
const REQUIRED_EXCLUSIONS = [
  "tjkilgore93-stack/Ingestion-engine",
  "Legacy Render service srv-dajs25h42hec73fn6nkg and persistent disk dsk-dajs25h42hec73fn6o20 (preserve untouched; no data recovery verified)"
];
const NAME_PATTERN = /^[A-Z][A-Z0-9_]*$/;

export function validateRegistry(registry, options = {}) {
  const errors = [];
  const warnings = [];
  const repoRoot = options.repoRoot;

  if (!registry || typeof registry !== "object" || Array.isArray(registry)) {
    return { errors: ["Registry must be a JSON object."], warnings };
  }

  if (registry.schemaVersion !== 1) errors.push("schemaVersion must be 1.");
  if (registry.repository !== APPROVED_REPOSITORY) {
    errors.push("repository is not on the approved repository allowlist.");
  }
  if (registry.defaultRef !== "main") errors.push("defaultRef must be the approved main branch.");
  if (registry.policy?.productionDeploymentEnabled !== false) {
    errors.push("Production deployment must remain disabled.");
  }
  if (registry.policy?.productionMigrationsEnabled !== false) {
    errors.push("Production migrations must remain disabled.");
  }
  if (registry.policy?.customerDataAccessEnabled !== false) {
    errors.push("Customer-data access must remain disabled.");
  }
  if (registry.policy?.requireFounderApproval !== true) {
    errors.push("Founder approval must be required.");
  }
  if (!Array.isArray(registry.excludedResources)) {
    errors.push("excludedResources must be an array.");
  } else {
    for (const resource of REQUIRED_EXCLUSIONS) {
      if (!registry.excludedResources.includes(resource)) {
        errors.push(`Required protected resource exclusion is missing: ${resource}.`);
      }
    }
  }
  if (!Array.isArray(registry.applications) || registry.applications.length === 0) {
    errors.push("applications must be a non-empty array.");
    return { errors, warnings };
  }

  const ids = new Set();
  for (const app of registry.applications) {
    if (!app || typeof app !== "object") {
      errors.push("Every application entry must be an object.");
      continue;
    }
    const prefix = app.id || "(unnamed app)";
    if (typeof app.id !== "string" || !/^[a-z0-9-]+$/.test(app.id)) {
      errors.push(`${prefix}: id must use lowercase letters, digits, and hyphens.`);
    } else if (ids.has(app.id)) {
      errors.push(`${prefix}: duplicate application id.`);
    } else {
      ids.add(app.id);
    }

    if (!["discovered", "verified", "blocked"].includes(app.status)) {
      errors.push(`${prefix}: status must be discovered, verified, or blocked.`);
    }
    if (app.source?.repository !== registry.repository || app.source?.repository !== APPROVED_REPOSITORY) {
      errors.push(`${prefix}: source repository must match the approved repository.`);
    }
    if (typeof app.source?.ref !== "string" || !APPROVED_REFS.has(app.source.ref)) {
      errors.push(`${prefix}: source ref is not on the approved branch allowlist.`);
    }
    const rootDir = app.source?.rootDir;
    if (typeof rootDir !== "string" || !APPROVED_ROOT_DIRS.has(rootDir)) {
      errors.push(`${prefix}: source rootDir is not on the approved app-root allowlist.`);
    }
    if (!app.runtime || app.runtime.name !== "node" || !/^\d+$/.test(String(app.runtime.version))) {
      errors.push(`${prefix}: a pinned Node.js major version is required.`);
    }
    if (!app.commands || typeof app.commands !== "object") {
      errors.push(`${prefix}: commands object is required.`);
    } else {
      for (const [key, command] of Object.entries(app.commands)) {
        if (command !== null && (typeof command !== "string" || !command.trim())) {
          errors.push(`${prefix}: command ${key} must be a non-empty string or null.`);
        }
        if (typeof command === "string" && /--remote|production|deploy/i.test(command)) {
          errors.push(`${prefix}: command ${key} contains a prohibited remote/production/deploy operation.`);
        }
      }
    }

    if (!APPROVED_PROVIDERS.has(app.target?.provider)) {
      errors.push(`${prefix}: target provider is not on the approved provider allowlist.`);
    }
    if (!APPROVED_ENVIRONMENTS.has(app.target?.environment)) {
      errors.push(`${prefix}: target environment is not an approved environment.`);
    }
    if (!["blocked", "verified"].includes(app.target?.readiness)) {
      errors.push(`${prefix}: target readiness must be blocked or verified.`);
    }
    if (app.target?.deployEnabled === true) {
      if (app.target?.environment !== "preview") errors.push(`${prefix}: only Preview deployment may be enabled.`);
      if (app.target?.readiness !== "verified" || app.status !== "verified") {
        errors.push(`${prefix}: Preview deployment requires verified application and target status.`);
      }
      if (app.preview?.enabled !== true || app.preview?.provider !== "cloudflare-pages"
        || app.preview?.target !== app.target?.projectName) {
        errors.push(`${prefix}: enabled deployment must match its isolated Cloudflare Pages Preview target.`);
      }
    } else if (app.target?.deployEnabled !== false) {
      errors.push(`${prefix}: target deployEnabled must be an explicit boolean.`);
    }
    if (app.preview?.enabled === true) {
      if (app.status !== "verified") errors.push(`${prefix}: preview deployment requires verified status.`);
      if (app.target?.environment !== "preview") errors.push(`${prefix}: preview deployment requires a preview target.`);
      if (!app.preview.provider || !app.preview.target) errors.push(`${prefix}: preview provider and target are required.`);
    }
    if (app.id === "auth-app") {
      if (app.source?.lockfile !== "apps/auth/package-lock.json" ||
          app.runtime?.version !== "22" || app.runtime?.minimumVersion !== "22.23.0" ||
          app.commands?.install !== "npm ci --no-audit --no-fund") {
        errors.push(`${prefix}: Auth requires the committed lockfile and Node 22.23.0+ in the 22.x series.`);
      }
      if (app.target?.provider !== "cloudflare-workers" ||
          app.target?.workerName !== "hyperfya-auth-preview" ||
          app.preview?.provider !== "cloudflare-workers" ||
          app.preview?.target !== app.target?.workerName ||
          app.target?.environment !== "preview") {
        errors.push(`${prefix}: Auth preview target must match the reviewed Worker candidate.`);
      }
      if (app.target?.deployEnabled !== false || app.preview?.enabled !== false ||
          app.target?.readiness !== "blocked" || app.status !== "blocked") {
        errors.push(`${prefix}: Auth preview must remain blocked until separately reviewed.`);
      }
    }
    if (app.migrationMode !== "none") {
      errors.push(`${prefix}: automated migrations are prohibited in this controller phase.`);
    }
    if (!Array.isArray(app.requiredEnvironmentVariableNames)) {
      errors.push(`${prefix}: requiredEnvironmentVariableNames must be an array of names, never values.`);
    } else {
      for (const name of app.requiredEnvironmentVariableNames) {
        if (typeof name !== "string" || !NAME_PATTERN.test(name)) {
          errors.push(`${prefix}: environment variable entries must be uppercase names only.`);
        }
      }
    }
    if (!Array.isArray(app.blockers)) {
      errors.push(`${prefix}: blockers must be an array.`);
    } else if (app.status === "verified" && app.blockers.length > 0) {
      errors.push(`${prefix}: verified applications cannot retain unresolved blockers.`);
    }

    if (app.source?.lockfile === null) {
      warnings.push(`${prefix}: no lockfile is registered; reproducible dependency installation is blocked.`);
    } else if (typeof app.source?.lockfile !== "string" || !app.source.lockfile.trim()) {
      errors.push(`${prefix}: source.lockfile must be a repository-relative path or null.`);
    } else if (repoRoot) {
      const rootPath = resolve(repoRoot);
      const lockPath = resolve(rootPath, app.source.lockfile);
      const relativeLockPath = relative(rootPath, lockPath);
      if (!relativeLockPath || relativeLockPath === ".." || relativeLockPath.startsWith(`..${sep}`) || isAbsolute(relativeLockPath)) {
        errors.push(`${prefix}: lockfile path must remain inside the repository.`);
      } else if (!existsSync(lockPath)) {
        warnings.push(`${prefix}: registered lockfile is missing from the working tree.`);
      }
    }
  }

  return { errors, warnings };
}

async function main() {
  const registry = JSON.parse(await readFile(REGISTRY_PATH, "utf8"));
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const { errors, warnings } = validateRegistry(registry, { repoRoot });

  for (const warning of warnings) process.stdout.write(`WARNING: ${warning}\n`);
  if (errors.length) {
    for (const error of errors) process.stderr.write(`ERROR: ${error}\n`);
    process.stderr.write(`Registry rejected with ${errors.length} error(s).\n`);
    process.exitCode = 1;
    return;
  }

  process.stdout.write(
    `Registry valid: ${registry.applications.length} application(s); production deploy, production migrations, and customer-data access are disabled.\n`
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`Registry validation failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
