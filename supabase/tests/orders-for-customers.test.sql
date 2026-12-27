-- Tests for supabase/2026-12-orders-for-customers.sql. THROWAWAY local database only, made as finished-products.test.sql says:
--   psql -h $MOVE_TEST_DIR -p $OLD_PORT -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 -f supabase/tests/orders-for-customers.test.sql
-- Everything is rolled back. The first failure stops the run; success ends with ALL ORDERS-FOR-CUSTOMERS TESTS PASSED.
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
-- 1 manager, 6 customer with a card (rivhit 900), 7 customer without one
create function pg_temp.who(n integer) returns uuid language sql immutable as $$ select ('bbbbbbbb-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.pid(n integer) returns uuid language sql immutable as $$ select ('22222222-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.oid(n integer) returns uuid language sql immutable as $$ select ('33333333-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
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

do $$ begin
  if to_regprocedure('public.order_rules_enabled()') is null then
    execute 'create function public.order_rules_enabled() returns boolean language sql stable as ''select true''';
  end if;
end $$;
\ir ../2026-12-orders-for-customers.sql

insert into auth.users (id, email) select pg_temp.who(n), 'o' || n || '@t.invalid' from unnest(array[1, 6, 7]) n;
insert into public.profiles (id, email, role) select pg_temp.who(n), 'o' || n || '@t.invalid', 'customer' from unnest(array[1, 6, 7]) n on conflict (id) do nothing;
update public.profiles set role = 'manager', discount_percent = 0 where id = pg_temp.who(1);
insert into public.customers (rivhit_id, name, city, phone, discount_percent, is_active) values
  (900, 'צעצועי הבדיקה בע"מ', 'חיפה', '052-7654321', 10, true), (901, 'קיוסק הבדיקה', 'עכו', '04-9998877', 5, true), (902, 'סגור הבדיקה', 'עכו', '', 0, false);
update public.profiles set rivhit_customer_id = 900, discount_percent = 10, role = 'customer' where id = pg_temp.who(6);
update public.profiles set role = 'customer', discount_percent = 0 where id = pg_temp.who(7);
insert into public.products (id, name, price, rivhit_id, is_active) values (pg_temp.pid(1), 'כדור', 10, 99001, true), (pg_temp.pid(2), 'בובה', 20, 99002, true), (pg_temp.pid(3), 'ישן', 5, 99003, false);
insert into public.price_overrides (product_id, user_id, price) values (pg_temp.pid(2), pg_temp.who(6), 15);
create function pg_temp.place(p_who integer, n integer, p_card integer, p_total numeric default 100) returns text language sql as $$
  select pg_temp.run(p_who, format('insert into public.orders (id, user_id, total, rivhit_customer_id) values (%L, %L, %s, %s) returning %L', pg_temp.oid(n), pg_temp.who(p_who), p_total, coalesce(p_card::text, 'null'), 'ok')) $$;
create function pg_temp.line(p_who integer, n integer, p_product integer, p_price numeric, p_qty integer default 1) returns text language sql as $$
  select pg_temp.run(p_who, format('insert into public.order_items (order_id, product_id, product_name, unit_price, quantity) values (%L, %L, %L, %s, %s) returning %L', pg_temp.oid(n), pg_temp.pid(p_product), 'x', p_price, p_qty, 'ok')) $$;
create function pg_temp.o(n integer, c text) returns text language plpgsql as $$ declare v text; begin execute format('select %I::text from public.orders where id = %L', c, pg_temp.oid(n)) into v; return v; end $$;

-- a manager orders for a card: its name, its prices
select pg_temp.eq('manager for card 900', pg_temp.place(1, 1, 900), 'ok');
select pg_temp.eq('name comes from the card', pg_temp.o(1, 'customer_name'), 'צעצועי הבדיקה בע"מ');
select pg_temp.eq('10% of the account', pg_temp.line(1, 1, 1, 9), 'ok');
select pg_temp.eq('his special price', pg_temp.line(1, 1, 2, 15), 'ok');
select pg_temp.eq('the full price is refused', (pg_temp.line(1, 1, 1, 10) like 'price mismatch%')::text, 'true');
select pg_temp.eq('hidden product', pg_temp.line(1, 1, 3, 4.5), 'product unavailable');
select pg_temp.eq('sum', pg_temp.o(1, 'total'), '24');
select pg_temp.eq('card without an account', pg_temp.place(1, 2, 901), 'ok');
select pg_temp.eq('5% of the card', pg_temp.line(1, 2, 2, 19), 'ok');
select pg_temp.eq('closed card', pg_temp.place(1, 3, 902), 'ORDER_NO_CUSTOMER');
select pg_temp.eq('no such card', pg_temp.place(1, 3, 12345), 'ORDER_NO_CUSTOMER');
select pg_temp.eq('manager without a card, as before', pg_temp.place(1, 4, null), 'ok');
select pg_temp.eq('his own price', pg_temp.line(1, 4, 1, 10), 'ok');

-- a customer cannot order for somebody else, or write the queue
select pg_temp.eq('customer names a card', pg_temp.place(6, 5, 901, 5000), 'ok');
select pg_temp.eq('it is dropped', pg_temp.o(5, 'rivhit_customer_id'), null);
select pg_temp.eq('his own discount', pg_temp.line(6, 5, 1, 9), 'ok');
select pg_temp.eq('state', pg_temp.o(5, 'push_state'), 'waiting');
select pg_temp.eq('mark', (pg_temp.o(5, 'push_marker') ~ '^KT-[A-Z2-7]{8}$')::text, 'true');
select pg_temp.eq('customer sets the queue', pg_temp.run(6, format('insert into public.orders (id, user_id, total, push_state, push_marker, rivhit_doc_id) values (%L, %L, 5000, ''sent'', ''KT-MINE'', 77) returning push_state', pg_temp.oid(6), pg_temp.who(6))), 'waiting');
select pg_temp.eq('no document of his own', pg_temp.o(6, 'rivhit_doc_id'), null);

-- a manager changes the status and nothing of the queue
select pg_temp.eq('update', pg_temp.run(1, format('update public.orders set status = ''processing'', push_state = ''sent'', rivhit_doc_id = 5, rivhit_customer_id = 901, user_id = %L where id = %L returning status', pg_temp.who(7), pg_temp.oid(1))), 'processing');
select pg_temp.eq('kept state', pg_temp.o(1, 'push_state'), 'waiting');
select pg_temp.eq('kept document', pg_temp.o(1, 'rivhit_doc_id'), null);
select pg_temp.eq('kept card', pg_temp.o(1, 'rivhit_customer_id'), '900');
select pg_temp.eq('kept owner', pg_temp.o(1, 'user_id'), pg_temp.who(1)::text);

-- searching
select pg_temp.eq('by name with the other mark', pg_temp.run(1, 'select string_agg(rivhit_id::text, '','') from public.manager_customers(''הבדיקה בע״מ'')'), '900');
select pg_temp.eq('closed cards are not offered', pg_temp.run(1, 'select string_agg(rivhit_id::text, '','' order by rivhit_id) from public.manager_customers(''הבדיקה'')'), '900,901');
select pg_temp.eq('by phone', pg_temp.run(1, 'select string_agg(rivhit_id::text, '','') from public.manager_customers(''0527654321'')'), '900');
select pg_temp.eq('by number', pg_temp.run(1, 'select string_agg(rivhit_id::text, '','') from public.manager_customers(''901'')'), '901');
select pg_temp.eq('a % is not everybody', pg_temp.run(1, 'select count(*)::text from public.manager_customers(''%ב%'') where rivhit_id = 902'), '0');
select pg_temp.eq('terms', pg_temp.run(1, 'select discount_percent || '' '' || (user_id is not null) from public.manager_customers(''900'')'), '10 true');
select pg_temp.eq('nothing typed: lately', pg_temp.run(1, 'select string_agg(rivhit_id::text, '','' order by rivhit_id) from public.manager_customers()'), '900,901');
select pg_temp.eq('customer', pg_temp.run(6, 'select count(*)::text from public.manager_customers(''900'')'), 'ORDER_FORBIDDEN');
select pg_temp.eq('guest', (pg_temp.run(0, 'select count(*)::text from public.manager_customers(''900'')') like 'permission denied%')::text, 'true');

-- the queue
select pg_temp.eq('not in the first minute', (select count(*)::text from public.orders_push_due()), '0');
update public.orders set push_next_at = now() - interval '1 second' where id in (pg_temp.oid(1), pg_temp.oid(2), pg_temp.oid(4), pg_temp.oid(5), pg_temp.oid(6));
select pg_temp.eq('due: those with lines', (select string_agg(right(x::text, 1), '' order by x) from public.orders_push_due() x), '1245');
update public.orders set status = 'cancelled' where id = pg_temp.oid(4);
select pg_temp.eq('not a cancelled one', (select string_agg(right(x::text, 1), '' order by x) from public.orders_push_due() x), '125');
create temp table c as select public.orders_push_claim(pg_temp.oid(2), pg_temp.oid(91), false) j;
select pg_temp.eq('claim', (select j->>'customer_id' || ' ' || (j->>'total') || ' ' || (j->'items'->0->>'item_id') from c), '901 19 99002');
select pg_temp.eq('not twice', public.orders_push_claim(pg_temp.oid(2), pg_temp.oid(92), true)::text, null);
select pg_temp.eq('no change while it goes out', pg_temp.run(1, format('select public.order_set_customer(%L, 900)::text', pg_temp.oid(2))), 'ORDER_SENDING');
select pg_temp.eq('another one cannot write', public.orders_push_save(pg_temp.oid(2), pg_temp.oid(92), '{"state":"sent"}', true)::text, 'false');
select pg_temp.eq('wait', public.orders_push_save(pg_temp.oid(2), pg_temp.oid(91), jsonb_build_object('state', 'unsure', 'attempts', 1, 'error', 'e', 'first_at', now(), 'next_at', now() + interval '2 minutes'), true)::text, 'true');
select pg_temp.eq('waits its time', public.orders_push_claim(pg_temp.oid(2), pg_temp.oid(93), false)::text, null);
select pg_temp.eq('a person does not wait', (public.orders_push_claim(pg_temp.oid(2), pg_temp.oid(93), true) is not null)::text, 'true');
select pg_temp.eq('sent', public.orders_push_save(pg_temp.oid(2), pg_temp.oid(93), '{"state":"sent","doc_id":8123,"doc_link":"https://x","error":null}', true)::text, 'true');
select pg_temp.eq('document', pg_temp.o(2, 'rivhit_doc_id') || coalesce(pg_temp.o(2, 'rivhit_error'), ' -') || (pg_temp.o(2, 'rivhit_pushed_at') is not null), '8123 -true');
select pg_temp.eq('over', public.orders_push_claim(pg_temp.oid(2), pg_temp.oid(94), true)::text, null);
select pg_temp.eq('in Rivhit: the card is fixed', pg_temp.run(1, format('select public.order_set_customer(%L, 900)::text', pg_temp.oid(2))), 'ORDER_IN_RIVHIT');
select pg_temp.eq('taken', (select string_agg(x::text, ',') from public.orders_docs_taken(array[8123, 8124], pg_temp.oid(1)) x), '8123');
select pg_temp.eq('its own is not taken', (select count(*)::text from public.orders_docs_taken(array[8123], pg_temp.oid(2))), '0');

-- an order from before the queue
update public.orders set push_state = null, push_marker = null, push_next_at = null, rivhit_error = 'Document.New: HTTP 504' where id = pg_temp.oid(1);
select pg_temp.eq('never by itself', (select count(*)::text from public.orders_push_due() x where x = pg_temp.oid(1)), '0');
select pg_temp.eq('another customer', pg_temp.run(1, format('select public.order_set_customer(%L, 901)::text', pg_temp.oid(1))), '');
select pg_temp.eq('customer name', pg_temp.o(1, 'customer_name'), 'קיוסק הבדיקה');
select pg_temp.eq('by hand, and known as old', (select (j->>'legacy') || ' ' || (j->>'state') || ' ' || (j->>'customer_id') from public.orders_push_claim(pg_temp.oid(1), pg_temp.oid(95), true) j), 'true waiting 901');
select pg_temp.eq('customer may not', pg_temp.run(6, format('select public.order_set_customer(%L, 901)::text', pg_temp.oid(5))), 'ORDER_FORBIDDEN');

-- is Rivhit there
delete from public.rivhit_sync_runs;
insert into public.rivhit_sync_runs (mode, what, status, created_at) values ('sync', 'both', 'done', now() - interval '60 minutes'), ('sync', 'products', 'error', now() - interval '45 minutes');
select pg_temp.eq('one hiccup', pg_temp.run(1, 'select public.rivhit_state()->>''down'''), 'false');
insert into public.rivhit_sync_runs (mode, what, status, created_at) values ('sync', 'products', 'error', now() - interval '30 minutes');
select pg_temp.eq('two are a fault', pg_temp.run(1, 'select public.rivhit_state()->>''down'''), 'true');
select pg_temp.eq('since', pg_temp.run(1, 'select ((public.rivhit_state()->>''down_since'')::timestamptz = now() - interval ''45 minutes'')::text'), 'true');
insert into public.rivhit_sync_runs (mode, what, status, created_at) values ('sync', 'products', 'done', now());
select pg_temp.eq('back', pg_temp.run(1, 'select public.rivhit_state()->>''down'''), 'false');
select pg_temp.eq('not for customers', pg_temp.run(6, 'select public.rivhit_state()->>''down'''), 'ORDER_FORBIDDEN');
select pg_temp.eq('cards since', public.orders_cards_since(now() - interval '2 hours') || ' ' || public.orders_cards_since(now() - interval '10 minutes'), 'true false');

-- closed to everybody but the server
select pg_temp.eq(f, (pg_temp.run(1, q) like 'permission denied%')::text, 'true') from (values
  ('due', 'select count(*)::text from public.orders_push_due()'),
  ('claim', format('select public.orders_push_claim(%L, %L, true)::text', pg_temp.oid(5), pg_temp.oid(5))),
  ('save', format('select public.orders_push_save(%L, %L, ''{}'', true)::text', pg_temp.oid(5), pg_temp.oid(5))),
  ('tick', 'select public.orders_cron_tick()::text'), ('terms', 'select discount::text from public._order_terms(900)'),
  ('mail', 'select notify_email from public.order_push_settings')) v(f, q);
\o
select 'ALL ORDERS-FOR-CUSTOMERS TESTS PASSED (' || (nextval('passed') - 1) || ' checks)' as result;
rollback;
