-- Tests for supabase/2026-12-quotes.sql. THROWAWAY local database only.
-- Run from the repo root (the rollback is read out of the migration's header):
--   createdb kerem_quotes_test   (Postgres 16, superuser, extensions pgcrypto + dblink)
--   psql -d kerem_quotes_test -X -q -v ON_ERROR_STOP=1 -f supabase/tests/quotes.test.sql
-- The first failure stops the run ("FAIL: ..."); success ends with ALL QUOTES TESTS PASSED.
\set ON_ERROR_STOP 1
set client_min_messages = warning;
\o /dev/null
\ir inventory-prod-replica.sql
alter table public.profiles
  add column if not exists email text, add column if not exists business_name text,
  add column if not exists discount_percent numeric default 0, add column if not exists rivhit_customer_id integer,
  add column if not exists max_discount_percent numeric default 15, add column if not exists rivhit_agent_id integer,
  add column if not exists agent_user_id uuid, add column if not exists agent_source text,
  add column if not exists agent_assigned_at timestamptz;
create table public.customers (
  id uuid primary key default gen_random_uuid(), rivhit_id integer unique, name text, city text, phone text, email text,
  vat_number text, price_list_id integer, discount_percent numeric default 0, agent_id integer, is_active boolean default true,
  updated_at timestamptz default now());
create schema if not exists extensions;
create type extensions.http_response as (status integer, content_type text, headers text, content text);
create function extensions.gen_random_bytes(n integer) returns bytea language sql as $$ select public.gen_random_bytes(n) $$;
create extension if not exists dblink schema extensions;
create schema cron;
create table cron.job (jobid serial primary key, jobname text, schedule text, command text);
create function cron.schedule(n text, s text, c text) returns bigint language sql as
  $$ insert into cron.job (jobname, schedule, command) values (n, s, c) returning jobid::bigint $$;
create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname = n returning true $$;
create schema net;
create table net.calls (id serial, url text, body jsonb, headers jsonb);
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000)
returns bigint language sql as $$ insert into net.calls (url, body, headers) values (url, body, headers) returning id::bigint $$;
\ir ../2026-11-inventory-count.sql
\ir ../2026-11-inventory-item-details.sql
\ir ../2026-11-staff-access.sql
\ir ../2026-12-inventory-server-sync.sql

-- Twice: the second run must change nothing.
\ir ../2026-12-quotes.sql
do $$ begin
  if (select string_agg(body::text, ' ' order by id) from net.calls) is distinct from '{"full": true, "action": "sync_list"} {"action": "audit"}' then
    raise exception 'FAIL: the first install loads every quote since 2025, not only the last 14 days';
  end if;
end $$;
\ir ../2026-12-quotes.sql
\ir ../2026-12-quotes-already-marked.sql
\ir ../2026-12-quotes-already-marked.sql

-- ------------------------------------------------------------------ helpers --
create schema t;
create table t.people (who text primary key, id uuid);
insert into t.people values
  ('owner',    'aaaaaaaa-0000-0000-0000-000000000001'), ('mfull',    'aaaaaaaa-0000-0000-0000-000000000002'),
  ('manager',  'aaaaaaaa-0000-0000-0000-000000000003'), ('approver', 'bbbbbbbb-0000-0000-0000-000000000001'),
  ('worker',   'bbbbbbbb-0000-0000-0000-000000000002'), ('worker2',  'bbbbbbbb-0000-0000-0000-000000000003'),
  ('counter',  'bbbbbbbb-0000-0000-0000-000000000004'), ('customer', 'cccccccc-0000-0000-0000-000000000001');
create table t.passed (n int); insert into t.passed values (0);

create function t.ok(p_name text, p_ok boolean) returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'FAIL: %', p_name; end if;
  update t.passed set n = n + 1;
end $$;
create function t.eq(p_name text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception 'FAIL: % — got [%], want [%]', p_name, p_got, p_want; end if;
  update t.passed set n = n + 1;
end $$;
-- Runs one statement as that person (or anon / service) and returns its value.
create function t.run(p_who text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from t.people where who = p_who), ''), true);
  perform set_config('role', case p_who when 'anon' then 'anon' when 'service' then 'service_role' else 'authenticated' end, true);
  execute p_sql into v;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return v;
end $$;
create function t.try(p_who text, p_sql text) returns text language plpgsql as $$
begin
  perform t.run(p_who, p_sql);
  return 'OK';
exception when others then return sqlerrm;
end $$;
create function t.err(p_name text, p_who text, p_sql text, p_want text) returns void language plpgsql as $$
begin perform t.eq(p_name, t.try(p_who, p_sql), p_want); end $$;
create function t.denied(p_name text, p_who text, p_sql text) returns void language plpgsql as $$
begin perform t.ok(p_name || ' [' || t.try(p_who, p_sql) || ']', t.try(p_who, p_sql) like 'permission denied%'); end $$;

-- Rivhit Details. Items: [line, item_id, description, quantity, price] rows.
create function t.details(p_customer int, p_items jsonb, p_extra jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('customer_id', p_customer, 'customer_name', 'לקוח ' || p_customer, 'customer_id_number', '512345678',
    'customer_address', 'רחוב סודי 1', 'customer_phone', '054-1112233', 'document_date', '20/12/2026', 'documnet_time', '10:00',
    'agent_id', 3, 'sort_code', 993, 'comments', E'שורה א\r\nשורה ב', 'order', '', 'is_closed', false, 'is_cancelled', false,
    'document_total', (select sum(round((i->>3)::numeric * (i->>4)::numeric, 2)) from jsonb_array_elements(p_items) i),
    'items', (select jsonb_agg(jsonb_build_object('line', (i->>0)::int, 'item_id', (i->>1)::int, 'description', i->>2,
        'quantity', (i->>3)::numeric, 'price_nis', (i->>4)::numeric, 'bruto_price_nis', (i->>4)::numeric,
        'total_line', round((i->>3)::numeric * (i->>4)::numeric, 2), 'storage_id', 1,
        'catalog_number', case when (i->>1) = '0' then '' else 'C' || (i->>1) end) order by o)
      from jsonb_array_elements(p_items) with ordinality e(i, o))) || p_extra $$;
create function t.hash(d jsonb) returns text language sql as
  $$ select md5((d->'items')::text || coalesce(d->>'comments', '') || (d->>'customer_id')) $$;
create function t.store(p_number int, d jsonb) returns jsonb language sql as
  $$ select t.run('service', format('select public.quotes_store_details(%s, %L, %L)', p_number, d, t.hash(d)))::jsonb $$;
-- A stored line list -> what the client sends.
create function t.ln(p_src int, p_item int, p_qty numeric, p_price numeric default null) returns jsonb language sql as
  $$ select jsonb_build_object('src_line', p_src, 'item_id', p_item, 'quantity', p_qty, 'price_nis', p_price) $$;
create function t.save(p_id uuid, p_number int, p_lines jsonb, p_ver int, p_comments text default null, p_reason text default null,
  p_hash text default null, p_customer int default null) returns text language sql as $$
  select format('select public.quote_save_correction(%L, %L, %L, %L, %L, %L, %L, %L, %L)', p_id, 'correction', p_number, p_customer,
    p_lines, p_comments, p_reason, coalesce(p_hash, (select details_hash from public.quotes where number = p_number)), p_ver) $$;
create function t.new(p_id uuid, p_customer int, p_lines jsonb, p_ver int, p_comments text default null) returns text language sql as $$
  select format('select public.quote_save_correction(%L, %L, null, %L, %L, %L, null, null, %L)', p_id, 'new', p_customer, p_lines, p_comments, p_ver) $$;
create function t.st(p_id uuid) returns text language sql as $$ select status || ':' || version from public.quote_corrections where id = p_id $$;
create function t.u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
grant usage on schema t to public; grant execute on all functions in schema t to public;

-- ----------------------------------------------------------------- fixtures --
insert into auth.users (id, email) select id, who || '@test' from t.people;
insert into public.profiles (id, role, full_name)
  select id, case when who in ('owner', 'mfull', 'manager') then 'manager' else 'customer' end, initcap(who) from t.people;
insert into public.staff_access (user_id, level) select id, case who when 'mfull' then 'manager_full' when 'counter' then 'count_approve' else who end
  from t.people where who in ('owner', 'mfull', 'manager', 'counter')
  on conflict (user_id) do update set level = excluded.level;
insert into public.customers (rivhit_id, name, city, phone, discount_percent, price_list_id, is_active) values
  (367, 'לקוח בדיקה', 'חולון', '054-1234567', 5, 2, true), (400, 'צעצועי הצפון', 'חיפה', '04-8111111', 0, null, true),
  (401, 'סגור', 'חיפה', '04-8222222', 0, null, false);
insert into public.products (name, sku, barcode, rivhit_id, stock_quantity, is_active, price) values
  ('כדור אדום', 'A1', '012345678905', 101, 10, true, 12.90), ('בובה', 'N1', '7290000000011', 102, 3, false, 9.004),
  ('מכונית', 'B1', '012345678912', 103, 7, true, 20), ('בלי מחיר', 'X1', '', 104, 7, true, null), ('מחיר אפס', 'X2', '', 105, 7, true, 0.004);

-- ================================================================ 1. access --
do $$
declare
  r record; v text;
  ui text[] := array['quotes_can', 'my_quote_access', 'quotes_search', 'quote_get', 'quote_correction_get', 'quotes_pending',
    'quotes_mine', 'quotes_customers', 'quotes_products', 'quote_mark_line', 'quote_set_pick_status', 'quote_set_note', 'quote_lock',
    'quote_unlock', 'quote_save_correction', 'quote_submit', 'quote_approve', 'quote_reject', 'quote_reopen', 'quote_rebase',
    'quote_cancel_correction', 'quote_retry', 'quote_resolve_alert', 'quotes_stop', 'quotes_set_settings', 'quotes_set_access', 'quotes_access_list'];
  svc text[] := array['quote_can_for', 'quotes_upsert_list', 'quotes_store_details', 'quotes_made_by', 'quotes_due', 'quotes_claim', 'quotes_engine_update',
    'quotes_finish_correction', 'quotes_raise_alert', 'quotes_live_slot'];
  n int := 0;
begin
  for r in select p.oid, p.proname, p.prosecdef, p.proconfig from pg_proc p where p.pronamespace = 'public'::regnamespace
           and (p.proname like 'quote%' or p.proname like '\_quote%' or p.proname = 'my_quote_access') loop
    n := n + 1;
    perform t.ok('anon cannot run ' || r.proname, not has_function_privilege('anon', r.oid, 'execute'));
    perform t.eq('authenticated on ' || r.proname, has_function_privilege('authenticated', r.oid, 'execute')::text, (r.proname = any (ui))::text);
    perform t.eq('service_role on ' || r.proname, has_function_privilege('service_role', r.oid, 'execute')::text, (r.proname = any (svc))::text);
    perform t.ok('search_path fixed on ' || r.proname, r.proconfig::text like '%search_path=public%');
    if r.proname = any (ui || svc) then perform t.ok('security definer ' || r.proname, r.prosecdef); end if;
  end loop;
  perform t.ok('every listed function exists once', n > 60 and
    (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = any (ui || svc)) = cardinality(ui || svc));
  for r in select c.oid, c.relname, c.relkind, c.relrowsecurity from pg_class c where c.relnamespace = 'public'::regnamespace
           and c.relname like 'quote%' and c.relkind in ('r', 'S') loop
    foreach v in array array['anon', 'authenticated'] loop
      if r.relkind = 'S' then
        perform t.ok(v || ' has nothing on ' || r.relname, not has_sequence_privilege(v, r.oid, 'usage,select,update'));
      else
        perform t.ok(v || ' has nothing on ' || r.relname,
          not has_table_privilege(v, r.oid, 'select,insert,update,delete,truncate,references,trigger')
          and not has_any_column_privilege(v, r.oid, 'select,insert,update,references'));
        perform t.ok('service_role writes no table directly: ' || r.relname,
          not has_table_privilege('service_role', r.oid, 'insert,update,delete,truncate'));
      end if;
    end loop;
    if r.relkind = 'r' then perform t.ok('RLS on ' || r.relname, r.relrowsecurity); end if;
  end loop;
  perform t.eq('no policies', (select count(*) from pg_policies where tablename like 'quote%')::text, '0');
end $$;

-- a stock-count level gives nothing; quote access is given by the owner only
select t.err('set_access: ' || who, who, format('select public.quotes_set_access(%L, %L)', (select id from t.people where who = 'worker'), 'worker'), 'QUOTE_FORBIDDEN')
  from t.people where who <> 'owner';
select t.run('owner', format('select public.quotes_set_access(%L, %L)', id, case when who = 'approver' then who else 'worker' end))
  from t.people where who in ('worker', 'worker2', 'approver');
select t.err('set_access bad level', 'owner', format('select public.quotes_set_access(%L, %L)', id, 'boss'), 'QUOTE_BAD_INPUT:level') from t.people where who = 'worker';
select t.err('set_access null level', 'owner', format('select public.quotes_set_access(%L, null)', id), 'QUOTE_BAD_INPUT:level') from t.people where who = 'worker';
select t.err('set_access unknown user', 'owner', format('select public.quotes_set_access(%L, %L)', t.u(99), 'worker'), 'QUOTE_NOT_FOUND');
do $$
declare n int; a text; w text; want boolean;
begin
  select count(*) into n from public.quote_events where kind = 'access_changed';
  perform t.run('owner', format('select public.quotes_set_access(%L, %L)', (select id from t.people where who = 'worker'), 'worker'));
  perform t.eq('same level again: no event', (select count(*) from public.quote_events where kind = 'access_changed')::text, n::text);
  perform t.eq('access list', t.run('owner', 'select count(*) from public.quotes_access_list()'), '3');
  foreach w in array array['owner', 'mfull', 'manager', 'approver', 'worker', 'counter', 'customer'] loop
    foreach a in array array['view', 'pick', 'correct', 'approve', 'prices', 'stop', 'settings'] loop
      want := case when w in ('counter', 'customer') then false when a = 'settings' then w = 'owner'
                   when a in ('approve', 'prices', 'stop') then w <> 'worker' else true end;
      perform t.eq('can ' || w || '/' || a, t.run(w, format('select public.quotes_can(%L)', a)), want::text);
      perform t.eq('my_quote_access ' || w || '/' || a, t.run(w, format('select public.my_quote_access()->>%L', a)), want::text);
      perform t.eq('can_for ' || w || '/' || a, t.run('service', format('select public.quote_can_for(%L, %L)', (select id from t.people where who = w), a)), want::text);
    end loop;
    perform t.eq('unknown action ' || w, t.run(w, 'select public.quotes_can(''fly'')'), 'false');
    perform t.eq('null action ' || w, t.run(w, 'select public.quotes_can(null)'), 'false');
  end loop;
  perform t.eq('null uid', t.run('service', 'select public.quote_can_for(null, ''view'')'), 'false');
  perform t.eq('levels', (select string_agg(coalesce(t.run(who, 'select public.my_quote_access()->>''level'''), '-'), ',' order by id) from t.people),
    'owner,manager,manager,approver,worker,worker,-,-');
end $$;

-- ================================================= 2. list and details cache --
select t.eq('upsert raw Rivhit rows', t.run('service', format('select public.quotes_upsert_list(%L)', '[
  {"document_type":6,"document_number":7001,"document_date":"20/12/2026","document_time":"10:00","amount":100.5,"customer_id":367,"agent_id":3,"is_cancelled":false,"is_closed":false,"customer_name":"לקוח 367","order":"","sort_code":993,"phone":"054-1112233","comments":"דחוף 50%"},
  {"document_number":7002,"document_date":"21/12/2026","amount":10,"customer_id":400,"customer_name":"צעצועי הצפון","is_cancelled":true},
  {"document_number":7003,"document_date":"19/12/2026","amount":10,"customer_id":400,"customer_name":"צעצועי הצפון","is_closed":true},
  {"number":7004,"doc_date":"2026-12-18","amount":1,"customer_id":400,"order_ref":"PO5"}, {"amount":3}]'::jsonb)), '4');
do $$
declare s text := 'select string_agg(x->>''number'', '','') from public.quotes_search(%s) x';
begin
  perform t.eq('open: newest first, no cancelled', t.run('worker', format(s, 'null,null,null')), '7001,7003,7004');
  perform t.eq('all', t.run('worker', format(s, 'null,null,null,''all''')), '7002,7001,7003,7004');
  perform t.eq('cancelled', t.run('worker', format(s, 'null,null,null,''cancelled''')), '7002');
  perform t.eq('by number', t.run('worker', format(s, '''7003'',null,null')), '7003');
  perform t.eq('by prefix', t.run('worker', format(s, '''700'',null,null')), '7001,7003,7004');
  perform t.eq('by name', t.run('worker', format(s, '''הצפון'',null,null')), '7003');
  perform t.eq('by phone digits', t.run('worker', format(s, '''0541112233'',null,null')), '7001');
  perform t.eq('percent is a letter', t.run('worker', format(s, '''50%'',null,null')), '7001');
  perform t.eq('wildcards do not match all', t.run('worker', format(s, '''_%_'',null,null')), null);
  perform t.eq('quote injection', t.run('worker', format(s, '$q$'' or 1=1 --$q$,null,null')), null);
  perform t.eq('dates', t.run('worker', format(s, 'null,''2026-12-19'',''2026-12-20''')), '7001,7003');
  perform t.eq('paging', t.run('worker', format(s, 'null,null,null,''open'',1,1')), '7003');
  perform t.err('bad filter', 'worker', format(s, 'null,null,null,''x'''), 'QUOTE_BAD_INPUT:filter');
  perform t.eq('order_ref mapped', (select order_ref from public.quotes where number = 7004), 'PO5');
end $$;

do $$
declare d jsonb; r jsonb;
begin
  d := t.details(367, '[[1,101,"כדור",10,12.9],[2,101,"כדור",10,12.9],[3,102,"בובה",3,9],[4,0,"הערה חופשית",1,0],[5,103,"מכונית",1,0.33]]');
  perform t.store(7001, d);
  r := t.run('worker', 'select public.quote_get(7001)')::jsonb;
  perform t.eq('line_count = item lines', r->'quote'->>'line_count', '4');
  perform t.eq('amount from details', r->'quote'->>'amount', '285.33');
  perform t.eq('lines', jsonb_array_length(r->'lines')::text, '5');
  perform t.ok('no ID number or address anywhere (S8)', r::text not like '%512345678%' and r::text not like '%רחוב סודי%' and not (r->'details' ? 'customer_id_number'));
  perform t.ok('details otherwise complete', r->'details'->>'sort_code' = '993' and r->'details'->>'customer_phone' = '054-1112233');
  perform t.eq('hash', r->'quote'->>'details_hash', t.hash(d));
  perform t.eq('products map', (select string_agg(k, ',' order by k) from jsonb_object_keys(r->'products') k), '101,102,103');
  perform t.ok('hidden product known', r->'products'->'102'->>'is_active' = 'false');
  perform t.eq('customer card', r->'customer'->>'discount_percent', '5');
  perform t.ok('settings ship closed', r->'settings' = '{"writes_enabled": false, "approval_required": true}');
  perform t.ok('snapshot keeps the private fields', (select details->>'customer_id_number' from public.quotes where number = 7001) = '512345678');
  perform t.err('unknown quote', 'worker', 'select public.quote_get(1)', 'QUOTE_NOT_FOUND');
  r := t.run('worker', 'select public.quote_get(7004)')::jsonb;
  perform t.ok('not cached yet', r->'lines' = 'null' and r->'details' = 'null');
  -- list: same amount and comments (only \r\n differs) keeps details_at
  perform t.run('service', format('select public.quotes_upsert_list(%L)', '[{"document_number":7001,"amount":285.33,"customer_id":367,"comments":"שורה א\nשורה ב "}]'::jsonb));
  perform t.ok('details_at kept', (select details_at is not null from public.quotes where number = 7001));
  perform t.run('service', format('select public.quotes_upsert_list(%L)', '[{"document_number":7001,"amount":285.34,"customer_id":367,"comments":"שורה א\nשורה ב"}]'::jsonb));
  perform t.ok('amount changed: details_at cleared, details kept', (select details_at is null and details is not null from public.quotes where number = 7001));
  perform t.store(7001, d);
  perform t.run('service', format('select public.quotes_upsert_list(%L)', '[{"document_number":7001,"amount":285.33,"customer_id":367,"comments":"אחר"}]'::jsonb));
  perform t.ok('comments changed: details_at cleared', (select details_at is null from public.quotes where number = 7001));
  perform t.store(7001, d);
  perform t.store(7500, d);
  perform t.eq('row made from details', (select customer_id || '/' || doc_date || '/' || doc_time from public.quotes where number = 7500), '367/2026-12-20/10:00');
end $$;

-- ================================================================= 3. marks --
create function t.mark(p_who text, p_number int, p_line int, p_item int, p_lq numeric, p_state text, p_qty numeric, p_note text, p_ver int) returns text language sql as $$
  select t.run(p_who, format('select r->>''version'' || ''/'' || (r->>''pick_status'') || ''/'' || (r->>''quote_version'') from public.quote_mark_line(%L,%L,%L,%L,%L,%L,%L,%L) r', p_number, p_line, p_item, p_lq, p_state, p_qty, p_note, p_ver)) $$;
create function t.markerr(p_name text, p_number int, p_line int, p_item int, p_lq numeric, p_state text, p_qty numeric, p_ver int, p_want text) returns void language sql as $$
  select t.err(p_name, 'worker', format('select public.quote_mark_line(%L,%L,%L,%L,%L,%L,null,%L)', p_number, p_line, p_item, p_lq, p_state, p_qty, p_ver), p_want) $$;
do $$
declare n int; v int;
begin
  perform t.eq('first mark starts picking', t.mark('worker', 7001, 1, 101, 10, 'picked', null, null, 0), '1/picking/2');
  perform t.eq('picked = whole line', (select picked_qty::text || marked_name from public.quote_line_marks where quote_number = 7001 and line = 1), '10Worker');
  select count(*) into n from public.quote_events;
  perform t.eq('lost answer: same again, stale version', t.mark('worker', 7001, 1, 101, 10, 'picked', 10, '', 0), '1/picking/2');
  perform t.eq('and no event', (select count(*) from public.quote_events)::text, n::text);
  -- 2026-12-quotes-already-marked.sql: a mark that was there already is not one that was made now
  perform t.eq('there already: my own', t.run('worker', $q$select r->>'already' from public.quote_mark_line(7001,1,101,10,'picked',null,null,0) r$q$), '{"mine": true, "name": "Worker"}');
  perform t.eq('there already: of somebody else, whose phone did not know', t.run('worker2', $q$select r->>'already' || (r->>'version') from public.quote_mark_line(7001,1,101,10,'picked',null,null,0) r$q$), '{"mine": false, "name": "Worker"}1');
  perform t.eq('and it stays the mark of the first', (select marked_name || version from public.quote_line_marks where quote_number = 7001 and line = 1), 'Worker1');
  perform t.markerr('other content, stale version', 7001, 1, 101, 10, 'missing', null, 0, 'QUOTE_CONFLICT:1');
  perform t.markerr('no mark yet, wrong version', 7001, 2, 101, 10, 'picked', null, 4, 'QUOTE_CONFLICT:0');
  perform t.markerr('null version', 7001, 2, 101, 10, 'picked', null, null, 'QUOTE_CONFLICT:0');
  perform t.eq('partial', t.mark('worker2', 7001, 1, 101, 10, 'partial', 4, 'חסר', 1), '2/picking/2');
  perform t.markerr('partial 0', 7001, 1, 101, 10, 'partial', 0, 2, 'QUOTE_BAD_INPUT:picked_qty');
  perform t.markerr('partial = full', 7001, 1, 101, 10, 'partial', 10, 2, 'QUOTE_BAD_INPUT:picked_qty');
  perform t.markerr('partial null', 7001, 1, 101, 10, 'partial', null, 2, 'QUOTE_BAD_INPUT:picked_qty');
  perform t.markerr('partial NaN', 7001, 1, 101, 10, 'partial', 'NaN', 2, 'QUOTE_BAD_INPUT:picked_qty');
  perform t.markerr('bad state', 7001, 1, 101, 10, 'lost', null, 2, 'QUOTE_BAD_INPUT:state');
  perform t.markerr('wrong item', 7001, 1, 102, 10, 'picked', null, 2, 'QUOTE_LINE_CHANGED');
  perform t.markerr('wrong quantity', 7001, 1, 101, 9, 'picked', null, 2, 'QUOTE_LINE_CHANGED');
  perform t.markerr('null quantity', 7001, 1, 101, null, 'picked', null, 2, 'QUOTE_LINE_CHANGED');
  perform t.markerr('no such line', 7001, 77, 101, 10, 'picked', null, 0, 'QUOTE_LINE_CHANGED');
  perform t.markerr('free text is never marked', 7001, 4, 0, 1, 'picked', null, 0, 'QUOTE_BAD_INPUT:item_id');
  perform t.markerr('unknown quote', 1, 1, 101, 10, 'picked', null, 0, 'QUOTE_NOT_FOUND');
  perform t.markerr('not cached', 7004, 1, 101, 10, 'picked', null, 0, 'QUOTE_NO_DETAILS');
  perform t.markerr('cancelled', 7002, 1, 101, 10, 'picked', null, 0, 'QUOTE_CANCELLED');
  perform t.eq('clear', t.mark('worker', 7001, 1, 101, 10, null, null, null, 2), '0/picking/2');
  perform t.eq('clear again', t.mark('worker', 7001, 1, 101, 10, null, null, null, 2), '0/picking/2');
  -- ABA: a phone that still holds version 1 or 2 must not match the new mark
  perform t.eq('marked again continues numbering', t.mark('worker', 7001, 1, 101, 10, 'missing', null, null, 0), '3/picking/2');
  perform t.markerr('old phone is refused', 7001, 1, 101, 10, 'picked', null, 1, 'QUOTE_CONFLICT:3');
  perform t.eq('missing = 0 units', (select picked_qty::text from public.quote_line_marks where quote_number = 7001 and line = 1), '0');
  perform t.err('long note', 'worker', format('select public.quote_mark_line(7001,1,101,10,''picked'',null,%L,3)', repeat('א', 501)), 'QUOTE_BAD_INPUT:note');

  -- pick status and note
  perform t.err('stale status', 'worker', 'select public.quote_set_pick_status(7001,''picked'',1)', 'QUOTE_CONFLICT:2');
  perform t.err('bad status', 'worker', 'select public.quote_set_pick_status(7001,''lost'',2)', 'QUOTE_BAD_INPUT:status');
  perform t.eq('status', t.run('worker', 'select public.quote_set_pick_status(7001,''picked'',2)->>''version'''), '3');
  perform t.eq('status repeat', t.run('worker', 'select public.quote_set_pick_status(7001,''picked'',2)->>''version'''), '3');
  perform t.err('status cancelled quote', 'worker', 'select public.quote_set_pick_status(7002,''picked'',1)', 'QUOTE_CANCELLED');
  perform t.eq('note', t.run('worker', 'select public.quote_set_note(7001,'' שלום '',3)->>''version'''), '4');
  perform t.eq('note repeat', t.run('worker', 'select public.quote_set_note(7001,''שלום'',3)->>''version'''), '4');
  perform t.err('note conflict', 'worker', 'select public.quote_set_note(7001,''אחר'',3)', 'QUOTE_CONFLICT:4');
  perform t.err('note too long', 'worker', format('select public.quote_set_note(7001,%L,4)', repeat('א', 10001)), 'QUOTE_BAD_INPUT:note');
  perform t.eq('note cleared', t.run('worker', 'select public.quote_set_note(7001,null,4)->>''version'''), '5');
  perform t.eq('filter picked', t.run('worker', 'select string_agg(x->>''number'','','') from public.quotes_search(null,null,null,''picked'') x'), '7001');

  -- store_details moves marks by content
  perform t.mark('worker', 7001, 1, 101, 10, 'picked', null, 'ראשון', 3);
  perform t.mark('worker', 7001, 2, 101, 10, 'partial', 4, 'שני', 0);
  perform t.mark('worker', 7001, 3, 102, 3, 'picked', null, null, 0);
  perform t.mark('worker', 7001, 5, 103, 1, 'missing', null, null, 0);
  perform t.eq('same number of duplicates: move in order; changed quantity: dropped',
    t.store(7001, t.details(367, '[[1,103,"מכונית",1,0.33],[2,101,"כדור",10,12.9],[3,102,"בובה",4,9],[4,0,"הערה חופשית",1,0],[5,101,"כדור",10,12.9]]'))
      #>> '{dropped_marks,0,description}', 'בובה');
  perform t.eq('marks after the move', (select string_agg(line || state || coalesce(note, ''), ',' order by line) from public.quote_line_marks where quote_number = 7001),
    '1missing,2pickedראשון,5partialשני');
  perform t.eq('duplicates changed in number: dropped, never guessed',
    jsonb_array_length(t.store(7001, t.details(367, '[[1,103,"מכונית",1,0.33],[2,101,"כדור",10,12.9]]'))->'dropped_marks')::text, '2');
  perform t.eq('one mark left', (select string_agg(line || state, ',') from public.quote_line_marks where quote_number = 7001), '1missing');
  perform t.eq('logged', (select count(*) from public.quote_events where kind = 'marks_dropped' and quote_number = 7001)::text, '2');
  perform t.eq('same document again drops nothing',
    t.store(7001, t.details(367, '[[1,103,"מכונית",1,0.33],[2,101,"כדור",10,12.9]]'))::text, '{"dropped_marks": []}');
end $$;

-- ================================================================= 4. locks --
do $$
begin
  perform t.eq('lock', t.run('worker', 'select public.quote_lock(7500)->>''ok'''), 'true');
  perform t.eq('renew', t.run('worker', 'select public.quote_lock(7500)->>''ok'''), 'true');
  perform t.eq('one event, not one per renewal', (select count(*) from public.quote_events where kind = 'locked')::text, '1');
  perform t.eq('foreign lock', t.run('worker2', 'select (r->>''ok'') || (r->>''lock_name'') from public.quote_lock(7500) r'), 'falseWorker');
  perform t.eq('shown in the row', t.run('worker2', 'select public.quote_get(7500)->''quote''->>''lock_name'''), 'Worker');
  perform t.eq('worker cannot release it', t.run('worker2', 'select public.quote_unlock(7500)->>''ok'''), 'false');
  perform t.err('foreign lock stops a save', 'worker2', t.save(t.u(1), 7500, jsonb_build_array(t.ln(1, 101, 1)), 0), 'QUOTE_LOCKED:Worker');
  perform t.err('also for an approver', 'approver', t.save(t.u(1), 7500, jsonb_build_array(t.ln(1, 101, 1)), 0), 'QUOTE_LOCKED:Worker');
  perform t.eq('approver releases', t.run('approver', 'select public.quote_unlock(7500)->>''ok'''), 'true');
  perform t.run('worker', 'select public.quote_lock(7500)');
  update public.quotes set lock_until = now() - interval '1 second' where number = 7500;
  perform t.eq('expired lock is hidden', t.run('worker2', 'select public.quote_get(7500)->''quote''->>''lock_name'''), null);
  perform t.eq('expired lock is taken', t.run('worker2', 'select public.quote_lock(7500)->>''lock_name'''), 'Worker2');
  perform t.eq('own unlock', t.run('worker2', 'select public.quote_unlock(7500)->>''ok'''), 'true');
  perform t.err('lock cancelled', 'worker', 'select public.quote_lock(7002)', 'QUOTE_CANCELLED');
  perform t.err('lock unknown', 'worker', 'select public.quote_lock(1)', 'QUOTE_NOT_FOUND');
end $$;

-- ======================================================= 5. save: validation --
-- 7500: 1=101x10@12.9  2=101x10@12.9  3=102x3@9  4=free text x1@0  5=103x1@0.33
create function t.all5(p_first jsonb) returns jsonb language sql as $$
  select jsonb_build_array(p_first, t.ln(2, 101, 10), t.ln(3, 102, 3), t.ln(4, 0, 1), t.ln(5, 103, 1)) $$;
create function t.bad(p_name text, p_lines jsonb, p_want text, p_who text default 'worker') returns void language sql as $$
  select t.err(p_name, p_who, t.save(t.u(1), 7500, p_lines, 0), p_want) $$;
do $$
declare b text; one jsonb := t.ln(1, 101, 9);
begin
  perform t.bad('lines null', null, 'QUOTE_BAD_INPUT:lines');
  perform t.bad('lines empty', '[]', 'QUOTE_BAD_INPUT:lines');
  perform t.bad('lines object', '{}', 'QUOTE_BAD_INPUT:lines');
  perform t.bad('lines of numbers', '[1]', 'QUOTE_BAD_INPUT:lines');
  perform t.bad('301 lines', (select jsonb_agg(t.ln(null, 101, 1)) from generate_series(1, 301)), 'QUOTE_BAD_INPUT:lines');
  perform t.bad('unknown src_line', jsonb_build_array(t.ln(9, 101, 1)), 'QUOTE_BAD_INPUT:src_line');
  perform t.bad('src_line twice', jsonb_build_array(one, one), 'QUOTE_BAD_INPUT:src_line');
  perform t.bad('src_line text', '[{"src_line":"1","item_id":101,"quantity":1}]', 'QUOTE_BAD_INPUT:src_line');
  perform t.bad('src_line fraction', '[{"src_line":1.5,"item_id":101,"quantity":1}]', 'QUOTE_BAD_INPUT:src_line');
  perform t.bad('other item on a source line', jsonb_build_array(t.ln(1, 102, 1)), 'QUOTE_BAD_INPUT:item_id');
  perform t.bad('unknown product', jsonb_build_array(t.ln(null, 999, 1)), 'QUOTE_BAD_INPUT:item_id');
  perform t.bad('added free text', jsonb_build_array(t.ln(null, 0, 1)), 'QUOTE_BAD_INPUT:item_id');
  perform t.bad('huge item', jsonb_build_array('{"item_id":99999999999,"quantity":1}'::jsonb), 'QUOTE_BAD_INPUT:item_id');
  foreach b in array array['0', '-1', '1000000.01', '1.005', '1e9', 'null', '"5"'] loop
    perform t.bad('quantity ' || b, format('[{"src_line":1,"item_id":101,"quantity":%s}]', b)::jsonb, 'QUOTE_BAD_INPUT:quantity');
  end loop;
  perform t.bad('free text quantity is fixed', jsonb_build_array(t.ln(4, 0, 2)), 'QUOTE_BAD_INPUT:quantity');
  foreach b in array array['-1', '1000000.01', '1.005', '"5"'] loop
    perform t.bad('price ' || b, format('[{"src_line":1,"item_id":101,"quantity":1,"price_nis":%s}]', b)::jsonb, 'QUOTE_BAD_INPUT:price', 'approver');
  end loop;
  perform t.bad('added line at 0', jsonb_build_array(t.ln(null, 101, 1, 0)), 'QUOTE_BAD_INPUT:price', 'approver');
  perform t.bad('free text price is fixed', jsonb_build_array(t.ln(4, 0, 1, 5)), 'QUOTE_BAD_INPUT:price', 'approver');
  perform t.bad('total over the column', (select jsonb_agg(t.ln(null, 101, 1000000, 1000000)) from generate_series(1, 2)), 'QUOTE_BAD_INPUT:total', 'approver');
  -- S7: price forgery by a worker
  perform t.bad('forged source price', jsonb_build_array(t.ln(1, 101, 9, 1)), 'QUOTE_PRICE_FORBIDDEN:101');
  perform t.bad('forged free text price', jsonb_build_array(t.ln(4, 0, 1, 5)), 'QUOTE_PRICE_FORBIDDEN:0');
  perform t.bad('forged added price', jsonb_build_array(t.ln(null, 103, 1, 1)), 'QUOTE_PRICE_FORBIDDEN:103');
  perform t.bad('removed and added again keeps no old price', jsonb_build_array(t.ln(2, 101, 10), t.ln(null, 103, 1, 0.33)), 'QUOTE_PRICE_FORBIDDEN:103');
  perform t.bad('price for a product without one', jsonb_build_array(t.ln(null, 104, 1, 5)), 'QUOTE_PRICE_FORBIDDEN:104');
  perform t.bad('no real change', t.all5(t.ln(1, 101, 10)), 'QUOTE_NO_CHANGE');
  perform t.bad('no change with prices spelled out', t.all5(t.ln(1, 101, 10, 12.90)), 'QUOTE_NO_CHANGE');
  perform t.err('no change with the same comments', 'worker', t.save(t.u(1), 7500, t.all5(t.ln(1, 101, 10)), 0, E' שורה א\nשורה ב\n'), 'QUOTE_NO_CHANGE');

  b := (select details_hash from public.quotes where number = 7500);
  perform t.err('no id', 'worker', t.save(null, 7500, jsonb_build_array(one), 0), 'QUOTE_BAD_INPUT:id');
  perform t.err('unknown id with a version', 'worker', t.save(t.u(1), 7500, jsonb_build_array(one), 3), 'QUOTE_NOT_FOUND');
  perform t.err('null version', 'worker', t.save(t.u(1), 7500, jsonb_build_array(one), null), 'QUOTE_BAD_INPUT:version');
  perform t.err('stale base hash', 'worker', t.save(t.u(1), 7500, jsonb_build_array(one), 0, null, null, 'old'), 'QUOTE_SOURCE_CHANGED');
  perform t.err('no base hash', 'worker', format('select public.quote_save_correction(%L,''correction'',7500,null,%L,null,null,null,0)', t.u(1), jsonb_build_array(one)), 'QUOTE_BAD_INPUT:base_hash');
  perform t.err('no source', 'worker', format('select public.quote_save_correction(%L,''correction'',null,null,%L,null,null,%L,0)', t.u(1), jsonb_build_array(one), b), 'QUOTE_BAD_INPUT:source_number');
  perform t.err('bad kind', 'worker', format('select public.quote_save_correction(%L,''x'',7500,null,%L,null,null,%L,0)', t.u(1), jsonb_build_array(one), b), 'QUOTE_BAD_INPUT:kind');
  perform t.err('customer mismatch', 'worker', t.save(t.u(1), 7500, jsonb_build_array(one), 0, null, null, null, 400), 'QUOTE_BAD_INPUT:customer');
  perform t.err('comments too long', 'worker', t.save(t.u(1), 7500, jsonb_build_array(one), 0, repeat('א', 501)), 'QUOTE_BAD_INPUT:comments');
  perform t.err('reason too long', 'worker', t.save(t.u(1), 7500, jsonb_build_array(one), 0, null, repeat('א', 501)), 'QUOTE_BAD_INPUT:reason');
  perform t.err('unknown source', 'worker', t.save(t.u(1), 1, jsonb_build_array(one), 0, null, null, 'x'), 'QUOTE_NOT_FOUND');
  perform t.err('source not cached', 'worker', t.save(t.u(1), 7004, jsonb_build_array(one), 0, null, null, 'x'), 'QUOTE_NO_DETAILS');
  perform t.err('source cancelled', 'worker', t.save(t.u(1), 7002, jsonb_build_array(one), 0, null, null, 'x'), 'QUOTE_CANCELLED');
  perform t.err('source closed', 'worker', t.save(t.u(1), 7003, jsonb_build_array(one), 0, null, null, 'x'), 'QUOTE_CLOSED');
  -- kind new
  perform t.err('new: unknown customer', 'worker', t.new(t.u(1), 999, jsonb_build_array(t.ln(null, 101, 1)), 0), 'QUOTE_BAD_INPUT:customer');
  perform t.err('new: inactive customer', 'worker', t.new(t.u(1), 401, jsonb_build_array(t.ln(null, 101, 1)), 0), 'QUOTE_BAD_INPUT:customer');
  perform t.err('new: no customer', 'worker', t.new(t.u(1), null, jsonb_build_array(t.ln(null, 101, 1)), 0), 'QUOTE_BAD_INPUT:customer');
  perform t.err('new: src_line', 'worker', t.new(t.u(1), 367, jsonb_build_array(t.ln(1, 101, 1)), 0), 'QUOTE_BAD_INPUT:src_line');
  perform t.err('new: forged price', 'worker', t.new(t.u(1), 367, jsonb_build_array(t.ln(null, 101, 1, 1)), 0), 'QUOTE_PRICE_FORBIDDEN:101');
  perform t.err('new: with a source', 'worker', format('select public.quote_save_correction(%L,''new'',7500,367,%L,null,null,null,0)', t.u(1), jsonb_build_array(t.ln(null, 101, 1))), 'QUOTE_BAD_INPUT:source_number');
  perform t.err('new: with a hash', 'worker', format('select public.quote_save_correction(%L,''new'',null,367,%L,null,null,''x'',0)', t.u(1), jsonb_build_array(t.ln(null, 101, 1))), 'QUOTE_BAD_INPUT:base_hash');
  perform t.eq('nothing was written by any refusal', (select count(*) from public.quote_corrections)::text, '0');
end $$;

-- ================================================ 6. save, submit, approve --
do $$
declare
  a uuid := t.u(10); r jsonb; n int; base jsonb; v text;
  l1 jsonb := t.all5(t.ln(1, 101, 7)) || jsonb_build_array(t.ln(null, 102, 2));
begin
  perform t.eq('create', t.run('worker', t.save(a, 7500, l1, 0, null, 'תיקון')), format('{"id": "%s", "status": "draft", "version": 1}', a));
  select count(*) into n from public.quote_events;
  perform t.eq('create again (lost answer)', t.run('worker', t.save(a, 7500, l1, 0, null, 'תיקון'))::jsonb->>'version', '1');
  perform t.eq('no event', (select count(*) from public.quote_events)::text, n::text);
  perform t.err('create again, other content', 'worker', t.save(a, 7500, t.all5(t.ln(1, 101, 6)), 0), 'QUOTE_CONFLICT:1');
  r := (select to_jsonb(c) from public.quote_corrections c where id = a);
  perform t.eq('total: 7x12.9 + 129 + 27 + 0 + 0.33 + 2x9.00', r->>'total_nis', '264.63');
  perform t.eq('sources', (select string_agg(x->>'price_source', ',') from jsonb_array_elements(r->'lines') x), 'quote,quote,quote,quote,quote,catalog');
  perform t.eq('added line text is ours', r->'lines'->5->>'description', 'בובה');
  perform t.ok('added line price is rounded', (r->'lines'->5->>'price_nis')::numeric = 9);
  perform t.ok('comments null = keep the source', r->>'comments' is null);
  perform t.ok('full snapshot stored (S2)', r->'base_snapshot' = (select details from public.quotes where number = 7500));
  perform t.eq('event has the change only', (select detail->'lines' from public.quote_events where correction_id = a and kind = 'created')::text,
    '[{"item_id": 101, "price_to": 12.9, "src_line": 1, "price_from": 12.9, "quantity_to": 7, "quantity_from": 10}, {"item_id": 102, "price_to": 9, "src_line": null, "price_from": null, "quantity_to": 2, "quantity_from": null}]');

  perform t.err('one open correction per source', 'worker2', t.save(t.u(11), 7500, l1, 0), 'QUOTE_OPEN_CORRECTION:' || a);
  perform t.err('not yours: save', 'worker2', t.save(a, 7500, l1, 1), 'QUOTE_NOT_YOURS');
  perform t.err('not yours: submit', 'worker2', format('select public.quote_submit(%L,1)', a), 'QUOTE_NOT_YOURS');
  perform t.err('not yours: cancel', 'worker2', format('select public.quote_cancel_correction(%L,1)', a), 'QUOTE_NOT_YOURS');
  perform t.err('not yours: reopen', 'worker2', format('select public.quote_reopen(%L,1)', a), 'QUOTE_NOT_YOURS');
  perform t.err('not yours: rebase', 'worker2', format('select public.quote_rebase(%L,%L,''x'',1)', a, l1), 'QUOTE_NOT_YOURS');
  perform t.err('kind is fixed', 'worker', t.new(a, 367, jsonb_build_array(t.ln(null, 101, 1)), 1), 'QUOTE_BAD_INPUT:kind');
  perform t.err('source is fixed', 'worker', t.save(a, 7001, l1, 1), 'QUOTE_BAD_INPUT:source_number');
  perform t.err('customer is fixed', 'worker', t.save(a, 7500, l1, 1, null, null, null, 400), 'QUOTE_BAD_INPUT:customer');
  perform t.err('wrong base hash on a later save', 'worker', t.save(a, 7500, l1, 1, null, null, 'x'), 'QUOTE_SOURCE_CHANGED');

  -- a manual price: only with `prices`; a worker's save resets it
  perform t.eq('approver sets a price', t.run('approver', t.save(a, 7500, t.all5(t.ln(1, 101, 7, 11.5)), 1))::jsonb->>'version', '2');
  perform t.eq('manual', (select lines->0->>'price_source' || (lines->0->>'price_nis') from public.quote_corrections where id = a), 'manual11.5');
  perform t.eq('creator is unchanged', (select created_name from public.quote_corrections where id = a), 'Worker');
  perform t.err('worker cannot submit a manual price', 'worker', format('select public.quote_submit(%L,2)', a), 'QUOTE_PRICE_FORBIDDEN:101');
  perform t.err('worker resends it', 'worker', t.save(a, 7500, t.all5(t.ln(1, 101, 6, 11.5)), 2), 'QUOTE_PRICE_FORBIDDEN:101');
  perform t.eq('worker save resets it', t.run('worker', t.save(a, 7500, t.all5(t.ln(1, 101, 7)), 2))::jsonb->>'version', '3');
  perform t.eq('back to the quote price', (select lines->0->>'price_source' from public.quote_corrections where id = a), 'quote');
  perform t.eq('same content, right version: no new version', t.run('worker', t.save(a, 7500, t.all5(t.ln(1, 101, 7)), 3))::jsonb->>'version', '3');

  -- missing price
  perform t.run('worker', t.save(a, 7500, t.all5(t.ln(1, 101, 7)) || jsonb_build_array(t.ln(null, 105, 1)), 3));
  perform t.eq('missing', (select lines->5->>'price_source' || coalesce(lines->5->>'price_nis', '-') || total_nis from public.quote_corrections where id = a), 'missing-246.63');

  -- catalogue price changes between save and submit
  perform t.run('worker', t.save(a, 7500, t.all5(t.ln(1, 101, 7)) || jsonb_build_array(t.ln(null, 103, 1)), 4, ''));
  perform t.eq('comments cleared on purpose', (select '[' || comments || ']' from public.quote_corrections where id = a), '[]');
  update public.products set price = 21 where rivhit_id = 103;
  perform t.err('price moved', 'worker', format('select public.quote_submit(%L,5)', a), 'QUOTE_PRICES_CHANGED');
  perform t.eq('nothing written', t.st(a), 'draft:5');
  perform t.eq('saving again refreshes it', t.run('worker', t.save(a, 7500, t.all5(t.ln(1, 101, 7)) || jsonb_build_array(t.ln(null, 103, 1)), 5, ''))::jsonb->>'version', '6');
  perform t.eq('new price', (select lines->5->>'price_nis' from public.quote_corrections where id = a), '21');
  perform t.err('submit stale', 'worker', format('select public.quote_submit(%L,5)', a), 'QUOTE_CONFLICT:6');
  perform t.eq('submit', t.run('worker', format('select public.quote_submit(%L,6)', a))::jsonb->>'status', 'submitted');
  perform t.eq('submit again', t.run('worker', format('select public.quote_submit(%L,6)', a))::jsonb->>'version', '7');
  perform t.err('worker cannot edit a submitted one', 'worker', t.save(a, 7500, l1, 7), 'QUOTE_BAD_STATUS:submitted');
  perform t.eq('approver edits, stays submitted', t.run('approver', t.save(a, 7500, l1 || jsonb_build_array(t.ln(null, 104, 1)), 7))::jsonb->>'status', 'submitted');
  perform t.err('approve needs the version that was seen', 'manager', format('select public.quote_approve(%L,7)', a), 'QUOTE_CONFLICT:8');
  perform t.err('no approval with a missing price', 'manager', format('select public.quote_approve(%L,8)', a), 'QUOTE_PRICE_MISSING:104');
  perform t.run('approver', t.save(a, 7500, l1 || jsonb_build_array(t.ln(null, 104, 1, 5)), 8));
  perform t.err('worker cannot approve', 'worker', format('select public.quote_approve(%L,9)', a), 'QUOTE_FORBIDDEN');
  update public.products set price = 22 where rivhit_id = 102;
  perform t.eq('approve does not look prices up again (S10)', t.run('manager', format('select public.quote_approve(%L,9)', a))::jsonb->>'status', 'approved');
  perform t.eq('approved again', t.run('approver', format('select public.quote_approve(%L,9)', a))::jsonb->>'version', '10');
  perform t.eq('first approver stays', (select approved_name || total_nis from public.quote_corrections where id = a), 'Manager269.63');
  -- withdraw, and the repeat of the withdraw must not fall to draft
  perform t.err('worker cannot withdraw', 'worker', format('select public.quote_reopen(%L,10)', a), 'QUOTE_FORBIDDEN');
  perform t.err('worker cannot cancel an approved one', 'worker', format('select public.quote_cancel_correction(%L,10)', a), 'QUOTE_FORBIDDEN');
  perform t.eq('withdraw', t.run('approver', format('select public.quote_reopen(%L,10)', a))::jsonb->>'status', 'submitted');
  perform t.eq('withdraw again', t.run('approver', format('select public.quote_reopen(%L,10)', a))::jsonb->>'status', 'submitted');
  perform t.ok('approval cleared', (select approved_by is null and approved_name is null and approved_at is null from public.quote_corrections where id = a));
  perform t.err('someone else with the old version', 'manager', format('select public.quote_reopen(%L,10)', a), 'QUOTE_CONFLICT:11');
  -- reject -> fix -> submit
  perform t.err('reject needs a reason', 'approver', format('select public.quote_reject(%L,'' '',11)', a), 'QUOTE_BAD_INPUT:reason');
  perform t.err('worker cannot reject', 'worker', format('select public.quote_reject(%L,''לא'',11)', a), 'QUOTE_FORBIDDEN');
  perform t.eq('reject', t.run('approver', format('select public.quote_reject(%L,''לא טוב'',11)', a))::jsonb->>'status', 'rejected');
  perform t.eq('reject again', t.run('approver', format('select public.quote_reject(%L,''לא טוב'',11)', a))::jsonb->>'version', '12');
  perform t.eq('worker sees why', t.run('worker', 'select x->>''reject_reason'' from public.quotes_mine() x'), 'לא טוב');
  perform t.eq('others do not see it in theirs', t.run('worker2', 'select count(*) from public.quotes_mine()'), '0');
  perform t.eq('a second correction may start after a reject', t.try('worker2', t.save(t.u(11), 7500, l1, 0)), 'OK');
  perform t.err('then the first cannot reopen', 'worker', format('select public.quote_reopen(%L,12)', a), 'QUOTE_OPEN_CORRECTION:' || t.u(11));
  perform t.err('nor be rebased', 'worker', format('select public.quote_rebase(%L,%L,%L,12)', a, l1, (select details_hash from public.quotes where number = 7500)), 'QUOTE_OPEN_CORRECTION:' || t.u(11));
  perform t.eq('cancel the second', t.run('worker2', format('select public.quote_cancel_correction(%L,1)', t.u(11)))::jsonb->>'status', 'cancelled');
  perform t.eq('cancel again', t.run('worker2', format('select public.quote_cancel_correction(%L,1)', t.u(11)))::jsonb->>'version', '2');
  perform t.eq('reopen', t.run('worker', format('select public.quote_reopen(%L,12)', a))::jsonb->>'status', 'draft');
  perform t.eq('reopen again', t.run('worker', format('select public.quote_reopen(%L,12)', a))::jsonb->>'version', '13');
  perform t.eq('lines are kept', (select jsonb_array_length(lines)::text from public.quote_corrections where id = a), '7');

  -- the source changes in Rivhit: stale draft, then rebase
  base := t.details(367, '[[1,103,"מכונית",1,0.33],[2,101,"כדור",12,12.9],[3,102,"בובה",3,9]]', '{"comments":"חדש"}');
  perform t.store(7500, base);
  r := t.run('worker', format('select public.quote_correction_get(%L)', a))::jsonb;
  perform t.ok('source_changed', (r->>'source_changed')::boolean);
  perform t.ok('correction_get has no private field', r::text not like '%512345678%' and r::text not like '%רחוב סודי%' and not (r->'correction' ? 'base_snapshot'));
  perform t.eq('base_lines are the old ones', jsonb_array_length(r->'base_lines')::text, '5');
  perform t.run('worker', t.save(a, 7500, t.all5(t.ln(1, 101, 7)), 13, null, null, (select base_hash from public.quote_corrections where id = a)));
  perform t.err('submit on a changed source', 'worker', format('select public.quote_submit(%L,14)', a), 'QUOTE_SOURCE_CHANGED');
  l1 := jsonb_build_array(t.ln(1, 103, 1), t.ln(2, 101, 7), t.ln(3, 102, 3));
  perform t.err('rebase on an old hash', 'worker', format('select public.quote_rebase(%L,%L,''old'',14)', a, l1), 'QUOTE_SOURCE_CHANGED');
  perform t.err('rebase stale version', 'worker', format('select public.quote_rebase(%L,%L,%L,13)', a, l1, t.hash(base)), 'QUOTE_CONFLICT:14');
  perform t.err('rebase validates lines', 'worker', format('select public.quote_rebase(%L,%L,%L,14)', a, jsonb_build_array(t.ln(1, 101, 7)), t.hash(base)), 'QUOTE_BAD_INPUT:item_id');
  perform t.err('rebase forged price', 'worker', format('select public.quote_rebase(%L,%L,%L,14)', a, jsonb_build_array(t.ln(2, 101, 7, 1)), t.hash(base)), 'QUOTE_PRICE_FORBIDDEN:101');
  perform t.err('rebase without change', 'worker', format('select public.quote_rebase(%L,%L,%L,14)', a, jsonb_build_array(t.ln(1, 103, 1), t.ln(2, 101, 12), t.ln(3, 102, 3)), t.hash(base)), 'QUOTE_NO_CHANGE');
  perform t.err('rebase: comments too long', 'worker', format('select public.quote_rebase(%L,%L,%L,14,%L)', a, l1, t.hash(base), repeat('x', 501)), 'QUOTE_BAD_INPUT:comments');
  perform t.err('rebase: the source''s own comments are no change', 'worker', format('select public.quote_rebase(%L,%L,%L,14,%L)', a, jsonb_build_array(t.ln(1, 103, 1), t.ln(2, 101, 12), t.ln(3, 102, 3)), t.hash(base), ' חדש '), 'QUOTE_NO_CHANGE');
  -- A comment typed after the last save is a change of its own. Tried and undone.
  begin
    r := t.run('worker', format('select public.quote_rebase(%L,%L,%L,14,%L)', a, jsonb_build_array(t.ln(1, 103, 1), t.ln(2, 101, 12), t.ln(3, 102, 3)), t.hash(base), 'לדחוף'))::jsonb;
    if r->>'version' = '15' and (select comments = 'לדחוף' from public.quote_corrections where id = a)
       and t.run('worker', format('select public.quote_rebase(%L,%L,%L,14,%L)', a, jsonb_build_array(t.ln(1, 103, 1), t.ln(2, 101, 12), t.ln(3, 102, 3)), t.hash(base), 'לדחוף'))::jsonb->>'version' = '15'
       and t.try('worker', format('select public.quote_rebase(%L,%L,%L,14,%L)', a, jsonb_build_array(t.ln(1, 103, 1), t.ln(2, 101, 12), t.ln(3, 102, 3)), t.hash(base), 'אחר')) = 'QUOTE_CONFLICT:15'
    then raise exception 'comment rebase works'; end if;
    raise exception 'comment rebase is broken';
  exception when raise_exception then
    v := sqlerrm;
  end;
  perform t.eq('rebase with only a comment', v, 'comment rebase works');
  perform t.eq('rebase', t.run('worker', format('select public.quote_rebase(%L,%L,%L,14)', a, l1, t.hash(base)))::jsonb->>'version', '15');
  perform t.eq('rebase again (lost answer)', t.run('worker', format('select public.quote_rebase(%L,%L,%L,14)', a, l1, t.hash(base)))::jsonb->>'version', '15');
  perform t.ok('new snapshot and hash', (select base_hash = t.hash(base) and base_snapshot = base and status = 'draft' from public.quote_corrections where id = a));
  perform t.eq('submit after the rebase', t.run('worker', format('select public.quote_submit(%L,15)', a))::jsonb->>'status', 'submitted');
  update public.quotes set is_closed = true where number = 7500;
  perform t.err('approve: source closed', 'approver', format('select public.quote_approve(%L,16)', a), 'QUOTE_SOURCE_CHANGED');
  update public.quotes set is_closed = false, is_cancelled = true where number = 7500;
  perform t.err('approve: source cancelled', 'approver', format('select public.quote_approve(%L,16)', a), 'QUOTE_SOURCE_CHANGED');
  update public.quotes set is_cancelled = false where number = 7500;
  perform t.eq('worker takes a submitted one back', t.run('worker', format('select public.quote_reopen(%L,16)', a))::jsonb->>'status', 'draft');
  -- another customer on the source: the correction cannot follow it
  perform t.store(7500, t.details(400, '[[1,103,"מכונית",1,0.33]]'));
  perform t.err('rebase to another customer', 'worker', format('select public.quote_rebase(%L,%L,%L,17)', a, jsonb_build_array(t.ln(1, 103, 2)),
    (select details_hash from public.quotes where number = 7500)), 'QUOTE_BAD_INPUT:customer');
  perform t.store(7500, base);
  -- immutable columns, whoever writes
  begin update public.quote_corrections set customer_id = 400 where id = a; perform t.ok('customer_id fixed', false);
  exception when raise_exception then perform t.ok('customer_id fixed [' || sqlerrm || ']', sqlerrm not like 'FAIL%'); end;
end $$;

-- approval not required; and settings
do $$
declare a uuid := t.u(20); g text := 'select public.quotes_set_settings(%s)'; s0 jsonb;
begin
  perform t.err('settings: manager', 'manager', format(g, 'true'), 'QUOTE_FORBIDDEN');
  perform t.err('settings: approver', 'approver', format(g, 'true'), 'QUOTE_FORBIDDEN');
  s0 := t.run('owner', format(g, 'null,null,null,null'))::jsonb;
  perform t.ok('ships closed (S1)', s0->>'writes_enabled' = 'false' and s0->'allowed_customer_ids' = '[367]');
  perform t.ok('all nulls change nothing', t.run('owner', format(g, ''))::jsonb = s0 and not exists (select 1 from public.quote_events where kind = 'settings_changed'));
  perform t.err('null inside the list', 'owner', format(g, 'null,null,array[367,null]'), 'QUOTE_BAD_INPUT:allowed_customer_ids');
  perform t.err('zero inside the list', 'owner', format(g, 'null,null,array[0]'), 'QUOTE_BAD_INPUT:allowed_customer_ids');
  perform t.err('list and everyone together', 'owner', format(g, 'null,null,array[367],true'), 'QUOTE_BAD_INPUT:allowed_customer_ids');
  perform t.eq('nobody', t.run('owner', format(g, 'null,null,''{}'''))::jsonb->>'allowed_customer_ids', '[]');
  perform t.eq('null leaves nobody', t.run('owner', format(g, 'true,null,null'))::jsonb->>'allowed_customer_ids', '[]');
  perform t.eq('everyone only when asked', t.run('owner', format(g, 'null,null,null,true'))::jsonb->>'allowed_customer_ids', null);
  perform t.eq('back to a list', t.run('owner', format(g, 'null,false,array[400,367,367]'))::jsonb->>'allowed_customer_ids', '[367, 400]');
  perform t.eq('events', (select count(*) from public.quote_events where kind = 'settings_changed')::text, '4');
  perform t.err('worker cannot stop', 'worker', 'select public.quotes_stop(''x'')', 'QUOTE_FORBIDDEN');
  perform t.eq('approver stops everything', t.run('approver', 'select public.quotes_stop(''תקלה'')')::jsonb->>'writes_enabled', 'false');
  -- new quote, straight to approved
  perform t.run('worker', t.new(a, 367, jsonb_build_array(t.ln(null, 101, 2), t.ln(null, 101, 3)), 0, 'שלום'));
  perform t.eq('new: name from the card', (select customer_name || total_nis || comments from public.quote_corrections where id = a), 'לקוח בדיקה64.50שלום');
  perform t.eq('auto approve', t.run('worker', format('select public.quote_submit(%L,1)', a))::jsonb->>'status', 'approved');
  perform t.eq('auto approve again', t.run('worker', format('select public.quote_submit(%L,1)', a))::jsonb->>'version', '2');
  perform t.ok('marked as such', (select approved_by is null and approved_name = 'ללא אישור' from public.quote_corrections where id = a));
  perform t.err('worker cannot withdraw it', 'worker', format('select public.quote_reopen(%L,2)', a), 'QUOTE_FORBIDDEN');
  perform t.run('owner', format(g, 'null,true,array[367]'));
  delete from public.quote_settings;
  perform t.run('worker', t.new(t.u(21), 367, jsonb_build_array(t.ln(null, 101, 3), t.ln(null, 101, 2)), 0));
  perform t.eq('no settings row: approval IS required', t.run('worker', format('select public.quote_submit(%L,1)', t.u(21)))::jsonb->>'status', 'submitted');
  perform t.eq('no settings row: nothing is due', (select count(*) from public.quotes_due())::text, '0');
  perform t.run('owner', format(g, ''));
  perform t.eq('duplicate, other order', t.run('worker', format('select public.quote_correction_get(%L)->>''duplicate_of''', t.u(21))), a::text);
  perform t.ok('new has no source', t.run('worker', format('select public.quote_correction_get(%L)', a))::jsonb @> '{"source_changed": false, "base_lines": [], "base_hash": null}');
  update public.quote_corrections set created_at = now() - interval '25 hours' where id = a;
  perform t.eq('not after 24 hours', t.run('worker', format('select public.quote_correction_get(%L)->>''duplicate_of''', t.u(21))), null);
  perform t.run('worker', format('select public.quote_cancel_correction(%L,2)', t.u(21)));
end $$;

-- ============================================= 7. every status x every RPC --
-- c = creator (worker), a = approver. Expected: resulting status or error.
do $$
declare
  a uuid := t.u(30); st text; r record; v text; sql text; h text; lines jsonb := jsonb_build_array(t.ln(1, 101, 5));
begin
  perform t.store(7600, t.details(367, '[[1,101,"כדור",10,12.9],[2,102,"בובה",3,9]]'));
  h := (select details_hash from public.quotes where number = 7600);
  for r in select * from (values
    --            status             submit_c     approve_a     reject_a      reopen_c     reopen_a     cancel_c     cancel_a     retry_a      rebase_c     save_a
    ('draft',           'submitted', 'BAD',       'BAD',       'draft',     'draft',     'cancelled', 'cancelled', 'BAD',       'draft',     'draft'),
    ('submitted',       'submitted', 'approved',  'rejected',  'draft',     'draft',     'cancelled', 'cancelled', 'BAD',       'draft',     'submitted'),
    ('rejected',        'BAD',       'BAD',       'BAD',       'draft',     'draft',     'cancelled', 'cancelled', 'BAD',       'draft',     'BAD'),
    ('approved',        'BAD',       'approved',  'BAD',       'FORBIDDEN', 'submitted', 'FORBIDDEN', 'cancelled', 'BAD',       'BAD',       'BAD'),
    ('sending',         'SENDING',   'SENDING',   'SENDING',   'SENDING',   'SENDING',   'SENDING',   'SENDING',   'SENDING',   'SENDING',   'SENDING'),
    ('unknown',         'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'BAD'),
    ('created',         'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'BAD'),
    ('needs_attention', 'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'unknown',   'BAD',       'BAD'),
    ('failed',          'BAD',       'BAD',       'BAD',       'draft',     'draft',     'cancelled', 'cancelled', 'approved',  'draft',     'BAD'),
    ('done',            'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'BAD'),
    ('cancelled',       'BAD',       'BAD',       'BAD',       'BAD',       'BAD',       'cancelled', 'cancelled', 'BAD',       'BAD',       'BAD')
  ) x(st, submit_c, approve_a, reject_a, reopen_c, reopen_a, cancel_c, cancel_a, retry_a, rebase_c, save_a) loop
    for st, sql, v in select * from (values
      ('worker',   format('select public.quote_submit(%L,5)', a), r.submit_c),
      ('approver', format('select public.quote_approve(%L,5)', a), r.approve_a),
      ('approver', format('select public.quote_reject(%L,''לא'',5)', a), r.reject_a),
      ('worker',   format('select public.quote_reopen(%L,5)', a), r.reopen_c),
      ('approver', format('select public.quote_reopen(%L,5)', a), r.reopen_a),
      ('worker',   format('select public.quote_cancel_correction(%L,5)', a), r.cancel_c),
      ('approver', format('select public.quote_cancel_correction(%L,5)', a), r.cancel_a),
      ('approver', format('select public.quote_retry(%L,5)', a), r.retry_a),
      ('worker',   format('select public.quote_rebase(%L,%L,%L,5)', a, jsonb_build_array(t.ln(1, 101, 6)), h), r.rebase_c),
      ('approver', t.save(a, 7600, jsonb_build_array(t.ln(1, 101, 6)), 5), r.save_a)) y loop
      delete from public.quote_corrections where id = a;
      insert into public.quote_corrections (id, kind, source_number, customer_id, base_hash, base_snapshot, lines, total_nis, status, version, created_by, created_name,
          approved_by, approved_name, request_ref, order_marker, new_payload, expected, last_error, attempts, new_started_at, new_number)
        select a, 'correction', 7600, 367, h, q.details, public._quote_fill_lines(lines, q.details, false), 64.5, r.st, 5, p.id, 'Worker',
          case when r.st = 'approved' then p.id end, case when r.st = 'approved' then 'X' end, t.u(1), 'KT-TEST0001', '{}', '{}', 'E', 3,
          case when r.st in ('unknown', 'created', 'needs_attention', 'done') then now() end, case when r.st in ('created', 'done') then 7601 end
        from public.quotes q, t.people p where q.number = 7600 and p.who = 'worker';
      perform t.eq(format('%s: %s as %s', r.st, substring(sql from 'quote_[a-z_]+'), st), t.try(st, sql),
        case v when 'BAD' then 'QUOTE_BAD_STATUS:' || r.st when 'SENDING' then 'QUOTE_SENDING' when 'FORBIDDEN' then 'QUOTE_FORBIDDEN' else 'OK' end);
      perform t.eq(format('%s: %s as %s, result', r.st, substring(sql from 'quote_[a-z_]+'), st), t.st(a),
        case when v in ('BAD', 'SENDING', 'FORBIDDEN') or v = r.st and not (v = 'draft' and sql like '%rebase%') and not (sql like '%save%') then r.st || ':5' else v || ':6' end);
      if v <> r.st and v not in ('BAD', 'SENDING', 'FORBIDDEN') then
        perform t.ok(format('%s: %s logged', r.st, sql), exists (select 1 from public.quote_events e where e.correction_id = a and e.detail->>'from' = r.st and e.detail->>'to' = v));
      end if;
      if v in ('draft', 'submitted') and r.st in ('failed', 'approved') or v = 'approved' and r.st = 'failed' then
        perform t.ok(r.st || ' -> ' || v || ' clears refs, marker, attempts', (select request_ref is null and order_marker is null and new_payload is null
          and expected is null and last_error is null and attempts = 0 from public.quote_corrections where id = a));
      end if;
      if r.st = 'needs_attention' and v = 'unknown' then
        perform t.ok('retry keeps ref, marker, payload and last_error', (select request_ref = t.u(1) and order_marker = 'KT-TEST0001' and new_payload is not null
          and last_error = 'E' and attempts = 0 from public.quote_corrections where id = a));
      end if;
    end loop;
  end loop;
  -- retry with a number goes to created; a live resolve blocks it; a changed source refuses a failed one
  update public.quote_corrections set status = 'needs_attention', new_started_at = now(), new_number = 7601, claim_token = t.u(2), claimed_at = now(), version = 5 where id = a;
  perform t.err('retry during a resolve', 'approver', format('select public.quote_retry(%L,5)', a), 'QUOTE_SENDING');
  update public.quote_corrections set claimed_at = now() - interval '11 minutes' where id = a;
  perform t.err('retry stale', 'approver', format('select public.quote_retry(%L,4)', a), 'QUOTE_CONFLICT:5');
  perform t.eq('retry -> created', t.run('approver', format('select public.quote_retry(%L,5)', a))::jsonb->>'status', 'created');
  perform t.ok('two_open', t.run('worker', 'select x->>''two_open'' from public.quotes_mine() x where x->>''id'' = ''' || a || '''')::boolean);
  perform t.eq('pending lists it', t.run('worker', format('select count(*) from jsonb_array_elements(public.quotes_pending()->''corrections'') x where x->>''id'' = %L', a)), '1');
  perform t.err('worker cannot retry', 'worker', format('select public.quote_retry(%L,6)', a), 'QUOTE_FORBIDDEN');
  update public.quote_corrections set status = 'failed', new_started_at = null, new_number = null, base_hash = 'old', version = 5 where id = a;
  perform t.err('retry of a failed one on a changed source', 'approver', format('select public.quote_retry(%L,5)', a), 'QUOTE_SOURCE_CHANGED');
  delete from public.quote_corrections where id = a;
end $$;

-- table CHECKs: no direct write can break the meaning of a status
do $$
declare s text; k text; n text; c text;
begin
  for s, k, n, c in select * from (
      select z, 'now()', 'null', 'quote_corrections_no_document_check' from unnest(array['draft', 'submitted', 'approved', 'rejected', 'failed']) z
      union all select z, 'null', '1', 'quote_corrections_no_document_check' from unnest(array['draft', 'submitted', 'approved', 'rejected', 'failed']) z
      union all select z, 'null', '1', 'quote_corrections_started_check' from unnest(array['unknown', 'created', 'needs_attention']) z
      union all select z, 'now()', 'null', 'quote_corrections_number_check' from unnest(array['created', 'done']) z
      union all values ('lost', 'null', 'null', 'quote_corrections_status_check')) x loop
    begin
      execute format('insert into public.quote_corrections (id, kind, customer_id, lines, created_by, status, new_started_at, new_number)
        values (%L, ''new'', 367, ''[]'', %L, %L, %s, %s)', t.u(40), t.u(1), s, k, n);
      raise exception 'FAIL: % started=% number=% was accepted', s, k, n;
    exception when check_violation then perform t.ok(s || ' refused by ' || c, sqlerrm like '%' || c || '%'); end;
  end loop;
  for k, n, c in values ('new', '7600', 'null'), ('new', 'null', '''h'''), ('correction', 'null', '''h'''), ('correction', '7600', 'null') loop
    begin
      execute format('insert into public.quote_corrections (id, kind, source_number, base_hash, base_snapshot, customer_id, lines, created_by)
        values (%L, %L, %s, %s, %s, 367, ''[]'', %L)', t.u(40), k, n, c, case when c = 'null' then 'null' else '''{}''' end, t.u(1));
      raise exception 'FAIL: kind % source % hash % was accepted', k, n, c;
    exception when check_violation then perform t.ok('source check', sqlerrm like '%quote_corrections_source_check%'); end;
  end loop;
end $$;

-- ================================================================ 8. engine --
create function t.try_val(p_who text, p_sql text) returns text language plpgsql as $$
begin return t.run(p_who, p_sql); exception when others then return sqlerrm; end $$;
create function t.upd(p_id uuid, p_token uuid, p_patch jsonb, p_event text default 'step', p_detail jsonb default '{}') returns text language sql as
  $$ select t.try_val('service', format('select public.quotes_engine_update(%L,%L,%L,%L,%L)', p_id, p_token, p_patch, p_event, p_detail)) $$;
do $$
declare
  a uuid := t.u(50); b uuid := t.u(51); k1 uuid := t.u(901); k2 uuid := t.u(902); r jsonb; due text := format('select string_agg(x::text, '','') from public.quotes_due() x where x <> %L', t.u(20));  -- 20 waits on purpose for section 9
  proof jsonb := jsonb_build_object('request_ref', t.u(801), 'order_marker', 'KT-AAAA2222', 'new_payload', '{"x":1}'::jsonb, 'expected', '{"y":2}'::jsonb, 'new_started_at', now());
begin
  perform t.run('worker', t.save(a, 7600, jsonb_build_array(t.ln(1, 101, 5)), 0));
  perform t.eq('a draft cannot be claimed', t.run('service', format('select public.quotes_claim(%L,%L,''send'')', a, k1)), null);
  perform t.run('worker', format('select public.quote_submit(%L,1)', a));
  perform t.run('manager', format('select public.quote_approve(%L,2)', a));
  perform t.eq('sending is off: not due', t.run('service', due), null);
  perform t.run('owner', 'select public.quotes_set_settings(true,null,''{400}'')');
  perform t.eq('customer not allowed: not due', t.run('service', due), null);
  perform t.run('owner', 'select public.quotes_set_settings(true,null,''{}'')');
  perform t.eq('nobody allowed: not due', t.run('service', due), null);
  perform t.run('owner', 'select public.quotes_set_settings(true,null,''{367}'')');
  perform t.eq('due', t.run('service', due), a::text);
  perform t.run('owner', 'select public.quotes_set_settings(null,null,null,true)');
  perform t.eq('everyone: due', t.run('service', due), a::text);

  perform t.eq('no token', t.run('service', format('select public.quotes_claim(%L,null,''send'')', a)), null);
  perform t.eq('resolve does not take an approved one', t.run('service', format('select public.quotes_claim(%L,%L,''resolve'')', a, k1)), null);
  perform t.err('bad p_for', 'service', format('select public.quotes_claim(%L,%L,''x'')', a, k1), 'QUOTE_BAD_INPUT:for');
  r := t.run('service', format('select public.quotes_claim(%L,%L,''send'')', a, k1))::jsonb;
  perform t.ok('claim gives the whole row', r->>'status' = 'sending' and r->'base_snapshot'->>'customer_id_number' = '512345678');
  perform t.eq('second claim', t.run('service', format('select public.quotes_claim(%L,%L,''send'')', a, k2)), null);
  perform t.eq('claimed: not due', t.run('service', due), null);
  perform t.eq('wrong token', t.upd(a, k2, '{"attempts":1}'), 'false');
  perform t.eq('null token', t.upd(a, null, '{"attempts":1}'), 'false');
  perform t.eq('unknown id', t.upd(t.u(98), k1, '{"attempts":1}'), 'false');
  perform t.eq('not whitelisted', t.upd(a, k1, '{"lines":[]}'), 'QUOTE_BAD_INPUT:patch.lines');
  perform t.eq('customer is not whitelisted', t.upd(a, k1, '{"customer_id":1}'), 'QUOTE_BAD_INPUT:patch.customer_id');
  perform t.eq('claim cannot be handed over', t.upd(a, k1, jsonb_build_object('claim_token', k2)), 'QUOTE_BAD_INPUT:patch.claim_token');
  perform t.eq('engine cannot say done', t.upd(a, k1, '{"status":"done"}'), 'QUOTE_BAD_INPUT:patch.status');
  perform t.eq('nor draft', t.upd(a, k1, '{"status":"draft"}'), 'QUOTE_BAD_INPUT:patch.status');
  perform t.eq('no start without the whole proof (S6)', t.upd(a, k1, proof - 'new_payload'), 'QUOTE_BAD_INPUT:patch.new_started_at');
  -- release to approved, claim again
  perform t.eq('release', t.upd(a, k1, '{"status":"approved","last_error":"SENDING_OFF","claim_token":null}'), 'true');
  perform t.ok('released', (select status = 'approved' and claim_token is null and claimed_at is null and attempts = 0 from public.quote_corrections where id = a));
  perform t.eq('after the release', t.upd(a, k1, '{"attempts":1}'), 'false');
  perform t.run('service', format('select public.quotes_claim(%L,%L,''send'')', a, k1));
  perform t.eq('proof', t.upd(a, k1, proof, 'new_started', '{"customer_id_number":"512345678","deep":[{"customer_address":"רחוב סודי","ok":1}],"new_payload":{"x":1},"triggered_by":"bbbbbbbb-0000-0000-0000-000000000001"}'), 'true');
  perform t.eq('event is cleaned and names the person', (select actor_name || (detail - 'version')::text from public.quote_events where kind = 'new_started'),
    'Approver{"deep": [{"ok": 1}], "triggered_by": "bbbbbbbb-0000-0000-0000-000000000001"}');
  perform t.eq('payload is frozen', t.upd(a, k1, '{"new_payload":{"x":2}}'), 'QUOTE_BAD_INPUT:patch.new_payload');
  perform t.eq('ref is frozen', t.upd(a, k1, jsonb_build_object('request_ref', t.u(3))), 'QUOTE_BAD_INPUT:patch.request_ref');
  perform t.eq('marker is frozen', t.upd(a, k1, '{"order_marker":"KT-ZZZZ2222"}'), 'QUOTE_BAD_INPUT:patch.order_marker');
  perform t.eq('proof cannot be dropped', t.upd(a, k1, '{"new_started_at":null,"status":"approved"}'), 'QUOTE_BAD_INPUT:patch.new_started_at');
  perform t.ok('failed with a possible document', t.upd(a, k1, '{"status":"failed"}') like '%no_document_check%');
  perform t.ok('back to approved with a possible document', t.upd(a, k1, '{"status":"approved"}') like '%no_document_check%');
  perform t.ok('created needs a number', t.upd(a, k1, '{"status":"created"}') like '%number_check%');
  -- crash: ten minutes later another run takes it, the old token is dead
  update public.quote_corrections set claimed_at = now() - interval '11 minutes' where id = a;
  perform t.run('approver', 'select public.quotes_stop(null)');
  perform t.eq('a crashed run is due even when sending is off', t.run('service', due), a::text);
  perform t.ok('taken over', t.run('service', format('select public.quotes_claim(%L,%L,''send'')', a, k2)) is not null);
  perform t.eq('old run is refused', t.upd(a, k1, '{"new_number":7601}'), 'false');
  perform t.eq('number', t.upd(a, k2, '{"new_number":7601,"status":"created"}'), 'true');
  perform t.eq('number never changes', t.upd(a, k2, '{"new_number":7602}'), 'QUOTE_BAD_INPUT:patch.new_number');
  perform t.eq('number is never lost', t.upd(a, k2, '{"new_number":null}'), 'QUOTE_BAD_INPUT:patch.new_number');
  perform t.err('worker cannot reach the engine', 'worker', format('select public.quotes_engine_update(%L,%L,''{}'',null,null)', a, k2), 'permission denied for function quotes_engine_update');
  perform t.eq('release created', t.upd(a, k2, '{"claim_token":null}', null), 'true');
  perform t.eq('created but off: not due', t.run('service', due), null);
  perform t.run('owner', 'select public.quotes_set_settings(true)');
  perform t.eq('created: due', t.run('service', due), a::text);
  -- resolve
  r := t.run('service', format('select public.quotes_claim(%L,%L,''resolve'')', a, k1))::jsonb;
  perform t.eq('resolve keeps status and version', r->>'status' || (r->>'version'), 'created' || (select version from public.quote_corrections where id = a));
  perform t.eq('finish: source still open', t.try('service', format('select public.quotes_finish_correction(%L,%L,%L,''n'',%L,''s'')', a, k1, t.details(367, '[[1,101,"כדור",5,12.9]]'), t.details(367, '[[1,101,"כדור",10,12.9]]'))), 'QUOTE_BAD_INPUT:source_details');
  perform t.eq('finish: no source given', t.try('service', format('select public.quotes_finish_correction(%L,%L,%L,''n'',null,null)', a, k1, t.details(367, '[[1,101,"כדור",5,12.9]]'))), 'QUOTE_BAD_INPUT:source_details');
  perform t.eq('finish: new document cancelled', t.try('service', format('select public.quotes_finish_correction(%L,%L,%L,''n'',null,null)', a, k1, t.details(367, '[[1,101,"כדור",5,12.9]]', '{"is_cancelled":true}'))), 'QUOTE_BAD_INPUT:new_details');
  perform t.eq('finish: a reversal is never the new quote', t.try('service', format('select public.quotes_finish_correction(%L,%L,%L,''n'',null,null)', a, k1, t.details(367, '[[1,101,"כדור",-5,12.9]]', '{"is_closed":true,"comments":"ביטול הצעת מחיר מספר 7600\nx"}'))), 'QUOTE_BAD_INPUT:new_details');
  perform t.eq('finish: wrong token', t.run('service', format('select public.quotes_finish_correction(%L,%L,''{}'',''n'',null,null)', a, k2)), 'false');
  perform t.eq('resolve -> cancelled', t.upd(a, k1, '{"status":"cancelled","resolve_note":"בוטל","claim_token":null}', 'resolved', '{"by":"bbbbbbbb-0000-0000-0000-000000000001"}'), 'true');
  perform t.eq('the person who resolved is in the history', (select actor_name from public.quote_events where kind = 'resolved'), 'Approver');
  perform t.ok('closed', (select finished_at is not null and claim_token is null from public.quote_corrections where id = a));
  -- definite refusal
  perform t.run('worker', t.save(b, 7600, jsonb_build_array(t.ln(1, 101, 5)), 0));
  perform t.run('worker', format('select public.quote_submit(%L,1)', b)); perform t.run('manager', format('select public.quote_approve(%L,2)', b));
  perform t.run('service', format('select public.quotes_claim(%L,%L,''send'')', b, k1));
  perform t.upd(b, k1, proof || jsonb_build_object('order_marker', 'KT-BBBB2222'));
  perform t.eq('a definite refusal may clear the proof', t.upd(b, k1, '{"status":"failed","new_started_at":null,"last_error":"סירוב","claim_token":null}'), 'true');
  perform t.err('failed: source is free again', 'worker2', t.save(t.u(52), 7600, jsonb_build_array(t.ln(1, 101, 4)), 0, null, null, 'x'), 'QUOTE_SOURCE_CHANGED');
  perform t.run('worker', format('select public.quote_cancel_correction(%L,%s)', b, (select version from public.quote_corrections where id = b)));
end $$;

-- ================================================================ 9. finish --
do $$
declare
  a uuid := t.u(60); k uuid := t.u(903); src jsonb; new jsonb; l jsonb; r jsonb; ver int;
begin
  -- 1 equal, 2 more, 3 less, 4 less but few picked, 5 removed (picked), 6 removed (missing), 7 free text, 8 missing, 9 unmarked, 10 partial == new quantity
  src := t.details(367, '[[1,101,"כדור",10,12.9],[2,101,"כדור",4,12.9],[3,102,"בובה",9,9],[4,102,"בובה גדולה",9,9],[5,103,"מכונית",6,20],[6,103,"מכונית קטנה",2,20],
    [7,0,"הערה",1,0],[8,101,"כדור כחול",3,10],[9,102,"בובה שחורה",1,9],[10,103,"משאית",8,20]]');
  perform t.store(7700, src);
  perform t.mark('worker', 7700, 1, 101, 10, 'picked', null, 'מדף 3', 0);
  perform t.mark('worker', 7700, 2, 101, 4, 'picked', null, null, 0);
  perform t.mark('worker', 7700, 3, 102, 9, 'picked', null, 'כאן', 0);
  perform t.mark('worker', 7700, 4, 102, 9, 'partial', 2, null, 0);
  perform t.mark('worker', 7700, 5, 103, 6, 'partial', 2.5, null, 0);
  perform t.mark('worker', 7700, 6, 103, 2, 'missing', null, null, 0);
  perform t.mark('worker', 7700, 8, 101, 3, 'missing', null, null, 0);
  perform t.mark('worker', 7700, 10, 103, 8, 'partial', 5, null, 0);
  select version into ver from public.quotes where number = 7700;
  perform t.run('worker', format('select public.quote_set_pick_status(7700,''picked'',%s)', ver));
  perform t.run('worker', format('select public.quote_set_note(7700,''לקוח מחכה'',%s)', ver + 1));
  l := jsonb_build_array(t.ln(null, 103, 2), t.ln(1, 101, 10), t.ln(2, 101, 6), t.ln(3, 102, 5), t.ln(4, 102, 7), t.ln(7, 0, 1), t.ln(8, 101, 3), t.ln(9, 102, 1), t.ln(10, 103, 5));
  perform t.run('worker', t.save(a, 7700, l, 0));
  perform t.eq('stored in document order, added last', (select string_agg(coalesce(x->>'src_line', '+'), ',' order by o) from public.quote_corrections c, jsonb_array_elements(c.lines) with ordinality e(x, o) where c.id = a),
    '1,2,3,4,7,8,9,10,+');
  perform t.run('worker', format('select public.quote_submit(%L,1)', a)); perform t.run('manager', format('select public.quote_approve(%L,2)', a));
  perform t.run('service', format('select public.quotes_claim(%L,%L,''send'')', a, k));
  perform t.upd(a, k, jsonb_build_object('request_ref', t.u(803), 'order_marker', 'KT-CCCC2222', 'new_payload', '{}'::jsonb, 'expected', '{"e":1}'::jsonb, 'new_started_at', now()));
  perform t.err('no number yet', 'service', format('select public.quotes_finish_correction(%L,%L,%L,''n'',%L,''s'')', a, k, src, src), 'QUOTE_BAD_INPUT:new_number');
  perform t.upd(a, k, '{"new_number":7701,"status":"created"}');
  new := t.details(367, '[[1,101,"כדור",10,12.9],[2,101,"כדור",6,12.9],[3,102,"בובה",5,9],[4,102,"בובה גדולה",7,9],[5,0,"הערה",1,0],[6,101,"כדור כחול",3,10],[7,102,"בובה שחורה",1,9],[8,103,"משאית",5,20],[9,103,"מכונית",2,21]]');
  perform t.run('worker', 'select public.quote_lock(7700)');
  perform t.eq('finish', t.run('service', format('select public.quotes_finish_correction(%L,%L,%L,%L,%L,%L)', a, k, new, t.hash(new), src || '{"is_cancelled":true}', t.hash(src))), 'true');
  perform t.eq('marks on the new document', (select string_agg(line || ':' || state || ':' || trim_scale(picked_qty) || ':' || coalesce(note, ''), E'\n' order by line) from public.quote_line_marks where quote_number = 7701),
    E'1:picked:10:מדף 3\n2:partial:4:\n3:picked:5:כאן · להחזיר למדף: 4\n4:partial:2:\n6:missing:0:\n8:picked:5:');
  perform t.eq('note: copied + return to shelf only for what was picked', (select note from public.quotes where number = 7701), E'לקוח מחכה\nלהחזיר למדף: מכונית × 2.5');
  perform t.eq('picked goes back to picking (line added / raised)', (select pick_status from public.quotes where number = 7701), 'picking');
  perform t.eq('return_to_shelf event', (select detail->>'units' from public.quote_events where kind = 'return_to_shelf'), '2.5');
  perform t.ok('chain', (select replaced_by = 7701 and is_cancelled and lock_user is null from public.quotes where number = 7700) and (select replaces = 7700 from public.quotes where number = 7701));
  perform t.ok('done', (select status = 'done' and new_snapshot = new and expected = '{"e":1}' and claim_token is null and finished_at is not null from public.quote_corrections where id = a));
  perform t.eq('finish twice', t.run('service', format('select public.quotes_finish_correction(%L,%L,%L,''n'',%L,''s'')', a, k, new, src)), 'false');
  perform t.ok('no snapshot or ID number in any event', not exists (select 1 from public.quote_events where detail::text like '%512345678%' or detail::text like '%סודי%' or detail ? 'base_snapshot'));
  -- the old quote is closed for work
  perform t.err('mark on a replaced quote', 'worker', 'select public.quote_mark_line(7700,9,102,1,''picked'',null,null,0)', 'QUOTE_REPLACED:7701');
  perform t.err('status', 'worker', 'select public.quote_set_pick_status(7700,''packed'',1)', 'QUOTE_REPLACED:7701');
  perform t.err('note', 'worker', 'select public.quote_set_note(7700,''x'',1)', 'QUOTE_REPLACED:7701');
  perform t.err('lock', 'worker', 'select public.quote_lock(7700)', 'QUOTE_REPLACED:7701');
  perform t.err('save', 'worker', t.save(t.u(61), 7700, jsonb_build_array(t.ln(1, 101, 1)), 0), 'QUOTE_REPLACED:7701');
  perform t.eq('new quote shows its history', t.run('worker', 'select public.quote_get(7701)->''corrections_history''->0->>''id'''), a::text);
  perform t.eq('open list hides the old one', t.run('worker', 'select string_agg(x->>''number'','','') from public.quotes_search(''770'',null,null) x'), '7701');
  -- audit stamp
  perform t.eq('audited_at through the service function', t.upd(a, null, jsonb_build_object('audited_at', now()), null), 'true');
  perform t.eq('nothing else without a claim', t.upd(a, null, jsonb_build_object('audited_at', now(), 'attempts', 1), null), 'QUOTE_BAD_INPUT:patch.audited_at');
end $$;

-- finish by hand-made keep_new: the person changed both documents; and a packed quote without additions stays packed
do $$
declare a uuid := t.u(62); k uuid := t.u(904); src jsonb; src2 jsonb; new jsonb;
begin
  src := t.details(367, '[[1,101,"כדור",5,12.9],[2,102,"בובה",5,9],[3,103,"מכונית",5,20]]');
  perform t.store(7710, src);
  perform t.run('worker', t.save(a, 7710, jsonb_build_array(t.ln(1, 101, 5), t.ln(2, 102, 5), t.ln(3, 103, 4)), 0));
  -- the source was reordered in Rivhit afterwards; marks sit on its new line numbers
  src2 := t.details(367, '[[1,103,"מכונית",5,20],[2,101,"כדור",5,12.9],[3,102,"בובה",6,9]]', '{"is_cancelled":false}');
  perform t.store(7710, src2);
  perform t.mark('worker', 7710, 1, 103, 5, 'picked', null, null, 0);
  perform t.mark('worker', 7710, 2, 101, 5, 'picked', null, null, 0);
  perform t.mark('worker', 7710, 3, 102, 6, 'picked', null, null, 0);
  update public.quotes set pick_status = 'packed' where number = 7710;
  update public.quote_corrections set status = 'needs_attention', new_started_at = now(), new_number = 7711 where id = a;
  -- someone already opened the new document and marked line 1
  new := t.details(367, '[[1,102,"בובה",5,9],[2,102,"בובה",5,9],[3,103,"מכונית",4,20]]');
  perform t.store(7711, new);
  perform t.ok('claim resolve', t.run('service', format('select public.quotes_claim(%L,%L,''resolve'')', a, k)) is not null);
  perform t.eq('keep_new', t.run('service', format('select public.quotes_finish_correction(%L,%L,%L,%L,%L,%L,%L,%L)', a, k, new, t.hash(new), src2 || '{"is_cancelled":true}', t.hash(src2), '{"e":2}', 'טופל ידנית')), 'true');
  perform t.eq('other item at that position: dropped; moved source line: found', (select string_agg(line || state || coalesce(note, ''), ',') from public.quote_line_marks where quote_number = 7711), '3pickedלהחזיר למדף: 1');
  perform t.eq('both drops are logged', (select jsonb_array_length(detail->'marks')::text from public.quote_events where kind = 'marks_dropped' and correction_id = a), '2');
  perform t.eq('packed stays packed', (select pick_status from public.quotes where number = 7711), 'packed');
  perform t.ok('expected and note', (select expected = '{"e":2}' and resolve_note = 'טופל ידנית' and status = 'done' from public.quote_corrections where id = a));
  -- kind new
  a := t.u(20);
  perform t.run('service', format('select public.quotes_claim(%L,%L,''send'',%L)', a, k, (select id from t.people where who = 'approver')));
  perform t.upd(a, k, jsonb_build_object('request_ref', t.u(804), 'order_marker', 'KT-DDDD2222', 'new_payload', '{}'::jsonb, 'expected', '{}'::jsonb, 'new_started_at', now(), 'new_number', 7720));
  new := t.details(367, '[[1,101,"כדור",2,12.9]]');
  perform t.eq('finish a new quote', t.run('service', format('select public.quotes_finish_correction(%L,%L,%L,''n'',null,null,null,null,%L)', a, k, new, (select id from t.people where who = 'approver'))), 'true');
  perform t.eq('the history names who pressed send (S9)', (select string_agg(kind || ' ' || actor_name, ',' order by id) from public.quote_events where correction_id = a and kind in ('sending', 'done')), 'sending Approver,done Approver');
  perform t.ok('cached, replaces nothing', (select replaces is null and details = new from public.quotes where number = 7720));
end $$;

-- ===================================================== 10. alerts, slots, cron --
do $$
declare v text; i int; a uuid := t.u(60); raise text := 'select public.quotes_raise_alert(%L,7701,''changed_in_rivhit'',''השתנה'',%L)';
begin
  v := t.run('service', format(raise, a, '{"hash":"h1","customer_id_number":"512345678"}'));
  perform t.ok('raised', v is not null);
  perform t.eq('one open alert', t.run('service', format(raise, a, '{"hash":"h2"}')), v);
  perform t.eq('latest detail', (select detail->>'hash' from public.quote_alerts where id = v::bigint), 'h2');
  perform t.eq('seen in the quote', t.run('worker', 'select public.quote_get(7701)->''alerts''->0->>''id'''), v);
  perform t.eq('seen in pending', t.run('worker', 'select jsonb_array_length(public.quotes_pending()->''alerts'')'), '1');
  perform t.err('worker cannot resolve', 'worker', format('select public.quote_resolve_alert(%s,''x'')', v), 'QUOTE_FORBIDDEN');
  perform t.err('no such alert', 'approver', 'select public.quote_resolve_alert(9999,''x'')', 'QUOTE_NOT_FOUND');
  perform t.ok('resolved', t.run('approver', format('select public.quote_resolve_alert(%s,''בסדר'')->>''resolved_at''', v)) is not null);
  perform t.ok('resolved again', t.run('manager', format('select public.quote_resolve_alert(%s,''אחר'')->>''resolve_note''', v)) = 'בסדר');
  perform t.eq('same difference: silent', t.run('service', format(raise, a, '{"hash":"h2"}')), null);
  perform t.ok('another difference: raised', t.run('service', format(raise, a, '{"hash":"h3"}')) is not null);
  perform t.ok('without a correction', t.run('service', format(raise, null, '{}')) = t.run('service', format(raise, null, '{}')));

  for i in 1..30 loop perform t.eq('slot ' || i, t.run('service', format('select public.quotes_live_slot(%L)', t.u(1))), 'true'); end loop;
  perform t.eq('slot 31', t.run('service', format('select public.quotes_live_slot(%L)', t.u(1))), 'false');
  perform t.eq('another person', t.run('service', format('select public.quotes_live_slot(%L)', t.u(2))), 'true');
  perform t.eq('nobody', t.run('service', 'select public.quotes_live_slot(null)'), 'false');

  perform t.eq('three jobs, once each', (select string_agg(jobname || ' ' || schedule, ', ' order by jobname) from cron.job where jobname like 'quotes%'),
    'quotes-nightly 30 1 * * *, quotes-send-2m */2 * * * *, quotes-sync-5m */5 * * * *');
  delete from net.calls;
  update public.quote_corrections set status = 'cancelled' where status in ('approved', 'sending');
  perform t.eq('nothing due: no call', public.quotes_cron_tick('run_due')::text || (select count(*) from net.calls), '00');
  insert into public.quote_corrections (id, kind, customer_id, lines, created_by, status) values (t.u(70), 'new', 367, '[]', t.u(1), 'approved');
  perform public.quotes_cron_tick('run_due');
  insert into public.quote_live_calls values (t.u(3), now() - interval '25 hours', 5);
  for v in select command from cron.job where jobname in ('quotes-sync-5m', 'quotes-nightly') order by jobname desc loop execute v; end loop;
  perform t.eq('calls', (select string_agg(body::text, ' ' order by id) from net.calls), '{"action": "run_due"} {"action": "sync_list"} {"full": true, "action": "sync_list"} {"action": "audit"}');
  perform t.ok('url and secret', (select bool_and(url like '%/functions/v1/quotes' and headers->>'x-inventory-cron' = public._get_inventory_cron_secret()) from net.calls));
  perform t.ok('old call counters are deleted, fresh ones stay', (select count(*) from public.quote_live_calls where user_id = t.u(3)) = 0 and (select count(*) from public.quote_live_calls) = 2);
  begin perform public.quotes_cron_tick('x'); perform t.ok('bad action', false); exception when others then perform t.eq('bad action', sqlerrm, 'QUOTE_BAD_INPUT:action'); end;
  delete from public.quote_corrections where id = t.u(70);

  perform t.eq('product by code', t.run('worker', 'select string_agg(x->>''sku'','','') from public.quotes_products(''A1'') x'), 'A1');
  perform t.eq('EAN scanned, UPC stored', t.run('worker', 'select string_agg(x->>''sku'','','') from public.quotes_products(''0012345678905'') x'), 'A1');
  perform t.eq('hidden product, exact code', t.run('worker', 'select string_agg(x->>''sku'','','') from public.quotes_products(''7290000000011'') x'), 'N1');
  perform t.eq('words in any order', t.run('worker', 'select string_agg(x->>''sku'','','') from public.quotes_products(''אדום כדור'') x'), 'A1');
  perform t.eq('empty search', t.run('worker', 'select count(*) from public.quotes_products('' % '')'), '0');
  perform t.eq('customer by name', t.run('worker', 'select string_agg(rivhit_id::text,'','') from public.quotes_customers(''צפון'')'), '400');
  perform t.eq('customer by phone', t.run('worker', 'select string_agg(rivhit_id::text,'','') from public.quotes_customers(''0541234567'')'), '367');
  perform t.eq('inactive customers are hidden', t.run('worker', 'select count(*) from public.quotes_customers(''סגור'')'), '0');
end $$;

-- ============================== 10a. reversals: what a cancel leaves in Rivhit --
do $$
declare
  s text := 'select string_agg(x->>''number'', '','') from public.quotes_search(%s) x'; f text; n int;
  row_of text := '{"document_number":%s,"document_date":"22/12/2026","amount":%s,"customer_id":367,"customer_name":"לקוח הביטולים","order":"KT-AAAA7777","is_closed":%s,"is_cancelled":%s,"comments":"%s"}';
begin
  perform t.run('service', format('select public.quotes_upsert_list(%L)', '[' || concat_ws(',',
    format(row_of, 7911, -50, 'true', 'false', 'ביטול הצעת מחיר מספר 7910\nהוחלפה בהצעה 7909'),   -- through the API
    format(row_of, 7912, -50, 'true', 'false', 'ביטול הצעת מחיר 007908; '),                         -- on Rivhit's own screen
    format(row_of, 7913, -50, 'true', 'true', 'ביטול הצעת מחיר מספר 7910\n'),                      -- a reversal that was cancelled itself
    format(row_of, 7914, -799, 'false', 'false', 'זיכוי'),                                          -- a real quote with a negative total
    format(row_of, 7915, 50, 'true', 'false', 'סגורה'),
    format(row_of, 7916, 50, 'false', 'false', 'ביטול הצעת מחיר קודמת, זאת החדשה'),
    format(row_of, 7917, 50, 'true', 'true', 'רגילה שבוטלה')) || ']'));
  perform t.eq('classified by the list', (select string_agg(number::text, ',' order by number) from public.quotes where is_reversal), '7911,7912,7913');
  perform t.ok('never null', not exists (select 1 from public.quotes where is_reversal is null));
  update public.quotes set pick_status = 'picking' where number = 7911;
  update public.quotes set pick_status = 'picked' where number = 7912;
  perform t.eq('open', t.run('worker', format(s, '''הביטולים'',null,null')), '7916,7915,7914');
  perform t.eq('all', t.run('worker', format(s, '''הביטולים'',null,null,''all''')), '7917,7916,7915,7914');
  perform t.eq('cancelled', t.run('worker', format(s, '''הביטולים'',null,null,''cancelled''')), '7917');
  foreach f in array array['open', 'all', 'picking', 'picked', 'cancelled'] loop
    foreach n in array array[7911, 7912, 7913] loop
      perform t.eq(format('not offered by its number: %s/%s', f, n), t.run('worker', format(s, format('''%s'',null,null,%L', n, f))), null);
    end loop;
    perform t.eq('nor by the text of a cancel: ' || f, t.run('worker', format(s, format('''הוחלפה בהצעה'',null,null,%L', f))), null);
  end loop;

  -- opened by its number: shown, marked as what it is, and nothing can be done with it
  perform t.store(7911, t.details(367, '[[1,101,"כדור",10,-5]]', '{"is_closed":true,"order":"KT-AAAA7777","comments":"ביטול הצעת מחיר מספר 7910\nהוחלפה בהצעה 7909"}'));
  perform t.eq('quote_get says so', t.run('worker', 'select public.quote_get(7911)->''quote''->>''is_reversal'''), 'true');
  perform t.eq('and only there', t.run('worker', 'select public.quote_get(7914)->''quote''->>''is_reversal'''), 'false');
  perform t.err('no mark', 'worker', 'select public.quote_mark_line(7911,1,101,10,''picked'',null,null,0)', 'QUOTE_REVERSAL');
  perform t.err('no status', 'worker', 'select public.quote_set_pick_status(7911,''picked'',1)', 'QUOTE_REVERSAL');
  perform t.err('no note', 'worker', 'select public.quote_set_note(7911,''x'',1)', 'QUOTE_REVERSAL');
  perform t.err('no lock', 'worker', 'select public.quote_lock(7911)', 'QUOTE_REVERSAL');
  perform t.err('no correction', 'approver', t.save(t.u(70), 7911, jsonb_build_array(t.ln(1, 101, 5)), 0), 'QUOTE_REVERSAL');
  perform t.err('a cancelled reversal too', 'worker', 'select public.quote_lock(7913)', 'QUOTE_REVERSAL');
  perform t.eq('a negative quote is a quote', t.run('worker', 'select public.quote_lock(7914)->>''ok'''), 'true');

  -- each write classifies again: a list row, and Details
  perform t.run('service', format('select public.quotes_upsert_list(%L)', '[' || format(row_of, 7916, 50, 'true', 'false', 'ביטול הצעת מחיר מספר 1') || ']'));
  perform t.eq('became one', (select is_reversal::text from public.quotes where number = 7916), 'true');
  perform t.store(7916, t.details(367, '[[1,101,"כדור",10,5]]', '{"comments":"רגילה"}'));
  perform t.eq('and back', (select is_reversal::text from public.quotes where number = 7916), 'false');
end $$;

-- ============================== 10b. a correction that is not finished, and the quote it made --
do $$
declare
  a uuid := t.u(110); b uuid := t.u(111); k uuid := t.u(910); src jsonb; new jsonb; h text; s text; r jsonb; no text := 'QUOTE_UNFINISHED:8000'; n int;
begin
  perform t.run('owner', 'select public.quotes_set_settings(true,true,''{367}'')');
  src := t.details(367, '[[1,101,"כדור",2,12.9]]');
  perform t.store(8000, src);
  perform t.eq('nothing special yet', t.run('worker', 'select public.quote_get(8000)->''quote''->>''made_by'''), null);
  perform t.run('worker', t.save(a, 8000, jsonb_build_array(t.ln(1, 101, 3)), 0));
  perform t.run('worker', format('select public.quote_submit(%L,1)', a)); perform t.run('manager', format('select public.quote_approve(%L,2)', a));
  perform t.run('service', format('select public.quotes_claim(%L,%L,''send'')', a, k));
  perform t.upd(a, k, jsonb_build_object('request_ref', t.u(810), 'order_marker', 'KT-HHHH2222', 'new_payload', '{}'::jsonb, 'expected', '{}'::jsonb, 'new_started_at', now()));
  perform t.upd(a, k, '{"status":"unknown","claim_token":null}');
  -- The list brings the new quote before anybody knows that it is ours.
  new := t.details(367, '[[1,101,"כדור",3,12.9]]', '{"order":"KT-HHHH2222"}');
  perform t.run('service', format('select public.quotes_upsert_list(%L)', '[{"document_number":8001,"document_date":"22/12/2026","amount":38.70,"customer_id":367,"customer_name":"לקוח 367","order":"KT-HHHH2222","comments":"שורה א\nשורה ב"}]'::jsonb));
  perform t.store(8001, new);
  h := t.hash(new);
  foreach s in array array['unknown', 'created', 'needs_attention', 'sending', 'failed'] loop
    -- `unknown`, `sending`, `failed`: found by our marker alone. The other two: also by the number.
    update public.quote_corrections set status = s, new_number = case when s in ('created', 'needs_attention') then 8001 end,
      new_started_at = case when s <> 'failed' then now() end where id = a;
    r := t.run('worker', 'select public.quote_get(8001)->''quote''')::jsonb;
    perform t.ok(s || ': the new quote says what made it', r->'made_by' = jsonb_build_object('id', a, 'status', s, 'kind', 'correction', 'source_number', 8000, 'source_open', true));
    perform t.ok(s || ': the list too', t.run('worker', 'select x->''made_by''->>''source_number'' from public.quotes_search(''8001'') x') = '8000');
    if s <> 'failed' then
      perform t.eq(s || ': the old one names the new one', t.run('worker', 'select public.quote_get(8000)->''quote''->''open_correction''->>''new_number'''), '8001');
    end if;
    perform t.err(s || ': no correction of it', 'worker2', t.save(b, 8001, jsonb_build_array(t.ln(1, 101, 10)), 0, null, null, h), no);
    perform t.err(s || ': nor by an approver', 'approver', t.save(b, 8001, jsonb_build_array(t.ln(1, 101, 10)), 0, null, null, h), no);
    perform t.err(s || ': no lock', 'worker', 'select public.quote_lock(8001)', no);
    perform t.err(s || ': no mark', 'worker', 'select public.quote_mark_line(8001,1,101,3,''picked'',null,null,0)', no);
    perform t.err(s || ': no status', 'worker', 'select public.quote_set_pick_status(8001,''delivered'',1)', no);
    perform t.eq(s || ': the engine is told', t.run('service', 'select public.quotes_made_by(8001,''KT-HHHH2222'')->>''source_number'''), '8000');
    perform t.eq(s || ': picking the old one goes on', t.try('worker', format('select public.quote_set_note(8000,%L,(select (public.quote_get(8000)->''quote''->>''version'')::int))', s)), 'OK');
  end loop;
  perform t.eq('nobody made the old one', t.run('service', 'select public.quotes_made_by(8000,'''')'), null);

  -- A correction of the new quote that was somehow started before: it goes no further.
  insert into public.quote_corrections (id, kind, source_number, customer_id, base_hash, base_snapshot, lines, total_nis, status, version, created_by, created_name)
    select b, 'correction', 8001, 367, h, new, public._quote_fill_lines(jsonb_build_array(t.ln(1, 101, 10)), new, false), 129, 'draft', 1, id, 'Worker2' from t.people where who = 'worker2';
  update public.quote_corrections set status = 'needs_attention', new_number = 8001, new_started_at = now() where id = a;
  perform t.err('no submit', 'worker2', format('select public.quote_submit(%L,1)', b), no);
  perform t.err('no rebase', 'worker2', format('select public.quote_rebase(%L,%L,%L,1)', b, jsonb_build_array(t.ln(1, 101, 9)), h), no);
  update public.quote_corrections set status = 'submitted' where id = b;
  perform t.err('no approval', 'approver', format('select public.quote_approve(%L,1)', b), no);
  update public.quote_corrections set status = 'failed' where id = b;
  perform t.err('no retry', 'approver', format('select public.quote_retry(%L,1)', b), no);
  delete from public.quote_corrections where id = b;

  -- Finished: everything opens.
  perform t.run('service', format('select public.quotes_claim(%L,%L,''resolve'')', a, k));
  perform t.eq('finish', t.run('service', format('select public.quotes_finish_correction(%L,%L,%L,%L,%L,%L)', a, k, new, h, src || '{"is_cancelled":true}', t.hash(src))), 'true');
  perform t.eq('finished: an ordinary quote', t.run('worker', 'select public.quote_get(8001)->''quote''->>''made_by'''), null);
  perform t.eq('and it can be corrected', t.try('worker2', t.save(b, 8001, jsonb_build_array(t.ln(1, 101, 10)), 0)), 'OK');
  perform t.run('worker2', format('select public.quote_cancel_correction(%L,1)', b));

  -- 8000 is on the paper in the worker's hand. The number finds it, whatever the filter.
  foreach s in array array['open', 'all', 'picking', 'picked', 'cancelled'] loop
    perform t.eq('a replaced quote by its number: ' || s, t.run('worker', format('select x->>''replaced_by'' from public.quotes_search(''8000'',''2030-01-01'',null,%L) x where x->>''number'' = ''8000''', s)), '8001');
  end loop;

  -- An open quote with the marker of a correction that was closed without it.
  select count(*) into n from public.quote_alerts;
  s := '[{"document_number":8002,"amount":38.70,"customer_id":400,"order":"KT-HHHH2222","comments":""},{"document_number":8001,"amount":38.70,"customer_id":367,"order":"KT-HHHH2222","comments":"שורה א\nשורה ב"}]';
  perform t.run('service', format('select public.quotes_upsert_list(%L)', s));
  perform t.eq('just finished: the list may be older', (select count(*) from public.quote_alerts)::text, n::text);
  update public.quote_corrections set updated_at = now() - interval '11 minutes' where id = a;
  perform t.run('service', format('select public.quotes_upsert_list(%L)', s));
  perform t.run('service', format('select public.quotes_upsert_list(%L)', s));
  perform t.eq('a second live quote of one correction: one alert, for the stranger only', (select string_agg(kind || quote_number, ',') from public.quote_alerts where correction_id = a), 'orphan8002');
  perform t.ok('in plain words', (select message like '%8002%8000%' from public.quote_alerts where correction_id = a));
  update public.quotes set is_cancelled = true where number = 8002;

  -- Rivhit refused, the document was made all the same, and somebody sent the correction again: the row has a new
  -- marker, and only the history knows the first one.
  update public.quote_alerts set resolved_at = now() where correction_id = a and kind = 'orphan';
  insert into public.quote_events (kind, correction_id, quote_number, detail) values ('new_started', a, 8000, '{"order_marker":"KT-OLDTRY22"}'), ('new_started', a, 8000, '{"order_marker":"KT-HHHH2222"}');
  s := '[{"document_number":8003,"amount":38.70,"customer_id":367,"order":"KT-OLDTRY22","comments":""},{"document_number":8001,"amount":38.70,"customer_id":367,"order":"KT-HHHH2222","comments":"שורה א\nשורה ב"},{"document_number":8004,"amount":1,"customer_id":367,"order":"KT-NOBODY22","comments":""}]';
  for n in 1..2 loop perform t.run('service', format('select public.quotes_upsert_list(%L)', s)); end loop;
  perform t.eq('the document of the refused try: one alert', (select string_agg(kind || quote_number, ',') from public.quote_alerts where correction_id = a and resolved_at is null), 'orphan8003');
  perform t.ok('in plain words', (select message like '%8003%ניסיון קודם%8000%' from public.quote_alerts where correction_id = a and resolved_at is null));
  perform t.ok('and it is on the quote itself', t.run('worker', 'select jsonb_array_length(public.quote_get(8003)->''alerts'')') = '1');
  delete from public.quote_events where detail->>'order_marker' in ('KT-OLDTRY22', 'KT-HHHH2222') and actor_name is null;
  delete from public.quote_alerts where correction_id = a and resolved_at is null;
  delete from public.quotes where number in (8003, 8004);
end $$;

-- ============================== 10c. return lines, prices, comments, a changed document --
do $$
declare a uuid := t.u(120); d jsonb; r jsonb; k uuid := t.u(911); new jsonb; v int;
begin
  -- a return line and a line of 0: untouched they pass, changed they obey the rules
  d := t.details(367, '[[1,101,"כדור",10,12.9],[2,102,"בובה שהוחזרה",-2,9],[3,103,"מכונית",0,20]]');
  perform t.store(8010, d);
  perform t.eq('saved with the odd lines untouched', t.try('worker', t.save(a, 8010, jsonb_build_array(t.ln(1, 101, 8), t.ln(2, 102, -2), t.ln(3, 103, 0)), 0)), 'OK');
  perform t.eq('stored as they were', (select string_agg(x->>'quantity', ',') || total_nis from public.quote_corrections, jsonb_array_elements(lines) x where id = a group by total_nis), '8,-2,085.20');
  perform t.err('a changed one must be above 0', 'worker', t.save(a, 8010, jsonb_build_array(t.ln(1, 101, 8), t.ln(2, 102, -1), t.ln(3, 103, 0)), 1), 'QUOTE_BAD_INPUT:quantity');
  perform t.err('an added one too', 'worker', t.save(a, 8010, jsonb_build_array(t.ln(1, 101, 8), t.ln(null, 102, -2)), 1), 'QUOTE_BAD_INPUT:quantity');
  perform t.eq('a return line can be ticked off', t.mark('worker', 8010, 2, 102, -2, 'picked', null, null, 0), '1/picking/2');
  perform t.eq('with nothing off the shelf', (select picked_qty::text from public.quote_line_marks where quote_number = 8010 and line = 2), '0');
  perform t.mark('worker', 8010, 1, 101, 10, 'picked', null, null, 0);
  perform t.run('worker', format('select public.quote_submit(%L,1)', a)); perform t.run('manager', format('select public.quote_approve(%L,2)', a));
  perform t.run('service', format('select public.quotes_claim(%L,%L,''send'')', a, k));
  perform t.upd(a, k, jsonb_build_object('request_ref', t.u(811), 'order_marker', 'KT-JJJJ2222', 'new_payload', '{}'::jsonb, 'expected', '{}'::jsonb, 'new_started_at', now(), 'new_number', 8011));
  new := t.details(367, '[[1,101,"כדור",8,12.9],[2,102,"בובה שהוחזרה",-2,9],[3,103,"מכונית",0,20]]');
  perform t.eq('finish', t.run('service', format('select public.quotes_finish_correction(%L,%L,%L,%L,%L,%L)', a, k, new, t.hash(new), d || '{"is_cancelled":true}', t.hash(d))), 'true');
  perform t.eq('the mark moves, and sends nobody to the shelf', (select string_agg(line || state || picked_qty || coalesce(note, ''), ',' order by line) from public.quote_line_marks where quote_number = 8011), '1picked8להחזיר למדף: 2,2picked0');

  -- an item without a price: a worker may hand it to a manager, and nothing is sent before there is a price
  a := t.u(121);
  perform t.run('owner', 'select public.quotes_set_settings(null,false)');
  perform t.run('worker', t.new(a, 367, jsonb_build_array(t.ln(null, 101, 1), t.ln(null, 105, 2)), 0));
  perform t.eq('to a person, also when no approval is needed', t.run('worker', format('select public.quote_submit(%L,1)', a))::jsonb->>'status', 'submitted');
  perform t.eq('the manager sees it', t.run('approver', format('select x->''lines''->1->>''price_source'' from jsonb_array_elements(public.quotes_pending()->''corrections'') x where x->>''id'' = %L', a)), 'missing');
  perform t.err('no approval without a price', 'approver', format('select public.quote_approve(%L,2)', a), 'QUOTE_PRICE_MISSING:105');
  perform t.eq('he sets one', t.run('approver', t.new(a, 367, jsonb_build_array(t.ln(null, 101, 1), t.ln(null, 105, 2, 7)), 2))::jsonb->>'status', 'submitted');
  perform t.eq('and approves', t.run('approver', format('select public.quote_approve(%L,3)', a))::jsonb->>'status', 'approved');
  perform t.eq('allowed customer', t.run('worker', format('select x->>''customer_allowed'' from public.quotes_mine() x where x->>''id'' = %L', a)), 'true');
  perform t.run('owner', 'select public.quotes_set_settings(null,true,''{400}'')');
  perform t.eq('a customer who is not on the list', t.run('worker', format('select x->>''customer_allowed'' from public.quotes_mine() x where x->>''id'' = %L', a)), 'false');
  perform t.run('owner', 'select public.quotes_set_settings(null,null,null,true)');
  perform t.eq('everyone', t.run('worker', format('select x->>''customer_allowed'' from public.quotes_mine() x where x->>''id'' = %L', a)), 'true');
  perform t.run('owner', 'select public.quotes_set_settings(null,true,''{367}'')');
  perform t.run('approver', format('select public.quote_cancel_correction(%L,4)', a));

  -- comments: no emoji, and the invisible marks of a phone are taken out
  a := t.u(122);
  perform t.store(8020, t.details(367, '[[1,101,"כדור",10,12.9]]', '{"comments":"תודה"}'));
  perform t.err('emoji', 'worker', t.save(a, 8020, jsonb_build_array(t.ln(1, 101, 8)), 0, 'תודה רבה 🙏'), 'QUOTE_BAD_INPUT:comments_emoji');
  perform t.err('a sign from the emoji keyboard', 'worker', t.save(a, 8020, jsonb_build_array(t.ln(1, 101, 8)), 0, 'דחוף ❗'), 'QUOTE_BAD_INPUT:comments_emoji');
  perform t.err('new quote', 'worker', t.new(a, 367, jsonb_build_array(t.ln(null, 101, 8)), 0, '👍'), 'QUOTE_BAD_INPUT:comments_emoji');
  perform t.err('only an invisible mark was added: no change', 'worker', t.save(a, 8020, jsonb_build_array(t.ln(1, 101, 10)), 0, E'\u200Fתודה\u200E'), 'QUOTE_NO_CHANGE');
  perform t.run('worker', t.save(a, 8020, jsonb_build_array(t.ln(1, 101, 8)), 0, E'\u202Bלהתקשר\u202C:\t054-1234567 ₪5 "דחוף" – 1/2'));
  perform t.eq('kept clean', (select comments from public.quote_corrections where id = a), 'להתקשר: 054-1234567 ₪5 "דחוף" – 1/2');
  perform t.eq('the same save again', t.run('worker', t.save(a, 8020, jsonb_build_array(t.ln(1, 101, 8)), 0, E'\u202Bלהתקשר\u202C:\t054-1234567 ₪5 "דחוף" – 1/2'))::jsonb->>'version', '1');
  perform t.err('rebase obeys too', 'worker', format('select public.quote_rebase(%L,%L,%L,1,%L)', a, jsonb_build_array(t.ln(1, 101, 8)), (select details_hash from public.quotes where number = 8020), '😀'), 'QUOTE_BAD_INPUT:comments_emoji');
  perform t.run('worker', format('select public.quote_cancel_correction(%L,1)', a));
  perform t.store(8021, t.details(367, '[[1,101,"כדור",10,12.9]]', '{"comments":"תודה 🙏"}'));
  perform t.eq('an emoji that is already in Rivhit may stay', t.try('worker', t.save(t.u(123), 8021, jsonb_build_array(t.ln(1, 101, 8)), 0, 'תודה 🙏 ולהתקשר')), 'OK');

  -- the list saw a change: the lines here are old, so no mark until the new ones came
  perform t.store(8030, t.details(367, '[[1,101,"כדור",24,10]]'));
  perform t.run('service', format('select public.quotes_upsert_list(%L)', '[{"document_number":8030,"amount":60,"customer_id":367,"comments":"שורה א\nשורה ב"}]'::jsonb));
  perform t.markerr('a mark on old lines waits', 8030, 1, 101, 24, 'picked', null, 0, 'QUOTE_STALE');
  perform t.store(8030, t.details(367, '[[1,101,"כדור",6,10]]'));
  perform t.markerr('and then the line is another one', 8030, 1, 101, 24, 'picked', null, 0, 'QUOTE_LINE_CHANGED');
  perform t.eq('the new line can be marked', t.mark('worker', 8030, 1, 101, 6, 'picked', null, null, 0), '1/picking/2');
  perform t.run('service', format('select public.quotes_upsert_list(%L)', '[{"document_number":8030,"amount":60,"customer_id":400,"comments":"שורה א\nשורה ב"}]'::jsonb));
  perform t.ok('moved to another customer: old too', (select details_at is null from public.quotes where number = 8030));

  -- the card says what is missing
  perform t.store(8031, t.details(367, '[[1,101,"כדור",24,10],[2,102,"בובה",3,9],[3,103,"מכונית",5,20]]'));
  perform t.mark('worker', 8031, 1, 101, 24, 'partial', 20, null, 0); perform t.mark('worker', 8031, 2, 102, 3, 'missing', null, null, 0); perform t.mark('worker', 8031, 3, 103, 5, 'picked', null, null, 0);
  perform t.ok('counts', t.run('worker', 'select x from public.quotes_search(''8031'') x')::jsonb @> '{"marked_count": 3, "missing_count": 1, "partial_count": 1}');

  -- 160 marks do not push the corrections out of the history
  perform t.run('worker', t.save(t.u(124), 8031, jsonb_build_array(t.ln(1, 101, 20)), 0));
  for v in 1..60 loop
    perform t.mark('worker', 8031, 3, 103, 5, case when v % 2 = 1 then 'missing' else 'picked' end, null, null, v);
  end loop;
  r := t.run('worker', 'select public.quote_get(8031)->''events''')::jsonb;
  perform t.ok('the correction is still in the history', r @> '[{"kind": "created"}]' and (select count(*) from jsonb_array_elements(r) e where e->>'kind' = 'line_marked') = 30);
  perform t.ok('newest first', (select bool_and(x) from (select (e->>'id')::bigint < lag((e->>'id')::bigint) over (order by o) as x from jsonb_array_elements(r) with ordinality z(e, o)) y where x is not null));
end $$;

-- ================================== 10d. who did it, and who is gone --
do $$
declare c uuid := (select id from t.people where who = 'counter'); w uuid := (select id from t.people where who = 'worker'); m uuid := (select id from t.people where who = 'mfull'); v text;
begin
  perform t.eq('the name from the day he was let in', (select name from public.quote_access where user_id = w), 'Worker');
  update public.profiles set full_name = 'Owner' where id = w;   -- anyone may edit his own profile
  perform t.store(8040, t.details(367, '[[1,101,"כדור",10,12.9]]'));
  perform t.run('worker', t.save(t.u(130), 8040, jsonb_build_array(t.ln(1, 101, 5)), 0));
  perform t.eq('a new profile name does not change who made it', (select created_name from public.quote_corrections where id = t.u(130)), 'Worker');
  perform t.eq('nor the lock', t.run('worker', 'select public.quote_lock(8040)->>''lock_name'''), 'Worker');
  update public.profiles set full_name = E'  מער\u200Fכת ' where id in (c, m);
  perform t.run('manager', 'select public.quote_set_note(8040,''x'',1)');
  perform t.eq('only the system is called the system', public._quote_actor_name(null) || '/' || public._quote_actor_name(m), 'מערכת/צוות');
  update public.profiles set full_name = 'Worker' where id = w;
  update public.profiles set full_name = 'Mfull' where id = m;

  -- "remove all permissions" on the team screen
  update public.profiles set full_name = 'Counter' where id = c;
  perform t.run('owner', format('select public.quotes_set_access(%L,''approver'')', c));
  perform t.eq('in', t.run('counter', 'select public.my_quote_access()->>''level'''), 'approver');
  perform t.eq('listed with the name', t.run('owner', format('select name from public.quotes_access_list() where user_id = %L', c)), 'Counter');
  perform t.run('owner', format('select public.set_staff_level(%L,''count_only'')', c));
  perform t.eq('another stock-count level changes nothing here', t.run('counter', 'select public.my_quote_access()->>''level'''), 'approver');
  perform t.run('owner', format('select public.set_staff_level(%L,''none'')', c));
  perform t.eq('out: nothing is left', t.run('counter', 'select (public.my_quote_access() - ''level'')::text'), '{"pick": false, "stop": false, "view": false, "prices": false, "approve": false, "correct": false, "settings": false}');
  perform t.err('and nothing works', 'counter', 'select public.quote_get(8040)', 'QUOTE_FORBIDDEN');
  perform t.ok('logged, by the owner', (select actor_name = 'Owner' and detail->>'from' = 'approver' and detail->>'to' = 'none' and detail->>'because' = 'staff_level'
    from public.quote_events where kind = 'access_changed' and detail->>'user_id' = c::text order by id desc limit 1));
  -- a manager with a forgotten row does not fall back to it, whichever level he gets
  foreach v in array array['none', 'viewer'] loop
    perform t.run('owner', format('select public.set_staff_level(%L,''count_only'')', c));
    perform t.run('owner', format('select public.quotes_set_access(%L,''approver'')', c));
    perform t.run('owner', format('select public.set_staff_level(%L,''manager_full'')', c));
    perform t.eq('as a manager', t.run('counter', 'select public.my_quote_access()->>''level'''), 'manager');
    perform t.run('owner', format('select public.set_staff_level(%L,%L)', c, v));
    perform t.eq('manager -> ' || v, t.run('counter', 'select public.my_quote_access()->>''level'''), null);
  end loop;
  perform t.run('owner', format('select public.set_staff_level(%L,''count_approve'')', c));
end $$;

-- ==================================== 11. every UI RPC, by the people without access --
do $$
declare c text; w text; a text := quote_literal(t.u(20)); tab text;
begin
  foreach c in array array['quotes_search(null,null,null)', 'quote_get(7701)', 'quote_correction_get(' || a || ')', 'quotes_pending()', 'quotes_mine()',
    'quotes_customers(''a'')', 'quotes_products(''a'')', 'quote_mark_line(7701,1,101,10,null,null,null,0)', 'quote_set_pick_status(7701,''new'',1)',
    'quote_set_note(7701,''a'',1)', 'quote_lock(7701)', 'quote_unlock(7701)', 'quote_save_correction(' || a || ',''new'',null,367,''[]'',null,null,null,0)',
    'quote_submit(' || a || ',1)', 'quote_approve(' || a || ',1)', 'quote_reject(' || a || ',''a'',1)', 'quote_reopen(' || a || ',1)',
    'quote_rebase(' || a || ',''[]'',''h'',1)', 'quote_cancel_correction(' || a || ',1)', 'quote_retry(' || a || ',1)', 'quote_resolve_alert(1,''a'')',
    'quotes_stop(''a'')', 'quotes_set_settings(true,false,null,true)', 'quotes_set_access(' || a || ',''worker'')', 'quotes_access_list()'] loop
    foreach w in array array['customer', 'counter'] loop perform t.err(w || ' ' || c, w, 'select public.' || c, 'QUOTE_FORBIDDEN'); end loop;
    -- signed in, but no user in the token
    perform t.err('no uid ' || c, 'nobody', 'select public.' || c, 'QUOTE_FORBIDDEN');
    perform t.denied('anon ' || c, 'anon', 'select public.' || c);
  end loop;
  foreach tab in array array['quote_settings', 'quote_access', 'quotes', 'quote_line_marks', 'quote_corrections', 'quote_events', 'quote_alerts', 'quote_live_calls'] loop
    foreach w in array array['anon', 'customer', 'worker', 'approver', 'manager', 'owner'] loop
      perform t.denied(w || ' select ' || tab, w, 'select count(*) from public.' || tab);
      perform t.denied(w || ' delete ' || tab, w, 'with x as (delete from public.' || tab || ' returning 1) select count(*) from x');
    end loop;
  end loop;
  perform t.ok('service reads', t.run('service', 'select count(*) from public.quote_corrections')::int > 0);
  perform t.denied('service cannot edit a correction directly', 'service', 'with x as (update public.quote_corrections set status = ''approved'' returning 1) select 1 from x');
  perform t.ok('service stamps the audit', t.try('service', 'with x as (update public.quote_corrections set audited_at = now() where status = ''done'' returning 1) select count(*) from x') = 'OK');
  -- access ends at once
  perform t.run('owner', format('select public.quotes_set_access(%L,''none'')', (select id from t.people where who = 'worker2')));
  perform t.err('removed worker', 'worker2', 'select public.quote_get(7701)', 'QUOTE_FORBIDDEN');
  update public.profiles set role = 'customer' where id = (select id from t.people where who = 'manager');
  perform t.err('demoted manager', 'manager', 'select public.quote_get(7701)', 'QUOTE_FORBIDDEN');
end $$;

-- ============================================== 12. two people at the same moment --
-- Real second and third sessions (dblink): the first holds its transaction open
-- while the second sends the same call.
do $$
declare
  db text := format('host=%s port=%s dbname=%s user=%s', split_part(current_setting('unix_socket_directories'), ',', 1), current_setting('port'), current_database(), current_user);
begin
  perform extensions.dblink_connect('s1', db); perform extensions.dblink_connect('s2', db);
  perform t.store(7800, t.details(367, '[[1,101,"כדור",10,12.9]]'));
end $$;
create function t.race(p_who1 text, p_sql1 text, p_who2 text, p_sql2 text) returns text language plpgsql as $$
declare a text; b text;
begin
  perform extensions.dblink_exec('s1', 'begin');
  select x into a from extensions.dblink('s1', format('select t.try_val(%L, %L)', p_who1, p_sql1)) d(x text);
  perform extensions.dblink_send_query('s2', format('select t.try_val(%L, %L)', p_who2, p_sql2));
  perform pg_sleep(0.3);
  if extensions.dblink_is_busy('s2') = 1 then a := 'waited ' || coalesce(a, 'null'); else a := 'free ' || coalesce(a, 'null'); end if;
  perform extensions.dblink_exec('s1', 'commit');
  select x into b from extensions.dblink_get_result('s2') d(x text);
  perform * from extensions.dblink_get_result('s2') d(x text);
  return a || ' | ' || coalesce(b, 'null');
end $$;
select t.eq('same first save twice', t.race('worker', s, 'worker', s), 'waited ' || w || ' | ' || w)
  from (select t.save(t.u(80), 7800, jsonb_build_array(t.ln(1, 101, 5)), 0) as s, format('{"id": "%s", "status": "draft", "version": 1}', t.u(80)) as w) x;
select t.eq('one row', (select count(*) from public.quote_corrections where source_number = 7800)::text, '1');
select t.run('worker', format('select public.quote_cancel_correction(%L,1)', t.u(80)));
select t.ok('two people start a correction', t.race('worker', t.save(t.u(81), 7800, jsonb_build_array(t.ln(1, 101, 5)), 0),
  'approver', t.save(t.u(82), 7800, jsonb_build_array(t.ln(1, 101, 6)), 0)) like 'waited {%draft% | QUOTE_OPEN_CORRECTION:' || t.u(81));
select t.ok('same new quote twice', r like 'waited {%' and split_part(r, ' | ', 2) = replace(split_part(r, ' | ', 1), 'waited ', '')) from (
  select t.race('worker', s, 'worker', s) as r from (select t.new(t.u(83), 367, jsonb_build_array(t.ln(null, 101, 5)), 0) as s) x offset 0) y;
select t.ok('two marks on one line', t.race('worker', 'select public.quote_mark_line(7800,1,101,10,''picked'',null,null,0)',
  'approver', 'select public.quote_mark_line(7800,1,101,10,''missing'',null,null,0)') like 'waited {% | QUOTE_CONFLICT:1');
select t.eq('a mark that is new says nothing of being there already', t.run('approver', 'select (r ? ''already'')::text || (r->>''version'') from public.quote_mark_line(7800,1,101,10,''missing'',null,null,1) r'), 'false2');
select t.run('worker', format('select public.quote_submit(%L,1)', t.u(81)));
select t.ok('approve against an edit: what was approved is what was seen', t.race('approver', t.save(t.u(81), 7800, jsonb_build_array(t.ln(1, 101, 7)), 2),
  'owner', format('select public.quote_approve(%L,2)', t.u(81))) like 'waited {%submitted% | QUOTE_CONFLICT:3');
select t.run('owner', format('select public.quote_approve(%L,3)', t.u(81)));
select t.ok('two engine runs: one claim', t.race('service', format('select public.quotes_claim(%L,%L,''send'')->>''status''', t.u(81), t.u(1)),
  'service', format('select public.quotes_claim(%L,%L,''send'')->>''status''', t.u(81), t.u(2))) = 'waited sending | null');
select t.eq('withdraw loses against a claim', t.try('owner', format('select public.quote_reopen(%L,4)', t.u(81))), 'QUOTE_SENDING');
select t.upd(t.u(81), t.u(1), '{"status":"approved","claim_token":null}');
select t.ok('claim loses against a withdraw', t.race('owner', format('select public.quote_reopen(%L,%s)', t.u(81), (select version from public.quote_corrections where id = t.u(81))),
  'service', format('select public.quotes_claim(%L,%L,''send'')->>''status''', t.u(81), t.u(2))) like 'waited {%submitted% | null');
select extensions.dblink_disconnect('s1'), extensions.dblink_disconnect('s2');

-- =============================== 13. run the file again with data, then roll back --
create table t.before as select (select count(*) from public.quote_corrections) c, (select count(*) from public.quote_events) e, (select count(*) from public.quotes) q,
  (select to_jsonb(s) from public.quote_settings s) s;
alter table public.quotes drop column is_reversal;   -- as if these rows were stored before the column existed
\ir ../2026-12-quotes.sql
select t.eq('old rows are classified', (select string_agg(number::text, ',' order by number) from public.quotes where is_reversal), '7911,7912,7913');
select t.ok('third run keeps data and settings', b.c = (select count(*) from public.quote_corrections) and b.e = (select count(*) from public.quote_events)
  and b.q = (select count(*) from public.quotes) and b.s = (select to_jsonb(s) from public.quote_settings s)) from t.before b;
select t.eq('jobs still once each', (select count(*) from cron.job where jobname like 'quotes%')::text, '3');
select t.eq('grants still right', has_function_privilege('anon', 'public.quote_get(integer)', 'execute')::text, 'false');

\set rollback `sed -n '/^-- >>> rollback/,/^-- <<< rollback/p' supabase/2026-12-quotes.sql | sed -e '/rollback$/d' -e 's/^-- \{0,1\}//'`
select t.ok('rollback text was found (run from the repo root)', length(:'rollback') > 200);
:rollback
select t.eq('nothing of ours is left', (select count(*) from pg_class where relnamespace = 'public'::regnamespace and relname like 'quote%')
  + (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and (proname ~ '^_?quote' or proname = 'my_quote_access'))
  + (select count(*) from cron.job where jobname like 'quotes%') || '', '0');
select t.ok('the rest is untouched', to_regprocedure('public.inv_cron_sync()') is not null and to_regclass('public.staff_access') is not null
  and (select count(*) from cron.job) = 2 and (select count(*) from public.products) = 5);
\ir ../2026-12-quotes.sql
select t.ok('and it can be installed again, closed', (select not writes_enabled and allowed_customer_ids = '{367}' from public.quote_settings));

\o
\pset tuples_only on
select 'ALL QUOTES TESTS PASSED — ' || n || ' checks' from t.passed;
