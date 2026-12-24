-- The functions behind the catalogue, the search and the price check of an order,
-- exactly as they are deployed. A MIRROR, not a migration: nothing to apply.
--
-- They were changed on the live project and had no copy in this repository, so
-- nothing here said which products a search finds or which price an order must
-- carry. Copied word for word with pg_get_functiondef on 2026-12-23. Change one
-- here AND there: a copy that drifts is worse than none, because it is believed.
--
-- Who depends on them:
--   lib/catalogQuery.ts, lib/trgm.ts   search_products and catalog_public in the
--                                      browser, same answers (landing/tests/parity)
--   2026-12-rocket.sql                 the same products and prices in one call
--   lib/pricing.ts                     the same rule as validate_order_item
--
-- To load it into an empty database: extension pg_trgm in schema public, and the
-- tables first (supabase/tests/rocket.test.sql does it).

CREATE OR REPLACE FUNCTION public.catalog_categories()
 RETURNS TABLE(category text, n bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select category, count(*)::bigint
  from public.products
  where is_active and coalesce(category,'') <> ''
  group by category
  order by min(group_id) nulls last, count(*) desc
$function$;

CREATE OR REPLACE FUNCTION public.catalog_public_categories()
 RETURNS TABLE(category text, n bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select p.category, count(*) as n
  from public.products p
  where p.is_active and coalesce(p.category, '') <> ''
  group by p.category
  order by min(p.group_id) nulls last, n desc
$function$;

CREATE OR REPLACE FUNCTION public.catalog_public(q text DEFAULT NULL::text, cat text DEFAULT NULL::text, lim integer DEFAULT 24, off integer DEFAULT 0)
 RETURNS TABLE(id uuid, name text, picture_link text, category text, in_stock boolean, rotation_override smallint, rank real, total bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with cleaned as (select trim(coalesce(q, '')) as qq),
  scored as (
    select p.id, p.name, p.picture_link, p.category,
      coalesce(p.stock_quantity, 0) > 0 as in_stock, p.rotation_override,
      case when (select qq from cleaned) = '' then 1.0
        else greatest(
          case when p.name ilike '%' || (select qq from cleaned) || '%' then 1.0 else 0.0 end,
          word_similarity((select qq from cleaned), p.name)
        ) end::real as rank
    from public.products p
    where p.is_active and (cat is null or cat = '' or cat = 'all' or p.category = cat)
  )
  select s.id, s.name, s.picture_link, s.category, s.in_stock, s.rotation_override,
         s.rank, count(*) over() as total
  from scored s
  where (select qq from cleaned) = '' or length((select qq from cleaned)) < 2 or s.rank >= 0.30
  order by case when (select qq from cleaned) = '' then null else s.rank end desc nulls last, s.name
  limit greatest(1, least(coalesce(lim, 24), 60)) offset greatest(0, coalesce(off, 0))
$function$;

CREATE OR REPLACE FUNCTION public.catalog_public_prices(q text DEFAULT NULL::text, cat text DEFAULT NULL::text, lim integer DEFAULT 24, off integer DEFAULT 0)
 RETURNS TABLE(id uuid, name text, price numeric, picture_link text, category text, in_stock boolean, rotation_override smallint, rank real, total bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with cleaned as (select trim(coalesce(q, '')) as qq),
  scored as (
    select p.id, p.name,
      coalesce((select po.price from public.price_overrides po
                 where po.product_id = p.id and po.user_id is null), p.price) as price,
      p.picture_link, p.category,
      coalesce(p.stock_quantity, 0) > 0 as in_stock, p.rotation_override,
      case when (select qq from cleaned) = '' then 1.0
        else greatest(
          case when p.name ilike '%' || (select qq from cleaned) || '%' then 1.0 else 0.0 end,
          word_similarity((select qq from cleaned), p.name)
        ) end::real as rank
    from public.products p
    where p.is_active and (cat is null or cat = '' or cat = 'all' or p.category = cat)
  )
  select s.id, s.name, s.price, s.picture_link, s.category, s.in_stock, s.rotation_override,
         s.rank, count(*) over() as total
  from scored s
  where (select qq from cleaned) = '' or length((select qq from cleaned)) < 2 or s.rank >= 0.30
  order by case when (select qq from cleaned) = '' then null else s.rank end desc nulls last, s.name
  limit greatest(1, least(coalesce(lim, 24), 60)) offset greatest(0, coalesce(off, 0))
$function$;

CREATE OR REPLACE FUNCTION public.search_products(q text, lim integer DEFAULT 24, off integer DEFAULT 0)
 RETURNS TABLE(id uuid, name text, price numeric, sku text, barcode text, picture_link text, stock_quantity integer, category text, rotation_override smallint, unit_name text, display_qty integer, display_name text, carton_qty integer, min_order_qty integer, order_step integer, sell_by text, rank real, total bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with cleaned as (select trim(coalesce(q,'')) as qq),
  scored as (
    select p.id, p.name, p.price, p.sku, p.barcode, p.picture_link, p.stock_quantity,
      p.category, p.rotation_override, p.unit_name, p.display_qty, p.display_name,
      p.carton_qty, p.min_order_qty, p.order_step, p.sell_by,
      greatest(
        case when p.name ilike '%'||c.qq||'%' then 1.0
             when coalesce(p.sku,'') <> '' and p.sku ilike '%'||c.qq||'%' then 1.0
             when coalesce(p.barcode,'') <> '' and p.barcode ilike '%'||c.qq||'%' then 1.0
             else 0.0 end,
        word_similarity(c.qq, p.name)
      )::real as rank
    from public.products p, cleaned c
    where p.is_active and length(c.qq) >= 2
  )
  select s.id, s.name, s.price, s.sku, s.barcode, s.picture_link, s.stock_quantity,
         s.category, s.rotation_override, s.unit_name, s.display_qty, s.display_name,
         s.carton_qty, s.min_order_qty, s.order_step, s.sell_by,
         s.rank, count(*) over() as total
  from scored s
  where s.rank >= 0.30
  order by s.rank desc, s.name
  limit lim offset off
$function$;

CREATE OR REPLACE FUNCTION public.is_manager()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.profiles where id = auth.uid() and role = 'manager'
  );
$function$;

CREATE OR REPLACE FUNCTION public.my_staff_access()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'level', public.staff_level(),
    'view', public.inv_can('view'), 'count', public.inv_can('count'),
    'approve', public.inv_can('approve'), 'report', public.inv_can('report'),
    'manage', public.inv_can('manage'), 'cost', public.can_see_cost(),
    'owner', public.is_owner())
$function$;

CREATE OR REPLACE FUNCTION public.staff_level_for(p_uid uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case
    when s.level in ('owner', 'manager_full', 'manager') then
      case when p.role = 'manager' then s.level else null end
    when s.level is not null then s.level
    when p.role = 'manager' then 'manager'
    else null
  end
  from public.profiles p
  left join public.staff_access s on s.user_id = p.id
  where p.id = p_uid;
$function$;

CREATE OR REPLACE FUNCTION public.order_rules_enabled()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(
    (select value from public.site_settings where key = 'enforce_order_rules') = 'on',
    false
  );
$function$;

CREATE OR REPLACE FUNCTION public.validate_order_item()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  prod record;
  buyer uuid;
  d numeric := 0;
  expected numeric;
  cust_price numeric;
  glob_price numeric;
  base_price numeric;
begin
  if not order_rules_enabled() then
    return new;
  end if;
  -- Basic sanity regardless of product linkage.
  if coalesce(new.quantity, 0) < 1 or new.quantity > 1000000 then
    raise exception 'bad quantity %', new.quantity using errcode = 'P0001';
  end if;
  if new.product_id is null then
    return new; -- manual/legacy lines: nothing to validate against
  end if;
  select p.price, p.is_active, p.display_qty, p.sell_by into prod
    from public.products p where p.id = new.product_id;
  if not found or prod.is_active is distinct from true then
    raise exception 'product unavailable' using errcode = 'P0001';
  end if;
  select o.user_id into buyer from public.orders o where o.id = new.order_id;
  if buyer is not null then
    select least(greatest(coalesce(pr.discount_percent, 0), 0), 99) into d
      from public.profiles pr where pr.id = buyer;
    d := coalesce(d, 0);
    -- A price set for THIS customer is final: the fixed discount is not
    -- applied on top of a price that was negotiated for them.
    select po.price into cust_price
      from public.price_overrides po
      where po.product_id = new.product_id and po.user_id = buyer;
  end if;

  if cust_price is not null then
    expected := greatest(case when cust_price > 0 then 0.01 else 0 end,
                         round(cust_price * 100) / 100);
  else
    -- A global override replaces the list price; the discount still applies.
    select po.price into glob_price
      from public.price_overrides po
      where po.product_id = new.product_id and po.user_id is null;
    base_price := coalesce(glob_price, prod.price);
    expected := greatest(
      case when base_price > 0 then 0.01 else 0 end,
      round(base_price * (100 - d)) / 100
    );
  end if;

  if abs(coalesce(new.unit_price, 0) - expected) > 0.011 then
    raise exception 'price mismatch (sent %, expected %)', new.unit_price, expected
      using errcode = 'P0001';
  end if;
  if prod.sell_by = 'display' and coalesce(prod.display_qty, 1) > 1
     and new.quantity % prod.display_qty <> 0 then
    raise exception 'quantity % is not a whole pack of %', new.quantity, prod.display_qty
      using errcode = 'P0001';
  end if;
  return new;
end;
$function$;
