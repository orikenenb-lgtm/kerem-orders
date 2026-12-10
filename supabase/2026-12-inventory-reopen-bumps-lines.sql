-- Reopening a count bumps the version of every line in it, so a save that was
-- waiting on a device from BEFORE the approval (same old version) is refused as a
-- conflict instead of silently recounting a line that was already sent to Rivhit.
-- One-time: the same bump for lines of counts that are already reopened (draft)
-- and were processed by a sync.
-- ROLLBACK: restore inv_reopen_count from supabase/2026-12-inventory-count-while-syncing.sql.

create or replace function public.inv_reopen_count(p_count_id uuid, p_expected_version integer)
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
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

  update public.inventory_count_lines l set version = l.version + 1 where l.count_id = p_count_id;

  perform public.inv_log(p_count_id, null, 'count_reopened', jsonb_build_object('from', v_count.status));
  return 'draft';
end;
$function$;

update public.inventory_count_lines l set version = l.version + 1
from public.inventory_counts c
where c.id = l.count_id and c.status = 'draft'
  and l.sync_status in ('done', 'no_change', 'skipped', 'changed', 'failed');
