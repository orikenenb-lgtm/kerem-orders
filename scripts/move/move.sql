-- ============================================================================
-- Moves the whole database to another Supabase project (Sydney -> Frankfurt).
-- TEMPORARY: everything lives in the schema `move` and is removed at the end
-- (scripts/move/remove.sql).
--
-- Every call in its order, how to check it and how to undo it:
--   docs/performance/MOVE-TO-FRANKFURT.md
-- Tests on two local Postgres clusters: scripts/move/test/run.sh
--
-- Install this same file on BOTH projects, as `postgres` (load.mjs makes the
-- statement for it). Installing changes nothing that exists. Safe to run again.
--
-- HOW IT WORKS
-- * The side that receives reads the other side over an encrypted database
--   connection (dblink). The login it uses can run the read functions named in
--   grant_reader() and nothing else.
-- * The password of that login is born inside the receiving database and never
--   leaves it. Only its SCRAM verifier is printed, and that opens nothing.
-- * ONE LIVE SIDE. At any moment at most one side accepts writes, runs cron
--   jobs and holds the Rivhit token. go_live() refuses to start a side while
--   the other one could still work: two schedulers would send the same stock
--   document or price quote to Rivhit twice.
-- * Data is only copied INTO a side that is frozen, so nothing is lost.
-- * Both directions are the same calls, so the way back is tested with the way.
--
-- NEVER print move.peer, move.give_secrets() or vault.decrypted_secrets.
-- ============================================================================

create schema if not exists move;
revoke all on schema move from public;
create extension if not exists dblink with schema extensions;
-- An earlier version of these functions goes first. The two refuse functions stay: the triggers hang on them, and a frozen side must stay frozen.
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'move'::regnamespace and p.proname not in ('refuse', 'refuse_sessions') loop
    execute format('drop function %s', f.sig);
  end loop;
end $$;


-- ---------------------------------------------------------------------------
-- 1. WHAT THIS SIDE KNOWS ABOUT ITSELF
-- ---------------------------------------------------------------------------

create table if not exists move.side (
  one            boolean primary key default true check (one),
  kind           text not null check (kind in ('old', 'new')),
  ref            text not null,             -- this project
  peer_ref       text not null,             -- the other project
  token_name     text not null,             -- how the vault calls the Rivhit token
  frozen         boolean not null,
  frozen_at      timestamptz,
  drained_at     timestamptz,
  live_at        timestamptz,               -- when this side last became the live one; the newest holds the newest data
  jobs           text[] not null default '{}',      -- cron jobs that were on before drain()
  quotes_sending boolean not null default false,    -- quote_settings.writes_enabled before drain()
  accepted       text[] not null default '{}'       -- definitions that may differ; see accept()
);
create table if not exists move.peer (
  one      boolean primary key default true check (one),
  password text not null,
  host     text,
  port     integer,
  usr      text
);
comment on table move.peer is 'Holds a password. Never select from it.';
create table if not exists move.checks (
  at             timestamptz primary key default clock_timestamp(),
  ok             boolean not null,
  peer_frozen_at timestamptz,
  failed         text[] not null
);

create or replace function move.setup(p_kind text, p_ref text, p_peer_ref text, p_token_name text)
returns text language plpgsql set search_path = pg_catalog as $$
begin
  if p_ref !~ '^[a-z]{20}$' or p_peer_ref !~ '^[a-z]{20}$' or p_ref = p_peer_ref then
    raise exception 'two different project refs, 20 letters each';
  end if;
  if current_user <> 'postgres' then
    raise exception 'this runs as %, but everything here must belong to postgres: put "set role postgres;" before every call', current_user;
  end if;
  -- The mistake to fear: the two calls pasted into the wrong projects.
  if p_kind = 'old' and to_regclass('public.products') is null then
    raise exception 'there is no products table here: this is not the old side';
  end if;
  if p_kind = 'new' and not exists (select 1 from move.side s where s.kind = 'new')
     and exists (select 1 from move.tables() t where t.tbl like 'public.%') then
    raise exception 'there are tables here already: this is not the new side';
  end if;
  insert into move.side (kind, ref, peer_ref, token_name, frozen, live_at)
  values (p_kind, p_ref, p_peer_ref, p_token_name, p_kind = 'new', case when p_kind = 'old' then clock_timestamp() end)
  on conflict (one) do update set ref = excluded.ref, peer_ref = excluded.peer_ref, token_name = excluded.token_name
    where move.side.kind = excluded.kind;
  if not found then raise exception 'this side was set up as the other kind'; end if;
  return format('this is the %s side, %s', p_kind, p_ref);
end $$;


-- ---------------------------------------------------------------------------
-- 2. WHAT MOVES (read by the other side)
-- ---------------------------------------------------------------------------

-- The schemas that are ours. The ones named here belong to Supabase or to an
-- extension, and the new project has them already.
create or replace function move.our_schemas()
returns name[] language sql stable set search_path = pg_catalog as $$
  select array_agg(n.nspname order by n.nspname) from pg_namespace n
  where n.nspname !~ '^pg_' and n.nspname <> all (array['information_schema', 'auth', 'storage', 'realtime', '_realtime',
    '_analytics', 'supabase_functions', 'extensions', 'graphql', 'graphql_public', 'vault', 'pgsodium', 'pgsodium_masks',
    'pgbouncer', 'cron', 'net', 'move'])
$$;

create or replace function move.of_extension(p_class regclass, p_oid oid)
returns boolean language sql stable set search_path = pg_catalog as $$
  select exists (select 1 from pg_depend d where d.classid = p_class and d.objid = p_oid and d.deptype = 'e')
$$;

-- strict = both sides must have the same columns. The other tables belong to
-- Supabase, and a newer project may have a column more.
create or replace function move.tables()
returns table (tbl text, strict boolean) language sql stable security definer set search_path = pg_catalog as $$
  select format('%I.%I', n.nspname, c.relname), true
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind = 'r' and n.nspname = any (move.our_schemas()) and not move.of_extension('pg_class', c.oid)
  union all
  select t, false from unnest(array['auth.users', 'auth.identities', 'auth.sessions', 'auth.mfa_amr_claims', 'auth.refresh_tokens', 'storage.buckets']) t where to_regclass(t) is not null
$$;

-- Sessions move too, so that nobody has to sign in again. Of the refresh tokens
-- only the living ones, and the one before each: a phone that lost the last
-- answer still holds that one, and the sign-in server takes it.
create or replace function move.only(p_table text)
returns text language sql immutable set search_path = pg_catalog as $$
  select case when p_table = 'auth.refresh_tokens' then ' where not t.revoked or exists (select 1 from auth.refresh_tokens x where x.parent = t.token and not x.revoked)' else '' end
$$;

-- watched = part of the comparison. Signing in writes the other columns of
-- auth.users, on both sides and at any time; none of them matters here. The
-- numbers of the refresh tokens come from a sequence that is not ours.
create or replace function move.columns()
returns table (tbl text, col text, typ text, num integer, generated boolean, watched boolean)
language sql stable security definer set search_path = pg_catalog as $$
  select t.tbl, a.attname::text, format_type(a.atttypid, a.atttypmod), a.attnum::int, a.attgenerated <> '' or (t.tbl = 'auth.refresh_tokens' and a.attname = 'id'),
         not (t.tbl = 'auth.refresh_tokens' and a.attname = 'id') and not (t.tbl = 'auth.users' and a.attname ~ '^(last_sign_in_at|updated_at|confirmed_at|invited_at|.*_token(_new|_current)?|.*_sent_at|email_change.*|phone_change.*)$')
           and not (t.tbl = 'auth.identities' and a.attname in ('last_sign_in_at', 'updated_at'))
  from move.tables() t join pg_attribute a on a.attrelid = to_regclass(t.tbl) and a.attnum > 0 and not a.attisdropped
$$;

-- One hash for all rows of a table, whatever their order. p_want: {"public.orders": ["id", ...]}.
-- The two project refs count as the same text: uploaded photos carry the
-- project in their address. The SETs make both sides write every value alike.
create or replace function move.fingerprints(p_want jsonb)
returns table (tbl text, n bigint, h text)
language plpgsql stable security definer set search_path = pg_catalog
set timezone = 'UTC' set datestyle = 'ISO, MDY' set intervalstyle = 'postgres' set extra_float_digits = 1 set bytea_output = 'hex' as $$
declare r record; s move.side;
begin
  select * into s from move.side;
  for r in select t.tbl, (select string_agg(quote_ident(x.c), ', ' order by x.o) from jsonb_array_elements_text(p_want->t.tbl) with ordinality x(c, o)) as cols
           from move.tables() t where p_want ? t.tbl loop
    return query execute format(
      'select %L::text, count(*), md5(coalesce(string_agg(x.h, '''' order by x.h collate "C"), '''')) from (
         select md5(replace(replace(row(%s)::text, %L, ''@''), %L, ''@'')) as h from %s t%s) x', r.tbl, r.cols, s.ref, s.peer_ref, r.tbl, move.only(r.tbl));
  end loop;
end $$;

-- The same per row, to say WHICH rows differ. k = the primary key.
create or replace function move.row_hashes(p_table text, p_cols text[])
returns table (k text, h text)
language plpgsql stable security definer set search_path = pg_catalog
set timezone = 'UTC' set datestyle = 'ISO, MDY' set intervalstyle = 'postgres' set extra_float_digits = 1 set bytea_output = 'hex' as $$
declare v_key text; v_cols text; s move.side;
begin
  if p_table not in (select t.tbl from move.tables() t) then raise exception 'not on the list: %', p_table; end if;
  select * into s from move.side;
  select string_agg(format('%I::text', a.attname), ' || ''|'' || ' order by array_position(i.indkey::int2[], a.attnum)) into v_key
    from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey) where i.indrelid = to_regclass(p_table) and i.indisprimary;
  select string_agg(quote_ident(x.c), ', ' order by x.o) into v_cols from unnest(p_cols) with ordinality x(c, o);
  return query execute format('select %s, md5(replace(replace(row(%s)::text, %L, ''@''), %L, ''@'')) from %s t%s',
    coalesce(v_key, 'md5(t::text)'), v_cols, s.ref, s.peer_ref, p_table, move.only(p_table));
end $$;

-- Every value as text: the login on the other end then needs no right on our
-- types either. That is also how a database connection carries them anyway.
create or replace function move.rows(p_table text, p_cols text[])
returns setof record language plpgsql stable security definer set search_path = pg_catalog
set timezone = 'UTC' set datestyle = 'ISO, MDY' set intervalstyle = 'postgres' set extra_float_digits = 1 set bytea_output = 'hex' as $$
begin
  if p_table not in (select t.tbl from move.tables() t) then raise exception 'not on the list: %', p_table; end if;
  return query execute format('select %s from %s t%s%s',
    (select string_agg(format('%I::text', x.c), ', ' order by x.o) from unnest(p_cols) with ordinality x(c, o)), p_table, move.only(p_table),
    case when p_table = 'auth.refresh_tokens' then ' order by t.id' else '' end);      -- numbered again on the other side, in the same order
end $$;

create or replace function move.sequences()
returns table (seq text, last bigint, called boolean) language plpgsql stable security definer set search_path = pg_catalog as $$
declare r record;
begin
  for r in select format('%I.%I', n.nspname, c.relname) as q from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where c.relkind = 'S' and n.nspname = any (move.our_schemas()) and not move.of_extension('pg_class', c.oid) loop
    return query execute format('select %L::text, last_value, is_called from %s', r.q, r.q);
  end loop;
end $$;

-- A command may hold a secret: read by the other database only, never printed.
create or replace function move.jobs()
returns table (job text, schedule text, command text, active boolean) language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  if to_regclass('cron.job') is null then return; end if;
  return query select coalesce(j.jobname::text, 'job-' || j.jobid), j.schedule::text, j.command::text, j.active from cron.job j;
end $$;

create or replace function move.files()
returns table (bucket text, file text, bytes bigint) language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  if to_regclass('storage.objects') is null then return; end if;
  return query select o.bucket_id::text, o.name::text, (o.metadata->>'size')::bigint from storage.objects o;
end $$;


-- ---------------------------------------------------------------------------
-- 3. THE DEFINITIONS: a small pg_dump (there is no shell on either database)
-- ---------------------------------------------------------------------------

create or replace function move.sequence_options(p_seq oid)
returns text language sql stable set search_path = pg_catalog as $$
  select format('start with %s increment by %s minvalue %s maxvalue %s cache %s%s', q.seqstart, q.seqincrement, q.seqmin, q.seqmax, q.seqcache,
    case when q.seqcycle then ' cycle' else '' end) from pg_sequence q where q.seqrelid = p_seq
$$;

-- The statements that give an object exactly these grants and no others, also
-- where the new project grants more (or less) by default.
create or replace function move.grants_sql(p_kind text, p_obj text, p_owner oid, p_acl aclitem[])
returns text language sql stable set search_path = pg_catalog as $$
  select format('select move.clear_grants(%L, %L)', p_kind, p_obj) || coalesce((
    select string_agg(format('; grant %s on %s %s to %s%s', g.privs, p_kind, p_obj, g.who, case when g.is_grantable then ' with grant option' else '' end), '' order by g.who, g.is_grantable)
    from (select case when a.grantee = 0 then 'public' else quote_ident(pg_get_userbyid(a.grantee)) end as who, a.is_grantable,
                 string_agg(a.privilege_type, ', ' order by a.privilege_type) as privs
          from aclexplode(p_acl) a where a.grantee <> p_owner group by 1, 2) g), '')
$$;
create or replace function move.clear_grants(p_kind text, p_obj text)
returns void language plpgsql set search_path = pg_catalog as $$
declare g record; v_owner oid; v_acl aclitem[];
begin
  if p_kind = 'routine' then
    select p.proowner, coalesce(p.proacl, acldefault('f', p.proowner)) into v_owner, v_acl from pg_proc p where p.oid = to_regprocedure(p_obj);
  elsif p_kind = 'schema' then
    select n.nspowner, coalesce(n.nspacl, acldefault('n', n.nspowner)) into v_owner, v_acl from pg_namespace n where quote_ident(n.nspname) = p_obj;
  else
    select c.relowner, coalesce(c.relacl, acldefault(case c.relkind when 'S' then 's' else 'r' end::"char", c.relowner)) into v_owner, v_acl from pg_class c where c.oid = to_regclass(p_obj);
  end if;
  if v_owner is null then raise exception '% % does not exist yet', p_kind, p_obj; end if;
  for g in select distinct case when a.grantee = 0 then 'public' else quote_ident(pg_get_userbyid(a.grantee)) end as who from aclexplode(v_acl) a where a.grantee <> v_owner loop
    execute format('revoke all on %s %s from %s', p_kind, p_obj, g.who);
  end loop;
end $$;
create or replace function move.clear_default_grants(p_schema text, p_what text)
returns void language plpgsql set search_path = pg_catalog as $$
declare g record;
begin
  for g in select distinct case when a.grantee = 0 then 'public' else quote_ident(pg_get_userbyid(a.grantee)) end as who
           from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
           where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = to_regnamespace(p_schema)
             and p_what = case d.defaclobjtype when 'r' then 'tables' when 'S' then 'sequences' when 'f' then 'functions' when 'T' then 'types' end loop
    execute format('alter default privileges for role postgres in schema %I revoke all on %s from %s', p_schema, p_what, g.who);
  end loop;
end $$;

-- One row per object: a name, and the SQL that makes it. `step` is only a good
-- first guess at the order; copy_schema() repeats whatever failed.
create or replace function move.ddl()
returns table (step integer, name text, sql text) language sql stable security definer set search_path = pg_catalog as $$
  with ns as (select n.oid, n.nspname, n.nspowner, n.nspacl from pg_namespace n where n.nspname = any (move.our_schemas())),
  rel as (select c.*, ns.nspname, format('%I.%I', ns.nspname, c.relname) as q from pg_class c join ns on ns.oid = c.relnamespace
          where c.relkind in ('r', 'v', 'S') and not move.of_extension('pg_class', c.oid)),
  fn as (select p.*, p.oid::regprocedure::text as sig from pg_proc p join ns on ns.oid = p.pronamespace
         where p.prokind <> 'a' and not move.of_extension('pg_proc', p.oid)),
  typ as (select t.*, format_type(t.oid, null) as q from pg_type t join ns on ns.oid = t.typnamespace where not move.of_extension('pg_type', t.oid))

  select 1, 'schema ' || nspname, format('create schema if not exists %I', nspname) from ns where nspname <> 'public'
  union all
  select 2, 'extension ' || e.extname, format('create extension if not exists %I with schema %I', e.extname, n.nspname)
  from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname not in ('plpgsql', 'dblink')

  union all  -- types
  select 3, 'type ' || q, format('create type %s as enum (%s)', q, (select string_agg(quote_literal(l.enumlabel), ', ' order by l.enumsortorder) from pg_enum l where l.enumtypid = typ.oid))
  from typ where typtype = 'e'
  union all
  select 3, 'type ' || q, format('create domain %s as %s%s%s%s', q, format_type(typbasetype, typtypmod), ' default ' || typdefault, case when typnotnull then ' not null' else '' end,
    (select string_agg(format(' constraint %I %s', k.conname, pg_get_constraintdef(k.oid)), '' order by k.conname) from pg_constraint k where k.contypid = typ.oid and k.contype = 'c'))
  from typ where typtype = 'd'
  union all
  select 3, 'type ' || typ.q, format('create type %s as (%s)', typ.q, (select string_agg(format('%I %s', a.attname, format_type(a.atttypid, a.atttypmod)), ', ' order by a.attnum) from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped))
  from typ join pg_class c on c.oid = typ.typrelid and c.relkind = 'c' where typtype = 'c'

  union all  -- sequences; the ones of identity columns come with their table
  select 4, 'sequence ' || q, format('create sequence %s as %s %s', q, (select format_type(x.seqtypid, null) from pg_sequence x where x.seqrelid = rel.oid), move.sequence_options(oid))
  from rel where relkind = 'S' and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = rel.oid and d.deptype = 'i')
  union all
  select 6, 'owner of sequence ' || rel.q, format('alter sequence %s owned by %s.%I', rel.q, d.refobjid::regclass, a.attname)
  from rel join pg_depend d on d.classid = 'pg_class'::regclass and d.objid = rel.oid and d.refclassid = 'pg_class'::regclass and d.deptype = 'a' and d.refobjsubid > 0
  join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid where relkind = 'S'

  union all  -- tables
  select 5, 'table ' || q, format(E'create %stable %s (\n  %s\n)%s', case relpersistence when 'u' then 'unlogged ' else '' end, q, (
      select string_agg(format('%I %s', a.attname, format_type(a.atttypid, a.atttypmod))
        || case when a.attcollation <> t.typcollation then format(' collate %I.%I', cn.nspname, co.collname) else '' end
        || case when a.attidentity <> '' then format(' generated %s as identity (sequence name %s %s)', case a.attidentity when 'a' then 'always' else 'by default' end, sq.objid::regclass, move.sequence_options(sq.objid))
                when a.attgenerated <> '' then format(' generated always as (%s) %s', pg_get_expr(ad.adbin, ad.adrelid), case a.attgenerated when 's' then 'stored' else 'virtual' end)
                when ad.adbin is not null then ' default ' || pg_get_expr(ad.adbin, ad.adrelid) else '' end
        || case when a.attnotnull then ' not null' else '' end, E',\n  ' order by a.attnum)
      from pg_attribute a join pg_type t on t.oid = a.atttypid
      left join pg_attrdef ad on ad.adrelid = a.attrelid and ad.adnum = a.attnum
      left join pg_collation co on co.oid = a.attcollation left join pg_namespace cn on cn.oid = co.collnamespace
      left join pg_depend sq on sq.classid = 'pg_class'::regclass and sq.refclassid = 'pg_class'::regclass and sq.refobjid = a.attrelid and sq.refobjsubid = a.attnum and sq.deptype = 'i'
      where a.attrelid = rel.oid and a.attnum > 0 and not a.attisdropped),
    case when reloptions is null then '' else ' with (' || array_to_string(reloptions, ', ') || ')' end)
  from rel where relkind = 'r'
  union all
  select 7, 'function ' || sig, pg_get_functiondef(oid) from fn
  union all
  select 8, 'view ' || q, format('create view %s%s as %s', q, ' with (' || array_to_string(reloptions, ', ') || ')', pg_get_viewdef(oid)) from rel where relkind = 'v'
  union all
  select 9 + (k.contype = 'f')::int, format('constraint %s on %s', k.conname, rel.q), format('alter table %s add constraint %I %s', rel.q, k.conname, pg_get_constraintdef(k.oid))
  from rel join pg_constraint k on k.conrelid = rel.oid and k.contype in ('p', 'u', 'x', 'c', 'f')
  union all
  select 11, 'index ' || i.indexrelid::regclass, pg_get_indexdef(i.indexrelid)
  from rel join pg_index i on i.indrelid = rel.oid where not exists (select 1 from pg_constraint k where k.conindid = i.indexrelid and k.contype in ('p', 'u', 'x'))

  union all  -- also our triggers on Supabase's tables
  select 12, format('trigger %s on %s', t.tgname, t.tgrelid::regclass), format('drop trigger if exists %I on %s; %s', t.tgname, t.tgrelid::regclass, pg_get_triggerdef(t.oid))
    || case t.tgenabled when 'O' then '' else format('; alter table %s %s trigger %I', t.tgrelid::regclass, case t.tgenabled when 'D' then 'disable' when 'A' then 'enable always' else 'enable replica' end, t.tgname) end
  from pg_trigger t where not t.tgisinternal and t.tgname <> 'aaa_move_freeze' and (t.tgrelid in (select oid from rel) or t.tgfoid in (select oid from fn))
  union all
  select 13, 'rls of ' || q, format('alter table %s %s row level security; alter table %s %s row level security', q, case when relrowsecurity then 'enable' else 'disable' end, q, case when relforcerowsecurity then 'force' else 'no force' end)
  from rel where relkind = 'r'
  union all
  select 14, format('policy %s on %s', p.polname, p.polrelid::regclass), format('drop policy if exists %I on %s; create policy %I on %s as %s for %s to %s%s%s', p.polname, p.polrelid::regclass, p.polname, p.polrelid::regclass,
    case when p.polpermissive then 'permissive' else 'restrictive' end, case p.polcmd when 'r' then 'select' when 'a' then 'insert' when 'w' then 'update' when 'd' then 'delete' else 'all' end,
    case when p.polroles = '{0}' then 'public' else (select string_agg(quote_ident(r.rolname), ', ' order by r.rolname) from pg_roles r where r.oid = any (p.polroles)) end,
    ' using (' || pg_get_expr(p.polqual, p.polrelid) || ')', ' with check (' || pg_get_expr(p.polwithcheck, p.polrelid) || ')')
  from pg_policy p join pg_class c on c.oid = p.polrelid where c.relnamespace in (select oid from ns) or c.relnamespace in (to_regnamespace('storage'), to_regnamespace('realtime'))

  union all  -- comments
  select 15, format('comment on %s', q), format('comment on %s %s is %L', case relkind when 'r' then 'table' when 'v' then 'view' else 'sequence' end, q, d.description)
  from rel join pg_description d on d.classoid = 'pg_class'::regclass and d.objoid = rel.oid and d.objsubid = 0
  union all
  select 15, format('comment on %s.%s', q, a.attname), format('comment on column %s.%I is %L', q, a.attname, d.description)
  from rel join pg_description d on d.classoid = 'pg_class'::regclass and d.objoid = rel.oid join pg_attribute a on a.attrelid = rel.oid and a.attnum = d.objsubid
  union all
  select 15, 'comment on ' || sig, format('comment on routine %s is %L', sig, d.description) from fn join pg_description d on d.classoid = 'pg_proc'::regclass and d.objoid = fn.oid

  union all  -- who may do what
  select 16, 'grants on ' || q, move.grants_sql(case relkind when 'S' then 'sequence' else 'table' end, q, relowner, coalesce(relacl, acldefault(case relkind when 'S' then 's' else 'r' end::"char", relowner)))
    || coalesce((select string_agg(format('; grant %s (%s) on table %s to %s', g.priv, g.cols, q, g.who), '' order by g.who, g.priv) from (
         select x.privilege_type as priv, case when x.grantee = 0 then 'public' else quote_ident(pg_get_userbyid(x.grantee)) end as who, string_agg(quote_ident(a.attname), ', ' order by a.attnum) as cols
         from pg_attribute a cross join lateral aclexplode(a.attacl) x where a.attrelid = rel.oid and not a.attisdropped group by 1, 2) g), '')
  from rel
  union all
  select 16, 'grants on ' || sig, move.grants_sql('routine', sig, proowner, coalesce(proacl, acldefault('f', proowner))) from fn
  union all
  select 16, 'grants on schema ' || nspname, move.grants_sql('schema', quote_ident(nspname), nspowner, coalesce(nspacl, acldefault('n', nspowner))) from ns
  union all
  select 17, format('default grants in %s on %s', n.nspname, o.what), format('select move.clear_default_grants(%L, %L)', n.nspname, o.what) || coalesce((
    select string_agg(format('; alter default privileges for role postgres in schema %I grant %s on %s to %s', n.nspname, g.privs, o.what, g.who), '' order by g.who)
    from (select case when a.grantee = 0 then 'public' else quote_ident(pg_get_userbyid(a.grantee)) end as who, string_agg(a.privilege_type, ', ' order by a.privilege_type) as privs
          from aclexplode(d.defaclacl) a where a.grantee <> d.defaclrole group by 1) g), '')
  from pg_default_acl d join ns n on n.oid = d.defaclnamespace
  cross join lateral (select case d.defaclobjtype when 'r' then 'tables' when 'S' then 'sequences' when 'f' then 'functions' when 'T' then 'types' end as what) o
  where d.defaclrole = 'postgres'::regrole and o.what is not null
  union all
  select 18, format('publication %s: %s', p.pubname, rel.q), format('alter publication %I add table %s', p.pubname, rel.q)
  from pg_publication_rel pr join pg_publication p on p.oid = pr.prpubid join rel on rel.oid = pr.prrelid
$$;

-- What the list above cannot make. Must be empty, or each line is done by hand.
create or replace function move.not_supported()
returns table (what text, name text) language sql stable security definer set search_path = pg_catalog as $$
  with ns as (select n.oid from pg_namespace n where n.nspname = any (move.our_schemas())),
  fn as (select p.*, p.oid::regprocedure::text as sig from pg_proc p where p.pronamespace in (select oid from ns) and not move.of_extension('pg_proc', p.oid)),
  rel as (select c.*, c.oid::regclass::text as q from pg_class c where c.relnamespace in (select oid from ns) and not move.of_extension('pg_class', c.oid))
  select 'partitioned, materialized or foreign table', q from rel where relkind in ('p', 'm', 'f') or relispartition
  union all select 'inherited table', q from rel where relkind = 'r' and exists (select 1 from pg_inherits i where i.inhrelid = rel.oid)
  union all select 'aggregate', sig from fn where prokind = 'a'
  union all select 'range type', format_type(t.oid, null) from pg_type t where t.typnamespace in (select oid from ns) and t.typtype = 'r' and not move.of_extension('pg_type', t.oid)
  union all select 'rule', format('%s on %s', r.rulename, r.ev_class::regclass) from pg_rewrite r where r.ev_class in (select oid from rel) and r.rulename <> '_RETURN'
  union all select 'extended statistics', s.stxname::text from pg_statistic_ext s where s.stxnamespace in (select oid from ns)
  union all select 'operator', o.oid::regoperator::text from pg_operator o where o.oprnamespace in (select oid from ns) and not move.of_extension('pg_operator', o.oid)
  union all select 'event trigger', e.evtname::text from pg_event_trigger e where e.evtfoid in (select oid from fn)
  union all select 'invalid index', i.indexrelid::regclass::text from pg_index i where i.indrelid in (select oid from rel) and not i.indisvalid
  union all select 'replica identity', q from rel where relkind = 'r' and relreplident <> 'd'
  union all select 'column storage, compression or statistics', format('%s.%s', q, a.attname) from rel join pg_attribute a on a.attrelid = rel.oid and a.attnum > 0 and not a.attisdropped join pg_type t on t.oid = a.atttypid
    where relkind = 'r' and (a.attstorage <> t.typstorage or a.attcompression <> '' or a.attoptions is not null)
  union all select 'trigger that also fires while copying', format('%s on %s', t.tgname, t.tgrelid::regclass) from pg_trigger t where t.tgrelid in (select oid from rel) and not t.tgisinternal and t.tgenabled in ('A', 'R')
  -- The copy belongs to postgres. A SECURITY DEFINER function of another owner would lose or gain rights.
  union all select 'owner is ' || pg_get_userbyid(relowner), q from rel where relkind in ('r', 'v', 'S') and relowner <> 'postgres'::regrole
  union all select 'owner is ' || pg_get_userbyid(proowner), sig from fn where proowner <> 'postgres'::regrole
  union all select 'grant to a role of our own', r.rolname::text from pg_roles r
    where r.rolname !~ '^(pg_|supabase_|anon$|authenticated$|service_role$|authenticator$|postgres$|dashboard_user$|pgbouncer$|pgsodium|pgtle|move_reader$)'
  -- copy_schema() puts the new public key where a public key was. A service key must not be in there at all.
  union all select 'service key inside a function', sig from fn where prosrc ~ 'sb_secret_' or exists (
    select 1 from regexp_matches(prosrc, 'eyJ[A-Za-z0-9_-]+\.(eyJ[A-Za-z0-9_-]+)\.', 'g') m
    where convert_from(decode(rpad(translate(m[1], '-_', '+/'), (ceil(length(m[1]) / 4.0) * 4)::int, '='), 'base64'), 'UTF8')::jsonb->>'role' <> 'anon')
$$;


-- Can `postgres` do here what the move needs? On a hosted project he is not a
-- superuser. Everything is tried for real and undone at once. For both sides.
create or replace function move.preflight()
returns table (what text, ok boolean, detail text) language plpgsql set search_path = pg_catalog as $$
declare t record;
begin
  perform set_config('lock_timeout', '3s', true);
  for t in select * from (values
    ('copy without firing triggers', 'set local session_replication_role = replica'),
    ('write users', $q$set local session_replication_role = replica; insert into auth.users (id, email) values ('00000000-0000-0000-0000-00000000dead', 'move-try@example.invalid'); delete from auth.identities where false$q$),
    ('write sessions', $q$set local session_replication_role = replica; insert into auth.sessions (id, user_id) values ('00000000-0000-0000-0000-00000000dead', '00000000-0000-0000-0000-00000000dead');
       insert into auth.refresh_tokens (token, user_id, revoked, session_id) values ('move-try', 'move-try', true, '00000000-0000-0000-0000-00000000dead'); delete from auth.mfa_amr_claims where false$q$),
    ('guard the user tables', (select string_agg(format('create trigger aaa_move_try before insert on %s for each statement execute function move.refuse()', x), '; ')
       from unnest(array['auth.users', 'auth.identities', 'auth.sessions', 'auth.mfa_amr_claims', 'auth.refresh_tokens']) x)),
    ('write and guard the photo buckets', $q$insert into storage.buckets (id, name) values ('move-try', 'move-try'); create trigger aaa_move_try before insert on storage.buckets for each statement execute function move.refuse()$q$),
    ('policies for photo files', 'create policy move_try on storage.objects for select using (false)'),
    ('make a cron job and switch it off', $q$select cron.alter_job(cron.schedule('move-try', '0 0 1 1 *', 'select 1'), active := false)$q$),
    ('keep and rename a secret', $q$select vault.update_secret(vault.create_secret('x', 'move-try'), null, 'move-try-2')$q$),
    ('read the secrets', 'select count(decrypted_secret) from vault.decrypted_secrets')
  ) v(what, sql) loop
    begin
      execute t.sql;
      raise exception using errcode = 'MV000', message = 'undo';
    exception when others then
      what := t.what; ok := sqlstate = 'MV000'; detail := case when sqlstate <> 'MV000' then sqlerrm end;
    end;
    return next;
  end loop;
end $$;


-- ---------------------------------------------------------------------------
-- 4. THE CONNECTION
-- ---------------------------------------------------------------------------

-- Makes the password, keeps it here and answers only with its verifier (RFC
-- 5802). Give that to allow_reader() on the other side.
create or replace function move.new_password()
returns text language plpgsql set search_path = pg_catalog as $$
declare
  v_pass text := encode(extensions.gen_random_bytes(32), 'hex');
  v_salt bytea := extensions.gen_random_bytes(16);
  u      bytea := extensions.hmac(v_salt || '\x00000001'::bytea, v_pass::bytea, 'sha256');
  v_xor  bit(256) := ('x' || encode(u, 'hex'))::bit(256);
  v_key  bytea;
begin
  for i in 2..4096 loop
    u := extensions.hmac(u, v_pass::bytea, 'sha256');
    v_xor := v_xor # ('x' || encode(u, 'hex'))::bit(256);
  end loop;
  select decode(string_agg(lpad(to_hex(substring(v_xor from g * 32 + 1 for 32)::int), 8, '0'), '' order by g), 'hex') into v_key from generate_series(0, 7) g;
  insert into move.peer (password) values (v_pass) on conflict (one) do update set password = excluded.password;
  return format('SCRAM-SHA-256$4096:%s$%s:%s', encode(v_salt, 'base64'),
    encode(sha256(extensions.hmac('Client Key', v_key, 'sha256')), 'base64'), encode(extensions.hmac('Server Key', v_key, 'sha256'), 'base64'));
end $$;

-- On the side that is read. The login may run the read functions and nothing
-- else, and stops working by itself after p_days.
create or replace function move.allow_reader(p_verifier text, p_days integer default 14)
returns text language plpgsql set search_path = pg_catalog as $$
declare v_until text := (now() + make_interval(days => p_days))::text;
begin
  if p_verifier !~ '^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$' then
    raise exception 'this is not a verifier. Never put a password here.';
  end if;
  if not exists (select 1 from pg_roles r where r.rolname = 'move_reader') then
    create role move_reader login noinherit connection limit 4;
  end if;
  execute format('alter role move_reader password %L valid until %L', p_verifier, v_until);
  alter role move_reader set default_transaction_read_only = on;
  alter role move_reader set statement_timeout = '10min';
  perform move.grant_reader();
  return 'move_reader may read until ' || v_until;
end $$;
create or replace function move.grant_reader()
returns void language plpgsql set search_path = pg_catalog as $$
begin
  if not exists (select 1 from pg_roles r where r.rolname = 'move_reader') then return; end if;
  grant usage on schema move to move_reader;
  grant execute on function move.tables(), move.columns(), move.fingerprints(jsonb), move.row_hashes(text, text[]), move.rows(text, text[]),
    move.sequences(), move.jobs(), move.files(), move.ddl(), move.status(), move.give_secrets(boolean) to move_reader;
end $$;

create or replace function move.set_peer(p_host text, p_port integer default 5432, p_user text default 'move_reader')
returns text language plpgsql set search_path = pg_catalog as $$
begin
  update move.peer set host = p_host, port = p_port, usr = p_user;
  if not found then raise exception 'first: select move.new_password()'; end if;
  return p_host;
end $$;

-- One read-only snapshot per call, so tables copied in one call fit together.
create or replace function move.connect()
returns void language plpgsql set search_path = pg_catalog as $$
declare c move.peer;
begin
  select * into c from move.peer;
  if c.host is null then raise exception 'first: select move.set_peer(host)'; end if;
  if 'peer' = any (coalesce(extensions.dblink_get_connections(), '{}')) then perform extensions.dblink_disconnect('peer'); end if;
  perform extensions.dblink_connect('peer', format('host=%s port=%s dbname=postgres user=%s password=%s sslmode=require connect_timeout=20 application_name=move', c.host, c.port, c.usr, c.password));
  perform extensions.dblink_exec('peer', 'begin isolation level repeatable read read only');
end $$;


-- ---------------------------------------------------------------------------
-- 5. ONE LIVE SIDE
-- ---------------------------------------------------------------------------

-- On every table, before every write. While frozen the answer is 503 "try
-- again", which the quote screens treat as "no answer yet" and keep the marks.
-- The shared lock is what freeze() waits for: no write can slip in between.
create or replace function move.refuse()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  perform pg_advisory_xact_lock_shared(20261223, 1);
  if (select s.frozen from move.side s) then
    raise exception using errcode = 'PT503', message = 'האתר עובר לשרת מהיר יותר. שום דבר לא נשמר. רעננו את הדף בעוד כמה דקות ונסו שוב.';
  end if;
  return null;
end $$;

-- On the sessions. After the freeze nobody signs in on this side or renews his
-- session: the new token would be unknown to the other side, and he would have
-- to sign in again. The library on the phone takes the error for a server in
-- trouble, keeps what it has and asks again. A side that was never live lets
-- people in, because move.probe() signs in there.
create or replace function move.refuse_sessions()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  perform pg_advisory_xact_lock_shared(20261223, 1);
  if (select s.frozen and s.drained_at is not null from move.side s) then
    raise exception using errcode = 'PT503', message = 'האתר עובר לשרת מהיר יותר. נסו להתחבר שוב בעוד כמה דקות.';
  end if;
  return null;
end $$;

-- storage.objects is left out: the photo files are uploaded into a frozen side.
-- A photo that a manager adds in that moment is not attached: that part is refused.
create or replace function move.unguarded()
returns table (tbl text) language sql stable security definer set search_path = pg_catalog as $$
  select t.tbl from move.tables() t
  where not exists (select 1 from pg_trigger g where g.tgrelid = to_regclass(t.tbl) and g.tgname = 'aaa_move_freeze')
$$;

-- Puts the trigger on every table that does not have it. Answers with what is
-- left; call it again for a table that was busy. On Supabase's own tables only
-- what would get lost is refused; signing out always works.
create or replace function move.guard()
returns table (left_over text, why text) language plpgsql set search_path = pg_catalog as $$
declare r record;
begin
  perform set_config('lock_timeout', '3s', true);
  for r in select u.tbl from move.unguarded() u loop
    begin
      execute format('create trigger aaa_move_freeze before %s on %s for each statement execute function move.%s()',
        case when r.tbl = 'auth.users' then 'insert or delete or update of email, phone, encrypted_password, raw_app_meta_data, raw_user_meta_data, banned_until'
             when r.tbl = 'auth.identities' then 'insert or delete' when r.tbl like 'auth.%' then 'insert or update' else 'insert or update or delete or truncate' end, r.tbl,
        case when r.tbl in ('auth.sessions', 'auth.mfa_amr_claims', 'auth.refresh_tokens') then 'refuse_sessions' else 'refuse' end);
    exception when others then
      left_over := r.tbl; why := sqlerrm; return next;
    end;
  end loop;
end $$;

create or replace function move.has_token()
returns boolean language plpgsql stable security definer set search_path = pg_catalog as $$
declare v boolean := false;
begin
  if to_regclass('vault.secrets') is not null then
    select exists (select 1 from vault.secrets x join move.side s on x.name = s.token_name) into v;
  end if;
  -- Asked the way the edge functions ask, so a wrong token_name cannot hide it.
  if not v and to_regprocedure('public._get_rivhit_token()') is not null then
    execute 'select coalesce(public._get_rivhit_token(), '''') <> ''''' into v;
  end if;
  return v;
end $$;

create or replace function move.quotes_sending()
returns boolean language plpgsql stable security definer set search_path = pg_catalog as $$
declare v boolean;
begin
  if to_regclass('public.quote_settings') is null then return false; end if;
  execute 'select coalesce(bool_or(writes_enabled), false) from public.quote_settings' into v;
  return v;
end $$;

create or replace function move.status()
returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  select jsonb_build_object('kind', s.kind, 'ref', s.ref, 'accepts writes', not s.frozen, 'frozen_at', s.frozen_at, 'drained_at', s.drained_at, 'live_at', s.live_at,
    'cron jobs on', (select count(*) from move.jobs() j where j.active), 'has the Rivhit token', move.has_token(), 'quotes sending on', move.quotes_sending(),
    'jobs before', to_jsonb(s.jobs), 'quotes before', s.quotes_sending,
    'server', (select format('Postgres %s, sorts by %s %s (%s)', current_setting('server_version'), d.datcollate, coalesce(to_jsonb(d)->>'datlocale', to_jsonb(d)->>'daticulocale'), d.datlocprovider)
               from pg_database d where d.datname = current_database()))
  from move.side s
$$;

-- Both sides next to each other. Look at it after every step of the cut-over.
create or replace function move.sides()
returns table (what text, here text, there text) language plpgsql set search_path = pg_catalog as $$
declare h jsonb := move.status(); t jsonb;
begin
  perform move.connect();
  select x.s into t from extensions.dblink('peer', 'select move.status()') as x(s jsonb);
  perform extensions.dblink_disconnect('peer');
  return query select k, h->>k, t->>k from unnest(array['kind', 'ref', 'accepts writes', 'cron jobs on', 'has the Rivhit token', 'quotes sending on', 'frozen_at', 'live_at', 'server']) k;
end $$;

-- What is still on its way. The names are what p_ignore of drain() and
-- freeze() takes. The ones that end in "to Rivhit" need the cron jobs to finish.
create or replace function move.busy()
returns table (what text, n bigint) language plpgsql stable security definer set search_path = pg_catalog as $$
declare q record;
begin
  for q in select * from (values
    ('cron jobs on', 'cron.job', 'select count(*) from cron.job where active'),
    ('cron job running', 'cron.job_run_details', $q$select count(*) from cron.job_run_details where status in ('starting', 'running') and start_time > now() - interval '15 minutes'$q$),
    ('calls waiting', 'net.http_request_queue', 'select count(*) from net.http_request_queue'),
    ('sync from Rivhit running', 'public.rivhit_sync_runs', $q$select count(*) from public.rivhit_sync_runs where status = 'running' and created_at > now() - interval '10 minutes'$q$),
    ('stock count on its way to Rivhit', 'public.inventory_count_lines', $q$select count(*) from public.inventory_count_lines l join public.inventory_counts c on c.id = l.count_id
        where l.sync_status in ('in_progress', 'sent') or (l.sync_status = 'pending' and c.status in ('approved', 'syncing', 'needs_attention'))$q$),
    ('item edit on its way to Rivhit', 'public.product_edit_requests', $q$select count(*) from public.product_edit_requests where status = 'in_progress' or (status = 'pending' and requested_at > now() - interval '5 minutes')$q$),
    ('quote on its way to Rivhit', 'public.quote_corrections', $q$select count(*) from public.quote_corrections where status in ('sending', 'unknown', 'created') or (claim_token is not null and claimed_at > now() - interval '10 minutes')$q$),
    ('order that is not in Rivhit yet', 'public.orders', $q$select count(*) from public.orders where rivhit_doc_id is null and rivhit_error is null and created_at > now() - interval '5 minutes'$q$),
    ('quotes sending on', 'public.quote_settings', 'select count(*) from public.quote_settings where writes_enabled'),
    ('somebody counts stock', 'public.inventory_count_lines', $q$select count(*) from public.inventory_count_lines where counted_at > now() - interval '10 minutes'$q$),
    ('somebody picks a quote', 'public.quote_line_marks', $q$select count(*) from public.quote_line_marks where marked_at > now() - interval '10 minutes'$q$)
  ) v(what, tbl, sql) loop
    if to_regclass(q.tbl) is null then continue; end if;
    what := q.what;
    begin
      execute q.sql into n;
    exception when insufficient_privilege then
      what := 'may not look: ' || q.tbl; n := 1;      -- better a line too many than an answer that means nothing
    end;
    if n > 0 then return next; end if;
  end loop;
  return query select 'not guarded: ' || u.tbl, 1::bigint from move.unguarded() u;
end $$;

-- First step: nothing new starts by itself. People can still work.
create or replace function move.drain(p_ignore text[] default '{}')
returns text language plpgsql set search_path = pg_catalog as $$
declare j record; v_busy text; s move.side;
begin
  select string_agg(format('%s (%s)', b.what, b.n), ', ') into v_busy from move.busy() b
    where (b.what like '% to Rivhit' or b.what like 'not guarded%') and b.what <> all (p_ignore);
  -- With the jobs off these would never finish.
  if v_busy is not null then raise exception 'let this finish first: %', v_busy; end if;
  select * into s from move.side for update;
  if not found then raise exception 'first: select move.setup(...)'; end if;
  if s.frozen then raise exception 'this side is not the live one'; end if;
  update move.side set drained_at = clock_timestamp(), quotes_sending = s.quotes_sending or move.quotes_sending(),
    jobs = array(select distinct x from unnest(s.jobs || array(select k.job from move.jobs() k where k.active)) x order by x);
  if to_regclass('cron.job') is not null then
    for j in execute 'select jobid from cron.job where active' loop
      execute format('select cron.alter_job(%s, active := false)', j.jobid);
    end loop;
  end if;
  if to_regclass('public.quote_settings') is not null then execute 'update public.quote_settings set writes_enabled = false'; end if;
  return 'drained: jobs and quote sending are off. Wait for move.busy() to be empty, then move.freeze()';
end $$;

-- Second step: no writes. The other side may take over from here.
create or replace function move.freeze(p_ignore text[] default '{}', p_wait interval default '3 minutes')
returns text language plpgsql set search_path = pg_catalog as $$
declare s move.side; v_busy text;
begin
  select * into s from move.side;
  if s.frozen then return 'frozen already, since ' || s.frozen_at; end if;
  if s.drained_at is null then raise exception 'first: select move.drain()'; end if;
  -- An edge function that started just before the drain may work for two minutes more.
  if clock_timestamp() - s.drained_at < p_wait then
    raise exception 'wait % seconds more', ceil(extract(epoch from s.drained_at + p_wait - clock_timestamp()));
  end if;
  perform set_config('lock_timeout', '15s', true);
  perform pg_advisory_xact_lock(20261223, 1);      -- waits for every write that is already running
  select string_agg(format('%s (%s)', b.what, b.n), ', ') into v_busy from move.busy() b where b.what <> all (p_ignore);
  if v_busy is not null then raise exception 'not yet: %', v_busy; end if;
  update move.side set frozen = true, frozen_at = clock_timestamp();
  perform move.hide_token(true);
  if move.has_token() then raise exception 'the Rivhit token can still be read here: check token_name in move.setup()'; end if;
  return 'FROZEN. Nothing can be saved and nothing can reach Rivhit from here';
end $$;

-- Without the token no function on this side can send anything to Rivhit,
-- whoever calls it. It is renamed, not deleted, for the way back.
create or replace function move.hide_token(p_hide boolean)
returns void language plpgsql set search_path = pg_catalog as $$
declare s move.side; v_id uuid;
begin
  select * into s from move.side;
  execute 'select id from vault.secrets where name = $1' into v_id using s.token_name || case when p_hide then '' else ' (moved)' end;
  if v_id is not null then
    execute 'select vault.update_secret($1, null, $2)' using v_id, s.token_name || case when p_hide then ' (moved)' else '' end;
  end if;
end $$;

create or replace function move.give_secrets(p_token boolean)
returns table (secret_name text, secret text, about text) language plpgsql stable security definer set search_path = pg_catalog as $$
declare s move.side;
begin
  select * into s from move.side;
  if p_token and not s.frozen then raise exception 'the Rivhit token is handed over only by a frozen side'; end if;
  return query execute 'select replace(d.name, '' (moved)'', ''''), d.decrypted_secret, d.description from vault.decrypted_secrets d
    where d.name is not null and (d.name in ($1, $1 || '' (moved)'')) = $2' using s.token_name, p_token;
end $$;

-- Database to database. Answers with names only.
create or replace function move.take_secrets(p_token boolean default false)
returns table (secret_name text, result text) language plpgsql set search_path = pg_catalog as $$
declare r record; v_id uuid; v_name text; v_secret text;
begin
  perform move.connect();
  for r in select * from extensions.dblink('peer', format('select secret_name, secret, about from move.give_secrets(%L)', p_token)) as x(secret_name text, secret text, about text) loop
    execute 'select id, name, decrypted_secret from vault.decrypted_secrets where name in ($1, $1 || '' (moved)'')' into v_id, v_name, v_secret using r.secret_name;
    secret_name := r.secret_name;
    if v_id is null then
      execute 'select vault.create_secret($1, $2, $3)' using r.secret, r.secret_name, coalesce(r.about, '');
      result := 'new here';
    elsif v_name = r.secret_name and v_secret = r.secret then
      result := 'the same';
    else
      execute 'select vault.update_secret($1, $2, $3)' using v_id, r.secret, r.secret_name;
      result := 'updated';
    end if;
    return next;
  end loop;
  perform extensions.dblink_disconnect('peer');
end $$;

-- The jobs that write to Rivhit. go_live() leaves them off for resume_sending().
create or replace function move.senders()
returns text[] language sql immutable as $$ select array['inventory-server-sync', 'quotes-send-2m'] $$;

create or replace function move.start_jobs(p_senders boolean)
returns void language plpgsql set search_path = pg_catalog as $$
declare j record;
begin
  if to_regclass('cron.job') is null then return; end if;
  for j in execute 'select c.jobid from cron.job c, move.side s
      where coalesce(c.jobname::text, ''job-'' || c.jobid) = any (s.jobs) and (coalesce(c.jobname::text, '''') = any (move.senders())) = $1' using p_senders loop
    execute format('select cron.alter_job(%s, active := true)', j.jobid);
  end loop;
end $$;

-- Third step, on the side that takes over (or on the same side, to call the
-- whole thing off). All of it happens or none of it.
-- p_other_side_is_dead: only when the other project cannot be reached at all.
create or replace function move.go_live(p_other_side_is_dead boolean default false)
returns table (what text, here text, there text) language plpgsql set search_path = pg_catalog as $$
declare s move.side; p jsonb; c move.checks; v_from_peer boolean := false; v_alive boolean := false;
begin
  select * into s from move.side for update;
  if not s.frozen and s.drained_at is null then raise exception 'this side is live already'; end if;
  if p_other_side_is_dead then
    begin
      perform move.connect();
      v_alive := true;
    exception when others then null; end;
    if v_alive then raise exception 'the other side answers, so it is not dead: go_live() without true'; end if;
    if (select c2.host from move.peer c2) is null then raise exception 'first: select move.new_password() and move.set_peer(host), so that this can be checked'; end if;
  else
    perform move.connect();
    select x.s into p from extensions.dblink('peer', 'select move.status()') as x(s jsonb);
    if (p->>'accepts writes')::boolean is not false then raise exception 'the other side still accepts writes: freeze it first'; end if;
    if (p->>'cron jobs on')::int <> 0 then raise exception 'the other side still has % cron jobs on', p->>'cron jobs on'; end if;
    if (p->>'has the Rivhit token')::boolean is not false then raise exception 'the other side still has the Rivhit token'; end if;
    v_from_peer := coalesce((p->>'live_at')::timestamptz > s.live_at, p->>'live_at' is not null);
    if v_from_peer then
      if not s.frozen then raise exception 'the other side has newer data: this side must be frozen to receive it'; end if;
      select * into c from move.checks k order by k.at desc limit 1;
      if c.ok is not true or c.peer_frozen_at is distinct from (p->>'frozen_at')::timestamptz then
        raise exception 'the other side has newer data: move.copy_data() until it says done, then move.check() with every line ok';
      end if;
      perform move.take_secrets(true);
      s.jobs := array(select jsonb_array_elements_text(p->'jobs before'));
      s.quotes_sending := (p->>'quotes before')::boolean;
    end if;
  end if;
  if not v_from_peer then perform move.hide_token(false); end if;
  if not move.has_token() then raise exception 'there is no Rivhit token here'; end if;
  update move.side set frozen = false, frozen_at = null, drained_at = null, live_at = clock_timestamp(), jobs = s.jobs, quotes_sending = s.quotes_sending;
  perform move.start_jobs(false);
  if p_other_side_is_dead then
    return query select 'LIVE, but without the other side'::text, 'before move.resume_sending(): look up every approved count and correction in Rivhit, some may have been sent already'::text, null::text;
    return;
  end if;
  return query select * from move.sides();
end $$;

-- The pause in one call, on the side that takes over: the last copy, the check
-- and, only if every line is ok, go_live().
create or replace function move.take_over()
returns table (what text, detail text) language plpgsql set search_path = pg_catalog as $$
declare r record; v_ok boolean := true;
begin
  for r in select c.tbl, c.result, c.n, c.seconds from move.copy_data(90) c loop
    what := r.tbl; detail := format('%s %s, %s s', r.result, r.n, r.seconds); return next;
    v_ok := r.result = 'done';      -- the last line speaks for all of them
  end loop;
  if v_ok then
    for r in select c.what, c.ok, c.detail from move.check() c loop
      what := 'check: ' || r.what; detail := case when r.ok then 'ok ' else 'NOT OK: ' end || coalesce(r.detail, ''); return next;
      v_ok := v_ok and r.ok;
    end loop;
  end if;
  if v_ok then
    for r in select * from move.go_live() loop
      what := r.what; detail := format('here %s, there %s', r.here, r.there); return next;
    end loop;
  end if;
  what := case when v_ok then 'LIVE' else 'NOT LIVE: nothing was started' end; detail := null; return next;
end $$;

-- Last step, after the site was seen working: stock counts and corrected
-- quotes go out by themselves again.
create or replace function move.resume_sending()
returns text language plpgsql set search_path = pg_catalog as $$
declare s move.side;
begin
  select * into s from move.side;
  if s.frozen or s.drained_at is not null then raise exception 'this side is not live'; end if;
  perform move.start_jobs(true);
  if s.quotes_sending and to_regclass('public.quote_settings') is not null then execute 'update public.quote_settings set writes_enabled = true'; end if;
  return format('jobs on: %s. Quotes sending: %s', (select count(*) from move.jobs() j where j.active), move.quotes_sending());
end $$;

-- Rehearsal only: lets test orders into the new side. The next copy_data()
-- replaces whatever they changed.
create or replace function move.tests(p_on boolean)
returns text language plpgsql set search_path = pg_catalog as $$
begin
  update move.side set frozen = not p_on, frozen_at = null where kind = 'new' and live_at is null;
  if not found then raise exception 'only on the new side, before it was ever live'; end if;
  return case when p_on then 'open for tests' else 'closed' end;
end $$;


-- ---------------------------------------------------------------------------
-- 6. COPYING
-- ---------------------------------------------------------------------------

create or replace function move.must_be_frozen()
returns move.side language plpgsql stable set search_path = pg_catalog as $$
declare s move.side;
begin
  select * into s from move.side;
  if not found then raise exception 'first: select move.setup(...)'; end if;
  if not s.frozen then raise exception 'this side accepts writes: nothing may be copied into it'; end if;
  return s;
end $$;

-- Everything of ours, gone. The new side only, and only before it was ever live.
create or replace function move.drop_all()
returns void language plpgsql set search_path = pg_catalog as $$
declare v_sql text; v_all text[]; s move.side := move.must_be_frozen();
begin
  if s.kind <> 'new' or s.live_at is not null then raise exception 'this side was live: it is never emptied'; end if;
  -- All names first: a dropped object has none. Tables before sequences: identity columns take theirs along.
  select array_agg(x.q order by x.o) into v_all from (
    select case c.relkind when 'S' then 2 else 1 end as o, format('drop %s if exists %I.%I cascade', case c.relkind when 'v' then 'view' when 'S' then 'sequence' else 'table' end, n.nspname, c.relname) as q
      from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = any (move.our_schemas()) and c.relkind in ('r', 'v', 'S') and not move.of_extension('pg_class', c.oid)
    union all
    select 3, format('drop routine if exists %s cascade', p.oid::regprocedure) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = any (move.our_schemas()) and not move.of_extension('pg_proc', p.oid)
    union all
    select 4, format('drop type if exists %s cascade', format_type(t.oid, null)) from pg_type t join pg_namespace n on n.oid = t.typnamespace left join pg_class c on c.oid = t.typrelid
      where n.nspname = any (move.our_schemas()) and (t.typtype in ('e', 'd') or c.relkind = 'c') and not move.of_extension('pg_type', t.oid)) x;
  foreach v_sql in array coalesce(v_all, '{}') loop execute v_sql; end loop;
end $$;

-- p_key: the public key of THIS project. It takes the place of the old one
-- inside the functions that call the edge functions, as the ref does.
create or replace function move.here_text(p_sql text, p_key text)
returns text language sql stable set search_path = pg_catalog as $$
  select regexp_replace(replace(p_sql, s.peer_ref, s.ref), 'eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|sb_publishable_[A-Za-z0-9_-]+', p_key, 'g') from move.side s
$$;

create or replace function move.copy_schema(p_key text, p_replace boolean default false)
returns table (what text, problem text) language plpgsql set search_path = pg_catalog as $$
declare r record; v_all integer; v_done integer; s move.side := move.must_be_frozen();
begin
  if s.kind <> 'new' or s.live_at is not null then raise exception 'definitions are copied only into a new side that was never live'; end if;
  if p_key !~ '^(eyJ|sb_publishable_)[A-Za-z0-9._-]+$' then raise exception 'the public key of this project, please'; end if;
  if not p_replace and exists (select 1 from move.tables() t where t.tbl like 'public.%') then
    raise exception 'there are tables here already: copy_schema(key, true) replaces everything';
  end if;
  perform move.drop_all();
  perform set_config('check_function_bodies', 'off', true);
  perform move.connect();
  drop table if exists pg_temp.move_todo;
  create temp table move_todo on commit drop as
    select row_number() over (order by x.step, x.name) as ord, x.name, move.here_text(x.sql, p_key) as sql, null::text as problem
    from extensions.dblink('peer', 'select step, name, sql from move.ddl()') as x(step integer, name text, sql text);
  perform extensions.dblink_disconnect('peer');
  select count(*) into v_all from pg_temp.move_todo;
  -- A table may need a function and a function a table. Whatever fails is tried
  -- again after the rest, until a whole round brings nothing new.
  loop
    v_done := 0;
    for r in select * from pg_temp.move_todo t order by t.ord loop
      begin
        execute r.sql;
        delete from pg_temp.move_todo t where t.ord = r.ord;
        v_done := v_done + 1;
      exception when others then
        update pg_temp.move_todo t set problem = sqlerrm where t.ord = r.ord;
      end;
    end loop;
    exit when v_done = 0;
  end loop;
  perform pg_notify('pgrst', 'reload schema');
  return query select 'definitions copied: ' || v_all - (select count(*) from pg_temp.move_todo) || ' of ' || v_all, null::text;
  return query select t.name, t.problem from pg_temp.move_todo t order by t.ord;
  return query select 'not guarded: ' || g.left_over, g.why from move.guard() g;
end $$;

-- What both sides have, table by table: the columns to compare and to copy.
create or replace function move.plan()
returns table (tbl text, differs text, watched text[], copied text[], as_text text, as_typed text, picked text)
language plpgsql set search_path = pg_catalog as $$
declare s move.side;
begin
  select * into s from move.side;
  return query
  with there as (select * from extensions.dblink('peer', 'select tbl, col, typ, num, generated, watched from move.columns()') as x(tbl text, col text, typ text, num integer, generated boolean, watched boolean)),
  both_sides as (select coalesce(t.tbl, h.tbl) as tbl, coalesce(t.col, h.col) as col, t.typ as ttyp, h.typ as htyp, coalesce(t.num, h.num) as num,
                    h.typ is not null and t.typ is not null as both_have, coalesce(t.generated, false) or coalesce(h.generated, false) as gen, coalesce(t.watched, h.watched) as watched
                 from there t full join move.columns() h on h.tbl = t.tbl and h.col = t.col)
  select b.tbl,
    case when coalesce(k.strict, true) then string_agg(b.col || case when b.ttyp is null then ' only here' when b.htyp is null then ' only there' else ' is another type' end, ', ' order by b.num) filter (where b.ttyp is distinct from b.htyp) end,
    array_agg(b.col order by b.num) filter (where b.both_have and b.watched),
    array_agg(b.col order by b.num) filter (where b.both_have and not b.gen),
    string_agg(format('%I text', b.col), ', ' order by b.num) filter (where b.both_have and not b.gen),
    string_agg(format('%I %s', b.col, b.htyp), ', ' order by b.num) filter (where b.both_have and not b.gen),
    -- the address of the other project becomes the address of this one
    string_agg(case when b.htyp ~ '^(text|json|jsonb|character varying.*)(\[\])?$' then format('replace(%I::text, %L, %L)::%s', b.col, s.peer_ref, s.ref, b.htyp) else quote_ident(b.col) end, ', ' order by b.num) filter (where b.both_have and not b.gen)
  from both_sides b left join move.tables() k on k.tbl = b.tbl
  group by b.tbl, k.strict;
end $$;

-- Every table: rows and hash on both sides. Needs move.connect().
create or replace function move.compare_tables()
returns table (tbl text, here_rows bigint, there_rows bigint, same boolean, note text, there_hash text) language plpgsql set search_path = pg_catalog as $$
declare v_want jsonb;
begin
  drop table if exists pg_temp.move_plan;
  create temp table move_plan on commit drop as select * from move.plan();
  select jsonb_object_agg(p.tbl, to_jsonb(p.watched)) into v_want from pg_temp.move_plan p where p.differs is null and p.watched is not null;
  return query
    select p.tbl, h.n, t.n, p.differs is null and h.h is not distinct from t.h and h.h is not null, p.differs, t.h
    from pg_temp.move_plan p
    left join move.fingerprints(v_want) h on h.tbl = p.tbl
    left join extensions.dblink('peer', format('select tbl, n, h from move.fingerprints(%L)', v_want)) as t(tbl text, n bigint, h text) on t.tbl = p.tbl
    order by p.tbl;
end $$;

-- Replaces every table whose content is not the same. Stops after p_seconds
-- (the SQL tool has a time limit): call it again until it says done. A call
-- that breaks leaves every table as it was before that call.
create or replace function move.copy_data(p_seconds integer default 40)
returns table (tbl text, result text, n bigint, seconds numeric) language plpgsql set search_path = pg_catalog as $$
#variable_conflict use_column
declare
  r record; t0 timestamptz := clock_timestamp(); t1 timestamptz; v_left integer := 0; v_bad integer := 0; v_h text;
  s move.side := move.must_be_frozen();
begin
  perform move.connect();
  -- No triggers and no foreign key checks while copying: a sync log, a price
  -- history or a "moved to another group" row must not be written again.
  -- check() looks at the foreign keys afterwards.
  execute 'set local session_replication_role = replica';
  drop table if exists pg_temp.move_diff;
  create temp table move_diff on commit drop as select * from move.compare_tables();
  for r in select d.tbl, d.note, d.there_hash, p.watched, p.copied, p.as_text, p.as_typed, p.picked
           from pg_temp.move_diff d join pg_temp.move_plan p on p.tbl = d.tbl where not d.same order by d.there_rows nulls first loop
    if clock_timestamp() - t0 > make_interval(secs => p_seconds) then v_left := v_left + 1; continue; end if;
    t1 := clock_timestamp();
    tbl := r.tbl; n := null;
    begin
      if r.note is not null then raise exception 'the columns are not the same: %', r.note; end if;
      execute format('delete from %s', r.tbl);
      execute format('insert into %s (%s) overriding system value select %s from extensions.dblink(''peer'', %L) as x(%s)', r.tbl,
        (select string_agg(quote_ident(c), ', ' order by o) from unnest(r.copied) with ordinality u(c, o)), r.picked,
        format('select * from move.rows(%L, %L) as x(%s)', r.tbl, r.copied, r.as_text), r.as_typed);
      get diagnostics n = row_count;
      select f.h into v_h from move.fingerprints(jsonb_build_object(r.tbl, to_jsonb(r.watched))) f;
      if v_h is distinct from r.there_hash then raise exception 'not the same after copying: call again'; end if;
      execute format('analyze %s', r.tbl);
      result := 'copied';
    exception when others then
      result := 'FAILED: ' || sqlerrm; v_bad := v_bad + 1;
      -- After an error the other side answers nothing more in this transaction. A new one
      -- may see newer rows than the comparison did; such a table is done by the next call.
      perform move.connect();
    end;
    seconds := round(extract(epoch from clock_timestamp() - t1)::numeric, 1);
    return next;
  end loop;
  if v_left = 0 then
    perform setval(q.seq::regclass, q.last, q.called) from extensions.dblink('peer', 'select seq, last, called from move.sequences()') as q(seq text, last bigint, called boolean)
      where to_regclass(q.seq) is not null;
  end if;
  perform extensions.dblink_disconnect('peer');
  execute 'set local session_replication_role = origin';
  tbl := '(all)'; n := null; seconds := round(extract(epoch from clock_timestamp() - t0)::numeric, 1);
  result := case when v_bad > 0 then 'NOT DONE: ' || v_bad || ' failed' when v_left > 0 then 'call again: ' || v_left || ' tables left' else 'done' end;
  return next;
end $$;

-- The cron jobs of the other side, switched off.
create or replace function move.copy_jobs(p_key text)
returns table (job text, schedule text, active boolean) language plpgsql set search_path = pg_catalog as $$
declare r record; s move.side := move.must_be_frozen();
begin
  perform move.connect();
  for r in select * from extensions.dblink('peer', 'select job, schedule, command from move.jobs()') as x(job text, schedule text, command text) loop
    -- In one transaction, so the scheduler never sees the job switched on.
    execute 'select cron.alter_job(cron.schedule($1, $2, $3), active := false)' using r.job, r.schedule, move.here_text(r.command, p_key);
  end loop;
  perform extensions.dblink_disconnect('peer');
  return query select j.job, j.schedule, j.active from move.jobs() j order by j.job;
end $$;

-- One web request and its answer (extension http). Status 0: no answer at all.
create or replace function move.http(p_method text, p_url text, p_headers jsonb, p_body jsonb default null)
returns table (status integer, type text, body text, bytes integer) language plpgsql set search_path = pg_catalog as $$
declare v_in text;
begin
  select quote_ident(n.nspname) into v_in from pg_type t join pg_namespace n on n.oid = t.typnamespace where t.typname = 'http_request';
  if v_in is null then raise exception 'first: create extension http with schema extensions'; end if;
  execute format('select %s.http_set_curlopt(''CURLOPT_TIMEOUT'', ''45'')', v_in);
  return query execute format('select r.status::int, r.content_type::text, r.content::text, octet_length(r.content)
      from %1$s.http(row($1, $2, array(select row(h.key, h.value)::%1$s.http_header from jsonb_each_text($3) h), $4, $5)::%1$s.http_request) r', v_in)
    using p_method, p_url, p_headers, case when p_body is not null then 'application/json' end, p_body::text;
exception when others then
  return query select 0, null::text, sqlerrm, 0;
end $$;

-- The photo files that are missing here. A database cannot fetch a file, so
-- the edge function move-files does it (scripts/move/move-files/index.ts).
create or replace function move.copy_files(p_key text)
returns table (file text, result text) language plpgsql set search_path = pg_catalog as $$
#variable_conflict use_column
declare v_want jsonb; a record; s move.side := move.must_be_frozen();
begin
  perform move.connect();
  select jsonb_agg(jsonb_build_object('bucket', t.bucket, 'file', t.file)) into v_want from extensions.dblink('peer', 'select bucket, file, bytes from move.files()') as t(bucket text, file text, bytes bigint)
    where not exists (select 1 from move.files() h where h.bucket = t.bucket and h.file = t.file and h.bytes = t.bytes);
  perform extensions.dblink_disconnect('peer');
  if v_want is null then return query select '(all)'::text, 'here already'::text; return; end if;
  select * into a from move.http('POST', format('https://%s.supabase.co/functions/v1/move-files', s.ref), jsonb_build_object('apikey', p_key, 'Authorization', 'Bearer ' || p_key), jsonb_build_object('files', v_want));
  if a.status <> 200 then raise exception 'move-files answered %: %', a.status, left(a.body, 300); end if;
  return query select x->>'file', x->>'result' from jsonb_array_elements(a.body::jsonb->'files') x;
end $$;


-- ---------------------------------------------------------------------------
-- 7. IS IT THE SAME?
-- ---------------------------------------------------------------------------

-- Rows that point at nothing. The copy runs without foreign key checks.
create or replace function move.orphans()
returns table (what text, n bigint) language plpgsql stable set search_path = pg_catalog as $$
declare r record;
begin
  for r in select k.conname, k.conrelid::regclass as child, k.confrelid::regclass as parent,
             (select string_agg(format('c.%I is not null', a.attname), ' and ') from pg_attribute a where a.attrelid = k.conrelid and a.attnum = any (k.conkey)) as filled,
             (select string_agg(format('p.%I = c.%I', pa.attname, ca.attname), ' and ') from unnest(k.conkey, k.confkey) x(c, p)
                join pg_attribute ca on ca.attrelid = k.conrelid and ca.attnum = x.c join pg_attribute pa on pa.attrelid = k.confrelid and pa.attnum = x.p) as same
           from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_namespace ns on ns.oid = c.relnamespace
           where k.contype = 'f' and (ns.nspname = any (move.our_schemas()) or ns.nspname = 'auth') loop
    execute format('select count(*) from %s c where %s and not exists (select 1 from %s p where %s)', r.child, r.filled, r.parent, r.same) into n;
    if n > 0 then what := format('%s.%s', r.child, r.conname); return next; end if;
  end loop;
end $$;

-- A definition that may stay different, after a person looked at it: an
-- extension that a new project no longer has, a policy that Supabase added.
-- The name exactly as check() gives it, without "(only there)".
create or replace function move.accept(p_name text)
returns text[] language sql set search_path = pg_catalog as $$
  update move.side s set accepted = array(select distinct x from unnest(s.accepted || p_name) x order by x) returning s.accepted
$$;

-- Every line must be ok = true. go_live() asks for the last answer.
create or replace function move.check()
returns table (what text, ok boolean, detail text) language plpgsql set search_path = pg_catalog as $$
#variable_conflict use_column
declare s move.side := move.must_be_frozen(); v_peer jsonb; v_failed text[] := '{}'; v_bad text; v_n bigint; v_rows bigint;
begin
  perform move.connect();
  select x.s into v_peer from extensions.dblink('peer', 'select move.status()') as x(s jsonb);
  drop table if exists pg_temp.move_diff, pg_temp.move_ddl;
  create temp table move_diff on commit drop as select * from move.compare_tables();
  select count(*), sum(d.here_rows), string_agg(format('%s (%s here, %s there%s)', d.tbl, d.here_rows, d.there_rows, coalesce(': ' || d.note, '')), ', ') filter (where not d.same) into v_n, v_rows, v_bad from pg_temp.move_diff d;
  what := 'data'; ok := v_bad is null; detail := coalesce(v_bad, format('%s tables, %s rows', v_n, v_rows)); return next;
  if not ok then v_failed := v_failed || what; end if;

  select count(*), string_agg(coalesce(h.seq, t.seq), ', ') filter (where (h.last, h.called) is distinct from (t.last, t.called)) into v_n, v_bad
    from move.sequences() h full join extensions.dblink('peer', 'select seq, last, called from move.sequences()') as t(seq text, last bigint, called boolean) on t.seq = h.seq;
  what := 'sequences'; ok := v_bad is null; detail := coalesce(v_bad, v_n::text); return next;
  if not ok then v_failed := v_failed || what; end if;

  create temp table move_ddl on commit drop as
    select coalesce(h.name, t.name) as name, h.sql is not distinct from t.sql or (t.sql is null and h.name like 'extension %') as same, case when h.name is null then ' (only there)' when t.name is null then ' (only here)' else '' end as side
    from (select d.name, regexp_replace(replace(replace(d.sql, s.ref, '@'), s.peer_ref, '@'), 'eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|sb_publishable_[A-Za-z0-9_-]+', '#', 'g') as sql from move.ddl() d) h
    full join (select x.name, regexp_replace(replace(replace(x.sql, s.ref, '@'), s.peer_ref, '@'), 'eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|sb_publishable_[A-Za-z0-9_-]+', '#', 'g') as sql
               from extensions.dblink('peer', 'select name, sql from move.ddl()') as x(name text, sql text)) t on t.name = h.name;
  select count(*), left(string_agg(d.name || d.side, ', ' order by d.name) filter (where not d.same and d.name <> all (s.accepted)), 1500) into v_n, v_bad from pg_temp.move_ddl d;
  what := 'definitions'; ok := v_bad is null; detail := coalesce(v_bad, v_n || case when s.accepted <> '{}' then ', accepted: ' || array_to_string(s.accepted, ', ') else '' end); return next;
  if not ok then v_failed := v_failed || what; end if;

  select string_agg(format('%s (%s)', o.what, o.n), ', ') into v_bad from move.orphans() o;
  what := 'foreign keys'; ok := v_bad is null; detail := v_bad; return next;
  if not ok then v_failed := v_failed || what; end if;

  -- A function or a job that still calls the other project would keep it working behind our back.
  select string_agg(x.name, ', ') into v_bad from (
    select d.name from move.ddl() d where position(s.peer_ref in d.sql) > 0 union all select 'cron job ' || j.job from move.jobs() j where position(s.peer_ref in j.command) > 0) x;
  what := 'nothing here calls the other project'; ok := v_bad is null; detail := v_bad; return next;
  if not ok then v_failed := v_failed || what; end if;

  select string_agg(coalesce(t.job, h.job), ', ') into v_bad from move.jobs() h
    full join extensions.dblink('peer', 'select job, schedule from move.jobs()') as t(job text, schedule text) on t.job = h.job where h.schedule is distinct from t.schedule;
  what := 'cron jobs'; ok := v_bad is null; detail := coalesce(v_bad, (select count(*)::text from move.jobs())); return next;
  if not ok then v_failed := v_failed || what; end if;

  select string_agg(t.file, ', ') into v_bad from extensions.dblink('peer', 'select bucket, file, bytes from move.files()') as t(bucket text, file text, bytes bigint)
    where not exists (select 1 from move.files() h where h.bucket = t.bucket and h.file = t.file and h.bytes = t.bytes);
  what := 'photo files'; ok := v_bad is null; detail := coalesce('missing here: ' || v_bad, (select count(*)::text from move.files())); return next;
  if not ok then v_failed := v_failed || what; end if;

  perform extensions.dblink_disconnect('peer');
  insert into move.checks (ok, peer_frozen_at, failed) values (v_failed = '{}', (v_peer->>'frozen_at')::timestamptz, v_failed);
end $$;

-- Which rows differ, by primary key (at most 50). For a table that check() names.
create or replace function move.diff(p_table text)
returns table (key text, here text, there text) language plpgsql set search_path = pg_catalog as $$
declare v_cols text[];
begin
  perform move.connect();
  select p.watched into v_cols from move.plan() p where p.tbl = p_table;
  return query select coalesce(h.k, t.k), case when h.k is null then 'missing' when t.k is null then 'extra' else 'differs' end, case when t.k is null then 'missing' else 'there' end
    from move.row_hashes(p_table, v_cols) h
    full join extensions.dblink('peer', format('select k, h from move.row_hashes(%L, %L)', p_table, v_cols)) as t(k text, h text) on t.k = h.k
    where h.h is distinct from t.h order by 1 limit 50;
  perform extensions.dblink_disconnect('peer');
end $$;


-- Nobody but postgres (and move_reader, for the read functions) may call these.
revoke all on all functions in schema move from public;
revoke all on all tables in schema move from public;
select move.grant_reader();
