-- Preserve the existing event ledger while adding transactional claim state.
-- Existing rows are already processed; new webhook claims transition within one D1 batch.
ALTER TABLE processed_webhook_events
  ADD COLUMN status TEXT NOT NULL DEFAULT 'processed';

-- Stripe event creation time prevents older subscription events overwriting newer state.
ALTER TABLE subscriptions
  ADD COLUMN last_event_created INTEGER NOT NULL DEFAULT 0;
