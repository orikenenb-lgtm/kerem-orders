-- Tests for supabase/2026-12-rivhit-down.sql, on any database that has the file and the schema of production. One block that always
-- ends with an error, so nothing of it stays: success is the error "ALL RIVHIT-DOWN TESTS PASSED (taken back)".
do $test$
declare
  boss uuid; other uuid; p public.products%rowtype; r uuid; r2 uuid; d uuid := gen_random_uuid(); cust integer; j jsonb; n integer := 0; before integer; t integer; c integer;
begin
  select id into boss from public.profiles where role = 'manager' limit 1;
  select id into other from public.profiles where role <> 'manager' limit 1;
  select rivhit_id into cust from public.customers where rivhit_id is not null order by rivhit_id limit 1;
  select x.* into p from public.products x where x.is_active and x.rivhit_id is not null and x.price > 1 and coalesce(x.sku, '') <> '' and not public.is_finished_group(x.group_id, x.category)
    and not exists (select 1 from public.product_edit_requests q where q.product_id = x.id and q.status in ('pending', 'in_progress', 'unknown')) order by x.id limit 1;

  -- who may
  if has_table_privilege('authenticated', 'public.rivhit_copies', 'select') or has_table_privilege('anon', 'public.rivhit_copies', 'select') or not has_table_privilege('service_role', 'public.rivhit_copies', 'select')
    or has_function_privilege('authenticated', 'public.rivhit_copy_keep(integer, integer, jsonb, text)', 'execute') or has_function_privilege('authenticated', 'public.rivhit_copies_wait(integer)', 'execute')
    or has_function_privilege('authenticated', 'public.inv_edits_due()', 'execute') or has_function_privilege('authenticated', 'public.inv_cron_edits()', 'execute') or has_function_privilege('authenticated', 'public.inv_cron_sync()', 'execute')
    or has_function_privilege('anon', 'public.document_paper(uuid)', 'execute') or not has_function_privilege('authenticated', 'public.document_paper(uuid)', 'execute')
    or not has_function_privilege('authenticated', 'public.inv_request_item_edit_v2(uuid, text, text, text, numeric, text)', 'execute') or has_function_privilege('anon', 'public.rivhit_state()', 'execute')
    then raise exception 'FAIL: rights'; end if; n := n + 1;

  -- the copies: each document once, one that failed waits, one that was cancelled since is read again
  select w.doc_type, w.doc_number into t, c from public.rivhit_copies_wait(1) w;
  if t is null then raise exception 'FAIL: nothing to copy'; end if;
  perform public.rivhit_copy_keep(t, c, '{"items":[]}', null);
  if exists (select 1 from public.rivhit_copies_wait(500) w where (w.doc_type, w.doc_number) = (t, c)) then raise exception 'FAIL: copied twice'; end if; n := n + 1;
  update public.collect_docs set is_cancelled = not is_cancelled where doc_type = t and doc_number = c;
  if not exists (select 1 from public.rivhit_copies_wait(500) w where (w.doc_type, w.doc_number) = (t, c)) then raise exception 'FAIL: an old copy stays'; end if; n := n + 1;
  perform public.rivhit_copy_keep(t, c, null, 'HTTP:500');
  if (select details is null or tries <> 1 from public.rivhit_copies where (doc_type, doc_number) = (t, c)) or exists (select 1 from public.rivhit_copies_wait(500) w where (w.doc_type, w.doc_number) = (t, c))
    then raise exception 'FAIL: a failure loses the copy, or is asked again at once'; end if; n := n + 1;

  -- a change of an item that waits: the next one joins it, and closing it brings back what was
  perform set_config('request.jwt.claims', jsonb_build_object('sub', boss)::text, true);
  before := (public.rivhit_state()->>'things')::integer;
  r := public.inv_request_item_edit_v2(p.id, null, null, null, p.price + 1, null);
  begin perform public.inv_request_item_edit_v2(p.id, null, null, null, p.price + 2, null); raise exception 'FAIL: a second one beside one on its way';
  exception when raise_exception then if sqlerrm not like 'INV_EDIT_PENDING:%' then raise; end if; n := n + 1; end;
  if exists (select 1 from public.inv_edits_due() x where x = r) then raise exception 'FAIL: taken from under the person who sends it'; end if; n := n + 1;
  -- what inventory-sync does when Rivhit does not answer
  update public.product_edit_requests set retry_at = now(), local_at = now(), attempts = 1 where id = r;
  update public.products set price = p.price + 1 where id = p.id;
  if not exists (select 1 from public.inv_edits_due() x where x = r) then raise exception 'FAIL: not due'; end if; n := n + 1;
  if (public.rivhit_state()->>'things')::integer <> before + 1 or (public.rivhit_state()->>'waiting')::integer > before then raise exception 'FAIL: not counted'; end if; n := n + 1;
  r2 := public.inv_request_item_edit_v2(p.id, null, null, null, p.price + 2, null);
  if r2 <> r or (select new_price <> p.price + 2 or old_price <> p.price from public.product_edit_requests where id = r) then raise exception 'FAIL: joined'; end if; n := n + 1;
  if (select price <> p.price + 2 or name <> p.name or sku is distinct from p.sku from public.products where id = p.id) then raise exception 'FAIL: the site does not show the second one'; end if; n := n + 1;
  perform public.inv_close_item_edit(r, 'test');
  if (select (x.price, x.name, x.barcode, x.sku, x.description, x.group_id, x.is_active) is distinct from (p.price, p.name, p.barcode, p.sku, p.description, p.group_id, p.is_active) from public.products x where x.id = p.id)
    then raise exception 'FAIL: closing it left something'; end if; n := n + 1;
  if exists (select 1 from public.inv_edits_due() x where x = r) then raise exception 'FAIL: closed and still due'; end if; n := n + 1;

  -- "ran out" on such a day
  insert into public.product_edit_requests (product_id, rivhit_id, old_name, new_name, old_barcode, new_barcode, old_sku, new_sku, old_price, new_price, old_group_id, new_group_id, old_category, new_category, requested_by, retry_at, local_at)
    values (p.id, p.rivhit_id, p.name, p.name, p.barcode, p.barcode, p.sku, p.sku, p.price, p.price, p.group_id, 999, p.category, 'ניגמרים', boss, now(), now()) returning id into r;
  if not exists (select 1 from jsonb_path_query(public.finished_products(), 'strict $.**.waits') w where w = 'true'::jsonb) then raise exception 'FAIL: the list does not say that it waits'; end if; n := n + 1;
  begin perform public.inv_request_item_edit_v2(p.id, null, null, null, p.price + 2, null); raise exception 'FAIL: a price joined to a move';
  exception when raise_exception then if sqlerrm not like 'INV_EDIT_PENDING:%' then raise; end if; n := n + 1; end;
  update public.products set group_id = 999, category = 'ניגמרים', is_active = false where id = p.id;
  perform public.inv_close_item_edit(r, 'test');
  if (select (x.group_id, x.category, x.is_active) is distinct from (p.group_id, p.category, p.is_active) from public.products x where x.id = p.id) then raise exception 'FAIL: closing a move'; end if; n := n + 1;

  -- the paper of a document that Rivhit does not have yet
  update public.document_settings set writes_enabled = true, allowed_customer_ids = null;
  perform public.documents_add(jsonb_build_object('id', d, 'kind', 'invoice', 'customer_id', cust, 'lines', '[{"item_id":0,"description":"test","quantity":1,"price_nis":7.13}]'::jsonb, 'total_nis', 7.13), boss, true);
  j := public.document_paper(d);
  if j->'lines'->0->>'description' <> 'test' or j->>'status' <> 'approved' or j ? 'base_snapshot' or public.document_paper(gen_random_uuid()) is not null then raise exception 'FAIL: paper %', j; end if; n := n + 1;
  if (public.rivhit_state()->>'things')::integer <> before + 1 then raise exception 'FAIL: an invoice is not counted'; end if; n := n + 1;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', other)::text, true);
  begin perform public.document_paper(d); raise exception 'FAIL: a customer reads'; exception when insufficient_privilege then n := n + 1; end;

  -- the counts: a line without an answer is looked at again
  if pg_get_functiondef('public.inv_cron_sync()'::regprocedure) not like '%l.attempts < 5%' or pg_get_functiondef('public.inv_cron_edits()'::regprocedure) not like '%run_edits%'
    or pg_get_functiondef('public.collect_cron_tick(text)'::regprocedure) not like '%rivhit_copies_wait(1)%' then raise exception 'FAIL: the jobs'; end if; n := n + 1;
  raise exception 'ALL RIVHIT-DOWN TESTS PASSED (taken back): %', n;
end $test$;
