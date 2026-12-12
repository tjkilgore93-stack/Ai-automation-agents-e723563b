BEGIN;

CREATE TABLE IF NOT EXISTS stripe_invoices (
  stripe_invoice_id text PRIMARY KEY,
  stripe_subscription_id text,
  stripe_customer_id text,
  status text NOT NULL,
  amount_due bigint,
  amount_paid bigint,
  currency text,
  attempt_count integer NOT NULL DEFAULT 0,
  next_payment_attempt timestamptz,
  period_start timestamptz,
  period_end timestamptz,
  last_event_created timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS stripe_invoices_subscription_idx
  ON stripe_invoices(stripe_subscription_id, period_end DESC);

CREATE INDEX IF NOT EXISTS stripe_invoices_status_idx
  ON stripe_invoices(status, next_payment_attempt);

COMMIT;
