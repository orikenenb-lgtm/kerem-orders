# Price quotes: how to run it

For the owner and whoever supports the system. Rules: `CONTRACT.md`. Function details: `supabase/functions/quotes/README.md`.

## Install (once)

1. `2026-11-staff-access.sql` and `2026-12-inventory-server-sync.sql` are already live. `customers` has `rivhit_id, name, city, phone, discount_percent, price_list_id, agent_id, is_active`.
2. Deploy the edge function `quotes` with JWT verification **on**.
3. Apply `supabase/2026-12-quotes.sql`. Its cron jobs start at once. Sending stays **off**.
4. Publish the site. Give workers access in **הצעות מחיר → הגדרות**.

Search, picking and preparing corrections work from here on. Nothing is written to Rivhit yet.

## Pilot, before sending is turned on

On test customer **367** only. All must pass:

- `Details.currency_id` of a normal quote is `1`, `NIS` or `ILS`. Otherwise every correction is refused.
- `Document.List` with no match returns an empty list, not an error.
- `Document.List` finds a quote by number over a wide date range.
- `check_only` creates no document and does not use up a `request_reference`.
- The rest of the list "NOT yet verified live" in the contract.

Then: settings → sending on, allowed customers `367`. Make one correction with fewer, one with more, one with a removed and one with an
added item, plus one new quote. In Rivhit check: the new quote is right, the old one is cancelled, stock did not move. Then add a few
real customers, and only after some quiet days "all customers".

## Stop and start

| what | how |
|---|---|
| Stop now | Approvals screen → red **עצירת כל השליחות** (managers and approvers) |
| Stop, screen not working | `update public.quote_settings set writes_enabled = false where id = 1;` |
| Stop at the server, whatever the screen says | function secret `QUOTES_RIVHIT_WRITES=off` |
| Start again | the owner, in settings. The screen lists what will go out first. The secret must be unset or `on`. |
| Remove the screens | `ff_quotes: false` in `landing/lib/featureFlags.ts`, publish |
| Remove everything | rollback in the header of the SQL file. **Deletes all marks and corrections.** Stop sending and wait 10 minutes first. |

Stopping never loses work. One call that is already on its way to Rivhit is not taken back.
After a stop, look for red items: they may have two open quotes.

## What each status means

| status | meaning | what to do |
|---|---|---|
| `draft` | being prepared | nothing |
| `submitted` | waits for a manager | approve or send back |
| `rejected` | sent back with a reason | the worker taps **תקן ושלח שוב** |
| `approved` | will be sent within 2 minutes | nothing. If it stays: sending is off or the customer is not allowed |
| `sending` | being sent now | wait. After 10 minutes another run takes over |
| `unknown` | Rivhit did not answer; maybe a quote was made | wait, the system looks for it by itself |
| `created` | **two open quotes**: the new one exists, the old one is not cancelled yet | do not deliver both. The system keeps trying |
| `needs_attention` | the system stopped; a person decides | see below |
| `failed` | stopped, and nothing was made in Rivhit | read the reason, then try again or fix |
| `done`, `cancelled` | finished | nothing |

## Problems

| what you see | what to do |
|---|---|
| ההצעה השתנתה / נסגרה / בוטלה ברווחית, nothing made | Changed: open the correction, check what moved over, submit again. Closed or cancelled: cancel the correction. |
| ההצעה החדשה לא זהה למה שאושר | Open **מה שונה**. Decide which quote stays, cancel the other **in Rivhit**, then **טיפלתי ברווחית**. |
| ההצעה הישנה לא בוטלה | Cancel the old one in Rivhit, then **טיפלתי ברווחית** → the new one stays. Or **לנסות שוב**. |
| נמצאו כמה הצעות מאותו תיקון | Cancel the extra ones in Rivhit until at most one is open, then **טיפלתי ברווחית**. |
| ההצעה כבר נשלחה אבל לא נמצאה | Search the customer in Rivhit for an order number that starts with `KT-`. Found: keep one. Not found: 10 minutes after sending, **טיפלתי ברווחית** → the old one stays. |
| "המצב ברווחית לא מתאים" on **טיפלתי** | The message says which quote is still open. Fix that in Rivhit and tap again. |
| רווחית לא ענתה | Try later. After 5 tries it stops as `failed` or `needs_attention`. |
| אי אפשר להעתיק את ההצעה הזאת | The quote has something we do not copy (discount on the whole quote, other currency). Correct it in Rivhit. |
| A correction cannot move to a changed quote because its customer changed | Cancel it and start again. |
| Alert after the night check | Someone changed or cancelled the new quote in Rivhit, or the old one is open again. Check, fix, tap **טופל** with a note. |
| סימונים ממתינים לשליחה | The phone has no connection. Keep the browser data; they go out by themselves when the quotes page is open and online. |
| A worker does not see the menu entry | Close the site and open it again, or use the link from settings. |

Known limit: an edit of the old quote in Rivhit in the second between our last check and its cancellation is lost.

## For support

```sql
-- stuck or risky
select id, source_number, new_number, status, attempts, last_error, updated_at from public.quote_corrections
where status in ('sending', 'unknown', 'created', 'needs_attention', 'failed') order by updated_at;
-- the story of one correction
select at, actor_name, kind, detail from public.quote_events where correction_id = '<id>' order by id;
-- are the cron jobs there
select jobname, schedule, active from cron.job where jobname like 'quotes-%';
```

Function logs: one JSON line per request, `evt: "quotes"`. Never edit `quote_corrections` by hand: `new_started_at`, `request_ref` and
`order_marker` are what prevents a second quote.
