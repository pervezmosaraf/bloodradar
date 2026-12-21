# Only run in the local harness. The synthetic profiles are active here.
header="SET request.headers='{\"x-forwarded-for\":\"192.0.2.61\"}';"
contacts="SELECT count(*) FROM public.search_donors(23.73,90.41,5,NULL) WHERE contact_phone IS NOT NULL OR contact_name IS NOT NULL"
check "$(run_as 3 'SELECT public.my_directory_sharing()')" f
check "$(run_as 1 "$header $contacts")" 0
if run_as 1 'SELECT public.my_directory_sharing(true)' 2>/dev/null; then exit 1; fi
if db 'SET ROLE anon;SELECT public.my_directory_sharing(true)' 2>/dev/null; then exit 1; fi
check "$(run_as 3 'SELECT public.my_directory_sharing(true)')" t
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
