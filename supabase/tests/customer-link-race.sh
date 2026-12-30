#!/bin/bash
# Two at the same moment, for supabase/2026-12-customer-link.sql. THROWAWAY local database only (it writes for good): the one of
# finished-products.test.sql.   MOVE_TEST_DIR=… OLD_PORT=… supabase/tests/customer-link-race.sh
# The first one does its work and stays in its transaction. The second starts, and must stand still (seen in pg_locks, nothing
# depends on time). Then the first commits, and the answer of the second is looked at.
set -euo pipefail
cd "$(dirname "$0")/.."
PSQL="${PGBIN:-/usr/lib/postgresql/16/bin}/psql -h $MOVE_TEST_DIR -p $OLD_PORT -U postgres -d postgres -X -q -A -t"
one() { $PSQL -v ON_ERROR_STOP=1 -c "$1"; }
n=0
eq() { [ "$2" = "$3" ] || { echo "FAIL: $1 — got [$2], want [$3]"; exit 1; }; n=$((n + 1)); }
# race "name" "what the first does" "what the second does" "answer of the second"
race() {
  coproc A { $PSQL 2>&1; }
  local a_in=${A[1]} a_out=${A[0]} pid=$A_PID line
  printf 'begin;\n%s\n\\echo ready\n' "$2" >&"$a_in"
  while read -r line <&"$a_out"; do [ "$line" = ready ] && break; case $line in *ERROR*) echo "FAIL: $1 — $line"; exit 1;; esac; done
  $PSQL -c "$3" > "$out" 2>&1 & local b=$!
  until [ "$(one "select count(*) from pg_locks where not granted")" -gt 0 ]; do kill -0 $b 2>/dev/null || { echo "FAIL: $1 — the second did not wait: $(cat "$out")"; exit 1; }; done
  printf 'commit;\n\\q\n' >&"$a_in"
  wait "$pid" || true; wait $b || true
  eq "$1" "$(sed 's/^ERROR:  //; /^CONTEXT/d; /^PL\//d; /^$/d' "$out" | head -1)" "$4"
}
out=$(mktemp); trap 'rm -f "$out"' EXIT
for f in 2026-12-orders-for-customers 2026-12-order-prices-and-new-customers 2026-12-collect 2026-12-last-bought 2026-12-customer-link; do $PSQL -v ON_ERROR_STOP=1 -f $f.sql >/dev/null 2>&1; done

[ "$(one "select to_regprocedure('public.order_rules_enabled()') is null")" = f ] || one "create function public.order_rules_enabled() returns boolean language sql stable as 'select true'"

STAFF="נכנסו לחשבון הזה עם קישור אישי של לקוח, ולכן אי אפשר לתת לו הרשאות. פתחו לעובד חשבון חדש."
M=eeeeeeee-0000-4000-8000-000000000001 C=eeeeeeee-0000-4000-8000-000000000002 O=eeeeeeee-0000-4000-8000-00000000000
clean() { one "delete from public.orders where user_id = '$C'; delete from auth.users where id in ('$M', '$C'); delete from public.customer_links where rivhit_id in (950, 951); delete from public.customer_link_making;
  delete from public.customers where rivhit_id in (950, 951); delete from public.products where rivhit_id = 99950;" >/dev/null; }
clean
one "insert into auth.users (id, email, encrypted_password) values ('$M', 'race1@t.invalid', 'a'), ('$C', 'race2@t.invalid', 'b');
  insert into public.profiles (id, role) values ('$M', 'customer'), ('$C', 'customer') on conflict (id) do nothing;
  insert into public.customers (rivhit_id, name) values (950, 'א'), (951, 'ב'); insert into public.products (id, name, price, rivhit_id) values ('${O}9', 'כדור', 10, 99950);
  update public.profiles set role = 'manager' where id = '$M'; update public.profiles set rivhit_customer_id = 950 where id = '$C';
  insert into public.customer_links (id, rivhit_id, token_hash) values ('${O}1', 950, 'race1'), ('${O}2', 950, 'race2'), ('${O}3', 951, 'race3'), ('${O}4', 951, 'race4');" >/dev/null
as() { echo "select set_config('request.jwt.claims', '{\"sub\": \"$1\"}', false), set_config('request.jwt.claim.sub', '$1', false) \\g /dev/null"; }
asc() { echo "do \$\$ begin perform set_config('request.jwt.claims', '{\"sub\": \"$1\"}', false), set_config('request.jwt.claim.sub', '$1', false); end \$\$;"; }

race "two first openings: one makes the account" "select public.customer_link_make('${O}3', '${O}5');" "select public.customer_link_make('${O}4', '${O}6')" wait
one "update auth.users set recovery_token = 'fresh' where id = '$C'" >/dev/null
race "cancelled while a sign-in is given out" "select public.customer_link_ready('${O}1', '$C');" "$(asc $M) select public.customer_link_cancel(950)" ok
eq "its token is dead" "$(one "select recovery_token from auth.users where id = '$C'")" ""
one "update public.customer_links set cancelled_at = null where rivhit_id = 950; update auth.users set recovery_token = 'fresh' where id = '$C'" >/dev/null
race "a sign-in is given out while it is cancelled" "$(as $M)
select public.customer_link_cancel(950);" "select public.customer_link_ready('${O}1', '$C')" f
eq "and that token is dead too" "$(one "select recovery_token from auth.users where id = '$C'")" ""
one "update public.customer_links set cancelled_at = null where rivhit_id = 950; select public.customer_link_ready('${O}1', '$C')" >/dev/null
race "he redeems the token while it is cancelled" "update auth.users set recovery_token = '', last_sign_in_at = now() where id = '$C'; insert into auth.sessions (id, user_id) values ('${O}7', '$C');" "$(asc $M) select public.customer_link_cancel(950)" ok
eq "his session is over" "$(one "select count(*) from auth.sessions where user_id = '$C'")" 0
one "update public.customer_links set cancelled_at = null where rivhit_id = 950; update auth.users set recovery_token = 'fresh' where id = '$C'" >/dev/null
race "he becomes a worker while a sign-in is given out" "select public.customer_link_ready('${O}1', '$C');" "insert into public.staff_access (user_id, level) values ('$C', 'viewer') returning level" "$STAFF"
race "he becomes a manager while a sign-in is given out" "select public.customer_link_ready('${O}2', '$C');" "update public.profiles set role = 'manager' where id = '$C' returning role" "$STAFF"
one "delete from public.customer_link_accounts where user_id = '$C'" >/dev/null
race "a sign-in is given out while he becomes a worker" "insert into public.staff_access (user_id, level) values ('$C', 'viewer');" "select public.customer_link_ready('${O}1', '$C')" f
eq "its token is dead" "$(one "select recovery_token from auth.users where id = '$C'")" ""
one "delete from public.staff_access where user_id = '$C'" >/dev/null

line="insert into public.order_items (order_id, product_id, product_name, unit_price, quantity) values"
one "$(asc $C) insert into public.orders (id, user_id) values ('${O}8', '$C'); $line ('${O}8', '${O}9', 'x', 10, 1);" >/dev/null
for950="'{\"card\": null, \"new\": null, \"name\": \"א\"}'"
yes="$(asc $M) select public.order_approve('${O}8', true, 1, 10, $for950)"
race "a line comes in while a manager approves" "$(as $C)
$line ('${O}8', '${O}9', 'x', 10, 1);" "$yes" ORDER_CHANGED
one "delete from public.order_items where id = (select id from public.order_items where order_id = '${O}8' limit 1)" >/dev/null
race "another customer is chosen while a manager approves" "$(as $M)
select public.order_set_customer('${O}8', 951);" "$yes" ORDER_CHANGED
one "update public.orders set rivhit_customer_id = null, customer_name = 'א' where id = '${O}8'" >/dev/null
race "two managers press" "$(as $M)
select public.order_approve('${O}8', true, 1, 10, $for950);" "$yes" ORDER_ANSWERED
one "update public.orders set approval = 'waiting', rivhit_customer_id = null where id = '${O}8'" >/dev/null
race "approved while a line is on its way" "$(as $M)
select public.order_approve('${O}8', true, 1, 10, $for950);" "$(asc $C) $line ('${O}8', '${O}9', 'x', 10, 1)" ORDER_ANSWERED
eq "one line went" "$(one "select count(*) || ' ' || max(approval) from public.order_items i join public.orders o on o.id = i.order_id where o.id = '${O}8'")" "1 approved"

# The way back, out of docs/orders/LINK.md: what waited or was declined does not go by itself, and a new order goes as before.
one "$(asc $C) insert into public.orders (id, user_id) values ('${O}a', '$C'), ('${O}b', '$C'); $line ('${O}a', '${O}9', 'x', 10, 1), ('${O}b', '${O}9', 'x', 10, 1);" >/dev/null
one "$(asc $M) select public.order_approve('${O}b', false, 1, 10)" >/dev/null
back=$(sed -n '/^<!-- back:/,/^```$/p' ../docs/orders/LINK.md | sed '1,2d;$d')
[ -n "$back" ] || { echo "FAIL: no way back in LINK.md"; exit 1; }
{ echo "begin; set local client_min_messages = error;"; cat 2026-12-order-prices-and-new-customers.sql; echo "$back"; echo "commit;"; } | $PSQL -v ON_ERROR_STOP=1 >/dev/null
one "update public.orders set status = 'new', push_next_at = now() - interval '1 second' where id in ('${O}a', '${O}b')" >/dev/null
eq "back: neither goes" "$(one "select count(*) from public.orders_push_due() x where x in ('${O}a', '${O}b')")" 0
one "$(asc $C) insert into public.orders (id, user_id) values ('${O}c', '$C'); $line ('${O}c', '${O}9', 'x', 10, 1);" >/dev/null
one "update public.orders set push_next_at = now() - interval '1 second' where id = '${O}c'" >/dev/null
eq "back: a new one goes without an approval" "$(one "select count(*) from public.orders_push_due() x where x = '${O}c'")" 1
one "update public.order_push_settings set notify_email = 'office@t.invalid'" >/dev/null
eq "back: the job does not start for those that nobody told of" "$(one "select count(*) from public.orders_to_tell() x where x in ('${O}a', '${O}b')")" 0
eq "back: no link is alive" "$(one "select count(*) from public.customer_links where cancelled_at is null")" 0

# Forward again, as the lead runs it: all of it as one statement inside a "do" block, where nothing can commit.
{ echo "set client_min_messages = error; do \$lead\$ begin set local lock_timeout = '3s'; execute \$file\$"; cat 2026-12-customer-link.sql; echo "\$file\$; end \$lead\$;"; } | $PSQL -v ON_ERROR_STOP=1 >/dev/null
one "$(asc $C) insert into public.orders (id, user_id) values ('${O}d', '$C')" >/dev/null
eq "in one block: his order waits again" "$(one "select approval from public.orders where id = '${O}d'")" waiting

# A server where row security holds for postgres: it would end no session, and not say so.
SUPER="${PSQL/-U postgres/-U supabase_admin}"
$SUPER -c "alter role postgres nobypassrls"
trap 'rm -f "$out"; $SUPER -c "alter role postgres bypassrls"' EXIT
eq "it stops there" "$($PSQL -v ON_ERROR_STOP=1 -f 2026-12-customer-link.sql 2>&1 | grep -o 'postgres may not read or end sessions here' || true)" "postgres may not read or end sessions here"
$SUPER -c "alter role postgres bypassrls"
clean
echo "ALL CUSTOMER-LINK RACES PASSED ($n checks)"
