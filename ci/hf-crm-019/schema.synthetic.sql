-- Disposable SQLite reference schema, never a live migration.
CREATE TABLE workspace_roles(user_id TEXT PRIMARY KEY,role TEXT NOT NULL,status TEXT NOT NULL);
CREATE TABLE organization_memberships(organization_id TEXT NOT NULL,user_id TEXT NOT NULL,role TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(organization_id,user_id));
CREATE TABLE register_policy(organization_id TEXT PRIMARY KEY,portal_id TEXT NOT NULL,brand_id INTEGER NOT NULL,subscription_id TEXT NOT NULL);
CREATE TABLE prospects(organization_id TEXT NOT NULL,id TEXT NOT NULL,business TEXT NOT NULL,sector TEXT NOT NULL,email TEXT,contact_id TEXT,contact_revision INTEGER NOT NULL CHECK(contact_revision>0),hard_bounce INTEGER NOT NULL CHECK(hard_bounce IN (0,1)),reply INTEGER NOT NULL CHECK(reply IN (0,1)),opt_out INTEGER NOT NULL CHECK(opt_out IN (0,1)),capture_json TEXT,PRIMARY KEY(organization_id,id));
