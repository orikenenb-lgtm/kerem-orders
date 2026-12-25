# Moving the database from Sydney to Frankfurt

> **DONE on 24 December 2026, 15:47 UTC. NEW (`vpfyrbkczmdkbzezwwpb`, Frankfurt) is live**, OLD is frozen and kept for the way back until about 7 January 2027. What happened and what is left: part 12.

Every call from a phone in Israel to Sydney costs about 380 ms before the database does anything. Frankfurt is close.
Supabase cannot move a project to another region, so a second project gets a copy and the site is pointed at it.

| | project | region |
|---|---|---|
| **OLD** | `mcdchalyzeqjkkgfeznd` | ap-southeast-2 (Sydney) |
| **NEW** | `vpfyrbkczmdkbzezwwpb` | eu-central-1 (Frankfurt), made on 2026-12-23. Since the rehearsal of that day (part 11) a closed copy: part 4 does not begin at R1 again, part 11 says what is left |

- **The pause:** nobody can save for about 4 minutes. Reading, searching and prices keep working. Plan 15 minutes.
- **What people notice:** nothing but the pause. Whoever is signed in stays signed in; passwords and carts stay.
- **Cost:** about 10 $ a month for the second project while both run, by the hour. Two weeks side by side are about 5 $. Afterwards it costs what it costs today.
- **The way back** works at any time while OLD exists, and brings back the orders written meanwhile.

**Who does what.** *Main* = the main Claude session (Supabase tools, GitHub, shell). *Owner* = steps in a dashboard that nobody else can do; they are collected in
Hebrew in part 9. Every SQL call says on which project it runs. Run nothing in part 5 before the owner said yes to a day and an hour.

> **THE PULL REQUEST OF THE SITE IS MERGED LAST: only after `take_over()` (C7) answered `LIVE`.** Merged a minute too early, every customer and worker who has the site open is signed out for good (C8).

Contents: 1 what knows the old project, 2 questions to OLD, 3 how the copy works, 4 rehearsal, 5 the move, 6 way back, 7 closing, 8 risks, 9 לבעלים, 10 what is proven.

---

## 1. What knows the old project

| where | what | what happens to it |
|---|---|---|
| `landing/lib/supabaseUrl.ts` (new, one place for all), and today `lib/supabaseClient.ts`, `lib/images.ts`, `lib/publicProducts.ts`, `app/layout.tsx`, `components/auth/RegisterForm.tsx`, `scripts/mirror-images.mjs` | address, publishable key | `scripts/move/switch-site.mjs` changes all of them in one go, and says so if it finds two different values |
| the region of the quotes function (`app/admin/quotes/components/api.ts`, later `SUPABASE_REGION`) | it runs next to the database | the same script. Forgotten, every quote call would go to Sydney and from there to Frankfurt |
| `landing/e2e/*`, `landing/tests/imageFallback.test.mjs`, `supabase/config.toml`, `scripts/diagnose-images.mjs` | address in tests and tools | the same script |
| `supabase/2026-09-orient-cron.sql`, `2026-12-inventory-server-sync.sql`, `2026-12-quotes.sql` | address and public key inside functions and cron jobs | the same script. **Until then never run these files on NEW:** they make cron jobs that call OLD |
| functions in the database: `_audit_images_batch`, `inv_cron_sync`, `quotes_cron_tick` | address, public key | `move.copy_schema()` replaces both |
| cron jobs `rivhit-products-15m`, `rivhit-daily-sync`, `orient-scan-15m`, `rivhit-audit-hourly` | address | `move.copy_jobs()` replaces it |
| 2 products and their 2 `product_photos` rows | address of an uploaded photo | `move.copy_data()` replaces it. It must change together with the site: `isSitePhoto()` shows only photos of its own project |
| storage: 3 files | the photos themselves | edge function `move-files`, called by `move.copy_files()` |
| edge functions (10 are needed) | they get address and keys from Supabase | deployed again, step R9 |
| edge function secrets `TURNSTILE_SECRET`, `TURNSTILE_ENV`, `INVENTORY_RIVHIT_MODE`, `INVENTORY_SYNC_BUDGET_MS`, `QUOTES_RIVHIT_WRITES` | not in the database | the first one by the owner, the others by main (R9) |
| vault: `rivhit_api_token`, `sync_trigger_secret` | | database to database; the token only in the last second (`move.go_live()`) |
| tables `secret_store`, `inventory_cron_secret` | | with the data, database to database |
| dashboard: Site URL, redirect addresses, mail server, password rules, sign-up open or closed | nothing can copy it | owner, part 9 |
| `.github/workflows/rivhit-hourly-sync.yml` and the GitHub secrets `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | **a scheduler outside the database** | switched off before the move (C3). It asks with the service key, `rivhit-sync` accepts only its own key or a manager, so it probably gets 401 since long |
| the Python app in `app/` (Railway) | OLD's address and service key, if it still runs | question 21 and the owner. While OLD is frozen it cannot write anyway |
| the phones | the session, kept as `sb-<project>-auth-token` | the rows of the sessions move in the pause, and the site looks for a session of `FORMER_REF` (`lib/supabaseUrl.ts`, set by the same script). Cart, quote marks and drafts have other names and stay. So do the pages, products, profile and lists that the fast site keeps: the first page of the new build deletes the old pages, the first answer of NEW corrects the rest |
| the photo files of the site (`/pimg/`) | names come from Rivhit | nothing to do |

Turnstile, the GitHub variable `TURNSTILE_SITE_KEY`, and CORS (`*` everywhere) know the site's address and not the project's. Nothing to do.

---

## 2. Questions to OLD

`scripts/move/ask.sql`, read only, no answer prints a secret. **Main** runs them on OLD one by one, before anything else.

| question | what the answer decides |
|---|---|
| Q1 server | `runs_as` must be `postgres`; otherwise put `set role postgres;` before every call. Version and sorting: compare with the line `server` of `move.sides()`. Another sorting = names in another order in the catalogue |
| Q2 extensions | Is `http` there (R2 needs it), and in which schema? One that NEW refuses is accepted by name (R12) or the copy stops |
| Q3 schemas | Everything of ours outside `public` moves too. A schema of Supabase that `move.our_schemas()` does not know must be added there |
| Q4 tables | Big ones make the copy long. `last_read` and `updated` of `wa_*`, `trades`, `setups`, `news`, `price_cache` say whether another app lives here |
| Q5 connections | A name that is not Supabase's own = somebody connects directly, and must be told |
| Q6 addresses in code | `holds_a_secret_key` must be false everywhere. Everything else is replaced |
| Q7, Q8 cron jobs | All must belong to `postgres`: others cannot be seen or switched off by us. A job that already fails today is not the fault of the move |
| Q9 vault | the name for `move.setup()`, here `rivhit_api_token` |
| Q10, Q11 other secrets | where the functions read them; nothing outside vault, `secret_store` and `inventory_cron_secret` |
| Q12, Q13 users | All `bcrypt` = passwords keep working. `sso` or another provider than `email` = set it up in NEW first |
| Q14 triggers on Supabase's tables | They are copied, so they must be ours. On 2026-12-23: none |
| Q15 settings per role | **Not copied.** Run it on both sides; set by hand what somebody once set by hand on OLD |
| Q16 files | A bucket that is not `public` = `move-files` cannot read it, copy by hand |
| Q17 address in the data | Only text and json columns are rewritten |
| Q18 other apps | Empty (they were in September) = they move along and nobody cares. Not empty = owner |
| Q19 realtime | The list is copied. Nothing in this repo listens |
| Q20 waiting for Rivhit | Everything here must be finished before the move |

**Q21, who else calls OLD?** The answer is in the request log, not in the database (tool `query_logs`, last 7 days; adapt it if the log has other names):

```sql
select r.path, h.x_client_info, h.user_agent, h.referer, count(*) as calls from edge_logs t cross join unnest(metadata) m cross join unnest(m.request) r cross join unnest(r.headers) h
where not regexp_contains(ifnull(h.referer, ''), 'orikenenb-lgtm.github.io') group by 1, 2, 3, 4 order by calls desc limit 100
```

Expected: only `pg_net` (cron) and the site's build. `python` or `supabase-py` = the Railway app is alive. `curl` at :17 of every hour = the GitHub workflow. Another site = another app: stop
and ask the owner.

---

## 3. How the copy works

There is no shell on either database, so the databases do it themselves: `scripts/move/move.sql` is installed on both, NEW opens an encrypted connection to OLD and reads.

- **The password** of that connection is born inside NEW and stays there. OLD gets only its SCRAM verifier, a text that opens nothing. The login may run 11 read functions and nothing else.
- **ONE LIVE SIDE.** The mistake to fear is two schedulers: the same stock count or price quote would be sent to Rivhit twice. So at any moment only one side accepts writes, runs cron
  jobs and has the Rivhit token, and each of the three alone is enough to prevent it. `move.go_live()` asks the other side and refuses while it has any of them.
- **Frozen** = a trigger on every table answers every write with 503 and a Hebrew text, also to the service key, cron jobs and functions of the owner. Reading goes on.
- **Sessions** move like the data, the living refresh tokens and the one before each. From the freeze on nobody can sign in or renew his session on the frozen side: the new token would be
  unknown to the other side. The library on the phone takes that error for a server in trouble and keeps what it has, so a phone that wakes up ten days later is still signed in.
- **The token** on the frozen side is renamed in the vault, so no function there can reach Rivhit, whoever calls it.
- **Copying** goes only into a frozen side. No trigger fires, a call that breaks leaves nothing half done, and a second run copies only what is different.
- **The comparison** (`move.check()`): one hash over all rows for every table, sequences, every definition with its grants, foreign keys, cron jobs, photo files, and that nothing in NEW still
  calls OLD.
- The way back is the same calls with the sides exchanged.

What `move.busy()` can say, and what to do:

| line | what to do |
|---|---|
| `quote / stock count / item edit on its way to Rivhit` | `drain()` refuses until it is through. Never ignore it |
| `order that is not in Rivhit yet` | an order of the last 5 minutes. Wait: it gets its number, or it is 5 minutes old |
| `somebody counts stock`, `somebody picks a quote` | in the last 10 minutes. Call him, or wait. Quote marks and a counted quantity wait on the phone through the pause (the count: button "נסו שוב"). Only a page from before the fast site loses the count |
| `cron job running`, `calls waiting`, `sync from Rivhit running` | wait a minute |
| `not guarded: <table>` | `select * from move.guard();` again |
| `may not look: <table>` | the tool has no right to see it. Find out why before going on |

A line can be ignored by name, `move.freeze('{"somebody picks a quote"}')`, after somebody looked at it.

---

## 4. Rehearsal

Changes nothing on the live site. OLD gets the schema `move` with a few functions, one login that can only read, and one temporary edge function.
**While it lasts, no change of definitions on OLD only** (no migration, no edited function): either on OLD followed by R5, R6, R8, R12, or not at all. Ready changes such as
`supabase/2026-12-rocket.sql` and taking `select on products` away from `anon` go in **before** R5.

### R1. The questions
**Main**, part 2. Undo: nothing to undo.

### R2. Install
**Main.** Commit and push `scripts/move`. Then, once for each project:

```sql
create extension if not exists http with schema extensions;      -- NEW; and OLD only if Q2 does not show it
create extension if not exists pg_cron with schema pg_catalog;   -- NEW: without it one line of R3 says "schema cron does not exist"
```
`node scripts/move/load.mjs move.sql answers.sql` prints a short statement. Run it on both: the database fetches the files from GitHub at this commit and checks their checksum.
(Pasting the whole file works too. It is one string.) Then:
```sql
select move.setup('old', 'mcdchalyzeqjkkgfeznd', 'vpfyrbkczmdkbzezwwpb', 'rivhit_api_token');      -- OLD
select move.setup('new', 'vpfyrbkczmdkbzezwwpb', 'mcdchalyzeqjkkgfeznd', 'rivhit_api_token');      -- NEW
```
*Check:* each answers which side it is. Exchanged by mistake, both refuse. *Undo:* `scripts/move/remove.sql` on both.

### R3. May we do everything here that the move needs?
**Main:**
```sql
select * from move.preflight();             -- OLD and NEW: 9 lines, all ok. It tries each thing for real and undoes it at once
select * from move.not_supported();         -- OLD: must be empty (the role cli_login_postgres is Supabase's own, ignore it)
select * from move.busy();                  -- OLD: any line, but none with "may not look"
```
*A line that is not ok:* stop here. It is a right that hosted Supabase does not give, and the plan needs a change. One exception: if only the session tables (`auth.sessions`, `auth.refresh_tokens`,
`auth.mfa_amr_claims`) cannot be guarded, go on and ignore `not guarded: auth.sessions` and its two sisters by name. Then whoever renews his session on OLD after the last copy signs in once.

### R4. Connect, both ways
**Main.** The way back must be tried now and not in an emergency.
```sql
select move.new_password();                                                       -- NEW, answers with a verifier
select move.allow_reader('<verifier>', 30);                                       -- OLD, valid for 30 days
select move.set_peer('db.mcdchalyzeqjkkgfeznd.supabase.co');                      -- NEW
select * from move.sides();                                                       -- NEW
```
and the same the other way round:
```sql
select move.new_password();                                                       -- OLD
select move.allow_reader('<verifier>', 30);                                       -- NEW
select move.set_peer('db.vpfyrbkczmdkbzezwwpb.supabase.co');                      -- OLD
select * from move.sides();                                                       -- OLD
```
*Check:* two columns, `accepts writes` false for NEW and true for OLD, the same sorting in `server`. *Undo:* `alter role move_reader nologin;` (`remove.sql` takes it away)

### R5. The definitions
**Main.** First the keys: `get_publishable_keys` on NEW. `<PUB>` = the `sb_publishable_…` key. `<KEY>` = the legacy `anon` key (`eyJ…`) if NEW has one, otherwise `<PUB>`. `<KEY>` goes into the
two database functions that call edge functions, and only a real JWT passes `verify_jwt`. All of these are public.
```sql
select * from move.copy_schema('<KEY>');                                          -- NEW
```
*Check:* the first line says `definitions copied: N of N`. Every other line is an object that could not be made, with the reason. *Again, or undo:* `move.copy_schema('<KEY>', true)` empties NEW and
starts over. It refuses once NEW was live.

### R6. The data
**Main**, until the last line says `(all) | done`:
```sql
select * from move.copy_data();                                                   -- NEW, works at most 40 seconds a call
```
*Check:* call it once more: only `(all) | done`, unless a cron job changed OLD or somebody's phone renewed its session meanwhile. Note its seconds, that is a part of the pause.

### R7. The secrets of the database
```sql
select * from move.take_secrets();                                                -- NEW
```
*Check:* `sync_trigger_secret | new here`. The Rivhit token is **not** given: OLD hands it over only when it is frozen.

### R8. The cron jobs
```sql
select * from move.copy_jobs('<KEY>');                                            -- NEW
```
*Check:* the same jobs as in Q7, all with `active = false`.

### R9. The edge functions
**Main.**

1. Deploy `scripts/move/move-files/index.ts` as `move-files` with `verify_jwt` off, on NEW **and on OLD** (there it only answers a question, and it is needed for the way back). Then:
   ```sql
   select body from move.http('GET', 'https://vpfyrbkczmdkbzezwwpb.supabase.co/functions/v1/move-files', '{}');      -- NEW, about NEW
   select body from move.http('GET', 'https://mcdchalyzeqjkkgfeznd.supabase.co/functions/v1/move-files', '{}');      -- NEW, about OLD
   ```
   - `SUPABASE_SERVICE_ROLE_KEY` must be `there` on NEW. **If it is MISSING**, NEW has only the new kind of keys, and none of the ten functions would work: they all ask for this name. Then
     either the owner switches the legacy keys on, or in each function the key becomes `Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS')!).default`
     (and in `quotes` the same for `SUPABASE_ANON_KEY` with `SUPABASE_PUBLISHABLE_KEYS`).
   - `switches`: set on NEW exactly what OLD has (`create_edge_function_secret`). **If OLD has `INVENTORY_RIVHIT_MODE = simulation` and NEW does not, stock counts would suddenly be real.**
2. The ten functions. Take the code from OLD (`get_edge_function`), **not from the repo**: `rivhit-img` in the repo is a proposal that never ran on production, and `rivhit-push` and `rivhit-audit` are
   not in the repo. `rivhit-push` holds a private e-mail address: never commit it.

   | function | verify_jwt on OLD | on NEW |
   |---|---|---|
   | signup, rivhit-express, rivhit-push, rivhit-sync, rivhit-audit, rivhit-img, detect-orientation | off | off |
   | quotes, inventory-sync, create-agent | on | on, if the probe (R13) is happy with it. Otherwise **off**: a project with the new signing keys turns signed-in people away at the gate. All three check the user or the secret themselves, so off is as safe |

   `quotes` and `inventory-sync` are two lines that import a pinned commit from GitHub. Keep the same commit.
   Not needed: image-audit, image-thumbs, rivhit-probe, rivhit-probe-ops, -prices, -img, -groups.

*Check:* `list_edge_functions` shows 11. *Undo:* nothing calls them yet.

### R10. What only the owner can do
**Owner**, part 9, steps 1 to 3: `TURNSTILE_SECRET`, sign-in settings, mail server, the same compute size as OLD.

### R11. The photo files
```sql
select * from move.copy_files('<PUB>');                                           -- NEW
```
*Check:* every file `the same, N bytes`. A second call: `(all) | here already`.

### R12. Is it the same?
```sql
select * from move.check();                                                       -- NEW: 7 lines, all ok
```
OLD is alive, so `data` may name a table that changed a minute ago (`auth.refresh_tokens` most of all): `copy_data()` and again. `select * from move.diff('public.orders');` says which rows. A definition that may stay different (an
extension NEW does not have): `select move.accept('extension …');` with the exact name.

Then the same questions as a guest, customer, agent, stock counter, quote worker and owner, on both sides right after a `copy_data()`:
```sql
select count(*), md5(string_agg(a::text, '' order by a::text collate "C")) from move.answers() a;      -- OLD and NEW: the same
```
Not the same: `select * from move.answers();` on both. (Installing `move.sql` again takes `answers.sql` and `probe.sql` out: install them again too.)
Last, `get_advisors` (security) on both sides: the same list.

### R13. Does NEW answer the web?
**Main:** `node scripts/move/load.mjs probe.sql`, the output on NEW, then:
```sql
select move.probe_user(true);                                                     -- NEW, a test customer; nobody sees his password
select * from move.probe('<PUB>', '<public key of OLD>');                         -- NEW: 22 lines, all ok
select move.probe_user(false);                                                    -- NEW
select move.probe_order();                                                        -- NEW: begins with "ok". An order through all rules, undone at the end
```
NEW is closed and has no token, so nothing is created and nothing reaches Rivhit. The column `otherwise` says what a wrong answer means. The last line compares the public sign-in settings with OLD.

`a copied session goes on` must say `renewed`: a session that only SQL wrote, as all copied ones, was accepted by the real sign-in server. If not, everything else still works, but everybody signs in once with
his password: tell the owner before the move.

Captcha: a real sign-up is possible only from the live site, so look at the log of `signup` after the move: `captcha: "ok"`.

### R14. The site against NEW
**Main**, on a branch from a `main` that already has the fast site (the script then says 13 files; an older branch leaves three test files on OLD, and the script refuses to run twice):
The branch `feat/frankfurt-live` of 23 December (9 files) is such an older one. It would merge without a conflict: if its pull request is still open, close it.
```
node scripts/move/switch-site.mjs vpfyrbkczmdkbzezwwpb <PUB> eu-central-1 --sql-key <KEY> --write
```
It needs `FORMER_REF` in `landing/lib/supabaseUrl.ts` (`docs/performance/ROCKET.md`, section 16) and refuses without it. Run the checks of `landing/` and the offline e2e specs, then open it as a **draft**
pull request. **The commit and the pull request both get the title "[urgent] NOT BEFORE LIVE (C7): the site moves to Frankfurt"**: GitHub makes the message of a squash from the one or from the other. Its CI reads all products from NEW and fetches 12 photos through NEW's `rivhit-img`: look at the step "Product-photo step smoke test".
*Check:* CI green, and `git grep -l mcdchalyzeqjkkgfeznd -- landing` finds only `lib/supabaseUrl.ts`, as `FORMER_REF`. *Undo:* close it.

After the rehearsal NEW stays as it is: closed, no jobs, no token. Later runs of R6 only bring what changed.

---

## 5. The move

**When.** Nobody counts stock, nobody picks quotes, few orders: Friday afternoon or Saturday night. Not between 01:15 and 04:15 UTC (nightly quotes, nightly sync, daily deploy), which is 03:15 to 06:15 in Israel in winter.

**Only if all of this is true:**
- every line of R12 and R13 was ok, and the draft pull request is green and has the newest `main`;
- open pages follow the move by themselves: they do since the evening of 23 December (#127), within a minute, also with products in the cart or a word in a field (both tried, with the site of that evening and with
  the fast site). A page that is open since before that evening does not while there is a product in the cart: that customer cannot send his order until he reloads by hand, as the message tells him;
- the last three deploys succeeded, and the last line of the photo step says "N of N photos published": missing small photos would hold up the deploy of C8, for up to 12 minutes. Missing big ones ("also big") do not,
  because `[urgent]` in C8 skips them. "Run workflow" fetches them (in the lab the release and two runs of 12 minutes each brought 634 of 689);
- question 20 is empty; the owner knows, and can be reached.

### C1. An hour before: up to date
**Main**, NEW: R6, R11, then R12. If a definition changed on OLD: `copy_schema('<KEY>', true)`, R6, R8, R11, R12. *Go on only with 7 × ok.*
R11 brings the photos that were uploaded since the rehearsal; nothing else copies them. Nobody uploads a photo from here on: one that is missing on NEW makes C7 say `NOT LIVE` in the middle of the pause.
A draft cannot be merged: make the pull request ready for review now. That starts its checks again (3 to 8 minutes, measured), and they must not fall into the pause. **Do not merge it yet.**

### C2. Put the guard on every table of OLD
```sql
select * from move.guard();                                                       -- OLD: no rows. A table that was busy is named: call again
```
Nothing changes for anybody yet. *Undo:* `remove.sql`.

### C3. Stop the scheduler outside
**Main:** `gh api -X PUT repos/orikenenb-lgtm/kerem-orders/actions/workflows/rivhit-hourly-sync.yml/disable`
*Check:* `gh api repos/orikenenb-lgtm/kerem-orders/actions/workflows/rivhit-hourly-sync.yml --jq .state` says `disabled_manually`. *Undo:* the same with `/enable`.
**Owner:** if the Railway service lives, stop it.

### C4. Drain
```sql
select move.drain();                                                              -- OLD
```
All cron jobs and the sending of quotes are off. From here no scheduler runs on either side. People still work and order. It refuses while something is on its way to Rivhit: wait, call again.
*Check:* `select * from move.busy();` has no line `cron jobs on`.
*Undo, also for C5:* `select * from move.go_live(); select move.resume_sending();` on **OLD**.

### C5. Three minutes
An edge function that started just before may still work. Meanwhile **NEW**: `select * from move.copy_data();` until `done`. **OLD**: `select * from move.busy();` until it is empty.
Nobody presses "שלח לרווחית" on an order in these minutes: a document made in the very second of the freeze could not write its number back.

### C6. Freeze: THE PAUSE BEGINS
```sql
select move.freeze();                                                             -- OLD
```
*Check:* `FROZEN…`. `wait N seconds more` or `not yet: …` = nothing happened, call again.

### C7. NEW takes over
```sql
select * from move.take_over();                                                   -- NEW: last copy, all checks, go_live()
```
*Check:* the last line is `LIVE`. All of it happens or none of it. `NOT LIVE: nothing was started` names the reason: repair and call again, or undo with C4 (`photo files … missing here`: R11).
*The tool gives up waiting:* do not call again blindly. `select * from move.sides();` says whether it is live.
```sql
select * from move.sides();                                                       -- NEW
```
`accepts writes` true / false, `cron jobs on` N / 0, `has the Rivhit token` true / false. **Any other picture: stop and find out.**

### C8. The site
**First look at the answer of C7. Its last line is `LIVE`? Only then go on.** Not before, also not to make the pause shorter: the reason stands below.
**Main:** merge the pull request. `[urgent]` must stand in the message of the merge (with `gh api`: `-f commit_title='[urgent] The site moves to Frankfurt'`): without it this deploy fetches missing big photos first, up to 5 minutes of
the pause. *Check:* the deploy is green, `https://orikenenb-lgtm.github.io/kerem-orders/build-id.json` has a new `id` and `vpfyrbkczmdkbzezwwpb` in `db`. Judge by this file: a phone that was
here before can show its kept old page once.
**If it is not out after 15 minutes: way back (part 6).** *Undo:* part 6.
**Why never before `LIVE`:** everybody who comes over before the last copy is signed out for good. NEW was never live, so it lets people in and renews their sessions, and the last copy
deletes what NEW gave out: he is out when his token ends, within the hour. A session that OLD gave out or renewed since the copy before is not known to NEW, and he is out at once (it answers 400, and the library on the phone then
forgets the session). Tried on two local clusters and in the browser.

### C9. A look with real eyes
**Owner:** opens the site on his phone and is **still signed in**, searches, opens a quote, opens an order. A real order from a test customer reaches Rivhit and gets its number.
A page he had open in the ten minutes before the switch can come up once more as the old one, with the sign-in screen, for up to a minute. Nobody signed him out: wait, do not sign in, do not call the move off. A second
tab that was open goes to the catalogue.
**Main:** `query_logs` of the edge functions: no 401, no 5xx.

### C10. Send again: THE PAUSE IS OVER
```sql
select move.resume_sending();                                                     -- NEW
```
Approved counts and corrected quotes go out by themselves again. Until this call nothing went to Rivhit by itself, and that keeps the way back simple.
*Check after ten minutes:* the jobs ran, the functions answered 200, the sync is `done`.
```sql
select j.jobname, d.status, count(*), max(d.start_time) from cron.job_run_details d join cron.job j using (jobid) where d.start_time > now() - interval '15 minutes' group by 1, 2 order by 1;      -- NEW
select status_code, count(*), left(min(content), 100) from net._http_response where created > now() - interval '15 minutes' group by 1;      -- NEW
select status, count(*), max(created_at) from public.rivhit_sync_runs where created_at > now() - interval '1 hour' group by 1;      -- NEW
```

### C11. The same day
Delete `rivhit-hourly-sync.yml` with the two GitHub secrets, or give them NEW's values. Say in `docs/` which project is live. Any copy of `supabase/*.sql` applied from now on goes to NEW.

**How long.** In the local test, with 290 ms and 20 to 60 Mbit/s between the two databases: C6 25 ms, C7 20 s (plan a minute). The deploy about 2 minutes (`docs/ROLLBACK.md`, measured before the fast site: take the time of the last push), then up to one minute until
open pages reload themselves. Together about 4 minutes.

**What people feel**

| | |
|---|---|
| from C4 | nothing |
| the pause | They can look, search and see prices. An order, a quote mark, a count, a sign-in or sign-up is refused; the cart stays, quote marks and counted quantities wait on the phone |
| after it | Still signed in, also on a phone that comes back days later. The cart is still there |
| a customer who forgot his password | the reset mail, if the mail server is set up. Phone accounts call the shop, as today |
| an old page that was open for days | shows the old catalogue and refuses to save, "רעננו את הדף". Within a minute of being looked at it loads itself again |
| text typed in an open form | gone when the page loads itself again, also another name, phone or note typed in the cart: the order then goes out with those of the profile. The products in the cart stay |

---

## 6. The way back

**Before C7** (NEW was never live): on OLD `select * from move.go_live(); select move.resume_sending();`. If the site was merged already, against C8: W5 at once, the script with the old values, and
**never `git revert`**. Whoever came over must sign in again in any case: NEW renewed his session, and OLD does not know the new one. But a build without `FORMER_REF` also leaves that session lying on the phone under NEW's name,
and at the next try it wins over the one of whoever signed in there meanwhile: he is signed out, or within the hour signed in as the person before him, with that person's prices and orders.

**After C7.** The same move in the other direction, with a pause of the same length. Orders, prices, counts, marks and new customers written on NEW come back with it.

| | who, where | call | check |
|---|---|---|---|
| W1 | main, NEW | `select move.drain();`, wait 3 minutes, meanwhile on OLD `select * from move.copy_data();` | `move.busy()` empty |
| W2 | main, NEW | `select move.freeze();` | `FROZEN` |
| W3 | main, OLD | `select * from move.copy_files('<public key of OLD>');` photos uploaded since | `the same` or `here already` |
| W4 | main, OLD | `select * from move.take_over();` | `LIVE`, then `move.sides()` |
| W5 | main | the site back, with the same script and the old values (below), merge, deploy | the page asks `mcdchalyzeqjkkgfeznd` |
| W6 | main, OLD | `select move.resume_sending();` | as in C10 |

For W5: `node scripts/move/switch-site.mjs mcdchalyzeqjkkgfeznd <public key of OLD> ap-southeast-2 --sql-key <the anon key that git shows in supabase/2026-12-quotes.sql before the switch> --write`. Not
`git revert`: the script also turns `FORMER_REF` round, so nobody has to sign in again on the way back either.

**NEW is dead and does not come back:** OLD `select * from move.go_live(true);`. It tries to reach NEW first and refuses if NEW answers. OLD then has the data of the moment of the freeze; what was
written since is only in NEW's backup. Do **not** call `resume_sending()` before every approved count and every approved correction was looked up in Rivhit: some may have been sent already.
Whoever opened the site since the switch must sign in again: OLD does not know the renewed sessions. Carts stay.

**How long is it safe?** While OLD exists, is frozen, both logins are valid (30 days, `move.allow_reader()` again for longer) and the definitions of both sides are the same. A migration on NEW must go
to OLD too, by hand: `move.check()` names what is missing. After two weeks the way back is no longer worth it.

---

## 7. Closing the old project

After 14 quiet days.

1. **Main**, OLD: `query_logs`, is anybody still calling? Old pages stop within days; a single call from a phone that slept for weeks is normal, its kept old page asks once and then loads the new one. Something else: find it first.
2. **Main**, NEW: `node scripts/move/load.mjs remove.sql`, run the output. *Check:* `select count(*) from pg_trigger where tgname = 'aaa_move_freeze';` is 0. The way back is gone now. On OLD it refuses,
   and that is right: OLD stays frozen to its last day.
3. **Owner:** delete the function `move-files` in the dashboard, both projects. There is no tool for it.
4. **Owner:** a last look, then delete OLD in the dashboard. Better than to pause it (`pause_project`; check that the Pro plan allows it): if a paused project answers a renewal with 540, the library
   forgets the session, and a customer who comes back after weeks on a slow line, where his kept old page is shown first, is signed out. If it is only paused, first
   `delete from vault.secrets where name = 'rivhit_api_token (moved)';` on OLD, so that no second copy of the token lies around.
5. **Main:** leave `FORMER_REF` for two more months, for phones that sleep long. Delete `scripts/move/`, name NEW in the docs that still name OLD (`docs/edge-functions-runbook.md`, `docs/HANDOVER.md` and others), and close this file with the date.

---

## 8. Risks, the worst first

| | risk | what stands against it | what is left |
|---|---|---|---|
| 1 | **The same count or quote is sent to Rivhit twice** | writes, jobs and token on one side only, each enforced by the database; `go_live()` asks the other side; sending starts by hand at the end | a manager who presses "שלח לרווחית" in the second of the freeze (C5) |
| 2 | **NEW has another kind of keys than OLD**, and functions do not find their key or turn signed-in people away | R9 and R13 show it days before | needs the small change of R9 |
| 3 | **Something that no script can copy is forgotten:** captcha secret, simulation switch, mail server, sign-in settings | R9, R13 compare what can be seen | the mail server. Only a real reset mail proves it |
| 4 | **Copied sessions are not accepted**, or the site does not find the old one on the phone | tried on NEW by the main session (2026-12-23) and again in R13; C9 on a real phone | everybody signs in once with his password |
| 5 | **Somebody else uses OLD** (Railway, another app) | Q4, Q5, Q18, Q21 | it finds a frozen database and gets 503 |
| 6 | **The deploy hangs in the middle of the pause** | the 15-minute rule of C8 | a pause twice as long |
| 7 | **Someone changes a definition on one side** between rehearsal and move | `check()` compares all of them, and `go_live()` needs a clean check of this very freeze | none, the move just stops |
| 8 | **Stock counted in the pause** is refused | the fast site keeps the quantity on the phone and offers "נסו שוב"; `freeze()` refuses if anybody counted in the last 10 minutes | a page from before the fast site, open since then, loses it: scan again |
| 9 | Hosted Supabase does not allow something that worked in the local test | `preflight()` tries all of it | the plan stops at R3, nothing happened |
| 10 | After the move something is wrong that nobody saw | the way back, with all new data | another pause |

**Never:**
- set `inventory_settings.rivhit_writes_enabled = false` to stop the sending. An approved count then runs as a **simulation** with invented document numbers. `drain()` and `freeze()` are the way;
- run a file from `supabase/` on NEW before `switch-site.mjs` changed it;
- write a password, service key or the content of `move.peer` or `vault.decrypted_secrets` into a chat, a log or a file.

---

## 9. לבעלים: מה שרק אתה יכול לעשות

**לפני המעבר, פעם אחת** (בפרויקט החדש ב-Supabase, השם שלו מתחיל ב-`vpfy`):

1. **סוד ה-Captcha.** ב-Cloudflare: Turnstile, האתר של כרם טויס, להעתיק את ה-**Secret key**. ב-Supabase, בפרויקט החדש: Edge Functions, Secrets, להוסיף `TURNSTILE_SECRET` ולהדביק. לא לשלוח אותו
   בצ'אט. בלי זה כל רובוט יכול להירשם, ו״לקוח קיים״ לא יעבוד בכלל.
2. **הגדרות כניסה.** לפתוח את שני הפרויקטים זה ליד זה, Authentication, ולוודא שבחדש רשום אותו דבר:
   - URL Configuration: ‏Site URL‏ `https://orikenenb-lgtm.github.io/kerem-orders/`, וב-Redirect URLs אותן כתובות כמו בישן (גם זו שמסתיימת ב-`/reset/`).
   - Sign In / Providers: אימייל דלוק, הרשמה פתוחה או סגורה כמו בישן, אורך סיסמה מינימלי 6.
   - Emails: אם בישן מוגדר SMTP, להגדיר אותו גם בחדש (צריך את סיסמת המייל). אם לא מוגדר, מייל ״שכחתי סיסמה״ כנראה מגיע היום רק אליך. זה הזמן להחליט.
3. **גודל השרת.** Settings, Compute and Disk: לוודא שבחדש אותו גודל כמו בישן.
4. **לבחור יום ושעה** שבהם אף אחד לא סופר מלאי ולא מלקט הצעות. שישי אחרי הצהריים או מוצאי שבת.

**ביום המעבר:** להיות זמין חצי שעה. להגיד לעובדים שלא סופרים ולא מלקטים, ולא ללחוץ ״שלח לרווחית״. אחרי שהאתר עבר: לפתוח אותו בטלפון ולוודא שאתה עדיין מחובר, לחפש
מוצר, לפתוח הצעה, ולשלוח הזמנה אחת לבדיקה.

**מה הלקוחות ירגישו:** כמה דקות שבהן אפשר לראות הכל אבל אי אפשר לשמור. חוץ מזה כלום: מי שמחובר נשאר מחובר, והעגלה נשארת. רק בדקות של המעבר עצמו אי אפשר להיכנס
או להירשם.

**שאלות שרק אתה יודע לענות עליהן:**

1. מאשר את המעבר, את השעה, ועלות של כ-10 דולר לחודש כל עוד שני הפרויקטים חיים?
2. ב-Railway: יש שירות של `kerem-orders` שעדיין רץ? מה כתוב שם ב-`SYNC_ENABLED`? (רק `true` / `false`, לא להעתיק מפתחות.)
3. יש אתר או בוט אחר שלך שמשתמש במסד הזה? יש בו טבלאות של מסחר, חדשות ו-WhatsApp, ודף אחד ב-Vercel (`ai-assistant-seven-theta`).
4. מוגדר שרת מייל (SMTP) בפרויקט הישן? של מי?
5. ההתראות על הזמנה חדשה הולכות לכתובת פרטית שכתובה בתוך הפונקציה. היא עדיין הנכונה?
6. כמה זמן לשמור את הישן? ההצעה: שבועיים, ואז למחוק.

---

## 10. What is proven, and what is not

`scripts/move/test/run.sh` builds two local Postgres 16 clusters, one with this repo's schema and about as many rows as production, plus every awkward thing that is easy to copy wrong (identity and generated
columns, triggers that would raise an error if they fired, circular and deferred foreign keys, arrays, jsonb, Hebrew, bytea, 41 MB of base64, an unlogged table, a table without a key, an empty one, names with
quotes). 161 checks pass, and one of them runs parts 4 to 6 of this file word for word, there and back. The judge is not our own comparison but `pg_dump` and `COPY` of both sides. Among them: an interrupted copy, a killed connection, a second run, one changed Hebrew letter,
a grant too many, a missing index, two schedulers, two tokens, a write in the second of the freeze, sessions and their order, the way back with new orders, there again, a dead project, and that no secret appears in a log.

**Only the rehearsal can prove** what hosted Supabase adds: the rights of `postgres`, the real vault, pg_cron and pg_net, Postgres 17, the gate of the edge functions with the new keys, the photo files, the
time of the copy between the real projects, and that a phone in Israel really gets faster.

---

## 11. The rehearsal of 23 December 2026

Done by main between 17:50 and 18:15 UTC, with the tools of commit `9912984`, on the living OLD. Every step of part 4 except R10 and R14.

| step | result |
|---|---|
| R1 | nobody but the site, its build and its own functions calls OLD. All passwords bcrypt, all cron jobs belong to `postgres`, the tables of other apps are empty or untouched since September. Waiting for Rivhit: 4 stock lines that must be counted again |
| R3 | 9 of 9 on both sides, also the triggers on `auth.sessions` and its sisters |
| R4 | both connections work, also OLD to NEW (the way back) |
| R5 | 731 of 731 definitions, first try |
| R6 | everything in 33 s, of which 9 s for `image_sheets`. A second call with nothing new: 7 s; with two changed tables: 13 s |
| R7, R8 | `sync_trigger_secret` is there, 10 cron jobs, all off. No Rivhit token |
| R9 | NEW has the old names of the keys too (`SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`), so no function has to change and `verify_jwt` stays as on OLD. `rivhit-img`, `rivhit-push` and `rivhit-audit` were deployed with the code of OLD, letter by letter; the others import a pinned commit with the same code |
| R11 | 3 photo files, the same bytes |
| R12 | 7 of 7: 49 tables, 44,634 rows. `move.answers()`: 81 answers, the same hash on both sides |
| R13 | 19 of 20. Missing is only `TURNSTILE_SECRET` (part 9, step 1). **A copied session goes on. The public sign-in settings are the same.** `probe_order()`: ok |

Also measured: Rivhit answers NEW in about 75 ms and OLD in 500 to 1,700 ms. The same three searches take 9, 15 and 2 ms on NEW and 10, 19 and 2 ms on OLD: the size of the server is no reason to wait.

**Still to do before the move:** `TURNSTILE_SECRET` on NEW; `supabase/2026-12-rocket.sql` on OLD, then R5 again with `true`, R6, R8, R12; the draft pull request of R14, which needs `lib/supabaseUrl.ts`
of the fast site on `main`; the owner's day and hour.

---

## 12. The move of 24 December 2026

The owner's son asked for it in the afternoon instead of the night; nobody had used the site for two hours.

| UTC | what | result |
|---|---|---|
| 15:28, 15:36 | C1 on NEW | 7 of 7 both times: 49 tables, 44,730 rows, 737 definitions, 10 cron jobs, 3 photo files. `move.probe()`: 20 of 20. `move.answers()`: 81 answers, the same hash on both sides |
| 15:36 | pull request #131 (13 files, written by the script) | CI green in 2:33. All offline browser tests on GitHub's machines, in both modes: 22 of 22 groups. Two of them were red once and green when they were repeated, both for a race in the test itself (`photos` 149, `platform` 513) |
| 15:39 | C2, C3 | no table busy; `rivhit-hourly-sync.yml` disabled |
| 15:42 | C4 | drained, `move.busy()` empty at once |
| 15:46:58 | C6 | frozen, the pause begins |
| 15:47:39 | C7 | `LIVE`; the last copy took 9 seconds, the whole call 40 |
| 15:47:49 | C8 | merged; with `[urgent]` the deploy took 2 minutes 35 seconds |
| 15:50:25 | | the site asks NEW: **the pause lasted 3 minutes 27 seconds** |
| 15:50 to 16:02 | checks on the living site | a guest: 687 addresses, 744 links, no error. Two test people, made for ten minutes and deleted again, in a real Chrome: signing in, search, category, product, big photo, cart, orders, quotes with their lines out of Rivhit, stock count: 21 of 21. The first quotes list, product sync and photo scan by cron: 200 |
| 16:03 | C10 | sending is on again, 10 jobs. Nothing was waiting |

Measured on the living site from a machine in the USA: first products 0.14 to 0.18 s (0.54 to 0.70 with the old site and Sydney), catalogue on the next visit 0.09 s, search 0.07 s, product 0.1 s, quotes 0.9 s and 0.1 s on the next visit.

**What is left**
- The function `move-files` and, on OLD, `move-captcha-key` are still deployed: delete them in the dashboard (there is no tool for it).
- Until OLD is deleted, every change of a definition on NEW goes to OLD as well (part 6, "How long is it safe?"). On both since the evening of the move: `2026-12-walk-owner.sql`, `2026-12-walk-stock.sql`,
  `2026-12-new-product-packs.sql`, `2026-12-walk-lists.sql`, and since 25 December `2026-12-discount-stays.sql`. (`2026-12-walk-stock.sql` was applied twice: the second version has a better order of the search.) The login for the way back is valid until 22 January 2027.
- About 7 January 2027: part 7. Then `rivhit-hourly-sync.yml` and its two secrets go too; pg_cron does the same work every 15 minutes.
- In the dashboard of NEW, Authentication, URL Configuration: part 9, step 2. Without it the link in the mail "forgot the password" leads nowhere.
