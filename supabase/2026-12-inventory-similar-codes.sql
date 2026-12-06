-- Stock count: "did you mean…" for a scanned code with a small typo.
-- ADDITIVE: two new functions, no table, policy or existing function changed.
--
--   inv_code_distance(a, b)  0 = same, 1-2 = a few characters different
--                            (substitutions, one missing / one extra char),
--                            99 = not close. Internal helper.
--   inv_similar(code)        products whose sku or barcode is within 2 edits of
--                            the scanned code, closest first (max 8). Only for
--                            codes of 6+ characters. Needs 'count' access like
--                            inv_lookup. It never opens or saves anything: the
--                            screen shows the list and the person picks.
--
-- ROLLBACK (nothing depends on them):
--   drop function public.inv_similar(text);
--   drop function public.inv_code_distance(text, text);

create or replace function public.inv_code_distance(a text, b text)
returns integer
language plpgsql immutable set search_path to 'public'
as $$
declare
  i int;
  d int := 0;
begin
  if a is null or b is null or a = '' or b = '' then return 99; end if;
  if a = b then return 0; end if;
  if length(a) = length(b) then
    for i in 1..length(a) loop
      if substr(a, i, 1) <> substr(b, i, 1) then
        d := d + 1;
        if d > 2 then return 99; end if;
      end if;
    end loop;
    return d;
  elsif length(a) = length(b) + 1 then
    for i in 1..length(a) loop
      if overlay(a placing '' from i for 1) = b then return 1; end if;
    end loop;
    return 99;
  elsif length(b) = length(a) + 1 then
    for i in 1..length(b) loop
      if overlay(b placing '' from i for 1) = a then return 1; end if;
    end loop;
    return 99;
  end if;
  return 99;
end;
$$;
revoke all on function public.inv_code_distance(text, text) from public, anon, authenticated;

create or replace function public.inv_similar(p_code text)
returns table (
  product_id uuid, rivhit_id integer, name text, sku text, barcode text,
  picture_link text, rotation_override smallint, stock_quantity integer,
  unit_name text, display_qty integer, display_name text, is_active boolean,
  updated_at timestamptz, distance integer
)
language plpgsql stable security definer set search_path to 'public'
as $$
declare
  v_code text;
begin
  if not public.inv_can('count') then raise exception 'להנהלה בלבד'; end if;

  v_code := btrim(coalesce(p_code, ''));
  if v_code !~ '^[0-9A-Za-z-]{1,32}$' then raise exception 'INV_BAD_CODE'; end if;
  if length(v_code) < 6 then return; end if;   -- a short code is too ambiguous to guess

  return query
    select x.id, x.rivhit_id, x.name, x.sku, x.barcode, x.picture_link,
           x.rotation_override, x.stock_quantity, x.unit_name, x.display_qty,
           x.display_name, x.is_active, x.updated_at, x.d
    from (
      select p.*, least(public.inv_code_distance(p.sku, v_code),
                        public.inv_code_distance(p.barcode, v_code)) as d
      from public.products p
      where p.rivhit_id is not null
        and (abs(length(coalesce(p.sku, '')) - length(v_code)) <= 1
             or abs(length(coalesce(p.barcode, '')) - length(v_code)) <= 1)
    ) x
    where x.d <= 2
    order by x.d, x.is_active desc, x.name, x.id
    limit 8;
end;
$$;
revoke all on function public.inv_similar(text) from public, anon;
grant execute on function public.inv_similar(text) to authenticated;
