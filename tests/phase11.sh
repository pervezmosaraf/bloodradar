# The fixture harness has already verified its private, throwaway cluster.
actor11=00000000-0000-4000-8000-000000000011
person11=00000000-0000-4000-8000-000000000006
owner11=00000000-0000-4000-8000-000000000002
db "INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES('$actor11','admin11@example.com',jsonb_build_object('full_name','Local Admin','phone','01700000011','role','requester'));UPDATE public.profiles SET role='admin' WHERE id='$actor11'"
act11(){ run_as 11 "SELECT public.admin_action('$1','$2','policy')"; }
if db "SET ROLE anon;SELECT public.admin_overview()" 2>/dev/null; then exit 1; fi
if run_as 6 "SELECT public.admin_overview()" 2>/dev/null; then exit 1; fi
if run_as 2 "SELECT public.admin_action('$person11','suspend','safety')" 2>/dev/null; then exit 1; fi
if run_as 11 "INSERT INTO public.admin_logs(action,target_type) VALUES('fake','fake')" 2>/dev/null; then exit 1; fi
check "$(act11 "$actor11" suspend)" unavailable
check "$(act11 "$owner11" suspend)" busy
check "$(act11 "$expand" flag)" saved
check "$(act11 "$expand" flag)" unchanged
check "$(run_as 11 "SELECT public.admin_overview()->>'flagged'")" 1
check "$(act11 "$expand" review)" saved
check "$(run_as 2 "SELECT status FROM public.blood_requests WHERE id='$expand'")" open
check "$(respond 6 "$expand" accept)" accepted
check "$(act11 "$person11" suspend)" busy
check "$(respond 6 "$expand" withdraw)" withdrawn
for i in 1 2 3; do act11 "$person11" suspend >"$tmp/susp$i" & done
wait
check "$(grep -hx saved "$tmp"/susp* | wc -l)" 1
check "$(run_as 6 'SELECT count(*) FROM public.profiles')" 0
if respond 6 "$expand" accept 2>/dev/null; then exit 1; fi
check "$(act11 "$person11" reactivate)" saved
check "$(run_as 6 'SELECT count(*) FROM public.profiles WHERE id=auth.uid()')" 1
check "$(run_as 11 "SELECT jsonb_array_length(public.admin_overview()->'logs')")" 4
check "$(respond 5 "$expand" accept)" accepted
pending11=$(run_as 5 "SELECT response_id FROM public.my_donation_progress() WHERE request_id='$expand'")
check "$(record 5 "$pending11" report)" reported
check "$(run_as 2 "SELECT status FROM public.cancel_blood_request('$expand')")" cancelled
check "$(act11 "$owner11" suspend)" busy
check "$(record 2 "$pending11" confirm)" confirmed
check "$(act11 "$owner11" suspend)" saved
check "$(act11 "$owner11" reactivate)" saved
db "UPDATE public.profiles SET is_test=true WHERE id='$actor11'"
check "$(act11 "$person11" suspend)" unavailable
check "$(act11 "$expand" flag)" unavailable
db "UPDATE public.profiles SET is_active=false WHERE id='$actor11'"
if run_as 11 'SELECT public.admin_overview()' 2>/dev/null; then exit 1; fi
echo 'PASS: admin authorization, scope, emergency guards, review, concurrent suspension, session denial, restore and audit integrity'
