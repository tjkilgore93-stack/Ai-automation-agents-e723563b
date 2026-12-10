import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const REGISTRY_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "../release/registry.json");
const NAME_PATTERN = /^[A-Z][A-Z0-9_]*$/;

export function validateRegistry(registry, options = {}) {
  const errors = [];
  const warnings = [];
  const repoRoot = options.repoRoot;

  if (!registry || typeof registry !== "object" || Array.isArray(registry)) {
    return { errors: ["Registry must be a JSON object."], warnings };
  }

  if (registry.schemaVersion !== 1) errors.push("schemaVersion must be 1.");
  if (typeof registry.repository !== "string" || !registry.repository.includes("/")) {
    errors.push("repository must be an owner/name string.");
  }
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
    if (app.source?.repository !== registry.repository) {
      errors.push(`${prefix}: source repository must match the approved registry repository.`);
    }
    if (typeof app.source?.ref !== "string" || !app.source.ref.trim()) {
      errors.push(`${prefix}: source ref is required.`);
    }
    const rootDir = app.source?.rootDir;
    if (typeof rootDir !== "string" || rootDir.startsWith("/") || rootDir.split("/").includes("..")) {
      errors.push(`${prefix}: source rootDir must be a safe repository-relative path.`);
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

    if (app.target?.deployEnabled !== false) {
      errors.push(`${prefix}: target deployment must remain disabled in this phase.`);
    }
    if (app.target?.environment === "production" && app.target?.deployEnabled !== false) {
      errors.push(`${prefix}: production target cannot be enabled.`);
    }
    if (app.preview?.enabled === true) {
      if (app.status !== "verified") errors.push(`${prefix}: preview deployment requires verified status.`);
      if (app.target?.environment !== "preview") errors.push(`${prefix}: preview deployment requires a preview target.`);
      if (!app.preview.provider || !app.preview.target) errors.push(`${prefix}: preview provider and target are required.`);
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
