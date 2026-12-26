-- Tests for supabase/2026-12-finished-products.sql. THROWAWAY local database only, with the schema of production:
--   export MOVE_TEST_DIR=/var/lib/postgresql/fin-test OLD_PORT=55951 NEW_PORT=55952
--   scripts/move/test/clusters.sh start              (two servers with platform.sql; `stop` deletes them)
--   as postgres: scripts/move/test/old-side.sql, then as supabase_admin: drop schema awkward cascade
--   psql -h $MOVE_TEST_DIR -p 55951 -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 -f supabase/tests/finished-products.test.sql
-- The first failure stops the run ("FAIL: ..."); success ends with ALL FINISHED-PRODUCTS TESTS PASSED.
-- Part 1 is rolled back. Part 2 applies the file for good and needs two more sessions (dblink, over TLS as clusters.sh
-- sets it up). So a second run on the same database tests the file where it already is.
\set ON_ERROR_STOP 1
set client_min_messages = warning;
\o /dev/null
begin;

-- ------------------------------------------------------------------ helpers --
create temp sequence passed;      -- a rollback does not take its numbers back
create function pg_temp.ok(p_name text, p_ok boolean) returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'FAIL: %', p_name; end if;
  perform nextval('passed');
end $$;
create function pg_temp.eq(p_name text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception 'FAIL: % — got [%], want [%]', p_name, p_got, p_want; end if;
  perform nextval('passed');
end $$;
-- 1 owner, 2 manager, 3 count_approve, 4 count_only, 5 viewer, 6 customer, 7 agent
create function pg_temp.who(n integer) returns uuid language sql immutable as $$ select ('aaaaaaaa-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.pid(n integer) returns uuid language sql immutable as $$ select ('11111111-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
-- One statement as that person (0 = a guest), through the API's roles: its value, or the refusal.
create function pg_temp.run(p_who integer, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claims', case p_who when 0 then '' else json_build_object('sub', pg_temp.who(p_who))::text end, true);
  perform set_config('request.jwt.claim.sub', case p_who when 0 then '' else pg_temp.who(p_who)::text end, true);
  perform set_config('role', case p_who when 0 then 'anon' else 'authenticated' end, true);
  begin execute p_sql into v; exception when others then v := sqlerrm; end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return v;
end $$;
-- In one transaction now() stands still, so the past moves instead.
create function pg_temp.pass(p interval) returns void language plpgsql as $$
begin
  update public.product_edit_requests set requested_at = requested_at - p, started_at = started_at - p, finished_at = finished_at - p;
  update public.rivhit_moves set detected_at = detected_at - p;
  update public.rivhit_sync_runs set created_at = created_at - p, finished_at = finished_at - p;
end $$;
-- Nobody presses twice in the same second.
create function pg_temp.ask(n integer, p_back boolean default false, p_who integer default 1) returns text language plpgsql as $$
begin
  perform pg_temp.pass('2 seconds');
  return pg_temp.run(p_who, format('select public.finished_request(%L, %L)', pg_temp.pid(n), p_back));
end $$;
-- The same, and the row that it wrote.
create function pg_temp.asked(n integer, p_back boolean default false, p_who integer default 1) returns public.product_edit_requests language plpgsql as $$
declare v text := pg_temp.ask(n, p_back, p_who); q public.product_edit_requests%rowtype;
begin
  if v !~ '^[0-9a-f-]{36}$' then raise exception 'FAIL: a request for % was refused: %', n, v; end if;
  select * into q from public.product_edit_requests where id = v::uuid;
  return q;
end $$;
create function pg_temp.lists() returns jsonb language sql as $$ select pg_temp.run(1, 'select public.finished_products()')::jsonb $$;
create function pg_temp.names(p_list text) returns text language sql as
  $$ select string_agg(coalesce(x->>'name', x->'product'->>'name'), ',' order by i) from jsonb_array_elements(pg_temp.lists()->p_list) with ordinality e(x, i) $$;
create function pg_temp.item(p_list text, n integer) returns jsonb language sql as
  $$ select x from jsonb_array_elements(pg_temp.lists()->p_list) x where pg_temp.pid(n)::text in (x->>'id', x->'product'->>'id') $$;
create function pg_temp.site(n integer) returns text language sql as
  $$ select coalesce(group_id::text, '-') || ' ' || coalesce(category, '-') || case when is_active then ' shown' else ' hidden' end from public.products where id = pg_temp.pid(n) $$;
create function pg_temp.log(n integer) returns text language sql as
  $$ select string_agg(coalesce(from_group::text, '-') || '>' || to_group, ' ' order by id) from public.rivhit_moves where product_id = pg_temp.pid(n) and not initial $$;

-- What the engine writes (inventory-sync/db.ts): it takes the request, Rivhit confirms, the row of the site, done.
create function pg_temp.engine(p_request text) returns void language plpgsql as $$
declare r public.product_edit_requests%rowtype;
begin
  set local role service_role;
  update public.product_edit_requests set status = 'in_progress', attempts = attempts + 1, started_at = clock_timestamp()
    where id = p_request::uuid and status in ('pending', 'unknown') returning * into r;
  update public.products set group_id = r.new_group_id, category = r.new_category, is_active = r.new_group_id <> 999 where id = r.product_id;
  update public.product_edit_requests set status = 'done', last_error = null, finished_at = clock_timestamp() where id = r.id;
  reset role;
end $$;
-- A run of rivhit-sync (v22) has its row before it reads Rivhit, and closes it after its last write.
create function pg_temp.begins() returns uuid language sql as
  $$ insert into public.rivhit_sync_runs (mode, what, created_at) values ('sync', 'products', clock_timestamp()) returning id $$;
-- What it writes, from what it had read (see pg_temp.rivhit). Without its number it is one that begins now.
create function pg_temp.sync(p_read jsonb, p_run uuid default null) returns void language plpgsql as $$
declare v_run uuid := coalesce(p_run, pg_temp.begins()); v_now timestamptz := (select created_at from public.rivhit_sync_runs where id = v_run);
begin
  set local role service_role;
  insert into public.products (rivhit_id, name, description, price, sku, barcode, group_id, category, stock_quantity, picture_link, emoji, in_stock, is_active, updated_at)
    select (x->>'id')::int, x->>'name', coalesce(x->>'text', ''), (x->>'price')::numeric, x->>'sku', coalesce(x->>'barcode', ''), (x->>'group')::int, x->>'category', (x->>'stock')::int, coalesce(x->>'picture', ''), '🧸', true, true, v_now
    from jsonb_array_elements(p_read) x where (x->>'group')::int <> 999 and x->>'category' !~ 'נ[י]?גמר'
  on conflict (rivhit_id) do update set name = excluded.name, description = excluded.description, price = excluded.price, sku = excluded.sku,
    barcode = excluded.barcode, group_id = excluded.group_id, category = excluded.category, stock_quantity = excluded.stock_quantity,
    picture_link = excluded.picture_link, emoji = excluded.emoji, in_stock = excluded.in_stock, is_active = excluded.is_active, updated_at = excluded.updated_at;
  update public.products p set group_id = (x->>'group')::int, category = x->>'category', is_active = false
    from jsonb_array_elements(p_read) x
    where p.rivhit_id = (x->>'id')::int and ((x->>'group')::int = 999 or x->>'category' ~ 'נ[י]?גמר') and p.group_id is distinct from (x->>'group')::int;
  update public.products set is_active = false where updated_at < v_now and rivhit_id is not null;
  update public.rivhit_sync_runs set status = 'done', finished_at = clock_timestamp() where id = v_run;
  reset role;
end $$;
-- Rivhit as it is when somebody reads it now: every product as the site has it, but for those named here.
create function pg_temp.rivhit(p_other jsonb default '{}') returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('id', rivhit_id, 'name', name, 'text', description, 'price', price, 'sku', sku, 'barcode', barcode, 'group', group_id, 'category', category, 'stock', stock_quantity, 'picture', picture_link)
    || coalesce(p_other->rivhit_id::text, '{}')) from public.products where rivhit_id is not null $$;

-- ----------------------------------------------------------------- fixtures --
insert into auth.users (id, email) select pg_temp.who(i), 'p' || i || '@test' from generate_series(1, 7) i;
insert into public.profiles (id, role, full_name) values (pg_temp.who(1), 'manager', ' Boss '), (pg_temp.who(2), 'manager', ''), (pg_temp.who(3), 'customer', 'Approver'),
  (pg_temp.who(4), 'customer', 'Counter'), (pg_temp.who(5), 'customer', 'Viewer'), (pg_temp.who(6), 'customer', 'Shop'), (pg_temp.who(7), 'agent', 'Agent');
insert into public.staff_access (user_id, level) values (pg_temp.who(1), 'owner'), (pg_temp.who(3), 'count_approve'), (pg_temp.who(4), 'count_only'), (pg_temp.who(5), 'viewer');
-- What stands in 999 went there before there was a log.
insert into public.products (id, name, description, price, sku, barcode, rivhit_id, group_id, category, stock_quantity, picture_link, rotation_override, is_active, hidden_manually, updated_at)
  select pg_temp.pid(n), name, descr, price, sku, barcode, rivhit, grp, cat, stock, 'pic' || n, rot, true, hidden, now() - interval '3 minutes'
  from (values
    (1, 'Ball',    'תיאור', 12.5,  'S1', '72901', 101,  5,    'כדורים',       4,    90,   false),
    (2, 'Car',     null,    20,    'S2', '',      102,  7,    'מכוניות',      0,    null, false),
    (3, 'Doll',    '',      9.99,  'S3', null,    103,  7,    'מכוניות',      -3,   null, false),
    (4, 'Old',     '',      3,     'S4', '',      104,  999,  'ניגמרים',      0,    null, false),
    (5, 'Old too', '',      3,     'S5', '',      105,  999,  'ניגמרים',      -9,   null, false),
    (6, 'Hidden',  '',      5,     'S6', '',      106,  5,    'כדורים',       -1,   null, true),
    (7, 'By name', '',      5,     'S7', '',      107,  60,   'נגמרים 2024',  0,    null, false),
    (8, 'No link', '',      5,     'S8', '',      null, 5,    'כדורים',       -7,   null, false),
    (9, 'No idea', '',      5,     'S9', '',      109,  5,    'כדורים',       null, null, false)) v(n, name, descr, price, sku, barcode, rivhit, grp, cat, stock, rot, hidden);
select pg_temp.eq('fixtures: the triggers of the site hide what they always hid', (select string_agg(name, ',' order by id) from public.products where not is_active), 'Old,Old too,Hidden,By name');

-- ============================================================= the file ==
\ir ../2026-12-finished-products.sql
\ir ../2026-12-finished-products.sql
select pg_temp.ok('nothing changed in the products', (select bool_and(updated_at = now() - interval '3 minutes') from public.products) and pg_temp.log(1) is null);
select pg_temp.ok('the four new columns can be read, the record of Rivhit and the time cannot', (select bool_and(has_column_privilege('authenticated', 'public.product_edit_requests', c, 'select')) from unnest('{old_group_id,new_group_id,old_category,new_category,id,status,last_error}'::text[]) c)
  and not has_column_privilege('authenticated', 'public.product_edit_requests', 'rivhit_before', 'select') and not has_column_privilege('authenticated', 'public.product_edit_requests', 'started_at', 'select')
  and not has_any_column_privilege('anon', 'public.product_edit_requests', 'select') and not has_any_column_privilege('authenticated', 'public.product_edit_requests', 'insert,update'));
select pg_temp.eq('who may call what', (select string_agg(p.proname || ':' || has_function_privilege('anon', p.oid, 'execute')::int || has_function_privilege('authenticated', p.oid, 'execute')::int, ' ' order by p.proname)
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('finished_request', 'finished_products', 'is_finished_group', 'keep_new_move')),
  'finished_products:01 finished_request:01 is_finished_group:00 keep_new_move:00');
select pg_temp.eq('how they run', (select string_agg(p.proname || ':' || p.prosecdef::int || p.provolatile::text || p.proconfig::text, ' ' order by p.proname)
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('finished_request', 'finished_products', 'keep_new_move')),
  'finished_products:1s{search_path=public} finished_request:1v{search_path=public} keep_new_move:1v{search_path=public}');
select pg_temp.eq('the hand that keeps a new move comes before the ones that hide', (select string_agg(tgname, ' ' order by tgname collate "C") from pg_trigger where tgrelid = 'public.products'::regclass and tgtype & 18 = 18),
  'trg_aa_keep_new_move trg_apply_manual_hide trg_hide_discontinued trg_product_photo_apply');

select pg_temp.eq('the picking screen gets the id with the product, and all that it had', (select string_agg(k, ',' order by k collate "C") from public.products p, jsonb_object_keys(public._quote_product_json(p)) k where p.id = pg_temp.pid(1)),
  'barcode,id,is_active,name,picture_link,price,rivhit_id,rotation_override,sku,stock_quantity');
select pg_temp.eq('and it is the right one', (select public._quote_product_json(p)->>'id' from public.products p where p.id = pg_temp.pid(1)), pg_temp.pid(1)::text);
select pg_temp.eq('nobody calls that one by himself', (select string_agg(has_function_privilege(r, 'public._quote_product_json(public.products)', 'execute')::int::text, '') from unnest(array['anon', 'authenticated', 'service_role']) r), '000');

-- =============================================================== rights ==
select pg_temp.eq('who is refused: ' || w, pg_temp.ask(1, false, w) || '/' || pg_temp.ask(4, true, w) || '/' || pg_temp.run(w, 'select public.finished_products()'), 'להנהלה בלבד/להנהלה בלבד/להנהלה בלבד')
  from unnest(array[3, 4, 5, 6, 7]) w;
select pg_temp.ok('a guest does not even reach them', pg_temp.ask(1, false, 0) like 'permission denied%' and pg_temp.run(0, 'select public.finished_products()') like 'permission denied%');
select pg_temp.ok('and nobody left a trace', not exists (select 1 from public.product_edit_requests) and not exists (select 1 from public.inventory_events where kind like 'finished%'));
select pg_temp.ok('an ordinary manager may', pg_temp.run(2, 'select public.finished_products()') like '{%');

-- ============================================================== forward ==
create temp table r (k text primary key, id text);
insert into r values ('ball', pg_temp.ask(1));
select pg_temp.ok('it is written down, for the engine', (select (status, attempts, requested_by, rivhit_id, old_group_id, new_group_id, old_category, new_category) = ('pending', 0, pg_temp.who(1), 101, 5, 999, 'כדורים'::text, 'ניגמרים'::text)
  and started_at is null and finished_at is null and rivhit_before is null from public.product_edit_requests where id::text = (select id from r where k = 'ball')));
select pg_temp.ok('everything else is the same before and after', (select old_name = 'Ball' and new_name = old_name and old_barcode = '72901' and new_barcode = old_barcode and old_sku = 'S1' and new_sku = old_sku
  and old_price = 12.5 and new_price = old_price and old_description = 'תיאור' and new_description = old_description from public.product_edit_requests where product_id = pg_temp.pid(1)));
select pg_temp.eq('managers read where it goes, not the record of Rivhit; a customer reads nothing', concat_ws('/', pg_temp.run(1, 'select old_group_id || old_category || new_group_id || new_category from public.product_edit_requests'),
  pg_temp.run(1, 'select rivhit_before from public.product_edit_requests'), pg_temp.run(1, 'select * from public.product_edit_requests'), coalesce(pg_temp.run(6, 'select new_category from public.product_edit_requests'), 'nothing')),
  '5כדורים999ניגמרים/permission denied for table product_edit_requests/permission denied for table product_edit_requests/nothing');
select pg_temp.eq('the site does not change yet', pg_temp.site(1), '5 כדורים shown');
select pg_temp.ok('and it is in the history, with who', (select actor = pg_temp.who(1) and count_id is null and detail = jsonb_build_object('request_id', (select id from r where k = 'ball'),
  'old', '{"group_id": 5, "category": "כדורים"}'::jsonb, 'new', '{"group_id": 999, "category": "ניגמרים"}'::jsonb) from public.inventory_events where product_id = pg_temp.pid(1) and kind = 'finished_requested'));
select pg_temp.eq('a second one is told which one is open', pg_temp.ask(1) || '/' || pg_temp.ask(1, false, 2), format('INV_EDIT_PENDING:%s/INV_EDIT_PENDING:%1$s', (select id from r where k = 'ball')));
select pg_temp.eq('an edit of the name too', pg_temp.run(1, format('select public.inv_request_item_edit_v2(%L, ''Ball 2'', null, null)', pg_temp.pid(1))), 'INV_EDIT_PENDING:' || (select id from r where k = 'ball'));
insert into r values ('name', pg_temp.run(1, format('select public.inv_request_item_edit_v2(%L, ''Car 2'', null, null)', pg_temp.pid(2))));
select pg_temp.eq('and the other way round', pg_temp.ask(2), 'INV_EDIT_PENDING:' || (select id from r where k = 'name'));
select pg_temp.ok('an edit of the name has no group', (select old_group_id is null and new_group_id is null and new_category is null from public.product_edit_requests where id::text = (select id from r where k = 'name')));
select pg_temp.run(1, format('select public.inv_close_item_edit(%L, ''not needed'')', (select id from r where k = 'name')));
select pg_temp.ok('a closed one is in nobody''s way; no description is an empty one', (select status = 'pending' and new_group_id = 999 and old_description = '' and new_description = '' from pg_temp.asked(2)));
select pg_temp.ok('no barcode stays no barcode', (select old_barcode is null and new_barcode is null from pg_temp.asked(3)));
select pg_temp.ok('one that is hidden on the site can be moved', (select new_group_id = 999 from pg_temp.asked(6)));
select pg_temp.eq('no such product', pg_temp.ask(77), 'INV_NOT_FOUND');
select pg_temp.eq('no product at all', pg_temp.run(1, 'select public.finished_request(null)'), 'INV_NOT_FOUND');
select pg_temp.eq('not linked to Rivhit', pg_temp.ask(8) || '/' || pg_temp.ask(8, true), 'INV_PRODUCT_UNAVAILABLE/INV_PRODUCT_UNAVAILABLE');
select pg_temp.eq('already there, by its number and by its name', pg_temp.ask(4) || '/' || pg_temp.ask(7), 'INV_ALREADY_FINISHED/INV_ALREADY_FINISHED');
savepoint other_name;
update public.products set category = 'נגמרים' where id = pg_temp.pid(4); update public.products set category = 'נגמרים' where id = pg_temp.pid(5);
select pg_temp.ok('the group is called what its products say', (select new_group_id = 999 and new_category = 'נגמרים' from pg_temp.asked(9)));
rollback to other_name;
update public.products set category = '' where group_id = 999;
select pg_temp.eq('its number is enough', pg_temp.ask(4), 'INV_ALREADY_FINISHED');
select pg_temp.ok('and "ניגמרים" when none does', (select new_group_id = 999 and new_category = 'ניגמרים' from pg_temp.asked(9)));
rollback to other_name;

-- ========================================================= done, and back ==
select pg_temp.eq('not finished, so there is no way back', pg_temp.ask(1, true), 'INV_NOT_FINISHED');
select pg_temp.engine((select id from r where k = 'ball'));
select pg_temp.eq('after the engine it is off the site, and in the log', pg_temp.site(1) || ' ' || pg_temp.log(1), '999 ניגמרים hidden 5>999');
select pg_temp.eq('once more: it is there already', pg_temp.ask(1), 'INV_ALREADY_FINISHED');
insert into r values ('ball back', pg_temp.ask(1, true));
select pg_temp.ok('the way back goes to where it came from', (select (status, old_group_id, new_group_id, old_category, new_category) = ('pending', 999, 5, 'ניגמרים'::text, 'כדורים'::text) and new_name = old_name and new_price = old_price
  from public.product_edit_requests where id::text = (select id from r where k = 'ball back')));
select pg_temp.ok('and has a name of its own in the history', (select count(*) = 1 from public.inventory_events where product_id = pg_temp.pid(1) and kind = 'finished_back_requested' and detail->'new'->>'group_id' = '5'));
select pg_temp.eq('one at a time here too', pg_temp.ask(1, true), 'INV_EDIT_PENDING:' || (select id from r where k = 'ball back'));
select pg_temp.engine((select id from r where k = 'ball back'));
select pg_temp.eq('it is on the site again', pg_temp.site(1) || ' ' || pg_temp.log(1), '5 כדורים shown 5>999 999>5');
select pg_temp.eq('nobody knows where it was before', pg_temp.ask(4, true) || '/' || pg_temp.ask(7, true), 'INV_NO_FORMER_GROUP/INV_NO_FORMER_GROUP');
insert into public.rivhit_moves (product_id, from_group, from_category, to_group, to_category, detected_at, initial) values
  (pg_temp.pid(4), 7, 'מכוניות', 999, 'ניגמרים', now() - interval '90 days', true), (pg_temp.pid(4), 999, 'ניגמרים', 5, 'כדורים', now() - interval '80 days', false), (pg_temp.pid(4), 5, 'כדורים', 999, 'ניגמרים', now() - interval '70 days', false),
  (pg_temp.pid(4), 999, 'ניגמרים', 8, 'בובות', now() - interval '60 days', false),
  (pg_temp.pid(5), 7, 'מכוניות', 999, 'ניגמרים', now() - interval '90 days', true), (pg_temp.pid(5), 61, 'נגמרים 2023', 999, 'ניגמרים', now() - interval '70 days', false),
  (pg_temp.pid(7), 5, 'כדורים', 999, 'ניגמרים', now() - interval '90 days', false), (pg_temp.pid(7), 7, 'מכוניות', 60, 'נגמרים 2024', now() - interval '70 days', false);
select pg_temp.ok('it was there twice: the last move into the group counts, and no other', (select new_group_id = 5 and new_category = 'כדורים' from pg_temp.asked(4, true)));
select pg_temp.ok('a finished group of another number: the move into that one counts', (select new_group_id = 7 and new_category = 'מכוניות' from pg_temp.asked(7, true)));
select pg_temp.eq('it came from another finished group', pg_temp.ask(5, true), 'INV_NO_FORMER_GROUP');
-- Its category got another name in Rivhit after it left: the sync has written that one with the others that stand there.
savepoint renamed;
update public.product_edit_requests set status = 'cancelled' where product_id = pg_temp.pid(4);
update public.products set category = 'כדורים וספורט', updated_at = now() where group_id = 5 and is_active; -- a hidden one keeps the old name
select pg_temp.ok('the way back goes to the name of today', (select new_group_id = 5 and new_category = 'כדורים וספורט' from pg_temp.asked(4, true)));
rollback to renamed;
update public.product_edit_requests set status = 'cancelled' where product_id = pg_temp.pid(4);
update public.products set category = 'שם ישן', updated_at = now() - interval '71 days' where group_id = 5;
select pg_temp.ok('what nobody has written since it left is older than the log', (select new_group_id = 5 and new_category = 'כדורים' from pg_temp.asked(4, true)));
rollback to renamed;
update public.product_edit_requests set status = 'cancelled' where product_id = pg_temp.pid(4);
update public.products set category = 'נגמרים קיץ', updated_at = now() where group_id = 5 and is_active;
select pg_temp.eq('and it may be a finished one by now', pg_temp.ask(4, true), 'INV_NO_FORMER_GROUP');
rollback to renamed;
select pg_temp.engine(id::text) from public.product_edit_requests where product_id = pg_temp.pid(6) and status = 'pending';
select pg_temp.engine(pg_temp.ask(6, true));
select pg_temp.eq('hidden by hand before, and after the way back', pg_temp.site(6), '5 כדורים hidden');

-- ============================================================ the lists ==
delete from public.product_edit_requests; delete from public.rivhit_moves;
select pg_temp.eq('likely: stock 0 and below, the lowest first; not: hidden, finished, without a number in Rivhit, without a stock', pg_temp.names('likely'), 'Doll,Car');
select pg_temp.eq('a product has these fields', (select x::text from jsonb_array_elements(pg_temp.lists()->'likely') x limit 1),
  jsonb_build_object('id', pg_temp.pid(3), 'name', 'Doll', 'sku', 'S3', 'barcode', null, 'category', 'מכוניות', 'stock_quantity', -3, 'picture_link', 'pic3', 'rotation_override', null, 'price', 9.99)::text);
select pg_temp.eq('two empty lists are lists', (pg_temp.lists() - 'likely')::text, '{"open": [], "moved": []}');
update public.products set is_active = false where id in (pg_temp.pid(2), pg_temp.pid(3));
select pg_temp.eq('three too', pg_temp.lists()::text, '{"open": [], "moved": [], "likely": []}');
update public.products set is_active = true where id in (pg_temp.pid(2), pg_temp.pid(3));

insert into public.rivhit_moves (product_id, from_group, from_category, to_group, to_category, detected_at, initial) values
  (pg_temp.pid(4), 7, 'מכוניות', 999, 'ניגמרים', now() - interval '29 days', false), (pg_temp.pid(5), 7, 'מכוניות', 999, 'ניגמרים', now() - interval '31 days', false),
  (pg_temp.pid(7), 5, 'כדורים', 60, 'נגמרים 2024', now() - interval '2 days', false), (pg_temp.pid(3), 5, 'כדורים', 999, 'ניגמרים', now() - interval '1 day', false);
select pg_temp.eq('moved: 30 days, and only what is still there', pg_temp.names('moved'), 'By name,Old');
insert into public.rivhit_moves (product_id, from_group, from_category, to_group, to_category, detected_at, initial) values (pg_temp.pid(5), 5, 'כדורים', 999, 'ניגמרים', now() - interval '1 day', true);
select pg_temp.eq('what was only written down later is not news', pg_temp.names('moved'), 'By name,Old');
select pg_temp.ok('done in Rivhit: nobody is named', (select x->'by' = 'null' and x->>'from_category' = 'מכוניות' and x->'from_group' = '7' and (x->>'moved_at')::timestamptz = now() - interval '29 days' and x->>'category' = 'ניגמרים' and x->>'price' = '3'
  from pg_temp.item('moved', 4) x));
-- The group has another name by now, and is hidden on the site: the question has to say where it goes, and that it stays hidden.
savepoint renamed;
update public.products set category = 'מכוניות ומטוסים', updated_at = now() - interval '1 day' where group_id = 7;
select pg_temp.eq('where it goes back to, by the name of today', pg_temp.item('moved', 4)->>'from_category', 'מכוניות ומטוסים');
select pg_temp.eq('and the request says the same', (select new_category from pg_temp.asked(4, true)), 'מכוניות ומטוסים');
select pg_temp.eq('it comes back to the site', pg_temp.item('moved', 4)->>'hidden', 'false');
insert into public.catalog_hidden_groups (group_id) values (7);
select pg_temp.eq('its category is hidden there: it does not', (pg_temp.item('moved', 4)->>'hidden') || '/' || (pg_temp.item('moved', 7)->>'hidden'), 'true/false');
update public.products set hidden_manually = true where id = pg_temp.pid(7);
select pg_temp.eq('or it is hidden itself', pg_temp.item('moved', 7)->>'hidden', 'true');
rollback to renamed;
select pg_temp.engine(pg_temp.ask(1)), pg_temp.engine(pg_temp.ask(2, false, 2));
select pg_temp.eq('the newest first', pg_temp.names('moved'), 'Car,Ball,By name,Old');
select pg_temp.eq('asked for here: by whom', (pg_temp.item('moved', 1)->>'by') || '/' || (pg_temp.item('moved', 2)->>'by'), 'Boss/צוות');
select pg_temp.pass('3 days');
select pg_temp.sync(pg_temp.rivhit('{"101": {"group": 5, "category": "כדורים"}}'));
select pg_temp.pass('1 hour');
select pg_temp.sync(pg_temp.rivhit('{"101": {"group": 999, "category": "ניגמרים"}}'));
select pg_temp.ok('taken back and moved again in Rivhit: that was not him', pg_temp.log(1) = '5>999 999>5 5>999' and pg_temp.item('moved', 1)->'by' = 'null');
-- The answer of Rivhit was lost, the sync saw the move, and hours later somebody pressed "בדיקה חוזרת".
insert into r values ('doll', pg_temp.ask(3));
update public.product_edit_requests set status = 'unknown', started_at = clock_timestamp() where id::text = (select id from r where k = 'doll');
select pg_temp.sync(pg_temp.rivhit('{"103": {"group": 999, "category": "ניגמרים"}}'));
select pg_temp.pass('5 hours');
select pg_temp.engine((select id from r where k = 'doll'));
select pg_temp.eq('confirmed only later: it was him all the same', pg_temp.item('moved', 3)->>'by', 'Boss');
-- Rivhit refused it here, and his father moved it a few minutes later.
insert into r values ('by father', pg_temp.ask(9));
update public.product_edit_requests set status = 'failed', finished_at = clock_timestamp() where id::text = (select id from r where k = 'by father');
select pg_temp.sync(pg_temp.rivhit('{"109": {"group": 999, "category": "ניגמרים"}}'));
select pg_temp.ok('refused here and done in Rivhit: that was not him', pg_temp.item('moved', 9)->'by' = 'null');
delete from public.rivhit_moves where product_id = pg_temp.pid(9); update public.products set group_id = 5, category = 'כדורים', is_active = true where id = pg_temp.pid(9); delete from public.rivhit_moves where product_id = pg_temp.pid(9);
insert into public.products (id, name, price, rivhit_id, group_id, category, is_active) select pg_temp.pid(1000 + g), 'N' || g, 1, 1000 + g, 999, 'ניגמרים', false from generate_series(1, 70) g;
insert into public.rivhit_moves (product_id, from_group, to_group, to_category, detected_at) select pg_temp.pid(1000 + g), 5, 999, 'ניגמרים', now() - g * interval '1 hour' from generate_series(1, 70) g;
select pg_temp.eq('60 at the most, the newest', (select count(*) || ' ' || (min(x->>'moved_at')::timestamptz >= now() - interval '66 hours') from jsonb_array_elements(pg_temp.lists()->'moved') x), '60 true');

-- ------------------------------------------------------------------ open --
delete from public.product_edit_requests;
insert into r values ('open car', pg_temp.run(1, format('select public.inv_request_item_edit_v2(%L, ''Nine'', null, null)', pg_temp.pid(9))));
select pg_temp.eq('an edit of a name is not a move', pg_temp.lists()->>'open', '[]');
delete from public.product_edit_requests;
insert into r values ('open', pg_temp.ask(9));
select pg_temp.eq('a request that waits', pg_temp.lists()->>'open', jsonb_build_array(jsonb_build_object('id', (select id from r where k = 'open'), 'status', 'pending', 'last_error', null, 'back', false,
  'product', jsonb_build_object('id', pg_temp.pid(9), 'name', 'No idea', 'sku', 'S9', 'barcode', '', 'category', 'כדורים', 'stock_quantity', null, 'picture_link', 'pic9', 'rotation_override', null, 'price', 5)))::text);
create function pg_temp.open_as(p text, p_error text default null) returns text language plpgsql as $$
begin
  update public.product_edit_requests set status = p, last_error = p_error, started_at = clock_timestamp(), finished_at = case when p in ('done', 'failed', 'cancelled') then clock_timestamp() end where id::text = (select id from r where k = 'open');
  return (select string_agg((x->>'status') || coalesce(':' || (x->>'last_error'), ''), ',') from jsonb_array_elements(pg_temp.lists()->'open') x);
end $$;
select pg_temp.eq('what is over is gone, what was refused stays', concat_ws(' ', pg_temp.open_as('in_progress'), pg_temp.open_as('unknown', 'x'), coalesce(pg_temp.open_as('done'), '-'), coalesce(pg_temp.open_as('cancelled'), '-'), pg_temp.open_as('failed', 'no')),
  'in_progress unknown:x - - failed:no');
savepoint refused;
select pg_temp.pass('23 hours 58 minutes');
select pg_temp.eq('for a day', pg_temp.names('open'), 'No idea');
select pg_temp.pass('5 minutes');
select pg_temp.eq('and not longer', pg_temp.names('open'), null);
rollback to refused;
select pg_temp.sync(pg_temp.rivhit('{"109": {"group": 999, "category": "ניגמרים"}}'));
select pg_temp.eq('nor when it was done in Rivhit since', pg_temp.names('open'), null);
rollback to refused;
select pg_temp.ask(9);
select pg_temp.ok('nor when it was asked for again', jsonb_array_length(pg_temp.lists()->'open') = 1 and pg_temp.item('open', 9)->>'status' = 'pending');
select pg_temp.engine(id::text) from public.product_edit_requests where status = 'pending';
select pg_temp.eq('and that went well', pg_temp.names('open'), null);
rollback to refused;
select pg_temp.open_as('in_progress'), pg_temp.pass('9 minutes');
select pg_temp.eq('a run may take a while', pg_temp.item('open', 9)->>'status', 'in_progress');
select pg_temp.pass('2 minutes');
select pg_temp.eq('but not 10 minutes: that one died, look again', pg_temp.item('open', 9)->>'status', 'unknown');
rollback to refused;
select pg_temp.engine(pg_temp.ask(2, true)), pg_temp.ask(2), pg_temp.ask(3, true);
select pg_temp.ok('the way back says so', pg_temp.item('open', 2)->'back' = 'false' and pg_temp.item('open', 3)->'back' = 'true' and pg_temp.item('open', 3)->'product'->>'category' = 'ניגמרים');

-- ============================================================= the race ==
delete from public.product_edit_requests; delete from public.rivhit_moves; delete from public.products where rivhit_id > 1000;
update public.products set group_id = 7, category = 'מכוניות' where id in (pg_temp.pid(2), pg_temp.pid(3)); update public.products set group_id = 5, category = 'כדורים' where id in (pg_temp.pid(1), pg_temp.pid(9));
delete from public.rivhit_moves;
select pg_temp.sync(pg_temp.rivhit());
select pg_temp.eq('an ordinary run', concat_ws('/', pg_temp.site(1), pg_temp.site(4), pg_temp.site(6), pg_temp.log(1)), '5 כדורים shown/999 ניגמרים hidden/5 כדורים hidden');
savepoint quiet;
create temp table read on commit drop as select pg_temp.begins() as run, pg_temp.rivhit('{"101": {"name": "Ball XL", "price": 13}}') as items;
select pg_temp.engine(pg_temp.ask(1));
savepoint moved_now;
drop trigger trg_aa_keep_new_move on public.products;
select pg_temp.sync(items, run) from read;
select pg_temp.eq('WITHOUT THE TRIGGER: the sync had read Rivhit before the move, and the product is on the site again', pg_temp.site(1) || ' ' || pg_temp.log(1), '5 כדורים shown 5>999 999>5');
rollback to moved_now;
select pg_temp.sync(items, run) from read;
select pg_temp.eq('with it: it stays where it was put, and the log has the one move that somebody made', pg_temp.site(1) || ' ' || pg_temp.log(1), '999 ניגמרים hidden 5>999');
select pg_temp.ok('everything else of that write is taken', (select name = 'Ball XL' and price = 13 and not in_stock from public.products where id = pg_temp.pid(1)));
select pg_temp.eq('and he is still the one who did it', pg_temp.item('moved', 1)->>'by', 'Boss');
-- It was a mistake, and his father puts it right in Rivhit: a run that begins after the move has read that.
select pg_temp.sync(pg_temp.rivhit('{"101": {"group": 5, "category": "כדורים"}}'));
select pg_temp.eq('the next run is not held, and "עדכן עכשיו" is one', pg_temp.site(1) || ' ' || pg_temp.log(1), '5 כדורים shown 5>999 999>5');
rollback to quiet;
create temp table read on commit drop as select pg_temp.begins() as run;
select pg_temp.pass('11 minutes');
select pg_temp.engine(pg_temp.ask(1));
select pg_temp.sync(pg_temp.rivhit('{"101": {"group": 8, "category": "בובות"}}'));
select pg_temp.eq('a run that died and never closed its row holds nothing', (select status from public.rivhit_sync_runs where id = (select run from read)) || ' ' || pg_temp.site(1), 'running 8 בובות shown');
rollback to quiet;
create temp table read on commit drop as select pg_temp.begins() as run, '[]'::jsonb as items;
select pg_temp.engine(pg_temp.ask(1));
update public.rivhit_sync_runs set status = 'done', finished_at = clock_timestamp();
update read set run = pg_temp.begins(), items = pg_temp.rivhit();
select pg_temp.engine(pg_temp.ask(1, true));
select pg_temp.eq('"להחזיר" right after it is not held', pg_temp.site(1), '5 כדורים shown');
savepoint back_now;
drop trigger trg_aa_keep_new_move on public.products;
select pg_temp.sync(items, run) from read;
select pg_temp.eq('WITHOUT THE TRIGGER, on the way back: hidden again', pg_temp.site(1) || ' ' || pg_temp.log(1), '999 ניגמרים hidden 5>999 999>5 5>999');
rollback to back_now;
select pg_temp.sync(items, run) from read;
select pg_temp.eq('with it: on the site', pg_temp.site(1) || ' ' || pg_temp.log(1), '5 כדורים shown 5>999 999>5');
select pg_temp.sync(pg_temp.rivhit('{"101": {"group": 999, "category": "ניגמרים"}}'));
select pg_temp.eq('moved again in Rivhit right after it: the next run takes it off', pg_temp.site(1) || ' ' || pg_temp.log(1), '999 ניגמרים hidden 5>999 999>5 5>999');
rollback to back_now;
insert into r values ('new name', pg_temp.run(1, format('select public.inv_request_item_edit_v2(%L, ''Ball 3'', null, null)', pg_temp.pid(1))));
update public.product_edit_requests set requested_at = clock_timestamp(), status = 'done', finished_at = clock_timestamp() where id::text = (select id from r where k = 'new name');
select pg_temp.sync(items, run) from read;
select pg_temp.eq('and a new name in the same minute changes nothing about that', pg_temp.site(1), '5 כדורים shown');
rollback to back_now;
-- The run looked at the groups of the site before the way back was finished: then it only puts away what it did not write.
update public.products set is_active = false where updated_at < clock_timestamp() and rivhit_id = 101;
select pg_temp.eq('nor is it put away with those that the run did not write', pg_temp.site(1), '5 כדורים shown');
select pg_temp.run(1, format('select public.set_product_hidden(%L, true)', pg_temp.pid(1)));
select pg_temp.eq('"הסתרה מהאתר" in the same minute works', pg_temp.site(1), '5 כדורים hidden');
rollback to back_now;
select pg_temp.run(1, 'select public.set_group_hidden(5, true)');
select pg_temp.eq('and so does hiding the whole category', pg_temp.site(1), '5 כדורים hidden');
rollback to back_now;
select pg_temp.pass('11 minutes');
update public.products set is_active = false where id = pg_temp.pid(1);
select pg_temp.eq('10 minutes later it can be put away', pg_temp.site(1), '5 כדורים hidden');
rollback to quiet;
create temp table read on commit drop as select pg_temp.begins() as run; -- one that is at it all the time
insert into r values ('refused', pg_temp.ask(1));
update public.product_edit_requests set status = 'failed', finished_at = clock_timestamp() where id::text = (select id from r where k = 'refused');
select pg_temp.sync(pg_temp.rivhit('{"101": {"group": 999, "category": "ניגמרים"}}'));
select pg_temp.eq('a request that was refused holds nothing', pg_temp.site(1), '999 ניגמרים hidden');
select pg_temp.sync(pg_temp.rivhit('{"101": {"group": 8, "category": "בובות"}}'));
select pg_temp.eq('nor when it was moved there by hand, and on', pg_temp.site(1), '8 בובות shown');
rollback to quiet;
create temp table read on commit drop as select pg_temp.begins() as run;
insert into r values ('late', pg_temp.ask(1));
update public.product_edit_requests set status = 'done', finished_at = clock_timestamp() where id::text = (select id from r where k = 'late');
select pg_temp.sync(pg_temp.rivhit('{"101": {"group": 999, "category": "ניגמרים"}}'));
select pg_temp.eq('Rivhit took it and the site did not: the sync brings it', pg_temp.site(1), '999 ניגמרים hidden');
rollback to quiet;

\o
select last_value || ' checks of part 1 passed' as result from passed;
rollback;

-- ============================================== two people, the same moment ==
\o /dev/null
\ir ../2026-12-finished-products.sql
create schema t;
create function t.link(p text) returns void language sql as $$ select extensions.dblink_connect(p, format('host=127.0.0.1 port=%s dbname=%s user=postgres password=postgres sslmode=require', current_setting('port'), current_database())) $$;
-- As the manager, through the API's role: the answer, or the refusal.
create function t.ask(p uuid) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claims', '{"sub": "aaaaaaaa-0000-4000-8000-00000000000a"}', true); perform set_config('role', 'authenticated', true);
  begin v := public.finished_request(p)::text; exception when others then v := sqlerrm; end;
  perform set_config('role', 'none', true);
  return v;
end $$;
insert into auth.users (id, email) values ('aaaaaaaa-0000-4000-8000-00000000000a', 'two@test');
insert into public.profiles (id, role, full_name) values ('aaaaaaaa-0000-4000-8000-00000000000a', 'manager', 'Two');
insert into public.products (id, name, price, rivhit_id, group_id, category, updated_at) values
  ('22222222-0000-4000-8000-000000000001', 'First', 1, 900001, 5, 'כדורים', now()), ('22222222-0000-4000-8000-000000000002', 'Second', 1, 900002, 5, 'כדורים', now());
select t.link('s1'), t.link('s2');
do $$
declare a text; b text;
begin
  perform extensions.dblink_exec('s1', 'begin');
  select x into a from extensions.dblink('s1', $q$select t.ask('22222222-0000-4000-8000-000000000002')$q$) d(x text);
  perform extensions.dblink_send_query('s2', $q$select t.ask('22222222-0000-4000-8000-000000000002')$q$);
  perform pg_sleep(0.4);
  if a !~ '^[0-9a-f-]{36}$' or extensions.dblink_is_busy('s2') <> 1 then raise exception 'FAIL: the second one waits for the first (%)', a; end if;
  perform extensions.dblink_exec('s1', 'commit');
  select x into b from extensions.dblink_get_result('s2') d(x text);
  perform * from extensions.dblink_get_result('s2') d(x text);
  if b is distinct from 'INV_EDIT_PENDING:' || a then raise exception 'FAIL: both pressed in the same moment — got [%], want [INV_EDIT_PENDING:%]', b, a; end if;
end $$;
-- The sync is in the middle of writing 500 products (it waits at the first one) when the move of the second is finished.
do $$
begin
  insert into public.rivhit_sync_runs (mode, what) values ('sync', 'test');
  perform extensions.dblink_exec('s1', 'begin');
  perform extensions.dblink_exec('s1', $q$update public.products set emoji = emoji where rivhit_id = 900001$q$);
  perform extensions.dblink_send_query('s2', $q$insert into public.products (rivhit_id, name, price, group_id, category, is_active, updated_at)
    select 900000 + i, 'as read', 2, 5, 'כדורים', true, now() from generate_series(1, 2) i
    on conflict (rivhit_id) do update set name = excluded.name, price = excluded.price, group_id = excluded.group_id, category = excluded.category, is_active = excluded.is_active, updated_at = excluded.updated_at$q$);
  perform pg_sleep(0.4);
  if extensions.dblink_is_busy('s2') <> 1 then raise exception 'FAIL: the sync has to wait here'; end if;
end $$;
update public.products set group_id = 999, category = 'ניגמרים', is_active = false where rivhit_id = 900002;
update public.product_edit_requests set status = 'done', started_at = now(), finished_at = now() where product_id = '22222222-0000-4000-8000-000000000002';
do $$
declare v text;
begin
  perform extensions.dblink_exec('s1', 'commit');
  perform * from extensions.dblink_get_result('s2') d(x text);
  perform * from extensions.dblink_get_result('s2') d(x text);
  select string_agg(name || ' ' || price || ' ' || group_id || ' ' || is_active, ', ' order by rivhit_id) into v from public.products where rivhit_id in (900001, 900002);
  if v <> 'as read 2 5 true, as read 2 999 false' then raise exception 'FAIL: finished in the middle of a run — got [%]', v; end if;
end $$;
select extensions.dblink_disconnect('s1'), extensions.dblink_disconnect('s2');
delete from public.product_edit_requests where requested_by = 'aaaaaaaa-0000-4000-8000-00000000000a';
delete from public.inventory_events where actor = 'aaaaaaaa-0000-4000-8000-00000000000a';
delete from public.products where rivhit_id in (900001, 900002);
delete from public.rivhit_sync_runs where what = 'test';
delete from public.profiles where id = 'aaaaaaaa-0000-4000-8000-00000000000a';
delete from auth.users where id = 'aaaaaaaa-0000-4000-8000-00000000000a';
drop schema t cascade;
\o
select 'ALL FINISHED-PRODUCTS TESTS PASSED' as result;
