-- Stock count: an item already sent to Rivhit can be counted AGAIN in the same
-- (reopened) count. The line goes back to 'pending' with a fresh Rivhit baseline
-- after the new save, and the next approval sends a second, corrective document
-- computed against Rivhit's CURRENT quantity (which already contains the first
-- document), so Rivhit ends at the newly counted quantity.
--
-- The first document stays in Rivhit and in the history: the line's document
-- fields are cleared (the engine treats a line with a document number as "already
-- sent, verify only") and the old values are kept in the 'line_saved' event
-- (detail.prev_doc). Lines being sent right now or in an unknown state
-- (in_progress / sent / unknown) still cannot be changed (INV_LINE_SENT).
-- Deleting a sent line is still refused (inv_delete_line unchanged).
--
-- ROLLBACK: restore inv_save_line from supabase/2026-12-inventory-reopen-count.sql.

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
    if v_line.id is not null then
      if v_line.sync_status in ('changed', 'failed', 'done', 'no_change', 'skipped') then
        v_recount := true;            -- counted again: back to pending, a new document will follow
      elsif v_line.sync_status <> 'pending' then
        raise exception 'INV_LINE_SENT';   -- in_progress / sent / unknown: not now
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
      raise exception 'INV_CONFLICT';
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
      sync_status       = case when v_recount then 'pending' else l.sync_status end,
      sync_ref          = case when v_recount then null else l.sync_ref end,
      last_error        = case when v_recount then null else l.last_error end,
      rivhit_before_qty = case when v_recount then null else l.rivhit_before_qty end,
      delta             = case when v_recount then null else l.delta end,
      rivhit_doc_type   = case when v_recount then null else l.rivhit_doc_type end,
      rivhit_doc_number = case when v_recount then null else l.rivhit_doc_number end,
      rivhit_after_qty  = case when v_recount then null else l.rivhit_after_qty end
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
    'prev_doc', case when v_line.id is not null and v_line.rivhit_doc_number is not null then jsonb_build_object(
      'doc_number', v_line.rivhit_doc_number, 'doc_type', v_line.rivhit_doc_type,
      'before_qty', v_line.rivhit_before_qty, 'delta', v_line.delta, 'after_qty', v_line.rivhit_after_qty) end,
    'after', jsonb_build_object(
      'counted_qty', v_new.counted_qty, 'baseline_qty', v_new.baseline_qty,
      'baseline_at', v_new.baseline_at, 'version', v_new.version)));

  return query select v_new.id, v_new.version, v_new.counted_qty, v_new.baseline_qty, v_new.counted_at;
end;
$$;
revoke all on function public.inv_save_line(uuid, uuid, integer, integer, text) from public, anon;
grant execute on function public.inv_save_line(uuid, uuid, integer, integer, text) to authenticated;
