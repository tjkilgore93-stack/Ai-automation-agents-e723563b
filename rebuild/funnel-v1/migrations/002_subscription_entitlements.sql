BEGIN;

ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS customer_email text,
  ADD COLUMN IF NOT EXISTS cancel_at_period_end boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS subscription_entitlements (
  stripe_subscription_id text PRIMARY KEY REFERENCES subscriptions(stripe_subscription_id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('active','revoked')),
  access_until timestamptz,
  granted_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS subscription_entitlements_access_idx
  ON subscription_entitlements(status, access_until);

COMMIT;
