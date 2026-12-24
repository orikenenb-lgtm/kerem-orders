#!/bin/bash
# Tests scripts/move on two local clusters (see clusters.sh), with the
# repo's own schema, about as much data as production has, and everything that
# is easy to copy wrong. Nothing leaves this machine.
#   scripts/move/test/run.sh            all tests, then the clusters are deleted
#   KEEP=1 scripts/move/test/run.sh     leaves them running
#   SHEETS=234 …                        as many photo sheets as production (41 MB)
# Every file is sent as ONE string, as the SQL tool of the main session does.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."
T=scripts/move/test
export MOVE_TEST_DIR=${MOVE_TEST_DIR:-/var/lib/postgresql/move-test} OLD_PORT=${OLD_PORT:-55911} NEW_PORT=${NEW_PORT:-55912}
BIN=${PGBIN:-/usr/lib/postgresql/16/bin}; OLD_REF=mcdchalyzeqjkkgfeznd; NEW_REF=aaaaaaaaaabbbbbbbbbb; KEY=sb_publishable_test-NEW_key
TMP=$(mktemp -d); export PGOPTIONS='-c client_min_messages=warning'
trap '[ -n "${KEEP:-}" ] || bash $T/clusters.sh stop; rm -rf "$TMP"' EXIT

port() { [ "$1" = old ] && echo "$OLD_PORT" || echo "$NEW_PORT"; }
sql()  { "$BIN/psql" -h "$MOVE_TEST_DIR" -p "$(port "$1")" -U postgres -d postgres -X -q -At -v ON_ERROR_STOP=1 -c "$2" 2>&1; }          # as the main session
root() { "$BIN/psql" -h "$MOVE_TEST_DIR" -p "$(port "$1")" -U supabase_admin -d postgres -X -q -At -v ON_ERROR_STOP=1 -c "$2" 2>&1; }    # to break things
n=0; bad=0
ok() { n=$((n+1)); if [ "$2" = "$3" ]; then echo "  ok   $1"; else bad=$((bad+1)); echo "  FAIL $1"; echo "       got:  ${2:0:600}"; echo "       want: ${3:0:300}"; fi; }
has() { n=$((n+1)); if [[ "$2" == *"$3"* ]]; then echo "  ok   $1"; else bad=$((bad+1)); echo "  FAIL $1"; echo "       got:  ${2:0:600}"; echo "       want: …$3…"; fi; }
no_refs() { sed "s/$OLD_REF/REF/g; s/$NEW_REF/REF/g; s/eyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*/KEY/g; s/sb_publishable_[A-Za-z0-9_-]*/KEY/g"; }
# pg_dump and COPY are the judges here, not our own comparison. Only the order of the grants may differ.
schema() { "$BIN/pg_dump" -h "$MOVE_TEST_DIR" -p "$(port "$1")" -U supabase_admin -d postgres -s -N move -N pgsodium -N auth -N storage -N vault -N cron -N net -N extensions \
  | grep -v 'aaa_move_freeze\|^--\|^$\|^\\\|EXTENSION.*intarray' | no_refs > "$TMP/s"; grep -v '^GRANT\|^REVOKE' "$TMP/s"; grep '^GRANT\|^REVOKE' "$TMP/s" | sort; }
data() { local t cols; for t in $(sql old "select replace(tbl, ' ', '~') from move.tables() order by 1"); do t=${t//\~/ }
    cols=$(sql old "select string_agg(quote_ident(col), ',' order by num) from move.columns() where tbl = '$t'")
    # Used-up refresh tokens stay behind, and the others get new numbers.
    [ "$t" != auth.refresh_tokens ] || { cols=${cols#id,}; t="auth.refresh_tokens where not revoked or token in (select parent from auth.refresh_tokens where not revoked)"; }
    echo "== $t"; sql "$1" "copy (select $cols from $t) to stdout" | no_refs | LC_ALL=C sort; done; }
check() { sql "$1" "select string_agg(what || ': ' || coalesce(detail, ''), '; ') filter (where not ok) from move.check()"; }
as_user() { # side, user number, statement
  sql "$1" "begin; select set_config('request.jwt.claims', json_build_object('sub', md5('user$2')::uuid, 'role', 'authenticated')::text, true); set local role authenticated; $3; commit" | tail -n +2; }

clusters() { # photo sheets
  bash $T/clusters.sh stop; bash $T/clusters.sh start 2>&1 | grep -v 'wal_level\|HINT'
  "$BIN/psql" -h "$MOVE_TEST_DIR" -p "$OLD_PORT" -U postgres -d postgres -X -q -f $T/old-side.sql -o /dev/null || exit 1
  "$BIN/psql" -h "$MOVE_TEST_DIR" -p "$OLD_PORT" -U postgres -d postgres -X -q -1 -v sheets="$1" -f $T/old-data.sql -o /dev/null || exit 1; }

echo "== start"; clusters "${SHEETS:-60}"
schema old > "$TMP/before.sql"
echo "   old side: $(sql old "select pg_size_pretty(pg_database_size('postgres'))"), $(wc -l < "$TMP/before.sql") lines of definitions"

echo "== install and connect"
for s in old new new; do ok "move.sql as one string on the $s side" "$(sql $s "$(cat scripts/move/move.sql)")" ""; done
for f in move answers; do echo "insert into extensions.http_answers (path, status, answer) values ('https://raw.githubusercontent.com/%/scripts/move/$f.sql', 200, :'content');" | "$BIN/psql" -h "$MOVE_TEST_DIR" -p "$NEW_PORT" -U postgres -d postgres -X -q -v content="$(cat scripts/move/$f.sql; echo x)"; done
sql new "update extensions.http_answers set answer = left(answer, -1)" >/dev/null      # the shell eats the last newline
ok "or fetched from GitHub by the database itself" "$(sql new "$(node scripts/move/load.mjs --uncommitted move.sql answers.sql)"; sql new "select count(*) from pg_proc where pronamespace = 'move'::regnamespace and proname in ('answers', 'copy_data')")" "2"
sql new "update extensions.http_answers set answer = answer || ' '; drop function move.answers()" >/dev/null
has "but not when one letter is different" "$(sql new "$(node scripts/move/load.mjs --uncommitted move.sql)")" "is not the file that was tested"
has "the calls for the old side pasted into the new project" "$(sql new "select move.setup('old', '$OLD_REF', '$NEW_REF', 'rivhit_api_token')")" "this is not the old side"
has "and the other way round" "$(sql old "select move.setup('new', '$NEW_REF', '$OLD_REF', 'rivhit_api_token')")" "this is not the new side"
has "not as another role than postgres" "$(root old "select move.setup('old', '$OLD_REF', '$NEW_REF', 'rivhit_api_token')")" "must belong to postgres"
has "setup old" "$(sql old "select move.setup('old', '$OLD_REF', '$NEW_REF', 'rivhit_api_token')")" "old side"
has "setup new" "$(sql new "select move.setup('new', '$NEW_REF', '$OLD_REF', 'rivhit_api_token')")" "new side"
has "a password instead of a verifier is refused" "$(sql old "select move.allow_reader('hunter2')")" "not a verifier"
has "no link yet" "$(sql new "select * from move.sides()")" "set_peer"
link() { sql "$2" "select move.allow_reader('$(sql "$1" "select move.new_password()")')" >/dev/null; sql "$1" "select move.set_peer('127.0.0.1', $(port "$2"))" >/dev/null; }      # reader, read
for s in old new; do ok "preflight: everything the move needs is allowed on the $s side" "$(sql $s "select string_agg(what || ': ' || detail, '; ') filter (where not ok), count(*) from move.preflight()")" "|9"; done
link new old
ok "connected" "$(sql new "select there from move.sides() where what = 'ref'")" "$OLD_REF"
PW=$(root new "select password from move.peer"); reader() { PGPASSWORD=$PW "$BIN/psql" "host=127.0.0.1 port=$OLD_PORT user=move_reader dbname=postgres sslmode=require" -X -q -At -c "$1" 2>&1; }
has "the reader cannot read a table" "$(reader "select * from public.orders")" "permission denied"
has "the reader cannot read a password" "$(reader "select * from move.peer")" "permission denied"
has "the reader cannot start anything" "$(reader "select move.drain()")" "permission denied"
has "the reader cannot write" "$(reader "create temp table x (a int)")" "read-only"
has "the reader gets tables on the list only" "$(reader "select * from move.rows('vault.secrets', '{secret}') as x(a text)")" "not on the list"
has "the reader gets no token from a live side" "$(reader "select 1 from move.give_secrets(true)")" "only by a frozen side"
has "without TLS there is no way in" "$(PGPASSWORD=$PW "$BIN/psql" "host=127.0.0.1 port=$OLD_PORT user=move_reader dbname=postgres sslmode=disable" -c 'select 1' 2>&1)" "rejects connection"

echo "== copy the definitions"
ok "nothing that cannot be copied" "$(sql old "select * from move.not_supported()")" ""
"$BIN/psql" -h "$MOVE_TEST_DIR" -p "$OLD_PORT" -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 -f scripts/move/ask.sql > "$TMP/ask" 2>&1; ok "ask.sql: every question gets an answer" "$? $(grep -c 'rows\?)$' "$TMP/ask")" "0 20"
secrets() { root "$1" "select decrypted_secret from vault.decrypted_secrets union select value from public.secret_store where key = 'orient_run_token' union select secret from public.inventory_cron_secret union select password from move.peer"; }
ok "  and no answer holds a secret" "$(secrets old | grep -F -f - "$TMP/ask")" ""
R=$(sql new "select * from move.copy_schema('$KEY')"); ALL=$(sql old "select count(*) from move.ddl()")
ok "all $ALL copied but the extension that new projects do not have" "$(echo "$R" | cut -d'|' -f1)" "definitions copied: $((ALL-1)) of $ALL
extension intarray"
ok "anon may do what he may on the old side, not what a new project gives him" "$(root new "select has_table_privilege('anon', 'public.orders', 'insert'), has_table_privilege('anon', 'public.products', 'select')")" "$(root old "select has_table_privilege('anon', 'public.orders', 'insert'), has_table_privilege('anon', 'public.products', 'select')")"
schema old > "$TMP/o"; schema new > "$TMP/n"; ok "pg_dump writes the same for both sides" "$(diff "$TMP/o" "$TMP/n" | head -20)" ""
triggers() { sql "$1" "select t.tgrelid::regclass, pg_get_triggerdef(t.oid) from pg_trigger t where t.tgrelid in ('auth.users'::regclass, 'storage.objects'::regclass) and not tgisinternal and tgname <> 'aaa_move_freeze' union all select null, p::text from pg_policies p where schemaname = 'storage' order by 2"; }
ok "our trigger and policies on Supabase's own tables too" "$(triggers new)" "$(triggers old)"
has "a second time only on purpose" "$(sql new "select * from move.copy_schema('$KEY')")" "replaces everything"
has "on purpose" "$(sql new "select * from move.copy_schema('$KEY', true)")" "definitions copied: $((ALL-1)) of $ALL"
schema new > "$TMP/n"; ok "and pg_dump agrees again" "$(diff "$TMP/o" "$TMP/n" | head -20)" ""

echo "== copy the data (no trigger may fire: some raise an error, some would write history)"
ok "copied" "$(sql new "select result from move.copy_data() where tbl = '(all)' or result like 'FAILED%'")" "done"
data old > "$TMP/o"; data new > "$TMP/n"; ok "COPY gives the same rows, $(grep -vc '^==' "$TMP/o") of them" "$(diff "$TMP/o" "$TMP/n" | cut -c1-200 | head -10)" ""
ok "a generated column is computed, not copied" "$(sql new "select count(*) from public.quotes where is_reversal")" "$(sql old "select count(*) from public.quotes where is_reversal")"
ok "the next identity number is the same" "$(sql new "select last_value from public.quote_events_id_seq")" "$(sql old "select last_value from public.quote_events_id_seq")"
ok "uploaded photos point at this project" "$(sql new "select count(*) from public.products where picture_link like 'https://$NEW_REF.supabase.co/%'")" "3"
ok "nobody has to choose a new password" "$(sql new "select count(*) from auth.users where encrypted_password = extensions.crypt('password' || regexp_replace(raw_user_meta_data->>'full_name', '\D', '', 'g'), encrypted_password)")" "12"
ok "sessions come along: the living token of each, the one before it, and in the old order" "$(sql new "select count(*), count(*) filter (where not revoked), count(*) filter (where x.token is null or x.id < t.id) from auth.refresh_tokens t left join (select id, token from auth.refresh_tokens) x on x.token = t.parent")" "24|12|24"
ok "a second run copies nothing" "$(sql new "select tbl, result from move.copy_data()")" "(all)|done"
ok "secrets go database to database" "$(sql new "select * from move.take_secrets()")" "sync_trigger_secret|new here"
ok "all cron jobs arrive switched off" "$(sql new "select count(*), count(*) filter (where active) from move.copy_jobs('$KEY')")" "9|0"
"$BIN/psql" -h "$MOVE_TEST_DIR" -p "$NEW_PORT" -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 -c "insert into extensions.http_answers (path, status, answer) values ('%/functions/v1/move-files', 200, '{\"files\": [{\"file\": \"a.jpg\", \"result\": \"the same, 5 bytes\"}]}')"
ok "the photo function is asked for the three files that are missing" "$(sql new "select result from move.copy_files('$KEY'); select jsonb_array_length(body::jsonb->'files') from extensions.http_calls where uri = 'https://$NEW_REF.supabase.co/functions/v1/move-files'")" "the same, 5 bytes
3"
ok "  which works" "$(node $T/move-files.test.mjs 2>&1 | tail -1)" "move-files: all passed"
has "check names what is different" "$(check new)" "definitions: extension intarray (only there); photo files: missing here"
has "a difference is accepted by its name" "$(sql new "select move.accept('extension intarray')")" "extension intarray"
root new "insert into storage.objects (bucket_id, name, metadata) select 'product-photos', product_id || '/1795700000000.jpg', jsonb_build_object('size', 100000 + p.rivhit_id) from public.product_photos f join public.products p on p.id = f.product_id" >/dev/null
ok "check: everything is the same" "$(check new)" ""
ok "no file is missing now" "$(sql new "select * from move.copy_files('$KEY')")" "(all)|here already"

echo "== the same questions, asked as six kinds of people"
for s in old new; do ok "answers.sql on the $s side" "$(sql $s "$(cat scripts/move/answers.sql)")" ""; done
answers() { sql "$1" "select count(*), md5(string_agg(a::text, '' order by a::text collate \"C\")) from move.answers() a"; }
A=$(answers old); ok "${A%%|*} answers are the same" "$(answers new)" "$A"
ok "every question means something, but for the functions that this repo does not have" "$(sql new "select string_agg(distinct asks, ', ' order by asks) from move.answers() where answer ~ '^refused: ' and answer !~ '42501|P0001'")" "everything in one call, everything in one call, for guests, page with prices"
root new "revoke execute on function public.team_list() from authenticated" >/dev/null; [ "$(answers new)" != "$A" ]; ok "a right that got lost shows" "$?" "0"
root new "grant execute on function public.team_list() to authenticated" >/dev/null; ok "and is the same again" "$(answers new)" "$A"

echo "== an interruption in the middle"
sql old "update public.image_sheets set sheet = sheet || 'x'; update public.products set stock_quantity = 0 where rivhit_id < 100; update public.site_settings set value = '3600' where key = 'min_order_total'" >/dev/null
before=$(sql new "select md5(string_agg(sheet, '' order by id)) from public.image_sheets")
has "the time limit hits while a big table is copied" "$(sql new "set statement_timeout = '700ms'; select tbl, result from move.copy_data()")" "statement timeout"
ok "that call left nothing half done" "$(sql new "select md5(string_agg(sheet, '' order by id)) from public.image_sheets; select value from public.site_settings where key = 'min_order_total'")" "$before
3500"
(sleep 0.8; root old "select pg_terminate_backend(pid) from pg_stat_activity where usename = 'move_reader'" >/dev/null) & R=$(sql new "select tbl, result from move.copy_data()"); wait
echo "       (connection cut: $(echo "$R" | tr '\n' ' ' | cut -c1-160))"
ok "the next call finishes" "$(sql new "select result from move.copy_data() where tbl = '(all)'")" "done"
ok "and all is the same" "$(check new)" ""
sql old "update public.image_sheets set sheet = sheet || 'y' where id < 3; update public.products set sort_order = 1 where rivhit_id < 10" >/dev/null
has "a call with no time stops between two tables" "$(sql new "select result from move.copy_data(0)")" "call again: "
ok "and is continued" "$(sql new "select result from move.copy_data() where tbl = '(all)'")" "done"

echo "== a change after the copy must be seen"
catch() { # name, side, statement, what the check must say, undo
  root "$2" "set session_replication_role = replica; $3" >/dev/null; has "$1" "$(check new)" "$4"; [ -z "${5:-}" ] || root "$2" "set session_replication_role = replica; $5" >/dev/null; }
catch "one Hebrew letter on the new side"   new "update public.products set name = replace(name, 'ר', 'ד') where rivhit_id = 7000" "public.products (7574 here, 7574 there)"
ok    "  diff() names the row" "$(sql new "select * from move.diff('public.products')")" "$(sql old "select id from public.products where rivhit_id = 7000")|differs|there"
sql new "select move.copy_data()" >/dev/null
catch "a price written later on the old side" old "update public.products set price = price + 0.01 where rivhit_id = 12" "public.products"
catch "null is not the empty text"           new "update public.orders set note = null where rivhit_doc_id = 7001" "public.orders"
catch "1.50 is not 1.5"                      new "update awkward.\"Every Type\" set n = 1.5 where n = 1.50" 'awkward."Every Type"'
catch "a value deep inside a document"       new "update public.quotes set details = jsonb_set(details, '{items,0,quantity}', '1.51') where number = 5000" "public.quotes"
catch "a missing row"                        new "delete from public.quote_events where id = 17" "public.quote_events (4999 here, 5000 there)"
catch "a row too many"                       new "insert into awkward.no_key values (1, 'same')" "awkward.no_key (4 here, 3 there)"
catch "a changed password"                   new "update auth.users set encrypted_password = 'x' where email like 'user4@%'" "auth.users"
ok    "copy_data() repairs all of them" "$(sql new "select result from move.copy_data() where tbl = '(all)'")" "done"
ok    "check" "$(check new)" ""
catch "a sequence that fell behind"          new "select setval('public.quote_events_id_seq', 5)" "sequences: public.quote_events_id_seq"
catch "a changed function"                   new "create or replace function awkward.twice(p integer) returns integer language sql immutable as 'select p * 3'" "function awkward.twice(integer)" "create or replace function awkward.twice(p integer) returns integer language sql immutable as \$\$ select p * 2 \$\$"
catch "a right too many"                     new "grant select on public.secret_store to anon" "grants on public.secret_store" "revoke select on public.secret_store from anon"
catch "a missing index"                      new "drop index public.products_name_trgm" "index public.products_name_trgm (only there)" "create index products_name_trgm on public.products using gin (name public.gin_trgm_ops)"
catch "row security switched off"            new "alter table public.orders disable row level security" "rls of public.orders" "alter table public.orders enable row level security"
catch "a new column on the old side"         old "alter table public.customers add column later text" "later only there" "alter table public.customers drop column later"
catch "a job that calls the old project"     new "update cron.job set command = replace(command, '$NEW_REF', '$OLD_REF') where jobname = 'orient-scan-15m'" "cron job orient-scan-15m" "update cron.job set command = replace(command, '$OLD_REF', '$NEW_REF') where jobname = 'orient-scan-15m'"
catch "a row that points at nothing"         new "delete from public.profiles where id = md5('user2')::uuid" "public.profiles.profiles_agent_user_id_fkey"
sql new "select move.copy_data()" >/dev/null; ok "all repaired" "$(check new)" ""

echo "== test orders in the rehearsal"
ORDER="insert into public.orders (id, user_id, total, note) values (md5('test-order')::uuid, md5('user3')::uuid, 5000, 'בדיקה')"
has "the new side is closed" "$(as_user new 3 "$ORDER")" "האתר עובר לשרת מהיר יותר"
ok "open for tests" "$(sql new "select move.tests(true)"; as_user new 3 "$ORDER")" "open for tests"
has "no copy into an open side" "$(sql new "select move.copy_data()")" "accepts writes"
ok "closed, and the next copy takes the test order away" "$(sql new "select move.tests(false)"; sql new "select tbl, result from move.copy_data()"; check new)" "closed
public.orders|copied
(all)|done"

echo "== the probe (real web requests on a hosted project; here the answers come from a list)"
ok "probe.sql as one string" "$(sql new "$(cat scripts/move/probe.sql)")" ""
"$BIN/psql" -h "$MOVE_TEST_DIR" -p "$NEW_PORT" -U supabase_admin -d postgres -X -q -c "alter table auth.users disable trigger on_new_user"      # it only raises an error, to show that a copy sets off no trigger
has "first a test customer" "$(sql new "select * from move.probe('$KEY')")" "move.probe_user(true)"
ok "he is made" "$(sql new "select move.probe_user(true); select frozen from move.side; select count(*) from auth.users")" "the test customer is there
t
13"
sql new "$(cat $T/web-answers.sql)" >/dev/null
probe() { sql new "select count(*), string_agg(what || ' -> ' || answer, '; ') filter (where not ok) from move.probe('$KEY', '$KEY')"; }
ok "every request gets the right answer" "$(probe)" "22|"
ok "the site's key and the secrets are in the requests" "$(sql new "select count(*) from extensions.http_calls where head like '%$KEY%' or head like '%' || public._get_inventory_cron_secret() || '%' or head like '%' || (select value from public.secret_store where key = 'orient_run_token') || '%' or head like '%JWT-OF-THE-CUSTOMER%'")" "24"
ok "and in no answer" "$(sql new "select * from move.probe('$KEY', '$KEY')" | grep -c -F -e JWT- -f <(secrets new))" "0"
sql new "update extensions.http_answers set status = 401, answer = 'Invalid JWT' where path = '%/quotes' and head like '%JWT-OF%'; delete from extensions.http_answers where path = '%/rivhit-express'" >/dev/null
has "a gateway that turns signed-in people away is seen" "$(probe)" "quotes, for a customer -> 401 Invalid JWT"; has "a function that was forgotten too" "$(probe)" "quick sign-up without the captcha is refused -> 0 Failed to connect"
root new "alter table auth.users enable trigger on_new_user" >/dev/null
has "an order goes through all the rules" "$(sql new "select move.probe_order()")" 'ok: refused with "price mismatch'
root new "set session_replication_role = replica; update public.site_settings set value = 'off' where key = 'enforce_order_rules'" >/dev/null
has "rules that are off are seen" "$(sql new "select move.probe_order()")" "NOT OK: a wrong price was accepted"
root new "set session_replication_role = replica; update public.site_settings set value = 'on' where key = 'enforce_order_rules'" >/dev/null
ok "nothing is left of these orders" "$(sql new "select count(*) from public.orders where note like 'move.%'; select frozen from move.side")" "0
t"
sql new "update extensions.http_answers set status = 400, answer = 'refresh_token_not_found' where answer like '%NUMBER-TWO%'" >/dev/null; has "copied sessions that do not work are seen" "$(probe)" "a copied session goes on -> 400"
ok "the test customer goes, and all is the same as before" "$(sql new "select move.probe_user(false)"; check new)" "the test customer is gone"

echo "== freeze"
root old "revoke select on net.http_request_queue from postgres" >/dev/null; has "a queue that we may not look at is not called empty" "$(sql old "select * from move.busy()")" "may not look: net.http_request_queue"; root old "grant select on net.http_request_queue to postgres" >/dev/null
ok "a side that was never live lets the test customer in" "$(sql new "insert into auth.sessions (id, user_id) values (md5('s-try')::uuid, md5('user3')::uuid); delete from auth.sessions where id = md5('s-try')::uuid; select frozen from move.side")" "t"
ok "every table of the old side is guarded" "$(sql old "select * from move.guard()")" ""
has "not before the drain" "$(sql old "select move.freeze()")" "first: select move.drain()"
root old "update public.quote_corrections set status = 'sending', claim_token = gen_random_uuid(), claimed_at = now() where status = 'approved'" >/dev/null
has "not while a quote is on its way" "$(sql old "select move.drain()")" "quote on its way to Rivhit (1)"
root old "update public.quote_corrections set status = 'approved', claim_token = null, claimed_at = null where status = 'sending'" >/dev/null
has "drained" "$(sql old "select move.drain()")" "drained"
ok "people still work" "$(as_user old 3 "insert into public.orders (id, user_id, total) values (md5('late')::uuid, md5('user3')::uuid, 1)")" ""
has "an edge function gets time to finish" "$(sql old "select move.freeze()")" "seconds more"
has "a new order must reach Rivhit first" "$(sql old "select move.freeze(p_wait => '0')")" "order that is not in Rivhit yet (1)"
root old "update public.orders set rivhit_doc_id = 9000 where id = md5('late')::uuid" >/dev/null
# a write that began before the freeze: freeze() waits for it; one that begins meanwhile is refused
(as_user old 4 "insert into public.orders (id, user_id, total, created_at) values (md5('running')::uuid, md5('user4')::uuid, 2, now() - interval '1 hour'); select pg_sleep(2)" > "$TMP/w1") &
sleep 0.5; (sleep 0.7; as_user old 5 "insert into public.orders (id, user_id, total) values (md5('too late')::uuid, md5('user5')::uuid, 3)" > "$TMP/w2") &
t0=$(date +%s%N); R=$(sql old "select move.freeze(p_wait => '0')"); t1=$(( ($(date +%s%N) - t0) / 1000000 )); wait
has "frozen, after waiting $t1 ms for a running write" "$R" "FROZEN"
[ $t1 -gt 1000 ]; ok "  it did wait" "$?" "0"
ok "  the running write is in" "$(sql old "select count(*) from public.orders where id = md5('running')::uuid")" "1"
has "  the one that came meanwhile is refused" "$(cat "$TMP/w2")" "שום דבר לא נשמר"

echo "== nothing gets into the frozen side"
code() { "$BIN/psql" -h "$MOVE_TEST_DIR" -p "$OLD_PORT" -U postgres -d postgres -X -q -At -v VERBOSITY=verbose -c "$1" 2>&1 | grep -o 'PT503' | head -1; }
ok "service role (an edge function)" "$(code "set role service_role; update public.products set stock_quantity = 1 where rivhit_id = 1")" "PT503"
ok "a function that runs as the owner" "$(code "begin; select set_config('request.jwt.claims', json_build_object('sub', md5('user1')::uuid)::text, true); set local role authenticated; select public.set_product_hidden(md5('p1')::uuid, true); commit")" "PT503"
ok "a cron job" "$(code "select public.quotes_cron_tick('nightly')")" "PT503"
ok "truncate" "$(code "truncate public.news")" "PT503"
ok "a new customer" "$(code "insert into auth.users (id, email) values (gen_random_uuid(), 'x@y.z')")" "PT503"
ok "a new password" "$(code "update auth.users set encrypted_password = 'x' where email like 'user3@%'")" "PT503"
ok "signing in: his session would be unknown to the other side" "$(code "insert into auth.sessions (id, user_id) values (gen_random_uuid(), md5('user3')::uuid)")" "PT503"
ok "renewing a session: the same" "$(code "insert into auth.refresh_tokens (token, user_id, revoked, session_id) select 'too-late', user_id, false, id from auth.sessions limit 1")" "PT503"
ok "signing out works, and the last copy knows it" "$(code "delete from auth.sessions where user_id = md5('user9')::uuid")" ""
ok "reading still works" "$(as_user old 3 "select count(*) > 0 from public.search_products('רובוט')")" "t"
ok "no function here can reach Rivhit" "$(sql old "select public._get_rivhit_token() is null")" "t"

echo "== the new side takes over"
has "not without the last changes" "$(sql new "select * from move.go_live()")" "the other side has newer data"
ok "the last copy" "$(sql new "select result from move.copy_data() where tbl = '(all)'")" "done"
has "not without a check" "$(sql new "select * from move.go_live()")" "move.check()"
root new "select setval('public.quote_events_id_seq', 5)" >/dev/null; check new >/dev/null
has "not after a failed check" "$(sql new "select * from move.go_live()")" "every line ok"
sql new "select move.copy_data()" >/dev/null; ok "a clean check" "$(check new)" ""
root old "update cron.job set active = true where jobname = 'quotes-send-2m'" >/dev/null
has "TWO SCHEDULERS: refused while one job of the old side is on" "$(sql new "select * from move.go_live()")" "still has 1 cron jobs on"
root old "update cron.job set active = false" >/dev/null; root old "update vault.secrets set name = 'rivhit_api_token' where name like 'rivhit%'" >/dev/null
has "TWO SENDERS: refused while the old side has the token" "$(sql new "select * from move.go_live()")" "still has the Rivhit token"
root old "update vault.secrets set name = 'rivhit_api_token (moved)' where name like 'rivhit%'" >/dev/null
sides() { sql "$1" "select string_agg(what || '=' || here || '/' || there, ', ') from move.sides() where what in ('accepts writes', 'cron jobs on', 'has the Rivhit token', 'quotes sending on')"; }
sql new "select * from move.go_live()" >/dev/null
ok "live: one side writes, one runs jobs, one has the token" "$(sides new)" "accepts writes=true/false, cron jobs on=6/0, has the Rivhit token=true/false, quotes sending on=false/false"
ok "and everybody is still signed in, but for the one who signed out" "$(sql new "select count(*), count(*) filter (where user_id = md5('user9')::uuid) from auth.sessions")" "11|0"
ok "the two jobs that send wait" "$(sql new "select string_agg(jobname, ', ' order by jobname) from cron.job where not active")" "inventory-server-sync, quotes-send-2m, rivhit-audit-prune"
has "resume sending" "$(sql new "select move.resume_sending()")" "jobs on: 8. Quotes sending: t"
ok "a job that was off stays off" "$(sql new "select active from cron.job where jobname = 'rivhit-audit-prune'")" "f"
link old new
has "the old side cannot start as well" "$(sql old "select * from move.go_live()")" "the other side still accepts writes"
has "nor by claiming that the new one is dead" "$(sql old "select * from move.go_live(true)")" "it is not dead"
has "a live side is never overwritten" "$(sql new "select move.copy_data()")" "accepts writes"
has "nor emptied" "$(sql new "select * from move.copy_schema('$KEY', true)")" "accepts writes"

echo "== work on the new side, then the way back"
ok "an order as a customer" "$(as_user new 3 "insert into public.orders (id, user_id, total, note) values (md5('after')::uuid, md5('user3')::uuid, 5000, 'אחרי המעבר'); insert into public.order_items (order_id, product_id, product_name, unit_price, quantity) values (md5('after')::uuid, md5('p10')::uuid, 'בובה', 10, 500); select total from public.orders where id = md5('after')::uuid")" "5000"
ok "a price from the manager" "$(as_user new 1 "select public.set_price_override(md5('p20')::uuid, 7.77)")" "1"
sql new "insert into auth.users (id, email, encrypted_password) values (md5('newcomer')::uuid, 'newcomer@example.com', 'hash')" >/dev/null 2>&1 || true
root new "set session_replication_role = replica; insert into auth.users (id, email, encrypted_password) values (md5('newcomer')::uuid, 'newcomer@example.com', 'hash') on conflict do nothing; update public.orders set rivhit_doc_id = 9100 where id = md5('after')::uuid" >/dev/null
ok "somebody signs in on the new side" "$(sql new "insert into auth.sessions (id, user_id, aal) values (md5('s-new')::uuid, md5('user9')::uuid, 'aal1'); insert into auth.refresh_tokens (token, user_id, revoked, session_id) values ('born-there', md5('user9')::uuid::text, false, md5('s-new')::uuid)")" ""
has "drain" "$(sql new "select move.drain()")" "drained"; has "freeze" "$(sql new "select move.freeze(p_wait => '0')")" "FROZEN"
ok "copy back" "$(sql old "select result from move.copy_data() where tbl = '(all)'")" "done"
ok "check" "$(check old)" ""
data old > "$TMP/o"; data new > "$TMP/n"; ok "COPY gives the same rows" "$(diff "$TMP/o" "$TMP/n" | cut -c1-200 | head -10)" ""
sql old "select * from move.go_live()" >/dev/null; has "resume sending" "$(sql old "select move.resume_sending()")" "jobs on: 8. Quotes sending: t"
ok "one live side" "$(sides old)" "accepts writes=true/false, cron jobs on=8/0, has the Rivhit token=true/false, quotes sending on=true/false"
ok "the order, its Rivhit number, the price and the new customer came back" "$(sql old "select rivhit_doc_id from public.orders where id = md5('after')::uuid; select price from public.price_overrides where product_id = md5('p20')::uuid; select count(*) from auth.users where email = 'newcomer@example.com'; select count(*) from public.products where picture_link like 'https://$OLD_REF%'")" "9100
7.77
1
3"
ok "he is signed in on the old side too, and tokens there still get a new number" "$(sql old "insert into auth.refresh_tokens (token, user_id, revoked, parent, session_id) select 'next', user_id, false, token, session_id from auth.refresh_tokens where token = 'born-there'; select a.id < b.id from auth.refresh_tokens a, auth.refresh_tokens b where a.token = 'born-there' and b.token = 'next'")" "t"
ok "and the definitions are as on the first day" "$(schema old | diff "$TMP/before.sql" - | head -20)" ""

echo "== there again, and the emergency"
sql old "select move.drain()" >/dev/null; sql old "select move.freeze(p_wait => '0')" >/dev/null
root old "drop policy orders_select on public.orders" >/dev/null
has "take_over() does not start after a bad check" "$(sql new "select what from move.take_over() where what like '%LIVE%'")" "NOT LIVE"
ok "  and nothing was started" "$(sql new "select frozen, move.has_token() from move.side; select count(*) from cron.job where active")" "t|f
0"
root old "set role postgres; $(sql new "select sql from move.ddl() where name = 'policy orders_select on public.orders'")" >/dev/null
ok "take_over(): the last copy, the check and the start in one call" "$(sql new "select what from move.take_over() where what like '%LIVE%'")" "LIVE"
ok "live on the new side again" "$(sides new)" "accepts writes=true/false, cron jobs on=6/0, has the Rivhit token=true/false, quotes sending on=false/false"
SECRETS=$(for s in old new; do secrets $s; done | sort -u)
leaks() { local v; for v in $SECRETS; do for s in old new; do grep -c -F -- "$v" "$MOVE_TEST_DIR/$s/log" | grep -v '^0$'; root $s "select left(query, 80) from extensions.pg_stat_statements where position('$v' in query) > 0 and query !~ 'pg_stat_statements'"; done; done; }
ok "$(echo "$SECRETS" | wc -l) secrets: in no log and in no statement statistics" "$(leaks)" ""
runuser -u postgres -- "$BIN/pg_ctl" -D "$MOVE_TEST_DIR/new/data" -m immediate stop >/dev/null
has "the new project is gone: the old one starts alone" "$(sql old "select * from move.go_live(true)")" "look up every approved count and correction in Rivhit"
ok "and does not send by itself" "$(sql old "select count(*) from cron.job where active and jobname in ('quotes-send-2m', 'inventory-server-sync'); select move.quotes_sending(), move.has_token()")" "0
f|t"

echo "== remove"
echo "insert into extensions.http_answers (path, status, answer) values ('https://raw.githubusercontent.com/%/scripts/move/remove.sql', 200, left(:'content', -1));" | "$BIN/psql" -h "$MOVE_TEST_DIR" -p "$OLD_PORT" -U postgres -d postgres -X -q -v content="$(cat scripts/move/remove.sql; echo x)"
ok "removed" "$(sql old "$(node scripts/move/load.mjs --uncommitted remove.sql)")" ""
ok "no trace left" "$(root old "select count(*) from pg_namespace where nspname = 'move' union all select count(*) from pg_roles where rolname = 'move_reader' union all select count(*) from pg_trigger where tgname = 'aaa_move_freeze'" | sort -u)" "0"
ok "the definitions are as on the first day" "$(schema old | diff "$TMP/before.sql" - | head -20)" ""

echo "== the runbook, word for word"
clusters 3; for s in old new; do sql $s "$(cat scripts/move/move.sql)"; sql $s "$(cat scripts/move/answers.sql)"; done; sql new "$(cat scripts/move/probe.sql)"
root old "drop trigger on_new_user on auth.users" >/dev/null      # production has none
ok "every call in docs/performance/MOVE-TO-FRANKFURT.md works, there and back" "$(BIN=$BIN OLD_PORT=$OLD_PORT NEW_PORT=$NEW_PORT node $T/runbook.mjs 2>&1 | tail -12 | sed 's/all [0-9]* calls/all calls/')" "runbook: all calls work"

echo; echo "$((n-bad)) of $n passed"; [ $bad = 0 ]
