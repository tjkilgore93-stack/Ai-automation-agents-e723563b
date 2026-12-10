-- Rebuild the ledger with fenced leases and preserve all historical event IDs.
CREATE TABLE IF NOT EXISTS processed_webhook_events_new (
  event_id TEXT PRIMARY KEY NOT NULL,
  event_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'processed')),
  claim_token TEXT,
  claimed_at INTEGER NOT NULL,
  processed_at INTEGER,
  timestamp_fallback_used INTEGER NOT NULL DEFAULT 0 CHECK (timestamp_fallback_used IN (0, 1)),
  CHECK (
    (status = 'processing' AND claim_token IS NOT NULL)
    OR
    (status = 'processed' AND claim_token IS NULL)
  )
);

INSERT OR IGNORE INTO processed_webhook_events_new (
  event_id, event_type, status, claim_token, claimed_at, processed_at, timestamp_fallback_used
)
SELECT
  event_id,
  event_type,
  'processed',
  NULL,
  COALESCE(unixepoch(processed_at), unixepoch()),
  COALESCE(unixepoch(processed_at), unixepoch()),
  CASE WHEN unixepoch(processed_at) IS NULL THEN 1 ELSE 0 END
FROM processed_webhook_events;

DROP TABLE processed_webhook_events;
ALTER TABLE processed_webhook_events_new RENAME TO processed_webhook_events;

CREATE INDEX IF NOT EXISTS idx_webhook_events_status_claimed
  ON processed_webhook_events(status, claimed_at);
