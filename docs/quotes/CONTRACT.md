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

### Verified live on test customer 367 (2026-12-23). These beat anything else in this file.

OK as assumed: `check_only` creates nothing; `order` comes back unchanged in List and Details; prices, bruto, negative
discounts, own descriptions, two-line comments, duplicate items and free-text lines survive a copy to the agora; no due_date is fine;
`currency_id` is 1; an empty List is `{document_list: []}`; number filter with a wide range works; a resend of New with
the same request_reference answers -107; Cancel works; New and Cancel never moved stock (3 items checked).

Facts the code must handle (the rules below refer to them as L1, L2, L3):

- **L1 customer name.** The document's `customer_name` is `last_name + ' ' + first_name`, and a first_name that is missing or
  empty is filled from the customer card. Sending `last_name = snapshot.customer_name` doubles the first name ("... קובי קובי");
  292 of 299 recent quotes have a first name. Rule: split the snapshot name at its LAST whitespace run and send both `last_name` and
  `first_name` (verified: exact name, card untouched). A one-word name, and every `new` quote: send neither field (the card's name is used,
  verified). `customer_name` (whitespace collapsed) joins the S5 comparison for corrections, and `hashDetails`.
- **L2 Cancel makes a reversal document.** Cancelling N creates another document of type 6 with the next number: same customer, same
  `order` (so also OUR MARKER), same lines with negative prices, `is_closed: true`, `is_cancelled: false`, comments
  `ביטול הצעת מחיר מספר N\n<cancel comment>` (API) or `ביטול הצעת מחיר 00N; ` (Rivhit's own screen). N itself becomes `is_cancelled: true` AND
  `is_closed: true`. A reversal can itself be cancelled (then a positive one appears).
  Reversal = comments start with `ביטול הצעת מחיר ` AND is_closed. Do NOT use the sign: quote 6867 is a real open quote of -799.
  Marker searches ignore reversals; workers' lists, search, picking and corrections do not offer them.
- **L3 Cancel is not idempotent.** A second Cancel of a cancelled document succeeds and creates a SECOND reversal, also with the same
  `request_reference` (it is ignored for Cancel). So Cancel may be sent only after a fresh read shows the source live, and after an unclear answer
  (timeout) never again until the source was re-read at least 2 minutes after `cancel_started_at`, whoever triggers it (cron, button, two runs).
  A person who cancels a quote in Rivhit in the same second as we do still makes two reversals; nothing on our side can prevent that.

Read again after the cancels: a Cancel changes no hashed field of the old quote (comments, order, total, agent, name, lines), only the two flags.
Of 36 recent open quotes 2 have an address of their own; none had another phone, city or name than the card, a reference, a discount on the whole
quote or closed lines.

Not checked live, and written so that both answers are safe: whether Rivhit keeps an invisible direction mark in comments; whether an error answer of New always means that nothing was made.

Seen in the full live run of the same day (documents 7755-7762): Rivhit stores an emoji in comments as `??`; Document.New keeps `address`, `city` and
`phone` on the document and does not change the customer card, so a correction sends the old quote's own; the reference stays a `not_copied` alert.

## Words used below

- **source**: the quote being corrected. **new document**: the quote we create.
- **user with `prices`**: `quotes_can('prices')`. Same wording for the other actions.
- **live claim**: `claim_token` is not null and `claimed_at` is less than 10 minutes old.
- **open correction**: status not in (`done`, `rejected`, `cancelled`, `failed`).
- **unfinished quote**: a document made by a correction (or new quote) that is not `done` or `cancelled` yet. Found by `new_number`, or by our marker in
  its `order` field, because the list sync may bring the document before we saved its number. Its source may still be open (S11).
- **item line**: `item_id > 0`. **Free-text line**: `item_id = 0`; never marked, never counted in progress.
- **line total** = quantity (in hundredths) × price (in agorot) / 100, in integers, rounded half away from zero.
- Text is compared after `\r\n` → `\n` and trimming both ends; null equals ''.

## Safety rules (binding)

- **S1** Nothing is sent unless ALL are true: env `QUOTES_RIVHIT_WRITES` is unset or `on` (anything else, also a typo, stops sending);
  `quote_settings.writes_enabled === true`; the customer is in `allowed_customer_ids` (null = everyone,
  `{}` = nobody). Settings are read fresh from the DB before check_only and right before EACH New and EACH
  Cancel, never cached. A read error or a missing row = do not send. The customer checked is the one inside
  the payload (New) or inside the just re-read source Details (Cancel); it must also equal
  `quote_corrections.customer_id`. Ships as `false` and `{367}`. An S1 refusal is not a failure: `attempts` does
  not grow, `last_error = SENDING_OFF`, and the row is released to `approved` (New never started),
  `unknown` (New started, no number) or `created` (number known).
- **S2** Every write is preceded by a stored full snapshot of the source.
- **S3** The source must be unchanged: its Details are re-read live right before New and right before Cancel;
  the hash must equal `base_hash`, and is_cancelled / is_closed are checked separately (they are not in the hash).
- **S4** Order: preflight → check_only → New → read back and compare → Cancel the source → read back. The source
  is NEVER cancelled before the new document was read back in the same run and matched exactly. One correction never cancels twice (L3):
  within 2 minutes of `cancel_started_at` nothing is sent, and nothing is concluded from a source that still looks open.
- **S5** Comparison covers customer_id, customer_name (corrections only), agent_id, sort_code, price_include_vat, comments, order (= marker), every line in
  order (item_id, quantity, price_nis, bruto_price_nis, description, storage_id, total_line) and document_total, to the
  agora. Any difference → `needs_attention`; both documents stay.
- **S6** Proof before the call: `request_ref`, `order_marker`, `new_payload`, `expected` and `new_started_at` are saved in one
  claim-guarded update BEFORE New. From then on we always search for the document by its marker before
  anything else, and a resend is the stored `new_payload` byte for byte with the SAME ref. jsonb does not keep key order, so every
  payload is sent with sorted keys, the first time too. A resend moves `new_started_at` forward; marker searches therefore start at `created_at`.
  **`failed` always means: no document exists in Rivhit** (table CHECK below).
- **S7** The client never decides a price or a text unless the user has `prices`:
  - The *server price* of a line is the snapshot price (`src_line` set) or `products.price` rounded to 2 decimals (added line).
  - A non-null `price_nis` that differs from the server price, on ANY line of any kind, needs `prices`; otherwise
    `QUOTE_PRICE_FORBIDDEN`. Removing a line and adding the same item again is an added line: catalogue price.
  - `description` from the client is ignored: snapshot text, or `products.name` for an added line.
  - `send_mail:false`, `create_customer:false`, `create_items:false`, `no_update_inventory:true`, `prevent_duplicates:true` always.
- **S8** The token, JWTs and cron secret are never logged or returned. `customer_id_number` and `customer_address`
  never leave the server (removed from every answer; kept in snapshots).
- **S9** Every state change writes a `quote_events` row (who, when, what, before/after) in the same transaction. Event detail
  never holds snapshots or customer ID numbers. A button press is named also inside an engine run (`triggered_by`, `p_by`); the cron is `מערכת`.
  Lock and unlock events are stored but are not part of `quote_get`.
- **S10** What was approved is what is sent. Prices, descriptions and the total are fixed in the row when it is saved; every save
  bumps `version`; approval is bound to `p_expected_version`. The engine never reads `products`.
- **S11** An unfinished quote is not worked on: no marks, pick status, lock, save, submit, approve, rebase or retry (`QUOTE_UNFINISHED:<source number>`), and the
  engine checks it again right before New (`SOURCE_UNFINISHED`). Without this, a correction of the new quote cancels it, "the old one stays" then closes the first
  correction, and the customer holds two live quotes. Both quotes say in red that there are two of them, in the list and when opened, for everyone.

## Access

Separate from stock-count levels (`staff_level` is untouched). Manager tiers
(`staff_level() in owner, manager_full, manager`) have everything except `settings`, which is
owner only. Others need a `quote_access` row (a stock-count level alone gives nothing).

| action | worker | approver | manager tiers | owner | RPCs |
|---|---|---|---|---|---|
| `view` | ✓ | ✓ | ✓ | ✓ | quotes_search, quote_get, quote_correction_get, quotes_pending |
| `pick` | ✓ | ✓ | ✓ | ✓ | quote_mark_line, quote_set_pick_status, quote_set_note |
| `correct` | ✓ | ✓ | ✓ | ✓ | quote_lock, quote_unlock, quote_save_correction, quote_submit, quote_rebase, quote_reopen, quote_cancel_correction, quotes_mine, quotes_customers, quotes_products |
| `approve` | | ✓ | ✓ | ✓ | quote_approve, quote_reject, quote_retry, quote_resolve_alert; edge `send`, `resolve` |
| `prices` | | ✓ | ✓ | ✓ | (checked inside save and submit) |
| `stop` | | ✓ | ✓ | ✓ | quotes_stop |
| `settings` | | | | ✓ | quotes_set_settings, quotes_set_access, quotes_access_list |

- `quote_can_for(p_uid uuid, p_action text) → boolean` holds the one rule (uses `staff_level_for`); service_role only.
  `quotes_can(p_action) → boolean` = `quote_can_for(auth.uid(), p_action)`. Both ALWAYS return true or false, never null:
  `coalesce(case … else false end, false)`; unknown action, null action or null uid = false.
- Every RPC in the table starts with `if public.quotes_can('<action>') is not true then raise exception 'QUOTE_FORBIDDEN'`.
  The edge function requires `=== true`; an RPC error there = 403.
- **Ownership**: save, submit, rebase, reopen and cancel on an existing correction: its creator, or a user with `approve`; anyone
  else gets `QUOTE_NOT_YOURS`. `created_by` never changes.
- `my_quote_access()` → jsonb `{level, view, pick, correct, approve, prices, stop, settings}`; any signed-in user may call it (a
  customer gets level null and all false). level: `owner|manager|approver|worker|null`.
- `quotes_set_access(p_user_id uuid, p_level text)`: `worker|approver|none`. `quotes_access_list()` → `(user_id, level, name)`;
  the settings screen gets names from the existing owner-only `team_list()`.
- **Whoever leaves loses the quotes too.** Two triggers delete his `quote_access` row in the same transaction and log `access_changed`:
  `trg_quote_access_staff_ended` (a `staff_access` row is deleted = "ללא הרשאה" on the team screen) and `trg_quote_access_manager_ended` (`profiles.role` stops being
  `manager`). Someone who has only a quotes level has no staff row to remove: the team screen shows his quotes level and a button that ends it.
- **Names.** People may edit their own profile. A worker or approver is therefore written everywhere (created, approved, marks, locks, events) by `quote_access.name`, his
  name at the moment the owner let him in; the settings screen shows it when it differs from his profile. The names `מערכת`, `ללא אישור` and `צוות` belong to the system and are never taken from a profile.

## Database: `supabase/2026-12-quotes.sql` (additive, idempotent, rollback in header)

RLS on everywhere, `revoke all … from anon, authenticated` on every table, NO policies and NO table grants: the browser reads
and writes only through RPCs. service_role gets what the engine needs. All functions are SECURITY DEFINER with
`set search_path to 'public'`. Supabase grants every new function to `authenticated` by name, so:

- UI RPCs (the table above, `my_quote_access`, `quotes_can`): `revoke all on function … from public, anon; grant execute … to authenticated`.
- Everything else (`quote_can_for`, `quotes_upsert_list`, `quotes_store_details`, `quotes_due`, `quotes_claim`,
  `quotes_engine_update`, `quotes_finish_correction`, `quotes_raise_alert`, `quotes_live_slot`, `quotes_cron_tick`, every `_quote*` helper):
  `revoke all … from public, anon, authenticated`, then grant to service_role only where the edge function calls it.

Tables:

- **quote_settings** (id=1): `writes_enabled bool not null default false`, `approval_required bool not null default true`,
  `allowed_customer_ids int[] default '{367}'`, `updated_at, updated_by`.
- **quote_access**: `user_id pk → auth.users on delete cascade, level check(worker, approver), granted_by, granted_at, name`.
- **quotes** (cache + our own state): `number int pk, customer_id int, customer_name text, phone text,
  doc_date date, doc_time text, amount numeric(12,2), agent_id int, sort_code int, comments text,
  order_ref text, is_closed bool, is_cancelled bool, is_reversal bool (L2; a stored computed column over comments and is_closed, so
  every row, old ones too, is classified on every write and no writer can forget it), list_synced_at timestamptz, details jsonb,
  details_hash text, details_at timestamptz, line_count int, pick_status text default 'new'
  check(new, picking, picked, packed, delivered), note text, lock_user uuid, lock_name text,
  lock_until timestamptz, replaced_by int, replaces int, version int default 1`.
  Index on doc_date desc, on customer_id and on order_ref. `version` is bumped only by pick_status and note changes.
  `details_at` null while `details` is set = the list sync saw a change in Rivhit and the new lines are not here yet (**stale**).
- **quote_line_marks**: `quote_number int, line int, item_id int, state text check(picked, partial, missing),
  picked_qty numeric, note text, marked_by uuid, marked_name text, marked_at, version int default 1;
  pk(quote_number, line)`. picked_qty: the line quantity for `picked` (0 on a return line, quantity below 0), 0 for `missing`.
- **quote_corrections**: `id uuid pk (made by the client), kind text check(correction, new), source_number int null,
  customer_id int not null, customer_name text, base_hash text, base_snapshot jsonb, lines jsonb not null, total_nis numeric(12,2),
  comments text, reason text, reject_reason text, resolve_note text, status text default 'draft', request_ref uuid,
  order_marker text unique, new_payload jsonb, new_started_at timestamptz, new_number int, cancel_ref uuid,
  cancel_started_at timestamptz, claim_token uuid, claimed_at timestamptz, attempts int default 0, last_error text,
  expected jsonb, new_snapshot jsonb, audited_at timestamptz, created_by, created_name, created_at, updated_at, submitted_at,
  approved_by, approved_name, approved_at, finished_at, version int default 1`.
  - Unique index: one open correction per source.
  - CHECK: status in (`draft, submitted, approved, rejected, failed`) ⇒ `new_started_at` and `new_number` are null;
    status in (`unknown, created, needs_attention`) ⇒ `new_started_at` is not null; `created` ⇒ `new_number` is not null;
    kind `new` ⇒ source_number, base_hash, base_snapshot are null; kind `correction` ⇒ none of them is null.
  - `kind, source_number, customer_id` never change after insert; base_hash/base_snapshot change only in quote_rebase.
  - Stored `lines` element: `{src_line:int|null, item_id:int, quantity:number, price_nis:number|null,
    price_source:'quote'|'catalog'|'manual'|'missing', description:string, catalog_number:string}`. The client sends only
    `{src_line, item_id, quantity, price_nis}` and sends `price_nis: null` for every price it did not change.
    A source line that is absent = removed.
- **quote_events**: `id identity, at, actor uuid, actor_name, quote_number int, correction_id uuid, kind text, detail jsonb`.
- **quote_alerts**: `id identity, at, quote_number int, correction_id uuid, kind text, message text, detail jsonb,
  resolved_at, resolved_by, resolve_note`; unique open alert per (correction_id, kind).
- **quote_live_calls**: `user_id uuid, minute timestamptz, calls int; pk(user_id, minute)`; rows older than a day are deleted by the nightly cron.

### Correction statuses

| status | meaning | who moves it on |
|---|---|---|
| `draft` | being edited | creator / approver: submit, cancel |
| `submitted` | waits for approval | approve, reject, reopen, cancel; an approver may edit it (stays submitted) |
| `rejected` | sent back with a reason | reopen, cancel, rebase |
| `approved` | will be sent; New never started | engine; an approver may reopen or cancel |
| `sending` | claimed by an engine run; every UI RPC on it raises `QUOTE_SENDING` | engine; after 10 minutes another run takes over |
| `unknown` | New was called, answer unknown, no number | engine; edge `resolve` |
| `created` | new document exists, source not yet cancelled: TWO open quotes | engine; edge `resolve` |
| `needs_attention` | New was called and a person must decide; the engine does not touch it | quote_retry, edge `resolve` |
| `failed` | stopped, and NO document exists | quote_retry, reopen, rebase, cancel |
| `done` / `cancelled` | final | nobody |

Once `new_started_at` is set, the only ways out are `unknown`, `created`, `needs_attention`, `done`, `cancelled` (only through edge
`resolve`), or `failed` in the single case of a definite Rivhit refusal and a search that found nothing (engine step 7).

### Answer shapes (field names are binding for SQL, `lib/quotes.ts` and the e2e mock)

```ts
QuoteRow = { number, customer_id, customer_name, phone, doc_date, doc_time, amount, is_closed, is_cancelled, is_reversal, line_count,
  pick_status, note, lock_name, lock_until, replaced_by, replaces, version, list_synced_at, details_at,
  open_correction: { id, status, created_name, new_number } | null,              // new_number set = this quote AND that one are open
  made_by: { id, status, kind, source_number, source_open } | null,              // S11: this quote is unfinished
  marked_count, missing_count, partial_count }                                   // lock_* null when expired
QuoteLine = { line, item_id, catalog_number, description, quantity, price_nis, bruto_price_nis, total_line }
Mark = { line, item_id, state, picked_qty, note, marked_name, marked_at, version }
ProductInfo = { id, rivhit_id, name, sku, barcode, price, stock_quantity, picture_link, rotation_override, is_active }
Correction = { id, kind, source_number, customer_id, customer_name, status, lines, total_nis, comments, reason, reject_reason,
  resolve_note, last_error, attempts, new_number, two_open: boolean, customer_allowed: boolean, created_by, created_name, created_at, submitted_at,
  approved_name, approved_at, finished_at, version }
  // two_open = a correction with new_number, not done/cancelled, whose source was not seen cancelled. customer_allowed = on the list of allowed customers now
QuoteGet = { quote: QuoteRow & { details_hash, comments, order_ref, agent_id }, lines: QuoteLine[] | null,
  details,          // full Details minus customer_id_number and customer_address; null when not cached
  marks: Mark[], products: { [item_id]: ProductInfo }, customer: { discount_percent, price_list_id } | null,
  correction: Correction | null, corrections_history: Correction[], alerts: Alert[], events: Event[],   // the last 50, and apart from them the last 30 marks
  settings: { writes_enabled, approval_required } }
CorrectionGet = { correction: Correction, base_hash, base_lines: QuoteLine[], source_changed: boolean,
  products, customer, duplicate_of: uuid | null }
```

`products` covers every item line of the quote / correction. `source_changed` = the cached details_hash differs from base_hash, or the source
is cancelled, closed or replaced. `duplicate_of` (kind `new` only) = another `new` correction of the same customer from the last 24
hours with the same items and quantities, not rejected or cancelled.

### UI RPCs

Errors are raised as `CODE` or `CODE:<value>`; the UI translates. Codes: `QUOTE_FORBIDDEN, QUOTE_NOT_YOURS, QUOTE_NOT_FOUND,
QUOTE_BAD_INPUT:<field>, QUOTE_CONFLICT:<version>, QUOTE_BAD_STATUS:<status>, QUOTE_SENDING, QUOTE_LOCKED:<name>, QUOTE_NO_DETAILS, QUOTE_STALE,
QUOTE_LINE_CHANGED, QUOTE_REPLACED:<new_number>, QUOTE_UNFINISHED:<source number>, QUOTE_CANCELLED, QUOTE_CLOSED, QUOTE_REVERSAL, QUOTE_OPEN_CORRECTION:<id>, QUOTE_SOURCE_CHANGED,
QUOTE_PRICE_FORBIDDEN:<item_id>, QUOTE_PRICE_MISSING:<item_id>, QUOTE_PRICES_CHANGED, QUOTE_NO_CHANGE`; edge only:
`QUOTE_RESOLVE_MISMATCH, QUOTE_TOO_MANY_CALLS, QUOTE_RIVHIT_ERROR`.

**Safe to repeat.** The phone retries after a lost answer, so: if the stored state already equals exactly what is asked, the RPC returns success
with the current version, whatever `p_expected_version` says, and writes no event. This holds for marks, note, pick status, save
(same creator/approver, same content), submit, approve, reject, reopen and cancel. Otherwise a wrong version raises `QUOTE_CONFLICT:<version>`.
RPCs that change a correction return `{id, status, version}`.

- `quotes_search(p_q text, p_from date, p_to date, p_filter text default 'open', p_limit int default 50, p_offset int default 0)` → setof jsonb
  (QuoteRow). q matches number exactly/prefix, customer_name, phone, comments. Filter: `open` (not cancelled, not
  replaced), `all`, `picking`, `picked`, `cancelled`. Newest first. Limit ≤ 100. No filter and no search ever returns a reversal (L2).
  The exact number of a quote finds it first, whatever the filter and the dates say: the paper in the worker's hand may show the number of a replaced quote.
- `quote_get(p_number int)` → QuoteGet; a reversal too, with `is_reversal: true`, so that it can be shown as what it is. `quote_correction_get(p_id uuid)` → CorrectionGet.
- `quote_mark_line(p_number int, p_line int, p_item_id int, p_line_quantity numeric, p_state text, p_picked_qty numeric, p_note text, p_expected_version int)`
  → `{version, pick_status, quote_version}`, and when exactly this mark was there before the call `already: {name, mine}` (nothing is written then). Null state clears. `picked` = the full quantity; `partial` needs 0 < qty < line quantity;
  `missing` = 0. `p_expected_version` is the version of THAT mark, 0 = no mark yet. The cached line must still have that item and
  quantity, otherwise `QUOTE_LINE_CHANGED` (this is what makes queued marks safe). A stale quote refuses every mark with `QUOTE_STALE`, which is retryable: the
  phone keeps the mark, loads `details`, and the mark is judged by the new lines. First mark moves pick_status new→picking. A return line (below 0) can be marked `picked`, with picked_qty 0.
- `quote_set_pick_status(p_number, p_status, p_expected_version)`, `quote_set_note(p_number, p_note, p_expected_version)` → `{version}`; the
  version is `quotes.version`.
- These three, quote_lock, and saving a correction for a source lock the quote row first and raise `QUOTE_REVERSAL` for a reversal, `QUOTE_REPLACED:<n>` when replaced_by is set,
  `QUOTE_CANCELLED` when cancelled. Save, submit and rebase also raise `QUOTE_CLOSED`. All of them except quote_set_note, and approve and retry, raise `QUOTE_UNFINISHED` (S11).
- `quote_lock(p_number)` → `{ok, lock_name, lock_until}`; 3 minutes, renewed by the UI every minute; another
  person's live lock → ok:false. `quote_unlock(p_number)`: own lock; `approve` may release any.
- `quote_save_correction(p_id uuid, p_kind text, p_source_number int, p_customer_id int, p_lines jsonb, p_comments text, p_reason text, p_base_hash text, p_expected_version int)`.
  `p_id` is required and made by the client BEFORE the first call. `p_expected_version = 0` = create; an unknown id with another version is
  `QUOTE_NOT_FOUND`. Status must be `draft`, or `submitted` when the caller has `approve`. A foreign live lock → `QUOTE_LOCKED`.
  - `correction`: details must be cached (`QUOTE_NO_DETAILS`). `p_base_hash` is required on every save: on create it must equal
    `quotes.details_hash`, later it must equal `base_hash`; otherwise `QUOTE_SOURCE_CHANGED` and nothing is saved. customer_id and name come from
    the snapshot; a non-null p_customer_id that differs → `QUOTE_BAD_INPUT:customer`. Another open correction → `QUOTE_OPEN_CORRECTION:<id>`.
  - `new`: p_source_number and p_base_hash must be null; the customer must be an active `customers.rivhit_id`, name from there.
  - Lines: 1–300; src_line exists in the snapshot, same item_id, used at most once; an added line's item_id > 0 exists in `products`;
    quantity > 0 and ≤ 1,000,000 with ≤ 2 decimals, or exactly the source's own quantity (a return line of -2, a line of 0); free-text lines: quantity and price must equal the snapshot; price
    ≥ 0, ≤ 1,000,000, ≤ 2 decimals, added lines > 0; comments ≤ 500. `p_comments` null = keep the source's comments.
  - Comments are cleaned of invisible characters (direction marks, zero width, control). An emoji is refused (`QUOTE_BAD_INPUT:comments_emoji`) unless the source has one already.
  - The server then fills every line (S7): price_source `quote` / `catalog` when the price is the server price, `manual` when a user with `prices`
    set another one, and `missing` with a null price when an added product has no usable price (null or ≤ 0) and none was set. Catalogue
    prices are read again on every save. A save by someone without `prices` therefore resets a manual price; the UI says so. `total_nis` is computed (missing = 0).
  - For `correction` with no real difference from the snapshot (lines or comments) → `QUOTE_NO_CHANGE`.
- `quote_submit(p_id, p_expected_version)`: from `draft`. Refuses a `manual` price when the caller lacks `prices`
  (`QUOTE_PRICE_FORBIDDEN`), a changed source (`QUOTE_SOURCE_CHANGED`), and a catalogue price that changed since the last save
  (`QUOTE_PRICES_CHANGED`; nothing is written: the UI saves again, which refreshes the prices, and shows the review again).
  → `submitted`; with `approval_required=false` → `approved` (approved_by null, approved_name `ללא אישור`). A `missing` price may be submitted, always as `submitted`, also
  when no approval is required: a person with `prices` sets it, and nothing is approved before that.
- `quote_approve(p_id, p_expected_version)`: from `submitted`; a changed source → `QUOTE_SOURCE_CHANGED`; a missing price → `QUOTE_PRICE_MISSING`
  (an approver may have added an unpriced item; `quote_retry` checks it too). Prices are not looked up again.
- `quote_reject(p_id, p_reason, p_expected_version)`: from `submitted`, reason required.
- `quote_reopen(p_id, p_expected_version)`: `submitted|rejected|failed` → `draft` (creator or approver); `approved` → `submitted` (approver only,
  one conditional update that also requires no live claim). Clears the approval, last_error, attempts, refs and marker; keeps the lines. Another open
  correction for the source → `QUOTE_OPEN_CORRECTION`.
- `quote_rebase(p_id, p_lines jsonb, p_base_hash text, p_expected_version int, p_comments text default null)`: kind `correction`, from `draft|submitted|rejected|failed`. `p_base_hash` must equal
  the current `quotes.details_hash`. Replaces base_snapshot/base_hash with the current cache, validates and fills `p_lines` exactly like a save, sets `draft`,
  clears what reopen clears, logs `rebased`. `p_comments` null = keep the stored comments; otherwise they are set as in a save. A source that moved to another
  customer → `QUOTE_BAD_INPUT:customer`: cancel and start again. `reject_reason` stays until the next submit. The client builds `p_lines` with `rebaseLines` (below) and shows the result to the user first.
- `quote_cancel_correction(p_id, p_expected_version)`: `draft|submitted|rejected|failed` by creator or approver; `approved` by approver with no live claim.
- `quote_retry(p_id, p_expected_version)`: attempts := 0. `failed` → `approved` with the refs and marker cleared (a new ref is made at
  send), refused with `QUOTE_SOURCE_CHANGED` when the source changed. `needs_attention` → `created` when new_number is set, else `unknown`; keeps ref,
  marker and payload.
- `quote_resolve_alert(p_id bigint, p_note text)`, `quotes_stop(p_reason text)` (writes_enabled := false).
- `quotes_set_settings(p_writes_enabled bool, p_approval_required bool, p_allowed_customer_ids int[], p_allow_all bool default false)`: null in any of the first three = leave
  unchanged. Everyone is allowed only by `p_allow_all = true`; `{}` = nobody. Logs before/after. Returns the settings.
- `quotes_customers(p_q)` → `(rivhit_id, name, city, phone, discount_percent, price_list_id)` active, limit 20. `quotes_products(p_q)` → setof jsonb (ProductInfo)
  by name / code incl. the UPC/EAN zero rule (see inv_lookup), limit 20; products hidden on the site are included.
- `quotes_mine(p_limit int default 50)` → setof jsonb (Correction): the caller's own, last 30 days, every status, newest first.
- `quotes_pending()` → jsonb `{corrections: Correction[], alerts: Alert[]}`: submitted, approved, sending, unknown, created, needs_attention, failed + open alerts.

### Service-role functions (the engine)

- `quotes_upsert_list(p_rows jsonb)`: writes list fields only. When amount, customer or comments differ from the row, `details_at := null`. An open document with the marker of a
  correction that was closed without it (`cancelled`, `failed`, or `done` with another number, more than 10 minutes ago), or of an earlier try of it that Rivhit refused (sending again makes a
  new marker; the old one is read from the `new_started` events), raises the alert `orphan`: the last safety net against two live quotes.
- `quotes_store_details(p_number int, p_details jsonb, p_hash text)` → jsonb `{dropped_marks: Mark[]}`. Inserts the `quotes` row from Details when it is missing.
  When the hash changed, marks are re-matched by content, not by line number: key = (item_id, description, quantity). If a key appears the same
  number of times in the old and the new document, its marks move in order; otherwise they are dropped (never guess). Logs `marks_dropped`.
- `quotes_made_by(p_number int, p_order text)` → `{id, source_number, status}` or null: S11, for the engine; `p_order` as Rivhit has it now.
- `quotes_due()` → ids the runner must continue: `approved|unknown|created` with no live claim, only when `writes_enabled` and the customer is allowed;
  plus `sending` without a live claim ALWAYS (so a crashed run is released even when sending is off). Oldest first.
- `quotes_claim(p_id uuid, p_token uuid, p_for text, p_by uuid default null)` → full row jsonb or null. `send`: `approved|unknown|created`, or `sending` without a live claim → `sending`.
  `resolve`: `unknown|created|needs_attention` → status and version unchanged. Both only without a live claim, as one conditional update. `p_by` = who pressed the button; it
  only names the person in the history and gives no right.
- `quotes_engine_update(p_id uuid, p_token uuid, p_patch jsonb, p_event text, p_detail jsonb)` → boolean. Whitelisted columns only; renews `claimed_at`;
  bumps `version`; `p_patch.claim_token = null` releases; writes the event. False = the claim was lost: stop at once, no more Rivhit calls. EVERY engine write to a
  correction goes through this function or the next one. Once New has started, ref, marker and payload are frozen, and `new_number` never changes. The one call without a token:
  `{audited_at}` on a `done` row (the nightly audit).
- `quotes_finish_correction(p_id uuid, p_token uuid, p_new_details jsonb, p_new_hash text, p_source_details jsonb, p_source_hash text, p_expected jsonb default null, p_note text default null, p_by uuid default null)` →
  boolean. ONE transaction, `done` last. Refused while the source is still open or the new document is cancelled or a reversal. Source parameters are null for kind `new`. It stores both documents in the cache, new_snapshot, `expected` when given,
  replaced_by/replaces, and moves the picking work (below).
- `quotes_raise_alert(p_correction_id uuid, p_quote_number int, p_kind text, p_message text, p_detail jsonb)`: nothing is raised when the same (correction, kind) was already
  resolved with the same `detail.hash`.
- `quotes_live_slot(p_uid uuid)` → boolean: counts one live call, false above 30 per user per minute.

**Moving the picking work** (inside quotes_finish_correction; correction lines map to the new document by position; when the item at that position is
not the same, that mark is dropped and logged). Units picked = picked_qty.

- units = new quantity → `picked`; 0 < units < new quantity → `partial` with the same units; units > new quantity → `picked`, and the mark note gets
  `להחזיר למדף: <difference>`; `missing` stays `missing`.
- Removed line with units > 0 → event `return_to_shelf` and a line `להחזיר למדף: <description> × <units>` added to the new quote's note.
- pick_status and note are copied. `picked`/`packed` goes back to `picking` when the correction added a line or raised a quantity.

### Cron

`inv`-style `quotes_cron_tick(p_action text)` through pg_net with header `x-inventory-cron` =
`public._get_inventory_cron_secret()`, same URL pattern and anon key as `supabase/2026-12-inventory-server-sync.sql`:
`quotes-sync-5m` (`sync_list` last 14 days), `quotes-send-2m` (`run_due`, only when quotes_due() is not empty),
`quotes-nightly` 01:30 UTC (`sync_list` full, and `audit` as a second call). When the file is applied and `quotes` is still empty it calls the nightly job once, at once:
otherwise search would know only the last 14 days until the first night.

## Edge function `quotes` (`supabase/functions/quotes/{index,access,engine,rivhit,db}.ts`)

Same conventions as `inventory-sync` (verify_jwt true, no Deno APIs outside index.ts, injected adapters, node tests by
transpiling, one JSON log line per request). Self-contained: do not import from inventory-sync. Errors: `{error: '<CODE>', message: '<Hebrew>'}`.

User actions:
- `status` (view) → `{writes_enabled, approval_required, allowed: 'all'|'list', env_off}`.
- `details {number}` (view): positive integer only. Returns `{quote: QuoteGet, correctable: {ok, reason}, dropped_marks: Mark[]}`. The cached copy is used when details_at is under 15 seconds old;
  otherwise one `quotes_live_slot` (`QUOTE_TOO_MANY_CALLS`), live Details, `quotes_store_details`. Rivhit has no such quote → `QUOTE_NOT_FOUND`.
  `correctable` = the preflight below. QuoteGet needs auth.uid(), so the function calls `quote_get` with the user's JWT.
- `refresh_list` (view; last 14 days; at most once per 30 s globally, using max(list_synced_at)) → `{ok, refreshed}`; `refreshed: false` = the list is under 30 s old. Counts as one live call.
- `send {correction_id}` (approve): runs sendCorrection now. The UI calls it right after an approval; the cron is the safety net. → `{id, status, last_error, new_number, stopped?}` with HTTP 200
  also when nothing was sent: look at `status`. Never sendable (draft, submitted, rejected, cancelled) → `QUOTE_BAD_STATUS:<status>`.
- `resolve {correction_id, outcome, note, expected_version}` (approve): see below.

No session → 401 `AUTH`. A missing Rivhit token → `QUOTE_RIVHIT_ERROR` before anything is claimed.

Cron actions (secret header only, and the secret allows nothing else): `sync_list {full?}`, `run_due`, `audit`. With the env switch off, `run_due` only frees crashed `sending` rows.
`full` = all type 6 documents from 2025-01-01 in monthly from/to windows. Older quotes are reachable by number only (`details`).

Pure functions:
- `hashDetails(details)`: stable SHA-256 of the canonical S5 fields plus order, discount_amount, discount_percent, currency_id, project_id. NOT in it: is_cancelled, is_closed,
  dates, customer address/phone.
- `isReversal(details or list row)`: the rule of L2, the same as `_quote_is_reversal` in SQL. An unreadable `is_closed` = not a reversal.
- `preflight(snapshot)` → `{ok, reason}` (Hebrew reason): not a reversal, price_include_vat true, currency NIS, no document discount, project_id and price_mtc
  empty or 0, not closed or cancelled, no closed line (the copy would open it again), every quantity and price has ≤ 2 decimals, and the source rebuilt UNCHANGED through buildNewDoc equals the snapshot on every S5 field
  except `order` and the order note in comments.
- `buildNewDoc(correction, snapshot | null, marker, agentId)` → `{payload, expected}` (snapshot null and agentId used only for kind `new`). Header copied from the snapshot
  (customer_id, last_name and first_name from customer_name by L1, neither for a one-word name and for kind `new`, agent_id, sort_code, price_include_vat, comments unless the correction has its own). `order` = marker
  (`KT-` + 8 upper-case base32 chars). A source `order` that is not empty and does not start with `KT-` is added to the comments as a last line
  `הזמנה: <value>` (comments over 500 → failed). A source without a customer name, and comments that start with `ביטול הצעת מחיר `
  (once cancelled, that quote could not be told from a reversal), are refused. Lines: snapshot order, then the added ones in `lines` order. An unchanged price keeps bruto_price_nis from the snapshot;
  a manual or added price has bruto_price_nis = price_nis. storage_id from the source line, 1 for added lines. All money in integer agorot. No `due_date`. A `new` quote:
  agentId = customers.agent_id or 0 (read by the db adapter), sort_code 993, price_include_vat true.

`sendCorrection(deps, id)`. Every "stop" releases the claim. Statuses are written only as listed here.

1. `quotes_claim(send)`; null → stop.
2. `new_number` set → step 9. `new_started_at` set → step 8.
3. S1 (refused → `approved`). kind `correction`: `preflight` on base_snapshot. Build; the payload must be ≤ 60 KB and document_total must equal `total_nis`.
   Any miss → `failed` (`PREFLIGHT` / `TOO_LARGE` / `TOTAL_MISMATCH` / `CUSTOMER_MISMATCH`), nothing was called.
4. check_only New, WITHOUT request_reference and prevent_duplicates. Refused → `failed` with Rivhit's message.
5. S3 for corrections: → `failed` with `SOURCE_CHANGED` / `SOURCE_CLOSED` / `SOURCE_CANCELLED` (the fresh Details are stored in the cache, so the UI can rebase), and S11 with the
   `order` just read: → `failed` with `SOURCE_UNFINISHED`. S1 again.
   A network error in steps 3–5 → `approved`, attempts + 1; at 5 attempts → `failed` (`RIVHIT_UNREACHABLE`).
6. Save the proof (S6) with `quotes_engine_update`; false → stop.
7. When the last yes of S1 is over 15 seconds old (a slow database), the settings are read again: no → `unknown` with `SENDING_OFF`. New. OK → save new_number with status `created`, go to step 9.
   Anything else → search once by marker, also after a refusal: nobody has seen that every error answer means "not made". One match → save new_number, `created`, step 9. None after a *definite refusal*
   (HTTP 200, valid JSON, error_code not 0 and not -107) → clear new_started_at, `failed`. None otherwise, or the search itself failed →
   `unknown`, attempts + 1 (`NEW_TIMEOUT`, `DUPLICATE_REF` or `RIVHIT_REFUSED`). After -107 the search covers all customers. Never resend in the same run.
8. Resume without a number: FIRST search by marker (Document.List type 6, that customer, document date from new_started_at − 1 day to today + 1, Asia/Jerusalem;
   cancelled documents count, reversals never do). One match → save new_number, step 9. More than one → `needs_attention` (`SEVERAL_FOUND`). None: attempts ≥ 5 → `needs_attention`;
   last_error `DUPLICATE_REF` → stay `unknown`, attempts + 1, never resend; S1 refused → `unknown`; S3 fails → `needs_attention`; all fine → renew the claim
   and resend the stored payload with the same ref; answers as in step 7, except that a definite refusal here → `needs_attention`.
9. Read the NEW document and compare (S5); it must not be cancelled or closed. Difference → `needs_attention` (`COMPARE_DIFF`, or `NEW_CHANGED` when the source is already cancelled; the fields in the event). kind `new` → step 11.
10. Read the source. Cancelled and cancel_started_at set → our Cancel worked, step 11. Still open, and the read began less than 2 minutes after cancel_started_at → `created` with
   `CANCEL_WAIT`, attempts unchanged (L3). Cancelled without cancel_started_at → `needs_attention`. S3 fails otherwise → `needs_attention`. S1
   refused → `created`. Else save cancel_ref (kept when it exists; Rivhit ignores it) and a new cancel_started_at, false → stop; if saving took over 15 seconds nothing is sent (the 2 minutes would
   be too short) → `created`, attempts + 1; Cancel; read the source again. Cancelled → step 11. Still live or
   unreadable, whatever Cancel answered → `created`, attempts + 1, at 5 → `needs_attention`.
11. A correction: read the new document once more and compare as in step 9, because minutes may have passed since. Then tell a person what the new quote does not have, before the finish and without
   stopping it: alert `source_changed_late` when the cancelled source no longer matches `base_hash` (an office edit between our last look and the Cancel; the detail lists the fields), and alert
   `not_copied` when the old quote had an address, city, phone or reference of its own that the new one lacks (names of the fields only, S8). `quotes_finish_correction` → `done`.

A read failure in steps 8–10 → `unknown` / `created`, attempts + 1, at 5 → `needs_attention`. Only the outcomes that say "attempts + 1" count.

`resolve`: `quotes_claim(resolve)`, reads Rivhit, NEVER writes to it. Note required; a row version other than `expected_version` → `QUOTE_CONFLICT`. If new_number is null it searches by marker first (this customer, then all) and saves a number it finds (status → `created`, or stays `needs_attention`).
Whenever the answer tells a person to cancel a quote in Rivhit by hand, an `unknown` or `created` row moves to `needs_attention`, so that the cron does not cancel the other quote in the same minutes.
- `keep_new`: the new document exists and is not cancelled, and (for corrections) the source is cancelled → `quotes_finish_correction` with `p_expected` = the current new document in `expected` form.
- `keep_old` (corrections): the source is not cancelled, and the new document is cancelled, or none is found and New started more than 10 minutes ago → `cancelled`.
- `none`: the document is cancelled, or none is found and New started more than 10 minutes ago, and (for corrections) the source is cancelled too → `cancelled`.
  For a correction this is the way out when both quotes ended up cancelled, e.g. a person cancelled the new one while our Cancel of the old one was on its way.
- Without a document, and after `DUPLICATE_REF` (Rivhit says it did make one), `keep_old` and `none` first answer `confirm: "searched"` with the date and the sum to look for;
  only a second call with `searched: true` closes it.
- `keep_old` is refused when the cancelled new quote was itself replaced by a later quote that is still open.
- For a correction whose source still looks open less than 2 minutes after cancel_started_at every outcome is refused with "wait 2 minutes" (L3): the picture may change by itself.
- Anything else → release, status unchanged, `QUOTE_RESOLVE_MISMATCH` + `{source: {number, live}, new: {number, live}|null}` and a plain instruction, e.g.
  `יש לבטל ברווחית את הצעה 7750 ואז לסמן שטופל`.

`audit`: for each correction `done` in the last 90 days: Details(new) must equal `expected`, and the source must be cancelled;
the new document must not be cancelled;
a difference → quotes_raise_alert (`changed_in_rivhit` | `source_not_cancelled` | `missing`). The new document is skipped when our own later correction replaced it
(`replaced_by` set). About 130 calls a minute (the nightly list sync runs at the same time), 110 s budget, at most 400 a night, oldest `audited_at` first.

`last_error` is `CODE` or `CODE:<text>`: `SENDING_OFF, PREFLIGHT, TOO_LARGE, TOTAL_MISMATCH, CUSTOMER_MISMATCH, SOURCE_CHANGED, SOURCE_CLOSED, SOURCE_CANCELLED, SOURCE_UNFINISHED, RIVHIT_UNREACHABLE,
RIVHIT_REFUSED, NEW_TIMEOUT, DUPLICATE_REF, SEVERAL_FOUND, COMPARE_DIFF, NEW_CHANGED, PROOF_MISMATCH, CANCEL_REFUSED, CANCEL_FAILED, CANCEL_WAIT`. Hebrew: `lastErrorText` in ApprovalsView.tsx.
`DUPLICATE_REF` is kept through later read failures, so such a correction is never resent. The token is masked in Rivhit's text before the text is shortened, in any letter case.
Alert kinds: `changed_in_rivhit, source_not_cancelled, missing` (audit), `source_changed_late, not_copied` (engine), `orphan` (list sync).

## UI: `/admin/quotes/` (flag `ff_quotes: true`; Hebrew RTL; phone first)

Files: `landing/lib/quotes.ts` (types above, pure helpers, Hebrew error texts), `landing/app/admin/quotes/{page,layout}.tsx`,
`landing/app/admin/quotes/components/*`. Follow the inventory screen's patterns (query-string views, `styles.ts`,
Scanner/WedgeInput may be imported from `../inventory/components`). Auth: load `my_quote_access()`; no `view` → redirect. The last yes is kept per user on the device, only so that
saved marks and drafts open while the server cannot be reached; a clear no removes it. It opens screens, never data.

Pure helpers in `lib/quotes.ts` (tested): `matchScan(code, lines, products)` (sku/barcode with the UPC/EAN zero rule), `applyPicking(lines, marks)`, `diffLines(base, lines)`, `lineTotal`,
`rebaseLines(oldBase, newBase, lines)` → `{lines, unmatched}` (same key and same-count rule as quotes_store_details; edits that cannot be matched are listed, never guessed),
the mark queue reducer, and error translation. `lib/quotesDevice.ts` (no imports, the site header uses it): what waits on this phone, of every user, and the question before a logout.

- **List** (default): search box, filters, date range, "רענון מרווחית", cards: number, customer, date, amount, pick status,
  "בעריכה אצל …", "הוחלפה ב-…", missing and partial lines. Pages of 50. A numeric search that finds nothing offers `לחפש ברווחית` (`details`), and says that quotes from before 2025 and reversals are found by number only;
  when other quotes only begin like the number, the offer is a small button after them.
  Back from a quote after `עוד הצעות`: one question for the first 100, and what stood after them stays, so the place in the list is kept. When a filter gives an error, the quotes of the one before are not shown under it.
  Above the search: marks that wait to be sent, corrections that were begun and not sent (this phone's drafts and the server's `draft` rows; one that was just sent or cancelled here is not listed, also before the server has answered), and marks of another user of this phone. An approver
  also sees a red line for every pair of open quotes. The **אישורים** tab and the admin home show how many items wait, red when something is wrong (`pendingCount`).
- **Two open quotes** (`openPairText`): both cards are red with both numbers. The new quote shows its lines and nothing to work with (S11); the old one can be picked, with the warning on top and in every status question.
- **Quote** `?q=<number>`: opens from quote_get at once and refreshes with `details`; quote_get again every 20 seconds while visible and on focus. Lines with description, code, quantity,
  price, line total; big tap targets: לוקט / חלקי / חסר. Progress "42/73" counts item lines. Note, pick status buttons. dropped_marks → `סימונים שנמחקו כי ההצעה השתנתה` with the list.
  An answer older than the copy on the screen is dropped (no lines, or an older `details_at`). Stale → `ההצעה השתנתה ברווחית` in the bar, no marking, and `details` at once, then with every poll; `details` again
  every 5 minutes also without a sign of change, because the list shows only the total and the comments.
  - What is left stands first (`נשארו 9 מוצרים`), and what was dealt with under it: `חסרים (2)`, `נכנס רק חלק (1)`, `כבר לוקטו (61)`, one narrow row each with ✕, ½ or ✓; a tap opens it. (Piece by piece a line that
    holds a part is not finished: it stays with what is left.) `לפי הסדר בהצעה` shows the lines as they
    stand in the quote. A line that was marked stays in its place, with the same height, as long as it or the place where it goes can be seen, and goes down when both are off the screen, or with the next scan: marking one after the
    other must not make the next one slide under the finger. For the same reason an open card down there stays in its group whatever is marked on it, until it is closed; and the heading stays (`הכול סומן`) as long as a product stands under it.
  - `לסיים את ההזמנה` (in the bar by itself once every line is marked, at the end of the list before that), and marking the quote picked, packed or delivered: when lines are not marked, goods are missing or
    partial, or two quotes are open, a window (`FinishSheet.tsx`) shows every such product with its picture and lets him mark it there; scans count there too. While a line is not marked its first button leads
    back to the picking; after that, with goods missing, to the correction, and the status is set with it. Finished with unmarked lines all the same: the bar goes on saying how many. The window takes no
    tap in its first 0.7 seconds (it comes up under the finger that pressed "finish"), and none lands on the list when it goes. A partial line has no `חסר` there: he would mean the rest, and the 8 that are in would be gone.
    It has `לשנות כמות`, which leads to its field. The chosen button pressed again puts back what was there before, but not within a second, and only his own mark. Once nothing is open, what is missing stands on top. The back button of
    the phone closes the window, and the camera.
    Marks that still wait on this phone go first (`PickStore.flush`): without a network the order is not finished, and it says so. When their answers bring something that is open (another mark of a colleague, another quantity in Rivhit), that
    is shown first. Whoever goes back to the picking before they are all there has not finished the order.
  - A manager who marks a line `חסר` reads under it `לא יחזור למלאי?` with the button `נגמר` (D-030, `FinishedButton`), as long as the product is on the site. A worker does not see it. The file of the button is fetched when the order opens; without
    it the line just says `חסר`.
  - `תיקונים קודמים`: who corrected, who approved, and the before/after table. A replaced quote opens as it is with `&old=1`; without it the user is moved to the new one.
  - A reversal opens read-only: `מסמך ביטול`, `זו לא הצעת מחיר`, the lines, and no marks, scan, note, status or correction.
  - Scan: matched locally. One scan marks the whole line (→ `picked`), and its panel opens for whoever took fewer (D-031). Already full → loud `כבר לוקטו כל ה־24, לא לשים שוב`, but not within 2 seconds: a scanner reads a box twice. He wrote before how many he took →
    nothing is changed, and it says so (`כבר לוקטו 8 מתוך 24`). Two marks that differ stand on the line → nothing is counted, and the screen goes to the question. Several matching lines → chooser, unfinished first; one answer is one line. No match → loud "הפריט לא בהצעה".
    `לסרוק יחידה־יחידה` (remembered on the device, `kt-pick-one-by-one`): the scan counts 1, and every further scan of the item adds 1 until the line is full.
  - A scanner types with 60 ms per key or less, measured by the time of the key press. Its Enter never reaches a button: a barcode that came too slowly or with a hole is not used and says loudly
    `הסריקה לא נקלטה. סרקו שוב.`, and a tapped button gives the focus back. A code with a space in it is refused as a whole: its tail could be another product.
  - A barcode that lands in a text (note of a line or of the quote, and in the editor the comments and the reason) is taken out of it and used as a scan (`noteScan.ts`). Only what looks like a code is taken; a person's words and his Enter stay. The same in the product search. While the camera is open a scan counts too, and the camera closes.
  - A picked quantity that was typed and not saved stops the next scan, loudly and with the number of its line. A tap that leads on (another line, "finish", away from the screen) saves it when it fits; when not, he stays, with
    the reason. A button of the same line overrules it. The number is the total and not an addition: once a part is in, the field says `כמה יש בסך הכול`. A typed note is saved by all of them. The note of the quote cannot be saved while nothing may be marked, and stays in its field.
  - Two workers, one line, the same mark: `quote_mark_line` answers `already: {name, mine}` instead of writing. Unless it was the phone's own mark, sent again because the answer was lost, `q-twice` says it loudly and stays until it was
    read: `זה כבר סומן במכשיר אחר. לבדוק שלא נכנס פעמיים`.
  - Cancelled in Rivhit while it is picked: `ההצעה בוטלה ברווחית. לא ללקט אותה.` in the bar. As long as nothing may be marked, every scan is answered loudly that it does not count.
  - On a phone the site header goes away with the page here, and the bar takes its place; typing or scanning into the bar does not move the list.
  - After lines moved or the page jumped by itself, a tap does nothing for 0.4 seconds (`tapGuard.ts`), here and in the editor: the second half of a double tap must not press another button.
  - Marks and notes are applied at once and go through a localStorage queue (per user and quote; one waiting entry per line, the last wins), replayed in order when the network is back,
    with a visible `N סימונים ממתינים לשליחה`. A real conflict shows both values, with the name of the other worker, and asks; the bar leads to it, to a note that two people changed, and to marks that were not saved. Before a logout the user is asked when marks or a draft wait on this phone. `QUOTE_LINE_CHANGED` / `QUOTE_REPLACED` / `QUOTE_CANCELLED`: the entry leaves the queue and is listed
    under `סימונים שלא נשמרו`; for a replaced quote the user is moved to the new one with a notice. Queued marks are never re-applied to another document automatically.
- **Correct** `?q=<number>&view=edit`: takes the lock; a live `details` must succeed before the first edit; offline, editing is allowed with a warning and the hash decides at save. `correctable.ok = false` → the reason and no editing.
  The answer to a scan, the way back from a removed product and the question "another line?" are in the bar at the bottom, on the screen wherever the page is scrolled; a scanned item that is in the quote brings its line into view.
  The server is asked once about every scanned code, at the moment of the scan: one code can stand on several products (four colours), and the quote knows only its own. When a product of the quote has it, all scans of the code together wait 2.5 seconds at most.
  Several products: he is asked which one it was, and every piece that is scanned until then counts. Two such codes wait one behind the other, and there is no review before they are answered.
  A number field shows what its line holds: a button, a scan or "undo" that changes the line takes away what was typed. An illegal number stays on the screen, red, also when its line would be filtered out, and nothing can be sent. A barcode scanned into it leaves no trace; one with a hole in it is not used and says so, and what stood in the field comes back.
  A whole barcode (its last digit fits) right behind a number that was typed is no hole: he has the scanner in his other hand, the number stays and the scan counts. In "רק מה ששיניתי" the line that was changed last stays until the next one.
  What is changed while the review is prepared is saved once more before the review opens, and a scan that is still being looked for is waited for.
  Quantity per line, remove/restore, add an item; "לעדכן כמויות לפי מה שלוקט" sets partial lines to the picked quantity and removes missing ones (unmarked lines stay as they are); price fields only with `prices`.
  The localStorage draft holds `{id, base_hash, base_lines, lines, comments, reason, version}`; the id is made before the first save; the draft is cleared only after the server confirmed that exact content.
  More of a product is marked as picked than the corrected quote will hold, on all its lines together: the review asks what is in the box, and nothing is sent before he said it. `רק מה שכתוב כאן` puts the marks right; `הכול, וצריך להחזיר למדף` leaves them, and the
  new quote says under the line what has to go back to the shelf.
  Before submit: the **before/after screen** (only changed lines, old→new, old total → new total). An item without a price: a worker sends it to a manager, whoever has `prices` sets the price first.
  - `QUOTE_SOURCE_CHANGED` → the draft stays, and the rebase screen shows what moved over and what did not, then a new review and submit. A never-saved draft is rebased locally and saved with the new hash.
  - `QUOTE_OPEN_CORRECTION` → who started it and its status; an approver can open it, a worker is told to ask a manager.
- **New** `?view=new`: customer search, products by scan/search, quantities, same review and submit.
- **Mine** `?view=mine`: quotes_mine with reject reason and new number; badge for rejected, failed, needs_attention (it follows what this screen shows, also after a cancel here); `לתקן ולשלוח שוב` (reopen, or rebase when the source changed).
- **Approvals** `?view=approvals`: waiting, sending, problems, alerts. Opening an item calls `details` for its source first. Before/after; approve / reject with a reason; withdraw an approval; retry; resolve. `source_changed` → `ההצעה השתנתה ברווחית` and no approve button.
  `two_open` items are red: `שתי הצעות פתוחות`, with both numbers. After `SOURCE_*` errors with a document, only resolve is offered.
  A source that was cancelled, closed or replaced gives that reason and `ביטול התיקון`, not an update. `חסר מחיר` → a button to set it instead of approve. A `draft` can be opened or cancelled.
  The sending status is read again with every poll, on focus, on opening an item and before an approval that says "will be sent later": when sending was turned on meanwhile, that tap approves nothing.
  The number on the tab follows at once what an opened item shows, without another question. While the new quote stands and the old one is about to be cancelled by us (`created`), nobody is told to take care of it.
  The red stop button is hidden only by a fresh answer that sending is off. An approved correction of a customer who is not allowed yet says so (here, in Mine and right after sending it).
  While `CANCEL_WAIT`: `מחכים 2 דקות ובודקים שוב, כדי לא לבטל פעמיים`; after every unclear Cancel, while the system still tries: `בינתיים לא לבטל אותה ביד`. Red "עצירת כל השליחות" button for `stop`.
- Review and approval screens mark each added line `מחיר מחירון כללי`, highlight it when the same item has another price in the quote, show products hidden on the site as `לא מוצג באתר`, warn when the customer has a discount or a price list, and warn on `duplicate_of`.
- **Settings** `?view=settings` (owner): sending on/off (turning on first shows how many approved corrections will go out, with the list), approval required, allowed customers (all / list), who has access (also a manager's leftover personal level). The team screen `/admin/team/` shows the quotes level of each person too, and can end it.
- Admin home gets a "הצעות מחיר" card; SiteHeader menu shows the entry for anyone with `view` (managers without a request; other signed-in users are asked about once per browser tab).
- The "עדכון תוכנה" button never floats over these screens: it covered buttons there.
- Sending stopped (settings or `env_off`) is always visible: "השליחה לרווחית כבויה — תיקונים נשמרים וממתינים".

## Tests

`landing/tests/quotes.test.mjs` (lib), `landing/tests/quotesEngine.test.mjs` (engine with a fake Rivhit incl. faults), `landing/tests/quotesEdge.test.mjs`
(index.ts and db.ts against the migration), all in `npm test`; `supabase/tests/quotes.test.sql` (scenario test, local Postgres 16 in /usr/lib/postgresql/16);
`landing/e2e/{mockQuotes,quotesHarness}.ts` + `landing/e2e/{quotes,quotesTraps}.offline.spec.ts`. CI: eslint `--max-warnings 33`, 0 errors, `tsc --noEmit`.

Must be covered:
- **SQL**: with the replica's default privileges, walk pg_proc for `quote*`, `my_quote_access`, `_quote*`: anon executes nothing, authenticated only the listed UI RPCs, no table is readable by either. Every UI RPC as a plain
  customer → QUOTE_FORBIDDEN. Price forgery on existing, added, removed-and-re-added and `new` lines. Customer mismatch. Repeated save/submit/approve/mark. Stale base hash. Rebase. Every CHECK. Mark moves with
  duplicates. Finish: more, less, removed, added. Settings nulls never widen. S11: every RPC on an unfinished quote, found by number and by marker. Stale marks. Access ends with the staff level and with the manager role. Names. Reversals: every filter, every RPC, a real quote with a negative total, rows from before the column.
- **Engine**: crash or timeout after EACH step and resume → never two documents from one correction, never a cancelled source without a matched new document. Source edited between New and Cancel; lost claim; -107 with and
  without a document; several matches; S1 flipping between New and Cancel; env off; each resolve outcome and mismatch; `failed` never with a document. The fake Rivhit behaves like L1–L3: names joined and filled from the card, a reversal for every Cancel,
  no refusal of a second Cancel, a Cancel that lands late. Never two reversals from one correction; a correction of a corrected quote; names with several spaces and of one word; the new quote cancelled by hand, then resolve;
  after every random run a person can still close what is left.
- **e2e**: answer lost after commit then retry (save and mark), offline marks and replay, scan on a multi-unit line, source changed → rebase, replaced quote, reject → fix → submit again; no answer to the Cancel; a reversal in the list, by number and in the editor.
  `quotesTraps`: two open quotes on every screen, slow and broken scans after a tap, double taps, scans while the page is scrolled, unsent drafts, a phone that is passed on, stale lines, sending turned on meanwhile, no price, someone leaves.
