-- Do guests, customers, agents, workers and managers get the same answers from
-- both databases? The comparison in move.check() looks at rows and definitions;
-- this one looks through the eyes of the site: rights, search, sorting.
-- Run on BOTH sides, close together (or while both are frozen). Only reads.
--   1. this file
--   2. select count(*), md5(string_agg(a::text, '' order by a::text collate "C")) from move.answers() a;
--   Not equal? Then compare:  select * from move.answers();
-- "refused: 42883" on both sides: that function is not installed (yet).
create or replace function move.answers()
returns table (who text, asks text, n bigint, answer text) language plpgsql as $$
declare p record; q record; v_text text; v_slug text; v_code text; s move.side;
begin
  select * into s from move.side;
  select c.slug into v_slug from public.collections c where c.is_active order by c.slug limit 1;
  select left(x.barcode, 6) into v_code from public.products x where x.is_active and length(x.barcode) > 6 order by x.id limit 1;
  for p in select x.who, x.id from (values
      ('guest', null::uuid),
      ('customer', (select f.id from public.profiles f where f.role = 'customer' and not exists (select 1 from public.staff_access a where a.user_id = f.id) and not exists (select 1 from public.quote_access a where a.user_id = f.id)
                    order by (select count(*) from public.orders o where o.user_id = f.id) desc, f.id limit 1)),
      ('agent', (select f.id from public.profiles f where f.role = 'agent' order by f.id limit 1)),
      ('counts stock', (select a.user_id from public.staff_access a where a.level not in ('owner', 'manager_full', 'manager') order by a.user_id limit 1)),
      ('picks quotes', (select a.user_id from public.quote_access a order by a.user_id limit 1)),
      ('owner', (select a.user_id from public.staff_access a where a.level = 'owner' order by a.user_id limit 1))) x(who, id)
    where x.id is not null or x.who = 'guest' loop
    for q in select y.asks, y.sql from (values
        ('catalogue', 'select id, name, price, category, picture_link, is_active from public.products where is_active order by name, id'),
        ('hidden products', 'select id from public.products where not is_active order by id'),
        ('categories', 'select * from public.catalog_categories()'),
        ('categories for guests', 'select * from public.catalog_public_categories()'),
        ('page for guests', 'select * from public.catalog_public(null, ''all'', 60, 0)'),
        ('page with prices', 'select * from public.catalog_public_prices(null, ''all'', 60, 60)'),
        ('search', 'select * from public.search_products(''כדור'', 48, 0)'),
        ('search with a mistake', 'select * from public.search_products(''רובוטט'', 48, 0)'),
        ('search by barcode', format('select * from public.search_products(%L, 48, 0)', v_code)),
        ('search for guests', 'select * from public.catalog_public(''בובה'', ''all'', 60, 0)'),
        ('a customer catalogue', format('select * from public.catalog_collection(%L)', v_slug)),
        ('special prices', 'select * from public.price_overrides order by id'),
        ('settings', 'select * from public.site_settings order by key'),
        ('people', 'select id, role, discount_percent, full_name from public.profiles order by full_name, id'),
        ('Rivhit customers', 'select rivhit_id, name, discount_percent from public.customers order by name, rivhit_id'),
        ('orders', 'select * from public.orders order by created_at, id'),
        ('order lines', 'select * from public.order_items order by order_id, product_name, id'),
        ('his rights', 'select public.my_staff_access(), public.my_quote_access()'),
        ('the team', 'select * from public.team_list()'),
        ('stock counts', 'select * from public.inventory_counts order by created_at, id'),
        ('count lines', 'select * from public.inventory_count_lines order by product_name, id'),
        ('cost prices', 'select product_id, cost_nis from public.product_costs order by product_id'),
        ('quotes', 'select (r - ''lock_until'') from (select to_jsonb(x) as r from public.quotes_search(null, null, null, ''all'', 50, 0) x) z'),
        ('a quote directly from the table', 'select number from public.quotes order by number limit 5'),
        ('secrets', 'select key from public.secret_store'),
        -- supabase/2026-12-rocket.sql. The version is a hash that covers the address of the uploaded photos, so it differs.
        ('everything in one call', 'select public.app_bootstrap() #- ''{catalog,version}'''),
        ('everything in one call, for guests', 'select public.catalog_public_snapshot(true) - ''version''')) y(asks, sql) loop
      perform set_config('request.jwt.claims', case when p.id is null then '{"role": "anon"}' else json_build_object('sub', p.id, 'role', 'authenticated')::text end, true);
      execute format('set local role %I', case when p.id is null then 'anon' else 'authenticated' end);
      begin
        -- No order by here: the order of the answer is part of the question.
        execute format('select count(*), string_agg(t::text, '' | '') from (%s) t', q.sql) into n, v_text;
        answer := null;
      exception when others then
        n := null; v_text := null; answer := 'refused: ' || sqlstate;
      end;
      execute 'reset role';
      who := p.who; asks := q.asks;
      answer := coalesce(answer, md5(replace(replace(coalesce(v_text, ''), s.ref, '@'), s.peer_ref, '@')));
      return next;
    end loop;
  end loop;
end $$;
