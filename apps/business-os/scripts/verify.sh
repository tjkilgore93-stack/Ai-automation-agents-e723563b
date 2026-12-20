#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p worker
node -e 'if (+process.versions.node.split(".")[0] !== 24) throw Error("Use Node 24")'
for file in ui/*.js ui/assets/*.js handler.mjs scripts/*.mjs; do node --check "$file"; done
bash scripts/build.sh
node scripts/validate-artifact.mjs
node scripts/check.mjs
cmp worker/index.js dist/server/index.js
diff -r drizzle dist/drizzle
node -e 'const m=require("./dist/.openai/hosting.json");if(m.project_id!=="local-review-only"||m.d1!=="DB")throw Error("Expected isolated review manifest")'
mkdir -p evidence
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --mode='u+rwX,go+rX,go-w' -C dist -cf evidence/preview.tar server drizzle .openai
(cd evidence && sha256sum preview.tar > SHA256SUMS && sha256sum -c SHA256SUMS)
