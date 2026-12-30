-- Tests for supabase/2026-12-customer-link.sql. THROWAWAY local database only, made as finished-products.test.sql says:
--   psql -h $MOVE_TEST_DIR -p $OLD_PORT -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 -f supabase/tests/customer-link.test.sql
-- Everything is rolled back. The first failure stops the run; success ends with ALL CUSTOMER-LINK TESTS PASSED.
-- What needs two sessions at once (two first openings, cancelling during a sign-in, a line during an approval): customer-link-race.sh.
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
-- 1 manager, 2 agent, 6 customer with a password (card 900), 7 customer (card 901), 8 worker of the count (card 902), 9 opened by a link
create function pg_temp.who(n integer) returns uuid language sql immutable as $$ select ('dddddddd-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.pid(n integer) returns uuid language sql immutable as $$ select ('44444444-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.oid(n integer) returns uuid language sql immutable as $$ select ('55555555-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.sid(n integer) returns uuid language sql immutable as $$ select ('66666666-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
/** As the API runs it: that person, in session p_session (0 = a token without one). */
create function pg_temp.run(p_who integer, p_sql text, p_session integer default 0) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claims', case p_who when 0 then '' else jsonb_strip_nulls(jsonb_build_object('sub', pg_temp.who(p_who), 'session_id', case when p_session > 0 then pg_temp.sid(p_session) end))::text end, true);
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
\ir ../2026-12-order-prices-and-new-customers.sql
\ir ../2026-12-collect.sql
\ir ../2026-12-last-bought.sql
\ir ../2026-12-customer-link.sql
-- Once more: it can be run again.
\ir ../2026-12-customer-link.sql

insert into auth.users (id, email, encrypted_password) select pg_temp.who(n), 'k' || n || '@t.invalid', 'hash-' || n from unnest(array[1, 2, 6, 7, 8]) n;
insert into public.profiles (id, email, role) select pg_temp.who(n), 'k' || n || '@t.invalid', 'customer' from unnest(array[1, 2, 6, 7, 8]) n on conflict (id) do nothing;
insert into public.customers (rivhit_id, name, city, phone, discount_percent, is_active) values
  (900, 'חנות הבדיקה', 'חיפה', '050-1230000', 10, true), (901, 'קיוסק הבדיקה', 'עכו', '', 5, true), (902, 'כרטיס של עובד', '', '', 0, true), (903, 'סגור', '', '', 0, false), (904, 'בלי חשבון', 'יבנה', '050-1231111', 7, true);
update public.profiles set role = 'manager' where id = pg_temp.who(1);
update public.profiles set role = 'agent' where id = pg_temp.who(2);
update public.profiles set rivhit_customer_id = 900 where id in (pg_temp.who(1), pg_temp.who(2), pg_temp.who(6));
update public.profiles set rivhit_customer_id = 901 where id = pg_temp.who(7);
update public.profiles set rivhit_customer_id = 902 where id = pg_temp.who(8);
insert into public.staff_access (user_id, level) values (pg_temp.who(8), 'count_only');
insert into public.products (id, name, price, rivhit_id, is_active, sku) values (pg_temp.pid(1), 'כדור', 10, 99001, true, 'S1'), (pg_temp.pid(2), 'בובה', 20, 99002, true, 'S2'), (pg_temp.pid(3), 'ישן', 5, 99003, false, 'S3'), (pg_temp.pid(4), 'קופסה', 3, 99004, true, 'S4');
update public.products set sell_by = 'display', display_qty = 6 where id = pg_temp.pid(4);
create function pg_temp.o(n integer, c text) returns text language plpgsql as $$ declare v text; begin execute format('select %I::text from public.orders where id = %L', c, pg_temp.oid(n)) into v; return v; end $$;
create function pg_temp.place(p_who integer, n integer, p_more text default '', p_values text default '', p_session integer default 0) returns text language sql as $$
  select pg_temp.run(p_who, format('insert into public.orders (id, user_id, total%s) values (%L, %L, 0%s) returning %L', p_more, pg_temp.oid(n), pg_temp.who(p_who), p_values, 'ok'), p_session) $$;
create function pg_temp.line(p_who integer, n integer, p_product integer, p_price numeric, p_qty integer default 1, p_name text default 'x') returns text language sql as $$
  select pg_temp.run(p_who, format('insert into public.order_items (order_id, product_id, product_name, unit_price, quantity) values (%L, %L, %L, %s, %s) returning product_name', pg_temp.oid(n), pg_temp.pid(p_product), p_name, p_price, p_qty)) $$;
create function pg_temp.answer(p_who integer, n integer, p_yes boolean, p_lines integer default 1, p_total numeric default 9) returns text language sql as $$
  select pg_temp.run(p_who, format('select public.order_approve(%L, %L, %L, %L)', pg_temp.oid(n), p_yes, p_lines, p_total)) $$;
create function pg_temp.due() returns text language sql as $$ select coalesce(string_agg(ltrim(right(x::text, 3), '0'), ',' order by x), '') from public.orders_push_due() x $$;
create function pg_temp.claim(n integer, p_person boolean) returns text language sql as $$
  select (public.orders_push_claim(pg_temp.oid(n), gen_random_uuid(), p_person, true) is not null)::text || (public.orders_push_claim(pg_temp.oid(n), gen_random_uuid(), p_person) is not null)::text $$;

-- --------------------------------------------------- who waits, and who says so
select pg_temp.eq('manager', pg_temp.place(1, 1) || coalesce(pg_temp.o(1, 'approval'), ' -'), 'ok -');
select pg_temp.eq('agent, as before', pg_temp.place(2, 2) || coalesce(pg_temp.o(2, 'approval'), ' -'), 'ok -');
select pg_temp.eq('customer', pg_temp.place(6, 3) || pg_temp.o(3, 'approval'), 'okwaiting');
select pg_temp.eq('he approves it himself on the way in', pg_temp.place(6, 4, ', approval, approval_by, approval_at', format(', ''approved'', %L, now()', pg_temp.who(1))), 'ok');
select pg_temp.eq('dropped', pg_temp.o(4, 'approval') || coalesce(pg_temp.o(4, 'approval_by'), ' -') || coalesce(pg_temp.o(4, 'approval_at'), '-'), 'waiting --');
select pg_temp.eq('null is dropped too', pg_temp.place(6, 5, ', approval', ', null') || pg_temp.o(5, 'approval'), 'okwaiting');
select pg_temp.eq('the name of his card, not what he wrote', pg_temp.place(6, 6, ', customer_name, business_name', ', ''אחר'', ''אחר''') || pg_temp.o(6, 'customer_name'), 'okחנות הבדיקה');
select pg_temp.run(6, format('update public.orders set approval = ''approved'' where id = %L returning approval', pg_temp.oid(3)));
select pg_temp.eq('nor afterwards', pg_temp.o(3, 'approval'), 'waiting');
-- Should customers ever be let in to update their orders: the rule holds there too.
create policy t_update on public.orders for update using (true);
select pg_temp.eq('also with an open door', pg_temp.run(6, format('update public.orders set approval = ''approved'', approval_by = null where id = %L returning approval', pg_temp.oid(3))), 'waiting');
drop policy t_update on public.orders;
select pg_temp.eq('nor a manager past the button', pg_temp.run(1, format('update public.orders set approval = null, status = ''processing'' where id = %L returning approval || status', pg_temp.oid(3))), 'waitingprocessing');
select pg_temp.eq('customer approves', pg_temp.answer(6, 3, true), 'ORDER_FORBIDDEN');
select pg_temp.eq('agent approves', pg_temp.answer(2, 3, true), 'ORDER_FORBIDDEN');
select pg_temp.eq('guest', (pg_temp.answer(0, 3, true) like 'permission denied%')::text, 'true');

-- ------------------------------------------------------------------- his lines
select pg_temp.eq('the name of the product, not his', pg_temp.line(6, 3, 1, 9, 1, 'משהו אחר'), 'כדור');
select pg_temp.eq('a line that is no product', pg_temp.run(6, format('insert into public.order_items (order_id, product_name, unit_price, quantity) values (%L, ''x'', -5, 1) returning ''in''', pg_temp.oid(3))), 'product unavailable');
select pg_temp.eq('a price of his own', (pg_temp.line(6, 3, 1, 1) like 'price mismatch%')::text, 'true');
select pg_temp.eq('a manager writes what he wants', pg_temp.line(1, 1, 1, 9, 1, 'שם שלו'), 'שם שלו');

-- --------------------------------------------------------- nothing goes to Rivhit
update public.orders set push_next_at = now() - interval '1 second' where id in (select pg_temp.oid(n) from generate_series(1, 6) n);
select pg_temp.eq('the job: only the one of the manager', pg_temp.due(), '1');
select pg_temp.eq('the page', pg_temp.claim(3, false), 'falsefalse');
select pg_temp.eq('the button, of a rivhit-push of today and of before', pg_temp.claim(3, true), 'falsefalse');
select pg_temp.eq('Rivhit is not waited for', pg_temp.run(1, 'select public.rivhit_state()->>''waiting'''), '2');
select pg_temp.eq('how many wait: without lines it is none', pg_temp.run(1, 'select public.orders_to_approve()::text'), '1');
select pg_temp.eq('not for customers', pg_temp.run(6, 'select public.orders_to_approve()::text'), 'ORDER_FORBIDDEN');

-- ------------------------------------------------------------------- the answer
select pg_temp.eq('without lines', pg_temp.answer(1, 5, true, 0, 0), 'ORDER_CHANGED');
select pg_temp.eq('one of a manager has no answer', pg_temp.answer(1, 1, true), 'ORDER_NOT_FOUND');
select pg_temp.eq('he added a line since', pg_temp.line(6, 3, 2, 18) || pg_temp.answer(1, 3, true), 'בובהORDER_CHANGED');
select pg_temp.eq('the same sum in another number of lines', pg_temp.answer(1, 3, true, 1, 27), 'ORDER_CHANGED');
select pg_temp.eq('another sum', pg_temp.answer(1, 3, true, 2, 26), 'ORDER_CHANGED');
select pg_temp.eq('nothing said', pg_temp.answer(1, 3, null, 2, 27) || pg_temp.answer(1, 3, true, null, null), 'ORDER_BAD_INPUTORDER_CHANGED');
select pg_temp.eq('still waits', pg_temp.o(3, 'approval'), 'waiting');
select pg_temp.eq('approved', pg_temp.answer(1, 3, true, 2, 27), 'approved');
select pg_temp.eq('who and when', (pg_temp.o(3, 'approval_by') = pg_temp.who(1)::text and pg_temp.o(3, 'approval_at') is not null)::text, 'true');
select pg_temp.eq('once', pg_temp.answer(1, 3, false) || pg_temp.answer(1, 3, true, 2, 27), 'ORDER_ANSWEREDORDER_ANSWERED');
select pg_temp.eq('no line after that', pg_temp.line(6, 3, 1, 9), 'ORDER_ANSWERED');
select pg_temp.eq('it goes at once', pg_temp.due(), '1,3');
select pg_temp.eq('and may be taken', pg_temp.claim(3, false), 'truefalse');
select pg_temp.line(6, 4, 1, 9), pg_temp.line(6, 6, 1, 9);
select pg_temp.eq('declined', pg_temp.answer(1, 4, false, null, null) || ' ' || pg_temp.o(4, 'status'), 'declined cancelled');
select pg_temp.eq('also when somebody opens it again', pg_temp.run(1, format('update public.orders set status = ''new'' where id = %L returning status', pg_temp.oid(4))) || pg_temp.claim(4, true) || pg_temp.due(), 'newfalsefalse1');
select pg_temp.run(1, format('update public.orders set status = ''cancelled'' where id = %L returning status', pg_temp.oid(6)));
select pg_temp.eq('a cancelled one is not approved', pg_temp.answer(1, 6, true), 'ORDER_CANCELLED');
select pg_temp.eq('nor counted', pg_temp.run(1, 'select public.orders_to_approve()::text'), '0');
-- An order that waited two days for a manager, and went in at once then, did not wait for Rivhit.
delete from public.rivhit_sync_runs; delete from public.rivhit_alerts;
update public.order_push_settings set notify_email = 'office@t.invalid';
insert into public.rivhit_sync_runs (mode, what, status, created_at) values ('sync', 'products', 'done', now() - interval '40 minutes');
insert into public.rivhit_alerts (kind, since) values ('down', now() - interval '9 hours');
update public.orders set created_at = now() - interval '2 days', approval_at = now() - interval '3 hours', rivhit_pushed_at = now() - interval '179 minutes', rivhit_doc_id = 7003, push_state = 'sent' where id = pg_temp.oid(3);
select pg_temp.eq('and is not told as such', (public._rivhit_alert_next()->>'orders') || (public._rivhit_alert_next()->>'kind'), '0back');

-- ----------------------------------------------------------------------- a flood
insert into public.orders (user_id, approval) select pg_temp.who(7), 'waiting' from generate_series(1, 20);
select pg_temp.eq('20 in an hour', pg_temp.place(7, 30), 'ORDER_TOO_MANY');
update public.orders set created_at = now() - interval '61 minutes' where user_id = pg_temp.who(7);
select pg_temp.eq('later again', pg_temp.place(7, 30), 'ok');

-- ------------------------------------------------------------------------ links
create temp table t (n integer, token text);
grant all on t to authenticated;
select pg_temp.eq('customer', pg_temp.run(6, 'select public.customer_link_new(900)'), 'LINK_FORBIDDEN');
select pg_temp.eq('agent', pg_temp.run(2, 'select public.customer_link_new(900)'), 'LINK_FORBIDDEN');
select pg_temp.eq('closed card, and none', pg_temp.run(1, 'select public.customer_link_new(903)') || pg_temp.run(1, 'select public.customer_link_new(12345)'), 'LINK_NO_CUSTOMERLINK_NO_CUSTOMER');
insert into t select n, pg_temp.run(1, 'select public.customer_link_new(' || c || ')') from (values (1, 900), (2, 900), (3, 901), (4, 902), (5, 904), (6, 904)) v(n, c);
select pg_temp.eq('192 bits, for an address', (select bool_and(token ~ '^[A-Za-z0-9_-]{32}$') || ' ' || count(distinct token) from t), 'true 6');
select pg_temp.eq('the secret is stored nowhere', (select count(*)::text from public.customer_links l, t where l::text like '%' || t.token || '%'), '0');
create function pg_temp.hash(p text) returns text language sql as $$ select encode(sha256(convert_to(p, 'UTF8')), 'hex') $$;
create function pg_temp.find(k integer, p_who text default 'phone') returns jsonb language sql as $$ select public.customer_link_find(pg_temp.hash((select token from t where n = k)), p_who) $$;
create function pg_temp.link(k integer) returns uuid language sql as $$ select id from public.customer_links where token_hash = pg_temp.hash((select token from t where n = k)) $$;
select pg_temp.eq('his account: not that of the manager or the agent with the same card', pg_temp.find(1)->>'user', pg_temp.who(6)::text);
select pg_temp.eq('never one of a worker', (pg_temp.find(4)->>'user'), null);
select pg_temp.eq('name for the new account', (pg_temp.find(5)->>'name') || (pg_temp.find(5)->>'phone'), 'בלי חשבון050-1231111');
select pg_temp.eq('two accounts: the one whose prices the orders have', (select user_id::text from public._order_terms(900)), pg_temp.find(1)->>'user');
select pg_temp.eq('wrong', public.customer_link_find(pg_temp.hash('x'), 'phone')::text, null);
update public.customers set is_active = false where rivhit_id = 901;
select pg_temp.eq('closed since: the same answer', pg_temp.find(3)::text, null);
update public.customers set is_active = true where rivhit_id = 901;
select public.customer_link_find(pg_temp.hash('x' || n), 'thief') from generate_series(1, 25) n;
select pg_temp.eq('guessing', public.customer_link_find(pg_temp.hash('y'), 'thief')::text || pg_temp.find(1, 'thief')::text, '{"busy": true}{"busy": true}');
select pg_temp.eq('another phone does not suffer', (pg_temp.find(1) ? 'user')::text, 'true');
select pg_temp.eq('not more than that is written down', (select n::text from public.customer_link_misses where who = 'thief'), '20');

-- the account that is made for a link
insert into auth.users (id, email, encrypted_password) values (pg_temp.who(9), 'link-9@t.invalid', '');
insert into public.profiles (id, role) values (pg_temp.who(9), 'customer') on conflict (id) do nothing;
select pg_temp.eq('one makes it', public.customer_link_make(pg_temp.link(5), pg_temp.sid(91)), 'go');
select pg_temp.eq('the other waits', public.customer_link_make(pg_temp.link(6), pg_temp.sid(92)), 'wait');
select pg_temp.eq('and cannot bind', public.customer_link_bind(pg_temp.link(6), pg_temp.sid(92), pg_temp.who(9))::text, 'false');
select pg_temp.eq('nor a manager', public.customer_link_bind(pg_temp.link(5), pg_temp.sid(91), pg_temp.who(1))::text, 'false');
select pg_temp.eq('nor somebody who has a card', public.customer_link_bind(pg_temp.link(5), pg_temp.sid(91), pg_temp.who(7))::text, 'false');
select pg_temp.eq('bound', public.customer_link_bind(pg_temp.link(5), pg_temp.sid(91), pg_temp.who(9))::text, 'true');
select pg_temp.eq('card, and the discount of the card', (select rivhit_customer_id || ' ' || discount_percent || role from public.profiles where id = pg_temp.who(9)), '904 7customer');
select pg_temp.eq('the other finds it', public.customer_link_make(pg_temp.link(6), pg_temp.sid(92)) || (pg_temp.find(6)->>'user' = pg_temp.who(9)::text), 'havetrue');

-- a sign-in
select pg_temp.eq('not into another account', public.customer_link_ready(pg_temp.link(1), pg_temp.who(7)) || coalesce(public.customer_link_email(pg_temp.link(1), pg_temp.who(7)), ' -'), 'false -');
select pg_temp.eq('nor that of the manager with this card', public.customer_link_ready(pg_temp.link(1), pg_temp.who(1))::text, 'false');
select pg_temp.eq('ready', public.customer_link_ready(pg_temp.link(1), pg_temp.who(6))::text || public.customer_link_ready(pg_temp.link(5), pg_temp.who(9)), 'truetrue');
create function pg_temp.enter(n integer, s integer) returns void language sql as $$ insert into auth.sessions (id, user_id, created_at) values (pg_temp.sid(s), pg_temp.who(n), now()) $$;
select pg_temp.enter(6, 1), pg_temp.enter(9, 2), pg_temp.enter(7, 3);
select pg_temp.eq('he orders', pg_temp.place(9, 40, '', '', 2) || pg_temp.o(40, 'approval') || pg_temp.o(40, 'customer_name'), 'okwaitingבלי חשבון');
update public.customer_links set hour_n = 30 where id = pg_temp.link(5);
select pg_temp.eq('30 sign-ins in an hour', pg_temp.find(5)::text, '{"busy": true}');
update public.customer_links set hour_at = now() - interval '61 minutes' where id = pg_temp.link(5);
select pg_temp.eq('later again', (pg_temp.find(5) ? 'user')::text || public.customer_link_ready(pg_temp.link(5), pg_temp.who(9)), 'truetrue');
select pg_temp.eq('counted anew', (select hour_n::text from public.customer_links where id = pg_temp.link(5)), '1');

-- ------------------------------------------------------- "ביטול כל הקישורים"
select pg_temp.eq('customer', pg_temp.run(6, 'select public.customer_link_cancel(900)'), 'LINK_FORBIDDEN');
savepoint before_cancel;
-- Whoever has the link set a password, an address and a Google sign-in of his own, and keeps a token that he did not use.
update auth.users set encrypted_password = 'his own', email = 'thief-' || id || '@t.invalid', email_change = 'x@t.invalid', recovery_token = 'unused' where id in (pg_temp.who(6), pg_temp.who(9));
insert into auth.identities (provider_id, user_id, identity_data, provider, created_at) values ('g', pg_temp.who(9), '{"email": "thief@t.invalid"}', 'google', now()), ('e', pg_temp.who(9), '{"email": "thief@t.invalid"}', 'email', now());
-- Two tables that platform.sql does not have (a real project does): made by hand as supabase_admin they are tested too.
create function pg_temp.extra(p text) returns text language plpgsql as $$ declare v text := ''; begin
  if to_regclass('auth.one_time_tokens') is not null and to_regclass('auth.mfa_factors') is not null then execute p into v; end if; return v; end $$;
select pg_temp.extra(format('with a as (insert into auth.one_time_tokens (user_id, token_hash) select id, ''h'' from auth.users where id in (%L, %L)), b as (insert into auth.mfa_factors (user_id) values (%L)) select 1', pg_temp.who(9), pg_temp.who(7), pg_temp.who(9)));
select pg_temp.eq('cancelled, and he needs a new password', pg_temp.run(1, 'select public.customer_link_cancel(900)') || pg_temp.run(1, 'select public.customer_link_cancel(904)'), 'passwordok');
select pg_temp.eq('nothing of his is left', (select string_agg(email || '|' || encrypted_password || '|' || email_change || recovery_token, ' ' order by id) from auth.users where id in (pg_temp.who(6), pg_temp.who(9))), 'k6@t.invalid|| link-9@t.invalid||');
select pg_temp.eq('nor a token or a second factor', nullif(pg_temp.extra(format('select (select count(*) from auth.one_time_tokens) || '' '' || (select count(*) from auth.mfa_factors)')), ''), case when to_regclass('auth.one_time_tokens') is not null and to_regclass('auth.mfa_factors') is not null then '1 0' end);
select pg_temp.eq('no other way in', (select string_agg(provider || ' ' || email, ',') from auth.identities where user_id = pg_temp.who(9)), 'email link-9@t.invalid');
rollback to savepoint before_cancel;
select pg_temp.eq('cancelled', pg_temp.run(1, 'select public.customer_link_cancel(900)'), 'ok');
select pg_temp.eq('all links of this card, no other', (pg_temp.find(1) is null)::text || (pg_temp.find(2) is null) || (pg_temp.find(5) is not null), 'truetruetrue');
select pg_temp.eq('his password is the one he had', (select encrypted_password || ' ' || email from auth.users where id = pg_temp.who(6)), 'hash-6 k6@t.invalid');
select pg_temp.eq('his sessions, no other', (select string_agg(right(id::text, 1), ',' order by id) from auth.sessions where user_id in (pg_temp.who(6), pg_temp.who(7), pg_temp.who(9))), '2,3');
select pg_temp.eq('a token that is still good does not order', pg_temp.place(6, 41, '', '', 1), 'SESSION_ENDED');
select pg_temp.eq('nor read', pg_temp.run(6, 'select public.my_usual()::text', 1), null);
select pg_temp.eq('nor does a token that was on its way', public.customer_link_ready(pg_temp.link(1), pg_temp.who(6))::text || public.customer_link_make(pg_temp.link(1), pg_temp.sid(93)), 'falsegone');
select pg_temp.enter(6, 4);
select pg_temp.eq('with his password he goes on', pg_temp.place(6, 42, '', '', 4), 'ok');
select pg_temp.eq('a link that nobody opened ends nobody', pg_temp.run(1, 'select public.customer_link_new(900)') is not null || pg_temp.run(1, 'select public.customer_link_cancel(900)') || (select count(*) from auth.sessions where user_id = pg_temp.who(6)), 'trueok1');
insert into t select 7, pg_temp.run(1, 'select public.customer_link_new(904)');
select pg_temp.run(1, 'select public.customer_link_cancel(904)');
insert into t select 8, pg_temp.run(1, 'select public.customer_link_new(904)');
select pg_temp.eq('a new link goes to the same account', (pg_temp.find(7) is null)::text || (pg_temp.find(8)->>'user' = pg_temp.who(9)::text) || public.customer_link_ready(pg_temp.link(8), pg_temp.who(9)), 'truetruetrue');

-- ------------------------------------------ the account becomes something else
create function pg_temp.sessions(k integer) returns text language sql as $$ select count(*)::text from auth.sessions where user_id = pg_temp.who(k) $$;
savepoint other;
select pg_temp.enter(9, 11);
select pg_temp.eq('signed in', pg_temp.sessions(9), '1');
update public.profiles set full_name = 'שם חדש' where id = pg_temp.who(9);
select pg_temp.eq('another name changes nothing', pg_temp.sessions(9), '1');
update public.profiles set rivhit_customer_id = 901 where id = pg_temp.who(9);
select pg_temp.eq('another card: he is out', pg_temp.sessions(9), '0');
rollback to savepoint other;
select pg_temp.enter(9, 12);
update public.profiles set role = 'agent' where id = pg_temp.who(9);
select pg_temp.eq('an agent: he is out, and the link is not for him', pg_temp.sessions(9) || coalesce(pg_temp.find(8)->>'user', ' -'), '0 -');
rollback to savepoint other;
select pg_temp.enter(9, 13);
insert into public.staff_access (user_id, level) values (pg_temp.who(9), 'viewer');
select pg_temp.eq('a worker of the count', pg_temp.sessions(9) || public.customer_link_ready(pg_temp.link(8), pg_temp.who(9)), '0false');
rollback to savepoint other;
select pg_temp.enter(9, 14);
insert into public.quote_access (user_id, level) values (pg_temp.who(9), 'worker');
select pg_temp.eq('or of the quotes', pg_temp.sessions(9) || coalesce(pg_temp.find(8)->>'user', ' -'), '0 -');
rollback to savepoint other;
update auth.users set banned_until = now() + interval '1 day' where id = pg_temp.who(9);
select pg_temp.eq('a closed account stays closed', public.customer_link_ready(pg_temp.link(8), pg_temp.who(9))::text, 'false');
rollback to savepoint other;
select pg_temp.eq('he gives himself another card, a role or a discount', pg_temp.run(9, format('update public.profiles set rivhit_customer_id = 900, role = ''manager'', discount_percent = 90 where id = %L returning rivhit_customer_id || role || discount_percent', pg_temp.who(9))), '904customer7');
select pg_temp.eq('he reads other cards, orders or prices', pg_temp.run(9, 'select (select count(*) from public.customers) || '' '' || (select count(*) from public.orders where user_id <> auth.uid()) || '' '' || (select count(*) from public.price_overrides where user_id is not null) || '' '' || (select count(*) from public.profiles where id <> auth.uid())'), '0 0 0 0');

-- --------------------------------------------------------------- what he usually buys
delete from public.orders;
insert into public.collect_types (doc_type, name, role) values (1, 'חשבונית', 'sale') on conflict (doc_type) do update set role = 'sale';
create function pg_temp.bought(n integer, p_card integer, p_day date, p_item integer, p_qty numeric) returns void language plpgsql as $$ begin
  insert into public.collect_docs (doc_type, doc_number, customer_id, doc_date, amount, is_cancelled) values (1, n, p_card, p_day, 100, false) on conflict do nothing;
  insert into public.collect_lines (doc_type, doc_number, line, item_id, name, quantity, price, total) values (1, n, p_item, p_item, 'x', p_qty, 1, 1);
end $$;
select pg_temp.bought(501, 904, '2026-03-01', 99001, 10), pg_temp.bought(502, 904, '2026-04-01', 99001, 24), pg_temp.bought(503, 904, '2026-05-01', 99001, 12),
  pg_temp.bought(501, 904, '2026-03-01', 99003, 5), pg_temp.bought(503, 904, '2026-05-01', 99004, 7), pg_temp.bought(504, 900, '2026-05-01', 99002, 99);
select pg_temp.eq('his, on the site, in whole packs, and nobody else''s', pg_temp.run(9, 'select public.my_usual()::text'), jsonb_build_array(
  jsonb_build_object('id', pg_temp.pid(1), 'times', 3, 'usual', 12, 'last_day', '2026-05-01', 'last', 12), jsonb_build_object('id', pg_temp.pid(4), 'times', 1, 'usual', 12, 'last_day', '2026-05-01', 'last', 12))::text);
select pg_temp.eq('manager, agent, guest', coalesce(pg_temp.run(1, 'select public.my_usual()::text'), '-') || coalesce(pg_temp.run(2, 'select public.my_usual()::text'), '-') || (pg_temp.run(0, 'select public.my_usual()::text') like 'permission denied%'), '--true');
update public.profiles set rivhit_customer_id = null where id = pg_temp.who(7);
select pg_temp.eq('a customer without a card', pg_temp.run(7, 'select public.my_usual()::text'), null);

-- closed to everybody but the server
select pg_temp.eq(f, (pg_temp.run(w, q) like 'permission denied%')::text, 'true') from unnest(array[0, 1, 6]) w, (values
  ('find', 'select public.customer_link_find(''x'', ''y'')::text'), ('make', format('select public.customer_link_make(%L, %L)', pg_temp.oid(1), pg_temp.oid(1))),
  ('bind', format('select public.customer_link_bind(%L, %L, %L)::text', pg_temp.oid(1), pg_temp.oid(1), pg_temp.oid(1))), ('email', format('select public.customer_link_email(%L, %L)', pg_temp.oid(1), pg_temp.oid(1))),
  ('ready', format('select public.customer_link_ready(%L, %L)::text', pg_temp.oid(1), pg_temp.oid(1))), ('close', format('select public._link_close(%L)::text', pg_temp.who(6))), ('account', 'select public._link_account(900)::text'),
  ('links', 'select token_hash from public.customer_links'), ('accounts', 'select email from public.customer_link_accounts'), ('misses', 'select who from public.customer_link_misses'), ('making', 'select token::text from public.customer_link_making')) v(f, q);
select pg_temp.eq('the server may: ' || f, has_function_privilege('service_role', f, 'execute')::text, 'true') from unnest(array['public.customer_link_find(text, text)', 'public.customer_link_make(uuid, uuid)',
  'public.customer_link_bind(uuid, uuid, uuid)', 'public.customer_link_email(uuid, uuid)', 'public.customer_link_ready(uuid, uuid)', 'public.orders_push_due()', 'public.orders_push_claim(uuid, uuid, boolean, boolean)']) f;
\o
select 'ALL CUSTOMER-LINK TESTS PASSED (' || (nextval('passed') - 1) || ' checks)' as result;
rollback;
