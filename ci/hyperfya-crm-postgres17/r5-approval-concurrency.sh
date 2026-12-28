# Append after R4. Every connection uses the original private disposable Unix socket.
sql -f r5-approval.candidate.sql
sql -f r5-approval-assertions.sql
# Earlier reviewer epoch changes invalidated the original case 9 seal.
# A fresh revision and human-review-role decision are required.
sql -c "SET ROLE hf_r5_drafter; SELECT r5_test.stage(9,1);"
sql -c "SET ROLE hf_r5_reviewer; UPDATE r5_test.cases SET digest=r5_test.review(9)->>'digest' WHERE n=9; UPDATE r5_test.cases SET approval=r5_test.approve(9,2,digest) WHERE n=9;"
# Two independent processes compete for one approval. One succeeds, one must receive
# the exact already-consumed error. A unique constraint is the final containment layer.
set +e
sql -qAt -v VERBOSITY=verbose -c 'SET ROLE hf_r5_executor; SELECT r5_test.consume(9,2);' > "$base/r5-first" 2>"$base/r5-first.err" & a=$!
sql -qAt -v VERBOSITY=verbose -c 'SET ROLE hf_r5_executor; SELECT r5_test.consume(9,2);' > "$base/r5-second" 2>"$base/r5-second.err" & b=$!
wait "$a"; ra=$?
wait "$b"; rb=$?
set -e
if [ "$ra" = 0 ] && [ "$rb" != 0 ]; then grep -q '40001: r5_already_consumed' "$base/r5-second.err"; winner="$base/r5-first"
elif [ "$rb" = 0 ] && [ "$ra" != 0 ]; then grep -q '40001: r5_already_consumed' "$base/r5-first.err"; winner="$base/r5-second"
else echo 'Expected exactly one R5 consumer' >&2; cat "$base/r5-first.err" "$base/r5-second.err" >&2; exit 1; fi
approval=$(sql -qAt -c 'SELECT approval FROM r5_test.cases WHERE n=9')
grep -Fxq "$approval" "$winner"
sql -qAt -c "SELECT CASE WHEN count(*)=1 AND bool_and(approval='$approval'::uuid AND digest=(SELECT digest FROM r5_test.cases WHERE n=9)) THEN 'ok' ELSE 'fail' END FROM mate_private.r5_receipts WHERE draft=r5_test.id(9);" | grep -qx ok
echo 'R5_PASS one of two concurrent consumers committed exactly one bound synthetic receipt'
# Current lead and consent are separate dependencies of authorization, not just draft bytes.
sql -c "UPDATE public.crm_leads SET message='Revised synthetic lead' WHERE id=r5_test.lead_a();"
sql -c "SET ROLE hf_r5_executor; SELECT r5_test.expect('SELECT r5_test.consume(6)','40001','r5_stale_approval','lead-snapshot-edited');"
sql -c "SET ROLE hf_r5_drafter; SELECT r5_test.stage(7,1);"
sql -c "SET ROLE hf_r5_reviewer; UPDATE r5_test.cases SET digest=r5_test.review(7)->>'digest' WHERE n=7; UPDATE r5_test.cases SET approval=r5_test.approve(7,2,digest) WHERE n=7;"
sql -c "SET ROLE service_role; SELECT mate_private.record_consent(r5_test.owner_a(),r5_test.org_a(),r5_test.lead_a(),1,false,'55000000-0000-4000-8000-000000000099');"
sql -c "SET ROLE hf_r5_executor; SELECT r5_test.expect('SELECT r5_test.consume(7,2)','42501','ai_consent_required','committed-consent-revocation');"
sql -qAt -c "SELECT CASE WHEN count(*)=2 THEN 'ok' ELSE 'fail' END FROM mate_private.r5_receipts;" | grep -qx ok
echo 'R5_PASS changed lead and revoked consent denied without additional receipts'
