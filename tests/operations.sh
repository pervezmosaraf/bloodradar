db "UPDATE public.profiles SET is_active=true,is_test=false WHERE id='$actor11'; INSERT INTO internal.staff VALUES('$actor11','super')"
for report in analytics users donors requests donations tickets roles settings notifications audit security coverage; do
 run_as 11 "SELECT public.ops_report('$report')" >/dev/null
 if run_as 1 "SELECT public.ops_report('$report')" 2>/dev/null; then exit 1; fi
done
if db "SET ROLE anon; SELECT public.ops_report('users')" 2>/dev/null; then exit 1; fi
if run_as 11 "SELECT public.ops_change('announce')" 2>/dev/null; then exit 1; fi
run_as 1 "SELECT public.member_center('ticket','Support','Need assistance')" >/dev/null
run_as 3 "SELECT public.member_center('region','Sample','Area')" >/dev/null
db "INSERT INTO auth.mfa_factors VALUES('$actor11','verified')"
if run_as 11 "SELECT public.admin_donors()" 2>/dev/null; then exit 1; fi
strong(){ run_as 11 "SET request.jwt.claims='{\"aal\":\"aal2\"}';$1"; }
check "$(strong "SELECT public.ops_change('announce',NULL,jsonb_build_object('kind','All','text','Example only'))")" saved
check "$(run_as 1 "SELECT public.member_center()->'messages'->0->>'message'")" 'Example only'
check "$(strong "SELECT public.ops_change('settings',NULL,jsonb_build_object('radius','10'))")" saved
check "$(db "SET ROLE anon; SELECT public.site_preferences()->>'radius'")" 10
check "$(strong "SELECT public.ops_change('ticket',(SELECT (public.ops_report('tickets')->0->>'id')::uuid),jsonb_build_object('kind','Resolved','text','Done'))")" saved
check "$(run_as 1 "SELECT public.member_center()->'tickets'->0->>'reply'")" Done
admin_req=$(db "INSERT INTO public.blood_requests(requester_id,patient_name,contact_number,blood_group,units_needed,hospital_name,location,address_text,needed_by,deadline,current_stage,single_donor)
VALUES('00000000-0000-4000-8000-000000000001','Test','01700000001','B+',1,'Test Hospital','SRID=4326;POINT(90.41 23.73)','Test area',now()+interval '1 hour',now()+interval '1 hour',1,true) RETURNING id")
db "INSERT INTO public.donor_responses(request_id,donor_id) SELECT '$admin_req',id FROM public.donors WHERE profile_id='00000000-0000-4000-8000-000000000003'"
check "$(respond 3 "$admin_req" accept)" accepted
check "$(strong "SELECT public.ops_change('cancel','$admin_req',jsonb_build_object('kind','duplicate'))")" saved
check "$(status "$admin_req")" cancelled
check "$(db "SELECT count(*) FROM internal.phase8_slots WHERE request_id='$admin_req'")" 0
check "$(strong "SELECT public.ops_change('settings',NULL,jsonb_build_object('registration','Closed'))")" saved
if db "INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES(gen_random_uuid(),'closed@example.com','{}')" 2>/dev/null; then exit 1; fi
check "$(strong "SELECT public.ops_change('settings',NULL,jsonb_build_object('maximum','3'))")" saved
cap_id=$(request 1 1 true)
check "$(db "SELECT next_escalation_at IS NULL FROM public.blood_requests WHERE id='$cap_id'")" t
check "$(strong "SELECT public.ops_change('settings',NULL,jsonb_build_object('maximum','10'))")" saved
check "$(db "SELECT km FROM internal.request_cap WHERE request_id='$cap_id'")" 3
db "UPDATE internal.staff SET access_level='analyst' WHERE id='$actor11'"
if strong "SELECT public.ops_report('users')" 2>/dev/null; then exit 1; fi
if strong "SELECT public.admin_overview()" 2>/dev/null; then exit 1; fi
strong "SELECT public.ops_report('analytics')" >/dev/null
echo 'PASS: operations, roles, MFA, support, audience delivery and settings'
