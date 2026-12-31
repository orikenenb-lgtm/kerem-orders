-- A day without Rivhit is an ordinary day (docs/DECISIONS.md D-053). What was missing after the orders, the quotes and the invoices:
--   * whole copies of the invoices and credit notes, so that each of them opens, prints and is corrected while Rivhit is silent
--   * changes of an item, and "ran out", that go on by themselves (inventory-sync, action run_edits) and show on the site at once
--   * rivhit_state() counts everything that waits, not only orders; and a paper for a document that is not in Rivhit yet
-- After 2026-12-documents.sql, 2026-12-customer-link.sql, 2026-12-finished-products.sql, 2026-12-mirror.sql, 2026-12-inventory-server-sync.sql
-- and 2026-11-inventory-item-details.sql: those take parts of this file away when they are run again, so this one comes after them. Additive, can be run again, holds no address.
--
-- By hand, once, on the server that is live, after the function inventory-sync that knows run_edits:
--   select cron.schedule('inventory-edits', '*/2 * * * *', 'select public.inv_cron_edits()');
--
-- ROLLBACK: select cron.unschedule('inventory-edits'); then drop function public.inv_cron_edits(), public.inv_edits_due(), public.document_paper(uuid),
--   public.rivhit_copies_wait(integer), public.rivhit_copy_keep(integer, integer, jsonb, text); drop table public.rivhit_copies; and run
--   inv_request_item_edit_v2, inv_close_item_edit, finished_products, inv_cron_sync, collect_cron_tick and rivhit_state again from their own files. The two columns may stay.

-- ------------------------------------------------------------- the copies --
-- Holds what Rivhit prints on a document, and with it a customer's address and number: for the functions of the server only.
create table if not exists public.rivhit_copies (
  doc_type   integer not null,
  doc_number integer not null,
  details    jsonb,                                -- null = it could not be read yet
  at         timestamptz,
  cancelled  boolean,                              -- what the list said when it was copied: another word there, and it is read again
  tries      integer not null default 0,
  tried      timestamptz not null default now(),
  error      text,
  primary key (doc_type, doc_number)
);
alter table public.rivhit_copies enable row level security;
revoke all on public.rivhit_copies from public, anon, authenticated, service_role;
grant select on public.rivhit_copies to service_role;

create or replace function public.rivhit_copy_keep(p_type integer, p_number integer, p_details jsonb, p_error text default null) returns void
language sql security definer set search_path to 'public' as $$
  insert into public.rivhit_copies as c (doc_type, doc_number, details, at, cancelled, tries, error)
  select p_type, p_number, p_details, case when p_details is not null then now() end,
    (select d.is_cancelled from public.collect_docs d where d.doc_type = p_type and d.doc_number = p_number), case when p_details is null then 1 else 0 end, left(p_error, 80)
  on conflict (doc_type, doc_number) do update set
    details = coalesce(excluded.details, c.details), at = coalesce(excluded.at, c.at), cancelled = case when excluded.details is null then c.cancelled else excluded.cancelled end,
    tries = case when excluded.details is null then c.tries + 1 else 0 end, tried = now(), error = excluded.error
$$;

/** Without a copy, or cancelled since it was made. The newest first; one that failed waits an hour, after five tries a day. */
create or replace function public.rivhit_copies_wait(p_limit integer) returns table (doc_type integer, doc_number integer)
language sql stable security definer set search_path to 'public' as $$
  select d.doc_type, d.doc_number from public.collect_docs d left join public.rivhit_copies c on c.doc_type = d.doc_type and c.doc_number = d.doc_number
  where c.doc_number is null
    or ((c.details is null or c.cancelled is distinct from d.is_cancelled) and (c.tries = 0 or c.tried < now() - case when c.tries < 5 then interval '1 hour' else interval '1 day' end))
  order by d.doc_date desc, d.doc_type, d.doc_number desc limit least(greatest(p_limit, 0), 500)
$$;
revoke all on function public.rivhit_copy_keep(integer, integer, jsonb, text), public.rivhit_copies_wait(integer) from public, anon, authenticated;
grant execute on function public.rivhit_copy_keep(integer, integer, jsonb, text), public.rivhit_copies_wait(integer) to service_role;

/** What stands on a document that was made here, also before Rivhit has it: for our own paper (/admin/print/?document=). */
create or replace function public.document_paper(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare d public.documents%rowtype;
begin
  if public.documents_can(auth.uid()) is not true then raise exception 'DOCUMENT_FORBIDDEN' using errcode = '42501'; end if;
  select * into d from public.documents x where x.id = p_id;
  return case when found then public._document_json(d) || jsonb_build_object('lines', d.lines) end;
end $$;
revoke all on function public.document_paper(uuid) from public, anon, authenticated, service_role;
grant execute on function public.document_paper(uuid) to authenticated;

-- ------------------------------------------------------ changes of an item --
alter table public.product_edit_requests
  add column if not exists retry_at timestamptz,   -- nobody has to press again: it goes on by itself from then on
  add column if not exists local_at timestamptz;   -- the site shows it already, although Rivhit does not have it yet
grant select (retry_at, local_at) on public.product_edit_requests to authenticated;

/** What goes on by itself: a missing answer, a page that was closed before it sent, a run that died. One that fails again and again comes last. */
create or replace function public.inv_edits_due() returns setof uuid
language sql stable security definer set search_path to 'public' as $$
  select r.id from public.product_edit_requests r
  where (r.status in ('pending', 'unknown') and r.retry_at <= now())
    or (r.status = 'pending' and r.attempts = 0 and r.requested_at between now() - interval '1 day' and now() - interval '3 minutes')
    or (r.status = 'in_progress' and r.started_at between now() - interval '7 days' and now() - interval '10 minutes')
  order by r.attempts, r.requested_at, r.id limit 20
$$;
revoke all on function public.inv_edits_due() from public, anon, authenticated;
grant execute on function public.inv_edits_due() to service_role;

do $do$
declare
  f text; a text; b text;
  -- Address and gateway key: those of the job that sends the counts.
  v_def text := pg_get_functiondef('public.inv_cron_sync()'::regprocedure);
  v_url text := substring(v_def from '''(https?://[^'']+/functions/v1/inventory-sync)''');
  v_key text := substring(v_def from '''(Bearer [^'']+)''');
begin
  if v_url is null or v_key is null then raise exception 'inv_cron_sync has no address or no key'; end if;
  execute format($f$
create or replace function public.inv_cron_edits() returns integer
language plpgsql security definer set search_path to 'public' as $function$
begin
  if not exists (select 1 from public.inv_edits_due()) then return 0; end if;
  perform net.http_post(
    url := %L,
    body := jsonb_build_object('action', 'run_edits'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', %L, 'x-inventory-cron', public._get_inventory_cron_secret()),
    timeout_milliseconds := 150000);
  return 1;
end;
$function$
$f$, v_url, v_key);

  -- A second change of an item whose first one still waits, and was never sent: the two go together.
  f := pg_get_functiondef('public.inv_request_item_edit_v2(uuid, text, text, text, numeric, text)'::regprocedure);
  if position('r.local_at is not null' in f) = 0 then
    a := $x$  if v_open is not null then raise exception 'INV_EDIT_PENDING:%', v_open; end if;$x$;
    b := $x$  update public.product_edit_requests r set new_name = v_name, new_barcode = v_barcode, new_sku = v_sku, new_price = v_price, new_description = v_desc, requested_by = auth.uid()
  where r.id = v_open and r.status = 'pending' and r.local_at is not null and r.rivhit_before is null and r.new_group_id is null
  returning r.id into v_id;
  if v_id is not null then
    -- The site shows it at once, as it did the first one (inventory-sync).
    update public.products p set name = v_name, barcode = v_barcode, sku = nullif(v_sku, ''), price = v_price,
      description = case when coalesce(p.description, '') = v_desc then p.description else v_desc end where p.id = p_product_id;
    perform public.inv_log(null, p_product_id, 'item_edit_requested', jsonb_build_object('request_id', v_id, 'again', true,
      'new', jsonb_build_object('name', v_name, 'barcode', v_barcode, 'sku', v_sku, 'price', v_price, 'description', v_desc)));
    return v_id;
  end if;
$x$ || a;
    if (length(f) - length(replace(f, a, ''))) / length(a) <> 1 then raise exception 'inv_request_item_edit_v2 is another one'; end if;
    execute replace(f, a, b);
  end if;

  -- Given up before Rivhit heard of it: the site goes back to what is true there.
  f := pg_get_functiondef('public.inv_close_item_edit(uuid, text)'::regprocedure);
  if position('v_req.local_at' in f) = 0 then
    a := $x$  update public.product_edit_requests r set status = 'cancelled', finished_at = now()$x$;
    b := $x$  if v_req.local_at is not null and v_req.status = 'pending' then
    update public.products p set name = v_req.old_name, barcode = v_req.old_barcode, sku = v_req.old_sku, price = coalesce(v_req.old_price, p.price),
      description = case when coalesce(p.description, '') = coalesce(v_req.old_description, '') then p.description else nullif(v_req.old_description, '') end
    where p.id = v_req.product_id;
    if v_req.new_group_id is distinct from v_req.old_group_id then
      update public.products p set group_id = v_req.old_group_id, category = v_req.old_category, is_active = not public.is_finished_group(v_req.old_group_id, v_req.old_category) and p.price > 0
      where p.id = v_req.product_id;
    end if;
  end if;

$x$ || a;
    if (length(f) - length(replace(f, a, ''))) / length(a) <> 1 then raise exception 'inv_close_item_edit is another one'; end if;
    execute replace(f, a, b);
  end if;

  -- A line of a count whose answer was lost is looked at again by the server (inventory-sync, `recheck`), and not only when somebody presses.
  f := v_def;
  if position('l.attempts < 5' in f) = 0 then
    a := $x$l.sync_status in ('pending', 'sent', 'in_progress'))$x$;
    if (length(f) - length(replace(f, a, ''))) / length(a) <> 1 then raise exception 'inv_cron_sync is another one'; end if;
    execute replace(f, a, $x$(l.sync_status in ('pending', 'sent', 'in_progress') or (l.sync_status = 'unknown' and l.attempts < 5 and l.synced_at < now() - interval '5 minutes')))$x$);
  end if;

  -- The collecting job begins also when only copies are missing.
  f := pg_get_functiondef('public.collect_cron_tick(text)'::regprocedure);
  if position('rivhit_copies_wait' in f) = 0 then
    a := $x$(w->>'quotes')::int > 0)$x$;
    if (length(f) - length(replace(f, a, ''))) / length(a) <> 1 then raise exception 'collect_cron_tick is another one'; end if;
    execute replace(f, a, $x$(w->>'quotes')::int > 0 or exists (select 1 from public.rivhit_copies_wait(1)))$x$);
  end if;

  f := pg_get_functiondef('public.finished_products()'::regprocedure);
  if position('''waits''' in f) = 0 then
    a := $x$'last_error', r.last_error, 'back',$x$;
    if (length(f) - length(replace(f, a, ''))) / length(a) <> 1 then raise exception 'finished_products is another one'; end if;
    execute replace(f, a, $x$'last_error', r.last_error, 'waits', r.retry_at is not null, 'back',$x$);
  end if;
end $do$;
revoke all on function public.inv_cron_edits() from public, anon, authenticated;

-- ------------------------------------------------------- what waits for it --
/** `waiting`: orders, as before. `things`: everything that goes to Rivhit by itself as soon as it answers. */
create or replace function public.rivhit_state() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $function$
declare
  h record;
  v_orders integer;
begin
  if not public.is_manager() then raise exception 'ORDER_FORBIDDEN' using errcode = '42501'; end if;
  select * into h from public._rivhit_health();
  select count(*) into v_orders from public.orders o where o.rivhit_doc_id is null and o.status <> 'cancelled' and o.push_state in ('waiting', 'unsure') and (o.approval is null or o.approval = 'approved');
  return jsonb_build_object('down', h.down, 'down_since', h.down_since, 'last_ok_at', h.last_ok_at, 'waiting', v_orders,
    'things', v_orders + (select count(*) from public.quote_corrections c where c.status in ('approved', 'sending', 'unknown', 'created'))
      + (select count(*) from public.documents d where d.status in ('approved', 'sending', 'unknown', 'created'))
      + (select count(*) from public.product_edit_requests r where r.status in ('pending', 'unknown') and r.retry_at is not null));
end;
$function$;
revoke all on function public.rivhit_state() from public, anon;
grant execute on function public.rivhit_state() to authenticated;
