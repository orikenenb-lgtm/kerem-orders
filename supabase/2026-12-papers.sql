-- Papers that the site prints like Rivhit (landing/app/admin/print): the head of the business, the card of the customer, and tax
-- invoices for the time that Rivhit is down. Additive, can be run again. Nothing here speaks to Rivhit.
--
-- A tax invoice is not a print of an order. It has a number of a series of its own, one after the other without a hole, and what was
-- issued never changes: the row keeps a copy of everything that stands on the paper. A mistake is cancelled (the number stays), never
-- deleted. The series is closed until a manager writes from which number it goes, as the accountant said (paper_open). Each invoice
-- stands on a list until somebody marks that it was entered in Rivhit.

create table if not exists public.paper_settings (
  one boolean primary key default true check (one),
  email text, motto text,
  invoice_start integer check (invoice_start > 0), invoice_prefix text not null default '' check (invoice_prefix ~ '^[0-9A-Za-z/-]{0,6}$'),
  opened_by uuid, opened_at timestamptz
);
insert into public.paper_settings (one) values (true) on conflict do nothing;

create table if not exists public.papers (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind = 'invoice'),
  number integer not null,
  shown_number text not null,
  order_id uuid references public.orders (id),
  quote_number integer,
  customer_id integer,
  customer_name text not null,
  total numeric(12, 2) not null check (total > 0),
  doc jsonb not null,
  issued_at timestamptz not null default now(), issued_by uuid not null, issued_name text,
  printed_at timestamptz,
  cancelled_at timestamptz, cancelled_by uuid, cancel_reason text,
  booked_at timestamptz, booked_by uuid,
  check ((order_id is null) <> (quote_number is null)),
  unique (kind, number)
);
create unique index if not exists papers_one_per_order on public.papers (kind, order_id) where order_id is not null and cancelled_at is null;
create unique index if not exists papers_one_per_quote on public.papers (kind, quote_number) where quote_number is not null and cancelled_at is null;
alter table public.paper_settings enable row level security;
alter table public.papers enable row level security;
revoke all on public.paper_settings, public.papers from anon, authenticated;

-- What was issued stays as it is, whoever tries.
create or replace function public._papers_keep() returns trigger language plpgsql set search_path to 'public' as $$
begin
  if tg_op = 'DELETE' then raise exception 'PAPER_IS_KEPT'; end if;
  if (new.id, new.kind, new.number, new.shown_number, new.order_id, new.quote_number, new.customer_id, new.customer_name, new.total, new.doc, new.issued_at, new.issued_by, new.issued_name)
     is distinct from (old.id, old.kind, old.number, old.shown_number, old.order_id, old.quote_number, old.customer_id, old.customer_name, old.total, old.doc, old.issued_at, old.issued_by, old.issued_name)
     or (old.printed_at is not null and new.printed_at is distinct from old.printed_at)
     or (old.cancelled_at is not null and (new.cancelled_at, new.cancelled_by, new.cancel_reason) is distinct from (old.cancelled_at, old.cancelled_by, old.cancel_reason)) then
    raise exception 'PAPER_IS_KEPT';
  end if;
  return new;
end $$;
drop trigger if exists papers_keep on public.papers;
create trigger papers_keep before update or delete on public.papers for each row execute function public._papers_keep();

/** The card of a customer, for the head of a paper: from the quote itself, from the last one of his that is here, or from his card. */
create or replace function public._paper_card(p_quote integer, p_customer integer) returns jsonb
language sql stable security definer set search_path to 'public' as $$
  with d as (
    select q.details x from public.quotes q
    where q.details is not null and (q.number = p_quote or (p_customer is not null and q.customer_id = p_customer and coalesce(q.details->>'customer_address', '') <> ''))
    order by (q.number = p_quote) desc nulls last, q.number desc limit 1),
  c as (select * from public.customers where rivhit_id = p_customer limit 1)
  select jsonb_build_object(
    'address', nullif((select x->>'customer_address' from d), ''),
    'city', coalesce(nullif((select x->>'customer_city' from d), ''), (select city from c)),
    'phone', coalesce((select phone from c), nullif((select x->>'customer_phone' from d), '')),
    'vat', coalesce(nullif((select vat_number from c), ''), nullif(nullif((select x->>'customer_id_number' from d), ''), '0')),
    'agent', coalesce((select trim(coalesce(p.full_name, '') || ' ' || (select agent_id from c)) from public.profiles p where p.rivhit_agent_id = (select agent_id from c) limit 1),
                      nullif((select agent_id from c), 0)::text))
$$;

/** For every paper. A worker who may see quotes gets no address and no number of the customer, as on his screens. */
create or replace function public.paper_head(p_quote integer default null, p_customer integer default null) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare s public.paper_settings%rowtype; boss boolean := public.is_manager() is true;
begin
  if not boss and public.quotes_can('view') is not true then raise exception 'PAPER_FORBIDDEN' using errcode = '42501'; end if;
  select * into s from public.paper_settings;
  return jsonb_build_object('email', s.email, 'motto', s.motto,
    'card', case when boss then public._paper_card(p_quote, p_customer) else '{}'::jsonb end,
    'invoices', case when boss then jsonb_build_object('open', s.invoice_start is not null, 'prefix', s.invoice_prefix,
      'next', greatest(s.invoice_start, (select max(number) + 1 from public.papers where kind = 'invoice'))) end);
end $$;

/** From which number the invoices of the site go. Once there is one, only the accountant's word counts and it stays. */
create or replace function public.paper_open(p_start integer, p_prefix text default '') returns jsonb
language plpgsql security definer set search_path to 'public' as $$
begin
  if public.is_manager() is not true then raise exception 'PAPER_FORBIDDEN' using errcode = '42501'; end if;
  if p_start is null or p_start < 1 or p_start > 99999999 or coalesce(p_prefix, '') !~ '^[0-9A-Za-z/-]{0,6}$' then raise exception 'PAPER_BAD_INPUT'; end if;
  perform pg_advisory_xact_lock(hashtext('papers'));
  if exists (select 1 from public.papers) then raise exception 'PAPER_ALREADY_OPEN'; end if;
  update public.paper_settings set invoice_start = p_start, invoice_prefix = coalesce(p_prefix, ''), opened_by = auth.uid(), opened_at = now();
  return public.paper_head(null, null)->'invoices';
end $$;

create or replace function public._paper_json(p public.papers) returns jsonb language sql stable set search_path to 'public' as $$
  select jsonb_build_object('id', p.id, 'number', p.shown_number, 'order_id', p.order_id, 'quote_number', p.quote_number, 'customer_name', p.customer_name, 'total', p.total,
    'issued_at', p.issued_at, 'issued_name', p.issued_name, 'printed_at', p.printed_at, 'cancelled_at', p.cancelled_at, 'cancel_reason', p.cancel_reason, 'booked_at', p.booked_at,
    'allocation', p.doc->>'allocation')
$$;

/**
 * Issues a tax invoice for an order or a quote, or gives back the one that is there: two taps, or a lost answer, make one.
 * The lines and the sums are read here. p_total is what stood on his screen; if it is something else by now, nothing is issued.
 * p_customer = {name, address, city, phone, vat} as he checked them. p_allocation: above 5,000 before VAT the buyer needs the number that
 * the tax authority gives (since 1.6.2026); without it only after p_without, his word that he knows.
 */
create or replace function public.paper_issue(p_order uuid, p_quote integer, p_total numeric, p_customer jsonb, p_allocation text default null, p_without boolean default false) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  s public.paper_settings%rowtype; was public.papers%rowtype; o public.orders%rowtype; q public.quotes%rowtype; made public.papers%rowtype;
  v_lines jsonb; v_total numeric; v_before numeric; v_vat numeric := 18; v_no integer; v_customer integer; v_name text; v_alloc text := nullif(regexp_replace(coalesce(p_allocation, ''), '\s', '', 'g'), '');
  v_who text; v_discount numeric := 0; v_percent numeric := 0; v_day timestamptz := now();
begin
  if public.is_manager() is not true then raise exception 'PAPER_FORBIDDEN' using errcode = '42501'; end if;
  if (p_order is null) = (p_quote is null) then raise exception 'PAPER_BAD_INPUT'; end if;
  perform pg_advisory_xact_lock(hashtext('papers'));
  select * into s from public.paper_settings;
  if s.invoice_start is null then raise exception 'PAPER_NOT_OPEN'; end if;
  select * into was from public.papers p where p.kind = 'invoice' and p.cancelled_at is null and (p.order_id = p_order or p.quote_number = p_quote);
  if found then return public._paper_json(was) || jsonb_build_object('doc', was.doc, 'was', true); end if;
  v_name := left(trim(coalesce(p_customer->>'name', '')), 120);
  if v_name = '' then raise exception 'PAPER_NO_CUSTOMER'; end if;
  if v_alloc is not null and v_alloc !~ '^[0-9]{6,20}$' then raise exception 'PAPER_BAD_ALLOCATION'; end if;

  if p_order is not null then
    select * into o from public.orders where id = p_order;
    if not found then raise exception 'PAPER_NOT_FOUND'; end if;
    v_customer := o.rivhit_customer_id;
    select jsonb_agg(jsonb_build_object('key', i.id, 'code', coalesce(nullif(trim(i.product_sku), ''), nullif(trim(p.barcode), ''), '—'), 'name', i.product_name, 'quantity', i.quantity,
             'gross', coalesce(nullif(p.price, 0), i.unit_price), 'net', i.unit_price, 'total', round(i.unit_price * i.quantity, 2)) order by i.product_name, i.id),
           sum(round(i.unit_price * i.quantity, 2))
      into v_lines, v_total from public.order_items i left join public.products p on p.id = i.product_id where i.order_id = p_order;
  else
    select * into q from public.quotes where number = p_quote;
    if not found then raise exception 'PAPER_NOT_FOUND'; end if;
    if q.is_cancelled or q.is_reversal then raise exception 'PAPER_CANCELLED_QUOTE'; end if;
    v_customer := q.customer_id;
    select jsonb_agg(jsonb_build_object('key', l.line, 'code', coalesce(nullif(trim(l.catalog_number), ''), '—'), 'name', l.description, 'quantity', l.quantity,
             'gross', coalesce(nullif(l.bruto_price_nis, 0), l.price_nis), 'net', l.price_nis, 'total', l.total_line) order by l.line), sum(l.total_line)
      into v_lines, v_total from public._quote_lines(q.details) l;
    v_discount := coalesce((q.details->>'discount_amount')::numeric, 0); v_percent := coalesce((q.details->>'discount_percent')::numeric, 0);
    v_total := coalesce(nullif((q.details->>'document_total')::numeric, 0), v_total);
  end if;
  if v_lines is null then raise exception 'PAPER_NO_LINES'; end if;
  if v_total is null or v_total <= 0 then raise exception 'PAPER_NO_SUM'; end if;
  if p_total is distinct from v_total then raise exception 'PAPER_CHANGED'; end if;
  v_before := round(v_total / (1 + v_vat / 100), 2);
  if v_before > 5000 and v_alloc is null and p_without is not true then raise exception 'PAPER_ALLOCATION'; end if;

  v_no := greatest(s.invoice_start, (select max(number) + 1 from public.papers where kind = 'invoice'));
  select coalesce(nullif(trim(full_name), ''), email) into v_who from public.profiles where id = auth.uid();
  insert into public.papers (kind, number, shown_number, order_id, quote_number, customer_id, customer_name, total, issued_at, issued_by, issued_name, doc)
  values ('invoice', v_no, s.invoice_prefix || lpad(v_no::text, greatest(6, length(v_no::text)), '0'), p_order, p_quote, v_customer, v_name, v_total, v_day, auth.uid(), v_who,
    jsonb_build_object('name', v_name, 'address', left(trim(coalesce(p_customer->>'address', '')), 160), 'city', left(trim(coalesce(p_customer->>'city', '')), 60),
      'phone', left(trim(coalesce(p_customer->>'phone', '')), 30), 'vat', left(trim(coalesce(p_customer->>'vat', '')), 20), 'agent', coalesce(public._paper_card(p_quote, v_customer)->>'agent', ''),
      'lines', v_lines, 'total', v_total, 'discount', v_discount, 'discount_percent', v_percent, 'before_vat', v_before, 'vat_sum', v_total - v_before, 'vat_percent', v_vat, 'allocation', v_alloc, 'maker', v_who))
  returning * into made;
  return public._paper_json(made) || jsonb_build_object('doc', made.doc, 'was', false);
end $$;

/** The invoice of an order or a quote, or none. */
create or replace function public.paper_of(p_order uuid, p_quote integer) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare p public.papers%rowtype;
begin
  if public.is_manager() is not true then raise exception 'PAPER_FORBIDDEN' using errcode = '42501'; end if;
  select * into p from public.papers x where x.order_id = p_order or x.quote_number = p_quote order by (x.cancelled_at is null) desc, x.number desc limit 1;
  return case when found then public._paper_json(p) || jsonb_build_object('doc', p.doc) end;
end $$;

create or replace function public.papers_list() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if public.is_manager() is not true then raise exception 'PAPER_FORBIDDEN' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(public._paper_json(p) order by p.number desc) from public.papers p), '[]'::jsonb);
end $$;

/** 'printed': the first one is the original, every later one a copy. 'booked' / 'unbooked': entered in Rivhit. 'cancel': with a reason. */
create or replace function public.paper_mark(p_id uuid, p_what text, p_reason text default null) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare p public.papers%rowtype;
begin
  if public.is_manager() is not true then raise exception 'PAPER_FORBIDDEN' using errcode = '42501'; end if;
  select * into p from public.papers where id = p_id for update;
  if not found then raise exception 'PAPER_NOT_FOUND'; end if;
  if p_what = 'printed' then
    if p.printed_at is null then update public.papers set printed_at = now() where id = p_id returning * into p; end if;
  elsif p_what in ('booked', 'unbooked') then
    update public.papers set booked_at = case when p_what = 'booked' then coalesce(booked_at, now()) end, booked_by = case when p_what = 'booked' then auth.uid() end where id = p_id returning * into p;
  elsif p_what = 'cancel' then
    if length(trim(coalesce(p_reason, ''))) < 2 then raise exception 'PAPER_BAD_INPUT'; end if;
    if p.cancelled_at is null then update public.papers set cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = left(trim(p_reason), 300) where id = p_id returning * into p; end if;
  else raise exception 'PAPER_BAD_INPUT'; end if;
  return public._paper_json(p);
end $$;

revoke all on function public._papers_keep(), public._paper_card(integer, integer), public._paper_json(public.papers), public.paper_head(integer, integer), public.paper_open(integer, text),
  public.paper_issue(uuid, integer, numeric, jsonb, text, boolean), public.paper_of(uuid, integer), public.papers_list(), public.paper_mark(uuid, text, text) from public, anon, authenticated;
grant execute on function public.paper_head(integer, integer), public.paper_open(integer, text), public.paper_issue(uuid, integer, numeric, jsonb, text, boolean), public.paper_of(uuid, integer),
  public.papers_list(), public.paper_mark(uuid, text, text) to authenticated;
