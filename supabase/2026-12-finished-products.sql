-- Move a product to "ניגמרים" (finished) from the site, and bring it back.
--
-- WHY. A product that is sold out for good belongs to group 999 of Rivhit, "ניגמרים", and from there it leaves the site by
-- itself (rivhit-sync, discontinued-products.sql). The owner's father moves 20 to 60 products a week by hand and forgets
-- some. They stay on the site, and customers order what is not there. Now the staff can do it with one button.
--
-- WHAT. A move goes the way of every other change of an item (2026-11-inventory-item-details.sql): a row in
-- product_edit_requests, then the edge function inventory-sync writes it to Rivhit, reads it back, and only then changes
-- the row of the site. Nothing in this file writes to Rivhit or to products. ADDITIVE, and safe to run again.
--   product_edit_requests        the group and its name, before and after (null: the request moves nothing), and started_at,
--                                when the engine took it last. Not one existing row changes.
--   finished_request(id, back)   asks for the move, or for the way back, and answers with the id of the request.
--   finished_products()          the three lists of the screen "מוצרים שנגמרו", in one answer:
--     { "likely": [product],     active, and Rivhit's stock is 0 or below. The lowest first.
--       "moved":  [product + {moved_at, from_group, from_category, hidden, by}],   moved in the last 30 days and still there. The
--                                newest first, 60 at the most. from_category = where "להחזיר" takes it, by the name of today.
--                                hidden = it does not come back to the site with that: its old category is hidden there, or it is
--                                itself. by = who asked for it here, null = it was done in Rivhit.
--       "open":   [{id, status, last_error, back, product}] }   id = the request. Not over yet (pending, in_progress,
--                                unknown), or refused in the last 24 hours and neither asked for again nor done since.
--     product = {id, name, sku, barcode, category, stock_quantity, picture_link, rotation_override, price}
--   trg_aa_keep_new_move         see THE RACE.
--   _quote_product_json()        the picking screen of the quotes gets the id of a product too. Whoever finds an empty shelf there
--                                reports the product missing, and a manager says in the same place that it will not come back.
--
-- WHO. Managers only (inv_can('manage')), like every change of an item. product_edit_requests.rivhit_before, the whole
-- record of Rivhit with its cost, stays closed: the four new columns are all that is added to the grant.
--
-- ERRORS of finished_request. 'להנהלה בלבד'; INV_NOT_FOUND; INV_PRODUCT_UNAVAILABLE (no number in Rivhit);
--   INV_ALREADY_FINISHED; INV_NOT_FINISHED; INV_NO_FORMER_GROUP (where it was before is not known, or was finished too);
--   INV_EDIT_PENDING:<request id> (this product has an open request: a move, or an edit of its name, price or code).
--
-- THE RACE. rivhit-sync reads all items of Rivhit and writes them some seconds later, every 15 minutes. When a move is
-- finished between the two, it writes what it had read before: the product stands on the site again until the next run,
-- and rivhit_moves gets two moves that nobody made. On the way back the same: hidden again for 15 minutes. With 10 seconds
-- between the two that is one of 90 moves, so one or two a month, and always right after somebody read "עבר" on his
-- screen. So while a run is at it that had begun before the move was finished, the trigger keeps the row where the move put it.
--   * A run has its row in rivhit_sync_runs before it reads Rivhit, and closes it after its last write. One that begins after
--     the move has read what is true by then, and is not held: a mistake that somebody puts right in Rivhit is right here with
--     the next run, also with "עדכן עכשיו". (A run lives 400 seconds at the most. One that is open for 10 minutes has died.)
--   * It looks at a write only when the group changes or the product goes off the site. The sync writes about 7,500 rows a
--     run (670 sold ones, and is_active on all the others), and almost none of them does that: the condition alone is
--     checked, and no function is called. Measured with 7,574 products: no difference that can be told from the noise.
--   * A new move that is asked for here is not held, and neither is "הסתרה מהאתר": the triggers of that run after this one
--     (they fire in the order of their names) and have the last word.
--
-- ORDER. This file first, then the edge function (it reads the new columns of every request), then the site. A site that
-- comes before the function does no harm: the old function refuses a move and sends nothing. As long as the project of before
-- (Sydney) is kept, this file goes there too: the way back compares the columns of every table. After running
-- 2026-11-staff-access.sql again, run this one again too: that file takes the grant of the four columns away. The same
-- after 2026-12-quotes.sql: it brings back the product without its id, and the picking screen without the button.
--
-- TESTED: supabase/tests/finished-products.test.sql (Postgres 16, local).
-- ROLLBACK, in this order (removes from the requests of this kind what they were about; Rivhit stays as it is):
--   drop trigger if exists trg_aa_keep_new_move on public.products;
--   drop function if exists public.keep_new_move();
--   drop function if exists public.finished_products();
--   drop function if exists public.finished_request(uuid, boolean);
--   drop function if exists public.is_finished_group(integer, text);
--   drop index if exists public.product_edit_requests_moves_idx;
--   and, once the edge function is the one from before:
--   alter table public.product_edit_requests drop column if exists old_group_id, drop column if exists new_group_id,
--     drop column if exists old_category, drop column if exists new_category, drop column if exists started_at;
--   _quote_product_json may stay as it is; the one of before stands in 2026-12-quotes.sql.

alter table public.product_edit_requests
  add column if not exists old_group_id integer,
  add column if not exists new_group_id integer,
  add column if not exists old_category text,
  add column if not exists new_category text,
  add column if not exists started_at   timestamptz;
grant select (old_group_id, new_group_id, old_category, new_category) on public.product_edit_requests to authenticated;

-- The moves of one product, the last one first.
create index if not exists product_edit_requests_moves_idx
  on public.product_edit_requests (product_id, requested_at desc) where new_group_id is not null;

-- The same rule as in rivhit-sync (EXCLUDE_IDS, EXCLUDE_NAME) and in the engine of inventory-sync.
create or replace function public.is_finished_group(p_group integer, p_name text)
returns boolean
language sql immutable set search_path to 'public'
as $$ select coalesce(p_group = 999, false) or coalesce(p_name ~ 'נ[י]?גמר', false) $$;
revoke all on function public.is_finished_group(integer, text) from public, anon, authenticated;

create or replace function public.finished_request(p_product_id uuid, p_back boolean default false)
returns uuid
language plpgsql security definer set search_path to 'public'
as $$
declare
  v_back  boolean := coalesce(p_back, false);
  v_prod  public.products%rowtype;
  v_group integer;
  v_name  text;
  v_left  timestamptz;
  v_open  uuid;
  v_id    uuid;
begin
  if not public.inv_can('manage') then raise exception 'להנהלה בלבד'; end if;

  -- A product that is hidden on the site can be moved too.
  select * into v_prod from public.products p where p.id = p_product_id;
  if not found then raise exception 'INV_NOT_FOUND'; end if;
  if v_prod.rivhit_id is null then raise exception 'INV_PRODUCT_UNAVAILABLE'; end if;

  if v_back then
    if not public.is_finished_group(v_prod.group_id, v_prod.category) then raise exception 'INV_NOT_FINISHED'; end if;
    -- Where it came from when it came to where it is now.
    select m.from_group, m.from_category, m.detected_at into v_group, v_name, v_left
    from public.rivhit_moves m
    where m.product_id = p_product_id and m.to_group = v_prod.group_id
    order by m.detected_at desc, m.id desc
    limit 1;
    -- Its name may be another one by now: the one that the sync has written with the others that stand there.
    v_name := coalesce((select p.category from public.products p
      where p.group_id = v_group and p.updated_at > v_left and p.category <> ''
      order by p.updated_at desc limit 1), v_name);
    if v_group is null or public.is_finished_group(v_group, v_name) then raise exception 'INV_NO_FORMER_GROUP'; end if;
  else
    if public.is_finished_group(v_prod.group_id, v_prod.category) then raise exception 'INV_ALREADY_FINISHED'; end if;
    v_group := 999;
    -- Its name as most of its products have it.
    select p.category into v_name
    from public.products p
    where p.group_id = v_group and coalesce(p.category, '') <> ''
    group by p.category
    order by count(*) desc, p.category
    limit 1;
    v_name := coalesce(v_name, 'ניגמרים');
  end if;

  select r.id into v_open from public.product_edit_requests r
  where r.product_id = p_product_id and r.status in ('pending', 'in_progress', 'unknown')
  limit 1;
  if v_open is not null then raise exception 'INV_EDIT_PENDING:%', v_open; end if;

  begin
    -- Everything but the group is the same before and after, so nothing else can change.
    insert into public.product_edit_requests
      (product_id, rivhit_id, old_name, new_name, old_barcode, new_barcode, old_sku, new_sku,
       old_price, new_price, old_description, new_description,
       old_group_id, new_group_id, old_category, new_category, requested_by)
    values
      (p_product_id, v_prod.rivhit_id, v_prod.name, v_prod.name, v_prod.barcode, v_prod.barcode, v_prod.sku, v_prod.sku,
       v_prod.price, v_prod.price, coalesce(v_prod.description, ''), coalesce(v_prod.description, ''),
       v_prod.group_id, v_group, v_prod.category, v_name, auth.uid())
    returning id into v_id;
  exception when unique_violation then
    select r.id into v_open from public.product_edit_requests r
    where r.product_id = p_product_id and r.status in ('pending', 'in_progress', 'unknown')
    limit 1;
    raise exception 'INV_EDIT_PENDING:%', v_open;
  end;

  perform public.inv_log(null, p_product_id, case when v_back then 'finished_back_requested' else 'finished_requested' end,
    jsonb_build_object(
      'request_id', v_id,
      'old', jsonb_build_object('group_id', v_prod.group_id, 'category', v_prod.category),
      'new', jsonb_build_object('group_id', v_group, 'category', v_name)));
  return v_id;
end;
$$;
revoke all on function public.finished_request(uuid, boolean) from public, anon;
grant execute on function public.finished_request(uuid, boolean) to authenticated;

create or replace function public.finished_products()
returns jsonb
language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if not public.inv_can('manage') then raise exception 'להנהלה בלבד'; end if;
  return (
    with shown as not materialized (
      select p.id, p.name, p.group_id, p.stock_quantity, p.is_active and p.rivhit_id is not null as sold, coalesce(p.hidden_manually, false) as by_hand,
             jsonb_build_object('id', p.id, 'name', p.name, 'sku', p.sku, 'barcode', p.barcode, 'category', p.category,
               'stock_quantity', p.stock_quantity, 'picture_link', p.picture_link, 'rotation_override', p.rotation_override,
               'price', p.price) as product
      from public.products p
    ),
    names as materialized ( -- what the sync wrote last with a product of the group (as finished_request does)
      select distinct on (p.group_id) p.group_id, p.category, p.updated_at
      from public.products p
      where p.group_id is not null and p.category <> ''
      order by p.group_id, p.updated_at desc
    ),
    moved as (
      select s.product, m.id, m.detected_at, m.from_group, m.product_id, m.to_group,
             case when n.updated_at > m.detected_at then n.category else m.from_category end as from_category,
             s.by_hand or exists (select 1 from public.catalog_hidden_groups g where g.group_id = m.from_group) as hidden
      from (
        select distinct on (x.product_id) x.*
        from public.rivhit_moves x
        where x.detected_at > now() - interval '30 days' and not x.initial and public.is_finished_group(x.to_group, x.to_category)
        order by x.product_id, x.detected_at desc, x.id desc) m
      join shown s on s.id = m.product_id and s.group_id = m.to_group
      left join names n on n.group_id = m.from_group
      order by m.detected_at desc, m.id desc
      limit 60
    )
    select jsonb_build_object(
      'likely', (select coalesce(jsonb_agg(s.product order by s.stock_quantity, s.name, s.id), '[]')
        from shown s where s.sold and s.stock_quantity <= 0),
      'moved', (select coalesce(jsonb_agg(m.product || jsonb_build_object(
            'moved_at', m.detected_at, 'from_group', m.from_group, 'from_category', m.from_category, 'hidden', m.hidden,
            -- Seen while the request was open, or by the first run of the sync after it.
            'by', (select coalesce(nullif(btrim(f.full_name), ''), 'צוות')
              from public.product_edit_requests r
              left join public.profiles f on f.id = r.requested_by
              where r.product_id = m.product_id and r.new_group_id = m.to_group and r.status = 'done'
                and m.detected_at between r.requested_at and r.finished_at + interval '20 minutes'
              order by r.requested_at desc
              limit 1)) order by m.detected_at desc, m.id desc), '[]')
        from moved m),
      'open', (select coalesce(jsonb_agg(jsonb_build_object(
            'id', r.id,
            -- A run cannot live for 10 minutes: this one died, and the engine takes the request up again.
            'status', case when r.status = 'in_progress' and r.started_at < now() - interval '10 minutes' then 'unknown' else r.status end,
            'last_error', r.last_error, 'back', not public.is_finished_group(r.new_group_id, r.new_category),
            'product', s.product) order by r.requested_at desc, r.id), '[]')
        from public.product_edit_requests r
        join shown s on s.id = r.product_id
        where r.new_group_id is not null and r.new_group_id is distinct from r.old_group_id
          and (r.status in ('pending', 'in_progress', 'unknown')
            or (r.status = 'failed' and r.finished_at > now() - interval '24 hours' and s.group_id is distinct from r.new_group_id
              and not exists (select 1 from public.product_edit_requests l
                where l.product_id = r.product_id and l.new_group_id is not null and l.requested_at > r.requested_at)))))
  );
end;
$$;
revoke all on function public.finished_products() from public, anon;
grant execute on function public.finished_products() to authenticated;

-- See THE RACE above.
create or replace function public.keep_new_move()
returns trigger
language plpgsql security definer set search_path to 'public'
as $$
declare
  v_status text;
  v_at     timestamptz;
  v_to     integer;
begin
  select r.status, r.finished_at, r.new_group_id into v_status, v_at, v_to
  from public.product_edit_requests r
  where r.product_id = new.id and r.new_group_id is not null
  order by r.requested_at desc
  limit 1;
  if v_status = 'done' and v_to = old.group_id and exists (select 1 from public.rivhit_sync_runs s
       where s.status = 'running' and s.created_at < v_at and s.created_at > now() - interval '10 minutes') then
    new.group_id  := old.group_id;
    new.category  := old.category;
    new.is_active := old.is_active;
  end if;
  return new;
end;
$$;
revoke all on function public.keep_new_move() from public, anon, authenticated;

drop trigger if exists trg_aa_keep_new_move on public.products;
create trigger trg_aa_keep_new_move
  before update of group_id, category, is_active on public.products
  for each row
  when (old.group_id is distinct from new.group_id or (old.is_active and not new.is_active))
  execute function public.keep_new_move();

-- The same as in 2026-12-quotes.sql, with the id (the page of the product has it in its address).
create or replace function public._quote_product_json(p public.products)
returns jsonb language sql immutable set search_path to 'public'
as $$
  select jsonb_build_object('id', p.id, 'rivhit_id', p.rivhit_id, 'name', p.name, 'sku', p.sku, 'barcode', p.barcode,
    'price', p.price, 'stock_quantity', p.stock_quantity, 'picture_link', p.picture_link,
    'rotation_override', p.rotation_override, 'is_active', coalesce(p.is_active, false))
$$;
revoke all on function public._quote_product_json(public.products) from public, anon, authenticated, service_role;
