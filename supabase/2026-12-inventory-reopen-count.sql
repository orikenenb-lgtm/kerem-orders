-- Stock count: keep counting in the SAME count after it was approved/synced.
--
-- inv_reopen_count(count, expected_version): a finished count (done, or
-- needs_attention with nothing left to send) goes back to 'draft'. New items
-- can be added; "approve" sends only the lines that are still pending.
-- Lines already sent to Rivhit stay final:
--   * inv_save_line   refuses to change a line that is done/no_change/sent/
--                     in_progress/unknown/skipped (INV_LINE_SENT); a changed
--                     or failed line can be recounted (back to pending).
--   * inv_delete_line refuses the same lines (INV_LINE_SENT).
--   * inv_cancel      refuses a count that already has such lines (INV_HAS_SENT),
--                     so cancelling can never hide documents that exist in Rivhit.
-- A normal draft count (all lines pending) behaves exactly as before.
--
-- Reopen is refused while a sync could still be running or has work left:
-- any line pending / in_progress / sent / unknown  -> INV_NOT_REOPENABLE.
-- Only one active count per warehouse exists, so reopening is refused with
-- INV_ACTIVE_EXISTS when another count is open for the same warehouse.
--
-- ROLLBACK: restore the previous bodies of inv_save_line / inv_delete_line /
-- inv_cancel from supabase/2026-11-staff-access.sql, then
--   drop function public.inv_reopen_count(uuid, integer);
-- (a count that was reopened simply stays a draft; nothing else depends on it).

create or replace function public.inv_reopen_count(p_count_id uuid, p_expected_version integer)
returns text
language plpgsql security definer set search_path to 'public'
as $$
declare
  v_count public.inventory_counts%rowtype;
  v_busy  integer;
  v_other uuid;
begin
  if not public.inv_can('approve') then raise exception 'להנהלה בלבד'; end if;

  select * into v_count from public.inventory_counts c where c.id = p_count_id for update;
  if not found then raise exception 'INV_NOT_FOUND'; end if;
  if v_count.status not in ('done', 'needs_attention') or p_expected_version is distinct from v_count.version then
    raise exception 'INV_CONFLICT:%:%', v_count.status, v_count.version;
  end if;

  select count(*) into v_busy from public.inventory_count_lines l
  where l.count_id = p_count_id and l.sync_status in ('pending', 'in_progress', 'sent', 'unknown');
  if v_busy > 0 then raise exception 'INV_NOT_REOPENABLE:%', v_busy; end if;

  begin
    update public.inventory_counts c set status = 'draft', finished_at = null, version = c.version + 1
    where c.id = p_count_id;
  exception when unique_violation then
    select c.id into v_other from public.inventory_counts c
    where coalesce(c.storage_id, 0) = coalesce(v_count.storage_id, 0)
      and c.status in ('draft', 'approved', 'syncing', 'needs_attention') and c.id <> p_count_id
    limit 1;
    raise exception 'INV_ACTIVE_EXISTS:%', v_other;
  end;

  perform public.inv_log(p_count_id, null, 'count_reopened', jsonb_build_object('from', v_count.status));
  return 'draft';
end;
$$;
revoke all on function public.inv_reopen_count(uuid, integer) from public, anon;
grant execute on function public.inv_reopen_count(uuid, integer) to authenticated;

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

  select * into v_count from public.inventory_counts c where c.id = p_count_id for update;
  if not found then raise exception 'INV_NOT_FOUND'; end if;

  select * into v_line from public.inventory_count_lines l
  where l.count_id = p_count_id and l.product_id = p_product_id
  for update;

  if v_count.status = 'draft' then
    -- A reopened count can hold lines already sent to Rivhit: those are final.
    if v_line.id is not null then
      if v_line.sync_status in ('changed', 'failed') then
        v_recount := true;
      elsif v_line.sync_status <> 'pending' then
        raise exception 'INV_LINE_SENT';
      end if;
    end if;
  elsif v_count.status = 'needs_attention' and v_line.id is not null and v_line.sync_status = 'changed' then
    v_recount := true;
  else
    raise exception 'INV_NOT_DRAFT:%', v_count.status;
  end if;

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
  if v_line.sync_status not in ('pending', 'changed', 'failed') then raise exception 'INV_LINE_SENT'; end if;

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
  -- A reopened count may hold lines already sent to Rivhit: never hide their documents.
  if exists (select 1 from public.inventory_count_lines l where l.count_id = p_count_id
             and l.sync_status in ('done', 'no_change', 'sent', 'in_progress', 'unknown', 'skipped')) then
    raise exception 'INV_HAS_SENT';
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
