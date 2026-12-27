-- Tests for supabase/2026-12-order-prices-and-new-customers.sql. THROWAWAY local database only, made as finished-products.test.sql says:
--   psql -h $MOVE_TEST_DIR -p $OLD_PORT -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 -f supabase/tests/order-prices-and-new-customers.test.sql
-- Everything is rolled back. The first failure stops the run; success ends with ALL ORDER-PRICES-AND-NEW-CUSTOMERS TESTS PASSED.
-- What was there before must still hold with the new file on top (that test puts the old file up again by itself):
--   sed 's#^.ir .*#&\n\\ir ../2026-12-order-prices-and-new-customers.sql#' orders-for-customers.test.sql, saved next to it and run the same way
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
-- 1 manager with a discount of his own, 6 customer with a card (rivhit 900)
create function pg_temp.who(n integer) returns uuid language sql immutable as $$ select ('bbbbbbbb-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.pid(n integer) returns uuid language sql immutable as $$ select ('22222222-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.oid(n integer) returns uuid language sql immutable as $$ select ('33333333-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.run(p_who integer, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claims', case p_who when 0 then '' else json_build_object('sub', pg_temp.who(p_who))::text end, true);
  perform set_config('request.jwt.claim.sub', case p_who when 0 then '' else pg_temp.who(p_who)::text end, true);
  perform set_config('role', case p_who when 0 then 'anon' else 'authenticated' end, true);
  begin execute p_sql into v; exception when others then v := regexp_replace(sqlerrm, '(\.\d\d)0+\)', '\1)'); end;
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
\ir ../2026-12-order-prices-and-new-customers.sql
-- Once more: it can be run again.
\ir ../2026-12-order-prices-and-new-customers.sql

insert into auth.users (id, email) select pg_temp.who(n), 'p' || n || '@t.invalid' from unnest(array[1, 6]) n;
insert into public.profiles (id, email, role) select pg_temp.who(n), 'p' || n || '@t.invalid', 'customer' from unnest(array[1, 6]) n on conflict (id) do nothing;
insert into public.customers (rivhit_id, name, city, phone, discount_percent, is_active) values (900, 'חנות הבדיקה', 'חיפה', '', 10, true);
update public.profiles set role = 'manager', discount_percent = 20 where id = pg_temp.who(1);
update public.profiles set rivhit_customer_id = 900, discount_percent = 10, role = 'customer' where id = pg_temp.who(6);
insert into public.products (id, name, price, rivhit_id, is_active) values (pg_temp.pid(1), 'כדור', 10, 99001, true), (pg_temp.pid(2), 'בובה', 20, 99002, true), (pg_temp.pid(3), 'ישן', 5, 99003, false), (pg_temp.pid(4), 'קופסה', 3, 99004, true);
update public.products set sell_by = 'display', display_qty = 6 where id = pg_temp.pid(4);
insert into public.price_overrides (product_id, user_id, price) values (pg_temp.pid(2), pg_temp.who(1), 15);
create function pg_temp.place(p_who integer, n integer, p_card integer, p_new jsonb default null) returns text language sql as $$
  select pg_temp.run(p_who, format('insert into public.orders (id, user_id, total, rivhit_customer_id, new_customer) values (%L, %L, 1, %L, %L) returning %L', pg_temp.oid(n), pg_temp.who(p_who), p_card, p_new, 'ok')) $$;
create function pg_temp.line(p_who integer, n integer, p_product integer, p_price text, p_manual boolean default true, p_qty integer default 1) returns text language sql as $$
  select pg_temp.run(p_who, format('insert into public.order_items (order_id, product_id, product_name, unit_price, quantity, manual_price) values (%L, %L, %L, %L, %s, %L) returning manual_price::text', pg_temp.oid(n), pg_temp.pid(p_product), 'x', p_price, p_qty, p_manual)) $$;
create function pg_temp.o(n integer, c text) returns text language plpgsql as $$ declare v text; begin execute format('select %I::text from public.orders where id = %L', c, pg_temp.oid(n)) into v; return v; end $$;

-- --------------------------------------------------------------- a price by hand
select pg_temp.eq('order for card 900', pg_temp.place(1, 1, 900), 'ok');
select pg_temp.eq('any price', pg_temp.line(1, 1, 1, '3.33'), 'true');
select pg_temp.eq('a gift', pg_temp.line(1, 1, 2, '0'), 'true');
select pg_temp.eq('the highest', pg_temp.line(1, 1, 1, '1000000'), 'true');
select pg_temp.eq('sum', pg_temp.o(1, 'total'), '1000003.33');
select pg_temp.eq('too much: ' || p, pg_temp.line(1, 1, 1, p), 'bad price ' || p) from unnest(array['1000000.01', '-1', '1.234', 'NaN', 'Infinity']) p;
select pg_temp.eq('without the flag the old check', pg_temp.line(1, 1, 1, '3.33', false), 'price mismatch (sent 3.33, expected 9.00)');
select pg_temp.eq('without the flag, his price', pg_temp.line(1, 1, 1, '9', false), 'false');
select pg_temp.eq('a hidden product stays hidden', pg_temp.line(1, 1, 3, '1'), 'product unavailable');
select pg_temp.eq('whole packs stay whole', pg_temp.line(1, 1, 4, '1', true, 5), 'quantity 5 is not a whole pack of 6');
select pg_temp.eq('no quantity', pg_temp.line(1, 1, 1, '1', true, 0), 'bad quantity 0');
select pg_temp.eq('the page of today sends no flag', pg_temp.run(1, format('insert into public.order_items (order_id, product_id, product_name, unit_price, quantity) values (%L, %L, ''x'', 9, 1) returning manual_price::text', pg_temp.oid(1), pg_temp.pid(1))), 'false');
select pg_temp.eq('customer orders', pg_temp.place(6, 2, null), 'ok');
select pg_temp.eq('customer: no price of his own', pg_temp.line(6, 2, 1, '1'), 'price mismatch (sent 1, expected 9.00)');
select pg_temp.eq('customer: the flag is dropped', pg_temp.line(6, 2, 1, '9'), 'false');
-- Nobody may update a line through the API. Should that ever open, the rule holds there too.
create policy t_update on public.order_items for update using (true);
select pg_temp.eq('customer, update', pg_temp.run(6, format('update public.order_items set manual_price = true, unit_price = 1 where order_id = %L returning ''x''', pg_temp.oid(2))), 'price mismatch (sent 1, expected 9.00)');
select pg_temp.eq('customer, update of the flag', pg_temp.run(6, format('update public.order_items set manual_price = true where order_id = %L returning manual_price::text', pg_temp.oid(2))), 'false');
select pg_temp.eq('manager, update', pg_temp.run(1, format('update public.order_items set manual_price = true, unit_price = 2.5 where order_id = %L returning manual_price::text', pg_temp.oid(2))), 'true');
select pg_temp.eq('manager, a bad update', pg_temp.run(1, format('update public.order_items set unit_price = 2.555 where order_id = %L returning ''x''', pg_temp.oid(2))), 'bad price 2.555');
drop policy t_update on public.order_items;
-- With the old rules switched off nothing of them is checked, as before; the flag still is.
savepoint off;
create or replace function public.order_rules_enabled() returns boolean language sql stable security definer set search_path to 'public' as 'select false';
select pg_temp.eq('rules off, customer', pg_temp.line(6, 2, 1, '1'), 'false');
select pg_temp.eq('rules off, manager', pg_temp.line(1, 1, 1, '-1'), 'bad price -1');
rollback to savepoint off;

-- ----------------------------------------------------------------- a new customer
select pg_temp.eq('new customer', pg_temp.place(1, 11, null, jsonb_build_object('name', E'  צעצועי\n  הגבעה ', 'phone', U&'\202A050-1234567\202C', 'vat_number', 512345678, 'role', 'manager', 'city', array['x'])), 'ok');
select pg_temp.eq('only the four, and clean', (select new_customer from public.orders where id = pg_temp.oid(11))::text, '{"city": "", "name": "צעצועי הגבעה", "phone": "050-1234567", "vat_number": "512345678"}'::jsonb::text);
select pg_temp.eq('the order shows his name', pg_temp.o(11, 'customer_name'), 'צעצועי הגבעה');
select pg_temp.eq('the general price, not that of the manager', pg_temp.line(1, 11, 1, '10', false), 'false');
select pg_temp.eq('nor his special price', pg_temp.line(1, 11, 2, '15', false), 'price mismatch (sent 15, expected 20.00)');
select pg_temp.eq('nor his discount', pg_temp.line(1, 11, 1, '8', false), 'price mismatch (sent 8, expected 10.00)');
select pg_temp.eq('by hand', pg_temp.line(1, 11, 2, '12.5'), 'true');
select pg_temp.eq('no name: ' || coalesce(p::text, ''), pg_temp.place(1, 12, null, p), 'ORDER_BAD_NEW_CUSTOMER') from unnest(array['{}', '{"name": "  "}', '{"name": "..-"}', '{"name": null}', '{"name": ["x"]}', '[]', '"x"']::jsonb[]) p;
select pg_temp.eq('json null is none', pg_temp.place(1, 12, null, 'null'), 'ok');
select pg_temp.eq('none', pg_temp.o(12, 'new_customer'), null);
select pg_temp.eq('as before without either: his own', pg_temp.line(1, 12, 1, '8', false), 'false');
select pg_temp.eq('long', pg_temp.place(1, 13, null, jsonb_build_object('name', repeat('א', 500), 'phone', repeat('1', 500), 'city', repeat('ב', 500), 'vat_number', repeat('2', 500))), 'ok');
select pg_temp.eq('cut', (select length(new_customer->>'name') || ' ' || length(new_customer->>'phone') || ' ' || length(new_customer->>'city') || ' ' || length(new_customer->>'vat_number') from public.orders where id = pg_temp.oid(13)), '60 30 40 20');
select pg_temp.eq('a card counts more', pg_temp.place(1, 14, 900, '{"name": "אחר"}'), 'ok');
select pg_temp.eq('dropped', coalesce(pg_temp.o(14, 'new_customer'), '-') || ' ' || pg_temp.o(14, 'customer_name'), '- חנות הבדיקה');
select pg_temp.eq('customer', pg_temp.place(6, 15, null, '{"name": "אחר"}'), 'ok');
select pg_temp.eq('dropped for him, also what is not valid', pg_temp.place(6, 16, null, '[]'), 'ok');
select pg_temp.eq('nothing of it', coalesce(pg_temp.o(15, 'new_customer'), '-') || coalesce(pg_temp.o(15, 'customer_name'), '-'), '--');
select pg_temp.eq('not to be changed from the browser', pg_temp.run(1, format('update public.orders set new_customer = ''{"name": "x"}'', push_card_keys = array[''x''], status = ''processing'' where id = %L returning status', pg_temp.oid(11))), 'processing');
select pg_temp.eq('kept', (pg_temp.o(11, 'new_customer')::jsonb->>'name') || coalesce(pg_temp.o(11, 'push_card_keys'), ' -'), 'צעצועי הגבעה -');

-- ------------------------------------------------------------------ the queue
select pg_temp.eq('a rivhit-push from before does not get it', public.orders_push_claim(pg_temp.oid(11), pg_temp.oid(91), true)::text, null);
select pg_temp.eq('and it is not held', pg_temp.o(11, 'push_lease'), null);
select pg_temp.eq('an ordinary one it gets', (public.orders_push_claim(pg_temp.oid(1), pg_temp.oid(91), true)->>'customer_id'), '900');
select pg_temp.eq('the new one gets it', (select (j->'new_customer'->>'name') || ' ' || coalesce(j->>'customer_id', '-') || ' ' || (j->>'total') from public.orders_push_claim(pg_temp.oid(11), pg_temp.oid(91), true, true) j), 'צעצועי הגבעה - 22.5');
create function pg_temp.ask(n integer, t integer, p_keys text[], p_ago interval default '0') returns text language sql as $$ select public.orders_card_begin(pg_temp.oid(n), pg_temp.oid(t), p_keys, clock_timestamp() - p_ago) $$;
select pg_temp.eq('not with another token', pg_temp.ask(11, 92, array['tel:1']), 'lost');
select pg_temp.eq('go', pg_temp.ask(11, 91, array['tel:1', 'name:a']), 'go');
select pg_temp.eq('written down', (pg_temp.o(11, 'push_customer_at') is not null)::text || pg_temp.o(11, 'push_card_keys'), 'true{tel:1,name:a}');
select pg_temp.eq('not twice', pg_temp.ask(11, 91, array['tel:1']), 'wait');
select pg_temp.eq('a clock that runs ahead does not help', pg_temp.ask(11, 91, array['tel:1'], '-1 day'), 'wait');
select pg_temp.eq('second order', pg_temp.place(1, 17, null, '{"name": "a"}') || pg_temp.line(1, 17, 1, '10', false), 'okfalse');
select pg_temp.eq('claimed', (public.orders_push_claim(pg_temp.oid(17), pg_temp.oid(93), true, true) is not null)::text, 'true');
select pg_temp.eq('the same customer waits', pg_temp.ask(17, 93, array['vat:5', 'name:a']), 'wait');
update public.orders set push_customer_at = clock_timestamp() - interval '12 minutes' where id = pg_temp.oid(11);
select pg_temp.eq('a reading from too soon after', pg_temp.ask(17, 93, array['name:a'], '3 minutes'), 'wait');
select pg_temp.eq('a reading 10 minutes after', pg_temp.ask(17, 93, array['name:a'], '1 minute'), 'go');
select pg_temp.eq('and now the first one waits', pg_temp.ask(11, 91, array['name:a'], '1 minute'), 'wait');
select pg_temp.eq('another customer does not', pg_temp.ask(11, 91, array['name:b'], '1 minute'), 'go');
select pg_temp.eq('Rivhit made none', public.orders_push_save(pg_temp.oid(17), pg_temp.oid(93), '{"state": "refused", "customer_at": null}', true) || coalesce(pg_temp.o(17, 'push_card_keys'), ' -') || coalesce(pg_temp.o(17, 'push_customer_at'), '-'), 'true --');
insert into public.customers (rivhit_id, name) values (901, 'השם בכרטיס');
select pg_temp.eq('the card is known', public.orders_push_save(pg_temp.oid(11), pg_temp.oid(91), '{"customer_id": 901}', false)::text, 'true');
select pg_temp.eq('number, name of the card, and what was typed', pg_temp.o(11, 'rivhit_customer_id') || ' ' || pg_temp.o(11, 'customer_name') || ' ' || (pg_temp.o(11, 'new_customer')::jsonb->>'name'), '901 השם בכרטיס צעצועי הגבעה');
select pg_temp.eq('never replaced', public.orders_push_save(pg_temp.oid(11), pg_temp.oid(91), '{"customer_id": 900, "state": "waiting"}', true) || pg_temp.o(11, 'rivhit_customer_id'), 'true901');
select pg_temp.eq('with a card any rivhit-push may have it', (public.orders_push_claim(pg_temp.oid(11), pg_temp.oid(94), true)->>'customer_id'), '901');
select pg_temp.eq('another customer', pg_temp.run(1, format('select public.order_set_customer(%L, 900)::text', pg_temp.oid(17))), '');
select pg_temp.eq('is not new any more', pg_temp.o(17, 'rivhit_customer_id') || coalesce(pg_temp.o(17, 'new_customer'), ' -') || pg_temp.o(17, 'customer_name'), '900 -חנות הבדיקה');

-- ----------------------------------------------------------- Rivhit went, Rivhit is back
delete from public.rivhit_sync_runs;
delete from public.rivhit_alerts;
update public.orders set status = 'cancelled';
update public.order_push_settings set notify_email = 'office@t.invalid';
create temp table before as select coalesce(max(id), 0) id from net.calls;
create function pg_temp.run_was(p_status text, p_ago interval) returns void language sql as $$ insert into public.rivhit_sync_runs (mode, what, status, created_at) values ('sync', 'products', p_status, now() - p_ago) $$;
create function pg_temp.take() returns text language sql as $$ select coalesce((select (j->>'kind') || ' ' || coalesce(j->>'orders', '') || ' ' || coalesce(j->>'waiting', '') || ' ' || coalesce(j->>'look', '') from public.rivhit_alert_take() j where j is not null), '-') $$;
select pg_temp.run_was('done', '9 hours'), pg_temp.run_was('error', '8 hours');
select pg_temp.eq('one hiccup is no news', public.rivhit_alert_tick() || pg_temp.take(), '0-');
select pg_temp.run_was('error', '7 hours');
update public.order_push_settings set notify_email = '';
select pg_temp.eq('no address: kept for later', public.rivhit_alert_tick() || pg_temp.take(), '0-');
update public.order_push_settings set notify_email = 'office@t.invalid';
select pg_temp.eq('two are', public.rivhit_alert_tick()::text, '1');
select pg_temp.eq('asked for', (select string_agg(substring(url from '[^/]+$') || body::text || (headers ? 'x-inventory-cron'), '') from net.calls c, before b where c.id > b.id), 'rivhit-push{"action": "rivhit_alert"}true');
select pg_temp.eq('nobody took it (a rivhit-push from before): asked again', public.rivhit_alert_tick()::text, '1');
select pg_temp.eq('taken', pg_temp.take(), 'down   ');
select pg_temp.eq('once', pg_temp.take() || public.rivhit_alert_tick(), '-0');
select pg_temp.run_was('error', '6 hours');
select pg_temp.eq('still away: nothing new', pg_temp.take() || public.rivhit_alert_tick(), '-0');
select public.rivhit_alert_undo((select max(id) from public.rivhit_alerts));
select pg_temp.eq('the mail did not leave: once more', pg_temp.take() || pg_temp.take(), 'down   -');
-- 21 and 22 waited, 23 went in at once between two questions, 24 still waits, 25 was refused, 26 came after
create function pg_temp.old(n integer, p_made interval, p_in interval, p_state text) returns void language plpgsql as $$ begin
  insert into public.orders (id, user_id, created_at) values (pg_temp.oid(n), pg_temp.who(1), now() - p_made);
  update public.orders set push_state = p_state, rivhit_doc_id = case when p_in is not null then 7000 + n end, rivhit_pushed_at = now() - p_in where id = pg_temp.oid(n);
end $$;
select pg_temp.old(21, '10 hours', '18 minutes', 'sent'), pg_temp.old(22, '5 hours', '18 minutes', 'sent'), pg_temp.old(23, '445 minutes', '445 minutes', 'sent'),
  pg_temp.old(24, '4 hours', null, 'waiting'), pg_temp.old(25, '3 hours', null, 'refused'), pg_temp.old(26, '1 minute', null, 'waiting');
select pg_temp.run_was('done', '20 minutes');
select pg_temp.eq('back, and one is still on its way', pg_temp.take() || public.rivhit_alert_tick(), '-0');
savepoint later;
update public.orders set push_state = 'sent', rivhit_doc_id = 7024, rivhit_pushed_at = now() where id = pg_temp.oid(24);
select pg_temp.eq('all are in: told with their number', public.rivhit_alert_tick() || pg_temp.take(), '1back 3 0 1');
select pg_temp.eq('once', pg_temp.take() || public.rivhit_alert_tick(), '-0');
rollback to savepoint later;
update public.rivhit_sync_runs set created_at = created_at - interval '15 minutes' where status = 'done' and created_at > now() - interval '1 hour';
update public.orders set rivhit_pushed_at = rivhit_pushed_at - interval '15 minutes', created_at = created_at - interval '15 minutes' where id in (pg_temp.oid(21), pg_temp.oid(22));
select pg_temp.eq('after half an hour also with one that waits', pg_temp.take(), 'back 2 1 1');
select pg_temp.eq('once', pg_temp.take() || public.rivhit_alert_tick(), '-0');
select pg_temp.run_was('error', '12 minutes');
select pg_temp.eq('a hiccup', pg_temp.take(), '-');
select pg_temp.run_was('error', '6 minutes');
select pg_temp.eq('away again is new', pg_temp.take() || pg_temp.take(), 'down   -');
select pg_temp.eq('one mail for each change', (select string_agg(kind, ' ' order by id) from public.rivhit_alerts), 'down back down');
select pg_temp.eq('the page sees the same', pg_temp.run(1, 'select (public.rivhit_state()->>''down'') || (public.rivhit_state()->>''waiting'')'), 'true2');

-- closed to everybody but the server
select pg_temp.eq(f, (pg_temp.run(1, q) like 'permission denied%')::text, 'true') from (values
  ('claim', format('select public.orders_push_claim(%L, %L, true, true)::text', pg_temp.oid(5), pg_temp.oid(5))),
  ('claim as before', format('select public.orders_push_claim(%L, %L, true)::text', pg_temp.oid(5), pg_temp.oid(5))),
  ('save', format('select public.orders_push_save(%L, %L, ''{}'', true)::text', pg_temp.oid(5), pg_temp.oid(5))),
  ('begin', format('select public.orders_card_begin(%L, %L, array[''x''], now())', pg_temp.oid(5), pg_temp.oid(5))),
  ('tick', 'select public.rivhit_alert_tick()::text'), ('take', 'select public.rivhit_alert_take()::text'), ('undo', 'select public.rivhit_alert_undo(1)::text'),
  ('next', 'select public._rivhit_alert_next()::text'), ('health', 'select down::text from public._rivhit_health()'), ('alerts', 'select kind from public.rivhit_alerts')) v(f, q);
select pg_temp.eq('customer', pg_temp.run(6, 'select public.rivhit_state()::text'), 'ORDER_FORBIDDEN');
select pg_temp.eq('the server may: ' || f, has_function_privilege('service_role', f, 'execute')::text, 'true') from unnest(array['public.orders_push_claim(uuid, uuid, boolean)', 'public.orders_push_claim(uuid, uuid, boolean, boolean)',
  'public.orders_push_save(uuid, uuid, jsonb, boolean)', 'public.orders_card_begin(uuid, uuid, text[], timestamptz)', 'public.rivhit_alert_take()', 'public.rivhit_alert_undo(bigint)']) f;
\o
select 'ALL ORDER-PRICES-AND-NEW-CUSTOMERS TESTS PASSED (' || (nextval('passed') - 1) || ' checks)' as result;
rollback;
