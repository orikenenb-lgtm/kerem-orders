-- ============================================================================
-- December 2026: the whole catalogue, and who the user is, in one call.
-- Contract: docs/performance/ROCKET.md, section 2.
--
-- The database is far away: every call costs 0.4 to 1 second, and a page used
-- to need seven of them, some one after the other. These two functions give the
-- same facts at once:
--
--   app_bootstrap(p_have)                      a signed-in user: his profile, his
--     rights, his prices, the shop's settings and every active product.
--   catalog_public_snapshot(p_prices, p_have)  the public pages: exactly what
--     catalog_public / catalog_public_prices show to everybody.
--
-- p_have = the version of the products the browser already has. When nothing
-- changed the products are left out (3 KB instead of 300). The version is made
-- of the content: the sync touches updated_at and stock every 15 minutes, and
-- that must not send the whole list again.
--
-- The products come in the order of their names (then id), as this database
-- sorts them. The browser never sorts names: the place in the list IS the order.
--
-- NOBODY SEES MORE THAN BEFORE:
-- * app_bootstrap runs with the caller's own rights (security invoker), so the
--   row policies decide, as for the old calls. It also filters by itself:
--   hidden products and other customers' prices, which a manager may read.
-- * Never in an answer: stock, cost, description, Rivhit ids, updated_at.
--   Never for a guest: sku and barcode.
-- * Prices for guests need the right to call catalog_public_prices. Closing or
--   dropping that function closes them here too.
--
-- ADDITIVE and safe to run again: two new functions, nothing existing changes.
-- The site works with and without them. Run this BEFORE the site is published:
-- without them a signed-in user waits about a second longer on his first visit.
--
-- ROLLBACK (the site goes back to the old calls by itself, within 10 minutes):
-- >>> rollback
-- drop function if exists public.app_bootstrap(text);
-- drop function if exists public.catalog_public_snapshot(boolean, text);
-- <<< rollback
-- ============================================================================

create or replace function public.app_bootstrap(p_have text default null)
returns jsonb
language plpgsql stable security invoker set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  v_quotes jsonb;
  v_rows jsonb;
  v_cats jsonb;
  v_version text;
begin
  if v_uid is null then raise exception 'NOT_SIGNED_IN' using errcode = '42501'; end if;

  -- The price quotes came later than the rest; a database without them has none.
  if to_regprocedure('public.my_quote_access()') is not null then
    execute 'select public.my_quote_access()' into v_quotes;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'name', p.name, 'price', p.price, 'sku', p.sku, 'barcode', p.barcode, 'category', p.category,
      'picture_link', p.picture_link, 'rotation_override', p.rotation_override, 'unit_name', p.unit_name,
      'display_qty', p.display_qty, 'display_name', p.display_name, 'carton_qty', p.carton_qty,
      'min_order_qty', p.min_order_qty, 'order_step', p.order_step, 'sell_by', p.sell_by
    ) order by p.name, p.id), '[]')
    into v_rows from public.products p where p.is_active;
  select coalesce(jsonb_agg(jsonb_build_object('category', c.category, 'n', c.n) order by c.ord), '[]')
    into v_cats from public.catalog_categories() with ordinality c(category, n, ord);
  v_version := md5(v_rows::text || v_cats::text);

  return jsonb_build_object(
    'uid', v_uid,
    'profile', (select jsonb_build_object('id', p.id, 'email', p.email, 'full_name', p.full_name, 'business_name', p.business_name,
        'phone', p.phone, 'role', p.role, 'discount_percent', p.discount_percent, 'max_discount_percent', p.max_discount_percent)
      from public.profiles p where p.id = v_uid),
    'staff', public.my_staff_access(),
    'quotes', v_quotes,
    'settings', (select coalesce(jsonb_object_agg(s.key, s.value), '{}')
      from public.site_settings s where s.key in ('min_order_total', 'prices_include_vat')),
    'price_overrides', (select coalesce(jsonb_agg(jsonb_build_object('product_id', o.product_id, 'user_id', o.user_id, 'price', o.price)
        order by o.product_id, o.user_id), '[]')
      from public.price_overrides o where o.user_id is null or o.user_id = v_uid),
    'catalog', case when p_have = v_version then jsonb_build_object('version', v_version, 'unchanged', true)
      else jsonb_build_object('version', v_version, 'categories', v_cats, 'products', v_rows) end);
end;
$$;
-- Supabase gives every new function to these roles by name, so by name it is taken back.
revoke all on function public.app_bootstrap(text) from public, anon, authenticated, service_role;
grant execute on function public.app_bootstrap(text) to authenticated;


create or replace function public.catalog_public_snapshot(p_prices boolean default false, p_have text default null)
returns jsonb
language plpgsql stable security definer set search_path to 'public'
as $$
declare
  v_prices_fn regprocedure := to_regprocedure('public.catalog_public_prices(text, text, integer, integer)');
  v_rows jsonb;
  v_cats jsonb;
  v_version text;
begin
  -- In here current_user is the owner of the function. Who really asks is in the
  -- setting `role`, which the API sets for every request.
  if p_prices and (v_prices_fn is null
      or not has_function_privilege(coalesce(nullif(current_setting('role', true), 'none'), session_user), v_prices_fn, 'execute')) then
    raise exception 'PRICES_CLOSED' using errcode = '42501';
  end if;

  -- A price set for everybody replaces the list price, as in catalog_public_prices.
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'name', p.name, 'category', p.category, 'picture_link', p.picture_link, 'rotation_override', p.rotation_override
    ) || case when p_prices then jsonb_build_object('price', coalesce(
        (select o.price from public.price_overrides o where o.product_id = p.id and o.user_id is null), p.price)) else '{}' end
    order by p.name, p.id), '[]')
    into v_rows from public.products p where p.is_active;
  select coalesce(jsonb_agg(jsonb_build_object('category', c.category, 'n', c.n) order by c.ord), '[]')
    into v_cats from public.catalog_public_categories() with ordinality c(category, n, ord);
  v_version := md5(v_rows::text || v_cats::text);

  return jsonb_build_object(
    'settings', (select coalesce(jsonb_object_agg(s.key, s.value), '{}')
      from public.site_settings s where s.key in ('min_order_total', 'prices_include_vat')),
    'version', v_version
  ) || case when p_have = v_version then jsonb_build_object('unchanged', true)
    else jsonb_build_object('categories', v_cats, 'products', v_rows) end;
end;
$$;
revoke all on function public.catalog_public_snapshot(boolean, text) from public, anon, authenticated, service_role;
grant execute on function public.catalog_public_snapshot(boolean, text) to anon, authenticated;
