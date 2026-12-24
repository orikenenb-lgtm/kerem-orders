-- Tests for supabase/2026-12-discount-stays.sql: a discount that was set by hand stays until the card in Rivhit changes.
-- THROWAWAY database only, with the schema of production (scripts/move/test/platform.sql as the superuser, then
-- old-side.sql as postgres, then as the superuser: drop schema awkward cascade). From the repo root, as postgres:
--   psql ... -v ON_ERROR_STOP=1 -f supabase/tests/discount-stays.test.sql
-- Everything is rolled back at the end.
\set ON_ERROR_STOP 1
set client_min_messages = notice;
begin;

create function pg_temp.ok(p_name text, p_ok boolean) returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'FAIL: %', p_name; end if;
  raise notice 'PASS: %', p_name;
end $$;
create function pg_temp.who(n integer) returns uuid language sql immutable as $$ select ('aaaaaaaa-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.act(p uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', case when p is null then '' else json_build_object('sub', p, 'role', 'authenticated')::text end, true);
  perform set_config('request.jwt.claim.sub', coalesce(p::text, ''), true);
end $$;
-- What the manager does on the site, and what the nightly update of the cards does (rivhit-sync, upsertAll).
create function pg_temp.by_hand(n integer, p numeric) returns void language plpgsql as $$
begin perform pg_temp.act(pg_temp.who(1)); perform public.set_customer_discount(pg_temp.who(n), p); perform pg_temp.act(null); end $$;
create function pg_temp.night(p jsonb) returns void language sql as $$
  insert into public.customers (rivhit_id, name, discount_percent, updated_at)
    select (x->>'id')::int, x->>'name', (x->>'d')::numeric, now() from jsonb_array_elements(p) x
  on conflict (rivhit_id) do update set name = excluded.name, discount_percent = excluded.discount_percent, updated_at = excluded.updated_at
$$;
create function pg_temp.has(n integer) returns numeric language sql as $$ select discount_percent from public.profiles where id = pg_temp.who(n) $$;

insert into auth.users (id, email) select pg_temp.who(i), 'p' || i || '@test' from generate_series(1, 4) i;
insert into public.customers (rivhit_id, name, discount_percent) values (301, 'Card A', 12), (302, 'Card B', 0), (303, 'Card C', null);
insert into public.profiles (id, role, full_name, business_name) values
  (pg_temp.who(1), 'manager', 'Boss', ''), (pg_temp.who(2), 'customer', 'A', 'Shop A'), (pg_temp.who(3), 'customer', 'B', 'Shop B'), (pg_temp.who(4), 'customer', 'C', 'Shop C');
update public.profiles set rivhit_customer_id = 301 where id = pg_temp.who(2);
update public.profiles set rivhit_customer_id = 302 where id = pg_temp.who(3);
update public.profiles set rivhit_customer_id = 303 where id = pg_temp.who(4);
select pg_temp.ok('linking takes the discount of the card', pg_temp.has(2) = 12 and pg_temp.has(3) = 0 and pg_temp.has(4) = 0);

-- ---------------------------------------------------------------- before --
savepoint before_it;
drop trigger if exists trg_propagate_new_card_discount on public.customers;
drop trigger if exists trg_propagate_customer_discount on public.customers;
create trigger trg_propagate_customer_discount after insert or update of discount_percent on public.customers for each row execute function public.propagate_customer_discount();
select pg_temp.by_hand(3, 20);
select pg_temp.night('[{"id":302,"name":"Card B","d":0}]');
select pg_temp.ok('AS IT WAS: 20% by hand are gone after a night in which nothing changed in Rivhit', pg_temp.has(3) = 0);
rollback to before_it;

-- ----------------------------------------------------------------- after --
\ir ../2026-12-discount-stays.sql
\ir ../2026-12-discount-stays.sql
select pg_temp.ok('two triggers, one function', (select count(*) = 2 and count(distinct tgfoid) = 1 and bool_and(tgenabled = 'O') from pg_trigger where tgrelid = 'public.customers'::regclass and tgname like 'trg_propagate%'));

select pg_temp.by_hand(2, 20), pg_temp.by_hand(3, 7.5), pg_temp.by_hand(4, 5);
select pg_temp.night('[{"id":301,"name":"Card A","d":12},{"id":302,"name":"Card B, a new name","d":0},{"id":303,"name":"Card C","d":0}]');
select pg_temp.night('[{"id":301,"name":"Card A","d":12},{"id":302,"name":"Card B, a new name","d":0},{"id":303,"name":"Card C","d":0}]');
select pg_temp.ok('by hand it stays, over a card with a discount, without one, and where it was empty', (pg_temp.has(2), pg_temp.has(3), pg_temp.has(4)) = (20, 7.5, 5));
select pg_temp.ok('and the cards were written', (select name = 'Card B, a new name' from public.customers where rivhit_id = 302));

select pg_temp.night('[{"id":301,"name":"Card A","d":15}]');
select pg_temp.ok('the card changed in Rivhit: that counts, also over one by hand', pg_temp.has(2) = 15 and pg_temp.has(3) = 7.5);
select pg_temp.night('[{"id":301,"name":"Card A","d":0}]');
select pg_temp.ok('a discount that was taken away in Rivhit is taken away here', pg_temp.has(2) = 0);
select pg_temp.by_hand(2, 0), pg_temp.night('[{"id":301,"name":"Card A","d":3}]'), pg_temp.by_hand(2, 0), pg_temp.night('[{"id":301,"name":"Card A","d":3}]');
select pg_temp.ok('0 by hand is a decision too, and stays', pg_temp.has(2) = 0);

-- An account whose card is not in the copy yet (Rivhit was asked directly), and then comes with the night.
update public.profiles set rivhit_customer_id = 304 where id = pg_temp.who(4);
select pg_temp.night('[{"id":304,"name":"Card D","d":9}]');
select pg_temp.ok('a card that comes for the first time gives its discount', pg_temp.has(4) = 9);

-- Another card: the account takes what that card has.
select pg_temp.by_hand(3, 25);
update public.profiles set rivhit_customer_id = 301 where id = pg_temp.who(3);
select pg_temp.ok('a new link takes the discount of the new card, as before', pg_temp.has(3) = 3);

-- The other columns of a card do not touch the discount at all.
select pg_temp.by_hand(3, 11);
update public.customers set is_active = false, agent_id = null where rivhit_id = 301;
select pg_temp.ok('a card that is put away leaves the discount', pg_temp.has(3) = 11);

\echo ALL DISCOUNT-STAYS TESTS PASSED
rollback;
