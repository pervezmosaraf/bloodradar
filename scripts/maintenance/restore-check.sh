#!/usr/bin/env bash
set -euo pipefail
unset PGHOST PGHOSTADDR PGPORT PGUSER PGDATABASE PGSERVICE PGSERVICEFILE PGPASSWORD PGOPTIONS
pg=/usr/lib/postgresql/17/bin
tmp=$(mktemp -d /tmp/br-restore.XXXXXXXX)
cleanup(){
  if [[ -e "$tmp/db/postmaster.pid" ]]; then "$pg/pg_ctl" -D "$tmp/db" -m fast -w stop >/dev/null || return 1; fi
  [[ "$tmp" == /tmp/br-restore.???????? ]] && rm -rf -- "$tmp"
}
trap cleanup EXIT
"$pg/initdb" -D "$tmp/db" -U postgres --no-locale -E UTF8 --auth-local=trust --auth-host=reject >/dev/null
"$pg/pg_ctl" -D "$tmp/db" -l "$tmp/log" -o "-c listen_addresses='' -k $tmp -c unix_socket_permissions=0700" -w start >/dev/null
sql=("$pg/psql" -X -q -w -h "$tmp" -U postgres -d postgres -v ON_ERROR_STOP=1)
"${sql[@]}" <<'SQL'
drop schema public; create role anon; create role authenticated; create role service_role;
create role supabase_admin; create role supabase_auth_admin; create role supabase_storage_admin;
create role authenticator; create role dashboard_user;
create schema extensions; create extension postgis schema extensions;
create extension pgcrypto schema extensions; create extension "uuid-ossp" schema extensions;
SQL
/usr/lib/postgresql/18/bin/pg_restore --no-owner --no-acl --single-transaction --exit-on-error -h "$tmp" -U postgres -d postgres 2>"$tmp/err" || { echo "Restore failed" >&2; exit 1; }
"${sql[@]}" -Atc 'select count(*) from public.profiles p left join auth.users u on p.id=u.id where u.id is null' | grep -qx 0
"${sql[@]}" -Atc 'select count(*)>0 from public.profiles join auth.users using(id)' | grep -qx t
"${sql[@]}" -Atc 'select count(*) from public.donors, (select 1 from public.scheduler_logs limit 1) s' >/dev/null
echo 'PASS isolated restore and profile integrity'
