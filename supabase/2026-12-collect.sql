-- What customers owe and what they bought, read from Rivhit into our own tables, so that a manager can see it also
-- while Rivhit is down, always with the time of the last good reading.
--
-- The reading is supabase/functions/collect-sync (read-only). What is known and what is only assumed about Rivhit's
-- answers: docs/collect/CONTRACT.md. The first day: docs/collect/RUNBOOK.md.
--
-- Rules that live here and not in the function:
--   * a reading is stored whole or not at all, and a failed one only writes that it failed;
--   * open documents are replaced as a whole. Nothing, or less than half of what stood here before, is HELD: the old
--     numbers stay until a manager says that the new ones are right;
--   * invoices, their lines and receipts are only added or corrected, never deleted;
--   * nothing is read at all before collect_settings.enabled, and the pages warn until checked_at is set.
--
-- Holds no address and no key: collect_cron_tick() takes both from quotes_cron_tick() of the same server.
-- Can be run again. Needs 2026-12-quotes.sql and 2026-12-orders-for-customers.sql. Tests: supabase/tests/collect.test.sql.
--
-- ROLLBACK: select cron.unschedule('collect-5m'); then drop the functions (collect_*, _collect_*) and the tables collect_*.
--           Nothing else in the database uses them.

create table if not exists public.collect_settings (
  one        boolean primary key default true check (one),
  enabled    boolean not null default false,  -- after the answer of "probe" was compared with CONTRACT.md
  checked_at timestamptz,                     -- after five customers were compared with Rivhit's own screen
  run_token  uuid,
  run_until  timestamptz
);
insert into public.collect_settings default values on conflict do nothing;

create table if not exists public.collect_state (
  part     text primary key check (part in ('types', 'debts', 'balances', 'docs', 'receipts', 'lines', 'pnl')),
  ok_at    timestamptz,   -- the last good reading; null = there never was one
  tried_at timestamptz,
  error    text,          -- a code of ours, never Rivhit's text; null = the last try was good
  held     jsonb          -- debts only: {count, sum, before_count, before_sum, at}
);
insert into public.collect_state (part) values ('types'), ('debts'), ('balances'), ('docs'), ('receipts'), ('lines'), ('pnl') on conflict do nothing;

-- sale: an invoice · credit: takes away · other: no books entry (quotes, orders, delivery notes)
create table if not exists public.collect_types (
  doc_type integer primary key,
  name     text not null,
  role     text not null check (role in ('sale', 'credit', 'other'))
);
create table if not exists public.collect_open (
  id            bigint generated always as identity primary key,
  doc_type      integer not null,
  doc_number    integer not null,
  is_receipt    boolean not null default false,
  customer_id   integer not null,
  customer_name text,
  issue_date    date,
  due_date      date,
  total         numeric(14,2) not null,
  paid          numeric(14,2) not null,
  balance       numeric(14,2) not null  -- what is left; below 0 for a credit or a payment that is not on an invoice
);
create index if not exists collect_open_customer_idx on public.collect_open (customer_id);
-- What Rivhit has on the card itself, to compare with. kind: 1 customer, 20 supplier, 60 agent.
create table if not exists public.collect_balances (customer_id integer primary key, balance numeric(14,2) not null, kind integer);
create table if not exists public.collect_windows (
  kind     text not null check (kind in ('docs', 'receipts')),
  month    date not null check (extract(day from month) = 1),
  ok_at    timestamptz not null,
  primary key (kind, month)
);
create table if not exists public.collect_docs (
  doc_type      integer not null,
  doc_number    integer not null,
  customer_id   integer not null,
  customer_name text,
  doc_date      date not null,
  amount        numeric(14,2) not null,  -- with VAT, as Rivhit has it
  is_cancelled  boolean not null,
  seen_at       timestamptz not null default now(),
  lines_at      timestamptz,             -- null = its lines were not read yet
  lines_tries   integer not null default 0,
  lines_tried   timestamptz,
  lines_error   text,
  primary key (doc_type, doc_number)
);
create index if not exists collect_docs_customer_idx on public.collect_docs (customer_id, doc_date desc);
create index if not exists collect_docs_date_idx on public.collect_docs (doc_date);
create index if not exists collect_docs_wait_idx on public.collect_docs (doc_date desc) where lines_at is null;
create table if not exists public.collect_lines (
  doc_type   integer not null,
  doc_number integer not null,
  line       integer not null,
  item_id    integer not null,          -- 0 = free text
  sku        text,
  name       text,
  quantity   numeric(14,3) not null,
  price      numeric(14,2) not null,    -- one unit, with VAT and after every discount
  total      numeric(14,2) not null,
  primary key (doc_type, doc_number, line),
  foreign key (doc_type, doc_number) references public.collect_docs on delete cascade
);
create index if not exists collect_lines_item_idx on public.collect_lines (item_id);
create table if not exists public.collect_receipts (
  receipt_type   integer not null,
  receipt_number integer not null,
  customer_id    integer not null,
  customer_name  text,
  receipt_date   date not null,
  amount         numeric(14,2) not null,
  is_cancelled   boolean not null,
  primary key (receipt_type, receipt_number)
);
create index if not exists collect_receipts_customer_idx on public.collect_receipts (customer_id, receipt_date desc);
-- Rivhit's profit and loss report of a year, account by account, as it stands there.
create table if not exists public.collect_pnl (
  year int not null, account_id integer not null, account_name text, pnl_code integer not null, pnl_name text, balance numeric(16,2) not null,
  primary key (year, pnl_code, account_id)
);
create table if not exists public.collect_probe (
  id      bigint generated always as identity primary key,
  at      timestamptz not null default now(),
  method  text not null,
  outcome text not null,
  fields  jsonb not null default '{}'   -- names and types, never a value
);

do $$
declare t text;
begin
  foreach t in array array['settings', 'state', 'types', 'open', 'balances', 'windows', 'docs', 'lines', 'receipts', 'pnl', 'probe'] loop
    execute format('alter table public.collect_%I enable row level security', t);
    execute format('revoke all on public.collect_%I from public, anon, authenticated', t);
  end loop;
end $$;

-- ================================================================ for the function collect-sync only ==
create or replace function public._collect_today() returns date language sql stable set search_path to 'public' as $$ select (now() at time zone 'Asia/Jerusalem')::date $$;

/** Every month that is read, newest first. The books of the site begin with 2025, as for the quotes. */
create or replace function public._collect_months() returns setof date language sql stable set search_path to 'public' as $$
  select m::date from generate_series(timestamp '2025-01-01', date_trunc('month', public._collect_today()::timestamp), interval '1 month') m order by m desc
$$;

/** Invoices whose lines are missing, newest first. One that failed waits an hour, after five tries a day. */
create or replace function public.collect_docs_wait(p_limit integer) returns table (doc_type integer, doc_number integer, amount numeric)
language sql stable security definer set search_path to 'public' as $$
  select d.doc_type, d.doc_number, d.amount from public.collect_docs d
  where d.lines_at is null and (d.lines_tried is null or d.lines_tried < now() - case when d.lines_tries < 5 then interval '1 hour' else interval '1 day' end)
  order by d.doc_date desc, d.doc_type, d.doc_number desc limit least(greatest(p_limit, 0), 500)
$$;

/** What has to be read now. p_person: a manager pressed the button, so an answer older than a minute is old. */
create or replace function public.collect_work(p_person boolean default false) returns jsonb
language sql stable security definer set search_path to 'public' as $$
  with s as (select part, ok_at from public.collect_state),
  age as (select case when p_person then interval '1 minute' else interval '1 hour' end as short),
  m as (select x as month, x >= (date_trunc('month', public._collect_today()::timestamp) - interval '1 month')::date as fresh from public._collect_months() x),
  due as (
    select k.kind, m.month from m cross join (values ('docs'), ('receipts')) k(kind) left join public.collect_windows w on w.kind = k.kind and w.month = m.month
    where w.ok_at is null or w.ok_at < now() - case when m.fresh then (select short from age) else interval '7 days' end)
  select jsonb_build_object(
    'enabled', (select enabled from public.collect_settings),
    'types', (select ok_at is null or ok_at < now() - interval '1 day' from s where part = 'types'),
    'debts', (select ok_at is null or ok_at < now() - (select short from age) from s where part = 'debts'),
    'balances', (select ok_at is null or ok_at < now() - (select short from age) from s where part = 'balances'),
    'pnl', (select ok_at is null or ok_at < now() - interval '1 day' from s where part = 'pnl'),
    'year', extract(year from public._collect_today())::int,
    'docs', coalesce((select jsonb_agg(month order by month desc) from due where kind = 'docs'), '[]'),
    'receipts', coalesce((select jsonb_agg(month order by month desc) from due where kind = 'receipts'), '[]'),
    'lines', (select count(*) from public.collect_docs_wait(1)),
    'known', coalesce((select jsonb_agg(jsonb_build_object('type', doc_type, 'role', role) order by doc_type) from public.collect_types), '[]'))
$$;

/** One run at a time. false = another one is at work. */
create or replace function public.collect_begin(p_token uuid) returns boolean
language plpgsql security definer set search_path to 'public' as $$
begin
  update public.collect_settings set run_token = p_token, run_until = now() + interval '170 seconds' where run_until is null or run_until <= now();
  return found;
end $$;
create or replace function public.collect_end(p_token uuid) returns void
language sql security definer set search_path to 'public' as $$ update public.collect_settings set run_token = null, run_until = null where run_token = p_token $$;

create or replace function public.collect_fail(p_part text, p_code text) returns void
language sql security definer set search_path to 'public' as $$ update public.collect_state set tried_at = now(), error = left(p_code, 80) where part = p_part $$;
create or replace function public._collect_ok(p_part text) returns void
language sql set search_path to 'public' as $$ update public.collect_state set tried_at = now(), ok_at = now(), error = null, held = null where part = p_part $$;

create or replace function public.collect_store_types(p_rows jsonb) returns text
language plpgsql security definer set search_path to 'public' as $$
begin
  if not exists (select 1 from jsonb_array_elements(p_rows)) then return 'EMPTY'; end if;
  insert into public.collect_types (doc_type, name, role)
    select (r->>'type')::int, r->>'name', case when not (r->>'accounting')::boolean then 'other' when r->>'name' like '%זיכוי%' then 'credit' else 'sale' end
    from jsonb_array_elements(p_rows) r
  on conflict (doc_type) do update set name = excluded.name, role = excluded.role;
  perform public._collect_ok('types');
  return 'ok';
end $$;

/** A type that nobody knows: read the list of types again before the next try. */
create or replace function public._collect_unknown_type(p_part text) returns text
language plpgsql set search_path to 'public' as $$
begin
  update public.collect_state set ok_at = null where part = 'types';
  perform public.collect_fail(p_part, 'UNKNOWN_TYPE');
  return 'UNKNOWN_TYPE';
end $$;

/** All open documents, in the place of those before. p_accept: a manager has seen what was held and says it is right. */
create or replace function public.collect_store_open(p_rows jsonb, p_accept boolean default false) returns text
language plpgsql security definer set search_path to 'public' as $$
declare
  n integer; v_sum numeric; b_n integer; b_sum numeric; v_held jsonb;
begin
  drop table if exists pg_temp.collect_new;
  create temp table collect_new on commit drop as
    select (r->>'type')::int as doc_type, (r->>'number')::int as doc_number, (r->>'receipt')::boolean as is_receipt, (r->>'customer')::int as customer_id, r->>'name' as customer_name,
      (r->>'issued')::date as issue_date, (r->>'due')::date as due_date, (r->>'total')::numeric as total, (r->>'paid')::numeric as paid, (r->>'balance')::numeric as balance, t.role
    from jsonb_array_elements(p_rows) r left join public.collect_types t on t.doc_type = (r->>'type')::int;
  if exists (select 1 from collect_new x where x.role is null and not x.is_receipt) then return public._collect_unknown_type('debts'); end if;
  delete from collect_new x where x.role = 'other' and not x.is_receipt;
  -- A credit takes away, whichever sign Rivhit writes it with.
  update collect_new x set balance = -abs(x.balance) where x.is_receipt or x.role = 'credit';
  select count(*), coalesce(sum(x.balance), 0) into n, v_sum from collect_new x;
  select count(*), coalesce(sum(o.balance), 0) into b_n, b_sum from public.collect_open o;
  if n = 0 or (b_n >= 10 and (n * 2 < b_n or v_sum * 2 < b_sum)) then
    select s.held into v_held from public.collect_state s where s.part = 'debts';
    -- He says yes to the numbers that he saw, not to whatever came since.
    if not p_accept or v_held is null or abs((v_held->>'sum')::numeric - v_sum) > 0.1 * abs((v_held->>'sum')::numeric) or abs((v_held->>'count')::int - n) > 0.1 * (v_held->>'count')::int then
      update public.collect_state set tried_at = now(), error = 'HELD', held = jsonb_build_object('count', n, 'sum', v_sum, 'before_count', b_n, 'before_sum', b_sum, 'at', now()) where part = 'debts';
      return 'HELD';
    end if;
  end if;
  delete from public.collect_open where true;
  insert into public.collect_open (doc_type, doc_number, is_receipt, customer_id, customer_name, issue_date, due_date, total, paid, balance)
    select x.doc_type, x.doc_number, x.is_receipt, x.customer_id, x.customer_name, x.issue_date, x.due_date, x.total, x.paid, x.balance from collect_new x;
  perform public._collect_ok('debts');
  return 'ok';
end $$;

create or replace function public.collect_store_balances(p_rows jsonb) returns text
language plpgsql security definer set search_path to 'public' as $$
declare n integer := jsonb_array_length(p_rows);
begin
  if n = 0 or n * 2 < (select count(*) from public.collect_balances) then perform public.collect_fail('balances', 'SHRANK'); return 'SHRANK'; end if;
  delete from public.collect_balances where true;
  insert into public.collect_balances (customer_id, balance, kind) select (r->>'customer')::int, (r->>'balance')::numeric, (r->>'kind')::int from jsonb_array_elements(p_rows) r;
  perform public._collect_ok('balances');
  return 'ok';
end $$;

/** The documents of one month. Added and corrected, never deleted. */
create or replace function public.collect_store_docs(p_month date, p_rows jsonb) returns text
language plpgsql security definer set search_path to 'public' as $$
begin
  if exists (select 1 from jsonb_array_elements(p_rows) r left join public.collect_types t on t.doc_type = (r->>'type')::int where t.doc_type is null) then return public._collect_unknown_type('docs'); end if;
  if jsonb_array_length(p_rows) = 0 and exists (select 1 from public.collect_docs d where d.doc_date >= p_month and d.doc_date < p_month + interval '1 month') then
    perform public.collect_fail('docs', 'SHRANK'); return 'SHRANK';
  end if;
  insert into public.collect_docs as d (doc_type, doc_number, customer_id, customer_name, doc_date, amount, is_cancelled)
    select (r->>'type')::int, (r->>'number')::int, (r->>'customer')::int, r->>'name', (r->>'date')::date, (r->>'amount')::numeric, (r->>'cancelled')::boolean
    from jsonb_array_elements(p_rows) r join public.collect_types t on t.doc_type = (r->>'type')::int and t.role <> 'other'
  on conflict (doc_type, doc_number) do update set
    customer_id = excluded.customer_id, customer_name = excluded.customer_name, doc_date = excluded.doc_date, is_cancelled = excluded.is_cancelled, amount = excluded.amount, seen_at = now(),
    -- Another sum: the lines that we have are not its lines any more. They stay until the new ones are here.
    lines_at = case when d.amount = excluded.amount then d.lines_at end, lines_tries = case when d.amount = excluded.amount then d.lines_tries else 0 end,
    lines_tried = case when d.amount = excluded.amount then d.lines_tried end;
  insert into public.collect_windows (kind, month, ok_at) values ('docs', p_month, now()) on conflict (kind, month) do update set ok_at = now();
  -- "As of" is the time of the newest month: an old one that was read again says nothing about today.
  if p_month = (select max(m) from public._collect_months() m) then perform public._collect_ok('docs'); end if;
  return 'ok';
end $$;

create or replace function public.collect_store_receipts(p_month date, p_rows jsonb) returns text
language plpgsql security definer set search_path to 'public' as $$
begin
  if jsonb_array_length(p_rows) = 0 and exists (select 1 from public.collect_receipts d where d.receipt_date >= p_month and d.receipt_date < p_month + interval '1 month') then
    perform public.collect_fail('receipts', 'SHRANK'); return 'SHRANK';
  end if;
  insert into public.collect_receipts (receipt_type, receipt_number, customer_id, customer_name, receipt_date, amount, is_cancelled)
    select (r->>'type')::int, (r->>'number')::int, (r->>'customer')::int, r->>'name', (r->>'date')::date, (r->>'amount')::numeric, (r->>'cancelled')::boolean from jsonb_array_elements(p_rows) r
  on conflict (receipt_type, receipt_number) do update set
    customer_id = excluded.customer_id, customer_name = excluded.customer_name, receipt_date = excluded.receipt_date, amount = excluded.amount, is_cancelled = excluded.is_cancelled;
  insert into public.collect_windows (kind, month, ok_at) values ('receipts', p_month, now()) on conflict (kind, month) do update set ok_at = now();
  if p_month = (select max(m) from public._collect_months() m) then perform public._collect_ok('receipts'); end if;
  return 'ok';
end $$;

/** The lines of one invoice; an error code instead of them = it is asked again later, and what was here stays. */
create or replace function public.collect_store_lines(p_type integer, p_number integer, p_rows jsonb, p_error text default null) returns text
language plpgsql security definer set search_path to 'public' as $$
begin
  if p_error is not null or coalesce(jsonb_array_length(p_rows), 0) = 0 then
    update public.collect_docs set lines_tries = lines_tries + 1, lines_tried = now(), lines_error = left(coalesce(p_error, 'EMPTY'), 80) where doc_type = p_type and doc_number = p_number;
    perform public.collect_fail('lines', coalesce(p_error, 'EMPTY'));
    return 'failed';
  end if;
  delete from public.collect_lines where doc_type = p_type and doc_number = p_number;
  insert into public.collect_lines (doc_type, doc_number, line, item_id, sku, name, quantity, price, total)
    select p_type, p_number, (r->>'line')::int, (r->>'item')::int, r->>'sku', r->>'name', (r->>'quantity')::numeric, (r->>'price')::numeric, (r->>'total')::numeric from jsonb_array_elements(p_rows) r;
  update public.collect_docs set lines_at = now(), lines_error = null where doc_type = p_type and doc_number = p_number;
  perform public._collect_ok('lines');
  return 'ok';
end $$;

create or replace function public.collect_store_pnl(p_year integer, p_rows jsonb) returns text
language plpgsql security definer set search_path to 'public' as $$
begin
  if jsonb_array_length(p_rows) = 0 then perform public.collect_fail('pnl', 'EMPTY'); return 'EMPTY'; end if;
  delete from public.collect_pnl where year = p_year;
  insert into public.collect_pnl (year, account_id, account_name, pnl_code, pnl_name, balance)
    select p_year, (r->>'account')::int, r->>'name', (r->>'code')::int, r->>'group', (r->>'balance')::numeric from jsonb_array_elements(p_rows) r;
  perform public._collect_ok('pnl');
  return 'ok';
end $$;

create or replace function public.collect_save_probe(p_method text, p_outcome text, p_fields jsonb) returns void
language sql security definer set search_path to 'public' as $$ insert into public.collect_probe (method, outcome, fields) values (p_method, left(p_outcome, 80), coalesce(p_fields, '{}')) $$;

-- ================================================================================= for managers ==
/** Under every answer: from when the numbers are, and what is still missing. */
create or replace function public._collect_state() returns jsonb
language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object(
    'enabled', c.enabled, 'checked', c.checked_at is not null, 'running', coalesce(c.run_until > now(), false),
    'months', (select count(*) from public._collect_months()),
    'months_read', (select count(*) from public.collect_windows w where w.kind = 'docs'),
    'lines_left', (select count(*) from public.collect_docs d where d.lines_at is null),
    'parts', (select jsonb_object_agg(s.part, jsonb_build_object('ok_at', s.ok_at, 'tried_at', s.tried_at, 'error', s.error, 'held', s.held)) from public.collect_state s))
  from public.collect_settings c
$$;

/** What one document adds to the sales: a credit takes away. A cancelled invoice stays in, because the document that cancels it is in too, with a minus. */
create or replace function public._collect_signed(p_role text, p_amount numeric) returns numeric
language sql immutable set search_path to 'public' as $$ select case when p_role = 'credit' then -abs(p_amount) else p_amount end $$;

/** Everybody who owes, the highest debt first. customers = null as long as nothing was ever read: unknown is not 0. */
create or replace function public.collect_debts() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare v_today date := public._collect_today();
begin
  if not public.is_manager() then raise exception 'COLLECT_FORBIDDEN' using errcode = '42501'; end if;
  return (
    with st as (select public._collect_state() as j),
    -- What he has to his credit comes off the oldest invoices first: nobody is called late for a sum that is covered.
    inv as (
      select o.customer_id, o.due_date, sum(o.balance) over (partition by o.customer_id order by o.due_date nulls last, o.id) as upto, o.balance,
        coalesce((select -sum(c.balance) from public.collect_open c where c.customer_id = o.customer_id and c.balance < 0), 0) as credit
      from public.collect_open o where o.balance > 0),
    behind as (
      select customer_id, sum(least(balance, upto - credit)) as late, min(due_date) as late_since from inv where due_date < v_today and upto > credit group by customer_id),
    per as (
      select o.customer_id, max(o.customer_name) as name, sum(o.balance) as debt, count(*) filter (where o.balance > 0) as docs from public.collect_open o
      -- What we owe a supplier is no debt to us.
      where not exists (select 1 from public.collect_balances b where b.customer_id = o.customer_id and b.kind >= 20) group by o.customer_id),
    owes as (
      select p.customer_id, coalesce(nullif(btrim(k.name), ''), p.name, '') as name, coalesce(k.city, '') as city, coalesce(k.phone, '') as phone, p.debt, p.docs,
        coalesce(h.late, 0) as late, h.late_since, b.balance as card_balance
      from per p left join behind h on h.customer_id = p.customer_id left join public.customers k on k.rivhit_id = p.customer_id left join public.collect_balances b on b.customer_id = p.customer_id
      where p.debt > 0)
    select jsonb_build_object('state', st.j, 'today', v_today,
      'total', case when st.j->'parts'->'debts'->>'ok_at' is not null then coalesce((select sum(debt) from owes), 0) end,
      'late', case when st.j->'parts'->'debts'->>'ok_at' is not null then coalesce((select sum(late) from owes), 0) end,
      'in_credit', case when st.j->'parts'->'debts'->>'ok_at' is not null then (select jsonb_build_object('count', count(*), 'sum', coalesce(-sum(debt), 0)) from per where debt < 0) end,
      'customers', case when st.j->'parts'->'debts'->>'ok_at' is not null then coalesce((select jsonb_agg(to_jsonb(owes) || jsonb_build_object('late_days', v_today - owes.late_since) order by debt desc, name, customer_id) from owes), '[]') end)
    from st);
end $$;

/** The open documents of one customer, the oldest due date first. */
create or replace function public._collect_open_of(p_customer integer) returns jsonb
language sql stable security definer set search_path to 'public' as $$
  select coalesce(jsonb_agg(jsonb_build_object('type', o.doc_type, 'type_name', case when o.is_receipt then 'תשלום שלא שויך לחשבונית' else t.name end, 'number', o.doc_number, 'issued', o.issue_date, 'due', o.due_date,
    'total', o.total, 'paid', o.paid, 'balance', o.balance, 'late_days', case when o.balance > 0 and o.due_date < public._collect_today() then public._collect_today() - o.due_date end)
    order by o.due_date nulls last, o.issue_date, o.id), '[]')
  from public.collect_open o left join public.collect_types t on t.doc_type = o.doc_type where o.customer_id = p_customer
$$;
create or replace function public.collect_open_docs(p_customer integer) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not public.is_manager() then raise exception 'COLLECT_FORBIDDEN' using errcode = '42501'; end if;
  return public._collect_open_of(p_customer);
end $$;

/** One customer: debt, purchases, what every product cost him last. null = no such customer. */
create or replace function public.collect_customer(p_customer integer) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare v_state jsonb; v_card jsonb;
begin
  if not public.is_manager() then raise exception 'COLLECT_FORBIDDEN' using errcode = '42501'; end if;
  select jsonb_build_object('id', p_customer, 'name', coalesce(k.name, ''), 'city', coalesce(k.city, ''), 'phone', coalesce(k.phone, ''), 'active', k.is_active) into v_card from public.customers k where k.rivhit_id = p_customer;
  if v_card is null then
    -- In Rivhit's documents, and not (yet) in our list of cards.
    select jsonb_build_object('id', p_customer, 'name', x.name, 'city', '', 'phone', '', 'active', false) into v_card from (
      select customer_name as name from public.collect_open where customer_id = p_customer union all select customer_name from public.collect_docs where customer_id = p_customer limit 1) x;
    if v_card is null then return null; end if;
  end if;
  v_state := public._collect_state();
  return (
    with doc as (
      select d.*, t.name as type_name, t.role, public._collect_signed(t.role, d.amount) as signed from public.collect_docs d join public.collect_types t on t.doc_type = d.doc_type where d.customer_id = p_customer),
    bought as (select * from doc where role = 'sale' and not is_cancelled and amount > 0),
    line as (
      select l.item_id, l.name, l.sku, l.price, l.quantity, l.total, b.doc_date, b.doc_type, b.doc_number, l.line,
        row_number() over (partition by l.item_id order by b.doc_date desc, b.doc_number desc, l.line desc) as nr,
        sum(l.quantity) over (partition by l.item_id) as units, count(*) over (partition by l.item_id) as times
      from bought b join public.collect_lines l on l.doc_type = b.doc_type and l.doc_number = b.doc_number where l.item_id > 0 and l.quantity > 0)
    select jsonb_build_object('state', v_state, 'card', v_card, 'today', public._collect_today(),
      'debt', case when v_state->'parts'->'debts'->>'ok_at' is not null then (select coalesce(sum(o.balance), 0) from public.collect_open o where o.customer_id = p_customer) end,
      'card_balance', (select b.balance from public.collect_balances b where b.customer_id = p_customer),
      'open', case when v_state->'parts'->'debts'->>'ok_at' is not null then public._collect_open_of(p_customer) end,
      'purchases', coalesce((select jsonb_agg(jsonb_build_object('type', x.doc_type, 'type_name', x.type_name, 'number', x.doc_number, 'date', x.doc_date, 'amount', x.signed, 'cancelled', x.is_cancelled,
          'lines', case when x.lines_at is not null then (select count(*) from public.collect_lines l where l.doc_type = x.doc_type and l.doc_number = x.doc_number) end) order by x.doc_date desc, x.doc_number desc)
        from (select * from doc order by doc_date desc, doc_number desc limit 100) x), '[]'),
      'purchases_total', (select count(*) from doc),
      'year', (select coalesce(sum(signed), 0) from doc where doc_date > public._collect_today() - 365),
      'products', coalesce((select jsonb_agg(jsonb_build_object('item', l.item_id, 'name', l.name, 'sku', l.sku, 'price', l.price, 'quantity', l.quantity, 'date', l.doc_date, 'units', l.units, 'times', l.times,
          'picture_link', p.picture_link, 'rotation_override', p.rotation_override, 'on_site', coalesce(p.is_active, false)) order by l.doc_date desc, l.name, l.item_id)
        from (select * from line where nr = 1 order by doc_date desc, name limit 1000) l left join public.products p on p.rivhit_id = l.item_id), '[]'),
      'receipts', coalesce((select jsonb_agg(jsonb_build_object('number', r.receipt_number, 'date', r.receipt_date, 'amount', r.amount) order by r.receipt_date desc, r.receipt_number desc)
        from (select * from public.collect_receipts where customer_id = p_customer and not is_cancelled order by receipt_date desc, receipt_number desc limit 10) r), '[]'),
      -- Not an invoice yet: an order that waits for Rivhit, and the quotes that the site already knows. Never counted as bought.
      'quotes', coalesce((select jsonb_agg(to_jsonb(q) order by q.date desc, q.number desc nulls first) from (
          select * from (
            select null::int as number, (o.created_at at time zone 'Asia/Jerusalem')::date as date, o.total as amount from public.orders o where o.rivhit_customer_id = p_customer and o.rivhit_doc_id is null and o.status <> 'cancelled'
            union all select z.number, z.doc_date, z.amount from public.quotes z where z.customer_id = p_customer and not z.is_cancelled and z.is_reversal is not true and z.replaced_by is null) u
          order by u.date desc nulls last, u.number desc nulls first limit 10) q), '[]')));
end $$;

/** The lines of one purchase. null = not read yet. */
create or replace function public.collect_document(p_type integer, p_number integer) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not public.is_manager() then raise exception 'COLLECT_FORBIDDEN' using errcode = '42501'; end if;
  return (select jsonb_agg(jsonb_build_object('line', l.line, 'item', l.item_id, 'name', l.name, 'sku', l.sku, 'quantity', l.quantity, 'price', l.price, 'total', l.total) order by l.line)
    from public.collect_lines l where l.doc_type = p_type and l.doc_number = p_number);
end $$;

/** Sales between two days, by invoices. A month that was not read is said (amount = null), and never shown as 0. */
create or replace function public.collect_reports(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not public.is_manager() then raise exception 'COLLECT_FORBIDDEN' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'COLLECT_BAD_INPUT' using errcode = 'P0001'; end if;
  return (
    with doc as (
      select d.doc_type, d.doc_number, d.customer_id, d.customer_name, d.doc_date, t.role, d.lines_at, public._collect_signed(t.role, d.amount) as signed, (t.role = 'sale' and not d.is_cancelled and d.amount > 0)::int as sale
      from public.collect_docs d join public.collect_types t on t.doc_type = d.doc_type where d.doc_date between p_from and p_to),
    mon as (
      select m.month, w.ok_at is not null as read, (select count(*) from doc where date_trunc('month', doc.doc_date::timestamp)::date = m.month and doc.sale = 1) as docs,
        (select coalesce(sum(doc.signed), 0) from doc where date_trunc('month', doc.doc_date::timestamp)::date = m.month) as amount
      from (select x as month from public._collect_months() x where x between date_trunc('month', p_from::timestamp)::date and p_to) m left join public.collect_windows w on w.kind = 'docs' and w.month = m.month),
    cust as (select customer_id, max(customer_name) as name, sum(signed) as amount, sum(sale) as docs from doc group by customer_id having sum(signed) > 0 order by 3 desc, 1 limit 20),
    prod as (
      select l.item_id, max(l.name) as name, sum(public._collect_signed(d.role, l.quantity)) as units, sum(public._collect_signed(d.role, l.total)) as amount, count(distinct d.customer_id) as customers
      from doc d join public.collect_lines l on l.doc_type = d.doc_type and l.doc_number = d.doc_number where l.item_id > 0 group by l.item_id having sum(public._collect_signed(d.role, l.total)) > 0 order by 4 desc, 1 limit 20)
    select jsonb_build_object('state', public._collect_state(), 'today', public._collect_today(),
      'months', coalesce((select jsonb_agg(jsonb_build_object('month', month, 'amount', case when read then amount end, 'docs', case when read then docs end) order by month) from mon), '[]'),
      'total', case when exists (select 1 from mon where read) then (select sum(amount) from mon where read) end,
      'missing_lines', (select count(*) from doc where lines_at is null),
      'customers', coalesce((select jsonb_agg(jsonb_build_object('id', c.customer_id, 'name', coalesce(nullif(btrim(k.name), ''), c.name, ''), 'amount', c.amount, 'docs', c.docs) order by c.amount desc, c.customer_id) from cust c left join public.customers k on k.rivhit_id = c.customer_id), '[]'),
      'products', coalesce((select jsonb_agg(jsonb_build_object('item', p.item_id, 'name', coalesce(nullif(btrim(x.name), ''), p.name, ''), 'units', p.units, 'amount', p.amount, 'customers', p.customers, 'picture_link', x.picture_link, 'rotation_override', x.rotation_override)
          order by p.amount desc, p.item_id) from prod p left join public.products x on x.rivhit_id = p.item_id), '[]'),
      -- Rivhit's own groups and numbers. Which sign means income is not documented, so nothing is worked out from them.
      'pnl', (select jsonb_agg(y order by y->>'year' desc) from (
          select jsonb_build_object('year', g.year, 'groups', jsonb_agg(jsonb_build_object('code', g.pnl_code, 'name', g.pnl_name, 'balance', g.balance) order by g.pnl_code)) as y
          from (select year, pnl_code, max(pnl_name) as pnl_name, sum(balance) as balance from public.collect_pnl group by year, pnl_code) g group by g.year) z)));
end $$;

-- Every 5 minutes, and only when something is due. Address and gateway key: those of quotes_cron_tick().
do $do$
declare
  v_def text := pg_get_functiondef('public.quotes_cron_tick(text)'::regprocedure);
  v_url text := substring(v_def from '''(https?://[^'']+/functions/v1/)quotes''');
  v_key text := substring(v_def from '''(Bearer [^'']+)''');
begin
  if v_url is null or v_key is null then raise exception 'quotes_cron_tick has no address or no key'; end if;
  execute format($f$
/** p_mode: "run" by the job; "probe" by hand, on the first day (docs/collect/RUNBOOK.md). */
create or replace function public.collect_cron_tick(p_mode text default 'run') returns integer
language plpgsql security definer set search_path to 'public' as $function$
declare w jsonb;
begin
  if p_mode not in ('run', 'probe') then raise exception 'COLLECT_BAD_INPUT'; end if;
  if p_mode = 'run' then
    w := public.collect_work();
    if not (w->>'enabled')::boolean or not ((w->>'types')::boolean or (w->>'debts')::boolean or (w->>'balances')::boolean or (w->>'pnl')::boolean
      or w->'docs' <> '[]' or w->'receipts' <> '[]' or (w->>'lines')::int > 0) then return 0; end if;
  end if;
  perform net.http_post(
    url := %L,
    body := jsonb_build_object('mode', p_mode),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', %L, 'x-inventory-cron', public._get_inventory_cron_secret()),
    timeout_milliseconds := 150000);
  return 1;
end;
$function$
$f$, v_url || 'collect-sync', v_key);
end $do$;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname ~ '^_?collect_' loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig);
  end loop;
end $$;
grant execute on function public.collect_debts(), public.collect_open_docs(integer), public.collect_customer(integer), public.collect_document(integer, integer), public.collect_reports(date, date) to authenticated;
grant execute on function public.collect_work(boolean), public.collect_docs_wait(integer), public.collect_begin(uuid), public.collect_end(uuid), public.collect_fail(text, text),
  public.collect_store_types(jsonb), public.collect_store_open(jsonb, boolean), public.collect_store_balances(jsonb), public.collect_store_docs(date, jsonb), public.collect_store_receipts(date, jsonb),
  public.collect_store_lines(integer, integer, jsonb, text), public.collect_store_pnl(integer, jsonb), public.collect_save_probe(text, text, jsonb) to service_role;

-- The job is made by hand, after the function is up and "probe" was read (docs/collect/RUNBOOK.md):
--   select cron.schedule('collect-5m', '*/5 * * * *', 'select public.collect_cron_tick()');
