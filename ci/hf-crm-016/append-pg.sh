# Appended to prior disposable runner; same private PostgreSQL cluster and cleanup.
sql -f auth-app/supabase/migrations/202612010001_create_workspace_roles.sql
sql -f hf-crm-016/founder-review.candidate.sql
sql -f hf-crm-016/founder-review-assertions.sql
clean python3 "$root/concurrency/founder-races.py" "$base"
