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

**For which card.** The approval writes the card of the account on the order (`rivhit_customer_id`), and from then on it does not matter what the
customer writes into his profile or whom his account is linked to. An account without a card cannot be approved: the manager first presses
"בחירת לקוח" or "לקוח חדש". "לקוח חדש" is refused when a card with this telephone, VAT number or name is there (the customer may have written those
of somebody else); then the manager chooses it by himself. It knows the cards of the last sync: a card that the office opened in Rivhit since
then, with the same telephone, is found by `rivhit-push` and taken, and its name stands on the order. The choice is for this order. For good:
link the account in ניהול ← לקוחות.

A manager approves what he saw: the lines, the sum and for whom. When another manager changed one of them meanwhile, he is told and looks again.

**The mail.** The page asks for it. When it was closed too soon, or the mail did not leave, the job does it, from a minute after the order
(`orders_to_tell`, every 2 minutes with `orders-push-2m`; after a mail that did not leave, 15 minutes later).
When the mail service gave no clear answer, the mail may have left and comes again: after 15, 30, 45, 60 and 75 minutes, 6 mails at the most.

**Orders of customers from before the SQL** (`approval` is null) go out as before, and take no more lines from him. Those that were
cancelled or have no line become `declined` and never go, except one that may be in Rivhit already (it was asked for, without an answer).

## Somebody who should not have it has the link

He can order in the name of the customer (a manager has to approve), and see that customer's prices, orders and usual products. Nothing else:
no debts, no other customer, no other card. Card → "ביטול כל הקישורים" ends:

- every link of the card, also one that is being opened in that second;
- every session of the account, also the customer's own (he signs in again);
- a one-time token that was not used yet;
- a password, address, Google sign-in, second factor, passkey or consent to another app that was given since a link was opened first. If the customer had a password of his own
  and it was changed meanwhile, it is ended too, and the screen says that he has to choose a new one ("שכחתי סיסמה", or by hand for a phone account).

What stays for up to an hour: a token that the browser holds already goes on READING what it could read (its life is one hour, and the
database does not ask about it). It orders nothing, adds nothing to an order and changes nothing in the profile (`SESSION_ENDED`), and `my_usual` says nothing.

A sign-in that Supabase Auth had begun in that second may still get a session. The job looks every 2 minutes and ends it, with a password, an
address or a Google sign-in that it set, also when he signed out again by himself. So a password that the customer chooses in the first 4 minutes
after the cancelling is taken back too: he chooses it once more. Pressing "ביטול כל הקישורים" again always ends all sessions of the account.

Somebody else signed up meanwhile with the address that the account had: the account gets an address that nobody can use, and no password. He
comes in by a new link.

An account that gets another card loses all its sessions at that moment; a token that is out already reads the prices of the new card for up to
an hour. **An account that a link opened never becomes an agent, a manager or a worker**, until an hour after "ביטול כל הקישורים": its token
would be one of a manager. The manager reads: open a new account for him.

## Limits

20 wrong secrets from one sender in 10 minutes, 30 sign-ins with one link in an hour, 50 living links for a card, 20 orders of a customer in an
hour. An error of the database is always a no.

## Putting it up, in this order

1. `supabase/2026-12-customer-link.sql`, on staging in a rolled-back block first. It stops by itself if `postgres` may not end sessions there, or
   if row security would hide them from it. **All of it in one transaction, with `set local lock_timeout = '3s'` before it** (the file cannot say
   that itself: it has no `begin` and no `commit`, and needs none, so it also runs inside a `do` block). It locks `orders`, `order_items`,
   `profiles`, `staff_access` and `quote_access` until the end of the transaction. A lock timeout: nothing has changed, run it again. After it, do not run `2026-12-orders-for-customers.sql` or `2026-12-order-prices-and-new-customers.sql` again. **From this moment the orders of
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

## Back: no approval any more, everything goes as before

In this order. The SQL is first: the moment the buttons are gone, no order may wait for them any more.

1. Answer every order that waits, on the site:
   `select id, customer_name, total from public.orders where approval = 'waiting' and status <> 'cancelled';`
2. Right after it the SQL, in one transaction: all of `2026-12-order-prices-and-new-customers.sql` again, and then this. What was declined never goes; what
   came in after step 1 goes only when a manager presses "שליחה עכשיו".

<!-- back: supabase/tests/customer-link-race.sh runs this block -->
```sql
-- As in 2026-12-orders-for-customers.sql.
create or replace function public.orders_push_due() returns setof uuid
language sql stable security definer set search_path to 'public' as $$
  select o.id from public.orders o
  where o.rivhit_doc_id is null and o.push_state in ('waiting', 'unsure') and o.status <> 'cancelled'
    and o.push_next_at <= now() and (o.push_lease is null or o.push_lease <= now())
    and exists (select 1 from public.order_items i where i.order_id = o.id)
  order by o.created_at, o.id limit 50
$$;
drop trigger if exists trg_order_item_of_customer on public.order_items;
update public.customer_links set cancelled_at = now() where cancelled_at is null;
update public.orders set push_state = null where approval in ('waiting', 'declined') and rivhit_doc_id is null;
update public.orders set push_told_at = now() where approval = 'waiting' and push_told_at is null; -- or the job starts for them for ever
```

3. The functions: `rivhit-push` from before, and `customer-link` down.
4. The site (revert).

The new columns, tables and the other triggers can stay: whoever came in by a link is still signed in, and still must not become a manager.
One customer out: "ביטול כל הקישורים" on his card, before step 4.

## Look

```sql
select approval, count(*) from public.orders where approval is not null group by 1;
-- Living links by card, and who signed in with one in the last hour that it was used:
select rivhit_id, count(*), max(created_at), max(hour_at) from public.customer_links where cancelled_at is null group by 1 order by 2 desc;
-- Somebody who tries secrets:
select at, sum(n), count(*) from public.customer_link_misses group by 1 order by 1 desc limit 10;
```

## Tests

`supabase/tests/customer-link.test.sql` (rules and rights), `supabase/tests/customer-link-race.sh` (two at the same moment, the file in one
transaction, a server where it must stop, the way back), `landing/tests/customerLink.test.mjs`
(the function), `landing/tests/orderApproval.test.mjs` (`rivhit-push`), `landing/e2e/link.offline.spec.ts` and `usual.offline.spec.ts` (the screens).
