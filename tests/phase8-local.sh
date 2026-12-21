#!/usr/bin/env bash
# Run from the project root under Linux/WSL. No hosted connection or existing cluster.
set -euo pipefail
cd "$(dirname "$0")/.."
pg=/usr/lib/postgresql/17/bin
[[ -x "$pg/initdb" && $EUID -ne 0 ]] || { echo "Use PostgreSQL 17 as a non-root user." >&2; exit 1; }
unset PGHOST PGHOSTADDR PGPORT PGUSER PGDATABASE PGSERVICE PGSERVICEFILE PGPASSWORD PGOPTIONS
export LC_ALL=C PGCLIENTENCODING=UTF8
tmp=$(mktemp -d /tmp/bloodradar-retry.XXXXXXXX)
cleanup() {
  if [[ -e "$tmp/db/postmaster.pid" ]]; then
    "$pg/pg_ctl" -D "$tmp/db" -m fast -w stop >/dev/null || return 1
  fi
  [[ "$tmp" == /tmp/bloodradar-retry.???????? ]] && rm -rf -- "$tmp"
}
trap cleanup EXIT
options=()
# Optional Debian package from the signed PGDG index. No installation or service changes.
if [[ -n "${BR_CRON_DEB:-}" ]]; then
  echo "8853106b1200d6cd7ca3c1b3c3c71516bc3b786ad26e144495e4fae7c9d4e9a1  $BR_CRON_DEB" | sha256sum -c -
  mkdir -p "$tmp/usr/lib/postgresql/17" "$tmp/usr/share/postgresql"
  cp -a /usr/lib/postgresql/17/{bin,lib} "$tmp/usr/lib/postgresql/17/"
  cp -a /usr/share/postgresql/17 "$tmp/usr/share/postgresql/"
  dpkg-deb -x "$BR_CRON_DEB" "$tmp"
  pg="$tmp/usr/lib/postgresql/17/bin"
  options=(-c shared_preload_libraries=pg_cron -c cron.database_name=postgres -c cron.use_background_workers=on)
fi
"$pg/initdb" -D "$tmp/db" -U postgres --no-locale -E UTF8 --auth-local=trust --auth-host=reject >/dev/null
"$pg/pg_ctl" -D "$tmp/db" -l "$tmp/server.log" -o "-c listen_addresses='' -k $tmp -c unix_socket_permissions=0700 ${options[*]}" -w start >/dev/null
sql=("$pg/psql" -X -q -w -h "$tmp" -U postgres -d postgres -v ON_ERROR_STOP=1)
export PGOPTIONS='-c client_min_messages=warning -c search_path=public,extensions -c statement_timeout=60000'
# Minimal Supabase prerequisites. pg_cron is intentionally absent from worker tests.
"${sql[@]}" <<'SQL'
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA extensions;
CREATE EXTENSION postgis WITH SCHEMA extensions;
CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA auth TO authenticated,anon;
CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb);
ALTER TABLE auth.users ADD COLUMN email_confirmed_at timestamptz, ADD COLUMN last_sign_in_at timestamptz;
CREATE TABLE auth.mfa_factors(user_id uuid, status text);
CREATE TABLE auth.audit_log_entries(created_at timestamptz,payload jsonb);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
  $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS
  $$SELECT current_setting('request.jwt.claim.role',true)$$;
SELECT current_setting('server_version') AS postgres, extensions.postgis_lib_version() AS postgis;
SQL
for m in supabase/migrations/2026111500000[2-5]_*.sql tests/phase7-baseline.sql; do
  "${sql[@]}" -f "$m" >/dev/null
done
"${sql[@]}" -f supabase/migrations/20261219000001_phase8_acceptance.sql
"${sql[@]}" -f supabase/migrations/20261220000001_phase9_confirmation.sql
"${sql[@]}" -f supabase/migrations/20261220000002_phase10_inbox.sql
"${sql[@]}" -f supabase/migrations/20261220000003_phase11_admin.sql
"${sql[@]}" -f supabase/migrations/20261220000004_phase12_search_limit.sql
"${sql[@]}" -f supabase/migrations/20261221000001_locked_expiry.sql
"${sql[@]}" -f supabase/migrations/20261221000002_directory_consent.sql
"${sql[@]}" -f supabase/migrations/20261221000003_admin_donors.sql
"${sql[@]}" -f supabase/migrations/20261221000004_incomplete_donors.sql
"${sql[@]}" -f supabase/migrations/20261222000001_operations.sql
"${sql[@]}" -f tests/phase8-fixtures.sql
run_as() {
  local actor="00000000-0000-4000-8000-$(printf '%012d' "$1")"
  "${sql[@]}" -Atc "SET ROLE authenticated;SET request.jwt.claim.sub='$actor';SET request.jwt.claim.role='authenticated';$2"
}
request() {
  run_as "$1" "SELECT request_id FROM public.create_emergency_request('Synthetic patient','01700000001','B+',$2,'Test Hospital','Test area',23.73,90.41,gen_random_uuid(),4,$3);"
}
check() { [[ "$1" == "$2" ]] || { echo "Expected $2, got $1"; exit 1; }; }
respond() { run_as "$1" "SELECT public.respond_to_request('$2','$3');"; }
status() { run_as 1 "SELECT status FROM public.blood_requests WHERE id='$1'"; }
one=$(request 1 3 true)
check "$(run_as 3 "SELECT count(*) FROM public.get_donor_emergency_alerts() WHERE request_id='$one'")" 1
if respond 1 "$one" accept 2>/dev/null; then exit 1; fi
if run_as 2 "SELECT * FROM public.cancel_blood_request('$one')" 2>/dev/null; then exit 1; fi
if "${sql[@]}" -c "SET ROLE anon;SELECT public.respond_to_request('$one','accept')" 2>/dev/null; then exit 1; fi
if run_as 3 "UPDATE public.donor_responses SET status='accepted' WHERE request_id='$one'" 2>/dev/null; then exit 1; fi
for i in {3..10};do (respond "$i" "$one" accept >"$tmp/$i") & done
wait
check "$(grep -l '^accepted$' "$tmp"/[0-9]* |wc -l)" 1
winner=$(basename "$(grep -l '^accepted$' "$tmp"/[0-9]*)")
check "$(status "$one")" locked
check "$(respond "$winner" "$one" accept)" already_accepted
check "$(run_as 1 'SELECT count(*) FROM public.my_accepted_donors()')" 1
check "$(run_as 2 'SELECT count(*) FROM public.my_accepted_donors()')" 0
check "$(run_as "$winner" "SELECT response_status FROM public.get_donor_emergency_alerts() WHERE request_id='$one'")" accepted
echo 'PASS: eligible alert, authorization, eight-way single lock, privacy and replay'
check "$(respond "$winner" "$one" withdraw)" withdrawn
check "$(status "$one")" open
check "$(run_as 1 'SELECT count(*) FROM public.my_accepted_donors()')" 0
check "$(run_as 1 "SELECT count(*) FROM public.blood_requests WHERE id='$one' AND next_escalation_at IS NOT NULL")" 1
other=3; if [[ "$winner" == 3 ]];then other=4;fi
check "$(respond "$other" "$one" accept)" accepted
check "$(run_as 1 "SELECT status FROM public.cancel_blood_request('$one')")" cancelled
check "$(run_as 1 'SELECT count(*) FROM public.my_accepted_donors()')" 0
echo 'PASS: reopen, refill, locked cancellation and contact removal'
multi=$(request 1 2 false)
second=$(request 2 1 true)
respond 3 "$multi" accept >"$tmp/a" & respond 3 "$second" accept >"$tmp/b" & wait
check "$(sort "$tmp/a" "$tmp/b"|xargs)" 'accepted busy'
if [[ "$(cat "$tmp/a")" == busy ]];then
  run_as 2 "SELECT status FROM public.cancel_blood_request('$second')"
  check "$(respond 3 "$multi" accept)" accepted
else
  check "$(run_as 2 "SELECT status FROM public.cancel_blood_request('$second')")" cancelled
fi
check "$(status "$multi")" open
check "$(respond 4 "$multi" decline)" declined
check "$(respond 4 "$multi" accept)" unavailable
for i in {5..10};do (respond "$i" "$multi" accept >"$tmp/m$i") & done
wait
check "$(grep -l '^accepted$' "$tmp"/m[0-9]*|wc -l)" 1
check "$(run_as 1 'SELECT count(*) FROM public.my_accepted_donors()')" 2
check "$(status "$multi")" locked
check "$(respond 3 "$multi" withdraw)" withdrawn
check "$(status "$multi")" open
run_as 1 "SELECT status FROM public.cancel_blood_request('$multi')"
check "$("${sql[@]}" -Atc 'SELECT count(*) FROM internal.phase8_slots')" 0
echo 'PASS: same donor cross-request race, multi capacity, decline, withdraw and release'
"${sql[@]}" -f tests/phase8-guards.sql
guarded=$(request 1 1 true)
db() { "${sql[@]}" -Atc "$1"; }
donor="profile_id='00000000-0000-4000-8000-000000000003'"
db "UPDATE public.donors SET is_available=false WHERE $donor"
check "$(respond 3 "$guarded" accept)" ineligible
db "UPDATE public.donors SET is_available=true,blood_group='AB+' WHERE $donor"
check "$(respond 3 "$guarded" accept)" ineligible
db "UPDATE public.donors SET blood_group='B+',cooldown_ends_at=now()+interval '1 day' WHERE $donor"
check "$(respond 3 "$guarded" accept)" ineligible
db "UPDATE public.donors SET cooldown_ends_at=null,location='SRID=4326;POINT(91 24)' WHERE $donor"
check "$(respond 3 "$guarded" accept)" ineligible
db "UPDATE public.donors SET location='SRID=4326;POINT(90.41 23.73)' WHERE $donor"
db "UPDATE public.profiles SET is_test=true WHERE id='00000000-0000-4000-8000-000000000003'"
check "$(respond 3 "$guarded" accept)" unavailable
db "UPDATE public.profiles SET is_test=false WHERE id='00000000-0000-4000-8000-000000000003'"
respond 3 "$guarded" accept >"$tmp/raceaccept" &
run_as 1 "SELECT status FROM public.cancel_blood_request('$guarded')" >"$tmp/racecancel" &
wait
check "$(status "$guarded")" cancelled
check "$(db 'SELECT count(*) FROM internal.phase8_slots')" 0
check "$(run_as 1 'SELECT count(*) FROM public.my_accepted_donors()')" 0
echo 'PASS: availability, compatibility, cooldown, radius, fixture isolation, cancellation race'
short=$(db "INSERT INTO public.blood_requests(requester_id,patient_name,contact_number,blood_group,units_needed,hospital_name,location,address_text,needed_by,deadline,current_stage)
VALUES('00000000-0000-4000-8000-000000000001','Test','01700000001','B+',1,'Test Hospital','SRID=4326;POINT(90.41 23.73)','Test area',now()+interval '0.7 seconds',now()+interval '0.7 seconds',1) RETURNING id")
db "INSERT INTO public.donor_responses(request_id,donor_id) SELECT '$short',id FROM public.donors WHERE $donor"
db "BEGIN;SELECT id FROM public.blood_requests WHERE id='$short' FOR UPDATE;SELECT pg_sleep(1);COMMIT" >"$tmp/held" &
sleep 0.15
check "$(respond 3 "$short" accept)" closed
wait
check "$(run_as 3 "SELECT count(*) FROM public.get_donor_emergency_alerts() WHERE request_id='$short'")" 0
echo 'PASS: deadline checked after lock wait'

source tests/phase9.sh

source tests/phase10.sh

source tests/phase11.sh

source tests/phase12.sh
source tests/directory.sh
source tests/locked-expiry.sh
source tests/operations.sh
