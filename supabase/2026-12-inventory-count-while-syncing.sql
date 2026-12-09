-- Stock count: keep counting while an approved count is still being sent to Rivhit.
--
-- Until now only ONE count per warehouse could exist in any open state
-- (draft / approved / syncing / needs_attention), so a new count could not be
-- started while the previous one was updating. Now only ONE DRAFT per
-- warehouse is allowed; counts that are being sent (or need attention) run on
-- beside it. Every count is still approved by a person before anything is sent,
-- and the Rivhit quantity captured at each save protects against overlaps (an
-- item counted in two counts is simply asked for a recount if Rivhit moved).
--
-- ROLLBACK (only valid while at most one open count exists per warehouse):
--   drop index public.inventory_counts_one_draft_idx;
--   create unique index inventory_counts_one_active_idx on public.inventory_counts
--     (coalesce(storage_id, 0)) where status in ('draft','approved','syncing','needs_attention');
--   and restore inv_open_count / inv_reopen_count from the earlier migrations.

drop index if exists public.inventory_counts_one_active_idx;
create unique index if not exists inventory_counts_one_draft_idx
  on public.inventory_counts (coalesce(storage_id, 0)) where status = 'draft';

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
    and c.status = 'draft'
  limit 1;
  if v_existing is not null then
    raise exception 'INV_ACTIVE_EXISTS:%', v_existing;
  end if;

  begin
    insert into public.inventory_counts (storage_id, storage_name, note, created_by)
    values (p_storage_id, v_name, v_note, auth.uid())
    returning id into v_id;
  exception when unique_violation then
    select c.id into v_existing
    from public.inventory_counts c
    where coalesce(c.storage_id, 0) = coalesce(p_storage_id, 0)
      and c.status = 'draft'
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
      and c.status = 'draft' and c.id <> p_count_id
    limit 1;
    raise exception 'INV_ACTIVE_EXISTS:%', v_other;
  end;

  perform public.inv_log(p_count_id, null, 'count_reopened', jsonb_build_object('from', v_count.status));
  return 'draft';
end;
$$;
revoke all on function public.inv_reopen_count(uuid, integer) from public, anon;
grant execute on function public.inv_reopen_count(uuid, integer) to authenticated;
