DO $$ BEGIN
 IF inet_server_addr() IS NOT NULL OR current_setting('data_directory') !~ '^/tmp/bloodradar-retry[.][[:alnum:]]{8}/db$'
 THEN RAISE EXCEPTION 'Local disposable cluster required'; END IF;
 IF has_table_privilege('authenticated','internal.phase8_events','SELECT')
    OR has_table_privilege('authenticated','internal.phase8_slots','INSERT')
    OR has_function_privilege('anon','public.my_accepted_donors()','EXECUTE')
 THEN RAISE EXCEPTION 'Unexpected client permissions'; END IF;
 IF NOT EXISTS(SELECT FROM internal.phase8_events WHERE event='withdrawn')
    OR NOT EXISTS(SELECT FROM internal.phase8_events WHERE event='locked')
 THEN RAISE EXCEPTION 'Audit entries missing'; END IF;
END $$;
SELECT event,count(*) FROM internal.phase8_events GROUP BY event;
