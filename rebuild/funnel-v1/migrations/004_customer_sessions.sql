BEGIN;

CREATE TABLE IF NOT EXISTS customer_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}
  customer_email text NOT NULL,
  order_id uuid REFERENCES orders(id) ON DELETE CASCADE,
  stripe_subscription_id text REFERENCES subscriptions(stripe_subscription_id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  CHECK ((order_id IS NOT NULL)::integer + (stripe_subscription_id IS NOT NULL)::integer = 1)
);

CREATE INDEX IF NOT EXISTS customer_sessions_active_idx
  ON customer_sessions(expires_at)
  WHERE revoked_at IS NULL;

COMMIT;
),
  access_token_hash text NOT NULL UNIQUE CHECK (access_token_hash ~ '^[a-f0-9]{64}
  customer_email text NOT NULL,
  order_id uuid REFERENCES orders(id) ON DELETE CASCADE,
  stripe_subscription_id text REFERENCES subscriptions(stripe_subscription_id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  CHECK ((order_id IS NOT NULL)::integer + (stripe_subscription_id IS NOT NULL)::integer = 1)
);

CREATE INDEX IF NOT EXISTS customer_sessions_active_idx
  ON customer_sessions(expires_at)
  WHERE revoked_at IS NULL;

COMMIT;
),
  customer_email text NOT NULL,
  order_id uuid REFERENCES orders(id) ON DELETE CASCADE,
  stripe_subscription_id text REFERENCES subscriptions(stripe_subscription_id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  CHECK ((order_id IS NOT NULL)::integer + (stripe_subscription_id IS NOT NULL)::integer = 1)
);

CREATE INDEX IF NOT EXISTS customer_sessions_active_idx
  ON customer_sessions(expires_at)
  WHERE revoked_at IS NULL;

COMMIT;
