# Only sourced in the disposable database after the other regression checks.
partial=$(db "INSERT INTO public.blood_requests(requester_id,patient_name,contact_number,blood_group,units_needed,hospital_name,location,address_text,needed_by,deadline,current_stage,single_donor)
VALUES('00000000-0000-4000-8000-000000000001','Test','01700000001','B+',2,'Test Hospital','SRID=4326;POINT(90.41 23.73)','Test area',now()+interval '5 seconds',now()+interval '5 seconds',1,false) RETURNING id")
db "INSERT INTO public.donor_responses(request_id,donor_id) SELECT '$partial',id FROM public.donors WHERE profile_id IN ('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000003')"
check "$(respond 4 "$partial" accept)" accepted
check "$(respond 3 "$partial" accept)" accepted
response=$(run_as 4 "SELECT response_id FROM public.my_donation_progress() WHERE request_id='$partial'")
check "$(record 4 "$response" report)" reported
check "$(record 1 "$response" confirm)" confirmed
snapshot="SELECT id::text || cooldown_ends_at::text FROM public.donors WHERE profile_id='00000000-0000-4000-8000-000000000004'"
before=$(db "$snapshot")
db "SELECT * FROM public.process_emergency_cascades()" >/dev/null
check "$(status "$partial")" locked
sleep 5
db "SELECT * FROM public.process_emergency_cascades()" >/dev/null
check "$(status "$partial")" expired
check "$(db "$snapshot")" "$before"
check "$(db "SELECT sum(units_donated) FROM public.donation_history WHERE request_id='$partial'")" 1
check "$(db "SELECT count(*) FROM internal.phase8_slots WHERE request_id='$partial'")" 0
check "$(inbox 1 "$partial" expired)" 1
echo 'PASS: partially confirmed locked request expires, keeping history and releasing slots'
