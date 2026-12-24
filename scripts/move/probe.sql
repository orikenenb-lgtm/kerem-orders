-- Does the new project ANSWER as it should? Real web requests to its own
-- address: the data API, signing in, every edge function, the way the site and
-- the cron jobs call them. A wrong key, a forgotten secret or a function that
-- turns signed-in people away shows here and not in the middle of the move.
--
-- On the new side, before it was ever live: it is closed and has no Rivhit
-- token, so nothing can be created and nothing can reach Rivhit.
--   1. this file (after move.sql; needs the extension http, which the copy brings)
--   2. select move.probe_user(true);      a test customer; his password is made here and never printed
--   3. select * from move.probe('<public key of this project>', '<public key of the old project>');
--      every line must be ok; `otherwise` says what a wrong answer means
--   4. select move.probe_user(false);     and he is gone again
--   5. select move.probe_order();         must begin with "ok"

drop table if exists move.probe_login;
create table move.probe_login (one boolean primary key default true check (one), id uuid not null, email text not null, password text not null, token text not null);
revoke all on move.probe_login from public;

create or replace function move.probe_user(p_on boolean)
returns text language plpgsql set search_path = pg_catalog as $$
declare v_id uuid; v_session uuid := gen_random_uuid(); v_pass text := encode(extensions.gen_random_bytes(18), 'hex'); v_bytes bytea := extensions.gen_random_bytes(12); s move.side := move.must_be_frozen();
begin
  -- Open for this transaction only. Everybody else still finds the side closed.
  update move.side set frozen = false;
  delete from auth.sessions x where x.user_id = (select l.id from move.probe_login l);
  delete from auth.users u where u.id = (select l.id from move.probe_login l);
  delete from move.probe_login;
  if p_on then
    v_id := gen_random_uuid();
    insert into move.probe_login (id, email, password, token)
      select v_id, format('move-probe-%s@example.invalid', left(v_id::text, 8)), v_pass, string_agg(substr('abcdefghijklmnopqrstuvwxyz234567', (get_byte(v_bytes, i) & 31) + 1, 1), '') from generate_series(0, 11) i;
    -- The empty texts matter: with a null in them the sign-in server fails.
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data,
                            confirmation_token, recovery_token, email_change_token_new, email_change)
      select '00000000-0000-0000-0000-000000000000', l.id, 'authenticated', 'authenticated', l.email, extensions.crypt(l.password, extensions.gen_salt('bf', 10)), now(), now(), now(),
             '{"provider": "email", "providers": ["email"]}', '{}', '', '', '', '' from move.probe_login l;
    insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
      select l.id::text, l.id, jsonb_build_object('sub', l.id, 'email', l.email, 'email_verified', true), 'email', now(), now() from move.probe_login l;
    -- A session that never went through the sign-in server, as the copied ones.
    insert into auth.sessions (id, user_id, created_at, updated_at, aal) values (v_session, v_id, now(), now(), 'aal1');
    insert into auth.mfa_amr_claims (session_id, created_at, updated_at, authentication_method, id) values (v_session, now(), now(), 'password', gen_random_uuid());
    insert into auth.refresh_tokens (instance_id, token, user_id, revoked, created_at, updated_at, session_id)
      select '00000000-0000-0000-0000-000000000000', l.token, v_id::text, false, now(), now(), v_session from move.probe_login l;
  end if;
  update move.side set frozen = true;
  return case when p_on then 'the test customer is there' else 'the test customer is gone' end;
end $$;

create or replace function move.probe(p_key text, p_old_key text default null)
returns table (what text, ok boolean, answer text, otherwise text) language plpgsql set search_path = pg_catalog as $$
#variable_conflict use_column
declare
  s move.side := move.must_be_frozen(); r record; a record; b record; l move.probe_login; v_head jsonb;
  v_url text; v_jwt text; v_cron_key text; v_cron text; v_photo text;
begin
  if move.has_token() then raise exception 'there is a Rivhit token here: a request could really send something'; end if;
  select * into l from move.probe_login;
  if l.id is null then raise exception 'first: select move.probe_user(true)'; end if;
  v_url := format('https://%s.supabase.co', s.ref);

  select * into a from move.http('POST', v_url || '/auth/v1/token?grant_type=password', jsonb_build_object('apikey', p_key), jsonb_build_object('email', l.email, 'password', l.password));
  what := 'signing in'; ok := a.status = 200 and a.body like '%"access_token"%';
  answer := case when ok then 'signed in' else format('%s %s', a.status, left(a.body, 160)) end;      -- never the token itself
  otherwise := 'the key, or the user tables'; return next;
  if ok then v_jwt := a.body::jsonb->>'access_token'; end if;
  select * into a from move.http('POST', v_url || '/auth/v1/token?grant_type=refresh_token', jsonb_build_object('apikey', p_key), jsonb_build_object('refresh_token', l.token));
  what := 'a copied session goes on'; ok := a.status = 200 and a.body like '%"access_token"%';
  answer := case when ok then 'renewed' else format('%s %s', a.status, left(a.body, 160)) end;
  otherwise := 'everybody would have to sign in again'; return next;

  -- The key that the cron functions carry may be another one than the site's.
  select substring(p.prosrc from 'eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|sb_publishable_[A-Za-z0-9_-]+') into v_cron_key from pg_proc p where p.oid = 'public.quotes_cron_tick(text)'::regprocedure;
  select public._get_inventory_cron_secret() into v_cron;
  select replace(replace(replace(replace(replace(p.picture_link, '%', '%25'), '&', '%26'), '+', '%2B'), '#', '%23'), ' ', '%20') into v_photo
    from public.products p where p.is_active and p.picture_link like 'https://api.rivhit.co.il/%' order by p.id limit 1;

  for r in select * from (values
    -- as whom, method, path, body, the status (0 = any) and a piece of the right answer, what a wrong one means
    ('the catalogue for guests', 'guest', 'POST', '/rest/v1/rpc/catalog_public', '{"lim": 1}'::jsonb, 200, '"id"', 'the data API does not know the functions yet: notify pgrst, ''reload schema'''),
    ('the whole list for guests in one call', 'guest', 'POST', '/rest/v1/rpc/catalog_public_snapshot', '{"p_prices": true}', 200, '"version"', 'the fast site falls back to many slow calls and says nothing. 404: notify pgrst, ''reload schema''; 42501: the grants of catalog_public_prices'),
    ('everything for a customer in one call', 'customer', 'POST', '/rest/v1/rpc/app_bootstrap', '{}', 200, '"price_overrides"', 'the same, for everybody who is signed in'),
    ('people are hidden from guests', 'guest', 'GET', '/rest/v1/profiles?select=id&limit=1', null, 0, '42501', 'GUESTS CAN READ TOO MUCH: compare the grants'),
    ('the rights of a customer', 'customer', 'POST', '/rest/v1/rpc/my_staff_access', '{}', 200, '"level"', 'the data API does not accept the sign-in tokens'),
    ('a product photo', 'guest', 'GET', '/functions/v1/rivhit-img?w=480&v=2&u=' || v_photo, null, 200, '', 'Rivhit refuses this project, or it is not the code of the old project'),
    ('sign-up without the captcha is refused', 'guest', 'POST', '/functions/v1/signup', '{"email": "move-probe@example.invalid", "password": "nobody-gets-in"}', 400, 'אימות האבטחה', 'TURNSTILE_SECRET is missing: robots could sign up'),
    ('quick sign-up without the captcha is refused', 'guest', 'POST', '/functions/v1/rivhit-express', '{"action": "lookup", "ident": "0500000000"}', 400, 'אימות האבטחה', 'the function'),
    ('sending an order', 'guest', 'POST', '/functions/v1/rivhit-push', '{}', 400, 'no Rivhit token', 'the function has no service key'),
    ('sync, for strangers', 'guest', 'POST', '/functions/v1/rivhit-sync', '{}', 401, 'unauthorized', 'the function has no service key'),
    ('sync, as the cron job', 'guest', 'POST', '/functions/v1/rivhit-sync', jsonb_build_object('key', public._get_sync_secret()), 400, 'no Rivhit token', 'sync_trigger_secret did not arrive'),
    ('watchdog, as the cron job', 'guest', 'POST', '/functions/v1/rivhit-audit', jsonb_build_object('key', public._get_sync_secret()), 400, 'no Rivhit token', 'sync_trigger_secret did not arrive'),
    ('photo directions, as the cron job', 'orient', 'POST', '/functions/v1/detect-orientation', '{"mode": "verify"}', 200, '"disabled":true', 'orient_run_token, or verify_jwt is on'),
    ('quotes, as the cron job', 'cron', 'POST', '/functions/v1/quotes', '{"action": "sync_list"}', 502, 'QUOTE_RIVHIT_ERROR', '401: the key in quotes_cron_tick() does not pass verify_jwt; 403: inventory_cron_secret'),
    ('quotes, for a customer', 'customer', 'POST', '/functions/v1/quotes', '{"action": "status"}', 403, 'QUOTE_FORBIDDEN', '401: verify_jwt turns signed-in people away'),
    ('stock count, as the cron job', 'cron', 'POST', '/functions/v1/inventory-sync', jsonb_build_object('action', 'sync_count', 'count_id', gen_random_uuid()), 0, 'INV_NO_TOKEN|INV_NOT_FOUND', '401: the key in inv_cron_sync() does not pass verify_jwt; 403: inventory_cron_secret'),
    ('stock count, for a customer', 'customer', 'POST', '/functions/v1/inventory-sync', '{"action": "status"}', 403, 'FORBIDDEN', '401: verify_jwt turns signed-in people away'),
    ('a new agent, by a customer', 'customer', 'POST', '/functions/v1/create-agent', '{}', 403, 'להנהלה בלבד', '401: verify_jwt turns signed-in people away'),
    ('a new agent, by a stranger', 'guest', 'POST', '/functions/v1/create-agent', '{}', 401, '', 'the function')
  ) v(what, who, method, path, body, status, piece, otherwise) loop
    v_head := case r.who
      when 'customer' then jsonb_build_object('apikey', p_key, 'Authorization', 'Bearer ' || coalesce(v_jwt, 'none'))
      when 'cron' then jsonb_build_object('Authorization', 'Bearer ' || v_cron_key, 'x-inventory-cron', v_cron)
      when 'orient' then jsonb_build_object('Authorization', 'Bearer ' || (select x.value from public.secret_store x where x.key = 'orient_run_token'))
      -- like supabase-js: the key as a bearer goes to the data API and not to the functions
      else jsonb_build_object('apikey', p_key) || case when r.path like '/rest/%' then jsonb_build_object('Authorization', 'Bearer ' || p_key) else '{}' end end;
    select * into a from move.http(r.method, v_url || r.path, v_head, r.body);
    what := r.what; ok := (r.status = 0 or a.status = r.status) and a.body ~ r.piece;
    answer := case when r.what = 'a product photo' then format('%s %s, %s bytes', a.status, a.type, a.bytes) else format('%s %s', a.status, left(a.body, 160)) end;
    if r.what = 'a product photo' then ok := ok and a.type like 'image/jpeg%' and a.bytes > 1000; end if;
    otherwise := r.otherwise;
    return next;
  end loop;

  -- What everybody may ask: is sign-up open, must an e-mail be confirmed, which providers.
  if p_old_key is not null then
    select * into a from move.http('GET', v_url || '/auth/v1/settings', jsonb_build_object('apikey', p_key));
    select * into b from move.http('GET', format('https://%s.supabase.co/auth/v1/settings', s.peer_ref), jsonb_build_object('apikey', p_old_key));
    what := 'the public sign-in settings are the same'; ok := a.status = 200 and b.status = 200 and a.body::jsonb = b.body::jsonb;
    answer := case when a.status <> 200 or b.status <> 200 then format('here %s, there %s', a.status, b.status) when not ok then (
      select string_agg(format('%s: here %s, there %s', k, a.body::jsonb->k, b.body::jsonb->k), '; ') from jsonb_object_keys(a.body::jsonb || b.body::jsonb) k where a.body::jsonb->k is distinct from b.body::jsonb->k) end;
    otherwise := 'dashboard, Authentication'; return next;
  end if;
end $$;

-- An order of a real customer through all rights, rules and triggers of the
-- database. All of it is undone at the end, so nothing stays and nobody sees it.
create or replace function move.probe_order()
returns text language plpgsql set search_path = pg_catalog as $$
declare
  s move.side := move.must_be_frozen(); p record; v_who uuid; v_order uuid := gen_random_uuid(); v_price numeric; v_total numeric; v_said text;
begin
  select f.id into v_who from public.profiles f where f.role = 'customer' order by f.id limit 1;
  select x.id, x.name, greatest(coalesce(x.display_qty, 1), 1) as pack into p from public.products x where x.is_active and x.price > 0 order by x.id limit 1;
  begin
    update move.side set frozen = false;
    perform set_config('request.jwt.claims', json_build_object('sub', v_who, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    insert into public.orders (id, user_id, total, note) values (v_order, v_who, 1000000, 'move.probe_order()');
    begin
      insert into public.order_items (order_id, product_id, product_name, unit_price, quantity) values (v_order, p.id, p.name, 0, p.pack);
      raise exception using errcode = 'MV000', message = 'NOT OK: a wrong price was accepted. Is enforce_order_rules on?';
    exception when raise_exception then v_said := sqlerrm;
    end;
    v_price := substring(v_said from 'expected ([0-9.]+)')::numeric;
    if v_price is null then raise exception 'refused for another reason: %', v_said; end if;
    insert into public.order_items (order_id, product_id, product_name, unit_price, quantity) values (v_order, p.id, p.name, v_price, p.pack);
    select o.total into v_total from public.orders o where o.id = v_order;
    raise exception using errcode = 'MV000', message = format('ok: refused with "%s", accepted with the right price, total %s', v_said, v_total);
  exception when others then
    v_said := case when sqlstate = 'MV000' then sqlerrm else 'NOT OK: ' || sqlerrm end;
  end;
  return v_said;
end $$;
revoke all on function move.probe_user(boolean), move.probe(text, text), move.probe_order() from public;
