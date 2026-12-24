# Price quotes: how to run it

For the owner and whoever supports the system. Rules: `CONTRACT.md`. Function details: `supabase/functions/quotes/README.md`.

## Install (once)

1. `2026-11-staff-access.sql` and `2026-12-inventory-server-sync.sql` are already live. `customers` has `rivhit_id, name, city, phone, discount_percent, price_list_id, agent_id, is_active`.
2. Deploy the edge function `quotes` with JWT verification **on**.
3. Apply `supabase/2026-12-quotes.sql` as one transaction (the Supabase editor and migrations do that; `psql` needs `-1`). Its cron jobs start at once. Sending stays **off**.
   The first time it also loads all quotes since 2025 at once. After about 10 minutes `select count(*) from public.quotes;` should say about 3,600.
   If it says only a few hundred, the older ones are missing from the search until the night job (01:30 UTC). To load them now: `select public.quotes_cron_tick('nightly');`
4. Publish the site. Give workers access in **הצעות מחיר → הגדרות**.

Search, picking and preparing corrections work from here on. Nothing is written to Rivhit yet.

**Applying the SQL file again** (an update): in a quiet hour, with sending stopped. It locks each table for a moment. `deadlock detected` = nothing was changed, run it once more.

## Pilot, before sending is turned on

How Rivhit really behaves was checked on 2026-12-23 on test customer **367** (contract, "Verified live"). Now the whole system, on that customer only:

Settings → sending on, allowed customers `367`. Make one correction with fewer, one with more, one with a removed and one with an
added item, plus one new quote, and correct one of the new quotes again. In Rivhit check: the new quote is right **and the customer's name is
not doubled**, the old one is cancelled **once** (one `ביטול הצעת מחיר מספר …` for it), stock did not move. Then add a few
real customers, and only after some quiet days "all customers".

Run on 2026-12-23 on customer 367 with the live system (quotes 7755-7762): a new quote; a correction with fewer, more, a removed and an added item; a
correction of a quote written in Rivhit with discounts, a double item, a text line, an order number and an address of its own; sending off; the stop button;
a customer who is not allowed; a quote cancelled in Rivhit after the approval; the night check. All as designed, one cancel each, stock did not move.
Done through the database and the server, not by tapping the screens: the first person on a real phone should repeat one correction on 367.

## Stop and start

| what | how |
|---|---|
| Stop now | Approvals screen → red **עצירת כל השליחות** (managers and approvers) |
| Stop, screen not working | `update public.quote_settings set writes_enabled = false where id = 1;` |
| Stop at the server, whatever the screen says | function secret `QUOTES_RIVHIT_WRITES=off` |
| Start again | the owner, in settings. The screen lists what will go out first. The secret must be unset or `on`. |
| Remove the screens | `ff_quotes: false` in `landing/lib/featureFlags.ts`, publish |
| Remove everything | rollback in the header of the SQL file. **Deletes all marks and corrections.** Stop sending and wait 10 minutes first. |

**Somebody leaves.** Team screen (**ניהול → ניהול הרשאות**) → **ללא הרשאה** ends everything, the quotes too. Someone who has only the quotes has no level there:
the same row shows `הצעות מחיר: …` with the button **הסרת הגישה להצעות**. It works at once, also on a phone that is still signed in.

Stopping never loses work. One call that is already on its way to Rivhit is not taken back.
After a stop, look for red items: they may have two open quotes. Nobody gets a message by phone or email: a manager sees them on the admin home, on the
quotes list and as a number on **אישורים**. Open one of these every day.

## What a cancel leaves in Rivhit

Rivhit never deletes a quote. Cancelling one adds another document with the next number, the same lines and negative prices, and the comment
`ביטול הצעת מחיר מספר …`. That is normal. Our lists never show it; opened by its number it says `מסמך ביטול`.
Two of them for one quote mean that it was cancelled twice, e.g. by a person and by the system in the same moment. The customer's quotes are still right.

## What each status means

| status | meaning | what to do |
|---|---|---|
| `draft` | being prepared | nothing |
| `submitted` | waits for a manager | approve or send back |
| `rejected` | sent back with a reason | the worker taps **לתקן ולשלוח שוב** |
| `approved` | will be sent within 2 minutes | nothing. If it stays: sending is off or the customer is not allowed, and the screen says which |
| `sending` | being sent now | wait. After 10 minutes another run takes over |
| `unknown` | Rivhit did not answer; maybe a quote was made | wait, the system looks for it by itself |
| `created` | **two open quotes**: the new one exists, the old one is not cancelled yet | do not deliver both. The system keeps trying. Until it is over the new quote cannot be picked or corrected |
| `needs_attention` | the system stopped; a person decides | see below |
| `failed` | stopped, and nothing was made in Rivhit | read the reason, then try again or fix |
| `done`, `cancelled` | finished | nothing |

## Problems

| what you see | what to do |
|---|---|
| ההצעה השתנתה / נסגרה / בוטלה ברווחית, nothing made | Changed: open the correction, check what moved over, submit again. Closed or cancelled: cancel the correction. |
| ההצעה החדשה לא זהה למה שאושר | Open **מה שונה**. Decide which quote stays, cancel the other **in Rivhit**, then **טיפלתי ברווחית**. |
| ההצעה הישנה כבר בוטלה, אבל ההצעה החדשה לא זהה | Someone changed or cancelled the new quote before the system was done. Only one quote is open. Open **מה שונה**. Put it right in Rivhit and tap **לנסות שוב**, or if it is right as it is: **טיפלתי ברווחית** → the new one stays. |
| ההצעה הזאת נוצרה מתיקון אחר שעוד לא הסתיים | Finish that correction first (it is in the approvals), then this one. |
| מחכים 2 דקות ובודקים שוב | Rivhit did not confirm the cancel. The system looks again by itself. **Do not cancel anything by hand before that.** |
| רווחית לא אישרה שההצעה הישנה בוטלה | While it says `ננסה שוב לבד`: wait. When it says `דורש טיפול`: **לנסות שוב**, or cancel the old one in Rivhit if it is still open, then **טיפלתי ברווחית** → the new one stays. |
| נמצאו כמה הצעות מאותו תיקון | Cancel the extra ones in Rivhit until at most one is open, then **טיפלתי ברווחית**. |
| ההצעה כבר נשלחה אבל לא נמצאה | Rivhit says that it made the quote. Search in Rivhit by the date and the sum on the screen, also at other customers. Found: cancel it there. Then, 10 minutes after sending, **טיפלתי ברווחית** → the old one stays, and tick that you searched. |
| שתי ההצעות מבוטלות ברווחית | **טיפלתי ברווחית** → `אף אחת לא נשארת`. If the customer needs a quote, make a new one. |
| "המצב ברווחית לא מתאים" on **טיפלתי** | The message says which quote is still open. Fix that in Rivhit and tap again. From this moment the system waits for you: it does not go on by itself. |
| חסר מחיר | A worker added a product that has no price in the catalogue. **לקביעת המחיר החסר**, then approve. |
| ההצעה בוטלה / נסגרה ברווחית, before the approval | There is nothing to send: **ביטול התיקון**. |
| רווחית לא ענתה | Try later. After 5 tries it stops as `failed` or `needs_attention`. |
| אי אפשר להעתיק את ההצעה הזאת | The quote has something we do not copy (discount on the whole quote, other currency). Correct it in Rivhit. |
| A correction cannot move to a changed quote because its customer changed | Cancel it and start again. |
| Alert `… שונתה ברווחית אחרי שהתיקון הוכן …` | The office changed the old quote in the last moment before it was cancelled. The new quote does not have that change. **מה שונה** shows it; add it to the new quote if it is needed. |
| Alert `לא הכול עבר …` | The old quote had a reference (אסמכתא) of its own, or Rivhit did not take its address or phone. Look at the old quote in Rivhit and add it to the new one there. |
| Alert `נמצאה ברווחית הצעה פתוחה …` | The customer may have two quotes. Cancel the one that is not needed, in Rivhit. |
| Alert after the night check | Someone changed or cancelled the new quote in Rivhit, or the old one is open again. Check, fix, tap **טופל** with a note. |
| סימונים ממתינים לשליחה | The phone has no connection. Keep the browser data; they go out by themselves when the quotes page is open and online. |
| סימונים של עובד אחר במכשיר הזה | He signed out before they were sent. Only he can send them: he signs in on this phone again. |
| ההצעה השתנתה ברווחית, no buttons on the lines | The new lines are being loaded. Without an answer from Rivhit nobody marks by the old quantities. |
| הסריקה לא נקלטה | The scanner sent the code too slowly or with a gap. Scan again. If it happens often: bring the scanner closer, or charge it. |
| בשורה … יש כמות שלא נשמרה | A picked quantity was typed and not saved, and the next item was scanned. The scan was not counted. **שמירה** (or delete the number), then scan again. |
| ההצעה בוטלה ברווחית. לא ללקט אותה | Somebody cancelled the quote in Rivhit during the picking. Marks from then on do not count. Ask the office before the goods go back to the shelf. |
| כמה מוצרים עם אותו קוד; המוצר שסרקתם עוד לא נוסף | One barcode stands on several products (colours of one toy). Choose the one in your hand; every piece that was scanned meanwhile is counted. Until then the correction cannot go on to the review. |
| A worker does not see the menu entry | Close the site and open it again, or use the link from settings. |

Known limits. An edit of the old quote in Rivhit between our last check and its cancellation (seconds; minutes when Rivhit is slow) is not in the new quote: an alert says so.
The new quote is checked once more before the correction is called done; a change after that is found by the night check.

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
