# גבייה, customer card, reports

Three pages for managers: `/admin/collect/`, `/admin/customer/?id=<number of the card>`, `/admin/reports/`. They read only our own tables, so
they work while Rivhit is down. `supabase/functions/collect-sync` fills the tables and never writes to Rivhit. What is known
and what is assumed about Rivhit: `CONTRACT.md`. The rules: heads of `supabase/2026-12-collect.sql` and `collect-sync/engine.ts`.

After `2026-12-collect.sql` come `2026-12-collect-paid.sql` (bought, paid, left) and `2026-12-last-bought.sql` (what he bought before, on every product). Both stand on both servers since 28.12.2026. `2026-12-collect-cards.sql` comes last (30.12.2026: the debt is the balance of the card). Do not run an earlier one again after a later one. Rivhit answered on 30.12.2026, all methods "understood", and the reading is on.

## Putting it up (Rivhit may be down)

1. `supabase/2026-12-collect.sql` on the database (staging in a rolled-back block first). It reads nothing and starts no job.
2. The function `collect-sync`, pinned to the commit, `verify_jwt` on. It takes two files of `quotes/` along (`engine.ts`, `rivhit.ts`).
3. The site. The pages then say "עוד אין כאן נתונים מרווחית". The card of a customer already shows orders and quotes that the site knows.

## The first day that Rivhit answers

**1. Ask for the shapes only.** It stores names and types of fields, and no value:

```sql
select public.collect_cron_tick('probe');
-- a minute later
select id, method, outcome from public.collect_probe order by id;
select method, key, value from public.collect_probe, jsonb_each(fields) order by id, key;
```

`understood` = our reading of it works. `empty` = there was nothing in it, so nothing is proven. `SHAPE:<field>` = this field is not what
CONTRACT.md says: correct the code and the file before going on. Compare every field marked ASSUMED or DOC with what stands here.
Go on only when `Document.TypeList`, `Customer.OpenDocuments`, `Document.List` and `Document.Details` are `understood`.

**2. The first reading.**

```sql
update public.collect_settings set enabled = true;
select cron.schedule('collect-5m', '*/5 * * * *', 'select public.collect_cron_tick()');
-- after a few minutes
select part, ok_at, error, held from public.collect_state;
select * from public.collect_types order by doc_type;                       -- is every invoice "sale", every זיכוי "credit"?
select doc_type, is_receipt, count(*), count(distinct customer_id) from public.collect_open group by 1, 2;  -- one customer only = it does not give everybody
```

The months take one or two runs. The lines are one call for each invoice, up to 100 in five minutes: some thousands take a few hours. The page says how many are missing.

**3. Compare five customers with Rivhit's own screen**, before anybody relies on it. Until then the pages say "לא להסתמך עליהם עדיין" and there is no WhatsApp button.
Take: the highest debt; one whose card differs (the query below); one with a credit note or a payment on account; one with an invoice that is not due yet; one who owes nothing.

```sql
select o.customer_id, sum(o.balance) as open_documents, b.balance as card from public.collect_open o join public.collect_balances b using (customer_id)
group by 1, 3 having abs(sum(o.balance) - b.balance) > 1 order by abs(sum(o.balance) - b.balance) desc limit 20;
```

For each: the sum owed, number and due date of the open invoices, the last purchase, the price of two products. If nearly every customer differs, one of the
assumptions is wrong (mostly the sign of `balance`, or `until_date`). Then compare the sales of one whole month, one with a cancelled invoice in it, with Rivhit's report of sales.

**4. All five are right:**

```sql
update public.collect_settings set checked_at = now();
```

## What the states mean (`collect_state.error`)

| Code | Meaning | What to do |
|---|---|---|
| `HTTP:504`, `TIMEOUT`, `NETWORK`, `RATE_LIMITED`, `BAD_JSON` | no answer, or half of one | nothing: it goes on by itself, the old numbers stay |
| `REFUSED:<n>` | Rivhit said no | look the number up in Rivhit's list of errors |
| `SHAPE:<method>.<field>` | an answer that we do not understand; nothing of it was stored | run the probe, correct the code |
| `HELD` | no open documents, or less than half of what stood here | look in Rivhit. True: "בדקתי, המספר החדש נכון" on the page |
| `SHRANK` | a month, or the list of cards, is suddenly (nearly) empty | nothing; when it stays, look in Rivhit |
| `UNKNOWN_TYPE` | a type of document that is not in our list | nothing: the list is read again with the next run |

## Stop and back

- `update public.collect_settings set enabled = false;` stops all reading at once. The pages keep the last numbers and their time.
- The job: `select cron.unschedule('collect-5m');`. All of it: the site (revert), the job, the function, then ROLLBACK in the head of the SQL file.

## Calls

One a second at most, one run at a time, 100 seconds of every 5 minutes: about 20 a minute while the lines are being read, later a handful an hour. Quotes, stock and orders keep the rest of the 200.

## The whole copy (30.12.2026)

`2026-12-mirror.sql` comes after `2026-12-collect-cards.sql`. The lines of the quotes are read by the same run, 30 of the newest before the invoices and the rest after them.
Jobs on the server: `collect-5m` (set to every 2 minutes for the first copy: `select cron.alter_job(jobid, schedule => '*/5 * * * *') from cron.job where jobname = 'collect-5m';` puts it back), and
`rivhit-customers-1h`, the command of `rivhit-daily-sync` with `'what','customers'`. What is missing: `select public.collect_quotes_wait(500);`, and what could not be read: `select * from public.collect_quote_tries;`.
