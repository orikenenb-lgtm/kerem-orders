-- Tests for supabase/2026-12-walk-owner.sql, and for what the management screens rely on in the functions before it.
-- THROWAWAY database only, with the schema of production (scripts/move/test/platform.sql as the superuser, then
-- old-side.sql as postgres, then as the superuser: drop schema awkward cascade). From the repo root, as postgres:
--   psql ... -v ON_ERROR_STOP=1 -f supabase/tests/walk-owner.test.sql
-- Everything is rolled back at the end.
\set ON_ERROR_STOP 1
set client_min_messages = notice;
begin;

create function pg_temp.ok(p_name text, p_ok boolean) returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'FAIL: %', p_name; end if;
  raise notice 'PASS: %', p_name;
end $$;
-- As a signed-in user, through the policies, like the site.
create function pg_temp.who(n integer) returns uuid language sql immutable as $$ select ('aaaaaaaa-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.act(p uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p::text, true);
end $$;
grant execute on all functions in schema pg_temp to authenticated;
-- In production (backups/schema-before.sql), but not in old-side.sql: the manager changes the accounts of others.
drop policy if exists profiles_manager_update on public.profiles;
create policy profiles_manager_update on public.profiles for update using (is_manager()) with check (is_manager());

insert into auth.users (id, email) select pg_temp.who(i), 'p' || i || '@test' from generate_series(1, 6) i;
insert into public.customers (rivhit_id, name, discount_percent, agent_id) values (301, 'Card A', 12, null), (302, 'Card B', 0, 12), (303, 'Card C', 15, 77);
insert into public.profiles (id, role, full_name, business_name, max_discount_percent, rivhit_agent_id) values
  (pg_temp.who(1), 'manager', 'Boss', '', 15, null), (pg_temp.who(2), 'agent', 'Yossi', '', 10, 12), (pg_temp.who(3), 'customer', 'A', 'Shop A', 15, null),
  (pg_temp.who(4), 'customer', 'B', 'Shop B', 15, null), (pg_temp.who(5), 'agent', 'Dana', '', 10, null), (pg_temp.who(6), 'customer', 'C', 'Shop C', 15, null);
update public.profiles set agent_user_id = pg_temp.who(2), agent_source = 'manager' where id in (pg_temp.who(3), pg_temp.who(4));
insert into public.orders (id, user_id, contact_name, total) select ('bbbbbbbb-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, pg_temp.who(i), 'order of ' || i, 100 from generate_series(3, 6) i;
insert into public.order_items (order_id, product_name, unit_price, quantity) select o.id, 'Ball', 10, 10 from public.orders o where o.contact_name like 'order of %';

-- What each of them reads: orders, their lines, profiles.
create function pg_temp.reads(n integer) returns text language plpgsql as $$
declare r text;
begin
  perform pg_temp.act(pg_temp.who(n));
  set local role authenticated;
  select (select count(*) from public.orders where contact_name like 'order of %') || ' ' || (select count(*) from public.order_items i join public.orders o on o.id = i.order_id where o.contact_name like 'order of %')
    || ' ' || (select count(*) from public.profiles where id in (select pg_temp.who(i) from generate_series(1, 6) i)) into r;
  reset role;
  return r;
end $$;

-- ---------------------------------------------------------------- before --
select pg_temp.ok('a working agent reads the orders of his two customers', pg_temp.reads(2) = '2 2 3');
select pg_temp.ok('the manager reads everything', pg_temp.reads(1) = '4 4 6');
select pg_temp.ok('a customer reads his own', pg_temp.reads(3) = '1 1 1');
select pg_temp.ok('an agent without customers reads his own only', pg_temp.reads(5) = '1 1 1');

-- "ביטול הרשאת סוכן", as the page sends it: the role and, new, the Rivhit number.
savepoint demoted;
do $$ begin perform pg_temp.act(pg_temp.who(1)); end $$;
set local role authenticated;
update public.profiles set role = 'customer', max_discount_percent = 10, rivhit_agent_id = null where id = pg_temp.who(2);
reset role;
select pg_temp.ok('the page took his right and his number away', (select role = 'customer' and rivhit_agent_id is null from public.profiles where id = pg_temp.who(2)));
select pg_temp.ok('THE HOLE: he does not see their cards any more, but still reads their orders', pg_temp.reads(2) = '2 2 1');

-- ----------------------------------------------------------------- after --
\ir ../2026-12-walk-owner.sql
\ir ../2026-12-walk-owner.sql
select pg_temp.ok('closed: whoever is no agent any more reads nothing of theirs', pg_temp.reads(2) = '0 0 1');
select pg_temp.ok('the manager still reads everything', pg_temp.reads(1) = '4 4 6');
select pg_temp.ok('a customer still reads his own', pg_temp.reads(3) = '1 1 1' and pg_temp.reads(6) = '1 1 1');
do $$ begin perform pg_temp.act(null); end $$;
select pg_temp.ok('nobody signed in: no', not public.is_my_customer(pg_temp.who(3)));
select pg_temp.ok('the same rights as before', has_function_privilege('authenticated', 'public.is_my_customer(uuid)', 'execute') and not has_function_privilege('anon', 'public.is_my_customer(uuid)', 'execute')
  and (select prosecdef and provolatile = 's' and proconfig = '{search_path=public}' and pg_get_userbyid(proowner) = 'postgres' from pg_proc where oid = 'public.is_my_customer(uuid)'::regprocedure));

-- His number is free: the next agent takes it, and with it the customers whose card has it (not those set by hand).
do $$ begin perform pg_temp.act(pg_temp.who(1)); end $$;
set local role authenticated;
update public.profiles set rivhit_customer_id = 302 where id = pg_temp.who(6);
select pg_temp.ok('the next agent gets the number', public.set_agent_rivhit_number(pg_temp.who(5), 12) = 1);
reset role;
select pg_temp.ok('and reads the orders of the customer that came with it', pg_temp.reads(5) = '2 2 2');
do $$ begin perform pg_temp.act(pg_temp.who(1)); end $$;
set local role authenticated;
select public.set_customer_agent(pg_temp.who(3), pg_temp.who(5));
reset role;
select pg_temp.ok('and of the one that the manager gives to him by hand', pg_temp.reads(5) = '3 3 3');
rollback to demoted;

\ir ../2026-12-walk-owner.sql
select pg_temp.ok('a working agent reads as before', pg_temp.reads(2) = '2 2 3');
-- The manager himself can be the one who is written on a customer.
do $$ begin perform pg_temp.act(pg_temp.who(1)); end $$;
update public.profiles set agent_user_id = pg_temp.who(1) where id = pg_temp.who(4);
select pg_temp.ok('a manager with customers of his own', public.is_my_customer(pg_temp.who(4)) and not public.is_my_customer(pg_temp.who(3)));

-- ------------------------------------------- what the screens rely on --
-- The number that the page got stuck on: without the new line in the page the next agent is refused.
do $$ begin
  update public.profiles set role = 'customer' where id = pg_temp.who(2);
  perform pg_temp.act(pg_temp.who(1));
  begin perform public.set_agent_rivhit_number(pg_temp.who(5), 12); raise exception 'not refused';
  exception when others then perform pg_temp.ok('a number that stays with him blocks the next one: ' || sqlerrm, sqlerrm like '%כבר משויך למשתמש אחר%'); end;
  update public.profiles set role = 'agent' where id = pg_temp.who(2);
end $$;

-- A link gives the account the discount of the card in the same moment, and the row that comes back has it.
create temp table got (what text, percent numeric) on commit drop;
grant all on got to authenticated;
set local role authenticated;
with changed as (update public.profiles set rivhit_customer_id = 303 where id = pg_temp.who(3) returning discount_percent) insert into got select 'linked', discount_percent from changed;
with changed as (update public.profiles set rivhit_customer_id = null where id = pg_temp.who(3) returning discount_percent) insert into got select 'taken away', discount_percent from changed;
reset role;
select pg_temp.ok('linking returns the discount of the card', (select percent from got where what = 'linked') = 15);
select pg_temp.ok('taking the card away leaves it', (select percent from got where what = 'taken away') = 15);
-- The wrong card: it takes the discount that he had, and leaves its agent there. The page says both.
set local role authenticated;
select public.set_customer_discount(pg_temp.who(6), 12);
with changed as (update public.profiles set rivhit_customer_id = 302 where id = pg_temp.who(6) returning discount_percent) insert into got select 'wrong card', discount_percent from changed;
update public.profiles set rivhit_customer_id = null where id = pg_temp.who(6);
reset role;
select pg_temp.ok('a card without a discount takes away the 12% that he had, and they do not come back with it', (select percent from got where what = 'wrong card') = 0 and (select discount_percent = 0 from public.profiles where id = pg_temp.who(6)));
select pg_temp.ok('its agent stays, as "rivhit"', (select agent_user_id = pg_temp.who(2) and agent_source = 'rivhit' and rivhit_customer_id is null from public.profiles where id = pg_temp.who(6)));

-- The discount: one way in, held to its limits, and written down with a name.
set local role authenticated;
select pg_temp.ok('7.5 is a discount', public.set_customer_discount(pg_temp.who(3), 7.5) = 7.5);
reset role;
select pg_temp.ok('and it is in the log, with who did it', (select count(*) = 1 from public.discount_changes where customer_id = pg_temp.who(3) and changed_by = pg_temp.who(1) and old_percent = 15 and new_percent = 7.5));
do $$ declare x numeric; begin
  foreach x in array array[100, 150, -5] loop
    begin perform public.set_customer_discount(pg_temp.who(3), x); raise exception 'not refused';
    exception when others then perform pg_temp.ok(x || ' is refused: ' || sqlerrm, sqlerrm like 'ההנחה חייבת%'); end;
  end loop;
  begin perform public.set_customer_discount(pg_temp.who(2), 5); raise exception 'not refused';
  exception when others then perform pg_temp.ok('an agent has none: ' || sqlerrm, sqlerrm like 'אפשר להגדיר הנחה ללקוח בלבד%'); end;
end $$;

-- "חזרה לשיוך לפי רווחית" when the card has no agent of ours: the same one stays. So the page shows no button then.
update public.profiles set rivhit_customer_id = 301, agent_user_id = pg_temp.who(2), agent_source = 'manager' where id = pg_temp.who(3);
select pg_temp.ok('nothing to go back to: the same agent is answered', public.release_customer_agent(pg_temp.who(3)) = pg_temp.who(2));
select pg_temp.ok('and called "pulled" from now on', (select agent_source = 'pulled' from public.profiles where id = pg_temp.who(3)));

-- NOT changed here but in 2026-12-discount-stays.sql (finding owner-main-8), with a test of its own: every write of the
-- cards, also when nothing changed in Rivhit, put the discount of the card over the one that was set by hand.
select public.set_customer_discount(pg_temp.who(3), 20);
insert into public.customers (rivhit_id, name, discount_percent) values (301, 'Card A', 12) on conflict (rivhit_id) do update set name = excluded.name, discount_percent = excluded.discount_percent;
select pg_temp.ok('20% by hand after the next update of the customers: 12% again, or with the later file still 20%', (select discount_percent = case when exists (select 1 from pg_trigger where tgname = 'trg_propagate_new_card_discount') then 20 else 12 end from public.profiles where id = pg_temp.who(3)));

\echo ALL WALK-OWNER TESTS PASSED
rollback;
