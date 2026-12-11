import { cp, mkdir, rm } from "node:fs/promises";

const files = [
  "index.html",
  "styles.css",
  "app.js",
  "success.html",
  "course.html",
  "hvac-call-handling-scorecard.html",
  "hvac.html",
  "leads.html",
  "leads.js"
];

await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
for (const file of files) await cp(file, `dist/${file}`);
console.log(`Prepared Cloudflare Pages output with ${files.length} public assets.`);
