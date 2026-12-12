-- Make webhook delivery claims atomic across concurrent Pages Function isolates.
ALTER TABLE processed_webhook_events
  ADD COLUMN status TEXT NOT NULL DEFAULT 'processed'
  CHECK (status IN ('processing', 'processed'));

ALTER TABLE processed_webhook_events
  ADD COLUMN event_created INTEGER;

CREATE INDEX IF NOT EXISTS idx_processed_webhook_events_status
  ON processed_webhook_events(status, processed_at);

-- Ignore out-of-order Stripe snapshots so an older event cannot roll back state.
ALTER TABLE subscriptions
  ADD COLUMN last_event_created INTEGER;

ALTER TABLE subscriptions
  ADD COLUMN last_invoice_event_created INTEGER;
