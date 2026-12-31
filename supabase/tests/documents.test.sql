-- Tests for supabase/2026-12-documents.sql, on any database that has the file and the schema of production. One block that always
-- ends with an error, so nothing of it stays: success is the error "ALL DOCUMENTS TESTS PASSED (taken back)".
do $test$
declare
  boss uuid; other uuid; cust integer; a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); f uuid := gen_random_uuid(); t uuid := gen_random_uuid(); t2 uuid := gen_random_uuid();
  j jsonb; n integer := 0; v text; line jsonb := '[{"item_id":0,"description":"test","quantity":1,"price_nis":7.13}]';
begin
  select id into boss from public.profiles where role = 'manager' limit 1;
  select id into other from public.profiles where role <> 'manager' limit 1;
  select rivhit_id into cust from public.customers where rivhit_id is not null order by rivhit_id limit 1;
  update public.document_settings set writes_enabled = true, allowed_customer_ids = null;

  -- who may
  if public.documents_can(boss) is not true or public.documents_can(other) is not false or public.documents_can(null) is not false then raise exception 'FAIL: who may'; end if; n := n + 1;
  begin perform public.documents_add(jsonb_build_object('id', a, 'kind', 'invoice', 'customer_id', cust, 'lines', line, 'total_nis', 7.13), other); raise exception 'FAIL: a customer issued'; exception when insufficient_privilege then n := n + 1; end;
  if has_function_privilege('authenticated', 'public.documents_add(jsonb, uuid, boolean)', 'execute') or has_function_privilege('anon', 'public.documents_list(text, integer, integer)', 'execute')
    or has_table_privilege('authenticated', 'public.documents', 'select') or has_table_privilege('service_role', 'public.documents', 'update') or not has_function_privilege('service_role', 'public.documents_claim(uuid, uuid, uuid)', 'execute')
    or not has_function_privilege('authenticated', 'public.documents_list(text, integer, integer)', 'execute') then raise exception 'FAIL: rights'; end if; n := n + 1;

  -- one press is one row; the same thing again is asked about
  j := public.documents_add(jsonb_build_object('id', a, 'kind', 'invoice', 'customer_id', cust, 'lines', line, 'total_nis', 7.13), boss);
  if j->>'kind' <> 'new' or j->>'doc_kind' <> 'invoice' or j->>'status' <> 'approved' then raise exception 'FAIL: added %', j; end if; n := n + 1;
  j := public.documents_add(jsonb_build_object('id', a, 'kind', 'invoice', 'customer_id', cust, 'lines', line, 'total_nis', 7.13), boss);
  if (select count(*) from public.documents) <> 1 then raise exception 'FAIL: twice'; end if; n := n + 1;
  begin perform public.documents_add(jsonb_build_object('id', b, 'kind', 'invoice', 'customer_id', cust, 'lines', line, 'total_nis', 7.13), boss); raise exception 'FAIL: similar';
  exception when raise_exception then if sqlerrm not like 'DOCUMENT_SIMILAR:%' then raise; end if; n := n + 1; end;
  perform public.documents_add(jsonb_build_object('id', b, 'kind', 'invoice', 'customer_id', cust, 'lines', line, 'total_nis', 7.13), boss, true); n := n + 1;
  begin perform public.documents_add(jsonb_build_object('id', gen_random_uuid(), 'kind', 'invoice', 'customer_id', 99999998, 'lines', line, 'total_nis', 7.13), boss); raise exception 'FAIL: nobody';
  exception when raise_exception then if sqlerrm <> 'DOCUMENT_NO_CUSTOMER' then raise; end if; n := n + 1; end;

  -- the claim, the proof, the number
  if (select count(*) from public.documents_due()) <> 2 then raise exception 'FAIL: due'; end if; n := n + 1;
  if public.documents_claim(a, t)->>'status' <> 'sending' or public.documents_claim(a, t2) is not null then raise exception 'FAIL: claim'; end if; n := n + 1;
  if public.documents_engine_update(a, t2, '{"last_error":"x"}', 'x', '{}') then raise exception 'FAIL: a stranger wrote'; end if; n := n + 1;
  begin perform public.documents_engine_update(a, t, jsonb_build_object('new_started_at', now()), 'x', '{}'); raise exception 'FAIL: no proof';
  exception when raise_exception then if sqlerrm not like 'DOCUMENT_BAD_INPUT%' then raise; end if; n := n + 1; end;
  if not public.documents_engine_update(a, t, jsonb_build_object('request_ref', gen_random_uuid(), 'order_marker', 'KT-TEST', 'new_payload', '{"a":1}'::jsonb, 'expected', '{"a":1}'::jsonb, 'new_started_at', now()), 'new_started', '{}') then raise exception 'FAIL: proof'; end if;
  begin perform public.documents_engine_update(a, t, '{"status":"failed"}', 'x', '{}'); raise exception 'FAIL: failed with a proof'; exception when check_violation then n := n + 1; end;
  perform public.documents_engine_update(a, t, '{"new_number":4999991,"status":"created","link":"https://x"}', 'new_created', '{}');
  begin perform public.documents_engine_update(a, t, '{"new_number":4999992}', 'x', '{}'); raise exception 'FAIL: number changed';
  exception when raise_exception then if sqlerrm not like 'DOCUMENT_BAD_INPUT%' then raise; end if; n := n + 1; end;
  if not public.documents_finish(a, t) or public.documents_finish(a, t) then raise exception 'FAIL: finish'; end if; n := n + 1;

  -- a correction: once for each invoice, and the list knows it before the next reading of Rivhit
  perform public.documents_add(jsonb_build_object('id', f, 'kind', 'fix', 'customer_id', cust, 'source_number', 4999991, 'lines', line, 'total_nis', 5, 'base_snapshot', '{"document_total":7.13}'::jsonb, 'base_hash', 'h'), boss);
  begin perform public.documents_add(jsonb_build_object('id', gen_random_uuid(), 'kind', 'cancel', 'customer_id', cust, 'source_number', 4999991, 'total_nis', -7.13, 'base_snapshot', '{}'::jsonb, 'base_hash', 'h'), boss); raise exception 'FAIL: corrected twice';
  exception when raise_exception then if sqlerrm not like 'DOCUMENT_TWICE:%' then raise; end if; n := n + 1; end;
  if public.documents_claim(f, t)->>'kind' <> 'correction' then raise exception 'FAIL: fix'; end if;
  perform public.documents_engine_update(f, t, jsonb_build_object('status', 'needs_attention', 'last_error', 'CANCEL_FAILED', 'request_ref', gen_random_uuid(), 'order_marker', 'KT-T2', 'new_payload', '{}'::jsonb, 'expected', '{}'::jsonb,
    'new_started_at', now(), 'new_number', 4999993, 'claim_token', null), 'stopped', '{}');
  if public.documents_by_hand(f, 'again', boss)->>'status' <> 'created' then raise exception 'FAIL: again'; end if; n := n + 1;
  perform public.documents_claim(f, t); perform public.documents_engine_update(f, t, '{"cancel_number":4999994}', null, '{}'); perform public.documents_finish(f, t);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', boss)::text, true);
  j := public.documents_list('499999', null, 200);
  j := public.documents_list('4999991', null, 10);
  if j->'rows'->0->>'cancelled' <> 'true' or j->'rows'->0->>'replaced_by' <> '4999993' or jsonb_array_length(j->'rows') <> 1 or jsonb_array_length(j->'waiting') <> 1 then raise exception 'FAIL: list %', j; end if; n := n + 1;
  if public.documents_list('4999994', 3, 10)->'rows'->0->>'amount' <> '7.13' then raise exception 'FAIL: the credit note of a correction'; end if; n := n + 1;
  if public.document_get(f)->>'new_number' <> '4999993' or public.document_get(f) ? 'base_snapshot' then raise exception 'FAIL: get'; end if; n := n + 1;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', other)::text, true);
  begin perform public.documents_list(); raise exception 'FAIL: a customer reads'; exception when insufficient_privilege then n := n + 1; end;
  raise exception 'ALL DOCUMENTS TESTS PASSED (taken back): %', n;
end $test$;
