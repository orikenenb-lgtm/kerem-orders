# quotes: price quotes ↔ Rivhit

Reads Rivhit's price quotes for `/admin/quotes/` and sends approved corrections.
The binding spec is `docs/quotes/CONTRACT.md`. The schema is `supabase/2026-12-quotes.sql`.

| file | what |
|---|---|
| `engine.ts` | All the logic, pure. A correction = a new quote, read back and compared, then the old one is cancelled. |
| `rivhit.ts` | The only file that knows Rivhit's URLs and the token. 20 s timeout, about 187 calls a minute. |
| `access.ts` | Which permission each action needs, and what the cron secret opens. |
| `db.ts` | The database side, as the service role. All changes go through the SQL functions. |
| `index.ts` | `Deno.serve`: who is calling, checking the request, the actions, one log line. |

## Deploy

1. `2026-11-staff-access.sql` and `2026-12-inventory-server-sync.sql` must already be live.
2. Deploy the function with JWT verification **on**: `supabase functions deploy quotes`.
3. Apply `2026-12-quotes.sql`. Its cron jobs start at once: list sync every 5 minutes, sender every 2, nightly full sync and audit at 01:30 UTC.
   The first time it also asks for the full list at once, so the function must already be there (step 2).

The page asks for the region of the database (Sydney, `EDGE_REGION` in `landing/app/admin/quotes/components/api.ts`). Started near the phone, in Europe,
the function made about seven trips to Sydney to open one quote. A new request header must be allowed here (`cors` in `index.ts`) **before** the site sends it.

Sending ships **off**, and only customer 367 is allowed. Turn it on in the settings screen, as `docs/quotes/OPERATIONS.md` says.

## What Rivhit does that you would not expect

Checked live, contract "Verified live": the customer's name must be sent in two parts (L1), cancelling a quote makes another document
that is not a quote (L2, `isReversal`), and a second cancel is accepted and makes one more (L3, `CANCEL_SETTLE_MS`).

## Environment

| var | meaning |
|---|---|
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY` | Provided by Supabase. |
| `QUOTES_RIVHIT_WRITES` | Emergency stop. Unset or `on` = follow the settings screen. **Anything else** (`off`, `false`, a typo) = nothing is sent. |

The Rivhit token comes from `_get_rivhit_token()`, and the cron secret from `_get_inventory_cron_secret()`.

## Stopping everything

- The red button in the approvals screen (`quotes_stop`), or
- `update public.quote_settings set writes_enabled = false where id = 1;`, or
- `QUOTES_RIVHIT_WRITES=off` in the function's secrets.

The two database switches are read again right before every New and every Cancel. The secret is read once, at the start of a request: a run that is
already going (up to two minutes) goes on. So press the red button first. A correction stopped halfway stays
`unknown` or `created` and goes on when sending is back. `created` means two open quotes, so look at those first:

```sql
select id, source_number, new_number, status, last_error from public.quote_corrections
where status in ('unknown', 'created', 'needs_attention');
```

## Actions (POST `{action, ...}`)

A signed-in user:

| action | permission | answer |
|---|---|---|
| `status` | view | `{writes_enabled, approval_required, allowed: 'all'\|'list', env_off}` |
| `details {number}` | view | `{quote: QuoteGet, correctable: {ok, reason}, dropped_marks}`. Under 15 s old = no call to Rivhit. |
| `refresh_list` | view | `{ok, refreshed}`. `refreshed: false` = the list is under 30 s old. |
| `send {correction_id}` | approve | `{id, status, last_error, new_number, stopped?}` |
| `resolve {correction_id, outcome, note, expected_version, searched?}` | approve | `{id, status, new_number}`. Never writes to Rivhit. An error with `confirm: "searched"` = ask the person to search, then call again with `searched: true`. |

`send` answers 200 whenever the run ended in an orderly way, also when nothing was sent: look at `status` and
`last_error`. `stopped: 'not_claimed'` = another run has it, or it is already finished. Asking twice is safe.

pg_cron, with header `x-inventory-cron`: `sync_list {full?}`, `run_due`, `audit`. The secret opens nothing else.

Live reads are limited to 30 a minute per person. Errors are `{error: CODE, message: <Hebrew>}` with a 4xx/5xx status.

## Logs

One JSON line per request with `evt: "quotes"`: `by` (user / cron), `action`, `outcome`, counts, `ms`. No names, documents or
secrets. `outcome: "exception"` comes with `where` and `code` when the database refused.

## Tests

```
cd landing
node tests/quotesEngine.test.mjs   # the engine against a fake Rivhit, with faults
node tests/quotesEdge.test.mjs     # index.ts and db.ts, checked against the migration's tables, functions and grants
```
