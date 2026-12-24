-- ============================================================================
-- public.set_price_override: a special price for one customer leaves the special
-- prices of the other customers alone.
--
-- To apply: run this file once, as it is, when the pages of its release are live (the
-- page of before counted on the old behaviour). On both servers since that evening,
-- 24.12.2026: docs/performance/MOVE-TO-FRANKFURT.md, part 12. It may be run again. Nothing else changes: same name, same arguments, same rights, and
-- not one row of the table.
--
-- WHY. The function (supabase/price-overrides.sql) deleted the special prices of
-- ALL customers of a product and wrote ONE price for the ones it was given. Two
-- customers could therefore never have two prices of their own: צעצועי הצפון had
-- ₪24, the owner gave עולם הילד ₪20, and the ₪24 was gone without a word — he paid
-- ₪30 again. It was made like that for the tick boxes of /admin/prices: a customer
-- whose tick was taken off kept his price. The page has another way for that now:
-- every special price stands in the dialog with its own "מחיקת המחיר", nobody is
-- ticked when it opens, and a tick means "he gets this price".
--
-- WHAT CHANGES. With a list of customers, only their own rows are replaced. The
-- price for everybody (p_user_ids null) works exactly as before.
--   * An id that is there twice counts once. (Before: an error of the unique index.)
--   * An empty list is refused as before, now with a hint. The page asks once with
--     an empty list and reads from the hint which function is here; without it the
--     page writes the rows of these customers itself. So it is right with both.
--     Best order: the site first, then this file. On the page of BEFORE, taking a
--     tick off would no longer take the price away (its "מחיקת המחיר" still does).
--
-- HOW IT WAS TESTED. supabase/tests/price-overrides.test.sql on a local Postgres 16:
-- the function of before (it loses the price), then this file, twice; as a manager,
-- a customer and a guest; and what the page writes itself, under the policies of
-- production.
--
-- TO SEE WHICH ONE IS HERE:
--   select pg_get_functiondef('public.set_price_override(uuid, numeric, uuid[])'::regprocedure) like '%only_these_customers%';
-- THE WAY BACK: run supabase/price-overrides.sql. The page notices by itself, once it
-- is loaded again: a page that is open remembers that the new function was here.
-- ============================================================================

create or replace function public.set_price_override(
  p_product_id uuid,
  p_price numeric,
  p_user_ids uuid[] default null::uuid[]
)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_price numeric;
  v_users uuid[];
begin
  if not public.is_manager() then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  if p_price is null or p_price < 0 then
    raise exception 'invalid price' using errcode = '22023';
  end if;
  if not exists (select 1 from public.products where id = p_product_id) then
    raise exception 'unknown product' using errcode = '23503';
  end if;
  v_price := round(p_price, 2);

  if p_user_ids is null then
    delete from public.price_overrides
     where product_id = p_product_id and user_id is null;
    insert into public.price_overrides (product_id, user_id, price, updated_by)
    values (p_product_id, null, v_price, auth.uid());
    return 1;
  end if;

  select array_agg(distinct u) into v_users from unnest(p_user_ids) u where u is not null;
  if v_users is null then
    -- The hint is read by /admin/prices: "this is the function that keeps the others".
    raise exception 'no customers selected' using errcode = '22023', hint = 'only_these_customers';
  end if;

  -- These customers, and nobody else: what was agreed with another one stays.
  delete from public.price_overrides
   where product_id = p_product_id and user_id = any (v_users);
  insert into public.price_overrides (product_id, user_id, price, updated_by)
  select p_product_id, u, v_price, auth.uid()
  from unnest(v_users) u;
  return cardinality(v_users);
end
$function$;

revoke all on function public.set_price_override(uuid, numeric, uuid[]) from public, anon;
grant execute on function public.set_price_override(uuid, numeric, uuid[]) to authenticated;
