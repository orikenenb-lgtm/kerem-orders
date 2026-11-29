-- Tests for supabase/2026-11-staff-access.sql. THROWAWAY database only.
--   psql ... -v ON_ERROR_STOP=1 -f supabase/tests/staff-access.test.sql
\set ON_ERROR_STOP 1
\ir inventory-prod-replica.sql
-- Columns the live profiles table has (protect_privileged_profile_cols and
-- team_list read them); the replica keeps only what the count needs.
alter table public.profiles
  add column if not exists email text, add column if not exists business_name text,
  add column if not exists discount_percent numeric default 0, add column if not exists rivhit_customer_id integer,
  add column if not exists max_discount_percent numeric default 15, add column if not exists rivhit_agent_id integer,
  add column if not exists agent_user_id uuid, add column if not exists agent_source text,
  add column if not exists agent_assigned_at timestamptz;
-- http extension stand-in (refresh_product_costs is created, never called here).
create schema if not exists extensions;
do $$ begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname = 'extensions' and t.typname = 'http_response') then
    create type extensions.http_response as (status integer, content_type text, headers text, content text);
  end if;
end $$;
-- pg_cron stand-in.
create schema if not exists cron;
create table if not exists cron.job (jobid serial primary key, jobname text, schedule text, command text);
create or replace function cron.schedule(n text, s text, c text) returns bigint language sql as
  $$ insert into cron.job (jobname, schedule, command) values (n, s, c) returning jobid::bigint $$;
create or replace function cron.unschedule(n text) returns boolean language sql as
  $$ delete from cron.job where jobname = n returning true $$;
\ir ../2026-11-inventory-count.sql
\ir ../2026-11-inventory-item-details.sql

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'owner@test'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'm2@test'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'ca@test'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'co@test'),
  ('bbbbbbbb-0000-0000-0000-000000000003', 'vw@test'),
  ('cccccccc-0000-0000-0000-000000000001', 'cu@test');
insert into public.profiles (id, role, full_name) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'manager',  'Owner'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'customer', 'Later Manager'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'customer', 'Count Approve'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'agent',    'Count Only (agent)'),
  ('bbbbbbbb-0000-0000-0000-000000000003', 'customer', 'Viewer'),
  ('cccccccc-0000-0000-0000-000000000001', 'customer', 'Customer');
insert into public.products (id, name, sku, rivhit_id, stock_quantity, is_active, price, category, updated_at) values
  ('11111111-0000-0000-0000-000000000001', 'Ball',        'A1', 101, 10, true,  12.90, 'כדורים',  now()),
  ('11111111-0000-0000-0000-000000000002', 'Old Doll',    'N1', 102,  3, false,  9.00, 'ניגמרים', now()),
  ('11111111-0000-0000-0000-000000000003', 'Old Doll 2',  'N2', 103,  4, false,  9.00, 'ניגמרים', now()),
  ('11111111-0000-0000-0000-000000000004', 'Car',         'B1', 104,  7, true,  20.00, 'אבגדה',   now());

-- Apply the migration twice (idempotent).
\ir ../2026-11-staff-access.sql
\ir ../2026-11-staff-access.sql

insert into public.product_costs (product_id, rivhit_id, cost_nis) values
  ('11111111-0000-0000-0000-000000000001', 101, 5.10),
  ('11111111-0000-0000-0000-000000000002', 102, 3.20);

create or replace function pg_temp.as_user(u uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', u::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

-- seed: the existing manager is the owner; cron job registered once
do $$ begin
  if (select level from public.staff_access where user_id = 'aaaaaaaa-0000-0000-0000-000000000001') <> 'owner' then raise exception 'FAIL: seed owner'; end if;
  if (select count(*) from cron.job where jobname = 'refresh-product-costs') <> 1 then raise exception 'FAIL: cron'; end if;
end $$;

-- owner grants levels
begin;
select pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000001');
do $$
declare ok boolean;
begin
  if public.set_staff_level('aaaaaaaa-0000-0000-0000-000000000002', 'manager') <> 'manager' then raise exception 'FAIL: grant manager'; end if;
  if public.set_staff_level('bbbbbbbb-0000-0000-0000-000000000001', 'count_approve') <> 'count_approve' then raise exception 'FAIL: grant ca'; end if;
  if public.set_staff_level('bbbbbbbb-0000-0000-0000-000000000002', 'count_only') <> 'count_only' then raise exception 'FAIL: grant co'; end if;
  if public.set_staff_level('bbbbbbbb-0000-0000-0000-000000000003', 'viewer') <> 'viewer' then raise exception 'FAIL: grant viewer'; end if;
  ok := false;
  begin perform public.set_staff_level('aaaaaaaa-0000-0000-0000-000000000001', 'manager');
  exception when others then ok := sqlerrm = 'STAFF_LAST_OWNER'; end;
  if not ok then raise exception 'FAIL: last owner protected'; end if;
  ok := false;
  begin perform public.set_staff_level('aaaaaaaa-0000-0000-0000-000000000002', 'boss');
  exception when others then ok := sqlerrm = 'INV_BAD_INPUT:level'; end;
  if not ok then raise exception 'FAIL: bad level'; end if;
  if (select count(*) from public.team_list()) <> 6 then raise exception 'FAIL: team_list'; end if;
end $$;
commit;

do $$ begin
  if (select role from public.profiles where id = 'aaaaaaaa-0000-0000-0000-000000000002') <> 'manager' then raise exception 'FAIL: manager role set'; end if;
  if (select role from public.profiles where id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 'agent' then raise exception 'FAIL: agent kept role'; end if;
  if (select count(*) from public.inventory_events where kind = 'access_changed') <> 4 then raise exception 'FAIL: access log'; end if;
end $$;

-- capabilities per level
do $$
declare r jsonb;
begin
  perform pg_temp.as_user('bbbbbbbb-0000-0000-0000-000000000002');  -- count_only
  r := public.my_staff_access();
  if not (r->>'count')::boolean or (r->>'approve')::boolean or (r->>'report')::boolean or (r->>'cost')::boolean or (r->>'manage')::boolean then
    raise exception 'FAIL: count_only caps %', r; end if;
  perform pg_temp.as_user('bbbbbbbb-0000-0000-0000-000000000001');  -- count_approve
  r := public.my_staff_access();
  if not ((r->>'count')::boolean and (r->>'approve')::boolean and (r->>'report')::boolean) or (r->>'cost')::boolean or (r->>'manage')::boolean then
    raise exception 'FAIL: count_approve caps %', r; end if;
  perform pg_temp.as_user('bbbbbbbb-0000-0000-0000-000000000003');  -- viewer
  r := public.my_staff_access();
  if (r->>'count')::boolean or not (r->>'view')::boolean or not (r->>'report')::boolean then raise exception 'FAIL: viewer caps %', r; end if;
  perform pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000002');  -- regular manager
  r := public.my_staff_access();
  if not (r->>'manage')::boolean or (r->>'cost')::boolean or (r->>'owner')::boolean then raise exception 'FAIL: manager caps %', r; end if;
  perform pg_temp.as_user('cccccccc-0000-0000-0000-000000000001');  -- customer
  r := public.my_staff_access();
  if (r->>'view')::boolean or (r->>'level') is not null then raise exception 'FAIL: customer caps %', r; end if;
  perform set_config('role', 'postgres', true);
end $$;

-- cost price: owner yes; regular manager / staff / customer no
do $$
declare ok boolean; n int;
begin
  perform pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000001');
  if public.inv_item_cost('11111111-0000-0000-0000-000000000001') <> 5.10 then raise exception 'FAIL: owner cost'; end if;
  select count(*) into n from public.product_costs;
  if n <> 2 then raise exception 'FAIL: owner reads product_costs'; end if;
  foreach n in array array[1,2,3,4] loop
    perform pg_temp.as_user((array['aaaaaaaa-0000-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000001',
      'bbbbbbbb-0000-0000-0000-000000000003','cccccccc-0000-0000-0000-000000000001'])[n]::uuid);
    if exists (select 1 from public.product_costs) then raise exception 'FAIL: cost visible to user %', n; end if;
    ok := false;
    begin perform public.inv_item_cost('11111111-0000-0000-0000-000000000001'); exception when others then ok := true; end;
    if not ok then raise exception 'FAIL: inv_item_cost for user %', n; end if;
  end loop;
  perform set_config('role', 'postgres', true);
end $$;

-- the regular manager can NOT promote anyone to manager (only owners)
begin;
select pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000002');
do $$
declare ok boolean := false;
begin
  begin update public.profiles set role = 'manager' where id = 'cccccccc-0000-0000-0000-000000000001';
  exception when others then ok := sqlerrm like 'לבעלים בלבד%'; end;
  if not ok then raise exception 'FAIL: regular manager promoted someone'; end if;
  ok := false;
  begin perform public.set_staff_level('cccccccc-0000-0000-0000-000000000001', 'viewer');
  exception when others then ok := sqlerrm = 'לבעלים בלבד'; end;
  if not ok then raise exception 'FAIL: regular manager used set_staff_level'; end if;
  -- customer <-> agent still allowed
  update public.profiles set role = 'agent' where id = 'cccccccc-0000-0000-0000-000000000001';
  if (select role from public.profiles where id = 'cccccccc-0000-0000-0000-000000000001') <> 'agent' then raise exception 'FAIL: agent toggle'; end if;
end $$;
rollback;

-- count_only: scans a discontinued item explicitly, counts it; nothing else is added
begin;
select pg_temp.as_user('bbbbbbbb-0000-0000-0000-000000000002');
do $$
declare c uuid; n int; r record; ok boolean;
begin
  select count(*) into n from public.inv_lookup('N1');
  if n <> 1 then raise exception 'FAIL: discontinued lookup %', n; end if;
  select count(*) into n from public.inv_search('Old Doll');
  if n <> 2 then raise exception 'FAIL: search finds both discontinued (to choose from) %', n; end if;
  c := public.inv_open_count(null, 'מחסן', null);
  perform public.inv_save_line(c, '11111111-0000-0000-0000-000000000002', 5, null, 'N1');
  perform public.inv_save_line(c, '11111111-0000-0000-0000-000000000001', 9, null, 'A1');
  select count(*) into n from public.inventory_count_lines where count_id = c;
  if n <> 2 then raise exception 'FAIL: exactly the 2 saved lines, got %', n; end if;
  -- count_only cannot approve or export
  ok := false;
  begin perform public.inv_approve(c, 3); exception when others then ok := sqlerrm = 'להנהלה בלבד'; end;
  if not ok then raise exception 'FAIL: count_only approved'; end if;
  ok := false;
  begin perform public.inv_export_count(c); exception when others then ok := true; end;
  if not ok then raise exception 'FAIL: count_only exported'; end if;
  perform set_config('t.c', c::text, false);
end $$;
commit;

do $$ begin
  if (select is_active from public.products where id = '11111111-0000-0000-0000-000000000002') then raise exception 'FAIL: discontinued became active'; end if;
end $$;

-- exports: viewer (no price, no cost), regular manager (price, no cost), owner (both); sorted by category
do $$
declare e jsonb; c uuid := current_setting('t.c')::uuid;
begin
  perform pg_temp.as_user('bbbbbbbb-0000-0000-0000-000000000003');
  e := public.inv_export_count(c);
  if (e->>'with_price')::boolean or (e->>'with_cost')::boolean then raise exception 'FAIL: viewer flags'; end if;
  if e->'lines'->0->>'price' is not null or e->'lines'->0->>'cost' is not null then raise exception 'FAIL: viewer sees money'; end if;
  if e->'lines'->0->>'category' <> 'כדורים' or e->'lines'->1->>'category' <> 'ניגמרים' then raise exception 'FAIL: sorted by category %', e->'lines'; end if;
  if (e->'lines'->1->>'shown_on_site')::boolean then raise exception 'FAIL: hidden flag'; end if;

  perform pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000002');
  e := public.inv_export_stock();
  if not (e->>'with_price')::boolean or (e->>'with_cost')::boolean then raise exception 'FAIL: manager flags'; end if;
  if jsonb_array_length(e->'products') <> 4 then raise exception 'FAIL: stock rows'; end if;
  if e->'products'->0->>'category' <> 'אבגדה' then raise exception 'FAIL: stock sort'; end if;

  perform pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000001');
  e := public.inv_export_count(c);
  if (e->'lines'->0->>'cost')::numeric <> 5.10 or (e->'lines'->0->>'price')::numeric <> 12.90 then raise exception 'FAIL: owner money'; end if;
  if (e->'lines'->0->>'diff')::int <> -1 then raise exception 'FAIL: diff %', e->'lines'->0; end if;

  perform pg_temp.as_user('cccccccc-0000-0000-0000-000000000001');
  begin perform public.inv_export_stock(); raise exception 'FAIL: customer exported';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform set_config('role', 'postgres', true);
end $$;

-- count_approve approves; viewer reads lines but cannot count
begin;
select pg_temp.as_user('bbbbbbbb-0000-0000-0000-000000000001');
do $$
declare c uuid := current_setting('t.c')::uuid; v int;
begin
  select version into v from public.inventory_counts where id = c;
  perform public.inv_approve(c, v);
  if (select status from public.inventory_counts where id = c) <> 'approved' then raise exception 'FAIL: count_approve approve'; end if;
end $$;
rollback;
begin;
select pg_temp.as_user('bbbbbbbb-0000-0000-0000-000000000003');
do $$
declare ok boolean := false;
begin
  if (select count(*) from public.inventory_count_lines) <> 2 then raise exception 'FAIL: viewer reads lines'; end if;
  begin perform public.inv_open_count(null, 'x', null); exception when others then ok := true; end;
  if not ok then raise exception 'FAIL: viewer counted'; end if;
end $$;
rollback;

-- customers / anon see nothing
begin;
select pg_temp.as_user('cccccccc-0000-0000-0000-000000000001');
do $$ begin
  if exists (select 1 from public.inventory_count_lines) or exists (select 1 from public.staff_access) then raise exception 'FAIL: customer reads'; end if;
end $$;
rollback;
do $$ begin
  if has_function_privilege('anon', 'public.set_staff_level(uuid,text)', 'execute') then raise exception 'FAIL: anon'; end if;
  if has_function_privilege('authenticated', 'public.refresh_product_costs()', 'execute') then raise exception 'FAIL: refresh exposed'; end if;
  if has_function_privilege('authenticated', 'public.staff_level_for(uuid)', 'execute') then raise exception 'FAIL: level_for exposed'; end if;
end $$;

-- review fixes ------------------------------------------------------------
-- (1) even the OWNER cannot change a role into/out of manager directly
begin;
select pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000001');
do $$
declare ok boolean := false;
begin
  begin update public.profiles set role = 'customer' where id = 'aaaaaaaa-0000-0000-0000-000000000001';
  exception when others then ok := sqlerrm like 'לבעלים בלבד%'; end;
  if not ok then raise exception 'FAIL: owner demoted self directly (lockout)'; end if;
  ok := false;
  begin update public.profiles set role = 'manager' where id = 'bbbbbbbb-0000-0000-0000-000000000003';
  exception when others then ok := sqlerrm like 'לבעלים בלבד%'; end;
  if not ok then raise exception 'FAIL: owner promoted directly, bypassing set_staff_level'; end if;
end $$;
rollback;

-- (3) with a second owner, an owner CAN remove their own access; last owner still protected
begin;
select pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000001');
do $$
declare ok boolean := false;
begin
  if public.set_staff_level('aaaaaaaa-0000-0000-0000-000000000002', 'owner') <> 'owner' then raise exception 'FAIL: second owner'; end if;
  if public.set_staff_level('aaaaaaaa-0000-0000-0000-000000000001', 'none') is not null then raise exception 'FAIL: owner self-removal'; end if;
  if (select role from public.profiles where id = 'aaaaaaaa-0000-0000-0000-000000000001') <> 'customer' then raise exception 'FAIL: self role'; end if;
end $$;
select pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000002');
do $$
declare ok boolean := false;
begin
  begin perform public.set_staff_level('aaaaaaaa-0000-0000-0000-000000000002', 'viewer');
  exception when others then ok := sqlerrm = 'STAFF_LAST_OWNER'; end;
  if not ok then raise exception 'FAIL: last owner after self-removal'; end if;
end $$;
rollback;

-- (2) rivhit_before (holds cost) is not readable by logged-in users; other columns are
insert into public.product_edit_requests (product_id, rivhit_id, old_name, new_name, requested_by, status, rivhit_before)
values ('11111111-0000-0000-0000-000000000001', 101, 'Ball', 'Ball 2', 'aaaaaaaa-0000-0000-0000-000000000001', 'done', '{"cost_nis": 5.1}');
begin;
select pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000002');
do $$
declare ok boolean := false; n int;
begin
  select count(*) into n from (select id, status, last_error, finished_at from public.product_edit_requests) x;
  if n <> 1 then raise exception 'FAIL: manager reads edit requests %', n; end if;
  begin perform (select rivhit_before from public.product_edit_requests limit 1);
  exception when insufficient_privilege then ok := true; end;
  if not ok then raise exception 'FAIL: rivhit_before readable'; end if;
end $$;
rollback;

-- (8) staff below manager do not see access_changed events
begin;
select pg_temp.as_user('bbbbbbbb-0000-0000-0000-000000000003');
do $$ begin
  if exists (select 1 from public.inventory_events where kind = 'access_changed') then raise exception 'FAIL: viewer sees access log'; end if;
  if not exists (select 1 from public.inventory_events) then raise exception 'FAIL: viewer sees count history'; end if;
end $$;
select pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000001');
do $$ begin
  if not exists (select 1 from public.inventory_events where kind = 'access_changed') then raise exception 'FAIL: owner sees access log'; end if;
end $$;
rollback;

-- non-manager staff get category/hidden info for discontinued items via RPC
begin;
select pg_temp.as_user('bbbbbbbb-0000-0000-0000-000000000002');  -- count_only
do $$
declare r record; ok boolean := false;
begin
  if exists (select 1 from public.products where id = '11111111-0000-0000-0000-000000000002') then
    raise notice 'replica products RLS does not hide inactive rows (prod does); RPC still checked';
  end if;
  select * into r from public.inv_products_info(array['11111111-0000-0000-0000-000000000002'::uuid]);
  if r.category <> 'ניגמרים' or r.is_active then raise exception 'FAIL: products_info %', r; end if;
  select * into r from public.inv_product('11111111-0000-0000-0000-000000000002');
  if r.category <> 'ניגמרים' or r.sku <> 'N1' then raise exception 'FAIL: inv_product'; end if;
  if (select name from public.inv_actor_names(array['aaaaaaaa-0000-0000-0000-000000000001'::uuid])) <> 'Owner' then raise exception 'FAIL: actor names'; end if;
end $$;
select pg_temp.as_user('cccccccc-0000-0000-0000-000000000001');  -- customer
do $$
declare ok boolean := false;
begin
  begin perform public.inv_products_info(array['11111111-0000-0000-0000-000000000002'::uuid]); exception when others then ok := true; end;
  if not ok then raise exception 'FAIL: customer products_info'; end if;
  ok := false;
  begin perform public.inv_actor_names(array['aaaaaaaa-0000-0000-0000-000000000001'::uuid]); exception when others then ok := true; end;
  if not ok then raise exception 'FAIL: customer actor names'; end if;
end $$;
rollback;

select 'ALL STAFF-ACCESS CHECKS PASSED' as result;
