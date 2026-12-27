-- A price by hand, an order for a customer who has no card yet, and one mail when Rivhit goes away or comes back.
--
-- 1. order_items.manual_price: a manager wrote this price himself. 0 to 1,000,000, at most 2 decimals. For everybody
--    else the flag is dropped and the price is checked as always.
-- 2. orders.new_customer: {"name", "phone", "city", "vat_number"}, from a manager, instead of rivhit_customer_id. The
--    prices are the general ones. rivhit-push opens the card once (card.ts has the rules) and writes its number here.
-- 3. rivhit_alert_tick(): one mail for each change of rivhit_state(), sent by rivhit-push.
--
-- Goes after 2026-12-orders-for-customers.sql and replaces some of its functions, so that file must not be run again
-- after this one. The page and the rivhit-push from before go on working with it: an order with new_customer waits
-- until a rivhit-push that knows it is there.
-- Holds no address and no key. Can be run again. Tests: supabase/tests/order-prices-and-new-customers.test.sql.

alter table public.order_items add column if not exists manual_price boolean not null default false;
alter table public.orders
  add column if not exists new_customer   jsonb,
  -- Who the card is for that was asked for at push_customer_at (VAT number, phone, name): an order for the same one waits.
  add column if not exists push_card_keys text[];

/** Only the four fields, as one line of text each and not too long. No name: refused. A phone pasted from a chat has invisible marks. */
create or replace function public._clean_new_customer(p jsonb) returns jsonb
language plpgsql immutable set search_path to 'public' as $function$
declare
  r jsonb := '{}';
  f record;
begin
  if p is null or jsonb_typeof(p) = 'null' then return null; end if;
  if jsonb_typeof(p) <> 'object' then raise exception 'ORDER_BAD_NEW_CUSTOMER' using errcode = 'P0001'; end if;
  for f in select * from (values ('name', 60), ('phone', 30), ('city', 40), ('vat_number', 20)) v(k, n) loop
    r := r || jsonb_build_object(f.k, case when jsonb_typeof(p->f.k) in ('string', 'number') then
      btrim(left(btrim(regexp_replace(regexp_replace(p->>f.k, '[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]', '', 'g'), '[\s\u0001-\u001F\u007F-\u00A0]+', ' ', 'g')), f.n)) else '' end);
  end loop;
  if r->>'name' !~ '[^\s[:punct:]]' then raise exception 'ORDER_BAD_NEW_CUSTOMER' using errcode = 'P0001'; end if;
  return r;
end;
$function$;

create or replace function public.sanitize_customer_order() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
declare
  actor uuid := auth.uid();
begin
  -- The queue is the server's, whoever writes the order.
  new.push_state := case when new.rivhit_doc_id is null then 'waiting' else 'sent' end;
  new.push_marker := public._order_marker();
  new.push_legacy := false;
  new.push_ref_no := 0;
  new.push_attempts := 0;
  new.push_first_at := null; new.push_last_at := null; new.push_customer_at := null; new.push_note := null;
  new.push_token := null; new.push_lease := null; new.push_told_at := null;
  new.push_card_keys := null;
  -- The page sends it at once. This is for a page that was closed in between; the lines are there by then.
  new.push_next_at := now() + interval '1 minute';

  if actor is not null and not exists (select 1 from public.profiles where id = actor and role = 'manager') then
    -- customer-created order: pin the workflow/state fields
    new.status := 'new';
    new.rivhit_doc_id := null;
    new.rivhit_doc_link := '';
    new.rivhit_error := null;
    new.rivhit_pushed_at := null;
    new.rivhit_customer_id := null;
    new.push_state := 'waiting';
  end if;
  new.customer_name := null;
  if new.rivhit_customer_id is not null then
    select k.name into new.customer_name from public.customers k where k.rivhit_id = new.rivhit_customer_id and k.is_active;
    if not found then raise exception 'ORDER_NO_CUSTOMER' using errcode = 'P0001'; end if;
  end if;
  -- A customer without a card yet: only from a manager, and a card that was given counts more.
  if new.rivhit_customer_id is not null or not public.is_manager() then
    new.new_customer := null;
  else
    new.new_customer := public._clean_new_customer(new.new_customer);
    if new.new_customer is not null then new.customer_name := new.new_customer->>'name'; end if;
  end if;
  return new;
end $function$;

-- Not security definer: current_user says whether the statement came from the API or from a function of ours.
create or replace function public.orders_keep_push() returns trigger
language plpgsql set search_path to 'public' as $function$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  new.user_id := old.user_id;
  new.rivhit_doc_id := old.rivhit_doc_id;             new.rivhit_doc_link := old.rivhit_doc_link;
  new.rivhit_error := old.rivhit_error;               new.rivhit_pushed_at := old.rivhit_pushed_at;
  new.rivhit_customer_id := old.rivhit_customer_id;   new.customer_name := old.customer_name;
  new.push_state := old.push_state;                   new.push_marker := old.push_marker;
  new.push_legacy := old.push_legacy;                 new.push_ref_no := old.push_ref_no;
  new.push_attempts := old.push_attempts;             new.push_first_at := old.push_first_at;
  new.push_last_at := old.push_last_at;               new.push_next_at := old.push_next_at;
  new.push_customer_at := old.push_customer_at;       new.push_note := old.push_note;
  new.push_token := old.push_token;                   new.push_lease := old.push_lease;
  new.push_told_at := old.push_told_at;               new.push_card_keys := old.push_card_keys;
  new.new_customer := old.new_customer;
  return new;
end $function$;

create or replace function public.validate_order_item() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
declare
  prod record;
  buyer uuid;
  for_card integer;
  is_new boolean;
  d numeric := 0;
  expected numeric;
  cust_price numeric;
  glob_price numeric;
  base_price numeric;
begin
  -- A price by hand is a manager's, whoever sends the flag. Checked also when the rules below are switched off.
  new.manual_price := coalesce(new.manual_price, false) and public.is_manager();
  if new.manual_price and (new.unit_price is null or new.unit_price < 0 or new.unit_price > 1000000 or new.unit_price <> round(new.unit_price, 2)) then
    raise exception 'bad price %', new.unit_price using errcode = 'P0001';
  end if;
  if not order_rules_enabled() then
    return new;
  end if;
  -- Basic sanity regardless of product linkage.
  if coalesce(new.quantity, 0) < 1 or new.quantity > 1000000 then
    raise exception 'bad quantity %', new.quantity using errcode = 'P0001';
  end if;
  if new.product_id is null then
    return new; -- manual/legacy lines: nothing to validate against
  end if;
  select p.price, p.is_active, p.display_qty, p.sell_by into prod
    from public.products p where p.id = new.product_id;
  if not found or prod.is_active is distinct from true then
    raise exception 'product unavailable' using errcode = 'P0001';
  end if;
  select o.user_id, o.rivhit_customer_id, o.new_customer is not null into buyer, for_card, is_new from public.orders o where o.id = new.order_id;
  if is_new then
    -- He has no terms yet: the general prices, not the discount of the manager who orders for him.
    buyer := null;
  elsif for_card is not null then
    -- A manager orders for a customer: that customer's terms, not the manager's.
    select t.user_id, t.discount into buyer, d from public._order_terms(for_card) t;
  elsif buyer is not null then
    select least(greatest(coalesce(pr.discount_percent, 0), 0), 99) into d
      from public.profiles pr where pr.id = buyer;
  end if;
  d := coalesce(d, 0);
  if buyer is not null then
    -- A price set for THIS customer is final: the fixed discount is not
    -- applied on top of a price that was negotiated for them.
    select po.price into cust_price
      from public.price_overrides po
      where po.product_id = new.product_id and po.user_id = buyer;
  end if;

  if cust_price is not null then
    expected := greatest(case when cust_price > 0 then 0.01 else 0 end,
                         round(cust_price * 100) / 100);
  else
    -- A global override replaces the list price; the discount still applies.
    select po.price into glob_price
      from public.price_overrides po
      where po.product_id = new.product_id and po.user_id is null;
    base_price := coalesce(glob_price, prod.price);
    expected := greatest(
      case when base_price > 0 then 0.01 else 0 end,
      round(base_price * (100 - d)) / 100
    );
  end if;

  if not new.manual_price and abs(coalesce(new.unit_price, 0) - expected) > 0.011 then
    raise exception 'price mismatch (sent %, expected %)', new.unit_price, expected
      using errcode = 'P0001';
  end if;
  if prod.sell_by = 'display' and coalesce(prod.display_qty, 1) > 1
     and new.quantity % prod.display_qty <> 0 then
    raise exception 'quantity % is not a whole pack of %', new.quantity, prod.display_qty
      using errcode = 'P0001';
  end if;
  return new;
end;
$function$;

/** The customer of an order that is not in Rivhit yet. The prices stay as they were ordered. */
create or replace function public.order_set_customer(p_order uuid, p_customer integer)
returns void language plpgsql security definer set search_path to 'public' as $function$
declare
  o public.orders%rowtype;
  v_name text;
begin
  if not public.is_manager() then raise exception 'ORDER_FORBIDDEN' using errcode = '42501'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'ORDER_NOT_FOUND' using errcode = 'P0001'; end if;
  if o.rivhit_doc_id is not null then raise exception 'ORDER_IN_RIVHIT' using errcode = 'P0001'; end if;
  if o.push_lease > now() then raise exception 'ORDER_SENDING' using errcode = 'P0001'; end if;
  select k.name into v_name from public.customers k where k.rivhit_id = p_customer and k.is_active;
  if not found then raise exception 'ORDER_NO_CUSTOMER' using errcode = 'P0001'; end if;
  update public.orders set rivhit_customer_id = p_customer, customer_name = v_name, new_customer = null where id = p_order;
end;
$function$;

-- -------------------------------------------------- for rivhit-push only --
/** Takes one order for sending: nobody else sends it for 4 minutes. null = there is nothing to send, or somebody has it.
 *  p_person: a manager or the customer asked now, so the waiting time and a refusal do not hold it.
 *  p_new: the caller knows new_customer. One that does not would send the order on the card of the manager who wrote it. */
create or replace function public.orders_push_claim(p_id uuid, p_token uuid, p_person boolean, p_new boolean)
returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare
  o public.orders%rowtype;
begin
  select * into o from public.orders where id = p_id for update;
  if not found or o.rivhit_doc_id is not null or o.push_lease > now()
     or not exists (select 1 from public.order_items i where i.order_id = o.id) then return null; end if;
  if o.new_customer is not null and o.rivhit_customer_id is null and not p_new then return null; end if;
  if not p_person and (o.status = 'cancelled' or o.push_state is null or o.push_state not in ('waiting', 'unsure') or o.push_next_at > now()) then return null; end if;
  update public.orders set
    push_token = p_token, push_lease = now() + interval '4 minutes',
    -- From before the queue: it went out without a mark, so it is looked for by its sum and its words.
    push_legacy = push_legacy or push_marker is null,
    push_marker = coalesce(push_marker, public._order_marker()),
    push_state = case when push_state is null or push_state in ('refused', 'stuck') then 'waiting' else push_state end
  where id = p_id returning * into o;
  return jsonb_build_object(
    'id', o.id, 'user_id', o.user_id, 'customer_id', o.rivhit_customer_id, 'customer_name', o.customer_name, 'new_customer', o.new_customer, 'total', o.total, 'note', o.note,
    'created_at', o.created_at, 'state', o.push_state, 'marker', o.push_marker, 'legacy', o.push_legacy, 'ref_no', o.push_ref_no,
    'attempts', o.push_attempts, 'first_at', o.push_first_at, 'last_at', o.push_last_at, 'customer_at', o.push_customer_at, 'told_at', o.push_told_at,
    'agent_id', (select k.agent_id from public.customers k where k.rivhit_id = o.rivhit_customer_id limit 1),
    'items', (select jsonb_agg(jsonb_build_object('name', i.product_name, 'sku', i.product_sku, 'quantity', i.quantity, 'price', i.unit_price, 'item_id', p.rivhit_id)
                               order by i.created_at, i.product_name, i.id)
              from public.order_items i left join public.products p on p.id = i.product_id where i.order_id = o.id));
end;
$function$;

/** As rivhit-push called it before new_customer. */
create or replace function public.orders_push_claim(p_id uuid, p_token uuid, p_person boolean)
returns jsonb language sql security definer set search_path to 'public' as $$
  select public.orders_push_claim(p_id, p_token, p_person, false)
$$;

/** Writes what happened, only while the order is still ours. false = it is not: stop at once. */
create or replace function public.orders_push_save(p_id uuid, p_token uuid, p_patch jsonb, p_release boolean)
returns boolean language plpgsql security definer set search_path to 'public' as $function$
declare
  n integer;
begin
  update public.orders o set
    push_state       = case when p_patch ? 'state' then p_patch->>'state' else o.push_state end,
    push_ref_no      = case when p_patch ? 'ref_no' then (p_patch->>'ref_no')::int else o.push_ref_no end,
    push_attempts    = case when p_patch ? 'attempts' then (p_patch->>'attempts')::int else o.push_attempts end,
    push_first_at    = case when p_patch ? 'first_at' then (p_patch->>'first_at')::timestamptz else o.push_first_at end,
    push_last_at     = case when p_patch ? 'last_at' then (p_patch->>'last_at')::timestamptz else o.push_last_at end,
    push_next_at     = case when p_patch ? 'next_at' then (p_patch->>'next_at')::timestamptz else o.push_next_at end,
    push_customer_at = case when p_patch ? 'customer_at' then (p_patch->>'customer_at')::timestamptz else o.push_customer_at end,
    -- Forgotten: Rivhit said clearly that it made no card, so nobody has to wait for one.
    push_card_keys   = case when p_patch ? 'customer_at' and p_patch->>'customer_at' is null then null else o.push_card_keys end,
    rivhit_customer_id = coalesce(o.rivhit_customer_id, (p_patch->>'customer_id')::int),
    customer_name    = case when o.rivhit_customer_id is null and p_patch->>'customer_id' is not null
                            then coalesce((select nullif(k.name, '') from public.customers k where k.rivhit_id = (p_patch->>'customer_id')::int), o.customer_name)
                            else o.customer_name end,
    push_told_at     = case when p_patch ? 'told_at' then (p_patch->>'told_at')::timestamptz else o.push_told_at end,
    push_note        = case when p_patch ? 'note' then left(p_patch->>'note', 300) else o.push_note end,
    rivhit_error     = case when p_patch ? 'error' then left(p_patch->>'error', 300) else o.rivhit_error end,
    rivhit_doc_id    = case when p_patch ? 'doc_id' then (p_patch->>'doc_id')::int else o.rivhit_doc_id end,
    rivhit_doc_link  = case when p_patch ? 'doc_link' then coalesce(p_patch->>'doc_link', '') else o.rivhit_doc_link end,
    rivhit_pushed_at = case when p_patch ? 'doc_id' then now() else o.rivhit_pushed_at end,
    push_lease       = case when p_release then null else now() + interval '4 minutes' end,
    push_token       = case when p_release then null else o.push_token end
  where o.id = p_id and o.push_token = p_token and o.push_lease > now();
  get diagnostics n = row_count;
  return n = 1;
end;
$function$;

/** Asked right before a new card is opened in Rivhit. One at a time, so two orders for the same customer cannot both get "go".
 *  p_keys: who it is for. p_read_at: when the cards were read from Rivhit, without finding him.
 *  wait = a card for him was asked for less than 10 minutes before that reading: it may be there and not be seen yet.
 *  go   = the time is saved, ask now. lost = the order is not ours any more. */
create or replace function public.orders_card_begin(p_id uuid, p_token uuid, p_keys text[], p_read_at timestamptz)
returns text language plpgsql security definer set search_path to 'public' as $function$
begin
  if coalesce(cardinality(p_keys), 0) = 0 or p_read_at is null then raise exception 'ORDER_BAD_INPUT' using errcode = 'P0001'; end if;
  perform pg_advisory_xact_lock(hashtextextended('orders_card_begin', 0));
  if not exists (select 1 from public.orders o where o.id = p_id and o.push_token = p_token and o.push_lease > clock_timestamp()) then return 'lost'; end if;
  if exists (select 1 from public.orders o
             where o.push_customer_at is not null and (o.id = p_id or o.push_card_keys && p_keys)
               and least(p_read_at, clock_timestamp()) < o.push_customer_at + interval '10 minutes') then return 'wait'; end if;
  update public.orders set push_customer_at = clock_timestamp(), push_card_keys = p_keys, push_lease = clock_timestamp() + interval '4 minutes'
  where id = p_id;
  return 'go';
end;
$function$;

-- ---------------------------------------------------- Rivhit went, Rivhit is back --
/** From the stock sync, which asks every 15 minutes. One failed question is a hiccup, two in a row are a fault. */
create or replace function public._rivhit_health(out down boolean, out down_since timestamptz, out last_ok_at timestamptz)
language plpgsql stable security definer set search_path to 'public' as $function$
declare
  v_bad integer;
begin
  select max(r.created_at) into last_ok_at from public.rivhit_sync_runs r where r.mode = 'sync' and r.status = 'done' and r.created_at > now() - interval '30 days';
  select min(r.created_at), count(*) into down_since, v_bad from public.rivhit_sync_runs r
    where r.mode = 'sync' and r.status = 'error' and r.created_at > greatest(coalesce(last_ok_at, '-infinity'), now() - interval '30 days');
  down := v_bad >= 2;
  if not down then down_since := null; end if;
end;
$function$;

/** Is Rivhit answering, and how many orders wait for it? */
create or replace function public.rivhit_state() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $function$
declare
  h record;
begin
  if not public.is_manager() then raise exception 'ORDER_FORBIDDEN' using errcode = '42501'; end if;
  select * into h from public._rivhit_health();
  return jsonb_build_object('down', h.down, 'down_since', h.down_since, 'last_ok_at', h.last_ok_at,
    'waiting', (select count(*) from public.orders o where o.rivhit_doc_id is null and o.status <> 'cancelled' and o.push_state in ('waiting', 'unsure')));
end;
$function$;

-- What the owner was told. The last row says which of the two he knows, so a change is told once.
create table if not exists public.rivhit_alerts (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('down', 'back')),
  since timestamptz not null,
  told_at timestamptz not null default now(),
  unique (kind, since));
alter table public.rivhit_alerts enable row level security;
revoke all on public.rivhit_alerts from public, anon, authenticated;

/** What there is to tell now, or null. "Back" waits until the orders are in, half an hour at most: their number is the news. */
create or replace function public._rivhit_alert_next() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $function$
declare
  h record;
  l public.rivhit_alerts%rowtype;
  v_back timestamptz;
  v_wait integer;
begin
  if not exists (select 1 from public.order_push_settings s where s.notify_email like '%@%') then return null; end if;
  select * into h from public._rivhit_health();
  select * into l from public.rivhit_alerts order by id desc limit 1;
  if h.down then
    if l.kind = 'down' then return null; end if;
    return jsonb_build_object('kind', 'down', 'since', h.down_since);
  end if;
  if l.kind is distinct from 'down' then return null; end if;
  select min(r.created_at) into v_back from public.rivhit_sync_runs r where r.mode = 'sync' and r.status = 'done' and r.created_at > l.since;
  if v_back is null then return null; end if;
  select count(*) into v_wait from public.orders o
    where o.rivhit_doc_id is null and o.status <> 'cancelled' and o.push_state in ('waiting', 'unsure') and o.created_at < v_back;
  if v_wait > 0 and now() < v_back + interval '30 minutes' then return null; end if;
  return jsonb_build_object('kind', 'back', 'since', l.since, 'until', v_back, 'waiting', v_wait,
    -- Those that had to wait. One that went in at once, between two failed questions, is no news.
    'orders', (select count(*) from public.orders o where o.rivhit_doc_id is not null and o.created_at < v_back
               and o.rivhit_pushed_at >= l.since and o.rivhit_pushed_at > o.created_at + interval '2 minutes'),
    'look', (select count(*) from public.orders o where o.rivhit_doc_id is null and o.status <> 'cancelled'
             and o.push_state in ('refused', 'stuck') and o.created_at >= l.since));
end;
$function$;

/** Takes the news for sending. Written down before the mail leaves: a mail that got lost is better than two. */
create or replace function public.rivhit_alert_take() returns jsonb
language plpgsql security definer set search_path to 'public' as $function$
declare
  v jsonb;
  v_id bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('rivhit_alert', 0));
  v := public._rivhit_alert_next();
  if v is null then return null; end if;
  insert into public.rivhit_alerts (kind, since) values (v->>'kind', (v->>'since')::timestamptz) on conflict do nothing returning id into v_id;
  if v_id is null then return null; end if;
  return v || jsonb_build_object('id', v_id);
end;
$function$;

/** The mail certainly did not leave: it is news again. */
create or replace function public.rivhit_alert_undo(p_id bigint) returns void
language sql security definer set search_path to 'public' as $$
  delete from public.rivhit_alerts where id = p_id and id = (select max(a.id) from public.rivhit_alerts a)
$$;

-- For pg_cron. Asks rivhit-push only when there is news. Address and gateway key: those of quotes_cron_tick().
do $do$
declare
  v_def text := pg_get_functiondef('public.quotes_cron_tick(text)'::regprocedure);
  v_url text := substring(v_def from '''(https?://[^'']+/functions/v1/)quotes''');
  v_key text := substring(v_def from '''(Bearer [^'']+)''');
begin
  if v_url is null or v_key is null then raise exception 'quotes_cron_tick has no address or no key'; end if;
  execute format($f$
create or replace function public.rivhit_alert_tick() returns integer
language plpgsql security definer set search_path to 'public' as $function$
begin
  if public._rivhit_alert_next() is null then return 0; end if;
  perform net.http_post(
    url := %L,
    body := '{"action": "rivhit_alert"}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', %L, 'x-inventory-cron', public._get_inventory_cron_secret()),
    timeout_milliseconds := 30000);
  return 1;
end;
$function$
$f$, v_url || 'rivhit-push', v_key);
end $do$;

revoke all on function public._clean_new_customer(jsonb), public._rivhit_health(), public._rivhit_alert_next(), public.rivhit_alert_tick(),
  public.rivhit_alert_take(), public.rivhit_alert_undo(bigint), public.orders_card_begin(uuid, uuid, text[], timestamptz),
  public.orders_push_claim(uuid, uuid, boolean), public.orders_push_claim(uuid, uuid, boolean, boolean),
  public.orders_push_save(uuid, uuid, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.rivhit_alert_take(), public.rivhit_alert_undo(bigint), public.orders_card_begin(uuid, uuid, text[], timestamptz),
  public.orders_push_claim(uuid, uuid, boolean), public.orders_push_claim(uuid, uuid, boolean, boolean),
  public.orders_push_save(uuid, uuid, jsonb, boolean) to service_role;
revoke all on function public.rivhit_state(), public.order_set_customer(uuid, integer) from public, anon;
grant execute on function public.rivhit_state(), public.order_set_customer(uuid, integer) to authenticated;

-- The job is made by hand after the new rivhit-push is up (docs/orders/RUNBOOK.md):
--   select cron.schedule('rivhit-alert-5m', '3-59/5 * * * *', 'select public.rivhit_alert_tick()');
