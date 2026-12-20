import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const project = "hyperfya";

// Wrangler discovers ./functions alongside dist. Both components ship together.
export function checkPagesPreview(registry, config) {
  const errors = [];
  for (const id of ["landing-pages", "root-funnel"]) {
    const matches = registry.applications.filter(app => app.id === id);
    const [app] = matches;
    if (matches.length !== 1 || app.status !== "verified" ||
        !Array.isArray(app.blockers) || app.blockers.length !== 0 ||
        app.target?.provider !== "cloudflare-pages" ||
        app.target?.projectName !== project || app.target?.environment !== "preview" ||
        app.target?.readiness !== "verified" || app.target?.deployEnabled !== true ||
        app.preview?.enabled !== true || app.preview?.provider !== "cloudflare-pages" ||
        app.preview?.target !== project) {
      errors.push(id + " requires explicit approval for " + project);
    }
  }
  const bindings = config.env?.preview?.d1_databases;
  if (config.name !== project || config.pages_build_output_dir !== "./dist" ||
      config.d1_databases !== undefined || config.env?.production?.d1_databases !== undefined ||
      !Array.isArray(bindings) || bindings.length !== 1 ||
      bindings[0]?.binding !== "HYPERFYA_DB" || bindings[0]?.database_name !== "hyperfya-funnel-preview" ||
      bindings[0]?.database_id !== "997e7344-50c6-4919-948a-00a97b655015") {
    errors.push("Expected only the reviewed preview D1 binding and Pages target");
  }
  return errors;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const load = path => JSON.parse(readFileSync(path, "utf8"));
  const errors = checkPagesPreview(load("release/registry.json"), load("wrangler.jsonc"));
  for (const error of errors) console.error("Cloudflare preview blocked — " + error);
  if (errors.length) process.exitCode = 1;
}
