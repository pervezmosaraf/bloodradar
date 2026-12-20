# Sourced only by the isolated Phase 08 PostgreSQL harness.
q=$(request 1 2 false)
record() { run_as "$1" "SELECT public.record_donation('$2','$3')"; }
for i in 8 9; do
 check "$(respond "$i" "$q" accept)" accepted
 id=$(run_as "$i" "SELECT response_id FROM public.my_donation_progress() WHERE request_id='$q'")
 check "$(record 1 "$id" confirm)" unavailable
 check "$(record 7 "$id" report)" unavailable
 check "$(record "$i" "$id" report)" reported
 check "$(record "$i" "$id" report)" already_reported
 if respond "$i" "$q" withdraw 2>/dev/null; then exit 1; fi
 check "$(record 2 "$id" confirm)" unavailable
 check "$(run_as "$i" "SELECT count(*) FROM public.my_donation_progress() WHERE cooldown_until IS NULL AND reported_at IS NOT NULL")" 1
 check "$(run_as 2 "SELECT count(*) FROM public.my_donation_progress() WHERE request_id='$q'")" 0
 for j in 1 2 3; do record 1 "$id" confirm >"$tmp/replay$j" & done
 wait
 check "$(grep -hx confirmed "$tmp"/replay* | wc -l)" 1
 check "$(record 1 "$id" confirm)" already_confirmed
 check "$(run_as "$i" "SELECT count(*) FROM public.my_donation_progress() WHERE cooldown_until=confirmed_at+interval '90 days'")" 1
 if [[ "$i" = 8 ]]; then check "$(status "$q")" open; fi
done
check "$(status "$q")" completed
check "$(db "SELECT count(*) FROM public.donation_history WHERE request_id='$q'")" 2
check "$(db 'SELECT count(*) FROM internal.phase8_slots')" 0
if run_as 8 "UPDATE public.donors SET cooldown_ends_at=NULL WHERE profile_id=auth.uid()" 2>/dev/null; then exit 1; fi
if db "SET ROLE anon;SELECT public.record_donation('$id','report')" 2>/dev/null; then exit 1; fi
echo 'PASS: Phase 09 isolation, cooldown, replay race, two confirmations, completion and slot cleanup'

single9=$(run_as 1 "SELECT request_id FROM public.create_emergency_request('Other patient','01700000001','B+',3,'Other Hospital','Test area',23.73,90.41,gen_random_uuid(),4,true)")
check "$(respond 7 "$single9" accept)" accepted
id=$(run_as 7 "SELECT response_id FROM public.my_donation_progress() WHERE request_id='$single9'")
check "$(record 7 "$id" report)" reported
check "$(db "SELECT count(*) FROM public.donation_history WHERE request_id='$single9'")" 0
check "$(record 1 "$id" confirm)" confirmed
check "$(status "$single9")" completed
check "$(db "SELECT sum(units_donated) FROM public.donation_history WHERE request_id='$single9'")" 1
next9=$(run_as 2 "SELECT request_id FROM public.create_emergency_request('Next patient','01700000002','B+',1,'Next Hospital','Test area',23.73,90.41,gen_random_uuid(),4,true)")
check "$(respond 7 "$next9" accept)" unavailable
check "$(run_as 2 "SELECT status FROM public.cancel_blood_request('$next9')")" cancelled
echo 'PASS: single donor three units, one history unit, no cooldown match'

availability() {
  run_as "$1" "UPDATE public.donors SET is_available=$2 WHERE profile_id=auth.uid() RETURNING is_available"
}
check "$(availability 6 false)" f
check "$(availability 6 true)" t
if availability 7 true 2>/dev/null; then echo 'Unexpected cooldown bypass'; exit 1; fi
check "$(run_as 2 'UPDATE public.donors SET is_available=false RETURNING id')" ''
check "$(run_as 6 "UPDATE public.donors SET is_available=false WHERE profile_id<>auth.uid() RETURNING id")" ''
echo 'PASS: owner pause and resume, cooldown and cross-account checks'
