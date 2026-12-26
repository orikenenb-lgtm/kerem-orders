-- ============================================================================
-- public.quote_mark_line: a mark that is there already is answered with who made it.
--
-- To apply: run this file once, as it is, on every server (the function is only
-- replaced: same name, same arguments, same rights, not one row changes). It may be
-- run again. The order does not matter: the page of before does not read the new
-- word, and the new page does without it on a server of before.
--
-- WHY. Two workers pick one order. Both take the 12 cars off the shelf, both scan
-- them within the 20 seconds in which one phone does not know of the other (or for
-- as long as one has no network). The second mark is exactly the first one, so the
-- function answered "fine" and wrote nothing, both phones showed a tick, and the
-- box held 24. Asked for on 25 December: "that it marks it by itself, so that I do
-- not get confused and put it in twice".
--
-- WHAT CHANGES. Only that answer: with "already": {"name": who marked it, "mine":
-- the same account}. The screen then says it aloud, unless it was its own mark, sent
-- a second time because the first answer was lost (landing/lib/quotes.ts, confirmed).
--
-- HOW IT WAS TESTED. supabase/tests/quotes.test.sql, with this file twice on top of
-- 2026-12-quotes.sql, on a local Postgres 16.
--
-- TO SEE WHICH ONE IS HERE:
--   select pg_get_functiondef('public.quote_mark_line(integer,integer,integer,numeric,text,numeric,text,integer)'::regprocedure) like '%already%';
-- THE WAY BACK: the function of the same name in supabase/2026-12-quotes.sql.
-- ============================================================================

create or replace function public.quote_mark_line(p_number integer, p_line integer, p_item_id integer, p_line_quantity numeric,
  p_state text, p_picked_qty numeric, p_note text, p_expected_version integer)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  q      public.quotes%rowtype;
  l      record;
  m      public.quote_line_marks%rowtype;
  v_has  boolean;
  v_note text := nullif(public._quote_text(p_note), '');
  v_qty  numeric;
  v_ver  integer;
begin
  if public.quotes_can('pick') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  if p_line is null then raise exception 'QUOTE_BAD_INPUT:line'; end if;
  if p_item_id is null or p_item_id <= 0 then raise exception 'QUOTE_BAD_INPUT:item_id'; end if;
  if p_state is not null and p_state not in ('picked', 'partial', 'missing') then raise exception 'QUOTE_BAD_INPUT:state'; end if;
  if length(v_note) > 500 then raise exception 'QUOTE_BAD_INPUT:note'; end if;

  q := public._quote_lock_row(p_number);
  perform public._quote_guard(q, false);
  perform public._quote_guard_unfinished(p_number);
  if q.details is null then raise exception 'QUOTE_NO_DETAILS'; end if;
  -- The list sync saw that the quote changed in Rivhit, and its new lines are not
  -- here yet. The phone keeps the mark and sends it again when they are.
  if q.details_at is null then raise exception 'QUOTE_STALE'; end if;
  select x.item_id, x.quantity into l from public._quote_lines(q.details) x where x.line = p_line;
  if not found or l.item_id <> p_item_id or l.quantity is distinct from p_line_quantity then
    raise exception 'QUOTE_LINE_CHANGED';
  end if;

  -- a return line (-2) that was dealt with: nothing came off the shelf
  v_qty := case p_state when 'picked' then greatest(l.quantity, 0) when 'missing' then 0 when 'partial' then p_picked_qty end;
  if p_state = 'partial' and (v_qty is null or not (v_qty > 0 and v_qty < l.quantity) or scale(trim_scale(v_qty)) > 2) then
    raise exception 'QUOTE_BAD_INPUT:picked_qty';
  end if;

  select * into m from public.quote_line_marks x where x.quote_number = p_number and x.line = p_line;
  v_has := found;
  if not v_has and p_state is null then
    return jsonb_build_object('version', 0, 'pick_status', q.pick_status, 'quote_version', q.version);
  end if;
  if v_has and m.item_id = p_item_id and m.state = p_state and m.picked_qty = v_qty and m.note is not distinct from v_note then
    -- Nothing to write. But whoever sent it may just have put the product into the box a second time: the screen has to say so.
    return jsonb_build_object('version', m.version, 'pick_status', q.pick_status, 'quote_version', q.version,
                              'already', jsonb_build_object('name', m.marked_name, 'mine', m.marked_by is not distinct from auth.uid()));
  end if;
  v_ver := case when v_has then m.version else 0 end;
  if p_expected_version is distinct from v_ver then raise exception 'QUOTE_CONFLICT:%', v_ver; end if;

  if p_state is null then
    delete from public.quote_line_marks x where x.quote_number = p_number and x.line = p_line;
    v_ver := 0;
  elsif v_has then
    v_ver := m.version + 1;
    update public.quote_line_marks x
       set item_id = p_item_id, state = p_state, picked_qty = v_qty, note = v_note, marked_by = auth.uid(),
           marked_name = public._quote_actor_name(auth.uid()), marked_at = now(), version = v_ver
     where x.quote_number = p_number and x.line = p_line;
  else
    -- A line that was marked, cleared and marked again continues its numbering.
    -- Starting again at 1 would let an old phone pass the version check.
    select coalesce(max(greatest((e.detail->>'version')::int, (e.detail->>'version_before')::int)), 0) + 1 into v_ver
    from public.quote_events e
    where e.quote_number = p_number and e.kind in ('line_marked', 'line_cleared') and e.detail->>'line' = p_line::text;
    insert into public.quote_line_marks (quote_number, line, item_id, state, picked_qty, note, marked_by, marked_name, version)
    values (p_number, p_line, p_item_id, p_state, v_qty, v_note, auth.uid(), public._quote_actor_name(auth.uid()), v_ver);
  end if;

  perform public._quote_log(p_number, null, case when p_state is null then 'line_cleared' else 'line_marked' end,
    jsonb_build_object('line', p_line, 'item_id', p_item_id,
      'from', case when v_has then jsonb_build_object('state', m.state, 'picked_qty', m.picked_qty, 'note', m.note) end,
      'to', case when p_state is not null then jsonb_build_object('state', p_state, 'picked_qty', v_qty, 'note', v_note) end,
      'version_before', case when v_has then m.version else 0 end, 'version', v_ver));
  if p_state is not null and q.pick_status = 'new' then
    update public.quotes x set pick_status = 'picking', version = x.version + 1 where x.number = p_number returning * into q;
    perform public._quote_log(p_number, null, 'pick_status', jsonb_build_object('from', 'new', 'to', 'picking'));
  end if;
  return jsonb_build_object('version', v_ver, 'pick_status', q.pick_status, 'quote_version', q.version);
end;
$$;
