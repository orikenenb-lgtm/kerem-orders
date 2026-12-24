-- TEST ONLY. What the data API, the sign-in server and the edge functions of a
-- healthy new project answer, for the stand-in of the extension http
-- (platform.sql). % = anything. The secrets are read here, so they must have
-- arrived; an answer comes only when the request carries the right one.
insert into extensions.http_answers (path, body, head, status, answer)
select v.path, coalesce(v.body, '%'), coalesce(v.head, '%'), v.status, v.answer from (values
  ('%/auth/v1/token%', '%"password"%', null, 200, '{"access_token": "JWT-OF-THE-CUSTOMER"}'),
  ('%/auth/v1/token%', '%"refresh_token": "' || (select l.token from move.probe_login l) || '"%', null, 200, '{"access_token": "JWT-NUMBER-TWO"}'),
  ('%/auth/v1/settings', null, null, 200, '{"disable_signup": false}'),
  ('%/rpc/catalog_public', null, null, 200, '[{"id": 1}]'),
  ('%/rpc/catalog_public_snapshot', null, null, 200, '{"version": "x"}'),
  ('%/v1/profiles%', null, null, 401, '{"code": "42501"}'),
  ('%/rpc/my_staff_access', null, '%JWT-OF-THE-CUSTOMER%', 200, '{"level": null}'),
  ('%/rpc/app_bootstrap', null, '%JWT-OF-THE-CUSTOMER%', 200, '{"price_overrides": []}'),
  ('%/v1/move-files', null, null, 200, '{"files": []}'),
  ('%/v1/signup', null, null, 400, 'אימות האבטחה נכשל, נסו שוב.'),
  ('%/rivhit-express', null, null, 400, 'אימות האבטחה לא עבר. נסו שוב.'),
  ('%/rivhit-push', null, null, 400, 'no Rivhit token'),
  ('%/rivhit-sync', null, null, 401, 'unauthorized'),
  ('%/rivhit-sync', '%"' || public._get_sync_secret() || '"%', null, 400, 'no Rivhit token in vault'),
  ('%/rivhit-audit', '%"' || public._get_sync_secret() || '"%', null, 400, 'no Rivhit token in vault'),
  ('%/detect-orientation', null, '%Bearer ' || (select value from public.secret_store where key = 'orient_run_token') || '%', 200, '{"mode":"verify","disabled":true}'),
  ('%/quotes', null, '%' || public._get_inventory_cron_secret() || '%', 502, 'QUOTE_RIVHIT_ERROR'),
  ('%/quotes', null, '%JWT-OF-THE-CUSTOMER%', 403, 'QUOTE_FORBIDDEN'),
  ('%/inventory-sync', null, '%' || public._get_inventory_cron_secret() || '%', 500, 'INV_NO_TOKEN'),
  ('%/inventory-sync', null, '%JWT-OF-THE-CUSTOMER%', 403, 'FORBIDDEN'),
  ('%/create-agent', null, null, 401, 'x'),
  ('%/create-agent', null, '%JWT-OF-THE-CUSTOMER%', 403, 'להנהלה בלבד')) v(path, body, head, status, answer);
insert into extensions.http_answers (path, status, type, answer) values ('%/rivhit-img?w=480&v=2&u=https://api.rivhit.co.il/%', 200, 'image/jpeg', repeat('x', 5000));
