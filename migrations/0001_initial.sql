PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  email TEXT NOT NULL UNIQUE,
  consent_at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'landing-page',
  delivery_status TEXT,
  idempotency_key TEXT,
  attempt_started_at TEXT,
  sent_at TEXT,
  unsubscribed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS orders (
  session_id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  paid_at TEXT NOT NULL,
  product TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_email_paid_at ON orders(email, paid_at DESC);

CREATE TABLE IF NOT EXISTS subscriptions (
  subscription_id TEXT PRIMARY KEY,
  customer_id TEXT,
  email TEXT,
  status TEXT NOT NULL,
  price_id TEXT,
  current_period_end TEXT,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  latest_invoice_status TEXT,
  checkout_session_id TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_email ON subscriptions(email);

CREATE TABLE IF NOT EXISTS processed_webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  processed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS lead_agent_intakes (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  email TEXT NOT NULL UNIQUE,
  consent_at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'landing-page',
  business_profile_json TEXT NOT NULL,
  qualification_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lead_agent_intakes_updated_at ON lead_agent_intakes(updated_at DESC);
