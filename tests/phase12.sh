# Local disposable database only. Use documentation addresses.
query12="SELECT count(*) FROM public.search_donors(23.73,90.41,5,NULL)"
search12() {
 db "SET ROLE $1; SET request.headers='{\"x-forwarded-for\":\"$2, 192.0.2.10\"}'; $query12" >/dev/null
}
if db "SET ROLE anon;$query12" >/dev/null 2>&1; then exit 1; fi
if db "SET ROLE authenticated;SELECT * FROM internal.search_windows" 2>/dev/null; then exit 1; fi
if db "SET ROLE anon;SELECT * FROM internal.search_donors(23.73,90.41,5,NULL)" 2>/dev/null; then exit 1; fi
for i in {1..29};do search12 anon 192.0.2.1;done
for i in 1 2 3;do
 (if search12 authenticated ::ffff:192.0.2.1 2>"$tmp/limit$i";then echo ok;else grep -q 'Search limit reached' "$tmp/limit$i" && echo limited;fi) >"$tmp/outcome$i" &
done
wait
check "$(grep -hx ok "$tmp"/outcome*|wc -l)" 1
check "$(grep -hx limited "$tmp"/outcome*|wc -l)" 2
search12 anon 2001:db8::1
check "$(db 'SELECT count(*) FROM internal.search_windows')" 2
db "UPDATE internal.search_windows SET hits=ARRAY[clock_timestamp()-interval '61 seconds'] WHERE cardinality(hits)=30"
search12 anon 192.0.2.1
check "$(db 'SELECT max(cardinality(hits)) FROM internal.search_windows')" 1
db "UPDATE internal.search_windows SET touched=clock_timestamp()-interval '3 minutes'"
search12 anon 192.0.2.5
check "$(db 'SELECT count(*) FROM internal.search_windows')" 1
echo 'PASS: rolling limit, concurrent boundary, shared roles, address isolation, expiry, cleanup and grants'
