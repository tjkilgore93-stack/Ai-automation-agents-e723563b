import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";

async function makeDatabase() {
  const db = new DatabaseSync(":memory:");
  for (const path of [
    "migrations/0001_initial.sql",
    "migrations/0003_lead_agent_intakes.sql",
    "migrations/0004_webhook_atomicity.sql"
  ]) {
    db.exec(await readFile(path, "utf8"));
  }
  return db;
}

test("D1 migrations apply cleanly to SQLite and preserve existing webhook rows", async () => {
  const db = await makeDatabase();
  try {
    db.prepare("INSERT INTO processed_webhook_events (event_id,event_type,processed_at) VALUES (?,?,?)")
      .run("evt_legacy", "checkout.session.completed", "2026-01-01T00:00:00.000Z");
    const row = db.prepare("SELECT status FROM processed_webhook_events WHERE event_id = ?").get("evt_legacy");
    assert.equal(row.status, "processed");
    const columns = db.prepare("PRAGMA table_info(subscriptions)").all().map((column) => column.name);
    assert.ok(columns.includes("last_event_created"));
  } finally {
    db.close();
  }
});

test("transactional event claim gates order writes and prevents duplicate event effects", async () => {
  const db = await makeDatabase();
  const claimSql = "INSERT OR IGNORE INTO processed_webhook_events (event_id,event_type,processed_at,status) VALUES (?,?,?,'processing')";
  const orderSql = "INSERT OR IGNORE INTO orders (session_id,email,paid_at,product) SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM processed_webhook_events WHERE event_id = ? AND status = 'processing')";
  const finishSql = "UPDATE processed_webhook_events SET status = 'processed', processed_at = ? WHERE event_id = ? AND status = 'processing'";
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      db.exec("BEGIN IMMEDIATE");
      db.prepare(claimSql).run("evt_once", "checkout.session.completed", "2026-12-12T00:00:00.000Z");
      db.prepare(orderSql).run("cs_test_once", "buyer@example.com", "2026-12-12T00:00:00.000Z", "Bootcamp", "evt_once");
      db.prepare(finishSql).run("2026-12-12T00:00:01.000Z", "evt_once");
      db.exec("COMMIT");
    }
    assert.equal(db.prepare("SELECT count(*) AS count FROM orders").get().count, 1);
    assert.equal(db.prepare("SELECT status FROM processed_webhook_events WHERE event_id = ?").get("evt_once").status, "processed");
  } finally {
    db.close();
  }
});

test("subscription event timestamps reject stale state after a newer event", async () => {
  const db = await makeDatabase();
  const upsertSql = "INSERT INTO subscriptions (subscription_id,customer_id,status,price_id,current_period_end,cancel_at_period_end,updated_at,last_event_created) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(subscription_id) DO UPDATE SET customer_id=excluded.customer_id,status=excluded.status,price_id=COALESCE(excluded.price_id,subscriptions.price_id),current_period_end=COALESCE(excluded.current_period_end,subscriptions.current_period_end),cancel_at_period_end=excluded.cancel_at_period_end,updated_at=excluded.updated_at,last_event_created=excluded.last_event_created WHERE excluded.last_event_created >= subscriptions.last_event_created";
  try {
    db.prepare(upsertSql).run("sub_test", "cus_test", "active", "price_test", null, 0, "2026-12-12T00:00:00.000Z", 200);
    db.prepare(upsertSql).run("sub_test", "cus_test", "past_due", "price_test", null, 0, "2026-12-12T00:00:01.000Z", 100);
    const row = db.prepare("SELECT status,last_event_created FROM subscriptions WHERE subscription_id = ?").get("sub_test");
    assert.equal(row.status, "active");
    assert.equal(row.last_event_created, 200);
  } finally {
    db.close();
  }
});
