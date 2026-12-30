-- What a customer owes, from the balance of his card. After 2026-12-collect-paid.sql, in the place of its functions; additive, can be run
-- again. It reads only what is here already.
--
-- Seen on 30.12.2026, the first day that Rivhit answered: for more than half of the customers the card did not say the same as their open
-- invoices. They had paid, and nobody had written on which invoice, so invoices that are paid stay open in Rivhit's list for ever. The card
-- is right: for two of three customers it is, to the agora, all invoices less all receipts since 2025, and for the others the same with
-- what stood there before 2025.
--
-- And no invoice there has a due date of its own: it is always the day of the invoice, so all of them would be "late" the next day. So
-- they are called old instead, from 60 days on (_collect_old_days).
--
-- ROLLBACK: run 2026-12-collect-paid.sql again. The type "חשבונית קניות למלאי" then has to stay 'other' by hand (collect_types).

/** What we buy from a supplier is an invoice too, and no sale. */
create or replace function public.collect_store_types(p_rows jsonb) returns text
language plpgsql security definer set search_path to 'public' as $$
begin
  if not exists (select 1 from jsonb_array_elements(p_rows)) then return 'EMPTY'; end if;
  insert into public.collect_types (doc_type, name, role)
    select (r->>'type')::int, r->>'name', case when not (r->>'accounting')::boolean or r->>'name' like '%קניות%' then 'other' when r->>'name' like '%זיכוי%' then 'credit' else 'sale' end
    from jsonb_array_elements(p_rows) r
  on conflict (doc_type) do update set name = excluded.name, role = excluded.role;
  perform public._collect_ok('types');
  return 'ok';
end $$;
update public.collect_types set role = 'other' where name like '%קניות%' and role <> 'other';

create or replace function public._collect_old_days() returns integer language sql immutable set search_path to 'public' as $$ select 60 $$;

/**
 * One row for every customer (kind 1 and 2; 98 = marked as not active, `old`). debt = the balance of the card. bought and paid: since the
 * first month that we read, null as long as a month of it is missing. before = what was open before that month: debt = before + bought − paid.
 * exact = the open invoices say the same as the card. No row as long as the balances were never read.
 */
create or replace function public._collect_sums(p_customer integer) returns table (customer_id integer, old boolean, debt numeric, bought numeric, paid numeric, before numeric, exact boolean)
language sql stable security definer set search_path to 'public' as $$
  with whole as (
    select not exists (select 1 from public._collect_months() m cross join (values ('docs'), ('receipts')) k(kind)
      where not exists (select 1 from public.collect_windows w where w.kind = k.kind and w.month = m and w.ok_at is not null)) as yes),
  -- A cancelled invoice stays in: the credit that takes it away is in too.
  b as (select d.customer_id, sum(public._collect_signed(t.role, d.amount)) as s from public.collect_docs d join public.collect_types t on t.doc_type = d.doc_type
    where t.role in ('sale', 'credit') and (p_customer is null or d.customer_id = p_customer) group by 1),
  r as (select x.customer_id, sum(x.amount) as s from public.collect_receipts x where not x.is_cancelled and (p_customer is null or x.customer_id = p_customer) group by 1),
  o as (select x.customer_id, sum(x.balance) as s from public.collect_open x left join public.collect_types t on t.doc_type = x.doc_type
    where t.role is distinct from 'other' and (p_customer is null or x.customer_id = p_customer) group by 1)
  select c.customer_id, c.kind = 98, c.balance, case when whole.yes then coalesce(b.s, 0) end, case when whole.yes then coalesce(r.s, 0) end,
    case when whole.yes then c.balance - coalesce(b.s, 0) + coalesce(r.s, 0) end, abs(c.balance - coalesce(o.s, 0)) <= 1
  from public.collect_balances c cross join whole left join b on b.customer_id = c.customer_id left join r on r.customer_id = c.customer_id left join o on o.customer_id = c.customer_id
  where c.kind in (1, 2, 98) and (p_customer is null or c.customer_id = p_customer) and exists (select 1 from public.collect_state s where s.part = 'balances' and s.ok_at is not null)
$$;
revoke all on function public._collect_sums(integer) from public, anon, authenticated;

/**
 * What of the debt belongs to which invoice. Where Rivhit's open documents say the same as the card: those. Otherwise a payment covers the
 * oldest invoice first, so what is left belongs to the newest ones; what is older than our first month is one row without a number.
 * The rows of one customer add up to his debt. Nothing for a customer who has a credit that is on no document.
 */
create or replace function public._collect_left(p_customer integer) returns table (customer_id integer, doc_type integer, doc_number integer, is_receipt boolean, issue_date date, due_date date, total numeric, paid numeric, balance numeric)
language sql stable security definer set search_path to 'public' as $$
  with s as (select * from public._collect_sums(p_customer)),
  inv as (
    select d.customer_id, d.doc_type, d.doc_number, d.doc_date, d.amount, s.debt,
      coalesce(sum(d.amount) over (partition by d.customer_id order by d.doc_date desc, d.doc_number desc, d.doc_type rows between unbounded preceding and 1 preceding), 0) as newer
    from s join public.collect_docs d on d.customer_id = s.customer_id join public.collect_types t on t.doc_type = d.doc_type and t.role = 'sale'
    where not s.exact and s.debt > 0 and not d.is_cancelled and d.amount > 0),
  cut as (select i.*, least(i.amount, i.debt - i.newer) as rest from inv i where i.debt > i.newer)
  select o.customer_id, o.doc_type, o.doc_number, o.is_receipt, o.issue_date, case when o.due_date > o.issue_date then o.due_date end, o.total, o.paid, o.balance
    from s join public.collect_open o on o.customer_id = s.customer_id left join public.collect_types t on t.doc_type = o.doc_type where s.exact and t.role is distinct from 'other'
  union all
  select c.customer_id, c.doc_type, c.doc_number, false, c.doc_date, (select max(o.due_date) from public.collect_open o where o.doc_type = c.doc_type and o.doc_number = c.doc_number and o.due_date > o.issue_date), c.amount, c.amount - c.rest, c.rest from cut c
  union all
  select s.customer_id, null, null, false, (select min(m) from public._collect_months() m) - 1, null, x.rest, 0, x.rest
    from s cross join lateral (select s.debt - coalesce((select sum(c.rest) from cut c where c.customer_id = s.customer_id), 0) as rest) x where not s.exact and s.debt > 0 and x.rest > 0.01
$$;
revoke all on function public._collect_left(integer) from public, anon, authenticated;

/** What is left to pay of one customer, the oldest first. late_days: how long it has been open, once that is long. */
create or replace function public._collect_open_of(p_customer integer) returns jsonb
language sql stable security definer set search_path to 'public' as $$
  select coalesce(jsonb_agg(jsonb_build_object('type', o.doc_type, 'type_name', case when o.doc_number is null then 'חוב מלפני ינואר 2025' when o.is_receipt then 'תשלום שלא שויך לחשבונית' else t.name end, 'number', o.doc_number, 'issued', case when o.doc_number is not null then o.issue_date end,
    'due', o.due_date, 'total', o.total, 'paid', o.paid, 'balance', o.balance,
    'late_days', case when o.balance > 0 and o.issue_date < public._collect_today() - public._collect_old_days() then public._collect_today() - o.issue_date end) order by o.issue_date nulls last, o.doc_number), '[]')
  from public._collect_left(p_customer) o left join public.collect_types t on t.doc_type = o.doc_type
$$;

/** Everybody who owes, the highest debt first. customers = null as long as nothing was ever read: unknown is not 0. */
create or replace function public.collect_debts() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare v_today date := public._collect_today();
begin
  if not public.is_manager() then raise exception 'COLLECT_FORBIDDEN' using errcode = '42501'; end if;
  return (
    with st as (select public._collect_state() as j), known as (select st.j->'parts'->'balances'->>'ok_at' is not null as yes from st),
    sums as (select * from public._collect_sums(null)),
    rest as (select * from public._collect_left(null)),
    -- What he has to his credit comes off the oldest invoices first: nobody is called about a sum that is covered.
    inv as (
      select o.customer_id, o.issue_date, o.balance, sum(o.balance) over (partition by o.customer_id order by o.issue_date nulls last, o.doc_number, o.doc_type) as upto,
        coalesce((select -sum(c.balance) from rest c where c.customer_id = o.customer_id and c.balance < 0), 0) as credit
      from rest o where o.balance > 0),
    behind as (
      select customer_id, sum(least(balance, upto - credit)) as late, min(issue_date) as late_since from inv where issue_date < v_today - public._collect_old_days() and upto > credit group by customer_id),
    owes as (
      select s.customer_id, coalesce(nullif(btrim(k.name), ''), 'לקוח ' || s.customer_id) as name, coalesce(k.city, '') as city, coalesce(k.phone, '') as phone, s.debt,
        (select count(*) from rest o where o.customer_id = s.customer_id and o.balance > 0) as docs, least(coalesce(h.late, 0), s.debt) as late, h.late_since, s.debt as card_balance, s.bought, s.paid, s.before
      from sums s left join behind h on h.customer_id = s.customer_id left join public.customers k on k.rivhit_id = s.customer_id where s.debt > 0 and not s.old)
    select jsonb_build_object('state', st.j, 'today', v_today,
      'total', case when known.yes then coalesce((select sum(debt) from owes), 0) end,
      'bought', (select sum(bought) from owes), 'paid', (select sum(paid) from owes), 'before', (select sum(before) from owes),
      'late', case when known.yes then coalesce((select sum(late) from owes), 0) end,
      'in_credit', case when known.yes then (select jsonb_build_object('count', count(*), 'sum', coalesce(-sum(debt), 0)) from sums where debt < 0 and not old) end,
      -- Cards that somebody marked as not active in Rivhit: said, and not in the sum.
      'old', case when known.yes then (select jsonb_build_object('count', count(*), 'sum', coalesce(sum(debt), 0)) from sums where debt > 0 and old) end,
      'customers', case when known.yes then coalesce((select jsonb_agg(to_jsonb(owes) || jsonb_build_object('late_days', v_today - owes.late_since) order by debt desc, name, customer_id) from owes), '[]') end)
    from st, known);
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
    with sums as (select * from public._collect_sums(p_customer)),
    owed as (select * from public._collect_left(p_customer)),
    doc as (
      select d.*, t.name as type_name, t.role, public._collect_signed(t.role, d.amount) as signed from public.collect_docs d join public.collect_types t on t.doc_type = d.doc_type where d.customer_id = p_customer),
    bought as (select * from doc where role = 'sale' and not is_cancelled and amount > 0),
    line as (
      select l.item_id, l.name, l.sku, l.price, l.quantity, l.total, b.doc_date, b.doc_type, b.doc_number, l.line,
        row_number() over (partition by l.item_id order by b.doc_date desc, b.doc_number desc, l.line desc) as nr,
        sum(l.quantity) over (partition by l.item_id) as units, count(*) over (partition by l.item_id) as times
      from bought b join public.collect_lines l on l.doc_type = b.doc_type and l.doc_number = b.doc_number where l.item_id > 0 and l.quantity > 0)
    select jsonb_build_object('state', v_state, 'card', v_card, 'today', public._collect_today(),
      'debt', (select s.debt from sums s),
      'bought', (select s.bought from sums s), 'paid', (select s.paid from sums s), 'before', (select s.before from sums s), 'exact', (select s.exact from sums s),
      'card_balance', (select b.balance from public.collect_balances b where b.customer_id = p_customer),
      'open', case when (select s.debt from sums s) is not null then public._collect_open_of(p_customer) end,
      'purchases', coalesce((select jsonb_agg(jsonb_build_object('type', x.doc_type, 'type_name', x.type_name, 'number', x.doc_number, 'date', x.doc_date, 'amount', x.signed, 'cancelled', x.is_cancelled,
          -- What is left to pay of this invoice: 0 = paid. null = unknown, or nothing to pay (a credit, a cancelled one).
          'left', case when x.role = 'sale' and x.amount > 0 and not x.is_cancelled and (select s.debt from sums s) is not null then
            coalesce((select sum(o.balance) from owed o where o.doc_type = x.doc_type and o.doc_number = x.doc_number), 0) end,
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
          order by u.date desc nulls last, u.number desc nulls first limit 60) q), '[]')));
end $$;
