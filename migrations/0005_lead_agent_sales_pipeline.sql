ALTER TABLE lead_agent_intakes
  ADD COLUMN status TEXT NOT NULL DEFAULT 'new'
  CHECK (status IN ('new', 'contacted', 'qualified', 'booked', 'won', 'lost'));

ALTER TABLE lead_agent_intakes
  ADD COLUMN quote_value_cents INTEGER
  CHECK (quote_value_cents IS NULL OR quote_value_cents >= 0);

ALTER TABLE lead_agent_intakes
  ADD COLUMN cash_collected_cents INTEGER NOT NULL DEFAULT 0
  CHECK (cash_collected_cents >= 0);

ALTER TABLE lead_agent_intakes
  ADD COLUMN activity_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(activity_json));

CREATE INDEX IF NOT EXISTS idx_lead_agent_intakes_status_updated
  ON lead_agent_intakes(status, updated_at DESC);
