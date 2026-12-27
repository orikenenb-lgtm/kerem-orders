-- Tests for supabase/2026-12-collect.sql. THROWAWAY local database only, made as finished-products.test.sql says:
--   psql -h $MOVE_TEST_DIR -p $OLD_PORT -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 -f supabase/tests/collect.test.sql
-- Everything is rolled back. The first failure stops the run; success ends with ALL COLLECT TESTS PASSED.
\set ON_ERROR_STOP 1
set client_min_messages = warning;
\o /dev/null
begin;
create temp sequence passed;
create function pg_temp.eq(p_name text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception 'FAIL: % — got [%], want [%]', p_name, p_got, p_want; end if;
  perform nextval('passed');
end $$;
-- 1 manager, 6 customer
create function pg_temp.who(n integer) returns uuid language sql immutable as $$ select ('cccccccc-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.run(p_who integer, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claims', case p_who when 0 then '' else json_build_object('sub', pg_temp.who(p_who))::text end, true);
  perform set_config('request.jwt.claim.sub', case p_who when 0 then '' else pg_temp.who(p_who)::text end, true);
  perform set_config('role', case p_who when 0 then 'anon' else 'authenticated' end, true);
  begin execute p_sql into v; exception when others then v := sqlerrm; end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return v;
end $$;
\ir ../2026-12-collect.sql
\ir ../2026-12-collect.sql

insert into auth.users (id, email) select pg_temp.who(n), 'c' || n || '@t.invalid' from unnest(array[1, 6]) n;
insert into public.profiles (id, email, role) select pg_temp.who(n), 'c' || n || '@t.invalid', 'customer' from unnest(array[1, 6]) n on conflict (id) do nothing;
update public.profiles set role = 'manager' where id = pg_temp.who(1);
insert into public.customers (rivhit_id, name, city, phone, is_active) values (900, 'חנות א', 'חיפה', '050-0000900', true), (901, 'חנות ב', 'עכו', '', true), (902, 'חנות ג', 'עכו', '', true), (950, 'ספק', '', '', true);
insert into public.products (name, price, rivhit_id, is_active, picture_link) values ('כדור באתר', 10, 99001, true, 'x');
create function pg_temp.m(p text) returns text language sql as $$ select pg_temp.run(1, 'select ' || p) $$;
create function pg_temp.day(n integer) returns date language sql as $$ select (now() at time zone 'Asia/Jerusalem')::date + n $$;
create function pg_temp.month(n integer) returns date language sql as $$ select (date_trunc('month', pg_temp.day(0)::timestamp) + n * interval '1 month')::date $$;
-- an open document
create function pg_temp.o(p_type integer, n integer, c integer, p_due integer, p_total numeric, p_paid numeric default 0, p_receipt boolean default false) returns jsonb language sql as $$
  select jsonb_build_object('type', p_type, 'number', n, 'receipt', p_receipt, 'customer', c, 'name', 'שם ברווחית', 'issued', pg_temp.day(-40), 'due', pg_temp.day(p_due), 'total', p_total, 'paid', p_paid, 'balance', p_total - p_paid) $$;
create function pg_temp.d(p_type integer, n integer, c integer, p_date date, p_amount numeric, p_cancelled boolean default false) returns jsonb language sql as $$
  select jsonb_build_object('type', p_type, 'number', n, 'customer', c, 'name', 'שם ברווחית', 'date', p_date, 'amount', p_amount, 'cancelled', p_cancelled) $$;
create function pg_temp.l(n integer, p_item integer, p_qty numeric, p_price numeric) returns jsonb language sql as $$
  select jsonb_build_object('line', n, 'item', p_item, 'sku', 'S' || p_item, 'name', 'מוצר ' || p_item, 'quantity', p_qty, 'price', p_price, 'total', p_qty * p_price) $$;

-- who may do what
select pg_temp.eq('no table is open', (select string_agg(c.relname || r, ',') from pg_class c, unnest(array['anon', 'authenticated']) r where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'collect\_%' and has_table_privilege(r, c.oid, 'select, insert, update, delete')), null);
select pg_temp.eq('row security', (select count(*)::text from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'collect\_%' and not c.relrowsecurity), '0');
select pg_temp.eq('a guest runs nothing', (select string_agg(p.proname, ',') from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname ~ '^_?collect_' and has_function_privilege('anon', p.oid, 'execute')), null);
select pg_temp.eq('signed in: the five that read', (select string_agg(p.proname, ',' order by p.proname) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname ~ '^_?collect_' and has_function_privilege('authenticated', p.oid, 'execute')), 'collect_customer,collect_debts,collect_document,collect_open_docs,collect_reports');
select pg_temp.eq('customer: ' || f, pg_temp.run(6, 'select ' || f || '::text'), 'COLLECT_FORBIDDEN')
  from unnest(array['public.collect_debts()', 'public.collect_open_docs(900)', 'public.collect_customer(900)', 'public.collect_document(1, 1)', 'public.collect_reports(current_date, current_date)']) f;

-- before the first reading: unknown, and not 0
select pg_temp.eq('off', public.collect_work()->>'enabled', 'false');
select pg_temp.eq('the job asks nobody', public.collect_cron_tick()::text, '0');
select pg_temp.eq('total unknown', pg_temp.m('coalesce(public.collect_debts()->>''total'', ''null'')'), 'null');
select pg_temp.eq('customers unknown', pg_temp.m('jsonb_typeof(public.collect_debts()->''customers'')'), 'null');
select pg_temp.eq('his debt unknown', pg_temp.m('coalesce(public.collect_customer(900)->>''debt'', ''null'')'), 'null');
select pg_temp.eq('sales unknown', pg_temp.m('coalesce(public.collect_reports(current_date - 40, current_date)->>''total'', ''null'')'), 'null');
select pg_temp.eq('nobody by that number', pg_temp.m('coalesce(public.collect_customer(12345)::text, ''null'')'), 'null');

-- types
select pg_temp.eq('no types is no answer', public.collect_store_types('[]'), 'EMPTY');
select pg_temp.eq('types', public.collect_store_types('[{"type":1,"name":"חשבונית מס","accounting":true},{"type":2,"name":"חשבונית מס קבלה","accounting":true},{"type":3,"name":"חשבונית זיכוי","accounting":true},{"type":6,"name":"הצעת מחיר","accounting":false}]'), 'ok');
select pg_temp.eq('roles', (select string_agg(role, ',' order by doc_type) from public.collect_types), 'sale,sale,credit,other');

-- debts
select pg_temp.eq('unknown type', public.collect_store_open(jsonb_build_array(pg_temp.o(44, 1, 900, -5, 100))), 'UNKNOWN_TYPE');
select pg_temp.eq('types are asked again', public.collect_work()->>'types', 'true');
select pg_temp.eq('nobody owes: not believed', public.collect_store_open('[]'), 'HELD');
select pg_temp.eq('still unknown', pg_temp.m('coalesce(public.collect_debts()->>''total'', ''null'')'), 'null');
select pg_temp.eq('debts', public.collect_store_open((select jsonb_agg(x) from (
  select pg_temp.o(1, 1, 900, -30, 1000, 400) x union all select pg_temp.o(1, 2, 900, 20, 500) union all select pg_temp.o(3, 3, 900, -3, 100) union all select pg_temp.o(6, 4, 900, -3, 9999)
  union all select pg_temp.o(1, 5, 901, 10, 3000) union all select pg_temp.o(1, 6, 902, -10, 200) union all select pg_temp.o(7, 7, 902, 0, 500, 0, true)
  union all select pg_temp.o(1, 100 + g, 903, 5, 10) from generate_series(1, 10) g) y)), 'ok');
-- 900: 600 late + 500 not yet - 100 credit (written as +100). 902 has more to his credit than he owes.
select pg_temp.eq('highest first', pg_temp.m('(select string_agg((c->>''customer_id'') || '':'' || (c->>''debt''), '','') from jsonb_array_elements(public.collect_debts()->''customers'') c)'), '901:3000.00,900:1000.00,903:100.00');
select pg_temp.eq('total', pg_temp.m('public.collect_debts()->>''total'''), '4100.00');
select pg_temp.eq('late: the credit comes off the oldest', pg_temp.m('public.collect_debts()->>''late'''), '500.00');
select pg_temp.eq('late for', pg_temp.m('public.collect_debts()->''customers''->1->>''late_days'''), '30');
select pg_temp.eq('not late', pg_temp.m('coalesce(public.collect_debts()->''customers''->0->>''late_days'', ''-'')'), '-');
select pg_temp.eq('in credit', pg_temp.m('public.collect_debts()->>''in_credit'''), '{"sum": 300.00, "count": 1}');
select pg_temp.eq('name of the card', pg_temp.m('public.collect_debts()->''customers''->1->>''name'''), 'חנות א');
select pg_temp.eq('no card: the name in Rivhit', pg_temp.m('public.collect_debts()->''customers''->2->>''name'''), 'שם ברווחית');
select pg_temp.eq('his open ones, a quote is none', pg_temp.m('(select string_agg((c->>''number'') || '':'' || (c->>''balance''), '','') from jsonb_array_elements(public.collect_open_docs(900)) c)'), '1:600.00,3:-100.00,2:500.00');
select pg_temp.eq('fault', public.collect_fail('debts', 'HTTP:504')::text, null);
select pg_temp.eq('a fault takes nothing', pg_temp.m('(public.collect_debts()->>''total'') || '' '' || (public.collect_debts()->''state''->''parts''->''debts''->>''error'')'), '4100.00 HTTP:504');
select pg_temp.eq('suddenly much less', public.collect_store_open(jsonb_build_array(pg_temp.o(1, 5, 901, 10, 3000))), 'HELD');
select pg_temp.eq('the old numbers stay', pg_temp.m('public.collect_debts()->>''total'''), '4100.00');
select pg_temp.eq('what was held', pg_temp.m('(public.collect_debts()->''state''->''parts''->''debts''->''held'') - ''at'''), '{"sum": 3000, "count": 1, "before_sum": 3800.00, "before_count": 16}');
select pg_temp.eq('yes to other numbers is no yes', public.collect_store_open(jsonb_build_array(pg_temp.o(1, 5, 901, 10, 30)), true), 'HELD');
select pg_temp.eq('yes', public.collect_store_open(jsonb_build_array(pg_temp.o(1, 5, 901, 10, 30)), true), 'ok');
select pg_temp.eq('now', pg_temp.m('(public.collect_debts()->>''total'') || coalesce(public.collect_debts()->''state''->''parts''->''debts''->>''held'', '' -'')'), '30.00 -');
select pg_temp.eq('a supplier', public.collect_store_open(jsonb_build_array(pg_temp.o(1, 5, 901, 10, 30), pg_temp.o(1, 8, 950, 10, 7000))), 'ok');
select pg_temp.eq('balances', public.collect_store_balances('[{"customer":901,"balance":25,"kind":1},{"customer":950,"balance":7000,"kind":20},{"customer":900,"balance":0,"kind":1}]'), 'ok');
select pg_temp.eq('is not among those who owe us', pg_temp.m('(public.collect_debts()->>''total'') || '' '' || (public.collect_debts()->''customers''->0->>''card_balance'')'), '30.00 25.00');
select pg_temp.eq('half of the cards', public.collect_store_balances('[{"customer":901,"balance":0,"kind":1}]'), 'SHRANK');
select pg_temp.eq('kept', (select count(*)::text from public.collect_balances), '3');

-- purchases
select pg_temp.eq('unknown type', public.collect_store_docs(pg_temp.month(0), jsonb_build_array(pg_temp.d(44, 1, 900, pg_temp.month(0), 5))), 'UNKNOWN_TYPE');
select pg_temp.eq('last month', public.collect_store_docs(pg_temp.month(-1), jsonb_build_array(pg_temp.d(1, 11, 900, pg_temp.month(-1), 100), pg_temp.d(1, 12, 900, pg_temp.month(-1) + 1, 70, true), pg_temp.d(1, 13, 900, pg_temp.month(-1) + 1, -70), pg_temp.d(6, 14, 900, pg_temp.month(-1), 999))), 'ok');
select pg_temp.eq('an old month says nothing about today', (select coalesce(ok_at::text, '-') from public.collect_state where part = 'docs'), '-');
select pg_temp.eq('this month', public.collect_store_docs(pg_temp.month(0), jsonb_build_array(pg_temp.d(2, 21, 900, pg_temp.month(0), 60), pg_temp.d(3, 22, 900, pg_temp.month(0), 10), pg_temp.d(1, 23, 901, pg_temp.month(0), 40))), 'ok');
select pg_temp.eq('today', (select (ok_at is not null)::text from public.collect_state where part = 'docs'), 'true');
select pg_temp.eq('waiting for lines, no quote', (select string_agg(doc_number::text, ',') from public.collect_docs_wait(10)), '23,21,22,13,12,11');
select pg_temp.eq('lines', public.collect_store_lines(1, 11, jsonb_build_array(pg_temp.l(1, 99001, 10, 9), pg_temp.l(2, 5, 1, 10))) || public.collect_store_lines(2, 21, jsonb_build_array(pg_temp.l(1, 99001, 5, 12), pg_temp.l(2, 0, 1, 0))) || public.collect_store_lines(3, 22, jsonb_build_array(pg_temp.l(1, 99001, 1, 10)))
  || public.collect_store_lines(1, 12, jsonb_build_array(pg_temp.l(1, 77, 7, 10))) || public.collect_store_lines(1, 13, jsonb_build_array(pg_temp.l(1, 77, -7, 10))), 'okokokokok');
select pg_temp.eq('failed lines', public.collect_store_lines(1, 23, null, 'REFUSED:-5'), 'failed');
select pg_temp.eq('waits an hour', (select count(*)::text from public.collect_docs_wait(10)), '0');
update public.collect_docs set lines_tried = now() - interval '2 hours' where doc_number = 23;
select pg_temp.eq('and is asked again', (select count(*)::text from public.collect_docs_wait(10)), '1');
select pg_temp.eq('newest first, with signs', pg_temp.m('(select string_agg((c->>''number'') || '':'' || (c->>''amount''), '','') from jsonb_array_elements(public.collect_customer(900)->''purchases'') c)'), '22:-10.00,21:60.00,13:-70.00,12:70.00,11:100.00');
select pg_temp.eq('last price of each, not the cancelled one', pg_temp.m('(select string_agg((c->>''item'') || '':'' || (c->>''price'') || ''x'' || (c->>''units'') || (c->>''on_site''), '','' order by c->>''item'') from jsonb_array_elements(public.collect_customer(900)->''products'') c)'), '5:10.00x1.000false,99001:12.00x15.000true');
select pg_temp.eq('one purchase', pg_temp.m('jsonb_array_length(public.collect_document(1, 11))'), '2');
select pg_temp.eq('not read yet', pg_temp.m('coalesce(public.collect_document(1, 23)::text, ''null'')'), 'null');
select pg_temp.eq('an empty month takes nothing', public.collect_store_docs(pg_temp.month(-1), '[]'), 'SHRANK');
select pg_temp.eq('fewer than before: the others stay', public.collect_store_docs(pg_temp.month(-1), jsonb_build_array(pg_temp.d(1, 11, 900, pg_temp.month(-1), 100))), 'ok');
select pg_temp.eq('all six', (select count(*)::text from public.collect_docs), '6');
select pg_temp.eq('another sum: lines again', public.collect_store_docs(pg_temp.month(0), jsonb_build_array(pg_temp.d(2, 21, 900, pg_temp.month(0), 61))), 'ok');
select pg_temp.eq('until then the old ones', (select lines_at is null from public.collect_docs where doc_number = 21) || ' ' || (select count(*) from public.collect_lines where doc_number = 21), 'true 2');

-- reports
create temp table r as select pg_temp.m(format('public.collect_reports(%L, %L)', pg_temp.month(-2), pg_temp.day(0)))::jsonb j;
select pg_temp.eq('months, and one that was not read', (select string_agg(coalesce(x->>'amount', '?') || '/' || coalesce(x->>'docs', '?'), ' ') from r, jsonb_array_elements(j->'months') x), '?/? 100.00/1 91.00/2');
select pg_temp.eq('total', (select j->>'total' from r), '191.00');
select pg_temp.eq('best customers', (select string_agg((x->>'id') || ':' || (x->>'amount'), ',') from r, jsonb_array_elements(j->'customers') x), '900:151.00,901:40.00');
select pg_temp.eq('best products: credits off, the cancelled one is out', (select string_agg((x->>'item') || ':' || (x->>'units') || ':' || (x->>'amount'), ',') from r, jsonb_array_elements(j->'products') x), '99001:14.000:140.00,5:1.000:10.00');
select pg_temp.eq('missing', (select j->>'missing_lines' from r), '2');
select pg_temp.eq('wrong way round', pg_temp.m('public.collect_reports(current_date, current_date - 1)'), 'COLLECT_BAD_INPUT');
select pg_temp.eq('no yearly report', (select jsonb_typeof(j->'pnl') from r), 'null');
select pg_temp.eq('yearly report', public.collect_store_pnl(2026, '[{"account":1,"name":"a","code":1,"group":"הכנסות","balance":100},{"account":2,"name":"b","code":1,"group":"הכנסות","balance":5},{"account":3,"name":"c","code":2,"group":"הוצאות","balance":-7}]') || public.collect_store_pnl(2026, '[]'), 'okEMPTY');
select pg_temp.eq('by group', pg_temp.m('(select string_agg((g->>''name'') || (g->>''balance''), '','') from jsonb_array_elements(public.collect_reports(current_date, current_date)->''pnl''->0->''groups'') g)'), 'הכנסות105.00,הוצאות-7.00');

-- receipts, quotes and orders that are no invoice
select pg_temp.eq('receipts', public.collect_store_receipts(pg_temp.month(0), jsonb_build_array(pg_temp.d(1, 31, 900, pg_temp.month(0), 50), pg_temp.d(1, 32, 900, pg_temp.month(0), 60, true))) || public.collect_store_receipts(pg_temp.month(0), '[]'), 'okSHRANK');
select pg_temp.eq('not a cancelled one', pg_temp.m('(select string_agg(c->>''number'', '','') from jsonb_array_elements(public.collect_customer(900)->''receipts'') c)'), '31');
insert into public.quotes (number, customer_id, doc_date, amount, is_cancelled) values (770001, 900, pg_temp.day(-1), 88, false), (770002, 900, pg_temp.day(-1), 99, true);
insert into public.orders (user_id, total, rivhit_customer_id) values (pg_temp.who(1), 33, 900);
select pg_temp.eq('waiting order and quote', pg_temp.m('(select string_agg(coalesce(c->>''number'', ''order'') || '':'' || (c->>''amount''), '','') from jsonb_array_elements(public.collect_customer(900)->''quotes'') c)'), 'order:33,770001:88.00');

-- a run
select pg_temp.eq('one run', public.collect_begin(pg_temp.who(1))::text || public.collect_begin(pg_temp.who(6)), 'truefalse');
select pg_temp.eq('another one cannot end it', coalesce(public.collect_end(pg_temp.who(6))::text, '') || public.collect_begin(pg_temp.who(6)), 'false');
select pg_temp.eq('the end', coalesce(public.collect_end(pg_temp.who(1))::text, '') || public.collect_begin(pg_temp.who(6)), 'true');
update public.collect_settings set run_until = now() - interval '1 second';
select pg_temp.eq('one that died', public.collect_begin(pg_temp.who(1))::text, 'true');
select pg_temp.eq('this month is due for a person after a minute', (public.collect_work(true)->'docs'->>0), pg_temp.month(-2)::text);
update public.collect_windows set ok_at = now() - interval '2 minutes';
select pg_temp.eq('now it is', (public.collect_work(true)->'docs'->>0) || ' ' || (public.collect_work(false)->'docs'->>0), pg_temp.month(0) || ' ' || pg_temp.month(-2));

-- the job
create temp table before_calls as select coalesce(max(id), 0) as id from net.calls;
select pg_temp.eq('off: only the probe goes', public.collect_cron_tick()::text || public.collect_cron_tick('probe'), '01');
update public.collect_settings set enabled = true;
select pg_temp.eq('on', public.collect_cron_tick()::text, '1');
select pg_temp.eq('asks the right one', (select string_agg(substring(url from '[^/]+$') || ' ' || (body->>'mode') || ' ' || (headers->>'x-inventory-cron' = public._get_inventory_cron_secret()), ',' order by id) from net.calls where id > (select id from before_calls)), 'collect-sync probe true,collect-sync run true');
\o
select 'ALL COLLECT TESTS PASSED (' || last_value || ')' from passed;
rollback;
