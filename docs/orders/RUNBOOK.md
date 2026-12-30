# Orders into Rivhit

How an order reaches Rivhit, what is seen when it does not, and how to stop or undo it. The rules are in the head of
`supabase/functions/rivhit-push/engine.ts` (R1 to R6), the database part in `supabase/2026-12-orders-for-customers.sql` and, on top of it, `supabase/2026-12-order-prices-and-new-customers.sql`.

An order that a customer made himself waits for the approval of a manager before any of this: `docs/orders/LINK.md`. After
`supabase/2026-12-customer-link.sql` the two files above are not run again: it replaces some of their functions.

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

## A price by hand

`order_items.manual_price = true` on a line that a manager wrote: any price from 0 (a gift) to 1,000,000, at most 2 decimals.
From anybody else the flag is dropped and the price is checked as always. Whole packs and hidden products are checked for everybody.

## A customer who has no card yet

A manager may order for `orders.new_customer` (name, and if known phone, city, VAT number) instead of a card. The prices are the
general ones. `rivhit-push` finds or opens the card, writes its number into `rivhit_customer_id`, and then the order is like any other.
The rules are in the head of `supabase/functions/rivhit-push/card.ts` (C1 to C4). They count for an account without a card too.

- He is looked for in our copy of the cards and then in Rivhit itself (`Customer.List`), by VAT number, phone, then name. The same name
  with another phone or VAT number is somebody else. The order then shows the name of the card it is on.
- Rivhit does not answer: nothing is asked for, the order waits.
- The card was asked for without a clear answer (`push_customer_at`, `push_card_keys`): no second one for him, from any order, before
  the cards were read from Rivhit again at least 10 minutes later. The text on the order says so. Nobody has to do anything.
- Rivhit refuses the card: the order is `refused`. Choose an existing card for it, or press "שליחה עכשיו" after the repair.
- A VAT number that cannot be one (not 8 or 9 digits) is not sent as such. It stands in the comment of the new card.

Refused by the database: `ORDER_BAD_NEW_CUSTOMER` (no name), `bad price …` (a price by hand that is out of range).

## The mail when Rivhit goes away and comes back

`rivhit_alert_tick()` looks every 5 minutes. Two failed syncs in a row (the same rule as the line on the management page) are one mail.
The first good sync after that is one more, with the number of orders that had waited and went in. It leaves when they are all in, half
an hour after the return at the latest. What was told stands in `public.rivhit_alerts`; the last row is what the owner knows. A mail is
written down before it leaves, so one that got lost on the way is not sent again. The address is the one of new orders. Without an address
nothing is sent and nothing is written down.

## Putting it up, in this order

1. `supabase/2026-12-orders-for-customers.sql` on the database (staging in a rolled-back block first). It holds no address and no key.
   The old function and the old site go on working with it.
2. `update public.order_push_settings set notify_email = '…';` (by hand: the repository is public).
3. The function `rivhit-push`, pinned to the commit, `verify_jwt` off as before (it checks the user itself).
4. Only then the job: `select cron.schedule('orders-push-2m', '*/2 * * * *', 'select public.orders_cron_tick()');`
5. The site.

The second part (prices by hand, new customers, the mail), when the first is up:

1. `supabase/2026-12-order-prices-and-new-customers.sql`. The live page and the live function go on working with it. An order with
   `new_customer` is not given to a function that does not know it. Do not run the first file again after this one: it would put the old
   functions back.
2. The function `rivhit-push`, with the new file `card.ts`. Not before 1: it could not take any order (they would wait, nothing is lost).
3. The job: `select cron.schedule('rivhit-alert-5m', '3-59/5 * * * *', 'select public.rivhit_alert_tick()');`
   If Rivhit is away at that moment, the first mail leaves within 5 minutes.
4. The site, last: only it writes `manual_price` and `new_customer`.

## Stop

- The automatic sending: `select cron.unschedule('orders-push-2m');`. Orders are still stored, and still sent once by the page.
- The mails about Rivhit: `select cron.unschedule('rivhit-alert-5m');`.
- The second part back: the site first. Then the function may go back too: orders for new customers wait until it is up again, or until a
  manager chooses a card for them. The SQL stays.
- Back: the site (revert), the job, the function (the version before is in Supabase, version 1). The new columns can stay: nothing old reads them.

## Look

```sql
select push_state, count(*), min(created_at) from public.orders where rivhit_doc_id is null and status <> 'cancelled' group by 1;
-- Orders that wait for a new card, and since when it was asked for:
select id, push_state, push_customer_at, rivhit_error from public.orders where new_customer is not null and rivhit_customer_id is null and status <> 'cancelled';
-- What the owner was told about Rivhit:
select * from public.rivhit_alerts order by id desc limit 5;
```
