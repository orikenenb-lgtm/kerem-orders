-- A new product gets its pack from its name.
--
-- WHY: the packs (display_qty, sell_by) were filled in once, in July 2026, out of the
-- names: "1/12" = a display of 12. The sync from Rivhit never writes them, so every
-- product added since then was sold by the single unit: on 24.12.2026 there were 104
-- such products, and the customer could order one toy out of a closed display.
-- They were corrected by hand that day; this keeps the next ones right.
--
-- WHAT: before a product is INSERTED (the sync adds it), "1/N" in the name becomes a
-- display of N. Only on insert, and only when no pack was given: a pack that a manager
-- set or corrected on the products screen is never touched, and neither is a product
-- whose name changes later. The sync's "insert … on conflict do update" names its own
-- columns, and the pack is not among them, so existing rows keep theirs.
--
-- ROLLBACK:
--   drop trigger if exists trg_pack_from_name on public.products;
--   drop function if exists public.pack_from_name();

create or replace function public.pack_from_name()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
declare
  v_pack integer := substring(new.name from '(?:^|[^0-9/])1\s*/\s*([0-9]{1,3})(?![0-9])')::integer;
begin
  if v_pack > 1 and coalesce(new.display_qty, 1) = 1 and coalesce(new.sell_by, 'unit') = 'unit' then
    new.display_qty := v_pack;
    new.sell_by := 'display';
  end if;
  return new;
end;
$function$;

revoke all on function public.pack_from_name() from public, anon, authenticated;

drop trigger if exists trg_pack_from_name on public.products;
create trigger trg_pack_from_name before insert on public.products
  for each row execute function public.pack_from_name();
