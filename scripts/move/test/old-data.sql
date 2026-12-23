-- TEST ONLY. About as much data as production has (psql variable `sheets` = rows
-- of image_sheets, 180 KB each). Written with triggers off, as it is a snapshot.
\set ON_ERROR_STOP 1
set client_min_messages = warning;
select setseed(0.42);
set session_replication_role = replica;
create function pg_temp.id(p text) returns uuid language sql immutable as $$ select md5(p)::uuid $$;
create function pg_temp.word(n int) returns text language sql immutable as $$ select (array['רובוט','מכונית שלט','בובה','כדור גומי 1/12','סליים','לגו 72 יח׳','פאזל "גדול"','עגלה','סביבון','קלפים'])[1 + n % 10] || ' ' || n $$;

-- Random, so that no statement holds them: run.sh looks for them in the logs.
select vault.create_secret('rivhit-' || encode(extensions.gen_random_bytes(20), 'hex'), 'rivhit_api_token', 'Rivhit'), vault.create_secret('sync-' || encode(extensions.gen_random_bytes(20), 'hex'), 'sync_trigger_secret');
insert into public.secret_store values ('orient_run_token', 'orient-' || encode(extensions.gen_random_bytes(20), 'hex')), ('other', 'סוד');

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, last_sign_in_at)
  select '00000000-0000-0000-0000-000000000000', pg_temp.id('user' || g), 'authenticated', 'authenticated', case when g > 9 then '05240000' || g || '@phone.kerem-toys.invalid' else 'user' || g || '@example.com' end,
    extensions.crypt('password' || g, extensions.gen_salt('bf', 4)), now(), case when g > 9 then '{"provider": "email", "express": {"rivhit_id": 7, "at": "2026-11-01"}}' else '{"provider": "email", "providers": ["email"]}' end::jsonb,
    jsonb_build_object('full_name', 'לקוח ' || g), now() - g * interval '1 day', now(), now() from generate_series(1, 12) g;
insert into auth.identities (provider_id, user_id, identity_data, provider, created_at) select id::text, id, jsonb_build_object('sub', id, 'email', email), 'email', created_at from auth.users;
insert into auth.sessions (id, user_id, created_at, aal) select pg_temp.id('s' || id), id, now(), 'aal1' from auth.users;
insert into auth.mfa_amr_claims select id, created_at, now(), 'password', pg_temp.id('amr' || id) from auth.sessions;
-- renewed twice: two used tokens and a living one per session
insert into auth.refresh_tokens (instance_id, token, user_id, revoked, created_at, updated_at, parent, session_id)
  select '00000000-0000-0000-0000-000000000000', format('r%s-%s', n, left(md5(s.id::text), 9)), s.user_id::text, n < 3, now(), now(), case when n > 1 then format('r%s-%s', n - 1, left(md5(s.id::text), 9)) end, s.id
  from auth.sessions s, generate_series(1, 3) n order by s.id, n;
insert into public.profiles (id, email, full_name, business_name, phone, role, rivhit_customer_id, discount_percent, agent_user_id, agent_source)
  select id, email, 'שם ' || n, 'עסק ' || n, '052400000' || n, case n when 1 then 'manager' when 2 then 'agent' else 'customer' end, n, n, case when n > 5 then pg_temp.id('user2') end, case when n > 5 then 'pulled' end
  from (select *, row_number() over (order by created_at desc) n from auth.users) u;
insert into public.staff_access (user_id, level) values (pg_temp.id('user1'), 'owner'), (pg_temp.id('user3'), 'count_only');
insert into public.quote_access (user_id, level, name) values (pg_temp.id('user4'), 'worker', 'עובד');
insert into public.customers (rivhit_id, name, phone, agent_id, discount_percent) select g, 'לקוח רווחית ' || g, '05' || g, g % 5, g % 30 from generate_series(1, 560) g;

insert into public.products (id, name, description, price, category, sku, rivhit_id, group_id, barcode, stock_quantity, picture_link, is_active, in_stock, updated_at)
  select pg_temp.id('p' || g), pg_temp.word(g), repeat('תיאור ', g % 20), round((g % 900) / 7.0, 2), 'קטגוריה ' || g % 20, lpad(g::text, 6, '0'), g, case when g <= 689 then g % 20 else 999 end, '729' || g, g % 300 - 5,
    'https://api.rivhit.co.il/online/FileService.svc/getItemPic/1/' || md5(g::text), g <= 689, g <= 689, now() from generate_series(1, 7574) g;
-- A photo the manager uploaded: its address names the project.
update public.products set picture_link = 'https://mcdchalyzeqjkkgfeznd.supabase.co/storage/v1/object/public/product-photos/' || id || '/1795700000000.jpg' where rivhit_id in (3, 5, 8);
insert into public.product_photos (product_id, url, replace_rivhit, rivhit_picture_link, created_by) select id, picture_link, true, '', pg_temp.id('user1') from public.products where rivhit_id in (3, 5, 8);
insert into storage.objects (bucket_id, name, metadata) select 'product-photos', id || '/1795700000000.jpg', jsonb_build_object('size', 100000 + rivhit_id, 'mimetype', 'image/jpeg') from public.products where rivhit_id in (3, 5, 8);
insert into public.product_costs (product_id, rivhit_id, cost_nis) select id, rivhit_id, price / 2 from public.products;
insert into public.image_audit select id, picture_link, 6, 200, now() from public.products where is_active;
insert into public.price_overrides (product_id, user_id, price, updated_by) values (pg_temp.id('p1'), null, 9.99, pg_temp.id('user1'));
insert into public.collections (id, name, slug, discount_percent) values (pg_temp.id('c1'), 'חנוכה', 'cc31ebt9b12v', 12.5);
insert into public.collection_products (collection_id, product_id, sort_order, price_override) select pg_temp.id('c1'), pg_temp.id('p' || g), g, case when g % 3 = 0 then g end from generate_series(1, 247) g;
insert into public.site_settings values ('min_order_total', '3500'), ('enforce_order_rules', 'on'), ('prices_include_vat', 'true');
insert into public.orders (id, user_id, total, contact_name, created_at, rivhit_doc_id) select pg_temp.id('o' || g), pg_temp.id('user' || 1 + g % 12), g * 1000, 'איש קשר', now() - g * interval '1 day', 7000 + g from generate_series(1, 40) g;
insert into public.order_items (order_id, product_id, product_name, unit_price, quantity) select pg_temp.id('o' || 1 + g % 40), pg_temp.id('p' || 1 + g % 600), pg_temp.word(g), g / 10.0, g % 50 + 1 from generate_series(1, 400) g;
insert into public.rivhit_sync_runs (mode, what, status, summary, created_at, finished_at) select 'sync', 'products', 'done', jsonb_build_object('products', jsonb_build_object('synced', 689), 'n', g), now() - g * interval '15 minutes', now() from generate_series(1, 14000) g;
insert into public.rivhit_moves (product_id, from_group, to_group, name) select pg_temp.id('p' || g), 1, 999, pg_temp.word(g) from generate_series(1, 300) g;
insert into public.inventory_counts (id, status, created_by, mode, finished_at) values (pg_temp.id('k1'), 'done', pg_temp.id('user1'), 'live', now()), (pg_temp.id('k2'), 'draft', pg_temp.id('user3'), null, null);
insert into public.inventory_count_lines (count_id, product_id, rivhit_id, product_name, counted_qty, baseline_qty, counted_by, counted_at, sync_status)
  select pg_temp.id(case when g <= 300 then 'k1' else 'k2' end), pg_temp.id('p' || g), g, pg_temp.word(g), g, g - 1, pg_temp.id('user3'), now() - interval '2 days', case when g <= 300 then 'done' else 'pending' end from generate_series(1, 320) g;
insert into public.inventory_events (at, actor, count_id, product_id, kind, detail) select now(), pg_temp.id('user3'), pg_temp.id('k1'), pg_temp.id('p' || g % 300 + 1), 'line_saved', jsonb_build_object('before', null, 'after', jsonb_build_object('counted_qty', g, 'שם', 'ערך')) from generate_series(1, 3000) g;
update public.inventory_settings set rivhit_writes_enabled = true, rivhit_customer_id = 367;
update public.quote_settings set writes_enabled = true, allowed_customer_ids = null;
insert into public.quotes (number, customer_id, customer_name, doc_date, amount, comments, is_closed, details, details_hash, details_at, line_count, list_synced_at)
  select g, g % 560 + 1, 'לקוח ' || g, date '2025-01-01' + g % 700, g / 3.0, case when g % 100 = 0 then 'ביטול הצעת מחיר מספר ' || g else E'שורה א\r\nשורה ב' end, g % 100 = 0,
    jsonb_build_object('customer_id', g, 'comments', 'הערה "עם" מירכאות', 'items', (select jsonb_agg(jsonb_build_object('line', i, 'item_id', i, 'catalog_number', lpad(i::text, 6, '0'), 'description', pg_temp.word(i), 'quantity', 1.50, 'bruto_price_nis', i / 7.0, 'price_nis', i / 7.0,
      'discount', 0, 'total_line', i / 5.0, 'storage_id', 1, 'mtc_code', '', 'price_mtc', 0, 'is_closed', false)) from generate_series(1, 5 + g % 40) i)), md5(g::text), now(), 5 + g % 40, now()
  from generate_series(4142, 7762) g;
insert into public.quote_line_marks (quote_number, line, item_id, state, picked_qty, marked_name, marked_at) select 7000 + g, 1, 1, 'picked', 2.50, 'עובד', now() - interval '3 days' from generate_series(1, 100) g;
insert into public.quote_corrections (id, kind, source_number, customer_id, base_hash, base_snapshot, lines, status, created_by, new_number, new_started_at) select pg_temp.id('q' || g), 'correction', 7000 + g, 1, 'h', '{}', '[{"src_line": 1, "item_id": 1, "quantity": 2.50, "price_nis": 1.10}]', 'done', pg_temp.id('user4'), 7600 + g, now() from generate_series(1, 20) g;
insert into public.quote_corrections (id, kind, source_number, customer_id, base_hash, base_snapshot, lines, status, created_by) values (pg_temp.id('waiting'), 'correction', 7100, 1, 'h', '{}', '[]', 'approved', pg_temp.id('user4'));
insert into public.quote_events (quote_number, kind, detail) select 7000 + g % 100, 'marked', jsonb_build_object('line', g) from generate_series(1, 5000) g;
insert into public.image_sheets (name, sheet) select 'sheet' || g, (select string_agg(encode(sha256((g || '-' || i)::text::bytea), 'base64'), '') from generate_series(1, 4000) i) from generate_series(1, :sheets) g;
insert into supabase_migrations.schema_migrations select '202612' || g, array['select 1; -- ROLLBACK: ''x''', E'שורה\n'], 'm' || g, 'me' from generate_series(10, 60) g;
insert into public.wa_settings values (1, '{"a": "ב"}');

insert into awkward."Every Type" (t, v, c, n, n2, f, r, b, d, ts, tz, i, u, ip, raw, j, jb, ta, ia, ua, da, m, ma, p, a, bits, vec, rng) values
  ('שלום "עולם" \ ''גרש'' , (סוגריים)' || E'\n\t\r', 'א', 'ab', 1.50, 1.5, 0.1, 0.1, true, '2026-12-23', '2026-12-23 10:00:00.123456', '2026-12-23 10:00:00.123456+02', '1 year 2 mons 3 days 04:05:06.789', gen_random_uuid(), '10.0.0.1/8',
   '\x00ff5c0a', E'{"b":1,  "a" : [1, 2],\n "b":2}', '{"b": 1.10, "a": "\u05d0", "deep": {"x": [null, true, 1e30]}}', array['a,b', 'NULL', null, '', '"', '\', 'א'], array[[1, 2], [3, null]], array[gen_random_uuid()], array['infinity'::date], 'שמח', array['it''s "ok"', null, 'sad, very']::awkward.mood[], row(1, 'x,"y"')::awkward.pair, 12.34, b'10101', to_tsvector('simple', 'שלום עולם it''s'), '[2026-01-01,2026-02-01)'),
  ('', null, null, 'NaN', null, 'NaN', 'Infinity', null, '-infinity', 'infinity', '0044-03-15 BC', '-00:00:01', null, '::1', '\x', 'null', 'null', '{}', '{}', null, null, null, '{}', null, 0, b'', '', 'empty'),
  (null, '', '', 12345678901234567890.123456789000, 0, 1.7976931348623157e308, 1.17549435e-38, false, '9999-12-31', null, '1970-01-01 00:00:00+00', '0', null, null, null, '""', '"א"', array[E'\n'], null, null, null, 'sad, very', null, row(null, '')::awkward.pair, 0.01, null, null, null),
  (E'👩‍👩‍👧 emoji \u200f RTL', null, null, 1e-20, null, 5e-324, null, null, null, null, null, null, null, null, decode(repeat('00', 3000), 'hex'), '[1.0, 1.00]', '[1.0, 1.00]', null, null, null, null, null, null, null, 0, null, null, null);
insert into awkward.no_key values (1, 'same'), (1, 'same'), (null, null);
insert into awkward.fast values ('א', '{"x": 1}');
insert into awkward.tree values (1, 2, '[2026-01-01,2026-01-02)'), (2, 1, '[2026-01-02,2026-01-03)'), (3, null, null);
insert into awkward.serials ("weird ""name""") select 'שורה ' || g from generate_series(1, 50) g;
select setval('awkward.serials_id_seq', 777, false);
set session_replication_role = origin;
