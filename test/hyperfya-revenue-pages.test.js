import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);

test("HVAC pilot page offers a scoped, human-reviewed service without unsupported phone claims", async () => {
  const html = await readFile(new URL("hvac.html", root), "utf8");
  assert.match(html, /HVAC LEAD RESPONSE PILOT/);
  assert.match(html, /Request my free HVAC workflow audit/);
  assert.match(html, /name="contactName"/);
  assert.match(html, /name="phone"/);
  assert.match(html, /name="serviceArea"/);
  assert.match(html, /name="consent"/);
  assert.match(html, /No customer-facing automation is activated/);
  assert.doesNotMatch(html, /AI receptionist|answers every call|guaranteed revenue/i);
});

test("founder inbox page does not persist the access token in browser storage", async () => {
  const html = await readFile(new URL("leads.html", root), "utf8");
  const script = await readFile(new URL("leads.js", root), "utf8");
  assert.match(html, /HYPERFYA_ADMIN_TOKEN/);
  assert.match(html, /Cash collected · settled/);
  assert.doesNotMatch(script, /localStorage|sessionStorage/);
  assert.match(script, /Authorization/);
  assert.match(script, /textContent/);
  assert.match(html, /id="lock-inbox"/);
  assert.match(script, /adminToken = ""/);
  assert.match(script, /Inbox locked/);
});

test("Pages build includes the HVAC sales page and founder inbox assets", async () => {
  const build = await readFile(new URL("scripts/build-pages.mjs", root), "utf8");
  assert.match(build, /"hvac.html"/);
  assert.match(build, /"leads.html"/);
  assert.match(build, /"leads.js"/);
});

test("D1 sales migration separates proposed quote value from settled cash", async () => {
  const sql = await readFile(new URL("migrations/0005_lead_agent_sales_pipeline.sql", root), "utf8");
  assert.match(sql, /quote_value_cents/);
  assert.match(sql, /cash_collected_cents/);
  assert.match(sql, /DEFAULT 0/);
  assert.match(sql, /activity_json/);
  assert.match(sql, /'new'.*'contacted'.*'qualified'.*'booked'.*'won'.*'lost'/s);
});
