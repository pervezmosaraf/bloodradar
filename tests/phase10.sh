# Run only after Phase 08 and Phase 09 in the temporary cluster.
inbox() { run_as "$1" "SELECT count(*) FROM public.my_inbox() WHERE request_id='$2' AND kind='$3'"; }
check "$(inbox 1 "$one" filled)" 2
check "$(inbox 1 "$one" withdrawn)" 1
check "$(inbox 1 "$one" cancelled)" 1
check "$(inbox 2 "$one" filled)" 0
check "$(inbox 1 "$q" accepted)" 1
check "$(inbox 1 "$q" filled)" 1
check "$(inbox 1 "$q" reported)" 2
check "$(inbox 1 "$q" completed)" 1
check "$(inbox 8 "$q" confirmed)" 1
check "$(inbox 9 "$q" confirmed)" 1
check "$(inbox 1 "$q" confirmed)" 0
notice=$(run_as 1 "SELECT id FROM public.my_inbox() WHERE request_id='$q' AND kind='completed'")
read_one="SELECT public.read_inbox(ARRAY['$notice']::uuid[])"
check "$(run_as 2 "$read_one")" 0
check "$(run_as 1 "$read_one")" 1
check "$(run_as 1 "$read_one")" 0
if db "SET ROLE anon;SELECT * FROM public.my_inbox()" 2>/dev/null; then exit 1; fi
if run_as 2 "SELECT * FROM internal.inbox_events" 2>/dev/null; then exit 1; fi
echo 'PASS: event routing, concurrent deduplication, access and read replay'
expand=$(db "INSERT INTO public.blood_requests(requester_id,patient_name,contact_number,blood_group,units_needed,hospital_name,location,address_text,needed_by,deadline,current_stage,stage_started_at,next_escalation_at)
VALUES('00000000-0000-4000-8000-000000000002','Cascade','01700000002','B+',1,'Test Hospital','SRID=4326;POINT(90.41 23.73)','Test area',now()+interval '1 hour',now()+interval '1 hour',1,now()-interval '11 minutes',now()-interval '1 minute') RETURNING id")
db "SELECT * FROM public.process_emergency_cascades()" >/dev/null
check "$(inbox 2 "$expand" expanded_2)" 1
check "$(inbox 1 "$short" expired)" 1
echo 'PASS: automatic expansion and expiry routing'
