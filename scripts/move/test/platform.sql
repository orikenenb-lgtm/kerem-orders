-- TEST ONLY. What a hosted Supabase project looks like from inside, as far as
-- the move touches it: `postgres` is NOT a superuser and does not own auth,
-- storage, vault or cron. Run by the bootstrap superuser (supabase_admin).
-- psql variable `is_old`. The new project differs where a newer project does:
-- one more column in auth.users, other default grants, no pgsodium.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create role postgres login createdb createrole replication bypassrls password 'postgres';
create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;
create role authenticator login noinherit password 'authenticator';
create role supabase_auth_admin login noinherit createrole;
create role supabase_storage_admin login noinherit createrole;
grant anon, authenticated, service_role to authenticator;
grant anon, authenticated, service_role to postgres with admin option;
alter database postgres owner to postgres;
-- Hosted: allowed by the supautils extension (supabase db dump relies on it).
grant set on parameter session_replication_role to postgres;
grant pg_monitor to postgres;

create schema extensions authorization postgres;
create extension pgcrypto with schema extensions;
create extension "uuid-ossp" with schema extensions;
create extension pg_stat_statements with schema extensions;
create extension dblink with schema extensions;      -- hosted: postgres may do this himself (supautils)
grant usage on schema extensions to public;
grant usage on schema public to anon, authenticated, service_role;
-- As measured on 2026-12-23: the new project gives anon MORE by default. Copied
-- without care, every table would be open for writing.
\if :is_old
alter default privileges for role postgres in schema public grant select, truncate, references, trigger on tables to anon;
\else
alter default privileges for role postgres in schema public grant all on tables to anon;
create schema supabase_migrations authorization postgres;      -- made by the SQL tool before we came
create table supabase_migrations.schema_migrations (version text primary key, statements text[], name text);
alter table supabase_migrations.schema_migrations owner to postgres;
insert into supabase_migrations.schema_migrations values ('20261223', '{select 1}', 'something');
\endif
alter default privileges for role postgres in schema public grant all on tables to authenticated, service_role;
alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;

-- ------------------------------------------------------------------- auth --
create schema auth authorization supabase_auth_admin;
grant usage on schema auth to anon, authenticated, service_role, postgres;
set role supabase_auth_admin;
create type auth.aal_level as enum ('aal1', 'aal2', 'aal3');
create table auth.users (
  instance_id uuid, id uuid not null primary key, aud varchar(255), role varchar(255), email varchar(255), encrypted_password varchar(255),
  email_confirmed_at timestamptz, invited_at timestamptz, confirmation_token varchar(255), confirmation_sent_at timestamptz,
  recovery_token varchar(255), recovery_sent_at timestamptz, email_change_token_new varchar(255), email_change varchar(255), email_change_sent_at timestamptz,
  last_sign_in_at timestamptz, raw_app_meta_data jsonb, raw_user_meta_data jsonb, is_super_admin boolean, created_at timestamptz, updated_at timestamptz,
  phone text default null, phone_confirmed_at timestamptz, phone_change text default '', phone_change_token varchar(255) default '', phone_change_sent_at timestamptz,
  confirmed_at timestamptz generated always as (least(email_confirmed_at, phone_confirmed_at)) stored,
  email_change_token_current varchar(255) default '', email_change_confirm_status smallint default 0 check (email_change_confirm_status between 0 and 2),
  banned_until timestamptz, reauthentication_token varchar(255) default '', reauthentication_sent_at timestamptz, is_sso_user boolean not null default false,
  deleted_at timestamptz, is_anonymous boolean not null default false);
create unique index users_email_partial_key on auth.users (email) where not is_sso_user;
create table auth.identities (
  provider_id text not null, user_id uuid not null references auth.users(id) on delete cascade, identity_data jsonb not null, provider text not null,
  last_sign_in_at timestamptz, created_at timestamptz, updated_at timestamptz, email text generated always as (lower(identity_data->>'email')) stored,
  id uuid not null default gen_random_uuid() primary key, unique (provider_id, provider));
create table auth.sessions (
  id uuid not null primary key, user_id uuid not null references auth.users(id) on delete cascade, created_at timestamptz, updated_at timestamptz,
  aal auth.aal_level, not_after timestamptz, refreshed_at timestamp, user_agent text, ip inet, refresh_token_hmac_key text, refresh_token_counter bigint);
create table auth.refresh_tokens (
  id bigserial primary key, instance_id uuid, token varchar(255) unique, user_id varchar(255), revoked boolean, created_at timestamptz, updated_at timestamptz,
  parent varchar(255), session_id uuid references auth.sessions(id) on delete cascade);
create table auth.mfa_amr_claims (session_id uuid not null references auth.sessions(id) on delete cascade, created_at timestamptz not null, updated_at timestamptz not null,
  authentication_method text not null, id uuid not null primary key, unique (session_id, authentication_method));
\if :is_old
\else
alter table auth.users add column added_by_a_newer_version text;
\endif
alter table auth.users enable row level security;
alter table auth.identities enable row level security;
alter table auth.sessions enable row level security;
alter table auth.refresh_tokens enable row level security;
create function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub'))::uuid $$;
create function auth.role() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role' $$;
grant all on all tables in schema auth to postgres;
grant all on all sequences in schema auth to postgres;
grant select on all tables in schema auth to postgres with grant option;
reset role;

-- ---------------------------------------------------------------- storage --
create schema storage authorization supabase_storage_admin;
grant usage on schema storage to anon, authenticated, service_role, postgres;
set role supabase_storage_admin;
create table storage.buckets (id text primary key, name text not null unique, owner uuid, created_at timestamptz default now(), updated_at timestamptz default now(),
  public boolean default false, avif_autodetection boolean default false, file_size_limit bigint, allowed_mime_types text[], owner_id text);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text, owner uuid,
  created_at timestamptz default now(), updated_at timestamptz default now(), last_accessed_at timestamptz default now(), metadata jsonb,
  path_tokens text[] generated always as (string_to_array(name, '/')) stored, version text, owner_id text, user_metadata jsonb, unique (bucket_id, name));
alter table storage.buckets enable row level security;
alter table storage.objects enable row level security;
grant all on all tables in schema storage to postgres, anon, authenticated, service_role;
reset role;
-- Hosted: supautils lets postgres make policies here without owning the table.
grant supabase_storage_admin to postgres;

-- ------------------------------------------------------------------ vault --
create schema vault;
grant usage on schema vault to postgres;
create table vault.secrets (id uuid primary key default gen_random_uuid(), name text unique, description text not null default '', secret text not null,
  key_id uuid, nonce bytea, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create view vault.decrypted_secrets as select id, name, description, secret, convert_from(decode(secret, 'base64'), 'UTF8') as decrypted_secret, key_id, nonce, created_at, updated_at from vault.secrets;
create function vault.create_secret(new_secret text, new_name text default null, new_description text default '', new_key_id uuid default null) returns uuid language sql security definer set search_path = '' as
  $$ insert into vault.secrets (secret, name, description) values (translate(encode(convert_to(new_secret, 'UTF8'), 'base64'), E'\n', ''), new_name, new_description) returning id $$;
create function vault.update_secret(secret_id uuid, new_secret text default null, new_name text default null, new_description text default null, new_key_id uuid default null) returns void language sql security definer set search_path = '' as
  $$ update vault.secrets s set secret = coalesce(translate(encode(convert_to(new_secret, 'UTF8'), 'base64'), E'\n', ''), s.secret), name = coalesce(new_name, s.name), description = coalesce(new_description, s.description), updated_at = now() where s.id = secret_id $$;
grant select, delete on vault.secrets, vault.decrypted_secrets to postgres;

-- ------------------------------------------------------------ cron and net --
create schema cron;
grant usage on schema cron to postgres;
create table cron.job (jobid bigserial primary key, schedule text not null, command text not null, nodename text default 'localhost', nodeport int default 5432,
  database text default 'postgres', username text default 'postgres', active boolean not null default true, jobname text, unique (jobname, username));
create table cron.job_run_details (jobid bigint, runid bigserial primary key, status text, start_time timestamptz, end_time timestamptz, command text);
create function cron.schedule(job_name text, schedule text, command text) returns bigint language sql security definer as
  $$ insert into cron.job as j (jobname, schedule, command) values ($1, $2, $3) on conflict (jobname, username) do update set schedule = excluded.schedule, command = excluded.command returning jobid $$;
create function cron.schedule(schedule text, command text) returns bigint language sql security definer as $$ insert into cron.job (schedule, command) values ($1, $2) returning jobid $$;
create function cron.unschedule(job_name text) returns boolean language sql security definer as $$ delete from cron.job where jobname = $1 returning true $$;
create function cron.alter_job(job_id bigint, schedule text default null, command text default null, database text default null, username text default null, active boolean default null) returns void language sql security definer as
  $$ update cron.job j set schedule = coalesce($2, j.schedule), command = coalesce($3, j.command), active = coalesce($6, j.active) where jobid = $1 $$;
revoke all on function cron.alter_job(bigint, text, text, text, text, boolean) from public;
grant execute on function cron.alter_job(bigint, text, text, text, text, boolean) to postgres;
grant select on cron.job, cron.job_run_details to postgres;      -- hosted: no direct writes
create schema net;
grant usage on schema net to postgres, anon, authenticated, service_role;
create unlogged table net.http_request_queue (id bigserial, url text);
create table net.calls (id bigserial, url text, body jsonb, headers jsonb);
create unlogged table net._http_response (id bigint, status_code integer, content_type text, headers jsonb, content text, timed_out boolean, error_msg text, created timestamptz not null default now());
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000)
  returns bigint language sql security definer as $$ insert into net.calls (url, body, headers) values (url, body, headers) returning id $$;
grant select on net.http_request_queue, net.calls, net._http_response to postgres;
-- The extension http. It answers from a list, and writes down what it was asked.
create type extensions.http_header as (field varchar, value varchar);
create type extensions.http_request as (method varchar, uri varchar, headers extensions.http_header[], content_type varchar, content varchar);
create type extensions.http_response as (status integer, content_type varchar, headers extensions.http_header[], content varchar);
create table extensions.http_answers (path text, body text default '%', head text default '%', status integer, type text default 'application/json', answer text);
create table extensions.http_calls (id bigserial, method text, uri text, head text, body text);
create function extensions.http_set_curlopt(varchar, varchar) returns boolean language sql as $$ select true $$;
create function extensions.http(request extensions.http_request) returns extensions.http_response language plpgsql security definer as $$
declare v extensions.http_response; v_head text := request.headers::text;
begin
  insert into extensions.http_calls (method, uri, head, body) values (request.method, request.uri, v_head, request.content);
  select a.status, a.type, null, a.answer into v from extensions.http_answers a where request.uri like a.path and coalesce(request.content, '') like a.body and coalesce(v_head, '') like a.head order by length(a.path || a.body || a.head) desc limit 1;
  if v.status is null then raise exception 'Failed to connect to %', request.uri; end if;
  return v;
end $$;
create function extensions.http_get(varchar) returns extensions.http_response language sql as $$ select extensions.http(row('GET', $1, null, null, null)::extensions.http_request) $$;
create function extensions.http_post(text, text, text) returns extensions.http_response language sql as $$ select (500, '', null, '')::extensions.http_response $$;
grant all on extensions.http_answers, extensions.http_calls to postgres;
grant usage on all sequences in schema extensions to postgres;

\if :is_old
create schema pgsodium;                                       -- stands for an extension that new projects no longer have
create extension intarray with schema pgsodium;
\endif

create publication supabase_realtime;
alter publication supabase_realtime owner to postgres;
