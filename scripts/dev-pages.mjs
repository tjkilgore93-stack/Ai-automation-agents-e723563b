import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import "./build-pages.mjs";

// Pages requires a standard config filename. Never rename or load the hosted config.
const root = mkdtempSync(join(tmpdir(), "hyperfya-pages-"));
try {
  for (const dir of ["dist", "functions", "packages", "migrations"]) {
    cpSync(dir, join(root, dir), { recursive: true });
  }
  cpSync("wrangler.local.jsonc", join(root, "wrangler.jsonc"));
  const result = spawnSync(process.execPath, [
    process.env.npm_execpath, "exec",
    "--yes", "--", "wrangler@4.171.1", "pages", "dev",
    "--ip", "127.0.0.1", "--persist-to", resolve(".wrangler/state")
  ], {
    cwd: root, stdio: "inherit",
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" }
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(root, { recursive: true, force: true });
}
