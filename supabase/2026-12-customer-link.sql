-- A customer orders by himself from a personal link, and his order waits for a manager.
--
-- 1. orders.approval. null: as until now, an order of a manager or an agent. An order that a customer makes himself begins as
--    'waiting', whatever his page sends. Nothing sends it to Rivhit before a manager approved it: not the page, not the job,
--    not the button (orders_push_due, orders_push_claim). A manager answers once (order_approve), and always for a card that he can
--    see: that of the account, or the one that he chose. Until he does, the job tells the owner of it (orders_to_tell).
-- 2. customer_links: a personal link for one card of Rivhit. Only the hash of its secret is stored. supabase/functions/
--    customer-link turns the secret into a sign-in, into an ordinary customer account that is bound to this card.
-- 3. my_usual(): what the signed-in customer bought before, for his own card only.
--
-- Goes after 2026-12-order-prices-and-new-customers.sql, 2026-12-collect.sql and 2026-12-last-bought.sql, and replaces some
-- functions of the first: do not run that one again after this one. The page and the rivhit-push from before go on working with it:
-- an order that waits is "busy" for them.
-- Nothing in it needs a commit of its own, so all of it can be one transaction.
-- Holds no address and no key. Can be run again. Tests: supabase/tests/customer-link.test.sql. Way back: docs/orders/LINK.md.

/** What Supabase Auth keeps about a user besides his sessions, and what of it a link could have made: everything (since is null), or
 *  what was made after the link was opened. Only the tables that this server has. */
create or replace function public._link_auth_tables() returns table (t text, since text)
language sql stable set search_path to 'public' as $$
  select v.t, v.since from (values
    -- On the way to a session: a token that was not used, a sign-in that is half done.
    ('auth.one_time_tokens', null), ('auth.flow_state', null),
    ('auth.mfa_factors', 'created_at'), ('auth.webauthn_credentials', 'created_at'), ('auth.mfa_recovery_code_sets', 'created_at'),
    ('auth.oauth_authorizations', 'created_at'), ('auth.oauth_consents', 'granted_at')) v(t, since)
  where (select count(*) from pg_attribute a where a.attrelid = to_regclass(v.t) and not a.attisdropped and a.attname in ('user_id', v.since)) = case when v.since is null then 1 else 2 end
$$;

-- The functions below read and end sessions. On a server where `postgres` may not, stop here and not at the first order. Where row
-- security holds for it, it would see no session at all, and end none without a word.
do $$ declare r record; begin
  for r in select 'auth.sessions' as t, 'select' as may union all select 'auth.sessions', 'delete' union all select 'auth.users', 'select' union all select 'auth.users', 'update'
      union all select 'auth.identities', x from unnest(array['select', 'update', 'delete']) x
      union all select l.t, x from public._link_auth_tables() l, unnest(array['select', 'delete']) x loop
    if not has_table_privilege(r.t, r.may) or row_security_active(r.t) then raise exception 'postgres may not read or end sessions here: % %', r.t, r.may; end if;
  end loop;
end $$;

-- ------------------------------------------------------------------- approval --
alter table public.orders
  add column if not exists approval    text,
  add column if not exists approval_by uuid,
  add column if not exists approval_at timestamptz;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'orders_approval_check' and conrelid = 'public.orders'::regclass) then
    alter table public.orders add constraint orders_approval_check check (approval is null or approval in ('waiting', 'approved', 'declined'));
  end if;
end $$;
create index if not exists orders_approval_idx on public.orders (created_at) where approval = 'waiting';

/** Is the session of this request still there? Its token goes on being good for up to an hour after the session was ended. */
create or replace function public._session_alive() returns boolean
language sql stable security definer set search_path to 'public' as $$
  with s as (select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'session_id', '') as id)
  select s.id is null or exists (select 1 from auth.sessions a where a.id = s.id::uuid) from s
$$;

create or replace function public.sanitize_customer_order() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
declare
  actor uuid := auth.uid();
  v_role text;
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

  -- Every order that a customer makes himself waits for a manager. Not the page says so: whatever it sends is dropped.
  select p.role into v_role from public.profiles p where p.id = actor;
  new.approval := case when actor is null or v_role in ('manager', 'agent') then null else 'waiting' end;
  new.approval_by := null; new.approval_at := null;

  if actor is not null and v_role is distinct from 'manager' then
    -- His sessions were ended: a token that is still good for some minutes does not order any more.
    if not public._session_alive() then raise exception 'SESSION_ENDED' using errcode = '42501'; end if;
    if new.approval is not null and (select count(*) from public.orders o where o.user_id = actor and o.created_at > now() - interval '1 hour') >= 20 then
      raise exception 'ORDER_TOO_MANY' using errcode = 'P0001';
    end if;
    -- customer-created order: pin the workflow/state fields
    new.status := 'new';
    new.rivhit_doc_id := null;
    new.rivhit_doc_link := '';
    new.rivhit_error := null;
    new.rivhit_pushed_at := null;
    new.rivhit_customer_id := null;
    new.push_state := 'waiting';
  end if;
  -- The name on his card, and not what the page wrote: the manager approves the order of the one who made it. null = he has none.
  new.customer_name := null;
  if new.approval is not null then
    select k.name into new.customer_name from public.profiles p join public.customers k on k.rivhit_id = p.rivhit_customer_id and k.is_active where p.id = new.user_id;
  end if;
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
  new.new_customer := old.new_customer;               new.approval := old.approval;
  new.approval_by := old.approval_by;                 new.approval_at := old.approval_at;
  return new;
end $function$;

/** The lines of a customer's order. He may add some as long as it waits, and never after the manager looked at it. The lock makes
 *  order_approve() wait for a line that is on its way. The name is the one of the product: it is what the manager reads.
 *  An order of a customer from before the approvals goes out as it is: whatever came into it now, no manager would see. */
create or replace function public.order_item_of_customer() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
declare
  o record;
  p record;
begin
  if auth.uid() is null or public.is_manager() then return new; end if;
  if not public._session_alive() then raise exception 'SESSION_ENDED' using errcode = '42501'; end if;
  select x.approval, u.role into o from public.orders x left join public.profiles u on u.id = x.user_id where x.id = new.order_id for update of x;
  if o.approval is null and o.role is distinct from 'customer' then return new; end if;
  if o.approval is distinct from 'waiting' then raise exception 'ORDER_ANSWERED' using errcode = 'P0001'; end if;
  select x.name, x.sku into p from public.products x where x.id = new.product_id;
  if not found then raise exception 'product unavailable' using errcode = 'P0001'; end if;
  new.product_name := p.name;
  new.product_sku := coalesce(p.sku, '');
  return new;
end $function$;
drop trigger if exists trg_order_item_of_customer on public.order_items;
create trigger trg_order_item_of_customer before insert or update on public.order_items for each row execute function public.order_item_of_customer();

-- Orders of customers from before this file that were cancelled, or have no line: they never go. Not those that may be in Rivhit
-- already (asked for and not answered): nobody may say of them that they are not.
update public.orders o set approval = 'declined', approval_at = now(), status = 'cancelled', push_state = null
where o.approval is null and o.rivhit_doc_id is null and (o.push_lease is null or o.push_lease <= now())
  and (o.status = 'cancelled' or not exists (select 1 from public.order_items i where i.order_id = o.id))
  and o.push_first_at is null and (o.push_state is not null or o.rivhit_error is null)
  and exists (select 1 from public.profiles p where p.id = o.user_id and p.role = 'customer');

/** A name as rivhit-push compares it (nameKey in lib.ts): without marks, and without what every firm is called, unless that is all of it. */
create or replace function public._card_name(p text) returns text
language sql immutable set search_path to 'public' as $$
  select coalesce(nullif(btrim(regexp_replace(' ' || lower(btrim(regexp_replace(coalesce(p, ''), '["''׳״`‘’“”.,()\-_/\\\[\]\s]+', ' ', 'g'))) || ' ', ' (חבעמ|בעמ|בע מ|עוסק מורשה|ltd|inc)(?= )', '', 'g')), ''), lower(btrim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g'))))
$$;
/** A VAT number as rivhit-push compares it (vatKey in lib.ts). Rivhit has cards with "1" or "0" there: that is no number, and nobody else's. */
create or replace function public._vat_key(p text) returns text
language sql immutable set search_path to 'public' as $$
  select case when length(d) between 5 and 9 then d else '' end from ltrim(regexp_replace(coalesce(p, ''), '\D', '', 'g'), '0') d
$$;

/** "לקוח חדש" on an order that waits: a card is opened for him on the way to Rivhit. Never when there is one that rivhit-push would take
 *  for him (matchNew in lib.ts): the customer may have written the telephone of somebody else, so a person chooses that card. */
create or replace function public.order_set_new_customer(p_order uuid, p_new jsonb) returns void
language plpgsql security definer set search_path to 'public' as $function$
declare
  o public.orders%rowtype;
  v_new jsonb := public._clean_new_customer(p_new);
  v_vat text; v_tel text; v_name text; v_there text;
begin
  if not public.is_manager() then raise exception 'ORDER_FORBIDDEN' using errcode = '42501'; end if;
  if v_new is null then raise exception 'ORDER_BAD_NEW_CUSTOMER' using errcode = 'P0001'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'ORDER_NOT_FOUND' using errcode = 'P0001'; end if;
  if o.approval is distinct from 'waiting' then raise exception 'ORDER_ANSWERED' using errcode = 'P0001'; end if;
  -- Typed: only 8 or 9 digits are one (validVat).
  v_vat := case when length(regexp_replace(v_new->>'vat_number', '\D', '', 'g')) in (8, 9) then public._vat_key(v_new->>'vat_number') else '' end;
  v_tel := regexp_replace(v_new->>'phone', '\D', '', 'g');
  v_tel := case when length(v_tel) >= 9 then right(v_tel, 9) else '' end;
  v_name := public._card_name(v_new->>'name');
  select k.name into v_there from (
    select c.name, public._vat_key(c.vat_number) as vat, public._card_name(c.name) as same,
      case when length(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g')) >= 9 then right(regexp_replace(c.phone, '\D', '', 'g'), 9) else '' end as tel
    from public.customers c where c.is_active) k
  where (k.vat <> '' and k.vat = v_vat)
     or ((k.vat = '' or v_vat = '' or k.vat = v_vat)
         and ((k.tel <> '' and k.tel = v_tel)
              or (k.same <> '' and (k.same = v_name or (length(k.same) >= 20 and starts_with(v_name, k.same))) and (k.tel = '' or v_tel = '' or k.tel = v_tel))))
  order by (k.vat <> '' and k.vat = v_vat) desc, (k.tel <> '' and k.tel = v_tel) desc limit 1;
  if found then raise exception 'ORDER_CARD_EXISTS' using errcode = 'P0001', detail = v_there; end if;
  update public.orders set new_customer = v_new, customer_name = v_new->>'name', rivhit_customer_id = null where id = p_order;
end $function$;

/** The answer of a manager, once. p_lines, p_total and p_for: what he saw, so that he never approves more than that, nor for somebody
 *  else. p_for = {"card": rivhit_customer_id, "new": new_customer, "name": customer_name} as they stood on the order: another manager may
 *  have chosen another customer since, or linked the account to another card.
 *  Approved: it is for one card from here on, whatever becomes of the account: the one that he chose, or that of the account. An account
 *  without a card: he chooses first (order_set_customer, order_set_new_customer). It goes to Rivhit like every order, at once. Declined: it is also cancelled, so it counts nowhere. */
drop function if exists public.order_approve(uuid, boolean, integer, numeric); -- of an earlier draft
create or replace function public.order_approve(p_order uuid, p_yes boolean, p_lines integer default null, p_total numeric default null, p_for jsonb default null) returns text
language plpgsql security definer set search_path to 'public' as $function$
declare
  o public.orders%rowtype;
  v_lines integer;
  k record;
begin
  if not public.is_manager() then raise exception 'ORDER_FORBIDDEN' using errcode = '42501'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found or o.approval is null then raise exception 'ORDER_NOT_FOUND' using errcode = 'P0001'; end if;
  if o.approval <> 'waiting' then raise exception 'ORDER_ANSWERED' using errcode = 'P0001'; end if;
  if p_yes is null then raise exception 'ORDER_BAD_INPUT' using errcode = 'P0001'; end if;
  if p_yes then
    if o.status = 'cancelled' then raise exception 'ORDER_CANCELLED' using errcode = 'P0001'; end if;
    select count(*) into v_lines from public.order_items i where i.order_id = p_order;
    if v_lines = 0 or v_lines is distinct from p_lines or o.total is distinct from p_total
      or jsonb_build_object('card', o.rivhit_customer_id, 'new', o.new_customer, 'name', o.customer_name) is distinct from p_for then raise exception 'ORDER_CHANGED' using errcode = 'P0001'; end if;
    if o.rivhit_customer_id is null and o.new_customer is null then
      select c.rivhit_id, c.name into k from public.profiles p join public.customers c on c.rivhit_id = p.rivhit_customer_id and c.is_active where p.id = o.user_id;
      if not found then raise exception 'ORDER_NO_CARD' using errcode = 'P0001'; end if;
      update public.orders set rivhit_customer_id = k.rivhit_id, customer_name = k.name where id = p_order;
    end if;
  end if;
  update public.orders set approval = case when p_yes then 'approved' else 'declined' end, approval_by = auth.uid(), approval_at = now(),
    -- Into the queue, also one that was taken out of it (LINK.md, the way back). push_attempts counted the mails until now.
    push_state = case when p_yes then coalesce(push_state, 'waiting') else push_state end, push_attempts = 0,
    push_next_at = now(), status = case when p_yes then status else 'cancelled' end
  where id = p_order;
  return case when p_yes then 'approved' else 'declined' end;
end $function$;

/** How many orders wait for a manager. Without lines it is one whose sending broke off. */
create or replace function public.orders_to_approve() returns integer
language plpgsql stable security definer set search_path to 'public' as $function$
begin
  if not public.is_manager() then raise exception 'ORDER_FORBIDDEN' using errcode = '42501'; end if;
  return (select count(*) from public.orders o where o.approval = 'waiting' and o.status <> 'cancelled'
    and exists (select 1 from public.order_items i where i.order_id = o.id));
end $function$;

/** Orders that wait for a manager and nobody told the owner: the page that made them was closed too soon, or the mail did not leave.
 *  push_next_at: a minute after the order was made, and later when a mail was tried. As long as an order waits, push_attempts counts these
 *  mails (rivhit-push, tellWaiting). */
create or replace function public.orders_to_tell() returns setof uuid
language sql stable security definer set search_path to 'public' as $$
  select o.id from public.orders o
  where o.approval = 'waiting' and o.status <> 'cancelled' and o.push_told_at is null and o.push_next_at <= now()
    and exists (select 1 from public.order_items i where i.order_id = o.id)
    and exists (select 1 from public.order_push_settings s where s.notify_email like '%@%')
  order by o.created_at, o.id limit 10
$$;

create or replace function public.orders_push_due() returns setof uuid
language sql stable security definer set search_path to 'public' as $$
  select o.id from public.orders o
  where o.rivhit_doc_id is null and o.push_state in ('waiting', 'unsure') and o.status <> 'cancelled'
    and (o.approval is null or o.approval = 'approved')
    and o.push_next_at <= now() and (o.push_lease is null or o.push_lease <= now())
    and exists (select 1 from public.order_items i where i.order_id = o.id)
  order by o.created_at, o.id limit 50
$$;

/** As in 2026-12-order-prices-and-new-customers.sql, and not before the approval. */
create or replace function public.orders_push_claim(p_id uuid, p_token uuid, p_person boolean, p_new boolean)
returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare
  o public.orders%rowtype;
begin
  select * into o from public.orders where id = p_id for update;
  if not found or o.rivhit_doc_id is not null or o.push_lease > now()
     or not exists (select 1 from public.order_items i where i.order_id = o.id) then return null; end if;
  -- Whoever asks, a manager too: first the approval, then Rivhit.
  if o.approval <> 'approved' then return null; end if;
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

/** Is Rivhit answering, and how many orders wait for it? Those that wait for a manager do not. */
create or replace function public.rivhit_state() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $function$
declare
  h record;
begin
  if not public.is_manager() then raise exception 'ORDER_FORBIDDEN' using errcode = '42501'; end if;
  select * into h from public._rivhit_health();
  return jsonb_build_object('down', h.down, 'down_since', h.down_since, 'last_ok_at', h.last_ok_at,
    'waiting', (select count(*) from public.orders o where o.rivhit_doc_id is null and o.status <> 'cancelled' and o.push_state in ('waiting', 'unsure') and (o.approval is null or o.approval = 'approved')));
end;
$function$;

/** As before. The waiting for a manager is not a waiting for Rivhit. */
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
    where o.rivhit_doc_id is null and o.status <> 'cancelled' and (o.approval is null or o.approval = 'approved') and o.push_state in ('waiting', 'unsure') and coalesce(o.approval_at, o.created_at) < v_back;
  if v_wait > 0 and now() < v_back + interval '30 minutes' then return null; end if;
  return jsonb_build_object('kind', 'back', 'since', l.since, 'until', v_back, 'waiting', v_wait,
    -- Those that had to wait. One that went in at once, between two failed questions, is no news.
    'orders', (select count(*) from public.orders o where o.rivhit_doc_id is not null and coalesce(o.approval_at, o.created_at) < v_back
               and o.rivhit_pushed_at >= l.since and o.rivhit_pushed_at > coalesce(o.approval_at, o.created_at) + interval '2 minutes'),
    'look', (select count(*) from public.orders o where o.rivhit_doc_id is null and o.status <> 'cancelled'
             and o.push_state in ('refused', 'stuck') and o.created_at >= l.since));
end;
$function$;

-- ---------------------------------------------------------------------- links --
create table if not exists public.customer_links (
  id           uuid primary key default gen_random_uuid(),
  rivhit_id    integer not null,
  token_hash   text not null unique,            -- sha256 of the secret, hex. The secret itself is nowhere.
  created_by   uuid,
  created_at   timestamptz not null default now(),
  cancelled_at timestamptz,
  cancelled_by uuid,
  -- Sign-ins with it in the hour that began at hour_at.
  hour_at      timestamptz,
  hour_n       integer not null default 0);
create index if not exists customer_links_card_idx on public.customer_links (rivhit_id) where cancelled_at is null;

-- The accounts that a link opened, and how one signed in to them before that: whoever holds the link could set a password of his
-- own, and it must not outlive the link. `made`: opened for the link, nobody else has a way in.
create table if not exists public.customer_link_accounts (
  user_id   uuid primary key references auth.users(id) on delete cascade,
  rivhit_id integer not null,
  made      boolean not null default false,
  email     text,
  password  text,
  at        timestamptz not null default now(),
  -- "ביטול כל הקישורים", or he got another card. The row stays, so that a second cancelling ends what slipped in during the first. The
  -- next link that he opens begins anew.
  ended_at  timestamptz);
alter table public.customer_link_accounts add column if not exists ended_at timestamptz; -- where an earlier draft of this file was run

-- One account for a card, also when its link is opened twice in the same second.
create table if not exists public.customer_link_making (rivhit_id integer primary key, token uuid not null, until timestamptz not null);
-- Wrong secrets, by sender (a hash of his address), in windows of 10 minutes.
create table if not exists public.customer_link_misses (who text not null, at timestamptz not null, n integer not null default 1, primary key (who, at));

do $$ declare t text; begin
  foreach t in array array['customer_links', 'customer_link_accounts', 'customer_link_making', 'customer_link_misses'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
  end loop;
end $$;

create or replace function public._password_mark(p text) returns text
language sql immutable set search_path to 'public' as $$ select encode(sha256(convert_to(coalesce(p, ''), 'UTF8')), 'hex') $$;

/** The account that a link for this card opens: the one whose prices the orders for this card have (_order_terms). Never one of a
 *  manager, an agent or a worker of the stock count or the quotes. */
create or replace function public._link_account(p_card integer) returns uuid
language sql stable security definer set search_path to 'public' as $$
  select p.id from public.profiles p join auth.users u on u.id = p.id
  where p.rivhit_customer_id = p_card and p.role = 'customer'
    and not exists (select 1 from public.staff_access s where s.user_id = p.id)
    and not exists (select 1 from public.quote_access q where q.user_id = p.id)
  order by p.created_at, p.id limit 1
$$;

/** Ends everything that a link gave: the sessions, a one-time token on its way, and a password or address that was set meanwhile.
 *  The row of the user first: a sign-in that is going on right now holds it, and its session is there when we go on.
 *  Once more on an account that was ended: only the sessions, his password is his own again. For the first 10 minutes also the rest: a
 *  session that slipped in could have set one.
 *  true = he had a password of his own and it was changed after the link was opened, so it does not work any more. */
create or replace function public._link_close(p_user uuid) returns boolean
language plpgsql security definer set search_path to 'public' as $function$
declare
  a public.customer_link_accounts%rowtype;
  u record;
  r record;
  v_fresh boolean;
  v_reset boolean := false;
  v_email text;
begin
  select * into a from public.customer_link_accounts x where x.user_id = p_user for update;
  if not found then return false; end if;
  select x.email, x.encrypted_password into u from auth.users x where x.id = p_user for update;
  v_fresh := a.ended_at is null or a.ended_at > now() - interval '10 minutes';
  v_email := u.email;
  if v_fresh then
    v_reset := a.made or u.email is distinct from a.email or public._password_mark(u.encrypted_password) <> a.password;
    v_email := a.email;
  end if;
  begin
    update auth.users x set email = v_email where x.id = p_user and x.email is distinct from v_email;
  exception when unique_violation then
    -- Somebody else has his old address by now. The one that was put there meanwhile must not stay either: one that nobody can use.
    v_email := 'link-' || gen_random_uuid() || '@phone.kerem-toys.invalid';
    update auth.users x set email = v_email where x.id = p_user;
  end;
  update auth.users x set recovery_token = '', confirmation_token = '', email_change = '', email_change_token_new = '', email_change_token_current = '',
    reauthentication_token = '', encrypted_password = case when v_reset then '' else x.encrypted_password end
  where x.id = p_user;
  for r in select t.t, t.since from public._link_auth_tables() t where v_fresh or t.since is null loop
    execute format('delete from %s where user_id = $1', r.t) || case when r.since is null then '' else format(' and %I >= $2', r.since) end using p_user, a.at;
  end loop;
  if v_fresh then
    delete from auth.identities i where i.user_id = p_user and i.provider <> 'email' and i.created_at >= a.at;
    update auth.identities i set identity_data = i.identity_data || jsonb_build_object('email', v_email)
      where i.user_id = p_user and i.provider = 'email' and i.identity_data->>'email' is distinct from v_email;
  end if;
  delete from auth.sessions s where s.user_id = p_user;
  update public.customer_link_accounts x set email = v_email, password = public._password_mark(case when v_reset then '' else u.encrypted_password end),
    ended_at = case when v_fresh then coalesce(a.ended_at, clock_timestamp()) else clock_timestamp() end where x.user_id = p_user;
  return v_reset and not a.made;
end $function$;

/** For the job, a minute after a cancelling: Supabase Auth may have been in the middle of a sign-in that it had looked up already.
 *  Whoever had it may have left a way back in and signed out: another password or address, or a Google sign-in. */
create or replace function public._link_sweep() returns void
language plpgsql security definer set search_path to 'public' as $function$
declare
  r record;
begin
  for r in select a.user_id from public.customer_link_accounts a where a.ended_at > now() - interval '10 minutes'
      and (exists (select 1 from auth.sessions s where s.user_id = a.user_id and s.created_at < a.ended_at + interval '1 minute')
        or a.ended_at > now() - interval '4 minutes' -- the job comes every 2; later on he may choose a password of his own
          and (exists (select 1 from auth.users u where u.id = a.user_id and (u.email is distinct from a.email or public._password_mark(u.encrypted_password) is distinct from a.password))
            or exists (select 1 from auth.identities i where i.user_id = a.user_id and i.provider <> 'email' and i.created_at >= a.ended_at))) order by 1 loop
    perform public._link_close(r.user_id);
  end loop;
end $function$;

/** The account gets another card, or loses it: whoever holds a link of the old one must not be signed in to that. And what waits for a
 *  manager carries the name of the card that it would go on. */
create or replace function public._link_account_card() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
begin
  if old.rivhit_customer_id is not null then perform public._link_close(new.id); end if;
  update public.orders o set customer_name = (select k.name from public.customers k where k.rivhit_id = new.rivhit_customer_id and k.is_active)
    where o.user_id = new.id and o.approval = 'waiting' and o.rivhit_customer_id is null and o.new_customer is null;
  return null;
end $function$;
drop trigger if exists trg_link_account_changed on public.profiles;
create trigger trg_link_account_changed after update on public.profiles for each row
  when (old.rivhit_customer_id is distinct from new.rivhit_customer_id) execute function public._link_account_card();

/** An account that a link opened never becomes one of the staff: the token of a session goes on being good for up to an hour after it was
 *  ended, and is_manager() asks only who it is. So also for an hour after a cancelling. In the words that the manager reads. */
create or replace function public._link_account_staff() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
declare
  v_user uuid := (to_jsonb(new)->>tg_argv[0])::uuid;
begin
  perform 1 from public.profiles p where p.id = v_user for update; -- customer_link_ready() holds it while it looks
  if exists (select 1 from public.customer_link_accounts a where a.user_id = v_user and (a.ended_at is null or a.ended_at > now() - interval '65 minutes')) then
    raise exception 'נכנסו לחשבון הזה עם קישור אישי של לקוח, ולכן אי אפשר לתת לו הרשאות. פתחו לעובד חשבון חדש.' using errcode = 'P0001';
  end if;
  return null;
end $function$;
drop trigger if exists trg_link_account_role on public.profiles;
create trigger trg_link_account_role after update on public.profiles for each row
  when (old.role is distinct from new.role and new.role is distinct from 'customer') execute function public._link_account_staff('id');
drop trigger if exists trg_link_account_staff on public.staff_access;
create trigger trg_link_account_staff after insert on public.staff_access for each row execute function public._link_account_staff('user_id');
drop trigger if exists trg_link_account_quotes on public.quote_access;
create trigger trg_link_account_quotes after insert on public.quote_access for each row execute function public._link_account_staff('user_id');

/** A token whose session was ended does not write into the profile: the manager reads there who he is and how to call him. */
create or replace function public._profile_session() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
begin
  if auth.uid() is not null and not public._session_alive() then raise exception 'SESSION_ENDED' using errcode = '42501'; end if;
  return new;
end $function$;
drop trigger if exists trg_profile_session on public.profiles;
create trigger trg_profile_session before insert or update on public.profiles for each row execute function public._profile_session();

/** A new link for a card. Returns its secret, this once. 192 bits out of two random uuids (122 each). */
create or replace function public.customer_link_new(p_customer integer) returns text
language plpgsql security definer set search_path to 'public' as $function$
declare
  v_token text;
begin
  if not public.is_manager() then raise exception 'LINK_FORBIDDEN' using errcode = '42501'; end if;
  perform 1 from public.customers k where k.rivhit_id = p_customer and k.is_active and k.rivhit_id > 0;
  if not found then raise exception 'LINK_NO_CUSTOMER' using errcode = 'P0001'; end if;
  if (select count(*) from public.customer_links l where l.rivhit_id = p_customer and l.cancelled_at is null) >= 50 then raise exception 'LINK_TOO_MANY' using errcode = 'P0001'; end if;
  v_token := translate(encode(substr(sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())), 1, 24), 'base64'), '+/', '-_');
  insert into public.customer_links (rivhit_id, token_hash, created_by) values (p_customer, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), auth.uid());
  return v_token;
end $function$;

/** All links of a card end, and every sign-in that came from one. "password": the customer has to choose a new one. */
create or replace function public.customer_link_cancel(p_customer integer) returns text
language plpgsql security definer set search_path to 'public' as $function$
declare
  r record;
  v_reset boolean := false;
begin
  if not public.is_manager() then raise exception 'LINK_FORBIDDEN' using errcode = '42501'; end if;
  -- First the links: a sign-in that is on its way asks for them once more (customer_link_ready), and waits here.
  update public.customer_links set cancelled_at = now(), cancelled_by = auth.uid() where rivhit_id = p_customer and cancelled_at is null;
  for r in select a.user_id from public.customer_link_accounts a where a.rivhit_id = p_customer order by 1 loop
    v_reset := public._link_close(r.user_id) or v_reset;
  end loop;
  return case when v_reset then 'password' else 'ok' end;
end $function$;

-- ---------------------------------------------- for the function customer-link only --
/** Which card is it, and does it have an account? null = no such link, or cancelled, or the card is closed: all the same.
 *  {"busy": true} = too many tries from this sender, or too many sign-ins with this link in this hour. */
create or replace function public.customer_link_find(p_hash text, p_who text) returns jsonb
language plpgsql security definer set search_path to 'public' as $function$
declare
  v_at timestamptz := to_timestamp(floor(extract(epoch from now()) / 600) * 600);
  r record;
  v_user uuid;
begin
  if (select m.n from public.customer_link_misses m where m.who = p_who and m.at = v_at) >= 20 then return '{"busy": true}'; end if;
  select l.id, l.rivhit_id, l.hour_at, l.hour_n, k.name, k.city, k.phone into r
    from public.customer_links l join public.customers k on k.rivhit_id = l.rivhit_id and k.is_active
    where l.token_hash = p_hash and l.cancelled_at is null;
  if not found then
    insert into public.customer_link_misses as m (who, at) values (coalesce(p_who, ''), v_at) on conflict (who, at) do update set n = m.n + 1;
    delete from public.customer_link_misses m where m.at < now() - interval '1 day';
    return null;
  end if;
  if r.hour_at > now() - interval '1 hour' and r.hour_n >= 30 then return '{"busy": true}'; end if;
  v_user := public._link_account(r.rivhit_id);
  return jsonb_build_object('link', r.id, 'card', r.rivhit_id, 'name', r.name, 'city', r.city, 'phone', r.phone, 'user', v_user);
end $function$;

/** Before an account is made. go = make it now, nobody else does. wait = somebody makes it. have = it is there. */
create or replace function public.customer_link_make(p_link uuid, p_token uuid) returns text
language plpgsql security definer set search_path to 'public' as $function$
declare
  v_card integer;
  n integer;
begin
  select l.rivhit_id into v_card from public.customer_links l where l.id = p_link and l.cancelled_at is null;
  if not found then return 'gone'; end if;
  if public._link_account(v_card) is not null then return 'have'; end if;
  insert into public.customer_link_making as m (rivhit_id, token, until) values (v_card, p_token, now() + interval '30 seconds')
    on conflict (rivhit_id) do update set token = excluded.token, until = excluded.until where m.until < now();
  get diagnostics n = row_count;
  return case when n = 1 then 'go' else 'wait' end;
end $function$;

/** The new account gets the card. An UPDATE of its own, so that discount and agent come as when a manager links by hand.
 *  false = it is not wanted any more, and has to be removed. */
create or replace function public.customer_link_bind(p_link uuid, p_token uuid, p_user uuid) returns boolean
language plpgsql security definer set search_path to 'public' as $function$
declare
  v_card integer;
  v_email text;
begin
  select l.rivhit_id into v_card from public.customer_links l join public.customers k on k.rivhit_id = l.rivhit_id and k.is_active
    where l.id = p_link and l.cancelled_at is null for share of l;
  if not found then return false; end if;
  perform 1 from public.customer_link_making m where m.rivhit_id = v_card and m.token = p_token for update;
  if not found or public._link_account(v_card) is not null then return false; end if;
  update public.profiles set rivhit_customer_id = v_card where id = p_user and role = 'customer' and rivhit_customer_id is null;
  if not found then return false; end if;
  select u.email into v_email from auth.users u where u.id = p_user;
  insert into public.customer_link_accounts (user_id, rivhit_id, made, email, password) values (p_user, v_card, true, v_email, '');
  delete from public.customer_link_making where rivhit_id = v_card;
  return true;
end $function$;

/** The address that the one-time token is asked for. null = this account is not one for this link, or it is closed. */
create or replace function public.customer_link_email(p_link uuid, p_user uuid) returns text
language sql stable security definer set search_path to 'public' as $$
  select u.email from public.customer_links l join auth.users u on u.id = p_user
  where l.id = p_link and l.cancelled_at is null and public._link_account(l.rivhit_id) = p_user and (u.banned_until is null or u.banned_until < now())
$$;

/** The one-time token is made: may it be given out? The last look, and after it everything that he does can be taken back.
 *  false = the token is dead already. */
create or replace function public.customer_link_ready(p_link uuid, p_user uuid) returns boolean
language plpgsql security definer set search_path to 'public' as $function$
declare
  v_card integer;
begin
  -- Locked, so a cancelling waits for this and then ends the token too.
  select l.rivhit_id into v_card from public.customer_links l where l.id = p_link and l.cancelled_at is null for update;
  perform 1 from public.profiles p where p.id = p_user for share;
  if v_card is null or public.customer_link_email(p_link, p_user) is null then
    update auth.users set recovery_token = '' where id = p_user;
    if to_regclass('auth.one_time_tokens') is not null then execute 'delete from auth.one_time_tokens where user_id = $1' using p_user; end if;
    return false;
  end if;
  -- How he signs in is written down at the first opening, and anew after an ending. The card always: "ביטול כל הקישורים" goes by it.
  insert into public.customer_link_accounts as a (user_id, rivhit_id, email, password)
    select u.id, v_card, u.email, public._password_mark(u.encrypted_password) from auth.users u where u.id = p_user
    on conflict (user_id) do update set rivhit_id = excluded.rivhit_id, ended_at = null,
      email = case when a.ended_at is null then a.email else excluded.email end, password = case when a.ended_at is null then a.password else excluded.password end,
      at = case when a.ended_at is null then a.at else excluded.at end;
  update public.customer_links set hour_n = case when hour_at > now() - interval '1 hour' then hour_n + 1 else 1 end,
    hour_at = case when hour_at > now() - interval '1 hour' then hour_at else now() end where id = p_link;
  return true;
end $function$;

-- ----------------------------------------------------------- what he usually buys --
/** For the signed-in customer, and for the card of his own account only: product, on how many days he bought it, his usual quantity
 *  (the median), the last day and how many then. In whole packs (as stepOf() in landing/lib/quantity.ts). Only what is on the site.
 *  null = he has no card. No prices: those of today are in his catalogue. */
create or replace function public.my_usual() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $function$
declare
  v_card integer;
begin
  select p.rivhit_customer_id into v_card from public.profiles p join public.customers k on k.rivhit_id = p.rivhit_customer_id and k.is_active
    where p.id = auth.uid() and p.role = 'customer';
  if v_card is null or not public._session_alive() then return null; end if;
  return (
    -- The same quote is sometimes there twice, seconds apart: one row.
    with once as (select distinct b.item_id, b.kind, b.day, b.quantity, b.price from public._bought(v_card, null) b),
    kinds as (select o.item_id, o.day, sum(o.quantity) as q from once o group by o.item_id, o.kind, o.day),
    days as (select k.item_id, k.day, max(k.q) as q from kinds k group by k.item_id, k.day),
    item as (select d.item_id, count(*) as times, percentile_disc(0.5) within group (order by d.q) as usual, max(d.day) as last_day,
               (array_agg(d.q order by d.day desc))[1] as last from days d group by d.item_id),
    site as (select p.id, i.*, s.step, greatest(coalesce(p.min_order_qty, 1), s.step) as least from item i join public.products p on p.rivhit_id = i.item_id and p.is_active
             cross join lateral (select greatest(1, case when p.sell_by in ('display', 'carton') and p.display_qty > 1 then p.display_qty else coalesce(p.order_step, 1) end) as step) s)
    select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'times', x.times, 'usual', ceil(greatest(x.usual, x.least) / x.step)::int * x.step,
      'last_day', x.last_day, 'last', ceil(greatest(x.last, x.least) / x.step)::int * x.step) order by x.times desc, x.last_day desc, x.id), '[]')
    from (select * from site order by times desc, last_day desc, id limit 200) x);
end $function$;

-- --------------------------------------------------------------------------- the job --
-- The tick of 2026-12-orders-for-customers.sql, every 2 minutes. It calls rivhit-push also for an order that waits for a manager and
-- that nobody told the owner of, and looks once more after a cancelling. Address and gateway key: those of quotes_cron_tick().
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
  -- Whatever happens there, the orders go.
  begin perform public._link_sweep(); exception when others then raise warning 'link sweep: %%', sqlstate; end;
  if not exists (select 1 from public.orders_push_due()) and not exists (select 1 from public.orders_to_tell()) then return 0; end if;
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

-- --------------------------------------------------------------------- who may what --
revoke all on function public._session_alive(), public.order_item_of_customer(), public._password_mark(text), public._link_account(integer), public._link_close(uuid),
  public._link_auth_tables(), public._link_sweep(), public._link_account_card(), public._link_account_staff(), public._profile_session(), public._card_name(text), public._vat_key(text),
  public.orders_to_tell(), public.orders_cron_tick(), public.customer_link_find(text, text), public.customer_link_make(uuid, uuid), public.customer_link_bind(uuid, uuid, uuid),
  public.customer_link_email(uuid, uuid), public.customer_link_ready(uuid, uuid) from public, anon, authenticated;
grant execute on function public.customer_link_find(text, text), public.customer_link_make(uuid, uuid), public.customer_link_bind(uuid, uuid, uuid),
  public.customer_link_email(uuid, uuid), public.customer_link_ready(uuid, uuid), public.orders_to_tell() to service_role;
revoke all on function public.order_approve(uuid, boolean, integer, numeric, jsonb), public.order_set_new_customer(uuid, jsonb), public.orders_to_approve(), public.customer_link_new(integer),
  public.customer_link_cancel(integer), public.my_usual() from public, anon;
grant execute on function public.order_approve(uuid, boolean, integer, numeric, jsonb), public.order_set_new_customer(uuid, jsonb), public.orders_to_approve(), public.customer_link_new(integer),
  public.customer_link_cancel(integer), public.my_usual() to authenticated;
