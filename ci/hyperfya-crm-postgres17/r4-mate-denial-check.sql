-- Called only from disposable fixtures with an explicitly bound service role.
-- The denial must originate from the candidate's membership/lead authorization,
-- not from a missing schema, missing consent, or malformed input.
DO $r4$
DECLARE
 actor uuid := nullif(current_setting('hyperfya.r4_actor'),'')::uuid;
 org uuid := current_setting('hyperfya.r4_org')::uuid;
 lead uuid := current_setting('hyperfya.r4_lead')::uuid;
 hash text := current_setting('hyperfya.r4_hash');
 scenario text := current_setting('hyperfya.r4_scenario');
 include_setting boolean := current_setting('hyperfya.r4_include_setting')::boolean;
 operation text;
 denied integer := 0;
BEGIN
 IF current_user <> 'service_role' THEN RAISE EXCEPTION 'R4 wrong execution identity'; END IF;
 FOREACH operation IN ARRAY ARRAY['set_enabled','record_consent','load_snapshot','save_assessment','current_assessment'] LOOP
  IF operation='set_enabled' AND NOT include_setting THEN CONTINUE; END IF;
  BEGIN
   CASE operation
    WHEN 'set_enabled' THEN PERFORM mate_private.set_enabled(actor,org,false);
    WHEN 'record_consent' THEN PERFORM mate_private.record_consent(actor,org,lead,1,false,'50000000-0000-4000-8000-000000000099');
    WHEN 'load_snapshot' THEN PERFORM mate_private.load_snapshot(actor,org,lead);
    WHEN 'save_assessment' THEN PERFORM mate_private.save_assessment(actor,org,lead,1,1,hash,true,true,true,false);
    WHEN 'current_assessment' THEN PERFORM mate_private.current_assessment(actor,org,lead);
   END CASE;
   RAISE EXCEPTION 'R4 unauthorized operation succeeded: % / %',scenario,operation;
  EXCEPTION WHEN insufficient_privilege THEN
   IF SQLERRM <> 'mate_not_authorized' THEN
    RAISE EXCEPTION 'R4 unexpected denial: % / % / %',scenario,operation,SQLERRM;
   END IF;
   denied := denied+1;
  END;
 END LOOP;
 IF denied <> (CASE WHEN include_setting THEN 5 ELSE 4 END) THEN RAISE EXCEPTION 'R4 incomplete denial checks'; END IF;
 RAISE NOTICE 'R4_DENIED scenario=% operations=%',scenario,denied;
END
$r4$;
