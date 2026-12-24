-- A name is found the way it stands on the screen: stock count, quotes, and the
-- catalogue behind a customer's link. And the Excel of a count says what the
-- screen says.
--
-- WHY
-- 74 of the 683 names in Rivhit have two spaces in a row. No screen shows that,
-- so nobody types it, and `name ilike '%<everything he typed>%'` did not find
-- such a product by its own name. The counter is sent to exactly this search
-- when a barcode is not known ("חפשו את הפריט לפי שם למטה"). Two words that do
-- not stand next to each other found nothing either: "לגו ענק" -> 0 of 11.
--
-- WHAT CHANGES (the same signatures, rights, search_path and columns)
--   inv_search          every word that was typed has to be there, in any order.
--                       One word alone: as before (name, sku or barcode). Where the
--                       text stands as it was typed comes first, in the old order.
--   quotes_search       the same for the customer's name and for the comments.
--                       Number, phone, filters and order: as before.
--   catalog_collection  the same for the name. Prices: not touched.
--   quotes_products     searched word by word already. New: like inv_search, the
--                       text as it was typed comes first ("יו יו" brought 20 other
--                       products, whose names have "יו" in them, and no yo-yo).
--                       In all of them, and in quotes_customers, a quote mark does
--                       not count in a name: Rivhit has ' and ", an iPhone types ׳
--                       and ״.
--   inv_export_count    an item that was not checked against Rivhit yet has no
--                       "quantity before" and no difference, as on the screen.
--                       Until now the number of the site stood there as if it
--                       were Rivhit's, and its difference went into the totals.
-- The shop (search_products, catalog_public*) compares by trigrams, which do not
-- see spaces: it stays as it is.
--
-- TESTED: supabase/tests/walk-stock.test.sql (Postgres 16, local).
-- Safe to run twice. (It was run for the first time on 24.12.2026. After that came
-- the order in inv_search, quotes_products and quotes_customers: run it again.)
-- ROLLBACK: run the same functions again from the files they came from:
--   inv_search, inv_export_count   2026-11-staff-access.sql
--   quotes_*                       2026-12-quotes.sql
--   catalog_collection             collections.sql

-- Only over the versions this file was made from. If somebody changed one of
-- them on the server only, that change would be lost here without a word.
-- (The second value: the live server, read on 24.12.2026. inv_search and
-- catalog_collection have other comments there, and not one other word.)
do $$
declare
  f record;
  v_body text;
begin
  for f in select * from (values
    ('public.inv_search(text)', array['cc759ac7fd0c66430c15687e2abc7095', '3a07f5080b1f22d7c5bb430071c427a8']),
    ('public.inv_export_count(uuid)', array['62990325608761f94a339a9428fc5dd0']),
    ('public.quotes_search(text,date,date,text,integer,integer)', array['fd81d7bfb9aaf8ee2caa0f9aed114731']),
    ('public.catalog_collection(text,text,integer,integer)', array['8eddd25274709482d3dff577336ecb27', 'c51b5968971b62bc1877e78905adad61'])) v(sig, was)
  loop
    select regexp_replace(btrim(p.prosrc), '\s+', ' ', 'g') into v_body from pg_proc p where p.oid = to_regprocedure(f.sig);
    if v_body is null then raise exception '% is not here: run the files before this one first', f.sig; end if;
    if md5(v_body) <> all (f.was) and v_body not like '%walk-stock:%' then
      raise exception '% on the server is not the version of the repository: compare the two before you go on', f.sig;
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------- stock count --

create or replace function public.inv_search(p_q text)
returns table (
  product_id uuid, rivhit_id integer, name text, sku text, barcode text,
  picture_link text, rotation_override smallint, stock_quantity integer,
  unit_name text, display_qty integer, display_name text, is_active boolean,
  updated_at timestamptz
)
language plpgsql stable security definer set search_path to 'public'
as $$
declare
  -- walk-stock: these do not count. Rivhit has ' and ", an iPhone types ׳ and ״ or curly ones.
  c_marks constant text := U&'\0027\0022\0060\00B4\05F3\05F4\2018\2019\201C\201D\201E';
  v_q     text;
  v_words text[];
begin
  if not public.inv_can('count') then raise exception 'להנהלה בלבד'; end if;

  -- sanitizeQuery: , ( ) % _ become spaces; backslash too (the ilike escape).
  v_q := btrim(regexp_replace(regexp_replace(translate(coalesce(p_q, ''), c_marks, ''), '[,()%_\\]', ' ', 'g'), '\s+', ' ', 'g'));
  v_q := btrim(left(v_q, 64));
  if v_q = '' then return; end if;
  v_words := string_to_array(v_q, ' ');

  return query
    select p.id, p.rivhit_id, p.name, p.sku, p.barcode, p.picture_link,
           p.rotation_override, p.stock_quantity, p.unit_name, p.display_qty,
           p.display_name, p.is_active, p.updated_at
    from public.products p
    where p.rivhit_id is not null
      -- Every word has to be there, in any order. One of several words counts as a part of a code only from four
      -- characters on: "כדור 20" would bring every ball that has 20 somewhere in its barcode.
      and not exists (
        select 1 from unnest(v_words) w
        where not (translate(coalesce(p.name, ''), c_marks, '') ilike '%' || w || '%'
                   or ((cardinality(v_words) = 1 or length(w) >= 4)
                       and concat_ws(' ', p.sku, p.barcode) ilike '%' || w || '%')))
    -- What he typed as it stands, first: these are what was found until now, in the same order. "יו" is a part of more
    -- than 30 other names, and without this "יו יו" would not bring a single yo-yo.
    order by (regexp_replace(translate(concat_ws(' ', p.name, p.sku, p.barcode), c_marks, ''), '[,()%_\\\s]+', ' ', 'g') ilike '%' || v_q || '%') desc,
             p.is_active desc, p.name, p.id
    limit 30;
end;
$$;
revoke all on function public.inv_search(text) from public, anon;
grant execute on function public.inv_search(text) to authenticated;

create or replace function public.inv_export_count(p_count_id uuid)
returns jsonb
language plpgsql stable security definer set search_path to 'public'
as $$
declare
  v_price boolean := public.inv_can('manage');
  v_cost  boolean := public.can_see_cost();
  v_count public.inventory_counts%rowtype;
begin
  if not public.inv_can('report') then raise exception 'להנהלה בלבד'; end if;
  select * into v_count from public.inventory_counts c where c.id = p_count_id;
  if not found then raise exception 'INV_NOT_FOUND'; end if;
  return jsonb_build_object(
    'count', jsonb_build_object('id', v_count.id, 'status', v_count.status, 'mode', v_count.mode,
      'storage_name', v_count.storage_name, 'note', v_count.note,
      'created_at', v_count.created_at, 'approved_at', v_count.approved_at, 'finished_at', v_count.finished_at),
    'with_price', v_price, 'with_cost', v_cost,
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
        'category', coalesce(nullif(p.category, ''), 'ללא קטגוריה'),
        'name', l.product_name, 'sku', p.sku, 'barcode', p.barcode, 'rivhit_id', l.rivhit_id,
        'shown_on_site', coalesce(p.is_active, false),
        -- walk-stock: null = Rivhit was not asked yet. The number of the site is not Rivhit's, and the difference
        -- is made only against Rivhit's (like on the screen).
        'before_qty', l.rivhit_baseline_qty,
        'counted_qty', l.counted_qty,
        'diff', l.counted_qty - l.rivhit_baseline_qty,
        'sync_status', l.sync_status, 'doc_number', l.rivhit_doc_number,
        'counted_at', l.counted_at,
        'price', case when v_price then p.price end,
        'cost', case when v_cost then c.cost_nis end)
        order by coalesce(nullif(p.category, ''), 'ללא קטגוריה'), l.product_name, l.id)
      from public.inventory_count_lines l
      join public.products p on p.id = l.product_id
      left join public.product_costs c on c.product_id = l.product_id
      where l.count_id = p_count_id), '[]'::jsonb));
end;
$$;
revoke all on function public.inv_export_count(uuid) from public, anon;
grant execute on function public.inv_export_count(uuid) to authenticated;

-- ------------------------------------------------------------------ quotes --

create or replace function public.quotes_search(p_q text default null, p_from date default null, p_to date default null,
  p_filter text default 'open', p_limit integer default 50, p_offset integer default 0)
returns setof jsonb language plpgsql stable security definer set search_path to 'public'
as $$
declare
  v_filter text := coalesce(p_filter, 'open');
  v_q      text := left(btrim(regexp_replace(coalesce(p_q, ''), '\s+', ' ', 'g')), 64);
  v_like   text := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  -- walk-stock: these do not count in a name: the customer is called בע"מ in Rivhit, and an iPhone types בע״מ.
  c_marks constant text := U&'\0027\0022\0060\00B4\05F3\05F4\2018\2019\201C\201D\201E';
  -- '%word%' for every word, as it was typed and without such marks (null = there was nothing else)
  v_words  text[] := (select array_agg('%' || w || '%') from unnest(string_to_array(replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_'), ' ')) w);
  v_plain  text[] := (select array_agg(translate(w, c_marks, '')) from unnest(v_words) w where translate(w, c_marks, '') <> '%%');
  v_digits text := regexp_replace(v_q, '\D', '', 'g');
  -- The exact number of a quote finds it whatever the filter says: the paper in
  -- the worker's hand may show the old number of a quote that was replaced.
  v_number integer := case when v_q ~ '^\d{1,9}$' then v_q::integer end;
begin
  if public.quotes_can('view') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  if v_filter not in ('open', 'all', 'picking', 'picked', 'cancelled') then raise exception 'QUOTE_BAD_INPUT:filter'; end if;
  return query
    select public._quote_row_json(q)
    from (   -- the page first: sorting whole rows would unpack the document of every match
      select x.number as n, (x.number is not distinct from v_number) as is_it, x.doc_date as d
      from public.quotes x
      where not x.is_reversal
        and (x.number is not distinct from v_number
          or ((p_from is null or x.doc_date >= p_from)
            and (p_to is null or x.doc_date <= p_to)
            and case v_filter
                  when 'all' then true
                  when 'cancelled' then x.is_cancelled
                  when 'open' then not x.is_cancelled and x.replaced_by is null
                  else x.pick_status = v_filter and not x.is_cancelled and x.replaced_by is null end
            and (v_q = ''
                 or (v_number is not null and x.number::text like v_q || '%')
                 or x.phone ilike v_like
                 -- All the words in the name, or all of them in the comments: Rivhit has names with two spaces in a
                 -- row, and comments with line breaks.
                 or translate(x.customer_name, c_marks, '') ilike all (v_plain)
                 or x.comments ilike all (v_words)
                 -- 054-1234567 finds 0541234567 and the other way round
                 or (v_q ~ '^[\d\s()+-]+$' and length(v_digits) >= 5
                     and regexp_replace(coalesce(x.phone, ''), '\D', '', 'g') like '%' || v_digits || '%'))))
      order by is_it desc, x.doc_date desc nulls last, x.number desc
      limit least(greatest(coalesce(p_limit, 50), 1), 100) offset greatest(coalesce(p_offset, 0), 0)) k
    join public.quotes q on q.number = k.n
    order by k.is_it desc, k.d desc nulls last, k.n desc;
end;
$$;
revoke all on function public.quotes_search(text, date, date, text, integer, integer) from public, anon, service_role;
grant execute on function public.quotes_search(text, date, date, text, integer, integer) to authenticated;

-- The same check as at the top, for the two that came into this file later.
do $$
declare
  f record;
  v_body text;
begin
  for f in select * from (values
    ('public.quotes_customers(text)', 'ce5d8b6cfcf46ac15bc4f0e0bae067d1'),
    ('public.quotes_products(text)', '6f91e9082548a05ef07a65efbbda10e0')) v(sig, was)
  loop
    select regexp_replace(btrim(p.prosrc), '\s+', ' ', 'g') into v_body from pg_proc p where p.oid = to_regprocedure(f.sig);
    if v_body is null or (md5(v_body) <> f.was and v_body not like '%walk-stock:%') then
      raise exception '% on the server is not the version of the repository: compare the two before you go on', f.sig;
    end if;
  end loop;
end $$;

create or replace function public.quotes_customers(p_q text)
returns table (rivhit_id integer, name text, city text, phone text, discount_percent numeric, price_list_id integer)
language plpgsql stable security definer set search_path to 'public'
as $$
declare
  -- walk-stock: these do not count: the customer is called בע"מ in Rivhit, and an iPhone types בע״מ.
  c_marks  constant text := U&'\0027\0022\0060\00B4\05F3\05F4\2018\2019\201C\201D\201E';
  v_q      text := left(btrim(regexp_replace(regexp_replace(translate(coalesce(p_q, ''), c_marks, ''), '[,()%_\\]', ' ', 'g'), '\s+', ' ', 'g')), 64);
  v_digits text := regexp_replace(v_q, '\D', '', 'g');
begin
  if public.quotes_can('correct') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  if v_q = '' then return; end if;
  return query
    select k.rivhit_id::int, k.name::text, k.city::text, k.phone::text, k.discount_percent::numeric, k.price_list_id::int
    from public.customers k
    where k.is_active and k.rivhit_id > 0
      and (k.rivhit_id::text = v_q
           or not exists (select 1 from unnest(string_to_array(v_q, ' ')) w
                          where translate(coalesce(k.name, '') || ' ' || coalesce(k.city, ''), c_marks, '') not ilike '%' || w || '%')
           or (v_q ~ '^[\d\s+-]+$' and length(v_digits) >= 5
               and regexp_replace(coalesce(k.phone, ''), '\D', '', 'g') like '%' || v_digits || '%'))
    order by (k.rivhit_id::text = v_q) desc, k.name, k.rivhit_id
    limit 20;
end;
$$;
revoke all on function public.quotes_customers(text) from public, anon, service_role;
grant execute on function public.quotes_customers(text) to authenticated;

-- Hidden and discontinued products are included, like inv_search.
create or replace function public.quotes_products(p_q text)
returns setof jsonb language plpgsql stable security definer set search_path to 'public'
as $$
declare
  -- walk-stock: these do not count: Rivhit has ' and ", an iPhone types ׳ and ״.
  c_marks constant text := U&'\0027\0022\0060\00B4\05F3\05F4\2018\2019\201C\201D\201E';
  v_q     text := left(btrim(regexp_replace(regexp_replace(translate(coalesce(p_q, ''), c_marks, ''), '[,()%_\\]', ' ', 'g'), '\s+', ' ', 'g')), 64);
  v_codes text[];
begin
  if public.quotes_can('correct') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  if v_q = '' then return; end if;
  v_codes := array[v_q];
  if v_q ~ '^[0-9]{12}$' then
    v_codes := v_codes || ('0' || v_q);          -- UPC-A scanned, EAN-13 stored
  elsif v_q ~ '^0[0-9]{12}$' then
    v_codes := v_codes || substr(v_q, 2);        -- EAN-13 scanned, UPC-A stored
  end if;
  return query
    select public._quote_product_json(p) from public.products p
    where p.rivhit_id > 0
      and (p.sku = any (v_codes) or p.barcode = any (v_codes)
           or p.sku ilike '%' || v_q || '%' or p.barcode ilike '%' || v_q || '%'
           or not exists (select 1 from unnest(string_to_array(v_q, ' ')) w
                          where translate(coalesce(p.name, ''), c_marks, '') not ilike '%' || w || '%'))
    order by coalesce(p.sku = any (v_codes) or p.barcode = any (v_codes), false) desc,
             -- What he typed as it stands comes first, like in inv_search.
             (regexp_replace(translate(concat_ws(' ', p.name, p.sku, p.barcode), c_marks, ''), '[,()%_\\\s]+', ' ', 'g') ilike '%' || v_q || '%') desc,
             p.is_active desc nulls last, p.name, p.id
    limit 20;
end;
$$;
revoke all on function public.quotes_products(text) from public, anon, service_role;
grant execute on function public.quotes_products(text) to authenticated;

-- --------------------------------------------- the link sent to a customer --

create or replace function public.catalog_collection(cslug text, q text default null::text, lim integer default 24, off integer default 0)
 returns table(id uuid, name text, category text, picture_link text, in_stock boolean, rotation_override smallint, price numeric, list_price numeric, discount_percent numeric, collection_name text, show_prices boolean, total bigint)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with c as (
    select col.id, col.name, col.show_prices, col.discount_percent
    from public.collections col
    where col.slug = cslug and col.is_active
  ),
  -- walk-stock: the words that were typed. Quote marks do not count: Rivhit has ' and ", an iPhone types ׳ and ״.
  asked as (
    select coalesce(array_agg('%' || w || '%') filter (where w <> ''), '{}') as words
    from unnest(string_to_array(translate(left(q, 100), U&'\0027\0022\0060\00B4\05F3\05F4\2018\2019\201C\201D\201E', ''), ' ')) w
  ),
  base as (
    select p.id, p.name, p.category, p.picture_link, p.in_stock,
           p.rotation_override,
           -- a manager-set global price replaces the Rivhit list price first…
           coalesce((select po.price from public.price_overrides po
                      where po.product_id = p.id and po.user_id is null), p.price) as list_price,
           cp.price_override as col_price,
           cp.sort_order, c.name as collection_name, c.show_prices, c.discount_percent
    from c
    cross join asked
    join public.collection_products cp on cp.collection_id = c.id
    join public.products p on p.id = cp.product_id
    where p.is_active
      and (q is null or q = ''
           or p.sku ilike '%' || q || '%' or p.barcode ilike '%' || q || '%'
           -- every word in the name, in any order
           or translate(p.name, U&'\0027\0022\0060\00B4\05F3\05F4\2018\2019\201C\201D\201E', '') ilike all (asked.words))
  ),
  page as (
    select b.id, b.name, b.category, b.picture_link, b.in_stock,
           b.rotation_override,
           case when b.show_prices then
             case
               -- An exact per-product price for this collection wins over
               -- everything, discount included. Rounded to agorot like all
               -- other money in the system.
               when b.col_price is not null then round(b.col_price * 100) / 100
               -- …otherwise the collection's discount comes off the list
               -- price, rounded to agorot exactly the way applyDiscount /
               -- validate_order_item round.
               else greatest(
                 case when b.list_price > 0 then 0.01 else 0 end,
                 round(b.list_price * (100 - b.discount_percent)) / 100
               )
             end
           else null end as price,
           -- 2026-08-24, owner: a customer must see ONLY the custom price,
           -- never the one it replaced. For override rows the replaced price
           -- never leaves the database; discount rows keep it so the
           -- strikethrough can present the discount.
           case when b.show_prices and b.col_price is null then b.list_price else null end as list_price,
           b.discount_percent,
           b.collection_name, b.show_prices,
           count(*) over () as total,
           0 as ord1, b.sort_order as ord2
    from base b
    order by b.sort_order, b.name
    limit greatest(lim, 0)
    offset greatest(off, 0)
  ),
  unioned as (
    select * from page
    union all
    -- Header-only row: the catalogue is real, it just has nothing to show.
    -- Only on the first page — a later page legitimately runs out of rows.
    select null::uuid, null::text, null::text, null::text, null::boolean,
           null::smallint, null::numeric, null::numeric,
           c.discount_percent, c.name, c.show_prices, 0::bigint,
           1 as ord1, 0 as ord2
    from c
    where greatest(off, 0) = 0 and not exists (select 1 from base)
  )
  select u.id, u.name, u.category, u.picture_link, u.in_stock, u.rotation_override,
         u.price, u.list_price, u.discount_percent, u.collection_name, u.show_prices, u.total
  from unioned u
  order by u.ord1, u.ord2, u.name
$function$;
