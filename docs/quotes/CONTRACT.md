# Price quotes for workers (הצעות מחיר): the contract between teams

Branch `feat/quotes`. This file fixes names, shapes and safety rules. Every team
follows it; change it only through the orchestrator.

## Goal

Workers open `/admin/quotes/` on a phone, search Rivhit's price quotes (recent and
old), pick them (tap or barcode scan), correct quantities on the spot, and submit.
A manager approves; the server writes to Rivhit. Workers can also draft a new quote.

## Verified Rivhit facts (live, read-only, 2026-12-22)

- Base `https://api.rivhit.co.il/online/RivhitOnlineAPI.svc/<Method>`, POST JSON with
  `api_token`. Success is `error_code === 0`; answers are `{error_code, client_message, data}`.
  Limits: 200 calls/min, 64 KB per request.
- **Quote = document type 6.** 3,600 since 2025-01-01, numbers 4142–7741, no duplicates.
  Only 8 closed and 2 cancelled, so `is_closed` does NOT tell whether a quote was invoiced.
- **There is NO update call.** Only New, Cancel, Close, Reopen, Details, List, Last.
  A correction = a new quote + cancelling the old one.
- `Document.List` request: `{from_document_type, to_document_type, from_customer_id,
  to_customer_id, from_date, to_date ('DD/MM/YYYY'), from_document_number,
  to_document_number, from_creation_date, to_creation_date}`. A plain `document_type` is IGNORED:
  always use from/to. Rows: `document_type, document_number (int), document_date
  'DD/MM/YYYY', document_time, amount, customer_id, agent_id, is_cancelled, is_closed,
  customer_name, order, sort_code, total_vat, phone, comments, currency, creation_date`.
- `Document.Details {document_type, document_number}` → `data`: `items[], agent_id, comments,
  order, reference, sort_code, customer_id, customer_name, customer_address, customer_city,
  customer_phone, customer_id_number, document_date, document_due_date, documnet_time (sic),
  document_number '06/007741' (string with a type prefix), document_type 'הצעת מחיר',
  document_total, total_without_vat, total_vat, discount_amount, discount_percent,
  price_include_vat, currency_id, vat_percent, is_cancelled, is_closed, project_id, language`.
  Item: `{line, item_id, catalog_number, description, quantity, bruto_price_nis, price_nis,
  discount, total_line, storage_id, mtc_code, price_mtc, is_closed}`.
- Shape of the real data (40 newest quotes, 1,916 lines): up to 163 lines; quantity and
  price math exact to the agora; `sum(total_line) = document_total`; prices ≤ 2 decimals;
  price_include_vat always true; currency NIS; storage 1; no document-level discount; **the
  same item_id can appear on several lines** (5 cases) so everything is keyed by LINE, never by
  item; **free-text lines exist** (`item_id 0`, empty catalog_number, price 0, quantity
  0 or 1); `discount` is derived from bruto vs price and may be NEGATIVE.
- `Document.New` request (used fields): `document_type, customer_id, last_name, agent_id,
  sort_code, comments, order, price_include_vat, due_date, items[{item_id, catalog_number,
  quantity, bruto_price_nis, price_nis, storage_id, description}], check_only,
  request_reference, prevent_duplicates, send_mail, create_customer, create_items,
  no_update_inventory`. A repeated `request_reference` with `prevent_duplicates:true`
  answers `-107` and creates nothing.
- `Document.Cancel` request: `{document_type, document_number, comments, request_reference}` →
  `{status, cancel_document_type, cancel_document_number}`.
- NOT yet verified live (the orchestrator does it on test customer 367, never the teams):
  that check_only creates nothing, that a copied quote keeps prices/discounts/free-text lines,
  that cancelling works, and that a quote never moves stock.

## Safety rules (binding)

- **S1** Nothing is sent unless `quote_settings.writes_enabled` is true AND the quote's customer
  is in `allowed_customer_ids` (null = everyone). Checked in the engine right before EACH write
  (New and Cancel). Ships as `false` and `{367}`.
- **S2** Every write is preceded by a stored full snapshot of the source quote.
- **S3** The source must be unchanged: right before New, Details is re-read and its hash must equal
  `base_hash`; re-checked again right before Cancel. Changed / closed / cancelled → stop.
- **S4** Order: check_only → New → read back and compare → Cancel the old → read back. The old
  quote is NEVER cancelled before the new one was read back and matched exactly.
- **S5** Comparison covers customer_id, agent_id, sort_code, price_include_vat, comments, every line
  in order (item_id, quantity, price_nis, bruto_price_nis, description, storage_id, total_line)
  and document_total, to the agora. Any difference → `needs_attention`; both documents stay.
- **S6** One `request_ref` per send, saved BEFORE the call, never regenerated while a document may
  exist. Timeout/network → `unknown` path: look for the document by its `order` marker before
  anything is resent, and a resend uses the SAME ref.
- **S7** Prices are never taken from the client for existing lines (always from the snapshot),
  except an explicit price change by a user with `prices`. `send_mail:false`, `create_customer:false`,
  `create_items:false`, `no_update_inventory:true` always.
- **S8** The token, JWTs and cron secret are never logged or returned.
- **S9** Every state change writes a `quote_events` row (who, when, what, before/after).

## Access

Separate from stock-count levels (`staff_level` is untouched). Manager tiers
(`staff_level() in owner, manager_full, manager`) have everything except `settings`, which is
owner only. Others need a `quote_access` row.

`quotes_can(p_action)`:

| action | worker | approver | manager tiers | owner |
|---|---|---|---|---|
| `view` see quotes | ✓ | ✓ | ✓ | ✓ |
| `pick` marks, notes, pick status | ✓ | ✓ | ✓ | ✓ |
| `correct` draft / submit corrections and new quotes | ✓ | ✓ | ✓ | ✓ |
| `approve` approve, reject, send, resolve | | ✓ | ✓ | ✓ |
| `prices` change prices | | ✓ | ✓ | ✓ |
| `stop` turn sending OFF | | ✓ | ✓ | ✓ |
| `settings` turn sending ON, allowed customers, approval_required, access | | | | ✓ |

`my_quote_access()` → jsonb `{level, view, pick, correct, approve, prices, stop, settings}`.
`quotes_set_access(p_user_id uuid, p_level text)` owner only, `worker|approver|none`.
`quotes_access_list()` owner only → `(user_id, level)`.
`quote_can_for(p_uid uuid, p_action text)` service_role only, for the edge function.

## Database: `supabase/2026-12-quotes.sql` (additive, idempotent, rollback in header)

RLS on everywhere, `revoke all from anon, authenticated`, SELECT for `quotes_can('view')`, no
direct writes; RPCs are SECURITY DEFINER with `set search_path to 'public'` and
`revoke execute from public, anon`. Policies wrap calls in `(select …)`.

- **quote_settings** (id=1): `writes_enabled bool default false`, `approval_required bool default true`,
  `allowed_customer_ids int[] default '{367}'`, `updated_at, updated_by`.
- **quote_access**: `user_id pk → auth.users on delete cascade, level check(worker, approver), granted_by, granted_at`.
- **quotes** (cache + our own state): `number int pk, customer_id int, customer_name text, phone text,
  doc_date date, doc_time text, amount numeric(12,2), agent_id int, sort_code int, comments text,
  order_ref text, is_closed bool, is_cancelled bool, list_synced_at timestamptz, details jsonb,
  details_hash text, details_at timestamptz, line_count int, pick_status text default 'new'
  check(new, picking, picked, packed, delivered), note text, lock_user uuid, lock_name text,
  lock_until timestamptz, replaced_by int, replaces int, version int default 1`.
  Index on doc_date desc and on customer_id.
- **quote_line_marks**: `quote_number int, line int, item_id int, state text check(picked, partial, missing),
  picked_qty numeric, note text, marked_by uuid, marked_name text, marked_at, version int;
  pk(quote_number, line)`.
- **quote_corrections**: `id uuid pk, kind text check(correction, new), source_number int null,
  customer_id int not null, customer_name text, base_hash text, base_snapshot jsonb, lines jsonb not null,
  comments text, reason text, status text default 'draft', request_ref uuid, order_marker text unique,
  cancel_ref uuid, new_number int, claim_token uuid, claimed_at timestamptz, attempts int default 0,
  last_error text, expected jsonb, new_snapshot jsonb, created_by, created_name, created_at,
  submitted_at, approved_by, approved_name, approved_at, finished_at, version int default 1`.
  Status: `draft, submitted, approved, sending, created, done, needs_attention, unknown, failed, rejected, cancelled`.
  Unique index: one open correction per source (`status not in (done, rejected, cancelled, failed)`).
  `lines` element: `{src_line:int|null, item_id:int, quantity:number, price_nis:number|null, description?:string}`.
  `src_line` set → an existing line (only quantity, and price when allowed, may differ);
  null → an added item, and `item_id` must be a known product. A source line that is absent = removed.
  `price_nis` null = keep the snapshot price / the catalogue price for added items.
- **quote_events**: `id identity, at, actor uuid, actor_name, quote_number int, correction_id uuid, kind text, detail jsonb`.
- **quote_alerts**: `id identity, at, quote_number int, correction_id uuid, kind text, message text, detail jsonb,
  resolved_at, resolved_by`; unique open alert per (correction_id, kind).

### RPCs (raise `QUOTE_*` codes; the UI translates)

- `quotes_search(p_q text, p_from date, p_to date, p_filter text, p_limit int default 50, p_offset int default 0)` →
  setof quote rows (no details). q matches number exactly/prefix, customer_name, phone, comments. Filter:
  `open` (not cancelled, not replaced), `all`, `picking`, `picked`, `cancelled`. Newest first. Limit ≤ 100.
- `quote_get(p_number int)` → jsonb `{quote, marks[], correction (open one), corrections_history[], alerts[], settings:{writes_enabled, approval_required}}`.
- `quote_mark_line(p_number int, p_line int, p_state text|null, p_picked_qty numeric, p_note text, p_expected_version int)`
  null state clears. `picked` → full quantity. `partial` needs 0 ≤ qty < line quantity. Conflict: `QUOTE_CONFLICT:<version>`.
  First mark moves pick_status new→picking.
- `quote_set_pick_status(p_number, p_status, p_expected_version)`, `quote_set_note(p_number, p_note, p_expected_version)`.
- `quote_lock(p_number)` → `{ok, lock_name, lock_until}`; 3 minutes, renewed by the UI every minute; another
  person's live lock → ok:false. `quote_unlock(p_number)`. `quote_save_correction` requires no foreign live lock.
- `quote_save_correction(p_id uuid|null, p_kind, p_source_number, p_customer_id, p_lines jsonb, p_comments, p_reason, p_expected_version)`
  → `{id, version}`. Draft only (or an approver editing a `submitted` one). For `correction`: details must be cached,
  base_hash/base_snapshot are taken from the cache at first save. Validation: 1–300 lines, integer line ids that exist in
  the snapshot and are used at most once, quantity 0–1,000,000 with ≤ 2 decimals (0 only on free-text lines that were 0),
  price 0–1,000,000 with ≤ 2 decimals, price changes need `prices`, comments ≤ 500, at least one real difference.
- `quote_submit(p_id, p_expected_version)` → status. `approval_required=false` → goes straight to `approved`.
- `quote_approve(p_id, p_expected_version)`, `quote_reject(p_id, p_reason, p_expected_version)`,
  `quote_cancel_correction(p_id, p_expected_version)` (draft/submitted/rejected/failed; creator or approver),
  `quote_retry(p_id, p_expected_version)` (`failed` → `approved` with a NEW ref only when no document exists;
  `unknown|needs_attention` → `approved` keeping the ref), `quote_resolve(p_id, p_note, p_expected_version)`
  (close a needs_attention one by hand: note required, → `done` when new_number is set, else `cancelled`).
- `quote_resolve_alert(p_id, p_note)`, `quotes_stop(p_reason)`,
  `quotes_set_settings(p_writes_enabled, p_approval_required, p_allowed_customer_ids)`.
- `quotes_customers(p_q)` → `(rivhit_id, name, city, phone)` active, limit 20. `quotes_products(p_q)` →
  `(rivhit_id, name, sku, barcode, price, stock_quantity, picture_link, rotation_override)` by name / code incl. the
  UPC/EAN zero rule (see inv_lookup), limit 20.
- `quotes_pending()` → corrections in submitted / approved / sending / unknown / needs_attention / failed + open alerts.
- Service-role only: `quotes_upsert_list(p_rows jsonb)`, `quotes_store_details(p_number int, p_details jsonb, p_hash text)`
  (when the hash changed: keep a mark only when that line number still has the same item_id and quantity, otherwise
  drop it and log `marks_dropped`), `quotes_due()` → corrections the runner must continue.
- Cron: `inv`-style `quotes_cron_tick()` through pg_net with header `x-inventory-cron` =
  `public._get_inventory_cron_secret()`, same URL pattern and anon key as `supabase/2026-12-inventory-server-sync.sql`:
  `quotes-sync-5m` (`sync_list` last 14 days), `quotes-send-2m` (`run_due`, only when something is due),
  `quotes-nightly` 01:30 UTC (`sync_list` full + `audit`).

## Edge function `quotes` (`supabase/functions/quotes/{index,access,engine,rivhit,db}.ts`)

Same conventions as `inventory-sync` (verify_jwt true, no Deno APIs outside index.ts, injected adapters, node tests by
transpiling, one JSON log line per request). Self-contained: do not import from inventory-sync.

- User actions: `status`; `details {number}` (live Details → quotes_store_details → returns the fresh quote; needs `view`);
  `refresh_list` (view; last 14 days; at most once per 30 s globally, using list_synced_at); `send {correction_id}` (approve).
- Cron actions (secret header only): `sync_list {full?}`, `run_due`, `audit`.
- `hashDetails(details)`: stable SHA-256 of the canonical S5 fields + is_cancelled/is_closed excluded.
- `buildNewDoc(correction, snapshot, products)`: pure, gives payload + `expected`. Header copied from the snapshot
  (customer_id, last_name = customer_name, agent_id, sort_code, price_include_vat, comments). `order` = order_marker
  (`KT-` + 8 upper-case base32 chars). Line order = snapshot order, then the added ones. All money in integer agorot.
  Payload over 60 KB → `failed` with a clear message. A `new` quote: agent_id from customers.agent_id or 0, sort_code 993.
- `sendCorrection(deps, id)`: claim (`approved|unknown|created` → `sending` with claim_token, conditional update; a claim
  older than 10 minutes may be taken over) → S1 → S3 → check_only → New → store new_number, status `created` →
  read back + compare (S5) → S1 + S3 → Cancel with cancel_ref → read back is_cancelled → `done`, set
  replaced_by/replaces, move the marks to the new quote by src_line, refresh both caches. kind `new` stops after the compare.
  A resume with new_number set never calls New. After a timeout or -107: find the document with Document.List
  (that customer, the last 3 days) by `order` = marker; found → continue as created; not found after a timeout →
  `unknown` (the runner retries with the same ref after 2 minutes, at most 5 attempts, then needs_attention).
- `audit`: for each correction `done` in the last 90 days: Details(new) must equal `expected`, and the source must be cancelled;
  a difference → quote_alerts (`changed_in_rivhit` | `source_not_cancelled` | `missing`). A new quote itself cancelled or replaced
  later by our own correction is not an alert. Spread the calls under the rate limit and stop at the 110 s budget
  (continue with the oldest-checked next time; column `audited_at`).

## UI: `/admin/quotes/` (flag `ff_quotes: true`; Hebrew RTL; phone first)

Files: `landing/lib/quotes.ts` (pure helpers + Hebrew error texts), `landing/app/admin/quotes/{page,layout}.tsx`,
`landing/app/admin/quotes/components/*`. Follow the inventory screen's patterns (query-string views, `styles.ts`,
Scanner/WedgeInput may be imported from `../inventory/components`). Auth: load `my_quote_access()`; no `view` → redirect.

- **List** (default): search box, filters, date range, "רענון מרווחית", cards: number, customer, date, amount, pick status,
  "בעריכה אצל …", "הוחלפה ב-…". Pages of 50.
- **Quote** `?q=<number>`: opens from the cache at once and refreshes with `details`. Lines with description, code, quantity,
  price, line total; big tap targets: לוקט / חלקי / חסר. Barcode scan marks the matching line (several matches →
  chooser; no match → loud "הפריט לא בהצעה"). Progress "42/73". Note, pick status buttons.
- **Correct** `?q=<number>&view=edit`: takes the lock; quantity per line, remove/restore, add an item; "החלת כמויות מהליקוט" turns
  partial/missing marks into quantities; price fields only with `prices`. Drafts survive refresh (localStorage until the server
  confirms). Before submit: the **before/after screen** (only changed lines, old→new, old total → new total).
- **New** `?view=new`: customer search, products by scan/search, quantities, same review and submit.
- **Approvals** `?view=approvals`: waiting, sending, problems, alerts; before/after; approve / reject with a reason; status texts;
  retry/resolve. Red "עצירת כל השליחות" button for `stop`.
- **Settings** `?view=settings` (owner): sending on/off, approval required, allowed customers (all / list), who has access.
- Admin home gets a "הצעות מחיר" card; SiteHeader menu shows the entry for anyone with `view`.
- Sending stopped is always visible: "השליחה לרווחית כבויה — תיקונים נשמרים וממתינים".

## Tests

`landing/tests/quotes.test.mjs` (lib), `landing/tests/quotesEngine.test.mjs` (engine with a fake Rivhit incl. faults), both added to
`npm test`; `supabase/tests/quotes.test.sql` (scenario test, local Postgres 16 in /usr/lib/postgresql/16);
`landing/e2e/mockQuotes.ts` + `landing/e2e/quotes.offline.spec.ts`. CI: eslint `--max-warnings 33`, 0 errors, `tsc --noEmit`.
