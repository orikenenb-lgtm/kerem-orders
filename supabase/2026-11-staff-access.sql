-- Staff access levels, cost price, discontinued items in the stock count,
-- and Excel exports (additive; profiles.role is NOT changed anywhere).
--
-- WHY A SEPARATE TABLE: profiles.role = 'manager' is hard-coded in 11
-- functions and many RLS policies (orders, prices, discounts, collections...).
-- Renaming or adding roles there would silently strip access. So the role
-- column keeps its meaning ('manager' = full site manager), and the new levels
-- live in staff_access on top of it:
--
--   level          profiles.role   stock count                       cost price
--   owner          manager         everything + grants access        yes
--   manager_full   manager         everything                        yes
--   manager        manager         everything (as today)             no
--   count_approve  unchanged       scan, count, approve to Rivhit    no
--   count_only     unchanged       scan, count                       no
--   viewer         unchanged       see counts, history, exports      no
--
-- A manager without a staff_access row is a regular 'manager' (backwards
-- compatible). Every current manager becomes an 'owner' below.
-- Only owners may give/take access, and (new) only owners may move a profile
-- into or out of role 'manager'; regular managers can still toggle
-- customer <-> agent exactly as before.
--
-- Discontinued (ניגמרים) and other hidden products can now be COUNTED when
-- scanned or searched explicitly. Nothing is ever added to a count by itself,
-- and trg_hide_discontinued keeps them hidden from customers.
--
-- Cost price: product_costs (cost_nis from Rivhit Item.List), readable only by
-- owner / manager_full. Never added to products (every logged-in customer can
-- read products). Refreshed hourly by cron job 'refresh-product-costs'.
--
-- ROLLBACK:
--   select cron.unschedule('refresh-product-costs');
--   re-apply supabase/2026-11-inventory-count.sql (restores the 8 inv_* functions
--     and is_active filters) and the previous protect_privileged_profile_cols
--     (see supabase/2026-11-staff-access.prev-protect.sql);
--   drop policy if exists inventory_settings_staff_read on public.inventory_settings;
--   drop policy if exists inventory_counts_staff_read on public.inventory_counts;
--   drop policy if exists inventory_count_lines_staff_read on public.inventory_count_lines;
--   drop policy if exists inventory_events_staff_read on public.inventory_events;
--   grant select on public.product_edit_requests to authenticated;
--   drop function if exists public.inv_products_info(uuid[]), public.inv_product(uuid), public.inv_actor_names(uuid[]);
--   drop function if exists public.inv_export_stock(), public.inv_export_count(uuid),
--     public.inv_item_cost(uuid), public.refresh_product_costs(), public.team_list(),
--     public.set_staff_level(uuid, text), public.my_staff_access(),
--     public.staff_level_for(uuid), public.inv_can(text), public.can_see_cost(),
--     public.is_owner(), public.staff_level();
--   drop table if exists public.product_costs, public.staff_access;  (drops their 2 policies)

-- ---------------------------------------------------------------- tables --

create table if not exists public.staff_access (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  level      text not null,
  granted_by uuid,
  granted_at timestamptz not null default now(),
  constraint staff_access_level_check
    check (level in ('owner', 'manager_full', 'manager', 'count_approve', 'count_only', 'viewer'))
);
alter table public.staff_access enable row level security;
revoke all on public.staff_access from anon, authenticated;

create table if not exists public.product_costs (
  product_id uuid primary key references public.products(id) on delete cascade,
  rivhit_id  integer not null,
  cost_nis   numeric(12,2),
  updated_at timestamptz not null default now()
);
alter table public.product_costs enable row level security;
revoke all on public.product_costs from anon, authenticated;

-- --------------------------------------------------------------- helpers --

-- The caller's level, or null. Manager tiers count only while the profile is
-- still a 'manager' (so demoting the role always wins).
create or replace function public.staff_level_for(p_uid uuid)
returns text
language sql stable security definer set search_path to 'public'
as $$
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
$$;
revoke all on function public.staff_level_for(uuid) from public, anon, authenticated;
grant execute on function public.staff_level_for(uuid) to service_role;

create or replace function public.staff_level()
returns text
language sql stable security definer set search_path to 'public'
as $$ select public.staff_level_for(auth.uid()) $$;
revoke all on function public.staff_level() from public, anon;
grant execute on function public.staff_level() to authenticated;

create or replace function public.is_owner()
returns boolean
language sql stable security definer set search_path to 'public'
as $$ select coalesce(public.staff_level() = 'owner', false) $$;
revoke all on function public.is_owner() from public, anon;
grant execute on function public.is_owner() to authenticated;

create or replace function public.can_see_cost()
returns boolean
language sql stable security definer set search_path to 'public'
as $$ select coalesce(public.staff_level() in ('owner', 'manager_full'), false) $$;
revoke all on function public.can_see_cost() from public, anon;
grant execute on function public.can_see_cost() to authenticated;

-- What the caller may do in the stock count:
--   view    see counts / lines / history          (every level)
--   count   open a count, scan, save, delete lines (all but viewer)
--   approve approve / cancel / resolve             (managers + count_approve)
--   report  Excel exports                          (all but count_only)
--   manage  item edits, photos, prices             (manager tiers only)
create or replace function public.inv_can(p_action text)
returns boolean
language sql stable security definer set search_path to 'public'
as $$
  select coalesce(case p_action
    when 'view'    then public.staff_level() in ('owner','manager_full','manager','count_approve','count_only','viewer')
    when 'count'   then public.staff_level() in ('owner','manager_full','manager','count_approve','count_only')
    when 'approve' then public.staff_level() in ('owner','manager_full','manager','count_approve')
    when 'report'  then public.staff_level() in ('owner','manager_full','manager','count_approve','viewer')
    when 'manage'  then public.staff_level() in ('owner','manager_full','manager')
    else false end, false)
$$;
revoke all on function public.inv_can(text) from public, anon;
grant execute on function public.inv_can(text) to authenticated;

-- For the UI: the caller's level and capabilities in one call.
create or replace function public.my_staff_access()
returns jsonb
language sql stable security definer set search_path to 'public'
as $$
  select jsonb_build_object(
    'level', public.staff_level(),
    'view', public.inv_can('view'), 'count', public.inv_can('count'),
    'approve', public.inv_can('approve'), 'report', public.inv_can('report'),
    'manage', public.inv_can('manage'), 'cost', public.can_see_cost(),
    'owner', public.is_owner())
$$;
revoke all on function public.my_staff_access() from public, anon;
grant execute on function public.my_staff_access() to authenticated;

-- RLS: each user sees their own row; owners see all. Writes: set_staff_level only.
drop policy if exists staff_access_read on public.staff_access;
create policy staff_access_read on public.staff_access
  for select to authenticated using (user_id = (select auth.uid()) or (select public.is_owner()));
grant select on public.staff_access to authenticated;

drop policy if exists product_costs_read on public.product_costs;
create policy product_costs_read on public.product_costs
  for select to authenticated using ((select public.can_see_cost()));
grant select on public.product_costs to authenticated;

-- Stock-count tables: staff with 'view' may read (managers already can).
drop policy if exists inventory_settings_staff_read on public.inventory_settings;
create policy inventory_settings_staff_read on public.inventory_settings
  for select to authenticated using ((select public.inv_can('view')));
drop policy if exists inventory_counts_staff_read on public.inventory_counts;
create policy inventory_counts_staff_read on public.inventory_counts
  for select to authenticated using ((select public.inv_can('view')));
drop policy if exists inventory_count_lines_staff_read on public.inventory_count_lines;
create policy inventory_count_lines_staff_read on public.inventory_count_lines
  for select to authenticated using ((select public.inv_can('view')));
drop policy if exists inventory_events_staff_read on public.inventory_events;
create policy inventory_events_staff_read on public.inventory_events
  for select to authenticated using ((select public.inv_can('view')) and kind <> 'access_changed');

-- product_edit_requests.rivhit_before is the full Rivhit item record the sync
-- snapshots (it includes cost_nis). Readable by the server only: logged-in
-- users get every other column (the site reads id/status/last_error/finished_at).
revoke select on public.product_edit_requests from authenticated;
grant select (id, product_id, rivhit_id, old_name, new_name, old_barcode, new_barcode,
              old_sku, new_sku, old_price, new_price, old_description, new_description,
              status, requested_by, requested_at, finished_at, attempts, last_error)
  on public.product_edit_requests to authenticated;

-- ------------------------------------------------- owners manage access --

-- Seed: every current manager becomes an owner (today: exactly one).
insert into public.staff_access (user_id, level, granted_by)
select p.id, 'owner', null from public.profiles p
join auth.users u on u.id = p.id
where p.role = 'manager'
on conflict (user_id) do nothing;

create or replace function public.team_list()
returns table (user_id uuid, full_name text, business_name text, email text, role text, level text)
language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if not public.is_owner() then raise exception 'לבעלים בלבד'; end if;
  return query
    select p.id, p.full_name, p.business_name, coalesce(p.email, u.email::text), p.role,
           public.staff_level_for(p.id)
    from public.profiles p
    left join auth.users u on u.id = p.id
    order by (public.staff_level_for(p.id) is null), p.full_name, p.id;
end;
$$;
revoke all on function public.team_list() from public, anon;
grant execute on function public.team_list() to authenticated;

-- p_level: one of the six levels, or 'none' to remove all staff access.
-- Manager tiers set profiles.role = 'manager'; every other choice moves a
-- 'manager' profile back to 'customer' (an agent/customer keeps their role).
-- The last owner can never be removed or demoted.
create or replace function public.set_staff_level(p_user_id uuid, p_level text)
returns text
language plpgsql security definer set search_path to 'public'
as $$
declare
  v_prof  public.profiles%rowtype;
  v_old   text;
  v_level text := btrim(coalesce(p_level, ''));
  v_role  text;
begin
  if not public.is_owner() then raise exception 'לבעלים בלבד'; end if;
  if v_level not in ('owner','manager_full','manager','count_approve','count_only','viewer','none') then
    raise exception 'INV_BAD_INPUT:level';
  end if;
  select * into v_prof from public.profiles p where p.id = p_user_id for update;
  if not found then raise exception 'INV_NOT_FOUND'; end if;
  v_old := public.staff_level_for(p_user_id);

  -- Serialize owner changes, then refuse to remove the last owner.
  perform 1 from public.staff_access s where s.level = 'owner' for update;
  if v_old = 'owner' and v_level <> 'owner'
     and (select count(*) from public.staff_access s join public.profiles p on p.id = s.user_id
          where s.level = 'owner' and p.role = 'manager') <= 1 then
    raise exception 'STAFF_LAST_OWNER';
  end if;

  if v_level = 'none' then
    delete from public.staff_access s where s.user_id = p_user_id;
  else
    insert into public.staff_access (user_id, level, granted_by)
    values (p_user_id, v_level, auth.uid())
    on conflict (user_id) do update set level = excluded.level, granted_by = excluded.granted_by, granted_at = now();
  end if;

  v_role := v_prof.role;
  if v_level in ('owner','manager_full','manager') then
    v_role := 'manager';
  elsif v_prof.role = 'manager' then
    v_role := 'customer';
  end if;
  if v_role is distinct from v_prof.role then
    -- The only path allowed to move a profile into/out of 'manager'
    -- (protect_privileged_profile_cols checks this transaction-local flag).
    perform set_config('app.staff_rpc', '1', true);
    update public.profiles p set role = v_role where p.id = p_user_id;
    perform set_config('app.staff_rpc', '', true);
  end if;

  perform public.inv_log(null, null, 'access_changed', jsonb_build_object(
    'user_id', p_user_id, 'from', v_old, 'to', nullif(v_level, 'none'),
    'role_from', v_prof.role, 'role_to', v_role));
  return public.staff_level_for(p_user_id);
end;
$$;
revoke all on function public.set_staff_level(uuid, text) from public, anon;
grant execute on function public.set_staff_level(uuid, text) to authenticated;

-- ------------------------------------------------------------ cost price --

create or replace function public.inv_item_cost(p_product_id uuid)
returns numeric
language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if not public.can_see_cost() then raise exception 'להנהלה בלבד'; end if;
  return (select c.cost_nis from public.product_costs c where c.product_id = p_product_id);
end;
$$;
revoke all on function public.inv_item_cost(uuid) from public, anon;
grant execute on function public.inv_item_cost(uuid) to authenticated;

-- Pulls cost_nis for every product the site knows from Rivhit Item.List.
-- Read-only against Rivhit; writes only product_costs. Refuses an empty or
-- failed answer (never wipes costs).
create or replace function public.refresh_product_costs()
returns integer
language plpgsql security definer set search_path to 'public', 'extensions'
as $$
declare
  v_tok  text;
  v_res  extensions.http_response;
  v_body jsonb;
  v_n    integer;
begin
  v_tok := public._get_rivhit_token();
  if v_tok is null or v_tok = '' then raise exception 'no Rivhit token'; end if;
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '90000');
  v_res := extensions.http_post(
    'https://api.rivhit.co.il/online/RivhitOnlineAPI.svc/Item.List',
    json_build_object('api_token', v_tok)::text, 'application/json');
  if v_res.status <> 200 then raise exception 'Item.List HTTP %', v_res.status; end if;
  v_body := v_res.content::jsonb;
  if coalesce((v_body->>'error_code')::int, -1) <> 0 then raise exception 'Item.List error_code %', v_body->>'error_code'; end if;
  if jsonb_array_length(coalesce(v_body->'data'->'item_list', '[]'::jsonb)) = 0 then
    raise exception 'Item.List returned nothing — costs left unchanged';
  end if;

  insert into public.product_costs as c (product_id, rivhit_id, cost_nis, updated_at)
  select distinct on (p.id) p.id, p.rivhit_id, round((it->>'cost_nis')::numeric, 2), now()
  from jsonb_array_elements(v_body->'data'->'item_list') it
  join public.products p on p.rivhit_id = (it->>'item_id')::int
  where (it->>'item_id') ~ '^[0-9]{1,9}$'
    and (it->>'cost_nis') ~ '^-?[0-9]{1,9}(\.[0-9]+)?$'
  order by p.id
  on conflict (product_id) do update
    set cost_nis = excluded.cost_nis, rivhit_id = excluded.rivhit_id, updated_at = excluded.updated_at
    where c.cost_nis is distinct from excluded.cost_nis or c.rivhit_id <> excluded.rivhit_id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.refresh_product_costs() from public, anon, authenticated;

-- ---------------------------------------------------------------- exports --

-- One count, every line, with category; ordered by category then name.
-- Sale price for manager tiers only, cost for owner/manager_full only.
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
        'before_qty', coalesce(l.rivhit_baseline_qty, l.baseline_qty),
        'counted_qty', l.counted_qty,
        'diff', l.counted_qty - coalesce(l.rivhit_baseline_qty, l.baseline_qty),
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

-- The whole stock (every product the site knows from Rivhit), by category.
create or replace function public.inv_export_stock()
returns jsonb
language plpgsql stable security definer set search_path to 'public'
as $$
declare
  v_price boolean := public.inv_can('manage');
  v_cost  boolean := public.can_see_cost();
begin
  if not public.inv_can('report') then raise exception 'להנהלה בלבד'; end if;
  return jsonb_build_object(
    'with_price', v_price, 'with_cost', v_cost, 'generated_at', now(),
    'products', coalesce((
      select jsonb_agg(jsonb_build_object(
        'category', coalesce(nullif(p.category, ''), 'ללא קטגוריה'),
        'name', p.name, 'sku', p.sku, 'barcode', p.barcode, 'rivhit_id', p.rivhit_id,
        'shown_on_site', coalesce(p.is_active, false),
        'stock', coalesce(p.stock_quantity, 0),
        'price', case when v_price then p.price end,
        'cost', case when v_cost then c.cost_nis end)
        order by coalesce(nullif(p.category, ''), 'ללא קטגוריה'), p.name, p.id)
      from public.products p
      left join public.product_costs c on c.product_id = p.id
      where p.rivhit_id is not null), '[]'::jsonb));
end;
$$;
revoke all on function public.inv_export_stock() from public, anon;
grant execute on function public.inv_export_stock() to authenticated;

-- ------------------------------------- stock-count functions (generated) --
-- Generated from supabase/2026-11-inventory-count.sql: identical except the
-- permission line (is_manager -> inv_can) and, for lookup/search/save, the
-- is_active filter (hidden products can be counted when scanned/searched).

-- inv_lookup: permission 'count' ; hidden/discontinued products findable
create or replace function public.inv_lookup(p_code text)
returns table (
  product_id uuid, rivhit_id integer, name text, sku text, barcode text,
  picture_link text, rotation_override smallint, stock_quantity integer,
  unit_name text, display_qty integer, display_name text, is_active boolean,
  updated_at timestamptz
)
language plpgsql stable security definer set search_path to 'public'
as $$
declare
  v_code  text;
  v_codes text[];
begin
  if not public.inv_can('count') then raise exception 'להנהלה בלבד'; end if;

  v_code := btrim(coalesce(p_code, ''));
  if v_code !~ '^[0-9A-Za-z-]{1,32}$' then raise exception 'INV_BAD_CODE'; end if;

  v_codes := array[v_code];
  if v_code ~ '^[0-9]{12}$' then
    v_codes := v_codes || ('0' || v_code);          -- UPC-A scanned, EAN-13 stored
  elsif v_code ~ '^0[0-9]{12}$' then
    v_codes := v_codes || substr(v_code, 2);        -- EAN-13 scanned, UPC-A stored
  end if;

  return query
    select p.id, p.rivhit_id, p.name, p.sku, p.barcode, p.picture_link,
           p.rotation_override, p.stock_quantity, p.unit_name, p.display_qty,
           p.display_name, p.is_active, p.updated_at
    from public.products p
    where p.rivhit_id is not null
      and (p.sku = any (v_codes) or p.barcode = any (v_codes))
    order by p.is_active desc, p.name, p.id
    limit 20;
end;
$$;
revoke all on function public.inv_lookup(text) from public, anon;
grant execute on function public.inv_lookup(text) to authenticated;

-- inv_search: permission 'count' ; hidden/discontinued products findable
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
  v_q text;
begin
  if not public.inv_can('count') then raise exception 'להנהלה בלבד'; end if;

  -- sanitizeQuery: , ( ) % _ become spaces; backslash too (the ilike escape).
  v_q := btrim(regexp_replace(regexp_replace(coalesce(p_q, ''), '[,()%_\\]', ' ', 'g'), '\s+', ' ', 'g'));
  v_q := left(v_q, 64);
  if v_q = '' then return; end if;

  return query
    select p.id, p.rivhit_id, p.name, p.sku, p.barcode, p.picture_link,
           p.rotation_override, p.stock_quantity, p.unit_name, p.display_qty,
           p.display_name, p.is_active, p.updated_at
    from public.products p
    where p.rivhit_id is not null
      and (p.name ilike '%' || v_q || '%'
           or p.sku ilike '%' || v_q || '%'
           or p.barcode ilike '%' || v_q || '%')
    order by p.is_active desc, p.name, p.id
    limit 30;
end;
$$;
revoke all on function public.inv_search(text) from public, anon;
grant execute on function public.inv_search(text) to authenticated;

-- inv_open_count: permission 'count'
create or replace function public.inv_open_count(p_storage_id integer, p_storage_name text, p_note text)
returns uuid
language plpgsql security definer set search_path to 'public'
as $$
declare
  v_existing uuid;
  v_id       uuid;
  v_name     text := nullif(btrim(coalesce(p_storage_name, '')), '');
  v_note     text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not public.inv_can('count') then raise exception 'להנהלה בלבד'; end if;

  if length(v_name) > 100 then raise exception 'INV_BAD_INPUT:storage_name'; end if;
  if length(v_note) > 500 then raise exception 'INV_BAD_INPUT:note'; end if;

  select c.id into v_existing
  from public.inventory_counts c
  where coalesce(c.storage_id, 0) = coalesce(p_storage_id, 0)
    and c.status in ('draft', 'approved', 'syncing', 'needs_attention')
  limit 1;
  if v_existing is not null then
    raise exception 'INV_ACTIVE_EXISTS:%', v_existing;
  end if;

  begin
    insert into public.inventory_counts (storage_id, storage_name, note, created_by)
    values (p_storage_id, v_name, v_note, auth.uid())
    returning id into v_id;
  exception when unique_violation then
    -- Another manager opened one between our check and our insert.
    select c.id into v_existing
    from public.inventory_counts c
    where coalesce(c.storage_id, 0) = coalesce(p_storage_id, 0)
      and c.status in ('draft', 'approved', 'syncing', 'needs_attention')
    limit 1;
    raise exception 'INV_ACTIVE_EXISTS:%', v_existing;
  end;

  perform public.inv_log(v_id, null, 'count_opened',
    jsonb_build_object('storage_id', p_storage_id, 'storage_name', v_name, 'note', v_note));
  return v_id;
end;
$$;
revoke all on function public.inv_open_count(integer, text, text) from public, anon;
grant execute on function public.inv_open_count(integer, text, text) to authenticated;

-- inv_save_line: permission 'count' ; hidden/discontinued products findable
create or replace function public.inv_save_line(
  p_count_id uuid, p_product_id uuid, p_counted integer, p_expected_version integer, p_code text
)
returns table (line_id uuid, version integer, counted_qty integer, baseline_qty integer, counted_at timestamptz)
language plpgsql security definer set search_path to 'public'
as $$
declare
  v_count   public.inventory_counts%rowtype;
  v_prod    public.products%rowtype;
  v_line    public.inventory_count_lines%rowtype;
  v_code    text := nullif(btrim(coalesce(p_code, '')), '');
  v_recount boolean := false;
  v_new     public.inventory_count_lines%rowtype;
begin
  if not public.inv_can('count') then raise exception 'להנהלה בלבד'; end if;

  if p_counted is null or p_counted < 0 or p_counted > 10000000 then
    raise exception 'INV_BAD_QTY';
  end if;
  if v_code is not null and v_code !~ '^[0-9A-Za-z-]{1,32}$' then
    raise exception 'INV_BAD_CODE';
  end if;

  -- Lock the count: serialises saves against approve/cancel and each other.
  select * into v_count from public.inventory_counts c where c.id = p_count_id for update;
  if not found then raise exception 'INV_NOT_FOUND'; end if;

  select * into v_line from public.inventory_count_lines l
  where l.count_id = p_count_id and l.product_id = p_product_id
  for update;

  if v_count.status = 'draft' then
    null;
  elsif v_count.status = 'needs_attention' and v_line.id is not null and v_line.sync_status = 'changed' then
    v_recount := true;
  else
    raise exception 'INV_NOT_DRAFT:%', v_count.status;
  end if;

  -- The baseline comes from products, here, now. Never from the client.
  select * into v_prod from public.products p where p.id = p_product_id;
  if not found then raise exception 'INV_NOT_FOUND'; end if;
  if v_prod.rivhit_id is null then
    raise exception 'INV_PRODUCT_UNAVAILABLE';
  end if;

  if v_line.id is null then
    if p_expected_version is not null then
      raise exception 'INV_CONFLICT';          -- the line was deleted meanwhile
    end if;
    begin
      insert into public.inventory_count_lines as l
        (count_id, product_id, rivhit_id, product_name, code_scanned, counted_qty,
         baseline_qty, baseline_at, rivhit_baseline_qty, rivhit_baseline_at, counted_by, counted_at, version)
      values
        (p_count_id, p_product_id, v_prod.rivhit_id, coalesce(v_prod.name, ''), v_code, p_counted,
         coalesce(v_prod.stock_quantity, 0), v_prod.updated_at, null, null, auth.uid(), now(), 1)
      returning l.* into v_new;
    exception when unique_violation then
      raise exception 'INV_CONFLICT';
    end;
  else
    if p_expected_version is distinct from v_line.version then
      raise exception 'INV_CONFLICT:%:%', v_line.counted_qty, v_line.version;
    end if;
    update public.inventory_count_lines l set
      rivhit_id    = v_prod.rivhit_id,
      product_name = coalesce(v_prod.name, l.product_name),
      code_scanned = coalesce(v_code, l.code_scanned),
      counted_qty  = p_counted,
      baseline_qty = coalesce(v_prod.stock_quantity, 0),
      baseline_at  = v_prod.updated_at,
      -- R3: a new quantity needs a new Rivhit baseline (capture_baseline).
      rivhit_baseline_qty = null,
      rivhit_baseline_at  = null,
      counted_by   = auth.uid(),
      counted_at   = now(),
      version      = l.version + 1,
      sync_status  = case when v_recount then 'pending' else l.sync_status end,
      sync_ref     = case when v_recount then null else l.sync_ref end,
      last_error   = case when v_recount then null else l.last_error end
    where l.id = v_line.id
    returning l.* into v_new;
  end if;

  -- R4: any change to the lines invalidates an approval screen rendered before it.
  update public.inventory_counts c set version = c.version + 1 where c.id = p_count_id;

  perform public.inv_log(p_count_id, p_product_id, 'line_saved', jsonb_build_object(
    'line_id', v_new.id,
    'recount', v_recount,
    'code', v_code,
    'before', case when v_line.id is null then null else jsonb_build_object(
      'counted_qty', v_line.counted_qty, 'baseline_qty', v_line.baseline_qty,
      'version', v_line.version, 'sync_status', v_line.sync_status) end,
    'after', jsonb_build_object(
      'counted_qty', v_new.counted_qty, 'baseline_qty', v_new.baseline_qty,
      'baseline_at', v_new.baseline_at, 'version', v_new.version)));

  return query select v_new.id, v_new.version, v_new.counted_qty, v_new.baseline_qty, v_new.counted_at;
end;
$$;
revoke all on function public.inv_save_line(uuid, uuid, integer, integer, text) from public, anon;
grant execute on function public.inv_save_line(uuid, uuid, integer, integer, text) to authenticated;

-- inv_delete_line: permission 'count'
create or replace function public.inv_delete_line(p_count_id uuid, p_product_id uuid, p_expected_version integer)
returns void
language plpgsql security definer set search_path to 'public'
as $$
declare
  v_count public.inventory_counts%rowtype;
  v_line  public.inventory_count_lines%rowtype;
begin
  if not public.inv_can('count') then raise exception 'להנהלה בלבד'; end if;

  select * into v_count from public.inventory_counts c where c.id = p_count_id for update;
  if not found then raise exception 'INV_NOT_FOUND'; end if;
  if v_count.status <> 'draft' then raise exception 'INV_NOT_DRAFT:%', v_count.status; end if;

  select * into v_line from public.inventory_count_lines l
  where l.count_id = p_count_id and l.product_id = p_product_id
  for update;
  if not found then raise exception 'INV_CONFLICT'; end if;
  if p_expected_version is distinct from v_line.version then
    raise exception 'INV_CONFLICT:%:%', v_line.counted_qty, v_line.version;
  end if;

  delete from public.inventory_count_lines l where l.id = v_line.id;
  update public.inventory_counts c set version = c.version + 1 where c.id = p_count_id;   -- R4

  perform public.inv_log(p_count_id, p_product_id, 'line_deleted', jsonb_build_object(
    'line_id', v_line.id, 'product_name', v_line.product_name,
    'counted_qty', v_line.counted_qty, 'baseline_qty', v_line.baseline_qty,
    'version', v_line.version));
end;
$$;
revoke all on function public.inv_delete_line(uuid, uuid, integer) from public, anon;
grant execute on function public.inv_delete_line(uuid, uuid, integer) to authenticated;

-- inv_approve: permission 'approve'
create or replace function public.inv_approve(p_count_id uuid, p_expected_version integer)
returns text
language plpgsql security definer set search_path to 'public'
as $$
declare
  v_count   public.inventory_counts%rowtype;
  v_thr     integer;
  v_summary jsonb;
begin
  if not public.inv_can('approve') then raise exception 'להנהלה בלבד'; end if;

  select * into v_count from public.inventory_counts c where c.id = p_count_id for update;
  if not found then raise exception 'INV_NOT_FOUND'; end if;
  if v_count.status <> 'draft' or p_expected_version is distinct from v_count.version then
    raise exception 'INV_CONFLICT:%:%', v_count.status, v_count.version;
  end if;

  select coalesce((select s.highlight_abs_diff from public.inventory_settings s where s.id = 1), 20)
  into v_thr;

  select jsonb_build_object(
           'lines',          count(*),
           'total_counted',  coalesce(sum(l.counted_qty), 0),
           'total_baseline', coalesce(sum(l.baseline_qty), 0),
           'total_diff',     coalesce(sum(l.counted_qty - l.baseline_qty), 0),
           'lines_with_diff', count(*) filter (where l.counted_qty <> l.baseline_qty),
           'lines_highlighted', count(*) filter (where abs(l.counted_qty - l.baseline_qty) >= v_thr),
           'highlight_abs_diff', v_thr)
  into v_summary
  from public.inventory_count_lines l
  where l.count_id = p_count_id;

  if (v_summary->>'lines')::int < 1 then raise exception 'INV_EMPTY'; end if;

  update public.inventory_counts c set
    status      = 'approved',
    approved_by = auth.uid(),
    approved_at = now(),
    version     = c.version + 1
  where c.id = p_count_id;

  perform public.inv_log(p_count_id, null, 'count_approved', v_summary);
  return 'approved';
end;
$$;
revoke all on function public.inv_approve(uuid, integer) from public, anon;
grant execute on function public.inv_approve(uuid, integer) to authenticated;

-- inv_cancel: permission 'approve'
create or replace function public.inv_cancel(p_count_id uuid, p_expected_version integer)
returns void
language plpgsql security definer set search_path to 'public'
as $$
declare
  v_count public.inventory_counts%rowtype;
  v_lines integer;
begin
  if not public.inv_can('approve') then raise exception 'להנהלה בלבד'; end if;

  select * into v_count from public.inventory_counts c where c.id = p_count_id for update;
  if not found then raise exception 'INV_NOT_FOUND'; end if;
  if v_count.status <> 'draft' or p_expected_version is distinct from v_count.version then
    raise exception 'INV_CONFLICT:%:%', v_count.status, v_count.version;
  end if;

  select count(*) into v_lines from public.inventory_count_lines l where l.count_id = p_count_id;

  update public.inventory_counts c set
    status      = 'cancelled',
    finished_at = now(),
    version     = c.version + 1
  where c.id = p_count_id;

  perform public.inv_log(p_count_id, null, 'count_cancelled', jsonb_build_object('lines', v_lines));
end;
$$;
revoke all on function public.inv_cancel(uuid, integer) from public, anon;
grant execute on function public.inv_cancel(uuid, integer) to authenticated;

-- inv_resolve_line: permission 'approve'
create or replace function public.inv_resolve_line(p_line_id uuid, p_note text)
returns text
language plpgsql security definer set search_path to 'public'
as $$
declare
  v_note     text := btrim(coalesce(p_note, ''));
  v_count_id uuid;
  v_count    public.inventory_counts%rowtype;
  v_line     public.inventory_count_lines%rowtype;
  v_status   text;
begin
  if not public.inv_can('approve') then raise exception 'להנהלה בלבד'; end if;

  if length(v_note) < 3 or length(v_note) > 500 then raise exception 'INV_BAD_INPUT:note'; end if;

  select l.count_id into v_count_id from public.inventory_count_lines l where l.id = p_line_id;
  if v_count_id is null then raise exception 'INV_NOT_FOUND'; end if;

  -- Same lock order as the other RPCs: the count, then the line.
  select * into v_count from public.inventory_counts c where c.id = v_count_id for update;
  select * into v_line from public.inventory_count_lines l where l.id = p_line_id for update;
  if not found then raise exception 'INV_NOT_FOUND'; end if;

  if v_count.status <> 'needs_attention' or v_line.sync_status not in ('failed', 'unknown', 'changed') then
    raise exception 'INV_NOT_RESOLVABLE:%:%', v_count.status, v_line.sync_status;
  end if;

  update public.inventory_count_lines l set sync_status = 'skipped' where l.id = p_line_id;

  if exists (select 1 from public.inventory_count_lines l
             where l.count_id = v_count_id and l.sync_status not in ('done', 'no_change', 'skipped')) then
    v_status := 'needs_attention';
    update public.inventory_counts c set version = c.version + 1 where c.id = v_count_id;
  else
    v_status := 'done';
    update public.inventory_counts c set status = 'done', finished_at = now(), version = c.version + 1
    where c.id = v_count_id;
  end if;

  perform public.inv_log(v_count_id, v_line.product_id, 'line_skipped', jsonb_build_object(
    'line_id', p_line_id,
    'before_status', v_line.sync_status,
    'note', v_note,
    'sync_ref', v_line.sync_ref,
    'rivhit_doc_number', v_line.rivhit_doc_number,
    'last_error', v_line.last_error,
    'count_status', v_status,
    'mode', v_count.mode));
  return v_status;
end;
$$;
revoke all on function public.inv_resolve_line(uuid, text) from public, anon;
grant execute on function public.inv_resolve_line(uuid, text) to authenticated;


-- ------------------------------- product info for non-manager staff --
-- products RLS shows hidden (is_active=false) rows to managers only, so a
-- count_only / count_approve / viewer user could not see the category of a
-- discontinued item they counted. These RPCs return just what the stock
-- count needs, to anyone allowed to view counts.

-- Category + "shown on site" for a set of products (≤ 2000 ids).
create or replace function public.inv_products_info(p_ids uuid[])
returns table (product_id uuid, category text, is_active boolean)
language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if not public.inv_can('view') then raise exception 'להנהלה בלבד'; end if;
  if coalesce(array_length(p_ids, 1), 0) > 2000 then raise exception 'INV_BAD_INPUT:ids'; end if;
  return query
    select p.id, p.category, coalesce(p.is_active, false)
    from public.products p where p.id = any (p_ids);
end;
$$;
revoke all on function public.inv_products_info(uuid[]) from public, anon;
grant execute on function public.inv_products_info(uuid[]) to authenticated;

-- One product in the inv_lookup shape + category (reopen a line for a recount).
create or replace function public.inv_product(p_product_id uuid)
returns table (
  product_id uuid, rivhit_id integer, name text, sku text, barcode text,
  picture_link text, rotation_override smallint, stock_quantity integer,
  unit_name text, display_qty integer, display_name text, is_active boolean,
  updated_at timestamptz, category text
)
language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if not public.inv_can('count') then raise exception 'להנהלה בלבד'; end if;
  return query
    select p.id, p.rivhit_id, p.name, p.sku, p.barcode, p.picture_link,
           p.rotation_override, p.stock_quantity, p.unit_name, p.display_qty,
           p.display_name, p.is_active, p.updated_at, p.category
    from public.products p
    where p.id = p_product_id and p.rivhit_id is not null;
end;
$$;
revoke all on function public.inv_product(uuid) from public, anon;
grant execute on function public.inv_product(uuid) to authenticated;

-- Display names of the people in a count's history (≤ 200 ids). Names only.
create or replace function public.inv_actor_names(p_ids uuid[])
returns table (user_id uuid, name text)
language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if not public.inv_can('view') then raise exception 'להנהלה בלבד'; end if;
  if coalesce(array_length(p_ids, 1), 0) > 200 then raise exception 'INV_BAD_INPUT:ids'; end if;
  return query
    select p.id, coalesce(nullif(btrim(p.full_name), ''), 'צוות')
    from public.profiles p where p.id = any (p_ids);
end;
$$;
revoke all on function public.inv_actor_names(uuid[]) from public, anon;
grant execute on function public.inv_actor_names(uuid[]) to authenticated;

-- ------------------------------------- only owners grant 'manager' --
create or replace function public.protect_privileged_profile_cols()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
declare
  actor uuid := auth.uid();
begin
  if actor is null then
    return new; -- server context (service role / SQL editor / edge functions)
  end if;
  if exists (select 1 from public.profiles where id = actor and role = 'manager') then
    -- 2026-11 staff access: only an OWNER moves a profile into or out of
    -- 'manager' (set_staff_level). Regular managers keep every other right,
    -- including customer <-> agent.
    -- 2026-11 staff access: a profile moves into or out of 'manager' ONLY
    -- through set_staff_level() (owners only; keeps the last owner and the
    -- staff_access row consistent), which raises this transaction-local flag.
    if coalesce(current_setting('app.staff_rpc', true), '') <> '1' and (
         (tg_op = 'INSERT' and new.role = 'manager')
      or (tg_op = 'UPDATE' and new.role is distinct from old.role
          and (old.role = 'manager' or new.role = 'manager'))) then
      raise exception 'לבעלים בלבד: הרשאת מנהל ניתנת או מוסרת רק במסך ניהול הרשאות';
    end if;
    return new; -- managers may set these
  end if;
  if tg_op = 'INSERT' then
    new.role := 'customer';
    new.discount_percent := 0;
    new.rivhit_customer_id := null;
    new.max_discount_percent := 15;
    new.rivhit_agent_id := null;
    new.agent_user_id := null;
    new.agent_source := null;
    new.agent_assigned_at := null;
  else
    new.role := old.role;
    new.max_discount_percent := old.max_discount_percent;
    new.rivhit_agent_id := old.rivhit_agent_id;
    -- Discounts move only through set_customer_discount(), which raises this
    -- transaction-local flag around its own write. A client cannot set it.
    if coalesce(current_setting('app.discount_rpc', true), '') <> '1' then
      new.discount_percent := old.discount_percent;
    end if;
    -- Assignment (and the Rivhit link an agent may make for his own card)
    -- moves only through claim_customer(), under its own flag.
    if coalesce(current_setting('app.agent_rpc', true), '') <> '1' then
      new.rivhit_customer_id := old.rivhit_customer_id;
      new.agent_user_id := old.agent_user_id;
      new.agent_source := old.agent_source;
      new.agent_assigned_at := old.agent_assigned_at;
    end if;
  end if;
  return new;
end
$function$;

-- ------------------------------------------------ hourly cost refresh --
-- (skipped where pg_cron is not installed, e.g. the staging project)
do $$
begin
  if to_regnamespace('cron') is null then
    raise notice 'pg_cron not installed: refresh-product-costs not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'refresh-product-costs') then
    perform cron.unschedule('refresh-product-costs');
  end if;
  perform cron.schedule('refresh-product-costs', '38 * * * *', 'select public.refresh_product_costs()');
end $$;
