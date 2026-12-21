# Only run in the local harness. The synthetic profiles are active here.
header="SET request.headers='{\"x-forwarded-for\":\"192.0.2.61\"}';"
contacts="SELECT count(*) FROM public.search_donors(23.73,90.41,5,NULL) WHERE contact_phone IS NOT NULL OR contact_name IS NOT NULL"
check "$(run_as 3 'SELECT public.my_directory_sharing()')" f
check "$(run_as 1 "$header $contacts")" 0
if run_as 1 'SELECT public.my_directory_sharing(true)' 2>/dev/null; then exit 1; fi
if db 'SET ROLE anon;SELECT public.my_directory_sharing(true)' 2>/dev/null; then exit 1; fi
check "$(run_as 3 'SELECT public.my_directory_sharing(true)')" t
if db "SET ROLE anon;SELECT public.admin_donors()" 2>/dev/null; then exit 1; fi
if db "SET ROLE anon;SELECT public.admin_incomplete_donors()" 2>/dev/null; then exit 1; fi
for actor in 1 3 11; do
  if run_as "$actor" 'SELECT public.admin_incomplete_donors()' 2>/dev/null; then exit 1; fi
  if run_as "$actor" 'SELECT public.admin_donors()' 2>/dev/null; then exit 1; fi
done
db "UPDATE public.profiles SET is_active=true WHERE id='$actor11'"
check "$(run_as 11 "SELECT public.admin_donors()->>'total'")" 0
pending_id=00000000-0000-4000-8000-000000000091
db "INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES('$pending_id','pending91@example.com',jsonb_build_object('full_name','Pending Fixture','phone','01700000091','role','donor'))"
pending_count="SELECT count(*) FROM jsonb_array_elements(public.admin_incomplete_donors()->'entries') e WHERE e->>'id'='$pending_id' AND e->>'name'='Pending Fixture' AND e->>'phone'='01700000091'"
check "$(run_as 11 "$pending_count")" 0
db "UPDATE public.profiles SET is_test=false WHERE id='$actor11'"
check "$(run_as 11 "$pending_count")" 1
check "$(run_as 11 "SELECT count(*) FROM jsonb_array_elements(public.admin_incomplete_donors()->'entries') e JOIN public.donors d ON d.profile_id=(e->>'id')::uuid")" 0
check "$(run_as 11 "SELECT jsonb_array_length(public.admin_incomplete_donors(100)->'entries')")" 0
echo 'PASS: incomplete donor contacts, isolation, completed exclusions and permission checks'
check "$(run_as 11 "SELECT count(*) FROM jsonb_array_elements(public.admin_donors()->'entries') e WHERE (e->>'sharing')::boolean AND e->>'phone' IS NOT NULL AND e->>'name' IS NOT NULL")" 1
check "$(run_as 11 "SELECT jsonb_array_length(public.admin_donors(100)->'entries')")" 0
check "$(run_as 11 "SELECT (r->>'total')::int=(SELECT sum((a->>'n')::int) FROM jsonb_array_elements(r->'areas') a) FROM public.admin_donors() r")" t
db "UPDATE public.profiles SET is_test=true,is_active=false WHERE id='$actor11'"
echo 'PASS: admin donor scope, contacts, area totals, pagination and access'
check "$(db "SET ROLE anon;$header $contacts")" 0
check "$(run_as 1 "$header $contacts")" 1
check "$(run_as 4 "$header $contacts")" 1
check "$(run_as 4 'SELECT public.my_directory_sharing(false)')" f
check "$(run_as 3 'SELECT public.my_directory_sharing()')" t
db "UPDATE public.profiles SET is_active=false WHERE id='00000000-0000-4000-8000-000000000001'"
check "$(run_as 1 "$header $contacts")" 0
db "UPDATE public.profiles SET is_active=true WHERE id='00000000-0000-4000-8000-000000000001'"
check "$(run_as 3 'SELECT public.my_directory_sharing(false)')" f
check "$(run_as 1 "$header $contacts")" 0
echo 'PASS: consent defaults, authenticated roles, anonymous and suspended privacy, ownership and revocation'
