# Appended to the original isolated runner, after its existing consent race.
# Existing sql() connects solely to the runner's private Unix socket.
sql -f r4-assessment-concurrency-fixture.sql
# Two independent clients submit the same assessment. The real unique
# constraint and function must converge on one UUID, not two rows.
sql -qAt -f r4-assessment-submit.sql > "$base/r4-first" & a=$!
sql -qAt -f r4-assessment-submit.sql > "$base/r4-second" & b=$!
ra=0; rb=0; wait "$a" || ra=$?; wait "$b" || rb=$?
[ "$ra" = 0 ] && [ "$rb" = 0 ] || { echo 'R4 concurrent assessment failed' >&2; exit 1; }
cmp "$base/r4-first" "$base/r4-second"
grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' "$base/r4-first"
sql -qAt -c "SELECT CASE WHEN count(*)=1 THEN 'ok' ELSE 'fail' END FROM mate_private.assessments WHERE lead_id='40000000-0000-4000-8000-000000000096';" | grep -qx ok
echo 'R4_PASS two concurrent identical assessments converge on one durable row'
# Commit membership suspension in a separate connection, then test every
# exposed Mate function using a new connection with the same actor identity.
sql -c "UPDATE public.organization_memberships SET status='suspended' WHERE organization_id='10000000-0000-4000-8000-000000000001' AND user_id='20000000-0000-4000-8000-000000000001';"
sql -f r4-post-revocation.sql
sql -qAt -c "SELECT CASE WHEN (SELECT count(*) FROM mate_private.assessments WHERE lead_id='40000000-0000-4000-8000-000000000096')=1 AND (SELECT granted AND revision=1 FROM mate_private.consent_state WHERE lead_id='40000000-0000-4000-8000-000000000096') AND (SELECT enabled AND revision=1 FROM mate_private.settings WHERE organization_id='10000000-0000-4000-8000-000000000001') THEN 'ok' ELSE 'fail' END;" | grep -qx ok
echo 'R4_PASS committed membership suspension denies subsequent independent-session operations without mutation'
