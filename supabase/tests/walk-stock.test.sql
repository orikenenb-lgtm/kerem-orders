-- Tests for supabase/2026-12-walk-stock.sql. THROWAWAY local database only.
-- Run from the repo root (the file is read once more to try what it refuses):
--   createdb kerem_walk_stock   (Postgres 16, superuser, extensions pgcrypto + dblink)
--   psql -d kerem_walk_stock -X -q -v ON_ERROR_STOP=1 -f supabase/tests/walk-stock.test.sql
-- The first failure stops the run ("FAIL: ..."); success ends with ALL WALK-STOCK TESTS PASSED.
-- With  -v old=1  the new file is left out: the same checks against what was there before. They must fail.
\set ON_ERROR_STOP 1
set client_min_messages = warning;
\o /dev/null
\ir inventory-prod-replica.sql
-- What the files below expect to find (like quotes.test.sql).
alter table public.profiles
  add column if not exists email text, add column if not exists business_name text,
  add column if not exists discount_percent numeric default 0, add column if not exists rivhit_customer_id integer,
  add column if not exists max_discount_percent numeric default 15, add column if not exists rivhit_agent_id integer,
  add column if not exists agent_user_id uuid, add column if not exists agent_source text,
  add column if not exists agent_assigned_at timestamptz;
alter table public.products add column if not exists in_stock boolean default true;
create table public.customers (
  id uuid primary key default gen_random_uuid(), rivhit_id integer unique, name text, city text, phone text, email text,
  vat_number text, price_list_id integer, discount_percent numeric default 0, agent_id integer, is_active boolean default true,
  updated_at timestamptz default now());
create table public.collections (id uuid primary key default gen_random_uuid(), name text not null, slug text not null unique,
  is_active boolean not null default true, show_prices boolean not null default true, discount_percent numeric not null default 0);
create table public.collection_products (collection_id uuid references public.collections(id), product_id uuid references public.products(id),
  sort_order integer default 0, primary key (collection_id, product_id));
create table public.price_overrides (product_id uuid not null, user_id uuid, price numeric not null);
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
\ir ../2026-11-inventory-count.sql
\ir ../2026-11-inventory-item-details.sql
\ir ../2026-11-staff-access.sql
\ir ../2026-12-inventory-server-sync.sql
\ir ../2026-12-quotes.sql
\ir ../collections.sql

create schema t;
create table t.rights as select p.oid::regprocedure::text as sig, p.proacl::text as acl, p.prosecdef as definer, p.provolatile as vol, p.proconfig::text as cfg, pg_get_function_result(p.oid) as res
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('inv_search', 'inv_export_count', 'quotes_search', 'quotes_customers', 'quotes_products', 'catalog_collection');
\if :{?old}
\else
-- Twice: the second run must change nothing.
\ir ../2026-12-walk-stock.sql
\ir ../2026-12-walk-stock.sql
\endif

-- ------------------------------------------------------------------ helpers --
create table t.people (who text primary key, id uuid);
insert into t.people values ('owner', 'aaaaaaaa-0000-0000-0000-000000000001'), ('counter', 'bbbbbbbb-0000-0000-0000-000000000002'),
  ('viewer', 'bbbbbbbb-0000-0000-0000-000000000003'), ('customer', 'cccccccc-0000-0000-0000-000000000001');
create table t.passed (n int); insert into t.passed values (0);
create function t.eq(p_name text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception 'FAIL: % — got [%], want [%]', p_name, p_got, p_want; end if;
  update t.passed set n = n + 1;
end $$;
-- One statement as that person ('anon' = nobody signed in): its value, or the refusal.
create function t.run(p_who text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from t.people where who = p_who), ''), true);
  perform set_config('role', case p_who when 'anon' then 'anon' else 'authenticated' end, true);
  begin execute p_sql into v; exception when others then v := sqlerrm; end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return v;
end $$;
-- The names that come back, in the order they come.
create function t.inv(p_q text, p_who text default 'counter') returns text language sql as
  $$ select t.run(p_who, format('select string_agg(name, ''|'') from public.inv_search(%L)', p_q)) $$;
create function t.quo(p_q text, p_filter text default 'open') returns text language sql as
  $$ select t.run('owner', format('select string_agg(x->>''number'', '','') from public.quotes_search(%L, null, null, %L) x', p_q, p_filter)) $$;
create function t.col(p_q text) returns text language sql as
  $$ select t.run('anon', format('select string_agg(coalesce(name, ''-''), ''|'') || '' of '' || max(total) from public.catalog_collection(''link'', %L)', p_q)) $$;
grant usage on schema t to public; grant execute on all functions in schema t to public;

-- ----------------------------------------------------------------- fixtures --
insert into auth.users (id, email) select id, who || '@test' from t.people;
insert into public.profiles (id, role, full_name) select id, case who when 'owner' then 'manager' else 'customer' end, who from t.people;
insert into public.staff_access (user_id, level) values ('aaaaaaaa-0000-0000-0000-000000000001', 'owner'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'count_only'), ('bbbbbbbb-0000-0000-0000-000000000003', 'viewer')
  on conflict (user_id) do update set level = excluded.level;
insert into public.products (id, name, sku, barcode, rivhit_id, stock_quantity, is_active, price, category) values
  ('11111111-0000-0000-0000-000000000001', 'בוב ספוג  ענק  בבליסטר 180 יח', '6956102400111', '',              101, 10, true,  12, 'בובות'),
  ('11111111-0000-0000-0000-000000000002', 'לגו נינג''ה  ענק 1/4  קרטון 72', '6956102472000', null,           102, 20, true,  40, 'לגו'),
  ('11111111-0000-0000-0000-000000000003', 'לגו פרחים 1/12',                 '7290000002072', '00777',        103, 30, true,  15, 'לגו'),
  ('11111111-0000-0000-0000-000000000004', 'כדור 45 ס"מ',                    null,            null,           104,  5, true,   9, 'כדורים'),
  ('11111111-0000-0000-0000-000000000005', 'כדור ישן, גדול (אדום) 50%_א',    '6928810168960', '',              105,  1, false,  9, 'ניגמרים'),
  ('11111111-0000-0000-0000-000000000006', 'לגו בלי קישור לרווחית',          '6928810168961', '',             null,  1, true,   9, 'לגו'),
  ('11111111-0000-0000-0000-000000000007', null,                             '6928810168962', null,           107,  1, true,   9, null);
insert into public.collections (id, name, slug) values ('22222222-0000-0000-0000-000000000001', 'רשימה', 'link');
insert into public.collection_products (collection_id, product_id, sort_order)
  select '22222222-0000-0000-0000-000000000001', id, rivhit_id from public.products where rivhit_id between 101 and 105;
insert into public.quotes (number, customer_id, customer_name, phone, doc_date, comments) values
  (7001, 1, 'צעצועי  הצפון  בע"מ', '054-1112233', '2026-12-20', E'דחוף 50%\r\nלשלוח  מחר'),
  (7002, 2, 'פינת המתנות', '04-8222222', '2026-12-19', E'לבדוק מחיר'), (7003, 3, null, null, '2026-12-18', null);

-- ============================================================== inv_search ==
select t.eq('the name as the screen shows it (two spaces in Rivhit)', t.inv('בוב ספוג ענק'), 'בוב ספוג  ענק  בבליסטר 180 יח');
select t.eq('with both spaces, as it was copied', t.inv('  בוב ספוג  ענק '), 'בוב ספוג  ענק  בבליסטר 180 יח');
select t.eq('two words that do not stand together', t.inv('לגו ענק'), 'לגו נינג''ה  ענק 1/4  קרטון 72');
select t.eq('in any order', t.inv('ענק לגו'), 'לגו נינג''ה  ענק 1/4  קרטון 72');
select t.eq('every word has to be there', t.inv('לגו ענק 180'), null);
select t.eq('a number of a few digits is not looked for in the barcodes when it stands beside a word', t.inv('לגו 72'), 'לגו נינג''ה  ענק 1/4  קרטון 72');
select t.eq('four digits and more are: a name and the end of a code', t.inv('לגו 2072'), 'לגו פרחים 1/12');
select t.eq('one word alone: any part of a code, as before', t.inv('777'), 'לגו פרחים 1/12');
select t.eq('and any part of a name', t.inv('פרח'), 'לגו פרחים 1/12');
select t.eq('the sign of an iPhone', t.inv('נינג׳ה') || '/' || t.inv('נינג’ה') || '/' || t.inv('נינגה'), 'לגו נינג''ה  ענק 1/4  קרטון 72/לגו נינג''ה  ענק 1/4  קרטון 72/לגו נינג''ה  ענק 1/4  קרטון 72');
select t.eq('45 ס״מ', t.inv('45 ס״מ'), 'כדור 45 ס"מ');
select t.eq('a hidden product is found, after the others', t.inv('כדור'), 'כדור 45 ס"מ|כדור ישן, גדול (אדום) 50%_א');
select t.eq('comma, brackets, percent and underline in the name', t.inv('כדור ישן, גדול (אדום) 50%_א'), 'כדור ישן, גדול (אדום) 50%_א');
select t.eq('no wildcards', coalesce(t.inv('%'), '-') || coalesce(t.inv('_'), '-') || coalesce(t.inv('לג_ ענק'), '-') || coalesce(t.inv('\'), '-'), '--לגו נינג''ה  ענק 1/4  קרטון 72-');
select t.eq('nothing typed, spaces, only signs', coalesce(t.inv(null), '-') || coalesce(t.inv('   '), '-') || coalesce(t.inv('"''״'), '-'), '---');
select t.eq('not linked to Rivhit: not found', t.inv('קישור'), null);
select t.eq('a product without a name: by its code only', t.inv('6928810168962') || coalesce(t.inv('לגו 6928810168962'), '/-'), null);
select t.eq('without a name, by its code', t.run('counter', 'select rivhit_id::text from public.inv_search(''6928810168962'')'), '107');
select t.eq('64 characters are read, in the middle of a word too', t.inv('לגו ' || repeat('ענק ', 40)), 'לגו נינג''ה  ענק 1/4  קרטון 72');
select t.eq('30 at the most', t.run('counter', 'select count(*)::text from public.inv_search(''דגם'')'), '0');
insert into public.products (name, sku, rivhit_id) select 'דגם  ' || i || ' מיוחד', 'D' || i, 1000 + i from generate_series(1, 45) i;
select t.eq('30 at the most', t.run('counter', 'select count(*)::text from public.inv_search(''דגם מיוחד'')'), '30');
-- "יו" is a part of many names: with every word looked for by itself, 30 others would stand in front of the two yo-yos.
insert into public.products (name, sku, rivhit_id, is_active) select 'אוזניות  ' || i, 'Y' || i, 2000 + i, true from generate_series(1, 35) i;
insert into public.products (name, sku, rivhit_id, is_active) values ('יו  יו מקצועי (1/12)', 'Z1', 2101, false), ('יו יו זוהר', 'Z2', 2102, true);
select t.eq('what he typed as it stands comes first, a hidden product too', t.run('counter', 'select string_agg(name, ''|'') from (select name from public.inv_search(''יו יו'') limit 2) x'), 'יו יו זוהר|יו  יו מקצועי (1/12)');
select t.eq('then the names that have the words apart', t.run('counter', 'select count(*)::text from public.inv_search(''יו יו'')'), '30');
select t.eq('also over a bracket', t.run('counter', 'select name from public.inv_search(''מקצועי 1/12'') limit 1'), 'יו  יו מקצועי (1/12)');
select t.eq('a customer', t.inv('לגו', 'customer'), 'להנהלה בלבד');
select t.eq('a viewer', t.inv('לגו', 'viewer'), 'להנהלה בלבד');
select t.eq('nobody signed in', t.inv('לגו', 'anon'), 'permission denied for function inv_search');

-- =========================================================== quotes_search ==
select t.eq('the customer as the screen shows him', t.quo('צעצועי הצפון'), '7001');
select t.eq('words that do not stand together, an iPhone''s sign', t.quo('צעצועי בע״מ'), '7001');
select t.eq('the comments, over the end of a line', t.quo('50% לשלוח מחר'), '7001');
select t.eq('half in the name and half in the comments: no', t.quo('הצפון דחוף'), null);
select t.eq('one word, as before', t.quo('המתנות') || ',' || t.quo('דחוף') || ',' || t.quo('לבדוק'), '7002,7001,7002');
select t.eq('percent and underline are letters', coalesce(t.quo('50%'), '-') || coalesce(t.quo('_%_'), '-') || coalesce(t.quo('5_%'), '-'), '7001--');
select t.eq('by number, by its beginning, by phone, with nothing typed', t.quo('7003') || '/' || t.quo('700') || '/' || t.quo('0541112233') || '/' || t.quo('') || '/' || t.quo(null), '7003/7001,7002,7003/7001/7001,7002,7003/7001,7002,7003');
select t.eq('only signs: nothing is found', coalesce(t.quo('"'), '-'), '-');
select t.eq('no way in through the text', t.quo(''' or 1=1 --'), null);
select t.eq('a customer', t.run('customer', 'select 1 from public.quotes_search(''x'')'), 'QUOTE_FORBIDDEN');
select t.eq('nobody signed in', t.run('anon', 'select 1 from public.quotes_search(''x'')'), 'permission denied for function quotes_search');

-- ============================== quotes_customers, quotes_products ==
insert into public.customers (rivhit_id, name, city, phone, is_active) values
  (301, 'צעצועי  הצפון  בע"מ', 'חיפה', '054-1112233', true), (302, 'פינת המתנות', 'עכו', '04-8222222', true), (303, 'צפון ישן בע"מ', 'חיפה', null, false);
create function t.cus(p_q text) returns text language sql as
  $$ select t.run('owner', format('select string_agg(rivhit_id::text, '','') from public.quotes_customers(%L)', p_q)) $$;
create function t.pro(p_q text, p_max int default 20) returns text language sql as
  $$ select t.run('owner', format('select string_agg(x->>''name'', ''|'') from (select x from public.quotes_products(%L) x limit %s) y', p_q, p_max)) $$;
grant execute on all functions in schema t to public;
select t.eq('a customer with the sign of an iPhone, with ours, without', t.cus('צפון בע״מ') || '/' || t.cus('צפון בע"מ') || '/' || t.cus('בעמ חיפה'), '301/301/301');
select t.eq('a customer by number, by phone, by city; one that is not active is not found', t.cus('302') || '/' || t.cus('0541112233') || '/' || t.cus('עכו') || '/' || coalesce(t.cus('ישן'), '-'), '302/301/302/-');
select t.eq('a customer: only signs, nothing', coalesce(t.cus('"״'), '-') || coalesce(t.cus(null), '-'), '--');
select t.eq('a product with the sign of an iPhone', t.pro('נינג׳ה') || '/' || t.pro('45 ס״מ'), 'לגו נינג''ה  ענק 1/4  קרטון 72/כדור 45 ס"מ');
select t.eq('a product: what he typed as it stands comes first, a hidden one too', t.pro('יו יו', 2), 'יו יו זוהר|יו  יו מקצועי (1/12)');
select t.eq('a product: 20 at the most', t.run('owner', 'select count(*)::text from public.quotes_products(''יו יו'')'), '20');
select t.eq('a product by its whole code, by a part of it, words in any order', t.pro('00777') || '/' || t.pro('2072') || '/' || t.pro('ענק לגו'), 'לגו פרחים 1/12/לגו פרחים 1/12/לגו נינג''ה  ענק 1/4  קרטון 72');
select t.eq('who may not correct a quote', t.run('counter', 'select 1 from public.quotes_products(''לגו'')') || '/' || t.run('counter', 'select 1 from public.quotes_customers(''לגו'')'), 'QUOTE_FORBIDDEN/QUOTE_FORBIDDEN');
select t.eq('nobody signed in: products, customers', t.run('anon', 'select 1 from public.quotes_products(''לגו'')') || '/' || t.run('anon', 'select 1 from public.quotes_customers(''לגו'')'),
  'permission denied for function quotes_products/permission denied for function quotes_customers');

-- ====================================================== catalog_collection ==
select t.eq('the whole list of the link', t.col(null), 'בוב ספוג  ענק  בבליסטר 180 יח|לגו נינג''ה  ענק 1/4  קרטון 72|לגו פרחים 1/12|כדור 45 ס"מ of 4');
select t.eq('the name as the screen shows it', t.col('בוב ספוג ענק'), 'בוב ספוג  ענק  בבליסטר 180 יח of 1');
select t.eq('two words, any order', t.col('ענק לגו'), 'לגו נינג''ה  ענק 1/4  קרטון 72 of 1');
select t.eq('the sign of an iPhone', t.col('ס״מ'), 'כדור 45 ס"מ of 1');
select t.eq('a part of a code, as before', t.col('2072') || '/' || t.col('777'), 'לגו פרחים 1/12 of 1/לגו פרחים 1/12 of 1');
select t.eq('a hidden product stays hidden', t.col('ישן'), '- of 0');
select t.eq('nothing found keeps the row with the name of the list', t.run('anon', 'select collection_name || total from public.catalog_collection(''link'', ''אין כזה'')'), 'רשימה0');
select t.eq('a link that is not there', t.run('anon', 'select count(*)::text from public.catalog_collection(''other'', ''לגו'')'), '0');
select t.eq('the price, and pages', t.run('anon', 'select string_agg(name || '':'' || price::float8, ''|'') from public.catalog_collection(''link'', ''לגו'', 1, 1)'), 'לגו פרחים 1/12:15');
select t.eq('a very long text', t.run('anon', format('select count(*)::text from public.catalog_collection(''link'', %L) where id is not null', 'לגו ' || repeat('א ', 5000))), '0');

-- ======================================================== inv_export_count ==
insert into public.inventory_counts (id, created_by) values ('33333333-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001');
insert into public.inventory_count_lines (count_id, product_id, rivhit_id, product_name, counted_qty, baseline_qty, rivhit_baseline_qty, counted_by, counted_at) values
  ('33333333-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000001', 101, 'א', 14, 10, 12, 'aaaaaaaa-0000-0000-0000-000000000001', now()),
  ('33333333-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002', 102, 'ב', 40, 36, null, 'aaaaaaaa-0000-0000-0000-000000000001', now());
select t.eq('checked against Rivhit: its number and the difference; not checked: neither', t.run('owner', $$select string_agg(concat_ws('/', l->>'name', l->>'counted_qty', coalesce(l->>'before_qty', '-'), coalesce(l->>'diff', '-')), ' ' order by l->>'name')
  from jsonb_array_elements(public.inv_export_count('33333333-0000-0000-0000-000000000001')->'lines') l$$), 'א/14/12/2 ב/40/-/-');
select t.eq('the keys stay', t.run('owner', $$select string_agg(k, ',' order by k) from jsonb_object_keys(public.inv_export_count('33333333-0000-0000-0000-000000000001')->'lines'->1) k$$),
  'barcode,before_qty,category,cost,counted_at,counted_qty,diff,doc_number,name,price,rivhit_id,shown_on_site,sku,sync_status');
select t.eq('who may only count', t.run('counter', 'select public.inv_export_count(''33333333-0000-0000-0000-000000000001'')::text'), 'להנהלה בלבד');

-- ================================================================== rights ==
select t.eq('rights, columns and settings are the same as before', (select string_agg(r.sig, ',') from t.rights r
  join pg_proc p on p.oid = r.sig::regprocedure
  where (r.acl, r.definer, r.vol, r.cfg, r.res) is distinct from (p.proacl::text, p.prosecdef, p.provolatile, p.proconfig::text, pg_get_function_result(p.oid))), null);

\if :{?old}
\else
-- A function that was changed on the server only is not overwritten, and nothing else of the file is done.
\set file `cat supabase/2026-12-walk-stock.sql`
create or replace function public.quotes_search(p_q text default null, p_from date default null, p_to date default null, p_filter text default 'open',
  p_limit integer default 50, p_offset integer default 0) returns setof jsonb language sql as $$ select '{"number": "of the server"}'::jsonb $$;
create or replace function t.apply(p_sql text) returns text language plpgsql as $$ begin execute p_sql; return 'done'; exception when others then return sqlerrm; end $$;
select t.eq('somebody changed a function on the server', t.apply(:'file'),
  'public.quotes_search(text,date,date,text,integer,integer) on the server is not the version of the repository: compare the two before you go on');
select t.eq('his version stays', (select x->>'number' from public.quotes_search() x), 'of the server');
\endif
\o
select 'ALL WALK-STOCK TESTS PASSED (' || n || ' checks)' as result from t.passed;
