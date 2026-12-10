-- Preserve the existing leads contract while storing the full lead-agent assessment.
ALTER TABLE leads ADD COLUMN consent_purpose TEXT;
ALTER TABLE leads ADD COLUMN qualification_score INTEGER;
ALTER TABLE leads ADD COLUMN routing_status TEXT;
ALTER TABLE leads ADD COLUMN assessed_at TEXT;
ALTER TABLE leads ADD COLUMN requires_human_approval INTEGER CHECK (requires_human_approval IN (0, 1));
ALTER TABLE leads ADD COLUMN business_profile_json TEXT;
ALTER TABLE leads ADD COLUMN scoring_details_json TEXT;
ALTER TABLE leads ADD COLUMN missing_fields_json TEXT;

CREATE INDEX IF NOT EXISTS idx_leads_routing_status ON leads(routing_status);
CREATE INDEX IF NOT EXISTS idx_leads_qualification_score ON leads(qualification_score);
