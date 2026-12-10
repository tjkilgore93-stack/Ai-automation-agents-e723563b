-- Independent event watermarks: lifecycle events cannot suppress invoice events.
-- latest_invoice_status already exists in 0001_initial.sql.
ALTER TABLE subscriptions ADD COLUMN last_sub_event_created INTEGER;
ALTER TABLE subscriptions ADD COLUMN last_sub_event_rank INTEGER;
ALTER TABLE subscriptions ADD COLUMN last_sub_event_id TEXT;

ALTER TABLE subscriptions ADD COLUMN last_inv_event_created INTEGER;
ALTER TABLE subscriptions ADD COLUMN last_inv_event_rank INTEGER;
ALTER TABLE subscriptions ADD COLUMN last_inv_event_id TEXT;

CREATE INDEX IF NOT EXISTS idx_subscriptions_sub_event_created
  ON subscriptions(last_sub_event_created);
CREATE INDEX IF NOT EXISTS idx_subscriptions_inv_event_created
  ON subscriptions(last_inv_event_created);
