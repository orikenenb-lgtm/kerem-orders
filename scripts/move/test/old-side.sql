-- TEST ONLY. The old side: what production has and the repo's SQL files expect
-- to find, then those files themselves, then a schema `awkward` with everything
-- that is easy to copy wrong. Run as postgres, with psql, from the repo root.
\set ON_ERROR_STOP 1
set client_min_messages = warning;
create extension pg_trgm with schema public;      -- as in production

create table public.profiles (id uuid primary key references auth.users(id) on delete cascade, email text, full_name text default '', business_name text default '',
  phone text default '', role text not null default 'customer', created_at timestamptz not null default now(), rivhit_customer_id integer, vat_number text default '',
  discount_percent numeric not null default 0, city text, street text, house_number text, zip_code text, delivery_notes text);
create function public.is_manager() returns boolean language sql stable security definer set search_path to 'public' as
  $$ select exists (select 1 from public.profiles where id = auth.uid() and role = 'manager') $$;
create table public.products (id uuid primary key default gen_random_uuid(), name text not null, description text default '', price numeric not null default 0, image_url text default '',
  emoji text default '🧸', category text default '', sku text default '', in_stock boolean not null default true, sort_order integer not null default 0, created_at timestamptz not null default now(),
  rivhit_id integer unique, group_id integer, barcode text default '', stock_quantity integer default 0, picture_link text default '', is_active boolean not null default true, updated_at timestamptz default now(),
  rotation_override smallint, orient_checked boolean default false, orient_ai_set boolean default false, orient_human_ok boolean default false, orient_attempts integer default 0,
  unit_name text default 'יחידה', display_qty integer default 1, display_name text default 'מארז', carton_qty integer, min_order_qty integer default 1, order_step integer default 1, sell_by text default 'unit');
create index products_name_trgm on public.products using gin (name public.gin_trgm_ops);
create index products_sku_trgm on public.products using gin (sku public.gin_trgm_ops) where is_active;
create table public.customers (id uuid primary key default gen_random_uuid(), rivhit_id integer unique, name text default '', city text default '', phone text default '', email text default '',
  price_list_id integer, discount_percent numeric default 0, is_active boolean not null default true, updated_at timestamptz default now(), vat_number text default '');
create table public.orders (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id), status text not null default 'new', total numeric not null default 0, note text default '',
  contact_name text default '', contact_phone text default '', business_name text default '', created_at timestamptz not null default now(), contact_email text default '',
  rivhit_doc_id integer, rivhit_pushed_at timestamptz, rivhit_error text, rivhit_doc_link text default '');
create table public.order_items (id uuid primary key default gen_random_uuid(), order_id uuid not null references public.orders(id) on delete cascade, product_id uuid references public.products(id) on delete set null,
  product_name text not null, unit_price numeric not null default 0, quantity integer not null default 1, created_at timestamptz not null default now(), product_sku text default '');
create table public.site_settings (key text primary key, value text not null default '');
create table public.rivhit_sync_runs (id uuid primary key default gen_random_uuid(), mode text not null default 'dryrun', what text not null default 'both', status text not null default 'running',
  summary jsonb, error text, created_at timestamptz not null default now(), finished_at timestamptz);
create table public.collections (id uuid primary key default gen_random_uuid(), name text not null, slug text not null unique, is_active boolean not null default true, show_prices boolean not null default true,
  discount_percent numeric not null default 0, created_at timestamptz default now());
create table public.collection_products (collection_id uuid references public.collections(id) on delete cascade, product_id uuid references public.products(id) on delete cascade, sort_order integer default 0, primary key (collection_id, product_id));
create table public.price_overrides (id uuid primary key default gen_random_uuid(), product_id uuid not null references public.products(id) on delete cascade, user_id uuid references public.profiles(id) on delete cascade,
  price numeric not null, updated_by uuid references public.profiles(id), updated_at timestamptz default now(), unique nulls not distinct (product_id, user_id));
create table public.image_audit (product_id uuid primary key references public.products(id), picture_link text, orientation integer, http_status integer, checked_at timestamptz);
create table public.image_sheets (id serial primary key, name text, sheet text);
create table public.secret_store (key text primary key, value text not null);
create table public.trades (id uuid primary key default gen_random_uuid(), user_id uuid references auth.users(id), symbol text);
create table public.setups (id bigserial primary key, title text);
create table public.news (id bigserial primary key, title text, at timestamptz default now());
create table public.price_cache (symbol text primary key, price numeric);
create table public.wa_contacts (id bigserial primary key, phone text unique);
create table public.wa_messages (id bigserial primary key, contact_id bigint references public.wa_contacts(id), body text);
create table public.wa_settings (id integer primary key default 1, data jsonb);
do $$ declare t text; begin
  foreach t in array array['profiles','products','customers','orders','order_items','site_settings','rivhit_sync_runs','collections','collection_products','price_overrides','image_audit','image_sheets',
    'secret_store','trades','setups','news','price_cache','wa_contacts','wa_messages','wa_settings'] loop execute format('alter table public.%I enable row level security', t); end loop;
end $$;
revoke all on public.secret_store from anon, authenticated;
create policy products_manager_all on public.products for all using (is_manager()) with check (is_manager());
create policy products_select_auth on public.products for select using (auth.uid() is not null);
create policy orders_insert_own on public.orders for insert with check (user_id = auth.uid());
create policy orders_manager_update on public.orders for update using (is_manager()) with check (is_manager());
create policy orders_select on public.orders for select using (user_id = auth.uid() or is_manager());
create policy order_items_insert_own on public.order_items for insert with check (exists (select 1 from orders o where o.id = order_items.order_id and o.user_id = auth.uid()));
create policy order_items_select on public.order_items for select using (exists (select 1 from orders o where o.id = order_items.order_id and (o.user_id = auth.uid() or is_manager())));
create policy profiles_select on public.profiles for select using (id = auth.uid() or is_manager());
create policy profiles_update_own on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());
create policy customers_manager_read on public.customers for select using (is_manager());
create policy anon_read_public_flags on public.site_settings for select to anon using (key = 'prices_include_vat');
create policy site_settings_read on public.site_settings for select using (auth.uid() is not null);
create policy collections_manager_all on public.collections for all to authenticated using (is_manager()) with check (is_manager());
create policy price_overrides_read on public.price_overrides for select to authenticated using (user_id is null or user_id = auth.uid() or is_manager());

create function public.catalog_public(q text default null, cat text default 'all', lim integer default 24, off integer default 0)
returns table (id uuid, name text, picture_link text, category text, in_stock boolean, rotation_override smallint, rank real, total bigint) language sql stable security definer set search_path to 'public' as $$
  select p.id, p.name, p.picture_link, p.category, p.in_stock, p.rotation_override, case when q is null then 0 else similarity(p.name, q) end, count(*) over ()
  from public.products p where p.is_active and (cat = 'all' or p.category = cat) and (q is null or p.name ilike '%' || q || '%' or p.name % q) order by 7 desc, p.name, p.id limit least(lim, 60) offset off $$;
create function public.search_products(q text, lim integer default 24, off integer default 0)
returns table (id uuid, name text, price numeric, sku text, barcode text, picture_link text, stock_quantity integer, rank real, total bigint) language sql stable security definer set search_path to 'public' as $$
  select p.id, p.name, p.price, p.sku, p.barcode, p.picture_link, p.stock_quantity, similarity(p.name, q), count(*) over () from public.products p where p.is_active and (p.name % q or p.name ilike '%' || q || '%' or p.sku ilike q || '%') order by 8 desc, p.name, p.id limit lim offset off $$;
revoke execute on function public.search_products(text, integer, integer) from public, anon;
create function public.validate_order_item() returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if (select value from public.site_settings where key = 'enforce_order_rules') = 'on' and new.unit_price <= 0 then
    raise exception 'price mismatch (sent %, expected %)', new.unit_price, (select p.price from public.products p where p.id = new.product_id);      -- the words of production
  end if;
  return new;
end $$;
create trigger trg_validate_order_item before insert or update on public.order_items for each row execute function public.validate_order_item();
create function public._get_rivhit_token() returns text language sql stable security definer set search_path to 'public' as $$ select decrypted_secret from vault.decrypted_secrets where name = 'rivhit_api_token' $$;
create function public._get_sync_secret() returns text language sql stable security definer set search_path to 'public' as $$ select decrypted_secret from vault.decrypted_secrets where name = 'sync_trigger_secret' $$;
revoke all on function public._get_rivhit_token(), public._get_sync_secret() from public, anon, authenticated;

\i supabase/discount-setup.sql
\i supabase/security-hardening.sql
\i supabase/discontinued-products.sql
\i supabase/collections.sql
\i supabase/price-overrides.sql
\i supabase/2026-09-agents-and-visibility.sql
\i supabase/2026-09-category-order.sql
\i supabase/2026-09-rivhit-moves.sql
\i supabase/2026-10-agent-customers.sql
\i supabase/2026-11-inventory-count.sql
\i supabase/2026-11-inventory-item-details.sql
\i supabase/2026-11-product-photos.sql
\i supabase/2026-11-staff-access.sql
\i supabase/2026-12-inventory-reopen-count.sql
\i supabase/2026-12-inventory-count-while-syncing.sql
\i supabase/2026-12-inventory-recount-sent.sql
\i supabase/2026-12-inventory-reopen-bumps-lines.sql
\i supabase/2026-12-inventory-server-sync.sql
\i supabase/2026-12-inventory-similar-codes.sql
\i supabase/2026-09-orient-cron.sql
\i supabase/2026-12-quotes.sql
create type public.trade_status as enum ('open', 'closed');
alter table public.trades add column status public.trade_status default 'open';
create schema supabase_migrations;
create table supabase_migrations.schema_migrations (version text primary key, statements text[], name text, created_by text);
-- jobs that only production has: one reads the vault, one has no name
select cron.schedule('rivhit-products-15m', '*/15 * * * *', $c$select net.http_post('https://mcdchalyzeqjkkgfeznd.supabase.co/functions/v1/rivhit-sync', jsonb_build_object('mode', 'sync', 'what', 'products', 'key', public._get_sync_secret()))$c$);
select cron.schedule('0 3 * * *', $c$select net.http_post('https://mcdchalyzeqjkkgfeznd.supabase.co/functions/v1/rivhit-sync', jsonb_build_object('mode', 'sync', 'what', 'both', 'key', public._get_sync_secret()))$c$);
select cron.schedule('rivhit-audit-prune', '20 4 * * *', $c$delete from public.rivhit_audit_runs where created_at < now() - interval '90 days'$c$);
select cron.alter_job((select jobid from cron.job where jobname = 'rivhit-audit-prune'), active := false);      -- off on purpose: must stay off
alter publication supabase_realtime add table public.orders;

-- ---------------------------------------------------------------- awkward --
create schema awkward;
grant usage on schema awkward to anon, service_role;
create type awkward.mood as enum ('שמח', 'it''s "ok"', 'sad, very');
create type awkward.pair as (a integer, "B c" text);
create domain awkward.agorot as numeric(12,2) default 0 not null constraint not_negative check (value >= 0);
create sequence awkward.odd_seq as bigint increment by -3 minvalue -1000 maxvalue 5000 start with 4000 cache 5 cycle;
create function awkward.twice(p integer) returns integer language sql immutable as $$ select p * 2 $$;
create table awkward."Every Type" (
  "Id" integer generated by default as identity (start with 100 increment by 5) primary key,
  doubled integer generated always as (awkward.twice("Id")) stored,       -- in the middle, and it needs a function
  t text, v varchar(40), c char(5), n numeric, n2 numeric(12,2), f double precision, r real, b boolean, d date, ts timestamp, tz timestamptz, i interval, u uuid, ip inet,
  raw bytea, j json, jb jsonb, ta text[], ia integer[], ua uuid[], da date[], m awkward.mood, ma awkward.mood[], p awkward.pair, a awkward.agorot, bits bit varying(20), vec tsvector, rng tstzrange,
  sorted text collate "C" default 'ב''א', def_fn timestamptz default clock_timestamp(), seq bigint default nextval('awkward.odd_seq'));
create table awkward.no_key (a integer, b text);                          -- and the same row twice
create table awkward.empty_one (id bigint generated always as identity primary key, x text);
create unlogged table awkward.fast (k text primary key, v jsonb) with (fillfactor = 70);
create table awkward.tree (id integer primary key, parent integer references awkward.tree(id) deferrable initially deferred, during tstzrange, exclude using gist (during with &&));
create table awkward.serials (id serial primary key, small smallserial, "weird ""name""" text, constraint "weird check" check (id > 0 and small is not null));
create index on awkward.tree (parent) where parent is not null;
create unique index lower_name on awkward.serials (lower("weird ""name""") desc nulls last) include (small);
create index every_jb on awkward."Every Type" using gin (jb jsonb_path_ops);
create view awkward.happy with (security_invoker = on) as select "Id", t from awkward."Every Type" where m = 'שמח';
create function awkward.never() returns trigger language plpgsql as $$ begin raise exception 'a trigger fired while copying'; end $$;
create trigger zz_never before insert or update or delete on awkward.serials for each row execute function awkward.never();
create trigger off_trigger after update of x on awkward.empty_one for each row when (new.x is distinct from old.x) execute function awkward.never();
alter table awkward.empty_one disable trigger off_trigger;
create trigger on_new_user after insert on auth.users for each row execute function awkward.never();                  -- ours, on a table of Supabase
alter table awkward.serials enable row level security;
alter table awkward.serials force row level security;
create policy "רק שלי" on awkward.serials as restrictive for update to authenticated, service_role using (id > 1) with check (id > 2);
revoke all on awkward.no_key from public;
grant select (a), update (b) on awkward.no_key to authenticated;
grant select on awkward."Every Type" to anon with grant option;
grant usage on sequence awkward.odd_seq to authenticated;
revoke execute on function awkward.twice(integer) from public;
comment on table awkward.no_key is 'it''s a "comment" — בעברית';
comment on column awkward.no_key.a is 'one';
comment on function awkward.twice(integer) is 'twice';
