-- Tests for supabase/2026-12-rocket.sql. THROWAWAY local database only.
-- Every person must get from the new functions exactly what the old calls give
-- HIM: not one row, price or field more or less.
-- Run from the repo root (the rollback is read out of the migration's header):
--   createdb kerem_rocket_test   (Postgres 16+, superuser, extensions pgcrypto + dblink + pg_trgm)
--   psql -d kerem_rocket_test -X -q -v ON_ERROR_STOP=1 -f supabase/tests/rocket.test.sql
-- The first failure stops the run ("FAIL: ..."); success ends with ALL ROCKET TESTS PASSED.
\set ON_ERROR_STOP 1
set client_min_messages = warning;
\o /dev/null
\ir inventory-prod-replica.sql
create extension if not exists pg_trgm schema public;
alter table public.profiles
  add column if not exists email text, add column if not exists business_name text, add column if not exists phone text,
  add column if not exists vat_number text default '', add column if not exists city text default '',
  add column if not exists discount_percent numeric default 0, add column if not exists rivhit_customer_id integer,
  add column if not exists max_discount_percent numeric default 15, add column if not exists rivhit_agent_id integer,
  add column if not exists agent_user_id uuid, add column if not exists agent_source text,
  add column if not exists agent_assigned_at timestamptz;
alter table public.products
  add column if not exists group_id integer, add column if not exists min_order_qty integer default 1,
  add column if not exists order_step integer default 1, add column if not exists sell_by text default 'unit';
create table public.customers (
  id uuid primary key default gen_random_uuid(), rivhit_id integer unique, name text, city text, phone text, email text,
  vat_number text, price_list_id integer, discount_percent numeric default 0, agent_id integer, is_active boolean default true,
  updated_at timestamptz default now());
create table public.orders (id uuid primary key default gen_random_uuid(), user_id uuid);
create table public.order_items (id uuid primary key default gen_random_uuid(), order_id uuid, product_id uuid, unit_price numeric, quantity integer);
create table public.site_settings (key text primary key, value text not null default '');
create table public.price_overrides (id uuid primary key default gen_random_uuid(), product_id uuid not null references public.products(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete cascade, price numeric not null, unique nulls not distinct (product_id, user_id));
create schema if not exists extensions;
create type extensions.http_response as (status integer, content_type text, headers text, content text);
create function extensions.gen_random_bytes(n integer) returns bytea language sql as $$ select public.gen_random_bytes(n) $$;
create extension if not exists dblink schema extensions;
create schema cron;
create table cron.job (jobid serial primary key, jobname text, schedule text, command text);
create function cron.schedule(n text, s text, c text) returns bigint language sql as
  $$ insert into cron.job (jobname, schedule, command) values (n, s, c) returning jobid::bigint $$;
create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname = n returning true $$;
create schema net;
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000)
returns bigint language sql as $$ select 1::bigint $$;

-- The policies as they are on production (read on 2026-12-23).
create function public.is_agent() returns boolean language sql stable security definer set search_path to 'public' as
  $$ select exists (select 1 from public.profiles where id = auth.uid() and role = 'agent') $$;
drop policy profiles_select_own_or_manager on public.profiles;
create policy profiles_select on public.profiles for select
  using (id = auth.uid() or public.is_manager() or (public.is_agent() and role = 'customer' and agent_user_id = auth.uid()));
revoke all on public.profiles from anon;
alter table public.price_overrides enable row level security;
revoke all on public.price_overrides from anon;
create policy price_overrides_read_own on public.price_overrides for select to authenticated using (user_id is null or user_id = auth.uid());
create policy price_overrides_manager_all on public.price_overrides for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'manager'));
alter table public.site_settings enable row level security;
create policy anon_read_public_flags on public.site_settings for select to anon using (key = any ('{prices_include_vat,min_order_total}'));
create policy site_settings_read on public.site_settings for select using (auth.uid() is not null);
create policy site_settings_manager_write on public.site_settings for all using (public.is_manager()) with check (public.is_manager());

\ir ../2026-11-inventory-count.sql
\ir ../2026-11-inventory-item-details.sql
\ir ../2026-11-staff-access.sql
\ir ../2026-12-inventory-server-sync.sql
\ir ../catalog-live.sql
revoke all on function public.search_products(text, integer, integer), public.catalog_categories() from public, anon;

-- ------------------------------------------------------------------ helpers --
create schema t;
create table t.people (who text primary key, id uuid, role text, level text, quotes text);
insert into t.people values
  ('owner',    'aaaaaaaa-0000-0000-0000-000000000001', 'manager',  'owner',         null),
  ('mfull',    'aaaaaaaa-0000-0000-0000-000000000002', 'manager',  'manager_full',  null),
  ('manager',  'aaaaaaaa-0000-0000-0000-000000000003', 'manager',  null,            null),
  ('approver', 'bbbbbbbb-0000-0000-0000-000000000001', 'customer', 'count_approve', 'approver'),
  ('counter',  'bbbbbbbb-0000-0000-0000-000000000002', 'customer', 'count_only',    null),
  ('viewer',   'bbbbbbbb-0000-0000-0000-000000000003', 'customer', 'viewer',        null),
  ('worker',   'bbbbbbbb-0000-0000-0000-000000000004', 'customer', null,            'worker'),
  ('agent',    'dddddddd-0000-0000-0000-000000000001', 'agent',    null,            null),
  ('special',  'cccccccc-0000-0000-0000-000000000001', 'customer', null,            null),
  ('plain',    'cccccccc-0000-0000-0000-000000000002', 'customer', null,            null),
  ('new',      'cccccccc-0000-0000-0000-000000000003', null,       null,            null);  -- signed in, no profile row yet
create table t.passed (n int); insert into t.passed values (0);

create function t.ok(p_name text, p_ok boolean) returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'FAIL: %', p_name; end if;
  update t.passed set n = n + 1;
end $$;
create function t.eq(p_name text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception 'FAIL: % — got [%], want [%]', p_name, left(p_got, 600), left(p_want, 600); end if;
  update t.passed set n = n + 1;
end $$;
-- Runs one statement as that person (or anon / service / nobody) and returns its value.
create function t.run(p_who text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from t.people where who = p_who), ''), true);
  perform set_config('role', case p_who when 'anon' then 'anon' when 'service' then 'service_role' else 'authenticated' end, true);
  execute p_sql into v;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return v;
end $$;
create function t.try(p_who text, p_sql text) returns text language plpgsql as $$
begin
  perform t.run(p_who, p_sql);
  return 'OK';
exception when others then return sqlstate || ' ' || sqlerrm;
end $$;
create function t.denied(p_name text, p_who text, p_sql text) returns void language plpgsql as $$
begin perform t.ok(p_name || ' [' || t.try(p_who, p_sql) || ']', t.try(p_who, p_sql) like '42501 permission denied%'); end $$;
create function t.boot(p_who text, p_have text default null) returns jsonb language sql as
  $$ select t.run(p_who, format('select public.app_bootstrap(%L)', p_have))::jsonb $$;
create function t.snap(p_who text, p_prices boolean, p_have text default null) returns jsonb language sql as
  $$ select t.run(p_who, format('select public.catalog_public_snapshot(%L, %L)', p_prices, p_have))::jsonb $$;
create function t.keys(j jsonb) returns text language sql as $$ select string_agg(k, ',' order by k) from jsonb_object_keys(j) k $$;
grant usage on schema t to public; grant execute on all functions in schema t to public;

-- ----------------------------------------------------------------- fixtures --
insert into auth.users (id, email) select id, who || '@test' from t.people;
insert into public.profiles (id, role, full_name, email, business_name, phone, vat_number, city, discount_percent, max_discount_percent)
  select id, role, initcap(who), who || '@test', 'עסק ' || who, '050-' || who, 'סוד ' || who, 'חיפה', case who when 'special' then 12.5 when 'agent' then null else 0 end,
    case who when 'agent' then 20 else 15 end from t.people where role is not null;
update public.profiles set agent_user_id = (select id from t.people where who = 'agent') where id = (select id from t.people where who = 'plain');
delete from public.staff_access;  -- 2026-11-staff-access.sql made owners of the managers it found
insert into public.staff_access (user_id, level) select id, level from t.people where level is not null;
insert into public.site_settings values ('min_order_total', '3500'), ('enforce_order_rules', 'on'), ('secret_note', 'לא לאף אחד');
insert into public.products (name, price, sku, barcode, category, group_id, picture_link, rotation_override, stock_quantity, is_active, unit_name,
    display_qty, display_name, carton_qty, min_order_qty, order_step, sell_by, rivhit_id, description)
  select 'מוצר ' || lpad((g * 7 % 150)::text, 3, '0') || case when g % 3 = 0 then ' LED' else '' end, round((g * 1.37)::numeric, 2), 'S' || (g % 90), case when g % 4 = 0 then '729' || g else '' end,
    'קטגוריה ' || (g % 7), 10 - g % 7, 'https://example.test/' || g, case when g % 5 = 0 then 180 end, g % 9, g % 11 <> 0, 'יחידה',
    case when g % 2 = 0 then 12 else 1 end, 'מארז', case when g % 6 = 0 then 144 end, 1, 1, case when g % 2 = 0 then 'display' else 'unit' end, 5000 + g, 'תיאור סודי'
  from generate_series(1, 150) g;
-- The awkward ones: equal names, empty fields, no category, a half agora, a price of zero.
insert into public.products (name, price, sku, barcode, category, group_id, picture_link, is_active, unit_name, display_qty, display_name, min_order_qty, order_step, sell_by, rivhit_id) values
  ('כדור', 5, null, null, null, null, null, true, null, null, null, null, null, null, 6001), ('כדור', 6, '', '', '', null, '', true, 'יחידה', 1, '', 1, 1, 'unit', 6002),
  ('כדור', 0.005, 'X1', '', 'בלי מספר', null, '', true, 'יחידה', 1, 'מארז', 6, 6, 'unit', 6003), ('Ball', 0, 'X2', '', 'בלי מספר', null, '', true, 'יחידה', 1, 'מארז', 1, 1, 'unit', 6004),
  ('מוסתר', 99, 'H1', '', 'רק מוסתרים', 1, '', false, 'יחידה', 1, 'מארז', 1, 1, 'unit', 6005);
insert into public.price_overrides (product_id, user_id, price)
  select p.id, w.id, x.price from (values (5001, 'special', 3.33), (5002, 'special', 4), (5002, null, 8.88), (5003, null, 0.005), (5004, 'plain', 1.11), (5005, 'owner', 2.22), (6005, 'special', 1), (6005, null, 2)) x(rivhit, who, price)
  join public.products p on p.rivhit_id = x.rivhit left join t.people w on w.who = x.who;

-- ================================================ 1. before the price quotes --
\ir ../2026-12-rocket.sql
select t.ok('without the quotes functions: null, and the rest is there', t.boot('special')->'quotes' = 'null'
  and jsonb_array_length(t.boot('special')->'catalog'->'products') = (select count(*) from public.products where is_active));
\ir ../2026-12-quotes.sql
insert into public.quote_access (user_id, level) select id, quotes from t.people where quotes is not null;
-- Twice: the second run must change nothing.
create table t.first as select t.boot('special') as b, t.snap('anon', true) as s;
\ir ../2026-12-rocket.sql
select t.ok('second run: the same answers', (t.boot('special') #- '{quotes}') = (b #- '{quotes}') and t.snap('anon', true) = s) from t.first;

-- ============================================ 2. the same as the old calls ---
do $$
declare
  r record; b jsonb; v text;
  cols text := 'id,name,price,sku,barcode,category,picture_link,rotation_override,unit_name,display_qty,display_name,carton_qty,min_order_qty,order_step,sell_by';
  hidden uuid := (select id from public.products where rivhit_id = 6005);
begin
  for r in select * from t.people loop
    b := t.boot(r.who);
    perform t.eq(r.who || ': the parts', t.keys(b), 'catalog,price_overrides,profile,quotes,settings,staff,uid');
    perform t.eq(r.who || ': himself', b->>'uid', r.id::text);
    -- products: the select of /catalog, all pages
    v := t.run(r.who, format('select jsonb_agg(to_jsonb(x) order by x.name, x.id) from (select %s from public.products where is_active) x', cols));
    perform t.eq(r.who || ': products', (b->'catalog'->'products')::text, v);
    perform t.eq(r.who || ': their fields', (select string_agg(distinct t.keys(p), ' / ') from jsonb_array_elements(b->'catalog'->'products') p),
      'barcode,carton_qty,category,display_name,display_qty,id,min_order_qty,name,order_step,picture_link,price,rotation_override,sell_by,sku,unit_name');
    perform t.ok(r.who || ': nothing hidden', position(hidden::text in (b->'catalog')::text) = 0 and position('רק מוסתרים' in b::text) = 0);
    v := t.run(r.who, 'select jsonb_agg(jsonb_build_object(''category'', c.category, ''n'', c.n) order by c.ord) from public.catalog_categories() with ordinality c(category, n, ord)');
    perform t.eq(r.who || ': categories', (b->'catalog'->'categories')::text, v);
    perform t.eq(r.who || ': the parts of the catalogue', t.keys(b->'catalog'), 'categories,products,version');
    -- who he is
    v := t.run(r.who, 'select to_jsonb(x) from (select id, email, full_name, business_name, phone, role, discount_percent, max_discount_percent from public.profiles where id = auth.uid()) x');
    perform t.eq(r.who || ': profile', nullif(b->'profile', 'null')::text, v);
    perform t.eq(r.who || ': staff', (b->'staff')::text, t.run(r.who, 'select public.my_staff_access()'));
    perform t.eq(r.who || ': quotes', (b->'quotes')::text, t.run(r.who, 'select public.my_quote_access()'));
    v := t.run(r.who, 'select jsonb_object_agg(key, value) from public.site_settings where key in (''min_order_total'', ''prices_include_vat'')');
    perform t.eq(r.who || ': settings', (b->'settings')::text, v);
    -- prices: what the row policies give him, without the other people's rows a manager sees
    v := t.run(r.who, 'select coalesce(jsonb_agg(jsonb_build_object(''product_id'', product_id, ''user_id'', user_id, ''price'', price) order by product_id, user_id), ''[]'')
      from public.price_overrides where user_id is null or user_id = auth.uid()');
    perform t.eq(r.who || ': special prices', (b->'price_overrides')::text, v);
    perform t.ok(r.who || ': nobody else''s price', not exists (select 1 from jsonb_array_elements(b->'price_overrides') o where o->>'user_id' <> r.id::text));
    if r.role = 'customer' then
      perform t.eq(r.who || ': the old call without a filter gives the same', v, t.run(r.who,
        'select coalesce(jsonb_agg(jsonb_build_object(''product_id'', product_id, ''user_id'', user_id, ''price'', price) order by product_id, user_id), ''[]'') from public.price_overrides'));
    end if;
    perform t.ok(r.who || ': nothing secret', b::text !~ 'סוד|secret|enforce_order_rules|stock|rivhit|cost_nis|description|updated_at');
  end loop;
end $$;
select t.eq('the expected people get the expected rights', string_agg(who || ':' || coalesce(t.boot(who)->'staff'->>'level', '-') || '/' || coalesce(t.boot(who)->'quotes'->>'level', '-'), ' ' order by who),
  'agent:-/- approver:count_approve/approver counter:count_only/- manager:manager/manager mfull:manager_full/manager new:-/- owner:owner/owner plain:-/- special:-/- viewer:viewer/- worker:-/worker')
  from t.people;
select t.eq('special has two own prices and three for everybody', (select count(*) filter (where o->>'user_id' is not null) || '+' || count(*) filter (where o->>'user_id' is null)
  from jsonb_array_elements(t.boot('special')->'price_overrides') o), '3+3');
select t.ok('no profile row: null, not an error', t.boot('new')->'profile' = 'null');

-- ============================================================= 3. the guests --
create function t.old_public(p_who text, p_fn text) returns jsonb language plpgsql as $$
declare v jsonb := '[]'; off int := 0; part jsonb;
begin
  loop
    part := coalesce(t.run(p_who, format('select jsonb_agg(to_jsonb(x) order by x.ord) from (select f.*, row_number() over () as ord from public.%I(null, ''all'', 60, %s) f) x', p_fn, off))::jsonb, '[]');
    v := v || part; off := off + 60;
    exit when jsonb_array_length(part) < 60;
  end loop;
  return v;
end $$;
do $$
declare who text; prices boolean; s jsonb; old jsonb;
begin
  foreach who in array array['anon', 'special', 'manager'] loop
    foreach prices in array array[false, true] loop
      s := t.snap(who, prices);
      old := t.old_public(who, case when prices then 'catalog_public_prices' else 'catalog_public' end);
      perform t.eq(who || ' ' || prices || ': as many', jsonb_array_length(s->'products')::text, old->0->>'total');
      perform t.eq(who || ' ' || prices || ': the same products and prices',
        (select jsonb_agg(p order by p->>'id') from jsonb_array_elements(s->'products') p)::text,
        (select jsonb_agg(p - '{in_stock,rank,total,ord}'::text[] order by p->>'id') from jsonb_array_elements(old) p)::text);
      perform t.eq(who || ' ' || prices || ': in the same order of names',
        (select string_agg(p->>'name', '|' order by o) from jsonb_array_elements(s->'products') with ordinality e(p, o)),
        (select string_agg(p->>'name', '|' order by o) from jsonb_array_elements(old) with ordinality e(p, o)));
      perform t.eq(who || ' ' || prices || ': the parts', t.keys(s), 'categories,products,settings,version');
      perform t.eq(who || ' ' || prices || ': the fields', (select string_agg(distinct t.keys(p), ' / ') from jsonb_array_elements(s->'products') p),
        'category,id,name,picture_link' || case when prices then ',price' else '' end || ',rotation_override');
      perform t.eq(who || ' ' || prices || ': categories', (s->'categories')::text,
        t.run(who, 'select jsonb_agg(jsonb_build_object(''category'', c.category, ''n'', c.n) order by c.ord) from public.catalog_public_categories() with ordinality c(category, n, ord)'));
      perform t.eq(who || ' ' || prices || ': settings', (s->'settings')::text, '{"min_order_total": "3500"}');
      perform t.ok(who || ' ' || prices || ': nothing secret', s::text !~ 'סוד|secret|enforce_order_rules|stock|rivhit|barcode|sku|מוסתר');
    end loop;
  end loop;
end $$;
select t.eq('a price for everybody replaces the list price', string_agg(p->>'price', ',' order by p->>'price'), '0.005,8.88')
  from jsonb_array_elements(t.snap('anon', true)->'products') p join public.products x on x.id = (p->>'id')::uuid where x.rivhit_id in (5002, 5003);
select t.eq('and one customer''s price is not for guests', p->>'price', '1.37')
  from jsonb_array_elements(t.snap('anon', true)->'products') p join public.products x on x.id = (p->>'id')::uuid where x.rivhit_id = 5001;

-- ============================================================= 4. who may call --
select t.denied('a guest and app_bootstrap', 'anon', 'select public.app_bootstrap()');
select t.denied('service and app_bootstrap', 'service', 'select public.app_bootstrap()');
select t.denied('service and the snapshot', 'service', 'select public.catalog_public_snapshot()');
select t.eq('a token without a user', t.try('nobody', 'select public.app_bootstrap()'), '42501 NOT_SIGNED_IN');
select t.eq('exactly these may execute', string_agg(p.proname || ':' || coalesce(nullif(a.grantee, 0)::regrole::text, 'PUBLIC'), ' ' order by 1),
    'app_bootstrap:authenticated catalog_public_snapshot:anon catalog_public_snapshot:authenticated')
  from pg_proc p, aclexplode(p.proacl) a where p.proname in ('app_bootstrap', 'catalog_public_snapshot') and a.grantee <> p.proowner;
select t.eq('own rights / the owner''s rights, both read only, fixed search path', string_agg(proname || ':' || prosecdef || ':' || provolatile::text || ':' || array_to_string(proconfig, ';'), ' ' order by proname),
  'app_bootstrap:false:s:search_path=public catalog_public_snapshot:true:s:search_path=public') from pg_proc where proname in ('app_bootstrap', 'catalog_public_snapshot');

-- Closing the old price function closes the new one, for the same people.
revoke execute on function public.catalog_public_prices(text, text, integer, integer) from public, anon;
select t.eq('prices closed for guests', t.try('anon', 'select public.catalog_public_snapshot(true)'), '42501 PRICES_CLOSED');
select t.ok('still open for customers', t.try('special', 'select public.catalog_public_snapshot(true)') = 'OK');
select t.ok('without prices still open for guests', t.try('anon', 'select public.catalog_public_snapshot(false)') = 'OK');
begin;
drop function public.catalog_public_prices(text, text, integer, integer);
select t.eq('dropped: closed for everybody', t.try('special', 'select public.catalog_public_snapshot(true)'), '42501 PRICES_CLOSED');
rollback;
grant execute on function public.catalog_public_prices(text, text, integer, integer) to anon;

-- The table itself gets closed for guests: only the functions need it.
revoke all on public.products from anon;
select t.denied('a guest and the table', 'anon', 'select count(*) from public.products');
select t.eq('the snapshot does not need it', t.snap('anon', true)::text, s::text) from t.first;

-- ============================================================= 5. the version --
create function t.versions() returns text language sql as
  $$ select (t.boot('special')->'catalog'->>'version') || ' ' || (t.snap('anon', false)->>'version') || ' ' || (t.snap('anon', true)->>'version') $$;
-- which of the three change: member, public, prices
create function t.moves(p_what text, p_sql text, p_want text) returns void language plpgsql as $$
declare a text[] := string_to_array(t.versions(), ' '); b text[]; got text;
begin
  execute p_sql;
  b := string_to_array(t.versions(), ' ');
  got := concat_ws(',', case when a[1] <> b[1] then 'member' end, case when a[2] <> b[2] then 'public' end, case when a[3] <> b[3] then 'prices' end);
  perform t.eq('version after ' || p_what, got, p_want);
end $$;
select t.eq('the same twice', t.versions(), t.versions());
select t.ok('the same for everybody signed in', (select count(distinct t.boot(who)->'catalog'->>'version') = 1 from t.people));
select t.moves('a sync that changes nothing', 'update public.products set updated_at = now() + interval ''1 day'', price = price, name = name', '');
select t.moves('stock', 'update public.products set stock_quantity = stock_quantity + 5, description = ''אחר''', '');
select t.moves('a price', 'update public.products set price = price + 1 where rivhit_id = 5010', 'member,prices');
select t.moves('a name', 'update public.products set name = name || ''!'' where rivhit_id = 5010', 'member,public,prices');
select t.moves('a photo', 'update public.products set picture_link = ''https://example.test/new'' where rivhit_id = 5010', 'member,public,prices');
select t.moves('a turned photo', 'update public.products set rotation_override = 90 where rivhit_id = 5010', 'member,public,prices');
select t.moves('a category', 'update public.products set category = ''קטגוריה 0'' where rivhit_id = 5010', 'member,public,prices');
select t.moves('the order of the categories', 'update public.products set group_id = 1 where category = ''קטגוריה 0''', 'member,public,prices');
select t.moves('a hidden product', 'update public.products set is_active = false where rivhit_id = 5012', 'member,public,prices');
select t.moves('a hidden product changes', 'update public.products set price = 1, name = ''x'' where not is_active', '');
select t.moves('a code', 'update public.products set sku = ''N9'' where rivhit_id = 5013', 'member');
select t.moves('a pack', 'update public.products set display_qty = 6, order_step = 6 where rivhit_id = 5013', 'member');
select t.moves('a price for everybody', format('insert into public.price_overrides (product_id, price) select id, 7 from public.products where rivhit_id = 5014'), 'prices');
select t.moves('a price for one customer', format('insert into public.price_overrides (product_id, user_id, price) select id, %L, 7 from public.products where rivhit_id = 5015', (select id from t.people where who = 'special')), '');

-- What the browser has already is not sent again, and everything else is.
do $$
declare b jsonb := t.boot('special'); u jsonb := t.boot('special', b->'catalog'->>'version'); s jsonb; prices boolean;
begin
  perform t.eq('unchanged', (u->'catalog')::text, format('{"version": "%s", "unchanged": true}', b->'catalog'->>'version'));
  perform t.eq('and the rest is the same', (u - 'catalog')::text, (b - 'catalog')::text);
  perform t.ok('a small answer', length(u::text) < 3000);
  perform t.eq('another version: everything', t.boot('special', 'old:1')::text, b::text);
  foreach prices in array array[false, true] loop
    s := t.snap('anon', prices);
    perform t.eq('unchanged, public', t.snap('anon', prices, s->>'version')::text, format('{"version": "%s", "settings": {"min_order_total": "3500"}, "unchanged": true}', s->>'version'));
    perform t.eq('the version of the other list does not fit', t.snap('anon', prices, t.snap('anon', not prices)->>'version')::text, s::text);
  end loop;
end $$;
select t.ok('a new special price arrives with "unchanged"', (t.boot('special', t.boot('special')->'catalog'->>'version')->'price_overrides')::text like '%"price": 7,%');

-- An empty shop is an answer, not an error.
begin;
update public.products set is_active = false;
select t.eq('no products', ((t.boot('plain')->'catalog') - 'version')::text, '{"products": [], "categories": []}');
select t.eq('no products, public', (t.snap('anon', true) - 'version')::text, '{"products": [], "settings": {"min_order_total": "3500"}, "categories": []}');
delete from public.site_settings;
select t.eq('no settings', t.boot('plain')->>'settings', '{}');
rollback;

-- ================================================== 6. roll back, put it back --
create table t.before as select t.boot('special') as b, t.snap('anon', true) as s;
\set rollback `sed -n '/^-- >>> rollback/,/^-- <<< rollback/p' supabase/2026-12-rocket.sql | sed -e '/rollback$/d' -e 's/^-- \{0,1\}//'`
select t.ok('rollback text was found (run from the repo root)', length(:'rollback') > 100);
:rollback
select t.ok('both are gone, the old calls stay', to_regproc('public.app_bootstrap') is null and to_regproc('public.catalog_public_snapshot') is null
  and to_regproc('public.catalog_public_prices') is not null and to_regproc('public.my_staff_access') is not null);
\ir ../2026-12-rocket.sql
select t.ok('installed again: the same answers', t.boot('special') = b and t.snap('anon', true) = s) from t.before;

\o
\pset tuples_only on
select 'ALL ROCKET TESTS PASSED — ' || n || ' checks' from t.passed;
