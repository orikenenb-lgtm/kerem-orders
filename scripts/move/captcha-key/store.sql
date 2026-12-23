-- For scripts/move/captcha-key/index.ts, old project only, for one minute:
--   1. this file   2. call the function   3. drop function public._move_store_captcha_key(text);
create or replace function public._move_store_captcha_key(p_key text)
returns void
language plpgsql security definer
set search_path to 'public', 'vault'
as $$
declare v_id uuid;
begin
  if coalesce(length(p_key), 0) < 10 then raise exception 'this is not a key'; end if;
  select s.id into v_id from vault.secrets s where s.name = 'turnstile_secret';
  if v_id is null then
    perform vault.create_secret(p_key, 'turnstile_secret', 'Cloudflare Turnstile secret key, read by public._get_turnstile_secret()');
  else
    perform vault.update_secret(v_id, p_key);
  end if;
end $$;
revoke all on function public._move_store_captcha_key(text) from public, anon, authenticated;
grant execute on function public._move_store_captcha_key(text) to service_role;
