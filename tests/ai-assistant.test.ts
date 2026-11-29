import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Isolated seeded database; force the local grounded path so tests never call
// the external AI gateway.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ascentra-ai-test-"));
process.env.SQLITE_DB_PATH = path.join(tmpDir, "test-ai.sqlite");
process.env.SEED_DEMO_DATA = "true";
process.env.OMNIROUTE_ENABLED = "false";
process.env.OMNIROUTE_API_KEY = "";

import test from "node:test";
import assert from "node:assert/strict";
import { getDb } from "@/server/db/connection";
import { askErpAssistant } from "@/server/services/ai-assistant.service";

const ask = (question: string) => askErpAssistant([{ role: "user", content: question }]);
const askExecutive = (question: string) =>
  askErpAssistant([{ role: "user", content: question }], "executive");

test("expiry questions answer with real lot data, not just product SKUs", async () => {
  const db = getDb();
  const lot = db.prepare(`
    SELECT batch_id, sku FROM inventory_lots
    WHERE quantity_cases > allocated_cases
    ORDER BY batch_id ASC LIMIT 1
  `).get() as { batch_id: string; sku: string };
  assert.ok(lot, "seeded database must contain a stock lot");

  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  db.prepare(`UPDATE inventory_lots SET expiry_date = ? WHERE batch_id = ?`).run(yesterday, lot.batch_id);

  const response = await ask("is there any product expire");
  assert.equal(response.provider, "ascentra_live_db");
  assert.match(response.reply, /expired/i);
  assert.match(response.reply, new RegExp(lot.batch_id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(response.reply, /case\(s\) on hand/);
  assert.match(response.reply, /expired and held\/quarantined cases are never counted as available/i);
});

test("expiry answers stay grounded when there are no expired lots", async () => {
  const future = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10);
  const db = getDb();
  db.prepare(`UPDATE inventory_lots SET expiry_date = ?, quality_status = 'released' WHERE quantity_cases > allocated_cases`).run(future);
  db.prepare(`UPDATE inventory_lots SET expiry_date = ?, quality_status = 'released' WHERE quantity_cases <= allocated_cases`).run(future);

  const response = await ask("any products expiring soon?");
  assert.doesNotMatch(response.reply, /I am your Ascentra ERP Assistant/);
  assert.match(response.reply, /no expired lot with stock on hand/i);
  assert.match(response.reply, /nearest expiry/i);
});

test("unrelated questions get an honest grounded answer instead of the static greeting", async () => {
  const response = await ask("what is the weather in Rome tomorrow?");
  assert.doesNotMatch(response.reply, /I am your Ascentra ERP Assistant\. How can I help you\?/);
  assert.match(response.reply, /don't have a live answer/i);
  assert.match(response.reply, /orders/);
});

test("capability and workflow questions return useful answers", async () => {
  const who = await ask("who are you?");
  assert.match(who.reply, /read-only/i);
  assert.match(who.reply, /try asking/i);

  const picking = await ask("how does picking work?");
  assert.match(picking.reply, /Picking & Packing/i);
  assert.doesNotMatch(picking.reply, /I am your Ascentra ERP Assistant\. How can I help you\?/);
});

test("assistant still refuses write requests", async () => {
  const response = await ask("please delete the latest order for me");
  assert.equal(response.provider, "ascentra_guard");
  assert.match(response.reply, /read-only/i);
});

test("executive copilot has a distinct read-only identity", async () => {
  const greeting = await askExecutive("hello");
  assert.match(greeting.reply, /Executive Copilot/i);
  assert.match(greeting.reply, /KPIs/i);
  assert.match(greeting.reply, /read-only/i);
  assert.doesNotMatch(greeting.reply, /customer, order, stock/i);

  const who = await askExecutive("who are you?");
  assert.match(who.reply, /Executive Copilot/i);
  assert.match(who.reply, /decision briefs/i);
  assert.match(who.reply, /replenishment proposals/i);
  assert.doesNotMatch(who.reply, /I'm the \*\*Ascentra ERP Assistant\*\*/);
});

test("executive copilot answers management questions from live decision data", async () => {
  const brief = await askExecutive("Give me the executive KPI brief");
  assert.equal(brief.provider, "ascentra_executive_data");
  assert.match(brief.reply, /Executive KPI brief/i);
  assert.match(brief.reply, /Revenue:/i);
  assert.match(brief.reply, /Gross margin:/i);
  assert.match(brief.reply, /Read-only brief/i);

  const forecast = await askExecutive("Which SKUs have depletion risk?");
  assert.equal(forecast.provider, "ascentra_executive_data");
  assert.match(forecast.reply, /Depletion risk/i);
  assert.match(forecast.reply, /forecasts are estimates/i);

  const replenishment = await askExecutive("What should we reorder?");
  assert.equal(replenishment.provider, "ascentra_executive_data");
  assert.match(replenishment.reply, /Replenishment suggestions/i);
  assert.match(replenishment.reply, /advisory only/i);

  const anomalies = await askExecutive("What needs management review?");
  assert.equal(anomalies.provider, "ascentra_executive_data");
  assert.match(anomalies.reply, /Open anomalies for management review/i);
});

test("executive copilot refuses write requests and stays decision-focused", async () => {
  const response = await askExecutive("please approve the latest order for me");
  assert.equal(response.provider, "ascentra_guard");
  assert.match(response.reply, /can't execute or approve it/i);
  assert.match(response.reply, /Governance/i);
  assert.doesNotMatch(response.reply, /You can do it yourself/);
});
