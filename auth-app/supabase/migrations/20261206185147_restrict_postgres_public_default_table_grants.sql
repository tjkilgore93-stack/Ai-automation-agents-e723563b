-- Keep future tables created by postgres in public private by default.
-- Existing table grants are managed explicitly by their own migrations.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
