-- TEST ONLY. Tables of Supabase Auth that scripts/move/test/platform.sql does not have and a real project does: only what
-- supabase/2026-12-customer-link.sql looks at. customer-link.test.sql tests them where they are. As supabase_admin, on the throwaway server:
--   psql -h $MOVE_TEST_DIR -p $OLD_PORT -U supabase_admin -d postgres -X -q -v ON_ERROR_STOP=1 -f supabase/tests/auth-tables.sql
create table auth.one_time_tokens (user_id uuid not null references auth.users(id) on delete cascade, token_hash text not null, created_at timestamp not null default now());
create table auth.flow_state (id uuid primary key default gen_random_uuid(), user_id uuid, created_at timestamptz);
create table auth.mfa_factors (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade, created_at timestamptz not null default now());
create table auth.webauthn_credentials (like auth.mfa_factors including all);
create table auth.mfa_recovery_code_sets (like auth.mfa_factors including all);
create table auth.oauth_authorizations (like auth.mfa_factors including all);
create table auth.oauth_consents (id uuid primary key default gen_random_uuid(), user_id uuid not null, granted_at timestamptz not null default now());
do $$ declare t text; begin
  foreach t in array array['one_time_tokens', 'flow_state', 'mfa_factors', 'webauthn_credentials', 'mfa_recovery_code_sets', 'oauth_authorizations', 'oauth_consents'] loop
    execute format('alter table auth.%I enable row level security', t);
    execute format('grant all on auth.%I to postgres', t);
  end loop;
end $$;
