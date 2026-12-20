CREATE TABLE preview_leads (
 owner_id TEXT NOT NULL,
 email TEXT NOT NULL,
 purpose TEXT NOT NULL,
 consent_at TEXT NOT NULL,
 PRIMARY KEY(owner_id,email)
);
