# Hyperfya CRM PostgreSQL 17 verification (V3.3)

Test-only branch. Do not merge or deploy. This archive is the unchanged V3.2 SQL harness: candidate migration, synthetic fixtures, security assertions, concurrent replay checks and disposable cluster runner. SHA-256 is verified by CI before extraction.

To inspect source, run: tar -tzf v3.2-test-kit.tar.gz; extract to a separate local directory before reading the SQL. Never execute the candidate against a live database.

The workflow uses a standard public-repository Ubuntu runner and the official PostgreSQL 17 container (major version tag), with no application credentials, no remote database connection, no artifact/cache upload and no deployment. PostgreSQL listens only on a private local Unix socket; the container has no network. A passing run validates the synthetic organization fixture, not a live Supabase environment. Python V2.2 regression tests were run separately locally (44 passed); this workflow specifically verifies the SQL harness.
