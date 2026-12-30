-- Everything that people need from Rivhit stands here too, so that a day without Rivhit is an ordinary day. What was missing: the lines of a
-- quote (only of quotes that somebody had opened on the site), and one place that says what is copied and from when.
-- After 2026-12-collect-cards.sql; additive, can be run again.
--
-- The lines are read by supabase/functions/collect-sync in the time that the invoices leave it, the newest quotes first. A quote that
-- changed in the list loses its details_at (quotes_upsert_list) and is read again.
--
-- By hand, once: the cards of the customers every hour and not only at night. The command is the one of 'rivhit-daily-sync' with
-- 'what' = 'customers' (docs/collect/RUNBOOK.md).
--
-- ROLLBACK: run collect_work() and the last part of 2026-12-collect.sql (collect_cron_tick) again, then
--           drop function public.mirror_state(), public.collect_quotes_wait(integer), public.collect_quote_failed(integer, text); drop table public.collect_quote_tries;

create table if not exists public.collect_quote_tries (number integer primary key, tries integer not null default 1, tried timestamptz not null default now(), error text);
alter table public.collect_quote_tries enable row level security;
revoke all on public.collect_quote_tries from public, anon, authenticated;

/** Quotes whose lines are missing or old, the newest first. One that failed waits an hour, after five tries a day. */
create or replace function public.collect_quotes_wait(p_limit integer) returns setof integer
language sql stable security definer set search_path to 'public' as $$
  select q.number from public.quotes q left join public.collect_quote_tries t on t.number = q.number
  where q.details_at is null and q.list_synced_at is not null and (t.tried is null or t.tried < now() - case when t.tries < 5 then interval '1 hour' else interval '1 day' end)
  order by q.number desc limit least(greatest(p_limit, 0), 500)
$$;
create or replace function public.collect_quote_failed(p_number integer, p_error text) returns void
language sql security definer set search_path to 'public' as $$
  insert into public.collect_quote_tries (number, error) values (p_number, left(p_error, 80))
  on conflict (number) do update set tries = collect_quote_tries.tries + 1, tried = now(), error = excluded.error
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
    'quotes', (select count(*) from public.collect_quotes_wait(1)),
    'known', coalesce((select jsonb_agg(jsonb_build_object('type', doc_type, 'role', role) order by doc_type) from public.collect_types), '[]'))
$$;

/**
 * For the management screen: every part, how much of it is here, and the time of the last good copy. Numbers only.
 * waiting: orders that will go to Rivhit by themselves.
 */
create or replace function public.mirror_state() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not public.is_manager() then raise exception 'COLLECT_FORBIDDEN' using errcode = '42501'; end if;
  return (
    with run as (
      select max(r.created_at) filter (where r.what in ('products', 'both')) as products, max(r.created_at) filter (where r.what in ('customers', 'both')) as customers
      from public.rivhit_sync_runs r where r.status = 'done' and r.mode = 'sync' and r.created_at > now() - interval '60 days'),
    part(nr, key, at, have, every) as (
      select 1, 'products', run.products, (select count(*) from public.products where rivhit_id is not null), null::bigint from run
      union all select 2, 'customers', run.customers, (select count(*) from public.customers where is_active), null from run
      union all select 3, 'quotes', (select max(list_synced_at) from public.quotes), (select count(*) from public.quotes where details_at is not null), (select count(*) from public.quotes)
      union all select 4, 'invoices', (select ok_at from public.collect_state where part = 'docs'), (select count(*) from public.collect_docs where lines_at is not null), (select count(*) from public.collect_docs)
      union all select 5, 'debts', (select ok_at from public.collect_state where part = 'balances'), (select count(*) from public.collect_balances where kind in (1, 2)), null
      union all select 6, 'receipts', (select ok_at from public.collect_state where part = 'receipts'), (select count(*) from public.collect_receipts), null)
    select jsonb_build_object('parts', jsonb_agg(jsonb_build_object('key', key, 'at', at, 'have', have, 'all', every) order by nr),
      'waiting', (select count(*) from public.orders o where o.push_state is not null and o.push_state <> 'sent' and o.status <> 'cancelled' and o.rivhit_doc_id is null)) from part);
end $$;

-- As in 2026-12-collect.sql, and also when only quotes are waiting. Address and gateway key: those of quotes_cron_tick().
do $do$
declare
  v_def text := pg_get_functiondef('public.quotes_cron_tick(text)'::regprocedure);
  v_url text := substring(v_def from '''(https?://[^'']+/functions/v1/)quotes''');
  v_key text := substring(v_def from '''(Bearer [^'']+)''');
begin
  if v_url is null or v_key is null then raise exception 'quotes_cron_tick has no address or no key'; end if;
  execute format($f$
create or replace function public.collect_cron_tick(p_mode text default 'run') returns integer
language plpgsql security definer set search_path to 'public' as $function$
declare w jsonb;
begin
  if p_mode not in ('run', 'probe') then raise exception 'COLLECT_BAD_INPUT'; end if;
  if p_mode = 'run' then
    w := public.collect_work();
    if not (w->>'enabled')::boolean or not ((w->>'types')::boolean or (w->>'debts')::boolean or (w->>'balances')::boolean or (w->>'pnl')::boolean
      or w->'docs' <> '[]' or w->'receipts' <> '[]' or (w->>'lines')::int > 0 or (w->>'quotes')::int > 0) then return 0; end if;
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

revoke all on function public.mirror_state(), public.collect_quotes_wait(integer), public.collect_quote_failed(integer, text), public.collect_work(boolean), public.collect_cron_tick(text) from public, anon, authenticated, service_role;
grant execute on function public.mirror_state() to authenticated;
grant execute on function public.collect_quotes_wait(integer), public.collect_quote_failed(integer, text), public.collect_work(boolean) to service_role;
