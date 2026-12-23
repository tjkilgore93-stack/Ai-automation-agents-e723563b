BEGIN;

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS last_event_created timestamptz;

CREATE INDEX IF NOT EXISTS orders_event_order_idx
  ON orders(last_event_created);

COMMIT;
