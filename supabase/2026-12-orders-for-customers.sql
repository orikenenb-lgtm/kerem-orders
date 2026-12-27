-- Orders for any customer, and a queue to Rivhit that never doubles an order.
--
-- 1. A manager may order for every customer card of Rivhit, also one without an account here: orders.rivhit_customer_id.
--    The prices are that customer's: his discount, and the special prices of his account when he has one.
-- 2. An order is stored first and sent after. When Rivhit does not answer it waits here (push_state) and
--    pg_cron tries again. The sending itself is supabase/functions/rivhit-push (engine.ts has the rules).
--
-- Holds no address and no key: orders_cron_tick() takes both from quotes_cron_tick() of the same server.
-- Can be run again. Needs 2026-12-quotes.sql. Tests: supabase/tests/orders-for-customers.test.sql.

alter table public.orders
  add column if not exists rivhit_customer_id integer,
  add column if not exists customer_name      text,
  -- waiting: goes by itself · unsure: Rivhit gave no clear answer, looked for before it goes again
  -- refused / stuck: a person has to look · sent · null: from before the queue, never sent by itself
  add column if not exists push_state         text,
  add column if not exists push_marker        text,
  add column if not exists push_legacy        boolean not null default false,
  add column if not exists push_ref_no        integer not null default 0,
  add column if not exists push_attempts      integer not null default 0,
  add column if not exists push_first_at      timestamptz,
  add column if not exists push_last_at       timestamptz,
  add column if not exists push_next_at       timestamptz,
  add column if not exists push_customer_at   timestamptz,
  add column if not exists push_note          text,
  add column if not exists push_token         uuid,
  add column if not exists push_lease         timestamptz,
  add column if not exists push_told_at       timestamptz;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'orders_push_state_check' and conrelid = 'public.orders'::regclass) then
    alter table public.orders add constraint orders_push_state_check
      check (push_state is null or push_state in ('waiting', 'unsure', 'refused', 'stuck', 'sent'));
  end if;
end $$;
create unique index if not exists orders_push_marker_key on public.orders (push_marker) where push_marker is not null;
create index if not exists orders_push_due_idx on public.orders (push_next_at) where rivhit_doc_id is null and push_state in ('waiting', 'unsure');
create index if not exists orders_rivhit_customer_idx on public.orders (rivhit_customer_id, created_at desc) where rivhit_customer_id is not null;

/** The mark an order carries in Rivhit (field "order"), like the quotes: KT- and 8 characters. */
create or replace function public._order_marker() returns text
language sql volatile set search_path to 'public' as $$
  select 'KT-' || string_agg(substr('ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', 1 + floor(random() * 32)::int, 1), '') from generate_series(1, 8)
$$;

/** Whose prices an order for this customer card has: his account here (if any) and his discount. */
create or replace function public._order_terms(p_customer integer, out user_id uuid, out discount numeric)
language sql stable security definer set search_path to 'public' as $$
  select pr.id, least(greatest(coalesce(pr.discount_percent, k.discount_percent, 0), 0), 99)
  from public.customers k
  left join lateral (
    select p.id, p.discount_percent from public.profiles p
    where p.rivhit_customer_id = k.rivhit_id and p.role = 'customer'
    order by p.created_at, p.id limit 1) pr on true
  where k.rivhit_id = p_customer
  limit 1
$$;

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
  return new;
end $function$;

-- What the queue and Rivhit wrote is not for the browser to change. A manager changes the status, nothing else here.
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
  new.push_told_at := old.push_told_at;
  return new;
end $function$;
drop trigger if exists trg_orders_keep_push on public.orders;
create trigger trg_orders_keep_push before update on public.orders for each row execute function public.orders_keep_push();

-- Same rules as before; only whose discount and special prices count is new.
create or replace function public.validate_order_item() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
declare
  prod record;
  buyer uuid;
  for_card integer;
  d numeric := 0;
  expected numeric;
  cust_price numeric;
  glob_price numeric;
  base_price numeric;
begin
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
  select o.user_id, o.rivhit_customer_id into buyer, for_card from public.orders o where o.id = new.order_id;
  if for_card is not null then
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

  if abs(coalesce(new.unit_price, 0) - expected) > 0.011 then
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

-- ------------------------------------------------------------- for managers --
/** Customer cards by name, city, phone or number. Nothing typed: those ordered for lately. */
create or replace function public.manager_customers(p_q text default '')
returns table (rivhit_id integer, name text, city text, phone text, discount_percent numeric, user_id uuid, last_order_at timestamptz)
language plpgsql stable security definer set search_path to 'public' as $function$
declare
  -- A customer is called בע"מ in Rivhit, and a phone types בע״מ: these marks do not count (as in quotes_customers).
  c_marks  constant text := U&'\0027\0022\0060\00B4\05F3\05F4\2018\2019\201C\201D\201E';
  v_q      text := left(btrim(regexp_replace(regexp_replace(translate(coalesce(p_q, ''), c_marks, ''), '[,()%_\\]', ' ', 'g'), '\s+', ' ', 'g')), 64);
  v_digits text := regexp_replace(v_q, '\D', '', 'g');
begin
  if not public.is_manager() then raise exception 'ORDER_FORBIDDEN' using errcode = '42501'; end if;
  return query
    with hit as (
      select k.rivhit_id, k.name, k.city, k.phone, r.at
      from public.customers k
      left join (select o.rivhit_customer_id cid, max(o.created_at) at from public.orders o where o.rivhit_customer_id is not null group by 1) r on r.cid = k.rivhit_id
      where k.is_active and k.rivhit_id > 0
        and case when v_q = '' then r.at is not null else
          k.rivhit_id::text = v_q
          or not exists (select 1 from unnest(string_to_array(v_q, ' ')) w
                         where translate(coalesce(k.name, '') || ' ' || coalesce(k.city, ''), c_marks, '') not ilike '%' || w || '%')
          or (v_q ~ '^[\d\s+-]+$' and length(v_digits) >= 5
              and regexp_replace(coalesce(k.phone, ''), '\D', '', 'g') like '%' || v_digits || '%') end
      order by case when v_q = '' then r.at end desc nulls last, (k.rivhit_id::text = v_q) desc, k.name, k.rivhit_id
      limit case when v_q = '' then 6 else 30 end)
    select h.rivhit_id::int, h.name::text, h.city::text, h.phone::text, coalesce(t.discount, 0), t.user_id, h.at
    from hit h left join lateral public._order_terms(h.rivhit_id::int) t on true
    order by case when v_q = '' then h.at end desc nulls last, (h.rivhit_id::text = v_q) desc, h.name, h.rivhit_id;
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
  update public.orders set rivhit_customer_id = p_customer, customer_name = v_name where id = p_order;
end;
$function$;

/** Is Rivhit answering, and how many orders wait for it? From the stock sync, which asks every 15 minutes. */
create or replace function public.rivhit_state() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $function$
declare
  v_ok timestamptz; v_down timestamptz; v_bad integer;
begin
  if not public.is_manager() then raise exception 'ORDER_FORBIDDEN' using errcode = '42501'; end if;
  select max(r.created_at) into v_ok from public.rivhit_sync_runs r where r.mode = 'sync' and r.status = 'done' and r.created_at > now() - interval '30 days';
  select min(r.created_at), count(*) into v_down, v_bad from public.rivhit_sync_runs r
    where r.mode = 'sync' and r.status = 'error' and r.created_at > greatest(coalesce(v_ok, '-infinity'), now() - interval '30 days');
  -- One failed question is a hiccup. Two in a row is a fault.
  return jsonb_build_object('down', v_bad >= 2, 'down_since', case when v_bad >= 2 then v_down end, 'last_ok_at', v_ok,
    'waiting', (select count(*) from public.orders o where o.rivhit_doc_id is null and o.status <> 'cancelled' and o.push_state in ('waiting', 'unsure')));
end;
$function$;

-- -------------------------------------------------- for rivhit-push only --
create or replace function public.orders_push_due() returns setof uuid
language sql stable security definer set search_path to 'public' as $$
  select o.id from public.orders o
  where o.rivhit_doc_id is null and o.push_state in ('waiting', 'unsure') and o.status <> 'cancelled'
    and o.push_next_at <= now() and (o.push_lease is null or o.push_lease <= now())
    and exists (select 1 from public.order_items i where i.order_id = o.id)
  order by o.created_at, o.id limit 50
$$;

/** Takes one order for sending: nobody else sends it for 4 minutes. null = there is nothing to send, or somebody has it.
 *  p_person: a manager or the customer asked now, so the waiting time and a refusal do not hold it. */
create or replace function public.orders_push_claim(p_id uuid, p_token uuid, p_person boolean)
returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare
  o public.orders%rowtype;
begin
  select * into o from public.orders where id = p_id for update;
  if not found or o.rivhit_doc_id is not null or o.push_lease > now()
     or not exists (select 1 from public.order_items i where i.order_id = o.id) then return null; end if;
  if not p_person and (o.status = 'cancelled' or o.push_state is null or o.push_state not in ('waiting', 'unsure') or o.push_next_at > now()) then return null; end if;
  update public.orders set
    push_token = p_token, push_lease = now() + interval '4 minutes',
    -- From before the queue: it went out without a mark, so it is looked for by its sum and its words.
    push_legacy = push_legacy or push_marker is null,
    push_marker = coalesce(push_marker, public._order_marker()),
    push_state = case when push_state is null or push_state in ('refused', 'stuck') then 'waiting' else push_state end
  where id = p_id returning * into o;
  return jsonb_build_object(
    'id', o.id, 'user_id', o.user_id, 'customer_id', o.rivhit_customer_id, 'customer_name', o.customer_name, 'total', o.total, 'note', o.note,
    'created_at', o.created_at, 'state', o.push_state, 'marker', o.push_marker, 'legacy', o.push_legacy, 'ref_no', o.push_ref_no,
    'attempts', o.push_attempts, 'first_at', o.push_first_at, 'last_at', o.push_last_at, 'customer_at', o.push_customer_at, 'told_at', o.push_told_at,
    'agent_id', (select k.agent_id from public.customers k where k.rivhit_id = o.rivhit_customer_id limit 1),
    'items', (select jsonb_agg(jsonb_build_object('name', i.product_name, 'sku', i.product_sku, 'quantity', i.quantity, 'price', i.unit_price, 'item_id', p.rivhit_id)
                               order by i.created_at, i.product_name, i.id)
              from public.order_items i left join public.products p on p.id = i.product_id where i.order_id = o.id));
end;
$function$;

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

/** Which of these documents belong to another order already? */
create or replace function public.orders_docs_taken(p_numbers integer[], p_but uuid) returns setof integer
language sql stable security definer set search_path to 'public' as $$
  select o.rivhit_doc_id::int from public.orders o where o.rivhit_doc_id = any (p_numbers) and o.id <> p_but
$$;

/** Did the customer cards come from Rivhit since then? A card whose making got no answer is in them, if it was made. */
create or replace function public.orders_cards_since(p_at timestamptz) returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from public.rivhit_sync_runs r where r.mode = 'sync' and r.status = 'done' and r.what in ('both', 'customers', 'full') and r.created_at > p_at)
$$;

-- Where new orders are reported. One row, no policy: only the server reads it. The address is not in this file.
create table if not exists public.order_push_settings (one boolean primary key default true check (one), notify_email text not null default '');
alter table public.order_push_settings enable row level security;
revoke all on public.order_push_settings from anon, authenticated;
insert into public.order_push_settings default values on conflict do nothing;

-- The queue, every 2 minutes, and only when something waits. Address and gateway key: those of quotes_cron_tick().
do $do$
declare
  v_def text := pg_get_functiondef('public.quotes_cron_tick(text)'::regprocedure);
  v_url text := substring(v_def from '''(https?://[^'']+/functions/v1/)quotes''');
  v_key text := substring(v_def from '''(Bearer [^'']+)''');
begin
  if v_url is null or v_key is null then raise exception 'quotes_cron_tick has no address or no key'; end if;
  execute format($f$
create or replace function public.orders_cron_tick() returns integer
language plpgsql security definer set search_path to 'public' as $function$
begin
  if not exists (select 1 from public.orders_push_due()) then return 0; end if;
  perform net.http_post(
    url := %L,
    body := '{"action": "run_due"}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', %L, 'x-inventory-cron', public._get_inventory_cron_secret()),
    timeout_milliseconds := 150000);
  return 1;
end;
$function$
$f$, v_url || 'rivhit-push', v_key);
end $do$;

revoke all on function public._order_marker(), public._order_terms(integer), public.orders_keep_push(), public.orders_push_due(),
  public.orders_push_claim(uuid, uuid, boolean), public.orders_push_save(uuid, uuid, jsonb, boolean), public.orders_docs_taken(integer[], uuid),
  public.orders_cards_since(timestamptz), public.orders_cron_tick() from public, anon, authenticated;
revoke all on function public.manager_customers(text), public.order_set_customer(uuid, integer), public.rivhit_state() from public, anon;
grant execute on function public.manager_customers(text), public.order_set_customer(uuid, integer), public.rivhit_state() to authenticated;
grant execute on function public.orders_push_due(), public.orders_push_claim(uuid, uuid, boolean), public.orders_push_save(uuid, uuid, jsonb, boolean),
  public.orders_docs_taken(integer[], uuid), public.orders_cards_since(timestamptz) to service_role;
grant select on public.order_push_settings to service_role;
-- Only used inside statements of our own functions and triggers; the trigger of "orders" runs as whoever writes.
grant execute on function public.orders_keep_push() to authenticated, anon, service_role;

-- The job itself is made by hand after the new rivhit-push is up (docs/orders/RUNBOOK.md), so nothing calls the old one:
--   select cron.schedule('orders-push-2m', '*/2 * * * *', 'select public.orders_cron_tick()');
