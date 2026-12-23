# Append to the already verified disposable-cluster runner.
sql -f mate-concurrency-fixture.sql
# Two independent connections compete using the same expected revision.
set +e
sql -qAt -v VERBOSITY=verbose -c "SET ROLE service_role; SELECT mate_private.record_consent('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000093',1,false,'50000000-0000-4000-8000-000000000094');" > "$base/mate-first" 2>"$base/mate-first.err" & ma=$!
sql -qAt -v VERBOSITY=verbose -c "SET ROLE service_role; SELECT mate_private.record_consent('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000093',1,false,'50000000-0000-4000-8000-000000000095');" > "$base/mate-second" 2>"$base/mate-second.err" & mb=$!
wait "$ma"; mra=$?
wait "$mb"; mrb=$?
set -e
if [ "$mra" = 0 ] && [ "$mrb" != 0 ]; then grep -q '40001' "$base/mate-second.err"; grep -qx 2 "$base/mate-first"
elif [ "$mrb" = 0 ] && [ "$mra" != 0 ]; then grep -q '40001' "$base/mate-first.err"; grep -qx 2 "$base/mate-second"
else echo 'Expected exactly one consent revision winner' >&2; exit 1; fi
sql -qAt -c "SELECT CASE WHEN (SELECT revision FROM mate_private.consent_state WHERE lead_id='40000000-0000-4000-8000-000000000093')=2 AND (SELECT count(*) FROM mate_private.consent_events WHERE lead_id='40000000-0000-4000-8000-000000000093')=2 AND NOT (SELECT granted FROM mate_private.consent_state WHERE lead_id='40000000-0000-4000-8000-000000000093') THEN 'ok' ELSE 'fail' END;" | grep -qx ok
echo 'PASS: competing consent revisions yield one winner and no duplicate event.'
