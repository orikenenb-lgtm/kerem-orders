-- ============================================================================
-- December 2026: price quotes for workers (הצעות מחיר).
-- Binding contract: docs/quotes/CONTRACT.md.
--
-- ADDITIVE and safe to run again. No existing column, policy, function or level
-- (staff_level, inv_can) is changed. Two existing tables get one trigger each
-- (part 3): whoever loses his staff level loses the quotes too. Needs
-- 2026-11-staff-access.sql and 2026-12-inventory-server-sync.sql.
--
-- Apply it as ONE transaction (the Supabase editor and migrations do; psql: -1).
-- Run it again only in a quiet moment, with sending stopped: it locks each table
-- for a moment, and people who work right then can meet it in a deadlock. After
-- `deadlock detected` nothing was changed, so just run it once more.
--
-- * RLS is on everywhere with NO policies and NO grants for anon/authenticated:
--   the browser reads and writes only through the RPCs below, and each of them
--   starts with quotes_can('<action>').
-- * Nothing here talks to Rivhit. Sending is done by the `quotes` edge function
--   and ships switched OFF (writes_enabled false, only customer 367 allowed).
-- * Lock order everywhere: quotes row(s) by ascending number, then the
--   correction row. Keep it, or two people can deadlock.
-- * The cron jobs start calling the edge function as soon as this file is
--   applied; until the function is deployed those calls just get a 404.
--
-- Errors are raised as CODE or CODE:<value>; the list is in the contract.
-- QUOTE_BAD_INPUT fields: id, kind, version, source_number, customer, base_hash,
--   lines, src_line, item_id, quantity, price, comments, comments_emoji, reason, note, total,
--   line, state, picked_qty, status, filter, level, allowed_customer_ids,
--   action, for, patch.<key>, new_number, new_details, source_details.
--
-- ROLLBACK (DATA LOSS: deletes every correction, mark and event; documents that
-- already exist in Rivhit are not touched. Turn sending off and wait 10 minutes
-- first, so no engine run is in the middle of a document):
-- >>> rollback
-- do $$ declare r record; begin
--   if to_regnamespace('cron') is not null then
--     for r in select jobname from cron.job where jobname in ('quotes-sync-5m', 'quotes-send-2m', 'quotes-nightly') loop
--       perform cron.unschedule(r.jobname);
--     end loop;
--   end if;
--   for r in select p.oid::regprocedure::text as f from pg_proc p
--            where p.pronamespace = 'public'::regnamespace
--              and (p.proname ~ '^_?quotes?_' or p.proname = 'my_quote_access') loop
--     execute 'drop function if exists ' || r.f || ' cascade';
--   end loop;
-- end $$;
-- drop table if exists public.quote_live_calls, public.quote_alerts, public.quote_events,
--   public.quote_corrections, public.quote_line_marks, public.quotes,
--   public.quote_access, public.quote_settings;
-- <<< rollback
-- ============================================================================


-- ---------------------------------------------------------------------------
-- 1. TABLES
-- ---------------------------------------------------------------------------

create table if not exists public.quote_settings (
  id                   integer primary key default 1 check (id = 1),
  writes_enabled       boolean not null default false,
  approval_required    boolean not null default true,
  -- null = every customer, '{}' = nobody
  allowed_customer_ids integer[] default '{367}',
  updated_at           timestamptz not null default now(),
  updated_by           uuid
);
insert into public.quote_settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.quote_access (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  level      text not null constraint quote_access_level_check check (level in ('worker', 'approver')),
  granted_by uuid,
  granted_at timestamptz not null default now(),
  -- his name when the owner let him in: he can change the one in his profile
  name       text
);
alter table public.quote_access add column if not exists name text;

create table if not exists public.quotes (
  number         integer primary key,
  customer_id    integer,
  customer_name  text,
  phone          text,
  doc_date       date,
  doc_time       text,
  amount         numeric(12,2),
  agent_id       integer,
  sort_code      integer,
  comments       text,
  order_ref      text,
  is_closed      boolean not null default false,
  is_cancelled   boolean not null default false,
  list_synced_at timestamptz,
  details        jsonb,
  details_hash   text,
  details_at     timestamptz,
  line_count     integer,
  pick_status    text not null default 'new'
    constraint quotes_pick_status_check check (pick_status in ('new', 'picking', 'picked', 'packed', 'delivered')),
  note           text,
  lock_user      uuid,
  lock_name      text,
  lock_until     timestamptz,
  replaced_by    integer,
  replaces       integer,
  version        integer not null default 1
  -- + is_reversal, a computed column: part 2, because its rule is a function
);
create index if not exists quotes_doc_date_idx on public.quotes (doc_date desc);
create index if not exists quotes_customer_idx on public.quotes (customer_id);
create index if not exists quotes_order_ref_idx on public.quotes (order_ref);   -- our marker

create table if not exists public.quote_line_marks (
  quote_number integer not null references public.quotes(number) on delete cascade,
  line         integer not null,
  item_id      integer not null check (item_id > 0),
  state        text not null constraint quote_line_marks_state_check check (state in ('picked', 'partial', 'missing')),
  picked_qty   numeric not null default 0 check (picked_qty >= 0),
  note         text,
  marked_by    uuid,
  marked_name  text,
  marked_at    timestamptz not null default now(),
  version      integer not null default 1,
  primary key (quote_number, line)
);

create table if not exists public.quote_corrections (
  id                uuid primary key,
  kind              text not null constraint quote_corrections_kind_check check (kind in ('correction', 'new')),
  source_number     integer references public.quotes(number),
  customer_id       integer not null,
  customer_name     text,
  base_hash         text,
  base_snapshot     jsonb,
  lines             jsonb not null,
  total_nis         numeric(12,2),
  comments          text,          -- null = the source's own comments
  reason            text,
  reject_reason     text,
  resolve_note      text,
  status            text not null default 'draft'
    constraint quote_corrections_status_check check (status in ('draft', 'submitted', 'rejected', 'approved',
      'sending', 'unknown', 'created', 'needs_attention', 'failed', 'done', 'cancelled')),
  request_ref       uuid,
  order_marker      text unique,
  new_payload       jsonb,
  new_started_at    timestamptz,
  new_number        integer,
  cancel_ref        uuid,
  cancel_started_at timestamptz,
  claim_token       uuid,
  claimed_at        timestamptz,
  attempts          integer not null default 0,
  last_error        text,
  expected          jsonb,
  new_snapshot      jsonb,
  audited_at        timestamptz,
  created_by        uuid not null,
  created_name      text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  submitted_at      timestamptz,
  approved_by       uuid,
  approved_name     text,
  approved_at       timestamptz,
  finished_at       timestamptz,
  version           integer not null default 1,
  -- `failed` (and everything before sending) = no document exists in Rivhit.
  constraint quote_corrections_no_document_check check (
    status not in ('draft', 'submitted', 'approved', 'rejected', 'failed')
    or (new_started_at is null and new_number is null)),
  constraint quote_corrections_started_check check (
    status not in ('unknown', 'created', 'needs_attention') or new_started_at is not null),
  constraint quote_corrections_number_check check (
    status not in ('created', 'done') or new_number is not null),
  constraint quote_corrections_source_check check (
    case kind when 'new' then source_number is null and base_hash is null and base_snapshot is null
              else source_number is not null and base_hash is not null and base_snapshot is not null end)
);
create unique index if not exists quote_corrections_one_open_idx on public.quote_corrections (source_number)
  where source_number is not null and status not in ('done', 'rejected', 'cancelled', 'failed');
create index if not exists quote_corrections_source_idx on public.quote_corrections (source_number);
create index if not exists quote_corrections_new_number_idx on public.quote_corrections (new_number);
create index if not exists quote_corrections_creator_idx on public.quote_corrections (created_by, created_at desc);
create index if not exists quote_corrections_status_idx on public.quote_corrections (status);

create table if not exists public.quote_events (
  id            bigint generated always as identity primary key,
  at            timestamptz not null default now(),
  actor         uuid,
  actor_name    text,
  quote_number  integer,
  correction_id uuid,
  kind          text not null,
  detail        jsonb not null default '{}'::jsonb
);
create index if not exists quote_events_quote_idx on public.quote_events (quote_number, id desc);
create index if not exists quote_events_correction_idx on public.quote_events (correction_id, id desc);
create index if not exists quote_events_marker_idx on public.quote_events ((detail->>'order_marker')) where kind = 'new_started';   -- quotes_upsert_list

create table if not exists public.quote_alerts (
  id            bigint generated always as identity primary key,
  at            timestamptz not null default now(),
  quote_number  integer,
  correction_id uuid,
  kind          text not null,
  message       text,
  detail        jsonb not null default '{}'::jsonb,
  resolved_at   timestamptz,
  resolved_by   uuid,
  resolve_note  text
);
create unique index if not exists quote_alerts_one_open_idx on public.quote_alerts (correction_id, kind)
  where resolved_at is null and correction_id is not null;
create unique index if not exists quote_alerts_one_open_quote_idx on public.quote_alerts (quote_number, kind)
  where resolved_at is null and correction_id is null;

create table if not exists public.quote_live_calls (
  user_id uuid not null,
  minute  timestamptz not null,
  calls   integer not null default 0,
  primary key (user_id, minute)
);

do $$
declare t text;
begin
  foreach t in array array['quote_settings', 'quote_access', 'quotes', 'quote_line_marks', 'quote_corrections',
                           'quote_events', 'quote_alerts', 'quote_live_calls'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
  end loop;
end $$;
revoke all on sequence public.quote_events_id_seq, public.quote_alerts_id_seq from public, anon, authenticated, service_role;
-- The engine reads tables and writes through the service functions. The one
-- direct write is the audit stamp: a finished correction has no claim.
grant select on public.quote_settings, public.quote_access, public.quotes, public.quote_line_marks,
  public.quote_corrections, public.quote_events, public.quote_alerts to service_role;
grant update (audited_at) on public.quote_corrections to service_role;


-- ---------------------------------------------------------------------------
-- 2. SMALL HELPERS (internal)
-- ---------------------------------------------------------------------------

-- Text is compared after \r\n -> \n and trimming; null equals ''.
create or replace function public._quote_text(p text)
returns text language sql immutable set search_path to 'public'
as $$ select regexp_replace(replace(coalesce(p, ''), E'\r\n', E'\n'), '^\s+|\s+$', '', 'g') $$;

-- Comments a person typed. A phone adds invisible marks (direction, zero width)
-- that nobody sees and that Rivhit may not give back, so they are taken out.
create or replace function public._quote_clean_comments(p text)
returns text language sql immutable set search_path to 'public'
as $$
  select public._quote_text(regexp_replace(translate(p, E'\t\u2028\u2029', E' \n\n'),
    '[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]', '', 'g'))
$$;

-- Nobody has seen yet whether Rivhit keeps an emoji. If it does not, the new
-- quote differs from what was approved and two quotes stay open.
create or replace function public._quote_has_emoji(p text)
returns boolean language sql immutable set search_path to 'public'
as $$ select coalesce(p ~ '[\u20E3\u2300-\u23FF\u2600-\u27BF\u2B00-\u2BFF\uFE00-\uFE0F\U00010000-\U0010FFFF]', false) $$;

-- Rivhit sends 'DD/MM/YYYY'; ISO is accepted too. Anything else is null.
create or replace function public._quote_date(p text)
returns date language plpgsql immutable set search_path to 'public'
as $$
begin
  if p ~ '^\d{1,2}/\d{1,2}/\d{4}' then return to_date(substring(p from '^\d{1,2}/\d{1,2}/\d{4}'), 'DD/MM/YYYY'); end if;
  if p ~ '^\d{4}-\d{2}-\d{2}' then return left(p, 10)::date; end if;
  return null;
exception when others then return null;
end;
$$;

create or replace function public._quote_bool(p text)
returns boolean language sql immutable set search_path to 'public'
as $$ select coalesce(lower(p) in ('true', '1', 't'), false) $$;

-- Cancelling a quote makes Rivhit write another type 6 document: same customer,
-- order and lines, negative prices, closed and not cancelled. It is not a quote
-- (contract, L2). The sign decides nothing: a real quote can be negative.
create or replace function public._quote_is_reversal(p_comments text, p_closed boolean)
returns boolean language sql immutable set search_path to 'public'
as $$ select coalesce(p_closed and public._quote_text(p_comments) like 'ביטול הצעת מחיר %', false) $$;
-- Computed by the database on every write, so rows from before this column and
-- every sync are classified alike and no writer can forget it.
alter table public.quotes add column if not exists is_reversal boolean
  generated always as (public._quote_is_reversal(comments, is_closed)) stored;

-- A quantity without trailing zeros, for people to read.
create or replace function public._quote_qty(p numeric)
returns text language sql immutable set search_path to 'public'
as $$ select trim_scale(coalesce(p, 0))::text $$;

-- Rivhit items as rows. `ord` is the position in the document.
create or replace function public._quote_lines(p_details jsonb)
returns table (ord integer, line integer, item_id integer, catalog_number text, description text,
               quantity numeric, price_nis numeric, bruto_price_nis numeric, total_line numeric)
language sql immutable set search_path to 'public'
as $$
  select i.o::int, coalesce(nullif(i.x->>'line', '')::numeric::int, i.o::int),
         coalesce(nullif(i.x->>'item_id', '')::numeric::int, 0),
         coalesce(i.x->>'catalog_number', ''), coalesce(i.x->>'description', ''),
         coalesce(nullif(i.x->>'quantity', '')::numeric, 0), coalesce(nullif(i.x->>'price_nis', '')::numeric, 0),
         nullif(i.x->>'bruto_price_nis', '')::numeric, nullif(i.x->>'total_line', '')::numeric
  from jsonb_array_elements(case when jsonb_typeof(p_details->'items') = 'array' then p_details->'items' else '[]'::jsonb end)
       with ordinality i(x, o)
$$;

create or replace function public._quote_lines_json(p_details jsonb)
returns jsonb language sql immutable set search_path to 'public'
as $$
  select case when p_details is null then null else coalesce((
    select jsonb_agg(jsonb_build_object('line', l.line, 'item_id', l.item_id, 'catalog_number', l.catalog_number,
             'description', l.description, 'quantity', l.quantity, 'price_nis', l.price_nis,
             'bruto_price_nis', l.bruto_price_nis, 'total_line', l.total_line) order by l.ord)
    from public._quote_lines(p_details) l), '[]'::jsonb) end
$$;

-- Which line of the old document is which line of the new one. A line moves only
-- when its content appears the same number of times in both; never a guess.
create or replace function public._quote_match_lines(p_old jsonb, p_new jsonb)
returns table (old_line integer, new_line integer)
language sql immutable set search_path to 'public'
as $$
  with o as (
    select l.line, l.item_id, public._quote_text(l.description) as d, l.quantity,
           row_number() over (partition by l.item_id, public._quote_text(l.description), l.quantity order by l.ord) as rn,
           count(*) over (partition by l.item_id, public._quote_text(l.description), l.quantity) as n
    from public._quote_lines(p_old) l
  ), w as (
    select l.line, l.item_id, public._quote_text(l.description) as d, l.quantity,
           row_number() over (partition by l.item_id, public._quote_text(l.description), l.quantity order by l.ord) as rn,
           count(*) over (partition by l.item_id, public._quote_text(l.description), l.quantity) as n
    from public._quote_lines(p_new) l
  )
  select o.line, w.line from o join w using (item_id, d, quantity, rn, n)
$$;

-- S8/S9: private customer fields and whole documents never reach an event, an
-- alert or an answer, however deep they are.
create or replace function public._quote_strip(p jsonb, p_keys text[])
returns jsonb language plpgsql immutable set search_path to 'public'
as $$
begin
  return case jsonb_typeof(p)
    when 'object' then coalesce((select jsonb_object_agg(e.key, public._quote_strip(e.value, p_keys))
                                 from jsonb_each(p) e where e.key <> all (p_keys)), '{}'::jsonb)
    when 'array'  then coalesce((select jsonb_agg(public._quote_strip(e.value, p_keys) order by e.o)
                                 from jsonb_array_elements(p) with ordinality e(value, o)), '[]'::jsonb)
    else p end;
end;
$$;
create or replace function public._quote_clean_detail(p jsonb)
returns jsonb language sql immutable set search_path to 'public'
as $$
  select public._quote_strip(coalesce(nullif(p, 'null'::jsonb), '{}'::jsonb), array['customer_id_number', 'customer_address',
    'base_snapshot', 'new_snapshot', 'new_payload', 'details', 'api_token', 'claim_token'])
$$;

-- One history row. A service call has no auth.uid(); the engine names the person
-- behind it in detail.by (or detail.triggered_by).
create or replace function public._quote_log(p_quote integer, p_correction uuid, p_kind text, p_detail jsonb)
returns void language plpgsql security definer set search_path to 'public'
as $$
declare
  v_actor uuid := auth.uid();
  v_by    text := coalesce(p_detail->>'by', p_detail->>'triggered_by');
begin
  if v_actor is null and v_by ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then v_actor := v_by::uuid; end if;
  insert into public.quote_events (actor, actor_name, quote_number, correction_id, kind, detail)
  values (v_actor, public._quote_actor_name(v_actor), p_quote, p_correction, p_kind, public._quote_clean_detail(p_detail));
end;
$$;


-- ---------------------------------------------------------------------------
-- 3. ACCESS
-- ---------------------------------------------------------------------------

create or replace function public._quote_level(p_uid uuid)
returns text language sql stable security definer set search_path to 'public'
as $$
  select case
    when public.staff_level_for(p_uid) = 'owner' then 'owner'
    when public.staff_level_for(p_uid) in ('manager_full', 'manager') then 'manager'
    else (select a.level from public.quote_access a join public.profiles p on p.id = a.user_id where a.user_id = p_uid)
  end
$$;

-- A name fit for the history: one line, and never one of the names this system
-- uses for itself. Null = no usable name.
create or replace function public._quote_safe_name(p text)
returns text language sql immutable set search_path to 'public'
as $$
  select case when n in ('', 'מערכת', 'ללא אישור', 'צוות') then null else n end
  from (select btrim(left(regexp_replace(public._quote_clean_comments(p), '\s+', ' ', 'g'), 80)) as n) x
$$;

-- S9. People may edit their own profile, so a worker or approver goes by the
-- name he had when the owner let him in. Null uid = the cron or the engine.
create or replace function public._quote_actor_name(p_uid uuid)
returns text language sql stable security definer set search_path to 'public'
as $$
  select case when p_uid is null then 'מערכת' else coalesce(
    case when public._quote_level(p_uid) in ('worker', 'approver') then
      (select public._quote_safe_name(a.name) from public.quote_access a where a.user_id = p_uid) end,
    (select public._quote_safe_name(p.full_name) from public.profiles p where p.id = p_uid), 'צוות') end
$$;

create or replace function public.quote_can_for(p_uid uuid, p_action text)
returns boolean language sql stable security definer set search_path to 'public'
as $$
  select coalesce(case
    when p_action in ('view', 'pick', 'correct')    then public._quote_level(p_uid) in ('owner', 'manager', 'approver', 'worker')
    when p_action in ('approve', 'prices', 'stop')  then public._quote_level(p_uid) in ('owner', 'manager', 'approver')
    when p_action = 'settings'                      then public._quote_level(p_uid) = 'owner'
    else false end, false)
$$;

create or replace function public.quotes_can(p_action text)
returns boolean language sql stable security definer set search_path to 'public'
as $$ select public.quote_can_for(auth.uid(), p_action) $$;

create or replace function public.my_quote_access()
returns jsonb language sql stable security definer set search_path to 'public'
as $$
  select jsonb_build_object('level', public._quote_level(auth.uid()),
    'view', public.quotes_can('view'), 'pick', public.quotes_can('pick'), 'correct', public.quotes_can('correct'),
    'approve', public.quotes_can('approve'), 'prices', public.quotes_can('prices'),
    'stop', public.quotes_can('stop'), 'settings', public.quotes_can('settings'))
$$;

create or replace function public.quotes_set_access(p_user_id uuid, p_level text)
returns text language plpgsql security definer set search_path to 'public'
as $$
declare
  v_old  text;
  v_name text;
begin
  if public.quotes_can('settings') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  if p_level is null or p_level not in ('worker', 'approver', 'none') then raise exception 'QUOTE_BAD_INPUT:level'; end if;
  select coalesce(public._quote_safe_name(p.full_name), public._quote_safe_name(p.business_name)) into v_name
    from public.profiles p where p.id = p_user_id for update;
  if not found then raise exception 'QUOTE_NOT_FOUND'; end if;
  select a.level into v_old from public.quote_access a where a.user_id = p_user_id;
  if coalesce(v_old, 'none') = p_level then return p_level; end if;
  if p_level = 'none' then
    delete from public.quote_access a where a.user_id = p_user_id;
  else
    insert into public.quote_access (user_id, level, granted_by, name) values (p_user_id, p_level, auth.uid(), v_name)
    on conflict (user_id) do update set level = excluded.level, granted_by = excluded.granted_by, granted_at = now(), name = excluded.name;
  end if;
  perform public._quote_log(null, null, 'access_changed',
    jsonb_build_object('user_id', p_user_id, 'from', coalesce(v_old, 'none'), 'to', p_level));
  return p_level;
end;
$$;

drop function if exists public.quotes_access_list();   -- an older version returned fewer columns
create function public.quotes_access_list()
returns table (user_id uuid, level text, name text)
language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if public.quotes_can('settings') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  return query select a.user_id, a.level, a.name from public.quote_access a order by a.granted_at, a.user_id;
end;
$$;

-- The team screen says "remove all permissions of X". So whoever loses his staff
-- level (staff_access row deleted) or stops being a manager loses the quotes in
-- the same transaction, whichever screen or old browser tab did it. Without this
-- a former manager could fall back to a forgotten approver row.
create or replace function public._quote_access_ended()
returns trigger language plpgsql security definer set search_path to 'public'
as $$
declare
  v_uid uuid := (to_jsonb(old)->>tg_argv[0])::uuid;
  v_old text;
begin
  delete from public.quote_access a where a.user_id = v_uid returning a.level into v_old;
  if found then
    perform public._quote_log(null, null, 'access_changed',
      jsonb_build_object('user_id', v_uid, 'from', v_old, 'to', 'none', 'because', 'staff_level'));
  end if;
  return null;
end;
$$;
drop trigger if exists trg_quote_access_staff_ended on public.staff_access;
create trigger trg_quote_access_staff_ended after delete on public.staff_access
  for each row execute function public._quote_access_ended('user_id');
drop trigger if exists trg_quote_access_manager_ended on public.profiles;
create trigger trg_quote_access_manager_ended after update of role on public.profiles
  for each row when (old.role = 'manager' and new.role is distinct from 'manager')
  execute function public._quote_access_ended('id');


-- ---------------------------------------------------------------------------
-- 4. ANSWER SHAPES (internal)
-- ---------------------------------------------------------------------------

-- The unfinished correction (or new quote) that made this document. It is found
-- by its number, or by our marker in the order field: the list may bring the
-- document before its number is saved. Until that correction is finished the
-- quote it replaces may still be open, and nobody has confirmed the copy.
create or replace function public._quote_made_by(p_number integer, p_order text)
returns setof public.quote_corrections language sql stable security definer set search_path to 'public'
as $$
  select c.* from public.quote_corrections c
  where (c.new_number = p_number or c.order_marker = nullif(public._quote_text(p_order), ''))
    and c.status not in ('done', 'cancelled') and c.source_number is distinct from p_number
  order by c.created_at desc limit 1
$$;

create or replace function public._quote_row_json(q public.quotes)
returns jsonb language sql stable security definer set search_path to 'public'
as $$
  select jsonb_build_object(
    'number', q.number, 'customer_id', q.customer_id, 'customer_name', q.customer_name, 'phone', q.phone,
    'doc_date', q.doc_date, 'doc_time', q.doc_time, 'amount', q.amount, 'is_closed', q.is_closed,
    'is_cancelled', q.is_cancelled, 'is_reversal', q.is_reversal, 'line_count', q.line_count, 'pick_status', q.pick_status, 'note', q.note,
    'lock_name', case when q.lock_until > now() then q.lock_name end,
    'lock_until', case when q.lock_until > now() then q.lock_until end,
    'replaced_by', q.replaced_by, 'replaces', q.replaces, 'version', q.version,
    'list_synced_at', q.list_synced_at, 'details_at', q.details_at,
    -- new_number: this quote AND that one are open now
    'open_correction', (select jsonb_build_object('id', c.id, 'status', c.status, 'created_name', c.created_name,
                          'new_number', coalesce(c.new_number, (select min(d.number) from public.quotes d
                            where d.order_ref = c.order_marker and d.number <> q.number and not d.is_reversal and not d.is_cancelled)))
                        from public.quote_corrections c
                        where c.source_number = q.number and c.status not in ('done', 'rejected', 'cancelled', 'failed')),
    'made_by', (select jsonb_build_object('id', m.id, 'status', m.status, 'kind', m.kind, 'source_number', m.source_number,
                  'source_open', coalesce((select not s.is_cancelled from public.quotes s where s.number = m.source_number), false))
                from public._quote_made_by(q.number, q.order_ref) m))
    || (select jsonb_build_object('marked_count', count(*), 'missing_count', count(*) filter (where m.state = 'missing'),
                                  'partial_count', count(*) filter (where m.state = 'partial'))
        from public.quote_line_marks m where m.quote_number = q.number)
$$;

create or replace function public._quote_correction_json(c public.quote_corrections)
returns jsonb language sql stable security definer set search_path to 'public'
as $$
  select jsonb_build_object(
    'id', c.id, 'kind', c.kind, 'source_number', c.source_number, 'customer_id', c.customer_id,
    'customer_name', c.customer_name, 'status', c.status, 'lines', c.lines, 'total_nis', c.total_nis,
    'comments', c.comments, 'reason', c.reason, 'reject_reason', c.reject_reason, 'resolve_note', c.resolve_note,
    'last_error', c.last_error, 'attempts', c.attempts, 'new_number', c.new_number,
    -- both quotes are there now, as far as we know: the old one was not seen cancelled
    'two_open', c.kind = 'correction' and c.new_number is not null and c.status not in ('done', 'cancelled')
      and not exists (select 1 from public.quotes s where s.number = c.source_number and s.is_cancelled),
    'customer_allowed', exists (select 1 from public.quote_settings s
      where s.id = 1 and (s.allowed_customer_ids is null or c.customer_id = any (s.allowed_customer_ids))),
    'created_by', c.created_by, 'created_name', c.created_name, 'created_at', c.created_at,
    'submitted_at', c.submitted_at, 'approved_name', c.approved_name, 'approved_at', c.approved_at,
    'finished_at', c.finished_at, 'version', c.version)
$$;

create or replace function public._quote_mark_json(m public.quote_line_marks)
returns jsonb language sql immutable set search_path to 'public'
as $$
  select jsonb_build_object('line', m.line, 'item_id', m.item_id, 'state', m.state, 'picked_qty', m.picked_qty,
    'note', m.note, 'marked_name', m.marked_name, 'marked_at', m.marked_at, 'version', m.version)
$$;

create or replace function public._quote_alert_json(a public.quote_alerts)
returns jsonb language sql immutable set search_path to 'public'
as $$
  select jsonb_build_object('id', a.id, 'at', a.at, 'quote_number', a.quote_number, 'correction_id', a.correction_id,
    'kind', a.kind, 'message', a.message, 'detail', a.detail, 'resolved_at', a.resolved_at, 'resolve_note', a.resolve_note)
$$;

create or replace function public._quote_product_json(p public.products)
returns jsonb language sql immutable set search_path to 'public'
as $$
  select jsonb_build_object('rivhit_id', p.rivhit_id, 'name', p.name, 'sku', p.sku, 'barcode', p.barcode,
    'price', p.price, 'stock_quantity', p.stock_quantity, 'picture_link', p.picture_link,
    'rotation_override', p.rotation_override, 'is_active', coalesce(p.is_active, false))
$$;

create or replace function public._quote_products_map(p_ids integer[])
returns jsonb language sql stable security definer set search_path to 'public'
as $$
  select coalesce(jsonb_object_agg(p.rivhit_id::text, public._quote_product_json(p)), '{}'::jsonb)
  from public.products p where p.rivhit_id > 0 and p.rivhit_id = any (p_ids)
$$;

create or replace function public._quote_customer_json(p_customer integer)
returns jsonb language sql stable security definer set search_path to 'public'
as $$
  select jsonb_build_object('discount_percent', k.discount_percent, 'price_list_id', k.price_list_id)
  from public.customers k where k.rivhit_id = p_customer limit 1
$$;

create or replace function public._quote_result(c public.quote_corrections)
returns jsonb language sql immutable set search_path to 'public'
as $$ select jsonb_build_object('id', c.id, 'status', c.status, 'version', c.version) $$;


-- ---------------------------------------------------------------------------
-- 5. CORRECTION LINES (internal): parse, compare, fill
-- ---------------------------------------------------------------------------

-- What the client sent, checked for shape only. Source lines first, then added
-- ones in the order they were sent. Descriptions from the client are dropped.
create or replace function public._quote_parse_lines(p_lines jsonb)
returns jsonb language plpgsql immutable set search_path to 'public'
as $$
declare
  r   record;
  v   jsonb := '[]'::jsonb;
  s   numeric;
  i   numeric;
  q   numeric;
  p   numeric;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) not between 1 and 300 then
    raise exception 'QUOTE_BAD_INPUT:lines';
  end if;
  for r in select e.x, e.o from jsonb_array_elements(p_lines) with ordinality e(x, o) loop
    if jsonb_typeof(r.x) <> 'object' then raise exception 'QUOTE_BAD_INPUT:lines'; end if;
    s := null; p := null;
    if coalesce(jsonb_typeof(r.x->'src_line'), 'null') <> 'null' then
      if jsonb_typeof(r.x->'src_line') <> 'number' then raise exception 'QUOTE_BAD_INPUT:src_line'; end if;
      s := (r.x->>'src_line')::numeric;
      if s <> trunc(s) or abs(s) > 1000000 then raise exception 'QUOTE_BAD_INPUT:src_line'; end if;
    end if;
    if jsonb_typeof(r.x->'item_id') is distinct from 'number' then raise exception 'QUOTE_BAD_INPUT:item_id'; end if;
    i := (r.x->>'item_id')::numeric;
    if i <> trunc(i) or i < 0 or i > 2147483647 or (s is null and i = 0) then raise exception 'QUOTE_BAD_INPUT:item_id'; end if;
    if jsonb_typeof(r.x->'quantity') is distinct from 'number' then raise exception 'QUOTE_BAD_INPUT:quantity'; end if;
    q := (r.x->>'quantity')::numeric;
    if coalesce(jsonb_typeof(r.x->'price_nis'), 'null') <> 'null' then
      if jsonb_typeof(r.x->'price_nis') <> 'number' then raise exception 'QUOTE_BAD_INPUT:price'; end if;
      p := (r.x->>'price_nis')::numeric;
    end if;
    v := v || jsonb_build_array(jsonb_build_object('src_line', s, 'item_id', i, 'quantity', q, 'price_nis', p, 'o', r.o));
  end loop;
  return (select jsonb_agg(e.x - 'o' order by (e.x->>'src_line')::int nulls last, (e.x->>'o')::int) from jsonb_array_elements(v) e(x));
end;
$$;

-- Does the stored correction already hold what this request asks? A null price
-- asks for "the server price", so it matches any line that is not manual.
create or replace function public._quote_same_lines(p_request jsonb, p_stored jsonb)
returns boolean language sql immutable set search_path to 'public'
as $$
  with a as (select x, row_number() over (order by (x->>'src_line')::int nulls last, o) as rn
             from jsonb_array_elements(p_request) with ordinality e(x, o)),
       b as (select x, row_number() over (order by (x->>'src_line')::int nulls last, o) as rn
             from jsonb_array_elements(p_stored) with ordinality e(x, o))
  select coalesce(bool_and(a.x is not null and b.x is not null
      and (a.x->>'src_line') is not distinct from (b.x->>'src_line')
      and (a.x->>'item_id')::numeric = (b.x->>'item_id')::numeric
      and (a.x->>'quantity')::numeric = (b.x->>'quantity')::numeric
      and case when (a.x->>'price_nis') is null then b.x->>'price_source' <> 'manual'
               else coalesce((a.x->>'price_nis')::numeric = (b.x->>'price_nis')::numeric, false) end), false)
  from a full join b using (rn)
$$;

-- S7: the server decides every price and text. p_lines comes from
-- _quote_parse_lines. Returns the stored form, in document order.
create or replace function public._quote_fill_lines(p_lines jsonb, p_snapshot jsonb, p_can_price boolean)
returns jsonb language plpgsql stable security definer set search_path to 'public'
as $$
declare
  r        record;
  v        jsonb := '[]'::jsonb;
  v_seen   integer[] := '{}';
  v_server numeric;
  v_price  numeric;
  v_source text;
begin
  for r in
    select (e.x->>'src_line')::int as src_line, (e.x->>'item_id')::int as item_id,
           (e.x->>'quantity')::numeric as quantity, (e.x->>'price_nis')::numeric as price,
           b.ord as b_ord, b.item_id as b_item, b.quantity as b_quantity, b.price_nis as b_price,
           b.description as b_description, b.catalog_number as b_code,
           p.rivhit_id as p_id, p.name as p_name, p.sku as p_sku, round(p.price, 2) as p_price
    from jsonb_array_elements(p_lines) with ordinality e(x, o)
    left join public._quote_lines(p_snapshot) b on (e.x->>'src_line') is not null and b.line = (e.x->>'src_line')::int
    left join lateral (select pr.rivhit_id, pr.name, pr.sku, pr.price from public.products pr
                       where (e.x->>'src_line') is null and pr.rivhit_id = (e.x->>'item_id')::int
                       order by pr.is_active desc nulls last limit 1) p on true
    order by b.ord nulls last, e.o
  loop
    if r.src_line is not null then
      if r.b_ord is null or r.src_line = any (v_seen) then raise exception 'QUOTE_BAD_INPUT:src_line'; end if;
      v_seen := v_seen || r.src_line;
      if r.b_item <> r.item_id then raise exception 'QUOTE_BAD_INPUT:item_id'; end if;
      v_server := r.b_price;
      v_source := 'quote';
    else
      if r.p_id is null then raise exception 'QUOTE_BAD_INPUT:item_id'; end if;
      v_server := case when r.p_price > 0 then r.p_price end;
      v_source := case when v_server is null then 'missing' else 'catalog' end;
    end if;

    -- A quantity nobody touched stays, also a return line (-2) or 0.
    if r.src_line is not null and r.quantity = r.b_quantity then
      null;
    elsif r.item_id = 0 or r.quantity <= 0 or r.quantity > 1000000 or scale(trim_scale(r.quantity)) > 2 then
      raise exception 'QUOTE_BAD_INPUT:quantity';
    end if;

    v_price := v_server;
    if r.price is not null and r.price is distinct from v_server then
      if p_can_price is not true then raise exception 'QUOTE_PRICE_FORBIDDEN:%', r.item_id; end if;
      if r.item_id = 0 or r.price < 0 or r.price > 1000000 or scale(trim_scale(r.price)) > 2
         or (r.src_line is null and r.price = 0) then
        raise exception 'QUOTE_BAD_INPUT:price';
      end if;
      v_price := r.price;
      v_source := 'manual';
    end if;

    v := v || jsonb_build_array(jsonb_build_object(
      'src_line', r.src_line, 'item_id', r.item_id, 'quantity', trim_scale(r.quantity), 'price_nis', trim_scale(v_price),
      'price_source', v_source,
      'description', case when r.src_line is not null then r.b_description else coalesce(r.p_name, '') end,
      'catalog_number', case when r.src_line is not null then r.b_code else coalesce(r.p_sku, '') end));
  end loop;
  return v;
end;
$$;

-- Line total = quantity x price to the agora, half away from zero (numeric
-- round() does exactly that). A missing price counts as 0.
create or replace function public._quote_total(p_lines jsonb)
returns numeric language plpgsql immutable set search_path to 'public'
as $$
declare t numeric;
begin
  select coalesce(sum(round((x->>'quantity')::numeric * coalesce((x->>'price_nis')::numeric, 0), 2)), 0)
    into t from jsonb_array_elements(p_lines) e(x);
  if abs(t) > 9999999999.99 then raise exception 'QUOTE_BAD_INPUT:total'; end if;
  return t;
end;
$$;

-- Null = "keep the source's comments"; '' = the comments were cleared on purpose.
create or replace function public._quote_own_comments(p_comments text, p_snapshot jsonb)
returns text language sql immutable set search_path to 'public'
as $$
  select case
    when p_comments is null then null
    when p_snapshot is null then nullif(public._quote_clean_comments(p_comments), '')
    when public._quote_clean_comments(p_comments) = public._quote_clean_comments(p_snapshot->>'comments') then null
    else public._quote_clean_comments(p_comments) end
$$;

-- p_comments from _quote_own_comments. An emoji that Rivhit gave us is fine.
create or replace function public._quote_guard_comments(p_comments text, p_snapshot jsonb)
returns void language plpgsql immutable set search_path to 'public'
as $$
begin
  if public._quote_has_emoji(p_comments) and not public._quote_has_emoji(p_snapshot->>'comments') then
    raise exception 'QUOTE_BAD_INPUT:comments_emoji';
  end if;
end;
$$;

-- p_lines in stored form, p_comments from _quote_own_comments.
create or replace function public._quote_no_change(p_lines jsonb, p_comments text, p_snapshot jsonb)
returns boolean language sql immutable set search_path to 'public'
as $$
  select p_comments is null
    and jsonb_array_length(p_lines) = (select count(*) from public._quote_lines(p_snapshot))
    and not exists (
      select 1 from jsonb_array_elements(p_lines) e(x)
      left join public._quote_lines(p_snapshot) b on b.line = (e.x->>'src_line')::int
      where b.line is null or b.quantity <> (e.x->>'quantity')::numeric
         or b.price_nis is distinct from (e.x->>'price_nis')::numeric)
$$;

-- The snapshot in stored form, to log what the first save changed.
create or replace function public._quote_base_as_lines(p_snapshot jsonb)
returns jsonb language sql immutable set search_path to 'public'
as $$
  select coalesce(jsonb_agg(jsonb_build_object('src_line', b.line, 'item_id', b.item_id, 'quantity', b.quantity,
           'price_nis', b.price_nis) order by b.ord), '[]'::jsonb)
  from public._quote_lines(p_snapshot) b
$$;

-- Only the lines that differ, as before/after, so the history stays small.
create or replace function public._quote_lines_diff(p_old jsonb, p_new jsonb)
returns jsonb language sql immutable set search_path to 'public'
as $$
  with o as (select x, coalesce('s' || (x->>'src_line'), 'a' || (x->>'item_id') || '#' ||
                    row_number() over (partition by x->>'src_line', x->>'item_id' order by n)) as k
             from jsonb_array_elements(p_old) with ordinality e(x, n)),
       w as (select x, n, coalesce('s' || (x->>'src_line'), 'a' || (x->>'item_id') || '#' ||
                    row_number() over (partition by x->>'src_line', x->>'item_id' order by n)) as k
             from jsonb_array_elements(p_new) with ordinality e(x, n))
  select coalesce(jsonb_agg(jsonb_build_object(
      'src_line', coalesce(o.x->'src_line', w.x->'src_line'), 'item_id', coalesce(o.x->'item_id', w.x->'item_id'),
      'quantity_from', o.x->'quantity', 'quantity_to', w.x->'quantity',
      'price_from', o.x->'price_nis', 'price_to', w.x->'price_nis') order by w.n nulls first, k), '[]'::jsonb)
  from o full join w using (k)
  where o.x is null or w.x is null
     or (o.x->>'quantity')::numeric is distinct from (w.x->>'quantity')::numeric
     or (o.x->>'price_nis')::numeric is distinct from (w.x->>'price_nis')::numeric
$$;


-- ---------------------------------------------------------------------------
-- 6. ROW LOCKS AND GUARDS (internal)
-- ---------------------------------------------------------------------------

create or replace function public._quote_lock_row(p_number integer)
returns public.quotes language plpgsql security definer set search_path to 'public'
as $$
declare q public.quotes%rowtype;
begin
  select * into q from public.quotes x where x.number = p_number for update;
  if not found then raise exception 'QUOTE_NOT_FOUND'; end if;
  return q;
end;
$$;

create or replace function public._quote_guard(q public.quotes, p_closed boolean)
returns void language plpgsql immutable set search_path to 'public'
as $$
begin
  if q.is_reversal then raise exception 'QUOTE_REVERSAL'; end if;
  if q.replaced_by is not null then raise exception 'QUOTE_REPLACED:%', q.replaced_by; end if;
  if q.is_cancelled then raise exception 'QUOTE_CANCELLED'; end if;
  if p_closed and q.is_closed then raise exception 'QUOTE_CLOSED'; end if;
end;
$$;

-- Work on a quote whose own correction is not finished ends with two live quotes
-- at one customer: the old one of that correction, and whatever is made here.
create or replace function public._quote_guard_unfinished(p_number integer)
returns void language plpgsql stable security definer set search_path to 'public'
as $$
declare r record;
begin
  select m.id, m.source_number into r from public.quotes q, public._quote_made_by(q.number, q.order_ref) m where q.number = p_number;
  if found then raise exception 'QUOTE_UNFINISHED:%', coalesce(r.source_number::text, ''); end if;
end;
$$;

create or replace function public._quote_guard_lock(q public.quotes)
returns void language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if q.lock_until > now() and q.lock_user is distinct from auth.uid() then
    raise exception 'QUOTE_LOCKED:%', coalesce(q.lock_name, '');
  end if;
end;
$$;

create or replace function public._quote_lock_correction(p_id uuid)
returns public.quote_corrections language plpgsql security definer set search_path to 'public'
as $$
declare
  c        public.quote_corrections%rowtype;
  v_source integer;
begin
  select x.source_number into v_source from public.quote_corrections x where x.id = p_id;
  if not found then raise exception 'QUOTE_NOT_FOUND'; end if;
  if v_source is not null then perform 1 from public.quotes q where q.number = v_source for update; end if;
  select * into c from public.quote_corrections x where x.id = p_id for update;
  return c;
end;
$$;

create or replace function public._quote_guard_owner(c public.quote_corrections)
returns void language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if c.created_by is distinct from auth.uid() and public.quotes_can('approve') is not true then
    raise exception 'QUOTE_NOT_YOURS';
  end if;
end;
$$;

create or replace function public._quote_claim_live(p_token uuid, p_at timestamptz)
returns boolean language sql stable set search_path to 'public'
as $$ select coalesce(p_token is not null and p_at > now() - interval '10 minutes', false) $$;

create or replace function public._quote_source_changed(c public.quote_corrections)
returns boolean language sql stable security definer set search_path to 'public'
as $$
  select c.kind = 'correction' and not exists (
    select 1 from public.quotes q
    where q.number = c.source_number and q.details_hash = c.base_hash
      and not q.is_cancelled and not q.is_closed and q.replaced_by is null)
$$;

create or replace function public._quote_guard_one_open(c public.quote_corrections)
returns void language plpgsql stable security definer set search_path to 'public'
as $$
declare v_id uuid;
begin
  select x.id into v_id from public.quote_corrections x
  where x.source_number = c.source_number and x.id <> c.id and x.status not in ('done', 'rejected', 'cancelled', 'failed');
  if found then raise exception 'QUOTE_OPEN_CORRECTION:%', v_id; end if;
end;
$$;

-- An approver may add an item without a price to a submitted correction, so
-- this is checked at submit AND at approval.
create or replace function public._quote_guard_missing(p_lines jsonb)
returns void language plpgsql immutable set search_path to 'public'
as $$
declare v_item text;
begin
  select x->>'item_id' into v_item from jsonb_array_elements(p_lines) e(x)
  where x->>'price_source' = 'missing' or x->>'price_nis' is null limit 1;
  if found then raise exception 'QUOTE_PRICE_MISSING:%', v_item; end if;
end;
$$;

-- `kind, source_number, customer_id, created_by` never change.
create or replace function public._quote_corrections_fixed()
returns trigger language plpgsql set search_path to 'public'
as $$
begin
  if (new.id, new.kind, new.source_number, new.customer_id, new.created_by)
     is distinct from (old.id, old.kind, old.source_number, old.customer_id, old.created_by) then
    raise exception 'quote_corrections: identity columns cannot change';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_quote_corrections_fixed on public.quote_corrections;
create trigger trg_quote_corrections_fixed before update on public.quote_corrections
  for each row execute function public._quote_corrections_fixed();


-- ---------------------------------------------------------------------------
-- 7. UI: search and read
-- ---------------------------------------------------------------------------

create or replace function public.quotes_search(p_q text default null, p_from date default null, p_to date default null,
  p_filter text default 'open', p_limit integer default 50, p_offset integer default 0)
returns setof jsonb language plpgsql stable security definer set search_path to 'public'
as $$
declare
  v_filter text := coalesce(p_filter, 'open');
  v_q      text := left(btrim(regexp_replace(coalesce(p_q, ''), '\s+', ' ', 'g')), 64);
  v_like   text := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_digits text := regexp_replace(v_q, '\D', '', 'g');
  -- The exact number of a quote finds it whatever the filter says: the paper in
  -- the worker's hand may show the old number of a quote that was replaced.
  v_number integer := case when v_q ~ '^\d{1,9}$' then v_q::integer end;
begin
  if public.quotes_can('view') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  if v_filter not in ('open', 'all', 'picking', 'picked', 'cancelled') then raise exception 'QUOTE_BAD_INPUT:filter'; end if;
  return query
    select public._quote_row_json(q)
    from (   -- the page first: sorting whole rows would unpack the document of every match
      select x.number as n, (x.number is not distinct from v_number) as is_it, x.doc_date as d
      from public.quotes x
      where not x.is_reversal
        and (x.number is not distinct from v_number
          or ((p_from is null or x.doc_date >= p_from)
            and (p_to is null or x.doc_date <= p_to)
            and case v_filter
                  when 'all' then true
                  when 'cancelled' then x.is_cancelled
                  when 'open' then not x.is_cancelled and x.replaced_by is null
                  else x.pick_status = v_filter and not x.is_cancelled and x.replaced_by is null end
            and (v_q = ''
                 or (v_number is not null and x.number::text like v_q || '%')
                 or x.customer_name ilike v_like or x.phone ilike v_like or x.comments ilike v_like
                 -- 054-1234567 finds 0541234567 and the other way round
                 or (v_q ~ '^[\d\s()+-]+$' and length(v_digits) >= 5
                     and regexp_replace(coalesce(x.phone, ''), '\D', '', 'g') like '%' || v_digits || '%'))))
      order by is_it desc, x.doc_date desc nulls last, x.number desc
      limit least(greatest(coalesce(p_limit, 50), 1), 100) offset greatest(coalesce(p_offset, 0), 0)) k
    join public.quotes q on q.number = k.n
    order by k.is_it desc, k.d desc nulls last, k.n desc;
end;
$$;

create or replace function public.quote_get(p_number integer)
returns jsonb language plpgsql stable security definer set search_path to 'public'
as $$
declare
  q     public.quotes%rowtype;
  c     public.quote_corrections%rowtype;
  v_has boolean;
  v_ids integer[];
  v_mine uuid[];   -- every correction of this quote, or that made it
begin
  if public.quotes_can('view') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  select * into q from public.quotes x where x.number = p_number;
  if not found then raise exception 'QUOTE_NOT_FOUND'; end if;
  v_mine := array(select x.id from public.quote_corrections x where x.source_number = q.number or x.new_number = q.number);
  select * into c from public.quote_corrections x
  where x.source_number = q.number and x.status not in ('done', 'rejected', 'cancelled', 'failed');
  v_has := found;
  v_ids := array(select l.item_id from public._quote_lines(q.details) l where l.item_id > 0
                 union
                 select (e.x->>'item_id')::int from jsonb_array_elements(coalesce(c.lines, '[]'::jsonb)) e(x));
  return jsonb_build_object(
    'quote', public._quote_row_json(q) || jsonb_build_object('details_hash', q.details_hash, 'comments', q.comments,
               'order_ref', q.order_ref, 'agent_id', q.agent_id),
    'lines', public._quote_lines_json(q.details),
    'details', public._quote_strip(q.details, array['customer_id_number', 'customer_address']),
    'marks', coalesce((select jsonb_agg(public._quote_mark_json(m) order by m.line)
                       from public.quote_line_marks m where m.quote_number = q.number), '[]'::jsonb),
    'products', public._quote_products_map(v_ids),
    'customer', public._quote_customer_json(q.customer_id),
    'correction', case when v_has then public._quote_correction_json(c) end,
    'corrections_history', coalesce((select jsonb_agg(public._quote_correction_json(h) order by h.created_at desc)
        from (select * from public.quote_corrections x
              where (x.source_number = q.number or x.new_number = q.number) and x.id is distinct from c.id
              order by x.created_at desc limit 20) h), '[]'::jsonb),
    'alerts', coalesce((select jsonb_agg(public._quote_alert_json(a) order by a.id desc) from public.quote_alerts a
        where a.resolved_at is null and (a.quote_number = q.number or a.correction_id = any (v_mine))), '[]'::jsonb),
    -- Edit locks are left out, and marks have a limit of their own: 160 picked
    -- lines would push the corrections off the list. `= any (array)` lets both
    -- indexes work; `in (select ...)` read the whole table.
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'at', e.at, 'actor_name', e.actor_name,
          'quote_number', e.quote_number, 'correction_id', e.correction_id, 'kind', e.kind, 'detail', e.detail) order by e.id desc)
        from ((select * from public.quote_events x
               where (x.quote_number = q.number or x.correction_id = any (v_mine))
                 and x.kind not in ('locked', 'unlocked', 'line_marked', 'line_cleared')
               order by x.id desc limit 50)
              union all
              (select * from public.quote_events x
               where x.quote_number = q.number and x.kind in ('line_marked', 'line_cleared')
               order by x.id desc limit 30)) e), '[]'::jsonb),
    'settings', (select jsonb_build_object('writes_enabled', coalesce(bool_or(s.writes_enabled), false),
                   'approval_required', coalesce(bool_or(s.approval_required), true))
                 from public.quote_settings s where s.id = 1));
end;
$$;

create or replace function public.quote_correction_get(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public'
as $$
declare
  c     public.quote_corrections%rowtype;
  v_ids integer[];
  v_dup uuid;
  v_key text;
begin
  if public.quotes_can('view') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  select * into c from public.quote_corrections x where x.id = p_id;
  if not found then raise exception 'QUOTE_NOT_FOUND'; end if;
  v_ids := array(select l.item_id from public._quote_lines(c.base_snapshot) l where l.item_id > 0
                 union
                 select (e.x->>'item_id')::int from jsonb_array_elements(c.lines) e(x));
  if c.kind = 'new' then
    v_key := public._quote_items_key(c.lines);
    select x.id into v_dup from public.quote_corrections x
    where x.kind = 'new' and x.id <> c.id and x.customer_id = c.customer_id
      and x.status not in ('rejected', 'cancelled') and x.created_at > now() - interval '24 hours'
      and public._quote_items_key(x.lines) = v_key
    order by x.created_at desc limit 1;
  end if;
  return jsonb_build_object(
    'correction', public._quote_correction_json(c), 'base_hash', c.base_hash,
    'base_lines', coalesce(public._quote_lines_json(c.base_snapshot), '[]'::jsonb),
    'source_changed', public._quote_source_changed(c),
    'products', public._quote_products_map(v_ids),
    'customer', public._quote_customer_json(c.customer_id),
    'duplicate_of', v_dup);
end;
$$;

-- Items and quantities as one string, whatever the line order.
create or replace function public._quote_items_key(p_lines jsonb)
returns text language sql immutable set search_path to 'public'
as $$
  select string_agg(k, ',' order by k collate "C")
  from (select (x->>'item_id') || 'x' || public._quote_qty((x->>'quantity')::numeric) as k from jsonb_array_elements(p_lines) e(x)) s
$$;

create or replace function public.quotes_pending()
returns jsonb language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if public.quotes_can('view') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  return jsonb_build_object(
    'corrections', coalesce((select jsonb_agg(public._quote_correction_json(c) order by coalesce(c.submitted_at, c.created_at), c.id)
      from public.quote_corrections c
      where c.status in ('submitted', 'approved', 'sending', 'unknown', 'created', 'needs_attention', 'failed')), '[]'::jsonb),
    'alerts', coalesce((select jsonb_agg(public._quote_alert_json(a) order by a.id desc)
      from public.quote_alerts a where a.resolved_at is null), '[]'::jsonb));
end;
$$;

create or replace function public.quotes_mine(p_limit integer default 50)
returns setof jsonb language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if public.quotes_can('correct') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  return query
    select public._quote_correction_json(c) from public.quote_corrections c
    where c.created_by = auth.uid() and c.updated_at > now() - interval '30 days'
    order by c.created_at desc, c.id
    limit least(greatest(coalesce(p_limit, 50), 1), 100);
end;
$$;

create or replace function public.quotes_customers(p_q text)
returns table (rivhit_id integer, name text, city text, phone text, discount_percent numeric, price_list_id integer)
language plpgsql stable security definer set search_path to 'public'
as $$
declare
  v_q      text := left(btrim(regexp_replace(regexp_replace(coalesce(p_q, ''), '[,()%_\\]', ' ', 'g'), '\s+', ' ', 'g')), 64);
  v_digits text := regexp_replace(v_q, '\D', '', 'g');
begin
  if public.quotes_can('correct') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  if v_q = '' then return; end if;
  return query
    select k.rivhit_id::int, k.name::text, k.city::text, k.phone::text, k.discount_percent::numeric, k.price_list_id::int
    from public.customers k
    where k.is_active and k.rivhit_id > 0
      and (k.rivhit_id::text = v_q
           or not exists (select 1 from unnest(string_to_array(v_q, ' ')) w
                          where coalesce(k.name, '') || ' ' || coalesce(k.city, '') not ilike '%' || w || '%')
           or (v_q ~ '^[\d\s+-]+$' and length(v_digits) >= 5
               and regexp_replace(coalesce(k.phone, ''), '\D', '', 'g') like '%' || v_digits || '%'))
    order by (k.rivhit_id::text = v_q) desc, k.name, k.rivhit_id
    limit 20;
end;
$$;

-- Hidden and discontinued products are included, like inv_search.
create or replace function public.quotes_products(p_q text)
returns setof jsonb language plpgsql stable security definer set search_path to 'public'
as $$
declare
  v_q     text := left(btrim(regexp_replace(regexp_replace(coalesce(p_q, ''), '[,()%_\\]', ' ', 'g'), '\s+', ' ', 'g')), 64);
  v_codes text[];
begin
  if public.quotes_can('correct') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  if v_q = '' then return; end if;
  v_codes := array[v_q];
  if v_q ~ '^[0-9]{12}$' then
    v_codes := v_codes || ('0' || v_q);          -- UPC-A scanned, EAN-13 stored
  elsif v_q ~ '^0[0-9]{12}$' then
    v_codes := v_codes || substr(v_q, 2);        -- EAN-13 scanned, UPC-A stored
  end if;
  return query
    select public._quote_product_json(p) from public.products p
    where p.rivhit_id > 0
      and (p.sku = any (v_codes) or p.barcode = any (v_codes)
           or p.sku ilike '%' || v_q || '%' or p.barcode ilike '%' || v_q || '%'
           or not exists (select 1 from unnest(string_to_array(v_q, ' ')) w where coalesce(p.name, '') not ilike '%' || w || '%'))
    order by coalesce(p.sku = any (v_codes) or p.barcode = any (v_codes), false) desc, p.is_active desc nulls last, p.name, p.id
    limit 20;
end;
$$;


-- ---------------------------------------------------------------------------
-- 8. UI: picking
-- ---------------------------------------------------------------------------

create or replace function public.quote_mark_line(p_number integer, p_line integer, p_item_id integer, p_line_quantity numeric,
  p_state text, p_picked_qty numeric, p_note text, p_expected_version integer)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  q      public.quotes%rowtype;
  l      record;
  m      public.quote_line_marks%rowtype;
  v_has  boolean;
  v_note text := nullif(public._quote_text(p_note), '');
  v_qty  numeric;
  v_ver  integer;
begin
  if public.quotes_can('pick') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  if p_line is null then raise exception 'QUOTE_BAD_INPUT:line'; end if;
  if p_item_id is null or p_item_id <= 0 then raise exception 'QUOTE_BAD_INPUT:item_id'; end if;
  if p_state is not null and p_state not in ('picked', 'partial', 'missing') then raise exception 'QUOTE_BAD_INPUT:state'; end if;
  if length(v_note) > 500 then raise exception 'QUOTE_BAD_INPUT:note'; end if;

  q := public._quote_lock_row(p_number);
  perform public._quote_guard(q, false);
  perform public._quote_guard_unfinished(p_number);
  if q.details is null then raise exception 'QUOTE_NO_DETAILS'; end if;
  -- The list sync saw that the quote changed in Rivhit, and its new lines are not
  -- here yet. The phone keeps the mark and sends it again when they are.
  if q.details_at is null then raise exception 'QUOTE_STALE'; end if;
  select x.item_id, x.quantity into l from public._quote_lines(q.details) x where x.line = p_line;
  if not found or l.item_id <> p_item_id or l.quantity is distinct from p_line_quantity then
    raise exception 'QUOTE_LINE_CHANGED';
  end if;

  -- a return line (-2) that was dealt with: nothing came off the shelf
  v_qty := case p_state when 'picked' then greatest(l.quantity, 0) when 'missing' then 0 when 'partial' then p_picked_qty end;
  if p_state = 'partial' and (v_qty is null or not (v_qty > 0 and v_qty < l.quantity) or scale(trim_scale(v_qty)) > 2) then
    raise exception 'QUOTE_BAD_INPUT:picked_qty';
  end if;

  select * into m from public.quote_line_marks x where x.quote_number = p_number and x.line = p_line;
  v_has := found;
  if (not v_has and p_state is null)
     or (v_has and m.item_id = p_item_id and m.state = p_state and m.picked_qty = v_qty and m.note is not distinct from v_note) then
    return jsonb_build_object('version', case when v_has then m.version else 0 end,
                              'pick_status', q.pick_status, 'quote_version', q.version);
  end if;
  v_ver := case when v_has then m.version else 0 end;
  if p_expected_version is distinct from v_ver then raise exception 'QUOTE_CONFLICT:%', v_ver; end if;

  if p_state is null then
    delete from public.quote_line_marks x where x.quote_number = p_number and x.line = p_line;
    v_ver := 0;
  elsif v_has then
    v_ver := m.version + 1;
    update public.quote_line_marks x
       set item_id = p_item_id, state = p_state, picked_qty = v_qty, note = v_note, marked_by = auth.uid(),
           marked_name = public._quote_actor_name(auth.uid()), marked_at = now(), version = v_ver
     where x.quote_number = p_number and x.line = p_line;
  else
    -- A line that was marked, cleared and marked again continues its numbering.
    -- Starting again at 1 would let an old phone pass the version check.
    select coalesce(max(greatest((e.detail->>'version')::int, (e.detail->>'version_before')::int)), 0) + 1 into v_ver
    from public.quote_events e
    where e.quote_number = p_number and e.kind in ('line_marked', 'line_cleared') and e.detail->>'line' = p_line::text;
    insert into public.quote_line_marks (quote_number, line, item_id, state, picked_qty, note, marked_by, marked_name, version)
    values (p_number, p_line, p_item_id, p_state, v_qty, v_note, auth.uid(), public._quote_actor_name(auth.uid()), v_ver);
  end if;

  perform public._quote_log(p_number, null, case when p_state is null then 'line_cleared' else 'line_marked' end,
    jsonb_build_object('line', p_line, 'item_id', p_item_id,
      'from', case when v_has then jsonb_build_object('state', m.state, 'picked_qty', m.picked_qty, 'note', m.note) end,
      'to', case when p_state is not null then jsonb_build_object('state', p_state, 'picked_qty', v_qty, 'note', v_note) end,
      'version_before', case when v_has then m.version else 0 end, 'version', v_ver));
  if p_state is not null and q.pick_status = 'new' then
    update public.quotes x set pick_status = 'picking', version = x.version + 1 where x.number = p_number returning * into q;
    perform public._quote_log(p_number, null, 'pick_status', jsonb_build_object('from', 'new', 'to', 'picking'));
  end if;
  return jsonb_build_object('version', v_ver, 'pick_status', q.pick_status, 'quote_version', q.version);
end;
$$;

create or replace function public.quote_set_pick_status(p_number integer, p_status text, p_expected_version integer)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare q public.quotes%rowtype;
begin
  if public.quotes_can('pick') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  if p_status is null or p_status not in ('new', 'picking', 'picked', 'packed', 'delivered') then
    raise exception 'QUOTE_BAD_INPUT:status';
  end if;
  q := public._quote_lock_row(p_number);
  perform public._quote_guard(q, false);
  perform public._quote_guard_unfinished(p_number);
  if q.pick_status = p_status then return jsonb_build_object('version', q.version); end if;
  if p_expected_version is distinct from q.version then raise exception 'QUOTE_CONFLICT:%', q.version; end if;
  update public.quotes x set pick_status = p_status, version = x.version + 1 where x.number = p_number;
  perform public._quote_log(p_number, null, 'pick_status', jsonb_build_object('from', q.pick_status, 'to', p_status));
  return jsonb_build_object('version', q.version + 1);
end;
$$;

create or replace function public.quote_set_note(p_number integer, p_note text, p_expected_version integer)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  q      public.quotes%rowtype;
  v_note text := nullif(public._quote_text(p_note), '');
begin
  if public.quotes_can('pick') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  -- generous: the note may already hold a "return to shelf" line per removed item
  if length(v_note) > 10000 then raise exception 'QUOTE_BAD_INPUT:note'; end if;
  q := public._quote_lock_row(p_number);
  perform public._quote_guard(q, false);
  if public._quote_text(q.note) = coalesce(v_note, '') then return jsonb_build_object('version', q.version); end if;
  if p_expected_version is distinct from q.version then raise exception 'QUOTE_CONFLICT:%', q.version; end if;
  update public.quotes x set note = v_note, version = x.version + 1 where x.number = p_number;
  perform public._quote_log(p_number, null, 'note', jsonb_build_object('from', q.note, 'to', v_note));
  return jsonb_build_object('version', q.version + 1);
end;
$$;


-- ---------------------------------------------------------------------------
-- 9. UI: corrections and new quotes
-- ---------------------------------------------------------------------------

create or replace function public.quote_lock(p_number integer)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  q     public.quotes%rowtype;
  v_new boolean;
begin
  if public.quotes_can('correct') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  q := public._quote_lock_row(p_number);
  perform public._quote_guard(q, false);
  perform public._quote_guard_unfinished(p_number);
  if q.lock_until > now() and q.lock_user is distinct from auth.uid() then
    return jsonb_build_object('ok', false, 'lock_name', q.lock_name, 'lock_until', q.lock_until);
  end if;
  v_new := not coalesce(q.lock_until > now(), false);
  update public.quotes x set lock_user = auth.uid(), lock_name = public._quote_actor_name(auth.uid()),
         lock_until = now() + interval '3 minutes' where x.number = p_number returning * into q;
  if v_new then perform public._quote_log(p_number, null, 'locked', '{}'::jsonb); end if;   -- not every renewal
  return jsonb_build_object('ok', true, 'lock_name', q.lock_name, 'lock_until', q.lock_until);
end;
$$;

create or replace function public.quote_unlock(p_number integer)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare q public.quotes%rowtype;
begin
  if public.quotes_can('correct') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  q := public._quote_lock_row(p_number);
  if q.lock_user is distinct from auth.uid() and q.lock_until > now() and public.quotes_can('approve') is not true then
    return jsonb_build_object('ok', false, 'lock_name', q.lock_name, 'lock_until', q.lock_until);
  end if;
  update public.quotes x set lock_user = null, lock_name = null, lock_until = null where x.number = p_number;
  if q.lock_until > now() then
    perform public._quote_log(p_number, null, 'unlocked', jsonb_build_object('lock_name', q.lock_name));
  end if;
  return jsonb_build_object('ok', true, 'lock_name', null, 'lock_until', null);
end;
$$;

create or replace function public.quote_save_correction(p_id uuid, p_kind text, p_source_number integer, p_customer_id integer,
  p_lines jsonb, p_comments text, p_reason text, p_base_hash text, p_expected_version integer)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  c          public.quote_corrections%rowtype;
  q          public.quotes%rowtype;
  v_has      boolean;
  v_req      jsonb;
  v_lines    jsonb;
  v_snap     jsonb;
  v_comments text;
  v_reason   text := nullif(public._quote_text(p_reason), '');
  v_customer integer;
  v_name     text;
  v_total    numeric;
  v_open     uuid;
begin
  if public.quotes_can('correct') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  if p_id is null then raise exception 'QUOTE_BAD_INPUT:id'; end if;
  if p_kind is null or p_kind not in ('correction', 'new') then raise exception 'QUOTE_BAD_INPUT:kind'; end if;
  if p_expected_version is null or p_expected_version < 0 then raise exception 'QUOTE_BAD_INPUT:version'; end if;
  if p_kind = 'correction' and p_source_number is null then raise exception 'QUOTE_BAD_INPUT:source_number'; end if;
  if p_kind = 'correction' and p_base_hash is null then raise exception 'QUOTE_BAD_INPUT:base_hash'; end if;
  if p_kind = 'new' and p_source_number is not null then raise exception 'QUOTE_BAD_INPUT:source_number'; end if;
  if p_kind = 'new' and p_base_hash is not null then raise exception 'QUOTE_BAD_INPUT:base_hash'; end if;
  if p_kind = 'new' and p_customer_id is null then raise exception 'QUOTE_BAD_INPUT:customer'; end if;
  if length(public._quote_clean_comments(p_comments)) > 500 then raise exception 'QUOTE_BAD_INPUT:comments'; end if;
  if length(v_reason) > 500 then raise exception 'QUOTE_BAD_INPUT:reason'; end if;
  v_req := public._quote_parse_lines(p_lines);

  -- Two copies of the same first save (a phone that retried) go one after the other.
  perform pg_advisory_xact_lock(hashtextextended('quote_correction:' || p_id::text, 0));
  v_has := exists (select 1 from public.quote_corrections x where x.id = p_id);

  if v_has then
    c := public._quote_lock_correction(p_id);
    perform public._quote_guard_owner(c);
    if c.kind <> p_kind then raise exception 'QUOTE_BAD_INPUT:kind'; end if;
    if c.source_number is distinct from p_source_number then raise exception 'QUOTE_BAD_INPUT:source_number'; end if;
    if p_customer_id is not null and c.customer_id <> p_customer_id then raise exception 'QUOTE_BAD_INPUT:customer'; end if;
    if c.status = 'sending' then raise exception 'QUOTE_SENDING'; end if;
    v_comments := public._quote_own_comments(p_comments, c.base_snapshot);
    if p_expected_version <> c.version then
      -- the answer to this very save was lost: say yes again
      if public._quote_same_lines(v_req, c.lines) and c.comments is not distinct from v_comments
         and c.reason is not distinct from v_reason and c.base_hash is not distinct from p_base_hash then
        return public._quote_result(c);
      end if;
      raise exception 'QUOTE_CONFLICT:%', c.version;
    end if;
    if c.status <> 'draft' and not (c.status = 'submitted' and public.quotes_can('approve')) then
      raise exception 'QUOTE_BAD_STATUS:%', c.status;
    end if;
  elsif p_expected_version <> 0 then
    raise exception 'QUOTE_NOT_FOUND';
  end if;

  if p_kind = 'correction' then
    q := public._quote_lock_row(p_source_number);
    perform public._quote_guard(q, true);
    perform public._quote_guard_unfinished(p_source_number);
    if q.details is null or q.details_hash is null then raise exception 'QUOTE_NO_DETAILS'; end if;
    perform public._quote_guard_lock(q);
    if p_base_hash <> (case when v_has then c.base_hash else q.details_hash end) then raise exception 'QUOTE_SOURCE_CHANGED'; end if;
    v_snap := case when v_has then c.base_snapshot else q.details end;
    v_customer := (v_snap->>'customer_id')::numeric::int;
    v_name := v_snap->>'customer_name';
    if v_customer is null then raise exception 'QUOTE_NO_DETAILS'; end if;
    if p_customer_id is not null and p_customer_id <> v_customer then raise exception 'QUOTE_BAD_INPUT:customer'; end if;
    if not v_has then
      select x.id into v_open from public.quote_corrections x
      where x.source_number = p_source_number and x.status not in ('done', 'rejected', 'cancelled', 'failed');
      if found then raise exception 'QUOTE_OPEN_CORRECTION:%', v_open; end if;
    end if;
  else
    select k.rivhit_id, k.name into v_customer, v_name from public.customers k
    where k.rivhit_id = p_customer_id and k.rivhit_id > 0 and k.is_active limit 1;
    if not found then raise exception 'QUOTE_BAD_INPUT:customer'; end if;
  end if;

  v_comments := public._quote_own_comments(p_comments, v_snap);
  perform public._quote_guard_comments(v_comments, v_snap);
  v_lines := public._quote_fill_lines(v_req, v_snap, public.quotes_can('prices'));
  v_total := public._quote_total(v_lines);
  if p_kind = 'correction' and public._quote_no_change(v_lines, v_comments, v_snap) then raise exception 'QUOTE_NO_CHANGE'; end if;

  if v_has then
    if c.lines = v_lines and c.comments is not distinct from v_comments and c.reason is not distinct from v_reason then
      return public._quote_result(c);
    end if;
    perform public._quote_log(p_source_number, p_id, 'saved', jsonb_build_object('version', c.version + 1, 'status', c.status,
      'lines', public._quote_lines_diff(c.lines, v_lines), 'total_from', c.total_nis, 'total_to', v_total,
      'comments_from', c.comments, 'comments_to', v_comments, 'reason', v_reason));
    update public.quote_corrections x
       set lines = v_lines, total_nis = v_total, comments = v_comments, reason = v_reason, customer_name = v_name,
           updated_at = now(), version = x.version + 1
     where x.id = p_id returning * into c;
    return public._quote_result(c);
  end if;

  insert into public.quote_corrections (id, kind, source_number, customer_id, customer_name, base_hash, base_snapshot,
    lines, total_nis, comments, reason, created_by, created_name)
  values (p_id, p_kind, p_source_number, v_customer, v_name, p_base_hash, v_snap,
    v_lines, v_total, v_comments, v_reason, auth.uid(), public._quote_actor_name(auth.uid()))
  returning * into c;
  perform public._quote_log(p_source_number, p_id, 'created', jsonb_build_object('version', 1, 'kind', p_kind, 'customer_id', v_customer,
    'lines', public._quote_lines_diff(public._quote_base_as_lines(v_snap), v_lines),
    'total_from', public._quote_total(public._quote_base_as_lines(v_snap)), 'total_to', v_total, 'reason', v_reason));
  return public._quote_result(c);
end;
$$;

create or replace function public.quote_submit(p_id uuid, p_expected_version integer)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  c      public.quote_corrections%rowtype;
  q      public.quotes%rowtype;
  v_item text;
  v_auto boolean;
begin
  if public.quotes_can('correct') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  c := public._quote_lock_correction(p_id);
  perform public._quote_guard_owner(c);
  if c.status = 'sending' then raise exception 'QUOTE_SENDING'; end if;
  if c.status = 'submitted' or (c.status = 'approved' and c.approved_by is null) then return public._quote_result(c); end if;
  if c.version is distinct from p_expected_version then raise exception 'QUOTE_CONFLICT:%', c.version; end if;
  if c.status <> 'draft' then raise exception 'QUOTE_BAD_STATUS:%', c.status; end if;
  if c.kind = 'correction' then
    q := public._quote_lock_row(c.source_number);
    perform public._quote_guard(q, true);
    perform public._quote_guard_unfinished(c.source_number);
    if public._quote_source_changed(c) then raise exception 'QUOTE_SOURCE_CHANGED'; end if;
  end if;
  if public.quotes_can('prices') is not true then
    select x->>'item_id' into v_item from jsonb_array_elements(c.lines) e(x) where x->>'price_source' = 'manual' limit 1;
    if found then raise exception 'QUOTE_PRICE_FORBIDDEN:%', v_item; end if;
  end if;
  if exists (select 1 from jsonb_array_elements(c.lines) e(x)
             where x->>'price_source' = 'catalog' and not exists (
               select 1 from public.products p
               where p.rivhit_id = (x->>'item_id')::int and round(p.price, 2) = (x->>'price_nis')::numeric)) then
    raise exception 'QUOTE_PRICES_CHANGED';
  end if;

  -- Only an explicit false skips the approval; a missing row does not. An item
  -- without a price always goes to a person: nothing is approved or sent before
  -- someone with `prices` set one (_quote_guard_missing).
  v_auto := exists (select 1 from public.quote_settings s where s.id = 1 and s.approval_required = false)
    and not exists (select 1 from jsonb_array_elements(c.lines) e(x) where x->>'price_source' = 'missing' or x->>'price_nis' is null);
  update public.quote_corrections x
     set status = case when v_auto then 'approved' else 'submitted' end, submitted_at = now(), reject_reason = null,
         approved_by = null, approved_name = case when v_auto then 'ללא אישור' end, approved_at = case when v_auto then now() end,
         updated_at = now(), version = x.version + 1
   where x.id = p_id returning * into c;
  perform public._quote_log(c.source_number, p_id, 'submitted',
    jsonb_build_object('from', 'draft', 'to', c.status, 'version', c.version, 'total', c.total_nis));
  return public._quote_result(c);
end;
$$;

create or replace function public.quote_approve(p_id uuid, p_expected_version integer)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare c public.quote_corrections%rowtype;
begin
  if public.quotes_can('approve') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  c := public._quote_lock_correction(p_id);
  if c.status = 'sending' then raise exception 'QUOTE_SENDING'; end if;
  if c.status = 'approved' then return public._quote_result(c); end if;
  if c.version is distinct from p_expected_version then raise exception 'QUOTE_CONFLICT:%', c.version; end if;
  if c.status <> 'submitted' then raise exception 'QUOTE_BAD_STATUS:%', c.status; end if;
  if c.kind = 'correction' then perform public._quote_guard_unfinished(c.source_number); end if;
  if public._quote_source_changed(c) then raise exception 'QUOTE_SOURCE_CHANGED'; end if;
  perform public._quote_guard_missing(c.lines);
  update public.quote_corrections x
     set status = 'approved', approved_by = auth.uid(), approved_name = public._quote_actor_name(auth.uid()), approved_at = now(),
         attempts = 0, last_error = null, updated_at = now(), version = x.version + 1
   where x.id = p_id returning * into c;
  perform public._quote_log(c.source_number, p_id, 'approved', jsonb_build_object('from', 'submitted', 'to', 'approved',
    'version', c.version, 'approved_version', p_expected_version, 'total', c.total_nis));
  return public._quote_result(c);
end;
$$;

create or replace function public.quote_reject(p_id uuid, p_reason text, p_expected_version integer)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  c        public.quote_corrections%rowtype;
  v_reason text := nullif(public._quote_text(p_reason), '');
begin
  if public.quotes_can('approve') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  if v_reason is null or length(v_reason) > 500 then raise exception 'QUOTE_BAD_INPUT:reason'; end if;
  c := public._quote_lock_correction(p_id);
  if c.status = 'sending' then raise exception 'QUOTE_SENDING'; end if;
  if c.status = 'rejected' and c.reject_reason = v_reason then return public._quote_result(c); end if;
  if c.version is distinct from p_expected_version then raise exception 'QUOTE_CONFLICT:%', c.version; end if;
  if c.status <> 'submitted' then raise exception 'QUOTE_BAD_STATUS:%', c.status; end if;
  update public.quote_corrections x
     set status = 'rejected', reject_reason = v_reason, updated_at = now(), version = x.version + 1
   where x.id = p_id returning * into c;
  perform public._quote_log(c.source_number, p_id, 'rejected',
    jsonb_build_object('from', 'submitted', 'to', 'rejected', 'version', c.version, 'reason', v_reason));
  return public._quote_result(c);
end;
$$;

create or replace function public.quote_reopen(p_id uuid, p_expected_version integer)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  c      public.quote_corrections%rowtype;
  v_from text;
  v_to   text;
begin
  if public.quotes_can('correct') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  c := public._quote_lock_correction(p_id);
  perform public._quote_guard_owner(c);
  if c.status = 'sending' then raise exception 'QUOTE_SENDING'; end if;
  if c.status = 'draft' then return public._quote_result(c); end if;
  -- A repeated "withdraw approval" must not fall through to submitted -> draft.
  if c.status = 'submitted' and exists (
       select 1 from public.quote_events e where e.correction_id = p_id and e.kind = 'approval_withdrawn' and e.actor = auth.uid()
         and e.detail->>'version' = c.version::text and e.detail->>'expected_version' = p_expected_version::text) then
    return public._quote_result(c);
  end if;
  if c.version is distinct from p_expected_version then raise exception 'QUOTE_CONFLICT:%', c.version; end if;
  if c.status not in ('submitted', 'rejected', 'failed', 'approved') then raise exception 'QUOTE_BAD_STATUS:%', c.status; end if;
  if c.status = 'approved' then
    if public.quotes_can('approve') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
    if public._quote_claim_live(c.claim_token, c.claimed_at) then raise exception 'QUOTE_SENDING'; end if;
  end if;
  if c.kind = 'correction' then perform public._quote_guard_one_open(c); end if;
  v_from := c.status;
  v_to := case c.status when 'approved' then 'submitted' else 'draft' end;
  update public.quote_corrections x
     set status = v_to, submitted_at = case when v_to = 'submitted' then x.submitted_at end,
         approved_by = null, approved_name = null, approved_at = null, last_error = null, attempts = 0,
         request_ref = null, order_marker = null, new_payload = null, expected = null, cancel_ref = null, cancel_started_at = null,
         claim_token = null, claimed_at = null, updated_at = now(), version = x.version + 1
   where x.id = p_id returning * into c;
  perform public._quote_log(c.source_number, p_id, case v_from when 'approved' then 'approval_withdrawn' else 'reopened' end,
    jsonb_build_object('from', v_from, 'to', v_to, 'expected_version', p_expected_version, 'version', c.version));
  return public._quote_result(c);
end;
$$;

-- p_comments null = the comments stored so far stay.
create or replace function public.quote_rebase(p_id uuid, p_lines jsonb, p_base_hash text, p_expected_version integer,
  p_comments text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  c          public.quote_corrections%rowtype;
  q          public.quotes%rowtype;
  v_req      jsonb;
  v_lines    jsonb;
  v_total    numeric;
  v_comments text;
  v_old      jsonb;
begin
  if public.quotes_can('correct') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  if p_base_hash is null then raise exception 'QUOTE_BAD_INPUT:base_hash'; end if;
  if length(public._quote_clean_comments(p_comments)) > 500 then raise exception 'QUOTE_BAD_INPUT:comments'; end if;
  v_req := public._quote_parse_lines(p_lines);
  c := public._quote_lock_correction(p_id);
  perform public._quote_guard_owner(c);
  if c.status = 'sending' then raise exception 'QUOTE_SENDING'; end if;
  if c.kind <> 'correction' then raise exception 'QUOTE_BAD_INPUT:kind'; end if;
  if c.version is distinct from p_expected_version then
    if c.status = 'draft' and c.base_hash = p_base_hash and public._quote_same_lines(v_req, c.lines)
       and (p_comments is null or c.comments is not distinct from public._quote_own_comments(p_comments, c.base_snapshot)) then
      return public._quote_result(c);   -- the answer to this very rebase was lost
    end if;
    raise exception 'QUOTE_CONFLICT:%', c.version;
  end if;
  if c.status not in ('draft', 'submitted', 'rejected', 'failed') then raise exception 'QUOTE_BAD_STATUS:%', c.status; end if;
  q := public._quote_lock_row(c.source_number);
  perform public._quote_guard(q, true);
  perform public._quote_guard_unfinished(c.source_number);
  if q.details is null or q.details_hash is null then raise exception 'QUOTE_NO_DETAILS'; end if;
  perform public._quote_guard_lock(q);
  if q.details_hash <> p_base_hash then raise exception 'QUOTE_SOURCE_CHANGED'; end if;
  perform public._quote_guard_one_open(c);
  -- The correction belongs to one customer for good (S1 checks that customer).
  if (q.details->>'customer_id')::numeric::int is distinct from c.customer_id then raise exception 'QUOTE_BAD_INPUT:customer'; end if;

  v_comments := public._quote_own_comments(coalesce(p_comments, c.comments), q.details);
  perform public._quote_guard_comments(v_comments, q.details);
  v_lines := public._quote_fill_lines(v_req, q.details, public.quotes_can('prices'));
  v_total := public._quote_total(v_lines);
  if public._quote_no_change(v_lines, v_comments, q.details) then raise exception 'QUOTE_NO_CHANGE'; end if;
  v_old := jsonb_build_object('from', c.status, 'to', 'draft', 'base_hash_from', c.base_hash, 'base_hash_to', p_base_hash,
                              'total_from', c.total_nis, 'total_to', v_total, 'version', c.version + 1,
                              'lines', public._quote_lines_diff(public._quote_base_as_lines(q.details), v_lines),
                              'comments_from', c.comments, 'comments_to', v_comments);
  update public.quote_corrections x
     set base_snapshot = q.details, base_hash = q.details_hash, customer_name = q.details->>'customer_name',
         lines = v_lines, total_nis = v_total, comments = v_comments, status = 'draft', submitted_at = null,
         approved_by = null, approved_name = null, approved_at = null, last_error = null, attempts = 0,
         request_ref = null, order_marker = null, new_payload = null, expected = null, cancel_ref = null, cancel_started_at = null,
         claim_token = null, claimed_at = null, updated_at = now(), version = x.version + 1
   where x.id = p_id returning * into c;
  perform public._quote_log(c.source_number, p_id, 'rebased', v_old);
  return public._quote_result(c);
end;
$$;

create or replace function public.quote_cancel_correction(p_id uuid, p_expected_version integer)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  c      public.quote_corrections%rowtype;
  v_from text;
begin
  if public.quotes_can('correct') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  c := public._quote_lock_correction(p_id);
  perform public._quote_guard_owner(c);
  if c.status = 'sending' then raise exception 'QUOTE_SENDING'; end if;
  if c.status = 'cancelled' then return public._quote_result(c); end if;
  if c.version is distinct from p_expected_version then raise exception 'QUOTE_CONFLICT:%', c.version; end if;
  if c.status not in ('draft', 'submitted', 'rejected', 'failed', 'approved') then raise exception 'QUOTE_BAD_STATUS:%', c.status; end if;
  if c.status = 'approved' then
    if public.quotes_can('approve') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
    if public._quote_claim_live(c.claim_token, c.claimed_at) then raise exception 'QUOTE_SENDING'; end if;
  end if;
  v_from := c.status;
  update public.quote_corrections x
     set status = 'cancelled', finished_at = now(), claim_token = null, claimed_at = null, updated_at = now(), version = x.version + 1
   where x.id = p_id returning * into c;
  perform public._quote_log(c.source_number, p_id, 'cancelled', jsonb_build_object('from', v_from, 'to', 'cancelled', 'version', c.version));
  return public._quote_result(c);
end;
$$;

create or replace function public.quote_retry(p_id uuid, p_expected_version integer)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  c      public.quote_corrections%rowtype;
  v_from text;
begin
  if public.quotes_can('approve') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  c := public._quote_lock_correction(p_id);
  if c.status = 'sending' or public._quote_claim_live(c.claim_token, c.claimed_at) then raise exception 'QUOTE_SENDING'; end if;
  if c.version is distinct from p_expected_version then raise exception 'QUOTE_CONFLICT:%', c.version; end if;
  v_from := c.status;
  if c.status = 'failed' then
    if c.kind = 'correction' then perform public._quote_guard_unfinished(c.source_number); end if;
    if public._quote_source_changed(c) then raise exception 'QUOTE_SOURCE_CHANGED'; end if;
    if c.kind = 'correction' then perform public._quote_guard_one_open(c); end if;
    perform public._quote_guard_missing(c.lines);
    update public.quote_corrections x
       set status = 'approved', attempts = 0, last_error = null, request_ref = null, order_marker = null, new_payload = null,
           expected = null, cancel_ref = null, cancel_started_at = null, claim_token = null, claimed_at = null,
           updated_at = now(), version = x.version + 1
     where x.id = p_id returning * into c;
  elsif c.status = 'needs_attention' then
    -- last_error stays: the engine never resends after DUPLICATE_REF
    update public.quote_corrections x
       set status = case when x.new_number is not null then 'created' else 'unknown' end, attempts = 0,
           claim_token = null, claimed_at = null, updated_at = now(), version = x.version + 1
     where x.id = p_id returning * into c;
  else
    raise exception 'QUOTE_BAD_STATUS:%', c.status;
  end if;
  perform public._quote_log(c.source_number, p_id, 'retried', jsonb_build_object('from', v_from, 'to', c.status, 'version', c.version));
  return public._quote_result(c);
end;
$$;

create or replace function public.quote_resolve_alert(p_id bigint, p_note text)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  a      public.quote_alerts%rowtype;
  v_note text := nullif(public._quote_text(p_note), '');
begin
  if public.quotes_can('approve') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  if length(v_note) > 500 then raise exception 'QUOTE_BAD_INPUT:note'; end if;
  select * into a from public.quote_alerts x where x.id = p_id for update;
  if not found then raise exception 'QUOTE_NOT_FOUND'; end if;
  if a.resolved_at is null then
    update public.quote_alerts x set resolved_at = now(), resolved_by = auth.uid(), resolve_note = v_note
     where x.id = p_id returning * into a;
    perform public._quote_log(a.quote_number, a.correction_id, 'alert_resolved',
      jsonb_build_object('alert_id', a.id, 'alert_kind', a.kind, 'note', v_note));
  end if;
  return public._quote_alert_json(a);
end;
$$;


-- ---------------------------------------------------------------------------
-- 10. UI: settings
-- ---------------------------------------------------------------------------

create or replace function public._quote_settings_json()
returns jsonb language sql stable security definer set search_path to 'public'
as $$
  select jsonb_build_object('writes_enabled', s.writes_enabled, 'approval_required', s.approval_required,
    'allowed_customer_ids', s.allowed_customer_ids, 'updated_at', s.updated_at)
  from public.quote_settings s where s.id = 1
$$;

create or replace function public.quotes_stop(p_reason text)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare v_was boolean;
begin
  if public.quotes_can('stop') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  insert into public.quote_settings (id) values (1) on conflict (id) do nothing;
  select s.writes_enabled into v_was from public.quote_settings s where s.id = 1 for update;
  update public.quote_settings s set writes_enabled = false, updated_at = now(), updated_by = auth.uid() where s.id = 1;
  perform public._quote_log(null, null, 'sending_stopped', jsonb_build_object('from', v_was, 'to', false,
    'reason', left(public._quote_text(p_reason), 500)));
  return public._quote_settings_json();
end;
$$;

-- Null = leave unchanged, so nulls can never open sending to more customers.
-- Called with only nulls it just returns the settings.
create or replace function public.quotes_set_settings(p_writes_enabled boolean default null, p_approval_required boolean default null,
  p_allowed_customer_ids integer[] default null, p_allow_all boolean default false)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  s     public.quote_settings%rowtype;
  v_new public.quote_settings%rowtype;
begin
  if public.quotes_can('settings') is not true then raise exception 'QUOTE_FORBIDDEN'; end if;
  if p_allowed_customer_ids is not null and (p_allow_all is true or array_position(p_allowed_customer_ids, null) is not null
      or exists (select 1 from unnest(p_allowed_customer_ids) i where i <= 0)) then
    raise exception 'QUOTE_BAD_INPUT:allowed_customer_ids';
  end if;
  insert into public.quote_settings (id) values (1) on conflict (id) do nothing;
  select * into s from public.quote_settings x where x.id = 1 for update;
  v_new := s;
  v_new.writes_enabled := coalesce(p_writes_enabled, s.writes_enabled);
  v_new.approval_required := coalesce(p_approval_required, s.approval_required);
  if p_allow_all is true then
    v_new.allowed_customer_ids := null;
  elsif p_allowed_customer_ids is not null then
    v_new.allowed_customer_ids := array(select distinct i from unnest(p_allowed_customer_ids) i order by i);
  end if;
  if v_new is distinct from s then
    update public.quote_settings x
       set writes_enabled = v_new.writes_enabled, approval_required = v_new.approval_required,
           allowed_customer_ids = v_new.allowed_customer_ids, updated_at = now(), updated_by = auth.uid()
     where x.id = 1;
    perform public._quote_log(null, null, 'settings_changed', jsonb_build_object(
      'from', jsonb_build_object('writes_enabled', s.writes_enabled, 'approval_required', s.approval_required,
                                 'allowed_customer_ids', s.allowed_customer_ids),
      'to', jsonb_build_object('writes_enabled', v_new.writes_enabled, 'approval_required', v_new.approval_required,
                               'allowed_customer_ids', v_new.allowed_customer_ids)));
  end if;
  return public._quote_settings_json();
end;
$$;


-- ---------------------------------------------------------------------------
-- 11. ENGINE (service role only)
-- ---------------------------------------------------------------------------

-- Rows as Document.List gives them (document_number, 'DD/MM/YYYY', order ...) or
-- already named like our columns (number, doc_date, order_ref ...). Returns how
-- many were stored.
create or replace function public.quotes_upsert_list(p_rows jsonb)
returns integer language plpgsql security definer set search_path to 'public'
as $$
declare
  n        integer;
  v_orphan record;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'QUOTE_BAD_INPUT:rows'; end if;
  insert into public.quotes as t (number, customer_id, customer_name, phone, doc_date, doc_time, amount, agent_id, sort_code,
    comments, order_ref, is_closed, is_cancelled, list_synced_at)
  select distinct on (r.number) r.number, r.customer_id, r.customer_name, r.phone, r.doc_date, r.doc_time, r.amount, r.agent_id,
         r.sort_code, r.comments, r.order_ref, r.is_closed, r.is_cancelled, now()
  from (
    select coalesce(x->>'number', x->>'document_number')::numeric::int as number, nullif(x->>'customer_id', '')::numeric::int as customer_id,
           x->>'customer_name' as customer_name, x->>'phone' as phone,
           public._quote_date(coalesce(x->>'doc_date', x->>'document_date')) as doc_date,
           coalesce(x->>'doc_time', x->>'document_time') as doc_time, round(nullif(x->>'amount', '')::numeric, 2) as amount,
           nullif(x->>'agent_id', '')::numeric::int as agent_id, nullif(x->>'sort_code', '')::numeric::int as sort_code,
           x->>'comments' as comments, coalesce(x->>'order_ref', x->>'order') as order_ref,
           public._quote_bool(x->>'is_closed') as is_closed, public._quote_bool(x->>'is_cancelled') as is_cancelled, o
    from jsonb_array_elements(p_rows) with ordinality e(x, o)
    where coalesce(x->>'number', x->>'document_number') ~ '^\d{1,9}$'
  ) r
  where r.number > 0
  order by r.number, r.o desc
  on conflict (number) do update
     set customer_id = excluded.customer_id, customer_name = coalesce(excluded.customer_name, t.customer_name),
         phone = coalesce(excluded.phone, t.phone), doc_date = coalesce(excluded.doc_date, t.doc_date),
         doc_time = coalesce(excluded.doc_time, t.doc_time), amount = excluded.amount, agent_id = excluded.agent_id,
         sort_code = excluded.sort_code, comments = excluded.comments, order_ref = excluded.order_ref,
         is_closed = excluded.is_closed, is_cancelled = excluded.is_cancelled, list_synced_at = excluded.list_synced_at,
         details_at = case when excluded.amount is distinct from t.amount or excluded.customer_id is distinct from t.customer_id
                             or public._quote_text(excluded.comments) <> public._quote_text(t.comments)
                           then null else t.details_at end;
  get diagnostics n = row_count;

  -- The last safety net against two live quotes: an open document with the marker
  -- of a correction that was closed without it (ten minutes: the list may be a
  -- little older than the closing), or of an earlier try that Rivhit refused.
  -- Sending again makes a new marker, and only the history keeps the old one, so
  -- nothing else would ever recognise that document. Nothing should ever get here.
  for v_orphan in
    select q.number, c.id, c.source_number, c.earlier
    from jsonb_array_elements(p_rows) e(x)
    join public.quotes q on q.number = case when coalesce(x->>'number', x->>'document_number') ~ '^\d{1,9}$' then coalesce(x->>'number', x->>'document_number')::int end
    cross join lateral (
      select k.id, k.source_number, false as earlier from public.quote_corrections k
      where k.order_marker = public._quote_text(q.order_ref) and k.updated_at < now() - interval '10 minutes'
        and (k.status in ('cancelled', 'failed') or (k.status = 'done' and k.new_number is distinct from q.number))
      union
      select k.id, k.source_number, true from public.quote_events h join public.quote_corrections k on k.id = h.correction_id
      where h.kind = 'new_started' and h.detail->>'order_marker' = public._quote_text(q.order_ref)
        and k.order_marker is distinct from h.detail->>'order_marker'
    ) c
    where not q.is_reversal and not q.is_cancelled
  loop
    perform public.quotes_raise_alert(v_orphan.id, v_orphan.number, 'orphan',
      format('נמצאה ברווחית הצעה פתוחה %s, מ%s. ייתכן שללקוח יש שתי הצעות. בדקו ברווחית ובטלו את המיותרת.', v_orphan.number,
        case when v_orphan.earlier then format('ניסיון קודם לשלוח את %s, אחרי שרווחית ענתה שלא יצרה אותה',
               case when v_orphan.source_number is null then 'ההצעה החדשה' else 'התיקון של הצעה ' || v_orphan.source_number end)
             else format('תיקון%s שכבר נסגר בלי הצעה כזאת', coalesce(' של הצעה ' || v_orphan.source_number, '')) end),
      jsonb_build_object('hash', 'orphan:' || v_orphan.number));
  end loop;
  return n;
end;
$$;

create or replace function public.quotes_store_details(p_number integer, p_details jsonb, p_hash text)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  q         public.quotes%rowtype;
  v_marks   public.quote_line_marks[];
  v_map     jsonb;
  v_dropped jsonb;
begin
  if p_number is null or p_number <= 0 then raise exception 'QUOTE_BAD_INPUT:number'; end if;
  if jsonb_typeof(p_details) is distinct from 'object' or jsonb_typeof(p_details->'items') is distinct from 'array' then
    raise exception 'QUOTE_BAD_INPUT:details';
  end if;
  if nullif(p_hash, '') is null then raise exception 'QUOTE_BAD_INPUT:hash'; end if;
  insert into public.quotes (number) values (p_number) on conflict (number) do nothing;
  q := public._quote_lock_row(p_number);

  -- Marks follow their line by content. Duplicate lines keep their order.
  v_marks := array(select m from public.quote_line_marks m where m.quote_number = p_number order by m.line);
  select coalesce(jsonb_object_agg(x.old_line::text, x.new_line), '{}'::jsonb) into v_map
  from public._quote_match_lines(q.details, p_details) x;
  select coalesce(jsonb_agg(public._quote_mark_json(m) || jsonb_build_object('description',
           (select l.description from public._quote_lines(q.details) l where l.line = m.line limit 1)) order by m.line), '[]'::jsonb)
    into v_dropped from unnest(v_marks) m where not v_map ? m.line::text;
  if exists (select 1 from unnest(v_marks) m where (v_map->>m.line::text)::int is distinct from m.line) then
    delete from public.quote_line_marks m where m.quote_number = p_number;
    insert into public.quote_line_marks (quote_number, line, item_id, state, picked_qty, note, marked_by, marked_name, marked_at, version)
      select m.quote_number, (v_map->>m.line::text)::int, m.item_id, m.state, m.picked_qty, m.note, m.marked_by, m.marked_name, m.marked_at, m.version
      from unnest(v_marks) m where v_map ? m.line::text
      on conflict (quote_number, line) do nothing;
  end if;
  if v_dropped <> '[]'::jsonb then
    perform public._quote_log(p_number, null, 'marks_dropped',
      jsonb_build_object('marks', v_dropped, 'hash_from', q.details_hash, 'hash_to', p_hash));
  end if;

  update public.quotes t
     set details = p_details, details_hash = p_hash, details_at = now(),
         line_count = (select count(*) from public._quote_lines(p_details) l where l.item_id > 0),
         customer_id = coalesce(nullif(p_details->>'customer_id', '')::numeric::int, t.customer_id),
         customer_name = coalesce(p_details->>'customer_name', t.customer_name),
         phone = coalesce(nullif(p_details->>'customer_phone', ''), t.phone),
         doc_date = coalesce(public._quote_date(p_details->>'document_date'), t.doc_date),
         doc_time = coalesce(p_details->>'documnet_time', p_details->>'document_time', t.doc_time),
         amount = coalesce(round(nullif(p_details->>'document_total', '')::numeric, 2), t.amount),
         agent_id = coalesce(nullif(p_details->>'agent_id', '')::numeric::int, t.agent_id),
         sort_code = coalesce(nullif(p_details->>'sort_code', '')::numeric::int, t.sort_code),
         comments = p_details->>'comments', order_ref = p_details->>'order',
         is_closed = public._quote_bool(p_details->>'is_closed'), is_cancelled = public._quote_bool(p_details->>'is_cancelled')
   where t.number = p_number;
  return jsonb_build_object('dropped_marks', v_dropped);
end;
$$;

-- For the engine, right before New: is this quote itself the unfinished copy of
-- another one? p_order is the order field as Rivhit has it now. Null = no.
create or replace function public.quotes_made_by(p_number integer, p_order text)
returns jsonb language sql stable security definer set search_path to 'public'
as $$ select jsonb_build_object('id', m.id, 'source_number', m.source_number, 'status', m.status) from public._quote_made_by(p_number, p_order) m $$;

create or replace function public.quotes_due()
returns setof uuid language sql stable security definer set search_path to 'public'
as $$
  select c.id from public.quote_corrections c
  where not public._quote_claim_live(c.claim_token, c.claimed_at)
    and (c.status = 'sending'   -- a crashed run is released even when sending is off
         or (c.status in ('approved', 'unknown', 'created') and exists (
               select 1 from public.quote_settings s
               where s.id = 1 and s.writes_enabled
                 and (s.allowed_customer_ids is null or c.customer_id = any (s.allowed_customer_ids)))))
  order by coalesce(c.approved_at, c.created_at), c.id
$$;

-- p_by, here and in quotes_finish_correction: the person who pressed the button,
-- for the history (S9). Null = the cron. It gives no right.
create or replace function public.quotes_claim(p_id uuid, p_token uuid, p_for text, p_by uuid default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $$
declare
  c      public.quote_corrections%rowtype;
  v_from text;
begin
  if p_for is null or p_for not in ('send', 'resolve') then raise exception 'QUOTE_BAD_INPUT:for'; end if;
  if p_token is null then return null; end if;
  select x.status into v_from from public.quote_corrections x where x.id = p_id for update;
  update public.quote_corrections x
     set claim_token = p_token, claimed_at = now(), updated_at = now(),
         status  = case when p_for = 'send' then 'sending' else x.status end,
         version = x.version + case when p_for = 'send' and x.status <> 'sending' then 1 else 0 end
   where x.id = p_id and not public._quote_claim_live(x.claim_token, x.claimed_at)
     and case p_for when 'send' then x.status in ('approved', 'unknown', 'created', 'sending')
                    else x.status in ('unknown', 'created', 'needs_attention') end
  returning * into c;
  if not found then return null; end if;
  if p_for = 'send' then
    perform public._quote_log(coalesce(c.source_number, c.new_number), p_id, 'sending',
      jsonb_strip_nulls(jsonb_build_object('from', v_from, 'to', 'sending', 'version', c.version, 'triggered_by', p_by)));
  end if;
  return to_jsonb(c);
end;
$$;

create or replace function public.quotes_engine_update(p_id uuid, p_token uuid, p_patch jsonb, p_event text, p_detail jsonb)
returns boolean language plpgsql security definer set search_path to 'public'
as $$
declare
  c     public.quote_corrections%rowtype;
  p     jsonb := coalesce(p_patch, '{}'::jsonb);
  k     text;
  v_new public.quote_corrections%rowtype;
begin
  -- The nightly audit stamps finished corrections, which have no claim.
  if p_token is null and p ? 'audited_at' and p - 'audited_at' = '{}'::jsonb then
    update public.quote_corrections x set audited_at = (p->>'audited_at')::timestamptz where x.id = p_id and x.status = 'done';
    return found;
  end if;
  for k in select jsonb_object_keys(p) loop
    if k not in ('status', 'request_ref', 'order_marker', 'new_payload', 'expected', 'new_started_at', 'new_number', 'cancel_ref',
                 'cancel_started_at', 'attempts', 'last_error', 'new_snapshot', 'resolve_note', 'finished_at', 'claim_token') then
      raise exception 'QUOTE_BAD_INPUT:patch.%', k;
    end if;
  end loop;
  -- A claim is only ever released here; taking one is quotes_claim.
  if p->>'claim_token' is not null then raise exception 'QUOTE_BAD_INPUT:patch.claim_token'; end if;

  select * into c from public.quote_corrections x where x.id = p_id for update;
  if not found or p_token is null or c.claim_token is distinct from p_token
     or c.status not in ('sending', 'unknown', 'created', 'needs_attention') then
    return false;
  end if;

  v_new := c;
  if p ? 'status' then
    v_new.status := p->>'status';
    -- `done` is quotes_finish_correction; the rest belongs to people.
    if v_new.status is null or v_new.status not in ('sending', 'approved', 'unknown', 'created', 'needs_attention', 'failed', 'cancelled')
       or (v_new.status = 'cancelled' and c.status = 'sending') then
      raise exception 'QUOTE_BAD_INPUT:patch.status';
    end if;
  end if;
  if p ? 'request_ref'       then v_new.request_ref       := (p->>'request_ref')::uuid; end if;
  if p ? 'order_marker'      then v_new.order_marker      := p->>'order_marker'; end if;
  if p ? 'new_payload'       then v_new.new_payload       := nullif(p->'new_payload', 'null'::jsonb); end if;
  if p ? 'expected'          then v_new.expected          := nullif(p->'expected', 'null'::jsonb); end if;
  if p ? 'new_started_at'    then v_new.new_started_at    := (p->>'new_started_at')::timestamptz; end if;
  if p ? 'new_number'        then v_new.new_number        := (p->>'new_number')::int; end if;
  if p ? 'cancel_ref'        then v_new.cancel_ref        := (p->>'cancel_ref')::uuid; end if;
  if p ? 'cancel_started_at' then v_new.cancel_started_at := (p->>'cancel_started_at')::timestamptz; end if;
  if p ? 'attempts'          then v_new.attempts          := coalesce((p->>'attempts')::int, 0); end if;
  if p ? 'last_error'        then v_new.last_error        := left(p->>'last_error', 500); end if;
  if p ? 'new_snapshot'      then v_new.new_snapshot      := nullif(p->'new_snapshot', 'null'::jsonb); end if;
  if p ? 'resolve_note'      then v_new.resolve_note      := p->>'resolve_note'; end if;
  if p ? 'finished_at'       then v_new.finished_at       := (p->>'finished_at')::timestamptz; end if;

  -- S6: once New may have reached Rivhit, the proof can only be dropped by a
  -- definite refusal (failed), and a document number is never lost or swapped.
  if c.new_started_at is not null then
    if v_new.new_started_at is null and v_new.status <> 'failed' then raise exception 'QUOTE_BAD_INPUT:patch.new_started_at'; end if;
    if v_new.request_ref is distinct from c.request_ref then raise exception 'QUOTE_BAD_INPUT:patch.request_ref'; end if;
    if v_new.order_marker is distinct from c.order_marker then raise exception 'QUOTE_BAD_INPUT:patch.order_marker'; end if;
    if v_new.new_payload is distinct from c.new_payload then raise exception 'QUOTE_BAD_INPUT:patch.new_payload'; end if;
  elsif v_new.new_started_at is not null
        and (v_new.request_ref is null or v_new.order_marker is null or v_new.new_payload is null or v_new.expected is null) then
    raise exception 'QUOTE_BAD_INPUT:patch.new_started_at';
  end if;
  if c.new_number is not null and v_new.new_number is distinct from c.new_number then raise exception 'QUOTE_BAD_INPUT:patch.new_number'; end if;
  if v_new.status = 'cancelled' and v_new.finished_at is null then v_new.finished_at := now(); end if;

  update public.quote_corrections x
     set status = v_new.status, request_ref = v_new.request_ref, order_marker = v_new.order_marker, new_payload = v_new.new_payload,
         expected = v_new.expected, new_started_at = v_new.new_started_at, new_number = v_new.new_number, cancel_ref = v_new.cancel_ref,
         cancel_started_at = v_new.cancel_started_at, attempts = v_new.attempts, last_error = v_new.last_error,
         new_snapshot = v_new.new_snapshot, resolve_note = v_new.resolve_note, finished_at = v_new.finished_at,
         claim_token = case when p ? 'claim_token' then null else x.claim_token end,
         claimed_at = case when p ? 'claim_token' then null else now() end,
         updated_at = now(), version = x.version + 1
   where x.id = p_id;
  if p_event is not null or v_new.status <> c.status then
    perform public._quote_log(coalesce(c.source_number, v_new.new_number), p_id, coalesce(p_event, 'status_changed'),
      coalesce(nullif(p_detail, 'null'::jsonb), '{}'::jsonb)
      || case when v_new.status <> c.status then jsonb_build_object('from', c.status, 'to', v_new.status) else '{}'::jsonb end
      || case when v_new.new_number is distinct from c.new_number then jsonb_build_object('new_number', v_new.new_number) else '{}'::jsonb end
      || jsonb_build_object('version', c.version + 1));
  end if;
  return true;
end;
$$;

-- One transaction: both documents into the cache, the picking work onto the new
-- document, `done` last.
create or replace function public.quotes_finish_correction(p_id uuid, p_token uuid, p_new_details jsonb, p_new_hash text,
  p_source_details jsonb, p_source_hash text, p_expected jsonb default null, p_note text default null, p_by uuid default null)
returns boolean language plpgsql security definer set search_path to 'public'
as $$
declare
  c         public.quote_corrections%rowtype;
  q         public.quotes%rowtype;
  n         public.quotes%rowtype;
  r         record;
  v_source  integer;
  v_new     integer;
  v_state   text;
  v_units   numeric;
  v_mnote   text;
  v_raised  boolean := false;
  v_dropped jsonb := '[]'::jsonb;
  v_shelf   text[] := '{}';
  v_note    text;
  v_status  text;
begin
  select x.source_number, x.new_number into v_source, v_new from public.quote_corrections x where x.id = p_id;
  if not found then return false; end if;
  perform 1 from public.quotes x where x.number in (v_source, v_new) order by x.number for update;
  select * into c from public.quote_corrections x where x.id = p_id for update;
  if p_token is null or c.claim_token is distinct from p_token
     or c.status not in ('sending', 'unknown', 'created', 'needs_attention') then
    return false;
  end if;
  if c.new_number is null then raise exception 'QUOTE_BAD_INPUT:new_number'; end if;
  v_new := c.new_number;
  if p_new_details is null or public._quote_bool(p_new_details->>'is_cancelled')
     or public._quote_is_reversal(p_new_details->>'comments', public._quote_bool(p_new_details->>'is_closed')) then
    raise exception 'QUOTE_BAD_INPUT:new_details';
  end if;
  -- S4, checked once more here: never `done` while the source is still open.
  if c.kind = 'correction' and (p_source_details is null or not public._quote_bool(p_source_details->>'is_cancelled')) then
    raise exception 'QUOTE_BAD_INPUT:source_details';
  end if;

  perform public.quotes_store_details(v_new, p_new_details, p_new_hash);

  if c.kind = 'correction' then
    perform public.quotes_store_details(c.source_number, p_source_details, p_source_hash);
    select * into q from public.quotes x where x.number = c.source_number;
    select * into n from public.quotes x where x.number = v_new;

    for r in
      with base as (select l.* from public._quote_lines(c.base_snapshot) l),
           cl as (select e.o::int as pos, (e.x->>'src_line')::int as src_line, (e.x->>'item_id')::int as item_id
                  from jsonb_array_elements(c.lines) with ordinality e(x, o)),
           nl as (select l.* from public._quote_lines(p_new_details) l),
           mk as (select m.*, x.new_line as base_line, d.description as d_text from public.quote_line_marks m
                  left join public._quote_match_lines(p_source_details, c.base_snapshot) x on x.old_line = m.line
                  left join public._quote_lines(p_source_details) d on d.line = m.line
                  where m.quote_number = c.source_number)
      select cl.pos, cl.src_line, cl.item_id, base.quantity as base_qty, coalesce(base.description, mk.d_text) as description,
             nl.line as new_line, nl.item_id as new_item, nl.quantity as new_qty,
             mk.line as mark_line, mk.item_id as mark_item, mk.state, mk.picked_qty, mk.note, mk.marked_by, mk.marked_name, mk.marked_at,
             base.line as base_line
      from cl full join base on base.line = cl.src_line
      full join mk on mk.base_line = base.line
      left join nl on nl.ord = cl.pos
      order by cl.pos nulls last, base.ord, mk.line
    loop
      if r.pos is not null and (r.src_line is null or r.new_qty > r.base_qty) then v_raised := true; end if;
      continue when r.mark_line is null;

      if r.pos is null and r.base_line is not null then             -- the line was removed
        if r.picked_qty > 0 then
          v_shelf := v_shelf || format('להחזיר למדף: %s × %s', r.description, public._quote_qty(r.picked_qty));
          perform public._quote_log(v_new, p_id, 'return_to_shelf', jsonb_build_object('from_quote', c.source_number, 'line', r.mark_line,
            'item_id', r.mark_item, 'description', r.description, 'units', r.picked_qty));
        end if;
        continue;
      end if;
      if r.pos is null or r.new_item is distinct from r.item_id or r.mark_item is distinct from r.item_id then
        v_dropped := v_dropped || jsonb_build_array(jsonb_build_object('line', r.mark_line, 'item_id', r.mark_item, 'state', r.state,
          'picked_qty', r.picked_qty, 'note', r.note, 'marked_name', r.marked_name, 'marked_at', r.marked_at, 'description', r.description));
        continue;
      end if;

      v_mnote := r.note;
      v_units := r.picked_qty;
      if r.state = 'missing' then
        v_state := 'missing'; v_units := 0;
      elsif v_units >= greatest(r.new_qty, 0) then   -- a return line has nothing to pick
        v_state := 'picked';
        if v_units > greatest(r.new_qty, 0) then
          v_mnote := concat_ws(' · ', nullif(r.note, ''), format('להחזיר למדף: %s', public._quote_qty(v_units - greatest(r.new_qty, 0))));
          v_units := greatest(r.new_qty, 0);
        end if;
      elsif v_units > 0 then
        v_state := 'partial';
      else
        continue;
      end if;
      -- a mark someone already made on the new document is newer: it stays
      insert into public.quote_line_marks (quote_number, line, item_id, state, picked_qty, note, marked_by, marked_name, marked_at)
      values (v_new, r.new_line, r.item_id, v_state, v_units, v_mnote, r.marked_by, r.marked_name, r.marked_at)
      on conflict (quote_number, line) do nothing;
    end loop;

    if v_dropped <> '[]'::jsonb then
      perform public._quote_log(v_new, p_id, 'marks_dropped', jsonb_build_object('from_quote', c.source_number, 'marks', v_dropped));
    end if;
    v_status := case when n.pick_status <> 'new' then n.pick_status
                     when q.pick_status in ('picked', 'packed') and v_raised then 'picking'
                     else q.pick_status end;
    v_note := nullif(array_to_string(array_remove(array[nullif(q.note, ''), nullif(n.note, '')] || v_shelf, null), E'\n'), '');
    update public.quotes x
       set replaces = c.source_number, pick_status = v_status, note = v_note,
           version = x.version + case when (x.pick_status, x.note) is distinct from (v_status, v_note) then 1 else 0 end
     where x.number = v_new;
    update public.quotes x set replaced_by = v_new, lock_user = null, lock_name = null, lock_until = null where x.number = c.source_number;
  end if;

  perform public._quote_log(coalesce(c.source_number, v_new), p_id, 'done', jsonb_build_object('from', c.status, 'to', 'done',
    'new_number', v_new, 'version', c.version + 1, 'note', p_note)
    || case when p_by is null then '{}'::jsonb else jsonb_build_object('triggered_by', p_by) end);
  update public.quote_corrections x
     set status = 'done', new_snapshot = p_new_details, expected = coalesce(nullif(p_expected, 'null'::jsonb), x.expected),
         resolve_note = coalesce(nullif(p_note, ''), x.resolve_note), last_error = null, claim_token = null, claimed_at = null,
         finished_at = now(), updated_at = now(), version = x.version + 1
   where x.id = p_id;
  return true;
end;
$$;

-- Returns the open alert's id, or null when a person already dealt with exactly
-- this difference (same detail.hash).
create or replace function public.quotes_raise_alert(p_correction_id uuid, p_quote_number integer, p_kind text, p_message text, p_detail jsonb)
returns bigint language plpgsql security definer set search_path to 'public'
as $$
declare
  v_detail jsonb := public._quote_clean_detail(p_detail);
  v_id     bigint;
begin
  if nullif(p_kind, '') is null then raise exception 'QUOTE_BAD_INPUT:kind'; end if;
  if exists (select 1 from public.quote_alerts a
             where a.correction_id is not distinct from p_correction_id and a.kind = p_kind and a.resolved_at is not null
               and (p_correction_id is not null or a.quote_number is not distinct from p_quote_number)
               and a.detail->>'hash' = v_detail->>'hash') then
    return null;
  end if;
  insert into public.quote_alerts (quote_number, correction_id, kind, message, detail)
  values (p_quote_number, p_correction_id, p_kind, p_message, v_detail)
  on conflict do nothing returning id into v_id;
  if v_id is null then
    update public.quote_alerts a set message = p_message, detail = v_detail
     where a.resolved_at is null and a.kind = p_kind and a.correction_id is not distinct from p_correction_id
       and (p_correction_id is not null or a.quote_number is not distinct from p_quote_number)
    returning a.id into v_id;
  else
    perform public._quote_log(p_quote_number, p_correction_id, 'alert_raised', jsonb_build_object('alert_id', v_id, 'alert_kind', p_kind));
  end if;
  return v_id;
end;
$$;

create or replace function public.quotes_live_slot(p_uid uuid)
returns boolean language plpgsql security definer set search_path to 'public'
as $$
declare n integer;
begin
  if p_uid is null then return false; end if;
  insert into public.quote_live_calls as t (user_id, minute, calls) values (p_uid, date_trunc('minute', now()), 1)
  on conflict (user_id, minute) do update set calls = t.calls + 1 returning calls into n;
  return n <= 30;
end;
$$;


-- ---------------------------------------------------------------------------
-- 12. CRON
-- ---------------------------------------------------------------------------

-- p_action: sync_list | run_due | nightly (full list, then the audit).
create or replace function public.quotes_cron_tick(p_action text)
returns integer language plpgsql security definer set search_path to 'public'
as $$
declare
  v_bodies jsonb;
  v_body   jsonb;
  n        integer := 0;
begin
  if p_action = 'sync_list' then
    v_bodies := '[{"action": "sync_list"}]';
  elsif p_action = 'run_due' then
    if not exists (select 1 from public.quotes_due()) then return 0; end if;
    v_bodies := '[{"action": "run_due"}]';
  elsif p_action = 'nightly' then
    delete from public.quote_live_calls l where l.minute < now() - interval '1 day';
    v_bodies := '[{"action": "sync_list", "full": true}, {"action": "audit"}]';
  else
    raise exception 'QUOTE_BAD_INPUT:action';
  end if;
  for v_body in select x from jsonb_array_elements(v_bodies) e(x) loop
    perform net.http_post(
      url := 'https://mcdchalyzeqjkkgfeznd.supabase.co/functions/v1/quotes',
      body := v_body,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        -- public anon key: only to pass the gateway's JWT check; the secret is what authorizes
        'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1jZGNoYWx5emVxamtrZ2Zlem5kIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODAxMTg4NDMsImV4cCI6MjA5NTY5NDg0M30.nvmCWN5UrD0Uq0jAtsfLIScZQm95RY5z5IZwAn0Oars',
        'x-inventory-cron', public._get_inventory_cron_secret()),
      timeout_milliseconds := 150000);
    n := n + 1;
  end loop;
  return n;
end;
$$;


-- ---------------------------------------------------------------------------
-- 13. WHO MAY CALL WHAT
-- ---------------------------------------------------------------------------
-- Supabase grants every new function to anon, authenticated and service_role BY
-- NAME, so everything is taken away first and given back from two short lists.

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p
           where p.pronamespace = 'public'::regnamespace
             and (p.proname ~ '^_?quotes?_' or p.proname = 'my_quote_access') loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig);
  end loop;
end $$;

grant execute on function
  public.quotes_can(text), public.my_quote_access(),
  public.quotes_search(text, date, date, text, integer, integer), public.quote_get(integer), public.quote_correction_get(uuid),
  public.quotes_pending(), public.quotes_mine(integer), public.quotes_customers(text), public.quotes_products(text),
  public.quote_mark_line(integer, integer, integer, numeric, text, numeric, text, integer),
  public.quote_set_pick_status(integer, text, integer), public.quote_set_note(integer, text, integer),
  public.quote_lock(integer), public.quote_unlock(integer),
  public.quote_save_correction(uuid, text, integer, integer, jsonb, text, text, text, integer),
  public.quote_submit(uuid, integer), public.quote_approve(uuid, integer), public.quote_reject(uuid, text, integer),
  public.quote_reopen(uuid, integer), public.quote_rebase(uuid, jsonb, text, integer, text), public.quote_cancel_correction(uuid, integer),
  public.quote_retry(uuid, integer), public.quote_resolve_alert(bigint, text), public.quotes_stop(text),
  public.quotes_set_settings(boolean, boolean, integer[], boolean), public.quotes_set_access(uuid, text), public.quotes_access_list()
to authenticated;

grant execute on function
  public.quote_can_for(uuid, text), public.quotes_upsert_list(jsonb), public.quotes_store_details(integer, jsonb, text),
  public.quotes_made_by(integer, text), public.quotes_due(), public.quotes_claim(uuid, uuid, text, uuid), public.quotes_engine_update(uuid, uuid, jsonb, text, jsonb),
  public.quotes_finish_correction(uuid, uuid, jsonb, text, jsonb, text, jsonb, text, uuid),
  public.quotes_raise_alert(uuid, integer, text, text, jsonb), public.quotes_live_slot(uuid)
to service_role;

-- (skipped where pg_cron is not installed, e.g. the staging project)
do $$
begin
  if to_regnamespace('cron') is null then
    raise notice 'pg_cron not installed: quotes jobs not scheduled';
    return;
  end if;
  perform cron.unschedule(j.jobname) from cron.job j where j.jobname in ('quotes-sync-5m', 'quotes-send-2m', 'quotes-nightly');
  perform cron.schedule('quotes-sync-5m', '*/5 * * * *', $c$select public.quotes_cron_tick('sync_list')$c$);
  perform cron.schedule('quotes-send-2m', '*/2 * * * *', $c$select public.quotes_cron_tick('run_due')$c$);
  perform cron.schedule('quotes-nightly', '30 1 * * *', $c$select public.quotes_cron_tick('nightly')$c$);
  -- The first time: the five-minute job reads only the last 14 days, and the
  -- older quotes would be missing from the search until the first night.
  if not exists (select 1 from public.quotes) then perform public.quotes_cron_tick('nightly'); end if;
end $$;
