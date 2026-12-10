import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, copyFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const initial = await readFile(new URL("../migrations/0001_initial.sql", import.meta.url), "utf8");
const m2 = await readFile(new URL("../migrations/0002_lead_agent_parity.sql", import.meta.url), "utf8");
const m3 = await readFile(new URL("../migrations/0003_atomic_webhook_locks.sql", import.meta.url), "utf8");
const m4 = await readFile(new URL("../migrations/0004_subscription_event_ordering.sql", import.meta.url), "utf8");

function makeDb(seed) {
  const db = new DatabaseSync(":memory:");
  db.exec(initial);
  seed?.(db);
  db.exec(m2);
  db.exec(m3);
  db.exec(m4);
  return db;
}

function claim(db, eventId, eventType, token) {
  return db.prepare("INSERT OR IGNORE INTO processed_webhook_events (event_id,event_type,status,claim_token,claimed_at) VALUES (?,?,'processing',?,unixepoch())")
    .run(eventId,eventType,token).changes;
}

function reclaim(db, eventId, token) {
  return db.prepare("UPDATE processed_webhook_events SET claim_token=?,claimed_at=unixepoch() WHERE event_id=? AND status='processing' AND claimed_at <= unixepoch()-300")
    .run(token,eventId).changes;
}

function complete(db, eventId, token) {
  return db.prepare("UPDATE processed_webhook_events SET status='processed',claim_token=NULL,processed_at=unixepoch() WHERE event_id=? AND status='processing' AND claim_token=?")
    .run(eventId,token).changes;
}

function applySubscription(db, event) {
  const rank = event.type === "customer.subscription.deleted" ? 40 : event.type === "customer.subscription.updated" ? 30 : 10;
  return db.prepare(`
    INSERT INTO subscriptions (
      subscription_id,status,last_sub_event_created,last_sub_event_rank,last_sub_event_id,updated_at
    )
    SELECT ?,?,?,?,?,?
    WHERE EXISTS (SELECT 1 FROM processed_webhook_events WHERE event_id=? AND status='processing' AND claim_token=?)
    ON CONFLICT(subscription_id) DO UPDATE SET
      status=excluded.status,
      last_sub_event_created=excluded.last_sub_event_created,
      last_sub_event_rank=excluded.last_sub_event_rank,
      last_sub_event_id=excluded.last_sub_event_id,
      updated_at=excluded.updated_at
    WHERE EXISTS (SELECT 1 FROM processed_webhook_events WHERE event_id=? AND status='processing' AND claim_token=?)
      AND NOT (subscriptions.status='canceled' AND excluded.status!='canceled')
      AND (
        subscriptions.last_sub_event_created IS NULL
        OR subscriptions.last_sub_event_created < excluded.last_sub_event_created
        OR (subscriptions.last_sub_event_created=excluded.last_sub_event_created AND COALESCE(subscriptions.last_sub_event_rank,0)<excluded.last_sub_event_rank)
        OR (subscriptions.last_sub_event_created=excluded.last_sub_event_created AND COALESCE(subscriptions.last_sub_event_rank,0)=excluded.last_sub_event_rank AND COALESCE(subscriptions.last_sub_event_id,'')<excluded.last_sub_event_id)
      )
  `).run(event.subscriptionId,event.status,event.created,rank,event.id,event.updatedAt,event.id,event.token,event.id,event.token).changes;
}

function applyInvoice(db, event) {
  const rank = event.type === "invoice.paid" ? 20 : 10;
  const status = event.type === "invoice.paid" ? "paid" : "payment_failed";
  return db.prepare(`
    INSERT INTO subscriptions (
      subscription_id, customer_id, status, latest_invoice_status,
      last_inv_event_created, last_inv_event_rank, last_inv_event_id, updated_at
    )
    SELECT ?, ?, 'pending_subscription_event', ?, ?, ?, ?, ?
    WHERE EXISTS (SELECT 1 FROM processed_webhook_events WHERE event_id=? AND status='processing' AND claim_token=?)
    ON CONFLICT(subscription_id) DO UPDATE SET
      latest_invoice_status=excluded.latest_invoice_status,
      last_inv_event_created=excluded.last_inv_event_created,
      last_inv_event_rank=excluded.last_inv_event_rank,
      last_inv_event_id=excluded.last_inv_event_id,
      updated_at=excluded.updated_at
    WHERE EXISTS (SELECT 1 FROM processed_webhook_events WHERE event_id=? AND status='processing' AND claim_token=?)
      AND subscriptions.status!='canceled'
      AND (
        subscriptions.last_inv_event_created IS NULL
        OR subscriptions.last_inv_event_created < excluded.last_inv_event_created
        OR (subscriptions.last_inv_event_created=excluded.last_inv_event_created AND COALESCE(subscriptions.last_inv_event_rank,0) < excluded.last_inv_event_rank)
        OR (subscriptions.last_inv_event_created=excluded.last_inv_event_created AND COALESCE(subscriptions.last_inv_event_rank,0)=excluded.last_inv_event_rank AND COALESCE(subscriptions.last_inv_event_id,'') < excluded.last_inv_event_id)
      )
  `).run(event.subscriptionId,event.customerId||null,status,event.created,rank,event.id,event.updatedAt,event.id,event.token,event.id,event.token).changes;
}

test("1. Existing leads, orders, subscriptions, and event IDs survive migrations", () => {
  const db = makeDb((d) => {
    d.prepare("INSERT INTO leads(email,consent_at,source,delivery_status,unsubscribed_at) VALUES(?,?,?,?,?)").run("a@example.com","2026-01-01T00:00:00.000Z","old-source","sent","2026-02-01T00:00:00.000Z");
    d.prepare("INSERT INTO orders(session_id,email,paid_at,product) VALUES(?,?,?,?)").run("cs_1","a@example.com","2026-01-02T00:00:00.000Z","Course");
    d.prepare("INSERT INTO subscriptions(subscription_id,status,updated_at,latest_invoice_status) VALUES(?,?,?,?)").run("sub_1","active","2026-01-03T00:00:00.000Z","paid");
    d.prepare("INSERT INTO processed_webhook_events(event_id,event_type,processed_at) VALUES(?,?,?)").run("evt_1","invoice.paid","2026-01-04T00:00:00.000Z");
  });
  assert.equal(db.prepare("SELECT delivery_status,unsubscribed_at FROM leads WHERE email=?").get("a@example.com").delivery_status,"sent");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM orders").get().n,1);
  assert.equal(db.prepare("SELECT status FROM subscriptions WHERE subscription_id=?").get("sub_1").status,"active");
  assert.equal(db.prepare("SELECT status FROM processed_webhook_events WHERE event_id=?").get("evt_1").status,"processed");
  db.close();
});

test("2. Lead upsert preserves original consent_at and updates qualification", () => {
  const db = makeDb();
  db.prepare("INSERT INTO leads(email,consent_at,source) VALUES(?,?,?)").run("a@example.com","original-consent","website");
  const upsert = db.prepare("INSERT INTO leads(email,consent_at,source,consent_purpose,qualification_score,routing_status,assessed_at,requires_human_approval,business_profile_json,scoring_details_json,missing_fields_json) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(email) DO UPDATE SET qualification_score=excluded.qualification_score,routing_status=excluded.routing_status,assessed_at=excluded.assessed_at,requires_human_approval=excluded.requires_human_approval,business_profile_json=excluded.business_profile_json,scoring_details_json=excluded.scoring_details_json,missing_fields_json=excluded.missing_fields_json");
  upsert.run("a@example.com","new-consent","website","requested_hyperfya_follow_up",88,"priority_review","now",1,"{}","{}","[]");
  const row=db.prepare("SELECT consent_at,qualification_score,routing_status FROM leads WHERE email=?").get("a@example.com");
  assert.equal(row.consent_at,"original-consent");
  assert.equal(row.qualification_score,88);
  assert.equal(row.routing_status,"priority_review");
  db.close();
});

test("3. Full lead-agent profile and qualification JSON round-trip", () => {
  const db=makeDb();
  const profile={businessName:"Northside",businessType:"HVAC",problem:"Missed calls",desiredOutcome:"Capture leads",timeline:"within_30_days",role:"decision_maker",requestedNextStep:"audit"};
  const scoring={problemClarity:25,desiredOutcome:20,businessType:15,timeline:12,decisionRole:10,nextStepIntent:15};
  db.prepare("INSERT INTO leads(email,consent_at,source,consent_purpose,qualification_score,routing_status,assessed_at,requires_human_approval,business_profile_json,scoring_details_json,missing_fields_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run("a@example.com","now","website","requested_hyperfya_follow_up",97,"priority_review","now",1,JSON.stringify(profile),JSON.stringify(scoring),"[]");
  const row=db.prepare("SELECT * FROM leads WHERE email=?").get("a@example.com");
  assert.deepEqual(JSON.parse(row.business_profile_json),profile);
  assert.deepEqual(JSON.parse(row.scoring_details_json),scoring);
  assert.deepEqual(JSON.parse(row.missing_fields_json),[]);
  assert.equal(row.requires_human_approval,1);
  db.close();
});

test("4. Webhook migration preserves IDs and reports malformed timestamp fallback", () => {
  const db=new DatabaseSync(":memory:");
  db.exec(initial);
  db.prepare("INSERT INTO processed_webhook_events(event_id,event_type,processed_at) VALUES(?,?,?)").run("evt_good","invoice.paid","2026-01-01T00:00:00.000Z");
  db.prepare("INSERT INTO processed_webhook_events(event_id,event_type,processed_at) VALUES(?,?,?)").run("evt_bad","invoice.paid","not-a-date");
  db.exec(m2);db.exec(m3);db.exec(m4);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM processed_webhook_events").get().n,2);
  assert.equal(db.prepare("SELECT status FROM processed_webhook_events WHERE event_id='evt_good'").get().status,"processed");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM processed_webhook_events WHERE timestamp_fallback_used=1").get().n,1);
  db.close();
});

test("5. Duplicate webhook delivery acquires one initial claim and creates one order", () => {
  const db=makeDb();
  assert.equal(claim(db,"evt_1","checkout.session.completed","T1"),1);
  assert.equal(claim(db,"evt_1","checkout.session.completed","T2"),0);
  db.prepare("INSERT OR IGNORE INTO orders(session_id,email,paid_at,product) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM processed_webhook_events WHERE event_id=? AND status='processing' AND claim_token=?)")
    .run("cs_1","a@example.com","now","Course","evt_1","T1");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM orders").get().n,1);
  db.close();
});

test("6. Competing lease reclaimers: only the first replacement token wins", () => {
  const db=makeDb();
  db.prepare("INSERT INTO processed_webhook_events(event_id,event_type,status,claim_token,claimed_at) VALUES('evt_1','checkout.session.completed','processing','T0',unixepoch()-301)").run();
  assert.equal(reclaim(db,"evt_1","T1"),1);
  assert.equal(reclaim(db,"evt_1","T2"),0);
  assert.throws(() => db.prepare("UPDATE processed_webhook_events SET status='processed' WHERE event_id='evt_1'").run(), /CHECK constraint failed/);
  assert.equal(db.prepare("SELECT claim_token FROM processed_webhook_events WHERE event_id='evt_1'").get().claim_token,"T1");
  db.close();
});

test("7. Stale worker cannot write business state, complete, or send after takeover", () => {
  const db=makeDb();
  db.prepare("INSERT INTO processed_webhook_events(event_id,event_type,status,claim_token,claimed_at) VALUES('evt_1','checkout.session.completed','processing','T1',unixepoch()-301)").run();
  assert.equal(reclaim(db,"evt_1","T2"),1);
  const staleWrite=db.prepare("INSERT OR IGNORE INTO orders(session_id,email,paid_at,product) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM processed_webhook_events WHERE event_id=? AND status='processing' AND claim_token=?)").run("cs_stale","a@example.com","now","Course","evt_1","T1");
  assert.equal(staleWrite.changes,0);
  assert.equal(complete(db,"evt_1","T1"),0);
  const active=db.prepare("SELECT 1 FROM processed_webhook_events WHERE event_id='evt_1' AND status='processing' AND claim_token='T1'").get();
  let emailCalls=0;
  if(active) emailCalls+=1;
  assert.equal(emailCalls,0);
  assert.equal(complete(db,"evt_1","T2"),1);
  db.close();
});

test("8. Email retry uses the same deterministic idempotency key", () => {
  const calls=[];
  const sent=new Map();
  const send=(key,payload)=>{calls.push({key,payload});if(sent.has(key))return sent.get(key);const result={id:"email_1"};sent.set(key,result);return result;};
  const key="course-access/cs_1";
  assert.deepEqual(send(key,{to:"a@example.com"}),send(key,{to:"a@example.com"}));
  assert.equal(calls.length,2);
  assert.equal(new Set(calls.map((x)=>x.key)).size,1);
  assert.equal(sent.size,1);
});

test("9. Older subscription lifecycle event cannot overwrite deletion", () => {
  const db=makeDb();
  claim(db,"evt_deleted","customer.subscription.deleted","TD");
  assert.equal(applySubscription(db,{id:"evt_deleted",token:"TD",type:"customer.subscription.deleted",subscriptionId:"sub_1",status:"canceled",created:1000,updatedAt:"now"}),1);
  complete(db,"evt_deleted","TD");
  claim(db,"evt_old","customer.subscription.updated","TO");
  assert.equal(applySubscription(db,{id:"evt_old",token:"TO",type:"customer.subscription.updated",subscriptionId:"sub_1",status:"active",created:990,updatedAt:"later"}),0);
  complete(db,"evt_old","TO");
  claim(db,"evt_newer","customer.subscription.updated","TN");
  assert.equal(applySubscription(db,{id:"evt_newer",token:"TN",type:"customer.subscription.updated",subscriptionId:"sub_1",status:"active",created:1010,updatedAt:"later"}),0);
  assert.equal(db.prepare("SELECT status,last_sub_event_created FROM subscriptions WHERE subscription_id='sub_1'").get().status,"canceled");
  assert.equal(db.prepare("SELECT last_sub_event_created FROM subscriptions WHERE subscription_id='sub_1'").get().last_sub_event_created,1000);
  db.close();
});

test("10. Lifecycle and invoice watermarks are independent; same-second rank wins", () => {
  const db=makeDb();
  // An invoice may arrive before the corresponding subscription lifecycle event.
  claim(db,"evt_inv","invoice.paid","TI");
  assert.equal(applyInvoice(db,{id:"evt_inv",token:"TI",type:"invoice.paid",subscriptionId:"sub_1",customerId:"cus_1",created:1000,updatedAt:"now"}),1);
  complete(db,"evt_inv","TI");
  claim(db,"evt_sub","customer.subscription.updated","TS");
  assert.equal(applySubscription(db,{id:"evt_sub",token:"TS",type:"customer.subscription.updated",subscriptionId:"sub_1",status:"active",created:1002,updatedAt:"now"}),1);
  complete(db,"evt_sub","TS");
  const streams=db.prepare("SELECT last_sub_event_created,last_inv_event_created,latest_invoice_status FROM subscriptions WHERE subscription_id='sub_1'").get();
  assert.equal(streams.last_sub_event_created,1002);
  assert.equal(streams.last_inv_event_created,1000);
  assert.equal(streams.latest_invoice_status,"paid");

  claim(db,"evt_sub_same","customer.subscription.updated","TS2");
  assert.equal(applySubscription(db,{id:"evt_sub_same",token:"TS2",type:"customer.subscription.updated",subscriptionId:"sub_1",status:"active",created:1002,updatedAt:"now"}),0);
  complete(db,"evt_sub_same","TS2");
  claim(db,"evt_sub_lower_rank","customer.subscription.created","TS3");
  assert.equal(applySubscription(db,{id:"evt_sub_lower_rank",token:"TS3",type:"customer.subscription.created",subscriptionId:"sub_1",status:"incomplete",created:1002,updatedAt:"now"}),0);
  complete(db,"evt_sub_lower_rank","TS3");
  db.close();
});

test("11. Canceled subscriptions reject invoice state; snapshot restore recovers exact baseline", async () => {
  const dir=await mkdtemp(join(tmpdir(),"hyperfya-d1-"));
  const file=join(dir,"local.sqlite");
  const snapshot=join(dir,"pre-migration.sqlite");
  try {
    const base=new DatabaseSync(file);
    base.exec(initial);
    base.prepare("INSERT INTO leads(email,consent_at,source) VALUES('a@example.com','consent','website')").run();
    base.prepare("INSERT INTO orders(session_id,email,paid_at,product) VALUES('cs_1','a@example.com','paid-at','Course')").run();
    base.prepare("INSERT INTO subscriptions(subscription_id,status,updated_at) VALUES('sub_1','canceled','now')").run();
    base.prepare("INSERT INTO processed_webhook_events(event_id,event_type,processed_at) VALUES('evt_1','invoice.paid','2026-01-01T00:00:00.000Z')").run();
    const schemaBefore=base.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
    const countsBefore=["leads","orders","subscriptions","processed_webhook_events"].map(t=>base.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n);
    base.close();
    await copyFile(file,snapshot);
    const migrated=new DatabaseSync(file);
    migrated.exec(m2);migrated.exec(m3);migrated.exec(m4);
    claim(migrated,"evt_cancel","invoice.paid","TC");
    assert.equal(applyInvoice(migrated,{id:"evt_cancel",token:"TC",type:"invoice.paid",subscriptionId:"sub_1",created:1005,updatedAt:"later"}),0);
    complete(migrated,"evt_cancel","TC");
    migrated.close();
    await copyFile(snapshot,file);
    const restored=new DatabaseSync(file);
    const schemaAfter=restored.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
    const countsAfter=["leads","orders","subscriptions","processed_webhook_events"].map(t=>restored.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n);
    assert.deepEqual(schemaAfter,schemaBefore);
    assert.deepEqual(countsAfter,countsBefore);
    restored.close();
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
});
