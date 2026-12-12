BEGIN;

CREATE TABLE IF NOT EXISTS payment_reversals (
  payment_intent_id text PRIMARY KEY,
  status text NOT NULL CHECK (status IN ('refunded','disputed')),
  event_created_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMIT;
