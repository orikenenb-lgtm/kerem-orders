# A customer orders by himself, from a personal link

Why: D-049 in `docs/DECISIONS.md`. The database part is `supabase/2026-12-customer-link.sql`, the door `supabase/functions/customer-link`,
the page `landing/app/go`. How an order reaches Rivhit after the approval: `docs/orders/RUNBOOK.md`.

## The way of a link

1. A manager opens the card of a customer and presses "קישור אישי להזמנה". `customer_link_new` makes a secret of 192 random bits, stores its
   hash and gives the secret back, this once. The manager sends it by WhatsApp or copies it.
2. The customer opens `/go/#<secret>`. The page takes the secret out of the address and asks `customer-link`.
3. The function finds the card. If the card has a customer account, that one (the oldest, whose prices the orders have). If not, it makes one:
   no password, an address in the reserved domain `phone.kerem-toys.invalid`, bound to the card by `customer_link_bind`.
4. It asks Supabase Auth for a one-time token (`generateLink`, no mail is sent), looks once more whether the link is still good
   (`customer_link_ready`), and gives the token to the page. The page redeems it (`verifyOtp`). From here on it is an ordinary session.
5. Later openings go to the same account. Whoever is signed in already just goes on.

## The way of his order

`orders.approval` is `waiting` from the first moment, whatever his page sends. `orders_push_due` and `orders_push_claim` do not give it out, so
neither the page, the job nor "שליחה עכשיו" can send it, also with the `rivhit-push` from before. The owner gets the mail about a new order,
with "מחכה לאישור שלכם". In ניהול ← הזמנות it stands first, with "אישור" and "לא לאשר". Approved: it goes to Rivhit at once, like every order. Declined: it
is also `cancelled`. An answer is given once and cannot be taken back; the customer orders again.

This is true for EVERY customer, also one who signs in with a password.

## Somebody who should not have it has the link

He can order in the name of the customer (a manager has to approve), and see that customer's prices, orders and usual products. Nothing else:
no debts, no other customer, no other card. Card → "ביטול כל הקישורים" ends:

- every link of the card, also one that is being opened in that second;
- every session of the account, also the customer's own (he signs in again);
- a one-time token that was not used yet;
- a password, address, Google sign-in or second factor that was set since a link was opened first. If the customer had a password of his own
  and it was changed meanwhile, it is ended too, and the screen says that he has to choose a new one ("שכחתי סיסמה", or by hand for a phone account).

What stays for up to an hour: a token that the browser holds already goes on READING what it could read (its life is one hour, and the
database does not ask about it). It orders nothing (`SESSION_ENDED`) and `my_usual` says nothing.

An account that a link opened and that becomes an agent, a manager or a worker, or gets another card, loses all its sessions at that moment.

## Limits

20 wrong secrets from one sender in 10 minutes, 30 sign-ins with one link in an hour, 50 living links for a card, 20 orders of a customer in an
hour. An error of the database is always a no.

## Putting it up, in this order

1. `supabase/2026-12-customer-link.sql`, on staging in a rolled-back block first. It stops by itself if `postgres` may not end sessions there. After
   it, do not run `2026-12-orders-for-customers.sql` or `2026-12-order-prices-and-new-customers.sql` again. **From this moment the orders of
   customers wait for an approval**, and only the site of step 4 has the buttons. So the steps follow one after the other. For one that comes in
   between: `select public.order_approve(...)` cannot be used in the SQL editor (it asks who the manager is); it waits for the site.
2. The function `rivhit-push`, `verify_jwt` as before. Not before 1.
3. The function `customer-link`, with `rivhit-express/lib.ts` beside it, `verify_jwt` **off** (`supabase/config.toml` has it). It needs no new secret.
4. The site.
5. Try it with a card of our own: make a link, open it in a private window, order, decline.

In Supabase Auth nothing has to be changed. The one-time token uses the email provider, which is on, and its life is the "Email OTP expiration" there.

## Stop

- No more sign-ins by link: `update public.customer_links set cancelled_at = now() where cancelled_at is null;` (sessions stay), or take the function down: the page then says "לא הצלחנו להתחבר" with the telephone.
- One customer, with his sessions: the button on his card.
- No approval any more, everything goes as before: run `2026-12-order-prices-and-new-customers.sql` again, and its `orders_push_due` out of
  `2026-12-orders-for-customers.sql`. **First answer every order that waits**, or they all go to Rivhit:
  `select id, customer_name, total from public.orders where approval = 'waiting' and status <> 'cancelled';`
  Then drop the trigger of the lines: `drop trigger trg_order_item_of_customer on public.order_items;`
- Back: the site (revert), then the functions, then the SQL as above. The new columns and tables can stay.

## Look

```sql
select approval, count(*) from public.orders where approval is not null group by 1;
-- Living links by card, and who signed in with one in the last hour that it was used:
select rivhit_id, count(*), max(created_at), max(hour_at) from public.customer_links where cancelled_at is null group by 1 order by 2 desc;
-- Somebody who tries secrets:
select at, sum(n), count(*) from public.customer_link_misses group by 1 order by 1 desc limit 10;
```

## Tests

`supabase/tests/customer-link.test.sql` (rules and rights), `supabase/tests/customer-link-race.sh` (two at the same moment), `landing/tests/customerLink.test.mjs`
(the function), `landing/tests/orderApproval.test.mjs` (`rivhit-push`), `landing/e2e/link.offline.spec.ts` and `usual.offline.spec.ts` (the screens).
