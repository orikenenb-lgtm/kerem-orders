-- The secret key of the captcha (Cloudflare Turnstile) from the vault of the
-- database, for the two edge functions that open accounts: signup and
-- rivhit-express.
--
-- Until now it lived only in the settings of the edge functions of one project.
-- Such a setting cannot be read back, so it could not move with the database.
-- In the vault it moves database to database, like the token of Rivhit, and
-- nobody has to see it. A setting TURNSTILE_SECRET still wins when there is one.
--
-- The secret itself is not in this file: vault name `turnstile_secret`.
-- Safe to run twice. Rollback: drop function if exists public._get_turnstile_secret();

create or replace function public._get_turnstile_secret()
returns text
language sql stable security definer
set search_path to 'public', 'vault'
as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'turnstile_secret' limit 1;
$$;
revoke all on function public._get_turnstile_secret() from public, anon, authenticated;
grant execute on function public._get_turnstile_secret() to service_role;
