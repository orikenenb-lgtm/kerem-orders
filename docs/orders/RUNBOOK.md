# Orders into Rivhit

How an order reaches Rivhit, what is seen when it does not, and how to stop or undo it. The rules are in the head of
`supabase/functions/rivhit-push/engine.ts` (R1 to R6), the database part in `supabase/2026-12-orders-for-customers.sql`.

## The way of one order

1. The site stores the order and its lines. From here on it cannot be lost.
2. The page calls `rivhit-push` (`push_order`) at once. If the page is closed or Rivhit does not answer, `pg_cron`
   (`orders-push-2m`) goes on: after 2, 2, 4, 8 and then every 15 minutes, without an end.
3. `orders.push_state` says where it stands:

| State | Meaning | Who acts |
|---|---|---|
| `waiting` | not sent, or Rivhit was not there | nobody |
| `unsure` | sent without a clear answer. It is looked for by its mark (`push_marker`, in Rivhit the field "order") and goes again only when it is not there, 10 minutes after the last try at the earliest | nobody |
| `refused` | Rivhit said no, in its own words (`rivhit_error`) | a manager: repair, then "שליחה עכשיו" |
| `stuck` | Rivhit says it has it, and it is not to be found | a manager looks in Rivhit |
| `sent` | `rivhit_doc_id` is the number of the quote | nobody |
| empty | from before the queue. Never sent by itself. "בדיקה ושליחה" looks for it by day, sum and comment first | a manager |

`push_note` is filled when the document stands under another customer in Rivhit than here. Nothing repairs that by itself.

## Putting it up, in this order

1. `supabase/2026-12-orders-for-customers.sql` on the database (staging in a rolled-back block first). It holds no address and no key.
   The old function and the old site go on working with it.
2. `update public.order_push_settings set notify_email = '…';` (by hand: the repository is public).
3. The function `rivhit-push`, pinned to the commit, `verify_jwt` off as before (it checks the user itself).
4. Only then the job: `select cron.schedule('orders-push-2m', '*/2 * * * *', 'select public.orders_cron_tick()');`
5. The site.

## Stop

- The automatic sending: `select cron.unschedule('orders-push-2m');`. Orders are still stored, and still sent once by the page.
- Back: the site (revert), the job, the function (the version before is in Supabase, version 1). The new columns can stay: nothing old reads them.

## Look

```sql
select push_state, count(*), min(created_at) from public.orders where rivhit_doc_id is null and status <> 'cancelled' group by 1;
```
