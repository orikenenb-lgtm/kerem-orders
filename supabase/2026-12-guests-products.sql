-- Guests do not read the table of products directly.
--
-- The policy products_select_auth lets everybody see active products, and the
-- role anon (the public key of the site, nobody signed in) also had the right
-- to select. So whoever asked the data API directly got the sku, the barcode
-- and the exact stock of every active product. The guest pages never did that:
-- they use catalog_public, catalog_public_categories, catalog_public_prices and
-- catalog_collection, which run as their owner and give only what a guest may
-- see. They keep working without this right.
--
-- Signed-in customers and the team are not touched.
-- Safe to run twice. Rollback: grant select on table public.products to anon;

revoke all on table public.products from anon;

do $$
begin
  if has_table_privilege('anon', 'public.products', 'select') then
    raise exception 'anon can still read public.products: the right comes from somewhere else (public?)';
  end if;
  if not has_table_privilege('authenticated', 'public.products', 'select') then
    raise exception 'signed-in people lost their right on public.products';
  end if;
end $$;
