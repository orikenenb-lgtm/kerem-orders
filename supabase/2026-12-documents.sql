-- Tax invoices and credit notes that a manager issues from the site (landing/app/admin/documents, functions/documents, D-052).
-- They are made in Rivhit and get Rivhit's numbers. Additive, can be run again. Needs 2026-12-collect*.sql (what Rivhit has) and
-- 2026-12-quotes.sql (the product and customer search). Nothing here speaks to Rivhit.
--
-- One row = one press of "issue". Its id is made on the phone, so two taps or a lost answer are one document. The row keeps the proof
-- of what was sent before it is sent, and the engine moves it on only while it holds the claim, as with the quotes.
--
-- ROLLBACK: select cron.unschedule('documents-send-2m'); update public.document_settings set writes_enabled = false;
-- The rows stay: they say what was issued, by whom and when.

create table if not exists public.document_settings (
  one boolean primary key default true check (one),
  writes_enabled boolean not null default false,
  allowed_customer_ids integer[] default '{}'            -- null = everybody
);
insert into public.document_settings (one) values (true) on conflict do nothing;

create table if not exists public.documents (
  id                uuid primary key,
  kind              text not null check (kind in ('invoice', 'credit', 'fix', 'cancel')),
  customer_id       integer not null check (customer_id > 0),
  customer_name     text,
  source_number     integer,                             -- the invoice that is corrected, cancelled or credited
  quote_number      integer,                             -- the quote whose lines it took
  lines             jsonb not null default '[]',
  total_nis         numeric(12, 2) not null,             -- a credit note with a minus, as in Rivhit
  comments          text not null default '',
  base_snapshot     jsonb,
  base_hash         text,
  status            text not null default 'approved' check (status in ('approved', 'sending', 'unknown', 'created', 'needs_attention', 'failed', 'done')),
  request_ref       uuid,
  order_marker      text,
  new_payload       jsonb,
  expected          jsonb,
  new_started_at    timestamptz,
  new_number        integer,
  cancel_ref        uuid,
  cancel_started_at timestamptz,
  cancel_number     integer,                             -- the credit note that Rivhit made for the old invoice
  link              text,                                -- the original, as Rivhit gave it once
  claim_token       uuid,
  claimed_at        timestamptz,
  attempts          integer not null default 0,
  last_error        text,
  closed_note       text,                                -- a person looked in Rivhit and closed it by hand
  created_at        timestamptz not null default now(),
  created_by        uuid not null,
  created_name      text,
  finished_at       timestamptz,
  updated_at        timestamptz not null default now(),
  version           integer not null default 1,
  check (kind not in ('fix', 'cancel') or (source_number is not null and base_snapshot is not null and base_hash is not null)),
  -- "failed" always means: nothing was made in Rivhit.
  check (status <> 'failed' or (new_number is null and new_started_at is null))
);
create unique index if not exists documents_one_per_source on public.documents (source_number) where kind in ('fix', 'cancel') and status <> 'failed';
create index if not exists documents_open_idx on public.documents (created_at) where status not in ('done', 'failed');
create index if not exists documents_new_idx on public.documents (new_number);

create table if not exists public.document_events (
  id bigint generated always as identity primary key, at timestamptz not null default now(),
  document_id uuid not null, actor uuid, kind text not null, detail jsonb not null default '{}'
);
create index if not exists document_events_doc_idx on public.document_events (document_id, id);

alter table public.document_settings enable row level security;
alter table public.documents enable row level security;
alter table public.document_events enable row level security;
revoke all on public.document_settings, public.documents, public.document_events from anon, authenticated, service_role;
grant select on public.document_settings, public.documents to service_role;

create or replace function public._document_log(p_id uuid, p_actor uuid, p_kind text, p_detail jsonb) returns void
language sql security definer set search_path to 'public' as $$
  insert into public.document_events (document_id, actor, kind, detail) values (p_id, p_actor, p_kind, coalesce(nullif(p_detail, 'null'::jsonb), '{}'::jsonb))
$$;

/** Managers and nobody else. Always true or false. */
create or replace function public.documents_can(p_uid uuid) returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from public.profiles p where p.id = p_uid and p.role = 'manager')
$$;

create or replace function public._document_live(p_token uuid, p_at timestamptz) returns boolean
language sql stable set search_path to 'public' as $$ select p_token is not null and p_at > now() - interval '10 minutes' $$;

/** What the screens get: no snapshot, no payload. */
create or replace function public._document_json(d public.documents) returns jsonb language sql stable set search_path to 'public' as $$
  select jsonb_build_object('id', d.id, 'kind', d.kind, 'customer_id', d.customer_id, 'customer_name', d.customer_name, 'source_number', d.source_number, 'quote_number', d.quote_number,
    'total', abs(d.total_nis), 'comments', d.comments, 'status', d.status, 'new_number', d.new_number, 'cancel_number', d.cancel_number, 'link', d.link, 'last_error', d.last_error,
    'created_at', d.created_at, 'created_name', d.created_name, 'finished_at', d.finished_at, 'by_hand', d.closed_note is not null, 'version', d.version)
$$;

/** The row as the sending engine of the quotes knows it: `kind` in its words, ours beside it. */
create or replace function public._document_row(d public.documents) returns jsonb language sql stable set search_path to 'public' as $$
  select to_jsonb(d) || jsonb_build_object('doc_kind', d.kind, 'kind', case when d.kind = 'fix' then 'correction' else 'new' end)
$$;

/**
 * One press. The same id again gives back the row that is there. p_sure: he saw that there is a document like this one and wants another.
 * "Like this one" = the same customer, type and sum in the last 30 days, or the same quote.
 */
create or replace function public.documents_add(p jsonb, p_by uuid, p_sure boolean default false) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  d public.documents%rowtype; c public.customers%rowtype; v_kind text := p->>'kind'; v_type integer := case when p->>'kind' = 'credit' then 3 else 1 end;
  v_total numeric := round((p->>'total_nis')::numeric, 2); v_source integer := (p->>'source_number')::int; v_like integer; v_who text;
begin
  if public.documents_can(p_by) is not true then raise exception 'DOCUMENT_FORBIDDEN' using errcode = '42501'; end if;
  select * into d from public.documents where id = (p->>'id')::uuid;
  if found then return public._document_row(d); end if;
  perform pg_advisory_xact_lock(hashtext('documents:' || (p->>'customer_id')));
  select * into d from public.documents where id = (p->>'id')::uuid;
  if found then return public._document_row(d); end if;
  select * into c from public.customers x where x.rivhit_id = (p->>'customer_id')::int limit 1;
  if not found then raise exception 'DOCUMENT_NO_CUSTOMER'; end if;
  if v_kind in ('fix', 'cancel') and exists (select 1 from public.documents x where x.source_number = v_source and x.kind in ('fix', 'cancel') and x.status <> 'failed') then
    raise exception 'DOCUMENT_TWICE:%', v_source;
  end if;
  if v_kind in ('invoice', 'credit') and p_sure is not true then
    select x.no into v_like from (
      select o.doc_number as no from public.collect_docs o where o.doc_type = v_type and o.customer_id = c.rivhit_id and not o.is_cancelled and o.amount = v_total and o.doc_date > current_date - 30
        and not exists (select 1 from public.documents y where y.source_number = o.doc_number and v_type = 1 and y.kind in ('fix', 'cancel') and y.status = 'done')
      union all
      select coalesce(x.new_number, 0) from public.documents x where x.customer_id = c.rivhit_id and x.kind = any (case when v_type = 1 then array['invoice', 'fix'] else array['credit'] end)
        and x.status <> 'failed' and (x.total_nis = v_total or x.quote_number = (p->>'quote_number')::int) and x.created_at > now() - interval '30 days'
        and not exists (select 1 from public.documents y where y.source_number = x.new_number and v_type = 1 and y.kind in ('fix', 'cancel') and y.status = 'done')) x
    order by x.no desc limit 1;
    if found then raise exception 'DOCUMENT_SIMILAR:%', v_like; end if;
  end if;
  select coalesce(nullif(trim(full_name), ''), email) into v_who from public.profiles where id = p_by;
  insert into public.documents (id, kind, customer_id, customer_name, source_number, quote_number, lines, total_nis, comments, base_snapshot, base_hash, created_by, created_name)
  values ((p->>'id')::uuid, v_kind, c.rivhit_id, c.name, v_source, (p->>'quote_number')::int, coalesce(nullif(p->'lines', 'null'::jsonb), '[]'::jsonb), v_total, coalesce(p->>'comments', ''),
    nullif(p->'base_snapshot', 'null'::jsonb), p->>'base_hash', p_by, v_who)
  returning * into d;
  perform public._document_log(d.id, p_by, 'issued', jsonb_build_object('kind', v_kind, 'total', v_total, 'source', v_source, 'quote', d.quote_number, 'sure', p_sure));
  return public._document_row(d);
end $$;

create or replace function public.documents_due() returns table (id uuid, kind text)
language sql stable security definer set search_path to 'public' as $$
  select d.id, d.kind from public.documents d
  where not public._document_live(d.claim_token, d.claimed_at)
    and (d.status = 'sending' or (d.status in ('approved', 'unknown', 'created') and exists (
      select 1 from public.document_settings s where s.writes_enabled and (s.allowed_customer_ids is null or d.customer_id = any (s.allowed_customer_ids)))))
  order by d.created_at
$$;

create or replace function public.documents_claim(p_id uuid, p_token uuid, p_by uuid default null) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare d public.documents%rowtype;
begin
  if p_token is null then return null; end if;
  perform 1 from public.documents x where x.id = p_id for update;
  update public.documents x set claim_token = p_token, claimed_at = now(), updated_at = now(), status = 'sending', version = x.version + 1
   where x.id = p_id and not public._document_live(x.claim_token, x.claimed_at) and x.status in ('approved', 'unknown', 'created', 'sending')
  returning * into d;
  if not found then return null; end if;
  perform public._document_log(p_id, p_by, 'sending', '{}');
  return public._document_row(d);
end $$;

create or replace function public.documents_engine_update(p_id uuid, p_token uuid, p_patch jsonb, p_event text, p_detail jsonb) returns boolean
language plpgsql security definer set search_path to 'public' as $$
declare d public.documents%rowtype; n public.documents%rowtype; p jsonb := coalesce(p_patch, '{}'::jsonb); k text;
begin
  for k in select jsonb_object_keys(p) loop
    if k not in ('status', 'request_ref', 'order_marker', 'new_payload', 'expected', 'new_started_at', 'new_number', 'cancel_ref', 'cancel_started_at', 'cancel_number', 'link', 'attempts', 'last_error', 'claim_token') then
      raise exception 'DOCUMENT_BAD_INPUT:patch.%', k;
    end if;
  end loop;
  if p->>'claim_token' is not null then raise exception 'DOCUMENT_BAD_INPUT:patch.claim_token'; end if;
  select * into d from public.documents x where x.id = p_id for update;
  if not found or p_token is null or d.claim_token is distinct from p_token or d.status not in ('sending', 'unknown', 'created', 'needs_attention') then return false; end if;
  n := d;
  if p ? 'status' then
    n.status := p->>'status';
    if n.status is null or n.status not in ('sending', 'approved', 'unknown', 'created', 'needs_attention', 'failed') then raise exception 'DOCUMENT_BAD_INPUT:patch.status'; end if;
  end if;
  if p ? 'request_ref'       then n.request_ref       := (p->>'request_ref')::uuid; end if;
  if p ? 'order_marker'      then n.order_marker      := p->>'order_marker'; end if;
  if p ? 'new_payload'       then n.new_payload       := nullif(p->'new_payload', 'null'::jsonb); end if;
  if p ? 'expected'          then n.expected          := nullif(p->'expected', 'null'::jsonb); end if;
  if p ? 'new_started_at'    then n.new_started_at    := (p->>'new_started_at')::timestamptz; end if;
  if p ? 'new_number'        then n.new_number        := (p->>'new_number')::int; end if;
  if p ? 'cancel_ref'        then n.cancel_ref        := (p->>'cancel_ref')::uuid; end if;
  if p ? 'cancel_started_at' then n.cancel_started_at := (p->>'cancel_started_at')::timestamptz; end if;
  if p ? 'cancel_number'     then n.cancel_number     := (p->>'cancel_number')::int; end if;
  if p ? 'link'              then n.link              := left(p->>'link', 1000); end if;
  if p ? 'attempts'          then n.attempts          := coalesce((p->>'attempts')::int, 0); end if;
  if p ? 'last_error'        then n.last_error        := left(p->>'last_error', 500); end if;
  -- Once the sending began, what was sent can only be forgotten after a definite no, and a number is never lost or changed.
  if d.new_started_at is not null then
    if n.new_started_at is null and n.status <> 'failed' then raise exception 'DOCUMENT_BAD_INPUT:patch.new_started_at'; end if;
    if (n.request_ref, n.order_marker, n.new_payload) is distinct from (d.request_ref, d.order_marker, d.new_payload) then raise exception 'DOCUMENT_BAD_INPUT:patch.proof'; end if;
  elsif n.new_started_at is not null and (n.request_ref is null or n.order_marker is null or n.new_payload is null or n.expected is null) then
    raise exception 'DOCUMENT_BAD_INPUT:patch.new_started_at';
  end if;
  if d.new_number is not null and n.new_number is distinct from d.new_number then raise exception 'DOCUMENT_BAD_INPUT:patch.new_number'; end if;
  update public.documents x set status = n.status, request_ref = n.request_ref, order_marker = n.order_marker, new_payload = n.new_payload, expected = n.expected, new_started_at = n.new_started_at,
    new_number = n.new_number, cancel_ref = n.cancel_ref, cancel_started_at = n.cancel_started_at, cancel_number = n.cancel_number, link = n.link, attempts = n.attempts, last_error = n.last_error,
    claim_token = case when p ? 'claim_token' then null else x.claim_token end, claimed_at = case when p ? 'claim_token' then null else now() end, updated_at = now(), version = x.version + 1
  where x.id = p_id;
  if p_event is not null then perform public._document_log(p_id, null, p_event, p_detail); end if;
  return true;
end $$;

create or replace function public.documents_finish(p_id uuid, p_token uuid, p_by uuid default null) returns boolean
language plpgsql security definer set search_path to 'public' as $$
declare d public.documents%rowtype;
begin
  update public.documents x set status = 'done', last_error = null, claim_token = null, claimed_at = null, finished_at = now(), updated_at = now(), version = x.version + 1
   where x.id = p_id and p_token is not null and x.claim_token = p_token and x.status in ('sending', 'created')
  returning * into d;
  if not found then return false; end if;
  perform public._document_log(p_id, p_by, 'done', jsonb_build_object('new_number', d.new_number, 'cancel_number', d.cancel_number));
  return true;
end $$;

/** 'again': it stopped and waits for a person, who asks to look once more. 'close': the person looked in Rivhit and it is in order. */
create or replace function public.documents_by_hand(p_id uuid, p_what text, p_by uuid) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare d public.documents%rowtype;
begin
  if public.documents_can(p_by) is not true then raise exception 'DOCUMENT_FORBIDDEN' using errcode = '42501'; end if;
  select * into d from public.documents x where x.id = p_id for update;
  if not found then raise exception 'DOCUMENT_NOT_FOUND'; end if;
  if p_what = 'again' and d.status = 'needs_attention' then
    update public.documents x set attempts = 0, updated_at = now(), version = x.version + 1,
      status = case when x.new_number is not null or x.cancel_started_at is not null then 'created' when x.new_started_at is not null then 'unknown' else 'approved' end
    where x.id = p_id returning * into d;
  elsif p_what = 'close' and d.status = 'needs_attention' then
    update public.documents x set status = 'done', closed_note = coalesce(x.last_error, '-'), finished_at = now(), updated_at = now(), version = x.version + 1 where x.id = p_id returning * into d;
  elsif p_what not in ('again', 'close') then raise exception 'DOCUMENT_BAD_INPUT:what';
  end if;
  perform public._document_log(p_id, p_by, p_what, '{}');
  return public._document_row(d);
end $$;

create or replace function public.document_get(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare d public.documents%rowtype;
begin
  if public.documents_can(auth.uid()) is not true then raise exception 'DOCUMENT_FORBIDDEN' using errcode = '42501'; end if;
  select * into d from public.documents x where x.id = p_id;
  return case when found then public._document_json(d) end;
end $$;

/**
 * Invoices and credit notes, the newest first: what Rivhit had at the last reading (once an hour) and what was issued here since then.
 * `waiting`: what is on its way or needs a person.
 */
create or replace function public.documents_list(p_q text default null, p_type integer default null, p_limit integer default 60) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare v_q text := nullif(trim(coalesce(p_q, '')), ''); v_no integer := case when trim(coalesce(p_q, '')) ~ '^[0-9]{1,8}$' then trim(p_q)::int end; v_rows jsonb;
begin
  if public.documents_can(auth.uid()) is not true then raise exception 'DOCUMENT_FORBIDDEN' using errcode = '42501'; end if;
  with gone as (select d.source_number as no, d.new_number as by_no from public.documents d where d.kind in ('fix', 'cancel') and d.status = 'done'),
  mine as (
    select case when d.kind = 'credit' then 3 else 1 end as t, d.new_number as no, (d.finished_at at time zone 'Asia/Jerusalem')::date as day, d.customer_id, d.customer_name, abs(d.total_nis) amount, false cancelled
    from public.documents d where d.status = 'done' and d.new_number is not null
    union all
    select 3, d.cancel_number, (d.finished_at at time zone 'Asia/Jerusalem')::date, d.customer_id, d.customer_name, abs((d.base_snapshot->>'document_total')::numeric), false
    from public.documents d where d.status = 'done' and d.cancel_number is not null),
  a as (
    select o.doc_type as t, o.doc_number as no, o.doc_date as day, o.customer_id, o.customer_name, abs(o.amount) amount, o.is_cancelled cancelled from public.collect_docs o where o.doc_type in (1, 3)
    union all
    select m.* from mine m where not exists (select 1 from public.collect_docs o where o.doc_type = m.t and o.doc_number = m.no)),
  f as (
    select a.* from a where (p_type is null or a.t = p_type)
      and (v_q is null or a.no = v_no or a.customer_id = v_no or (v_no is null and a.customer_name ilike '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%'))
    order by a.day desc, a.t, a.no desc limit least(greatest(coalesce(p_limit, 60), 1), 200))
  select jsonb_agg(jsonb_build_object('type', f.t, 'number', f.no, 'date', f.day, 'customer_id', f.customer_id, 'customer_name', f.customer_name, 'amount', f.amount,
    'cancelled', f.cancelled or (f.t = 1 and exists (select 1 from gone g where g.no = f.no)), 'replaced_by', case when f.t = 1 then (select g.by_no from gone g where g.no = f.no limit 1) end)
    order by f.day desc, f.t, f.no desc) into v_rows from f;
  return jsonb_build_object('rows', coalesce(v_rows, '[]'::jsonb), 'on', (select s.writes_enabled from public.document_settings s),
    'waiting', coalesce((select jsonb_agg(public._document_json(d) order by d.created_at desc) from public.documents d where d.status not in ('done', 'failed')), '[]'::jsonb));
end $$;

create or replace function public.documents_cron_tick() returns integer
language plpgsql security definer set search_path to 'public' as $$
begin
  if not exists (select 1 from public.documents_due()) then return 0; end if;
  perform net.http_post(
    url := 'https://vpfyrbkczmdkbzezwwpb.supabase.co/functions/v1/documents',
    body := '{"action": "run_due"}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-inventory-cron', public._get_inventory_cron_secret()),
    timeout_milliseconds := 150000);
  return 1;
end $$;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname ~ '^_?documents?_' loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig);
  end loop;
end $$;
grant execute on function public.document_get(uuid), public.documents_list(text, integer, integer) to authenticated;
grant execute on function public.documents_can(uuid), public.documents_add(jsonb, uuid, boolean), public.documents_due(), public.documents_claim(uuid, uuid, uuid),
  public.documents_engine_update(uuid, uuid, jsonb, text, jsonb), public.documents_finish(uuid, uuid, uuid), public.documents_by_hand(uuid, text, uuid) to service_role;

-- A press whose answer was lost, or that waits for Rivhit to come back. (skipped where pg_cron is not installed)
do $$
begin
  if to_regnamespace('cron') is null then raise notice 'pg_cron not installed: documents-send-2m not scheduled'; return; end if;
  perform cron.unschedule(j.jobname) from cron.job j where j.jobname = 'documents-send-2m';
  perform cron.schedule('documents-send-2m', '1-59/2 * * * *', $c$select public.documents_cron_tick()$c$);
end $$;
