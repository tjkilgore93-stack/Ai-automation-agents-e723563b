CREATE TABLE IF NOT EXISTS lead_agent_intakes (
  email TEXT PRIMARY KEY,
  consent_at TEXT NOT NULL,
  source TEXT NOT NULL,
  business_profile_json TEXT NOT NULL,
  qualification_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_lead_agent_intakes_updated_at
  ON lead_agent_intakes(updated_at DESC);
