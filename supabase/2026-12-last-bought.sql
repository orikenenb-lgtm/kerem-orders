-- What a customer bought of a product before: when, how many and at what price (landing/lib/lastBought.ts), on every product while
-- a manager writes his order. Only reads. After 2026-12-collect.sql and 2026-12-orders-for-customers.sql; can be run again.
--
-- A purchase is an invoice. An order on the site and a quote are shown too, under their own name, but only those that are newer than
-- his last invoice with this product: an older one has become that invoice, and would stand there twice.
--
-- ROLLBACK: drop function public.bought_before(integer), public.bought_by(uuid), public._bought(integer, integer);

create or replace function public._bought(p_customer integer, p_item integer)
returns table (customer_id integer, item_id integer, kind text, number integer, day date, quantity numeric, price numeric)
language sql stable security definer set search_path to 'public' as $$
  with invoice as (
    select d.customer_id, l.item_id, 'invoice'::text as kind, d.doc_number as number, d.doc_date as day, l.quantity, l.price
    from public.collect_docs d join public.collect_types t on t.doc_type = d.doc_type and t.role = 'sale'
      join public.collect_lines l on l.doc_type = d.doc_type and l.doc_number = d.doc_number
    where not d.is_cancelled and d.amount > 0 and l.item_id > 0 and l.quantity > 0 and (p_customer is null or d.customer_id = p_customer) and (p_item is null or l.item_id = p_item)),
  quote as (
    select q.customer_id, i.item_id, 'quote'::text as kind, q.number, q.doc_date as day, i.quantity,
      -- A discount on the whole quote is in the relation between its sum and the sum of its lines.
      round(i.total_line / i.quantity * coalesce(q.amount / nullif(sum(i.total_line) over (partition by q.number), 0), 1), 2) as price
    from public.quotes q cross join lateral jsonb_to_recordset(case when jsonb_typeof(q.details->'items') = 'array' then q.details->'items' else '[]' end) as i(item_id integer, quantity numeric, total_line numeric)
    where q.details is not null and q.customer_id is not null and not q.is_cancelled and q.is_reversal is not true and q.replaced_by is null and i.quantity > 0 and (p_customer is null or q.customer_id = p_customer)),
  site as (
    select o.customer, p.rivhit_id as item_id, 'order'::text as kind, null::integer as number, (o.created_at at time zone 'Asia/Jerusalem')::date as day, i.quantity::numeric, i.unit_price::numeric as price
    from (select o.*, coalesce(o.rivhit_customer_id, u.rivhit_customer_id) as customer from public.orders o left join public.profiles u on u.id = o.user_id and u.role = 'customer') o
      join public.order_items i on i.order_id = o.id join public.products p on p.id = i.product_id
    where o.customer is not null and o.status <> 'cancelled' and i.quantity > 0 and p.rivhit_id is not null and (p_customer is null or o.customer = p_customer)
      -- It became a quote: then that one says what is true now, also when it was corrected or cancelled there.
      and not exists (select 1 from public.quotes q where q.number = o.rivhit_doc_id and (q.details is not null or q.is_cancelled))),
  waiting as (select * from quote union all select * from site)
  select * from invoice
  union all
  select w.* from waiting w where (p_item is null or w.item_id = p_item)
    and not exists (select 1 from invoice v where v.customer_id = w.customer_id and v.item_id = w.item_id and v.day >= w.day)
$$;
revoke all on function public._bought(integer, integer) from public, anon, authenticated;

/**
 * Everything a customer bought, by product: the last five times, the newest first, each [kind, day, quantity, price].
 * complete: all his invoices were read, so a product that is not here is one he never bought. Otherwise it is only not known.
 */
create or replace function public.bought_before(p_customer integer) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not public.is_manager() then raise exception 'COLLECT_FORBIDDEN' using errcode = '42501'; end if;
  return (
    with once as (select distinct b.item_id, b.kind, b.day, b.quantity, b.price from public._bought(p_customer, null) b),
    nth as (select o.*, row_number() over (partition by o.item_id order by o.day desc, o.kind = 'invoice' desc, o.quantity desc, o.price) as nr from once o),
    item as (select n.item_id, jsonb_agg(jsonb_build_array(n.kind, n.day, n.quantity, n.price) order by n.nr) as times from nth n where n.nr <= 5 group by n.item_id)
    select jsonb_build_object(
      'as_of', (select s.ok_at from public.collect_state s where s.part = 'docs'),
      'complete', not exists (select 1 from public._collect_months() m where not exists (select 1 from public.collect_windows w where w.kind = 'docs' and w.month = m and w.ok_at is not null))
        and not exists (select 1 from public.collect_docs d where d.customer_id = p_customer and d.lines_at is null),
      'products', coalesce((select jsonb_object_agg(p.id, i.times) from item i join public.products p on p.rivhit_id = i.item_id), '{}')));
end $$;

/** Who bought this product: every customer once, with his last time. The newest first. */
create or replace function public.bought_by(p_product uuid) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare v_item integer;
begin
  if not public.is_manager() then raise exception 'COLLECT_FORBIDDEN' using errcode = '42501'; end if;
  select p.rivhit_id into v_item from public.products p where p.id = p_product;
  if v_item is null then return '[]'; end if;
  return (
    with last as (select distinct on (b.customer_id) b.* from public._bought(null, v_item) b order by b.customer_id, b.day desc, b.kind = 'invoice' desc, b.quantity desc)
    select coalesce(jsonb_agg(jsonb_build_object('customer', x.customer_id, 'name', x.name, 'kind', x.kind, 'day', x.day, 'quantity', x.quantity, 'price', x.price) order by x.day desc, x.name), '[]')
    from (select l.*, coalesce(nullif(btrim(k.name), ''), 'לקוח ' || l.customer_id) as name from last l left join public.customers k on k.rivhit_id = l.customer_id order by l.day desc limit 100) x);
end $$;
revoke all on function public.bought_before(integer), public.bought_by(uuid) from public, anon;
grant execute on function public.bought_before(integer), public.bought_by(uuid) to authenticated;
