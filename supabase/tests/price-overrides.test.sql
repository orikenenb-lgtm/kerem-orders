-- Tests for public.set_price_override: supabase/price-overrides.sql (the function of before) and
-- supabase/2026-12-walk-lists.sql (a price for one customer keeps the prices of the others).
-- THROWAWAY local database only, Postgres 14 or later:
--   createdb kerem_prices_test
--   psql -d kerem_prices_test -X -q -v ON_ERROR_STOP=1 -f supabase/tests/price-overrides.test.sql
-- The first failure stops the run ("FAIL: ..."); success ends with ALL PRICE OVERRIDE TESTS PASSED.
\set ON_ERROR_STOP 1
set client_min_messages = warning;
\ir inventory-prod-replica.sql

create table public.price_overrides (id uuid primary key default gen_random_uuid(), product_id uuid not null references public.products(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete cascade, price numeric not null, updated_by uuid references public.profiles(id), updated_at timestamptz default now());
-- Partial, as on production (docs/DECISIONS.md, D-011).
create unique index price_overrides_global on public.price_overrides (product_id) where user_id is null;
create unique index price_overrides_customer on public.price_overrides (product_id, user_id) where user_id is not null;
-- The policies as they are on production (read on 2026-12-23, supabase/tests/rocket.test.sql).
alter table public.price_overrides enable row level security;
revoke all on public.price_overrides from anon;
create policy price_overrides_read_own on public.price_overrides for select to authenticated using (user_id is null or user_id = auth.uid());
create policy price_overrides_manager_all on public.price_overrides for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'manager'));

\ir ../price-overrides.sql

create schema t;
grant usage on schema t to authenticated, anon;
create function t.ok(what text, yes boolean) returns void language plpgsql as $$
begin
  if yes is not true then raise exception 'FAIL: %', what; end if;
  raise notice 'PASS: %', what;
end $$;
/** What is set for product 1, as "name=price", the price for everybody first. */
create function t.prices(p int default 1) returns text language sql stable security definer as $$
  select coalesce(string_agg(coalesce(f.full_name, '*') || '=' || trim_scale(o.price), ' ' order by f.full_name nulls first), '')
  from public.price_overrides o left join public.profiles f on f.id = o.user_id
  where o.product_id = ('11111111-0000-0000-0000-00000000000' || p)::uuid
$$;
/** The error of a call: code, message, hint. */
create function t.err(call text) returns text language plpgsql as $$
declare c text; m text; h text;
begin
  execute call;
  return 'no error';
exception when others then
  get stacked diagnostics c = returned_sqlstate, m = message_text, h = pg_exception_hint;
  return c || ' ' || m || ' [' || h || ']';
end $$;
create function t.be(who text) returns void language sql as $$ select set_config('request.jwt.claim.sub', coalesce((select id::text from public.profiles where full_name = who), ''), false) $$;
grant execute on all functions in schema t to authenticated, anon;

insert into auth.users (id, email) select ('aaaaaaaa-0000-0000-0000-00000000000' || n)::uuid, n || '@test' from generate_series(1, 4) n;
insert into public.profiles (id, role, full_name) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'manager', 'boss'), ('aaaaaaaa-0000-0000-0000-000000000002', 'customer', 'north'),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'customer', 'child'), ('aaaaaaaa-0000-0000-0000-000000000004', 'customer', 'toys');
insert into public.products (id, name, price) values ('11111111-0000-0000-0000-000000000001', 'one', 30), ('11111111-0000-0000-0000-000000000002', 'two', 10);

set client_min_messages = notice;
\set boss '\'aaaaaaaa-0000-0000-0000-000000000001\''
\set north '\'aaaaaaaa-0000-0000-0000-000000000002\''
\set child '\'aaaaaaaa-0000-0000-0000-000000000003\''
\set toys '\'aaaaaaaa-0000-0000-0000-000000000004\''
\set one '\'11111111-0000-0000-0000-000000000001\''
\set two '\'11111111-0000-0000-0000-000000000002\''
\o /dev/null

-- ------------------------------------------------- the function of before ---
select t.be('boss');
set role authenticated;
select public.set_price_override(:one, 24, array[:north]::uuid[]);
select public.set_price_override(:one, 20, array[:child]::uuid[]);
select t.ok('BEFORE: a price for one customer deletes the price of another (this is what is repaired)', t.prices() = 'child=20');
select t.ok('BEFORE: an empty list is refused without a hint, and nothing is touched',
  t.err(format('select public.set_price_override(%L, 0, ''{}'')', :one)) = '22023 no customers selected []' and t.prices() = 'child=20');

-- What the page does as long as that function is there: the rows of these customers, and no others, by itself.
with had as (update public.price_overrides set price = 21, updated_by = :boss where product_id = :one and user_id in (:child, :north) returning user_id)
select t.ok('the page alone, under the policies: whoever has a price', (select string_agg(user_id::text, ',') from had) = :child);
insert into public.price_overrides (product_id, user_id, price, updated_by) values (:one, :north, 21, :boss);
select t.ok('the page alone: and whoever has none', t.prices() = 'child=21 north=21');
delete from public.price_overrides where user_id = :north;
reset role;
select t.be('north');
set role authenticated;
with had as (update public.price_overrides set price = 1 returning user_id) select t.ok('a customer changes nobody''s price by hand', not exists (select 1 from had));
select t.ok('a customer gives himself no price by hand', t.err(format('insert into public.price_overrides (product_id, user_id, price) values (%L, %L, 1)', :one, :north)) like '42501%');
reset role;
select t.ok('nothing was changed', t.prices() = 'child=21');

-- ------------------------------------------------------- the new function ---
set client_min_messages = warning;
\ir ../2026-12-walk-lists.sql
\ir ../2026-12-walk-lists.sql
set client_min_messages = notice;
truncate public.price_overrides;
select t.be('boss');
set role authenticated;

select t.ok('one customer: 1 row', public.set_price_override(:one, 24, array[:north]::uuid[]) = 1);
select t.ok('another customer, another price', public.set_price_override(:one, 20, array[:child]::uuid[]) = 1);
select t.ok('BOTH HAVE THEIR OWN PRICE', t.prices() = 'child=20 north=24');
select t.ok('a third and the first together', public.set_price_override(:one, 22.505, array[:toys, :north]::uuid[]) = 2);
select t.ok('they have the new price, rounded to agorot, and the second keeps his', t.prices() = 'child=20 north=22.51 toys=22.51');
select t.ok('for everybody', public.set_price_override(:one, 25) = 1);
select t.ok('and once more, with null written out', public.set_price_override(:one, 26, null) = 1);
select t.ok('one price for everybody, and theirs stay', t.prices() = '*=26 child=20 north=22.51 toys=22.51');
select t.ok('a customer again: the price for everybody stays', public.set_price_override(:one, 19, array[:child]::uuid[]) = 1);
select t.ok('… and these are the prices now', t.prices() = '*=26 child=19 north=22.51 toys=22.51');
select t.ok('the same one twice, and nobody: he counts once', public.set_price_override(:one, 18, array[:child, null, :child]::uuid[]) = 1);
select t.ok('… and these are the prices now', t.prices() = '*=26 child=18 north=22.51 toys=22.51');
select t.ok('₪0 is a price', public.set_price_override(:one, 0, array[:child]::uuid[]) = 1);
select t.ok('… and these are the prices now', t.prices() = '*=26 child=0 north=22.51 toys=22.51');
select t.ok('another product is not touched', public.set_price_override(:two, 7, array[:north]::uuid[]) = 1);
select t.ok('… and these are the prices now', t.prices(2) = 'north=7' and t.prices() = '*=26 child=0 north=22.51 toys=22.51');
select t.ok('who set it is written down', not exists (select 1 from public.price_overrides where updated_by is distinct from :boss));

select t.ok('an empty list is refused, and says which function this is', t.err(format('select public.set_price_override(%L, 0, ''{}'')', :one)) = '22023 no customers selected [only_these_customers]');
select t.ok('a list of nobody as well', t.err(format('select public.set_price_override(%L, 5, array[null]::uuid[])', :one)) = '22023 no customers selected [only_these_customers]');
select t.ok('below zero', t.err(format('select public.set_price_override(%L, -1, array[%L]::uuid[])', :one, :north)) like '22023 invalid price%');
select t.ok('no price', t.err(format('select public.set_price_override(%L, null, array[%L]::uuid[])', :one, :north)) like '22023 invalid price%');
select t.ok('a product that does not exist', t.err(format('select public.set_price_override(%L, 5, array[%L]::uuid[])', gen_random_uuid(), :north)) like '23503 unknown product%');
select t.ok('one of the customers does not exist: nobody gets the price', t.err(format('select public.set_price_override(%L, 5, array[%L, %L]::uuid[])', :one, :north, gen_random_uuid())) like '23503%');
select t.ok('after all these refusals every price is as it was', t.prices() = '*=26 child=0 north=22.51 toys=22.51' and t.prices(2) = 'north=7');
reset role;

select t.be('north');
set role authenticated;
select t.ok('a customer may not', t.err(format('select public.set_price_override(%L, 1, array[%L]::uuid[])', :one, :north)) like '42501 not authorized%');
select t.ok('nor ask which one it is', t.err(format('select public.set_price_override(%L, 0, ''{}'')', :one)) like '42501 not authorized%');
reset role;
set role anon;
select t.ok('a guest may not even call it', t.err(format('select public.set_price_override(%L, 1)', :one)) like '42501 permission denied for function%');
reset role;
select t.ok('nothing was changed', t.prices() = '*=26 child=0 north=22.51 toys=22.51');
select t.ok('the rights and the search path are those of before', (select prosecdef and proconfig = array['search_path=public'] and proacl::text not like '%anon=%' and proacl::text not like '{=%' and proacl::text not like '%,=%' and proacl::text like '%authenticated=X%'
  from pg_proc where oid = 'public.set_price_override(uuid, numeric, uuid[])'::regprocedure));
select t.ok('there is still one function of this name', (select count(*) from pg_proc where proname = 'set_price_override') = 1);

-- ------------------------------------------------------------ the way back ---
set client_min_messages = warning;
\ir ../price-overrides.sql
set client_min_messages = notice;
select t.be('boss');
set role authenticated;
select t.ok('the way back: the page sees by the hint that the old one is here', t.err(format('select public.set_price_override(%L, 0, ''{}'')', :one)) = '22023 no customers selected []');
reset role;
\o
\echo 'ALL PRICE OVERRIDE TESTS PASSED'
