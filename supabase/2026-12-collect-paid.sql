-- What a customer bought, what of it he paid and what is left (landing/app/admin/customer, /admin/collect). After 2026-12-collect.sql;
-- additive, can be run again. It reads only what is here already, and asks Rivhit for nothing.

/**
 * All invoices of a customer since the first month that we read, less his credits. An invoice from before that is still open is in it
 * too, or "bought = paid + left" would not hold. No row as long as a month is missing or the debts were never read: half a sum
 * looks like a whole one. p_customer null = everybody.
 */
create or replace function public._collect_whole(p_customer integer) returns table (customer_id integer, bought numeric)
language sql stable security definer set search_path to 'public' as $$
  select x.customer_id, sum(x.amount) from (
    select d.customer_id, public._collect_signed(t.role, d.amount) as amount from public.collect_docs d join public.collect_types t on t.doc_type = d.doc_type
      where t.role in ('sale', 'credit') and (p_customer is null or d.customer_id = p_customer)
    union all
    select o.customer_id, o.total from public.collect_open o
      where not o.is_receipt and (p_customer is null or o.customer_id = p_customer)
        and not exists (select 1 from public.collect_docs d where d.doc_type = o.doc_type and d.doc_number = o.doc_number)) x
  where exists (select 1 from public.collect_state s where s.part = 'debts' and s.ok_at is not null)
    and not exists (select 1 from public._collect_months() m where not exists (select 1 from public.collect_windows w where w.kind = 'docs' and w.month = m and w.ok_at is not null))
  group by x.customer_id
$$;
revoke all on function public._collect_whole(integer) from public, anon, authenticated;

/** Everybody who owes, the highest debt first. customers = null as long as nothing was ever read: unknown is not 0. */
create or replace function public.collect_debts() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare v_today date := public._collect_today();
begin
  if not public.is_manager() then raise exception 'COLLECT_FORBIDDEN' using errcode = '42501'; end if;
  return (
    with st as (select public._collect_state() as j),
    whole as (select * from public._collect_whole(null)),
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
        coalesce(h.late, 0) as late, h.late_since, b.balance as card_balance, w.bought, w.bought - p.debt as paid
      from per p left join behind h on h.customer_id = p.customer_id left join whole w on w.customer_id = p.customer_id left join public.customers k on k.rivhit_id = p.customer_id left join public.collect_balances b on b.customer_id = p.customer_id
      where p.debt > 0)
    select jsonb_build_object('state', st.j, 'today', v_today,
      'total', case when st.j->'parts'->'debts'->>'ok_at' is not null then coalesce((select sum(debt) from owes), 0) end,
      -- Of those who owe: all that they bought, and what of it is paid.
      'bought', (select sum(bought) from owes), 'paid', (select sum(paid) from owes),
      'late', case when st.j->'parts'->'debts'->>'ok_at' is not null then coalesce((select sum(late) from owes), 0) end,
      'in_credit', case when st.j->'parts'->'debts'->>'ok_at' is not null then (select jsonb_build_object('count', count(*), 'sum', coalesce(-sum(debt), 0)) from per where debt < 0) end,
      'customers', case when st.j->'parts'->'debts'->>'ok_at' is not null then coalesce((select jsonb_agg(to_jsonb(owes) || jsonb_build_object('late_days', v_today - owes.late_since) order by debt desc, name, customer_id) from owes), '[]') end)
    from st);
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
      'bought', (select w.bought from public._collect_whole(p_customer) w),
      'card_balance', (select b.balance from public.collect_balances b where b.customer_id = p_customer),
      'open', case when v_state->'parts'->'debts'->>'ok_at' is not null then public._collect_open_of(p_customer) end,
      'purchases', coalesce((select jsonb_agg(jsonb_build_object('type', x.doc_type, 'type_name', x.type_name, 'number', x.doc_number, 'date', x.doc_date, 'amount', x.signed, 'cancelled', x.is_cancelled,
          -- What is left to pay of this invoice: 0 = paid. null = unknown, or nothing to pay (a credit, a cancelled one).
          'left', case when x.role = 'sale' and x.amount > 0 and not x.is_cancelled and v_state->'parts'->'debts'->>'ok_at' is not null then
            coalesce((select sum(o.balance) from public.collect_open o where o.doc_type = x.doc_type and o.doc_number = x.doc_number and not o.is_receipt), 0) end,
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
