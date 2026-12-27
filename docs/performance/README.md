# Repeat visits, updates and weight — December 2026

The whole "rocket" round (one call instead of seven, the catalogue on the phone, staff screens,
photos) is described in `ROCKET.md`: goals, flags, who owns which file. This page is about the part
that every page shares: the service worker, how a new version arrives, how heavy the pages are, the
fonts. The November round is further down and still valid, except where a line says otherwise.

## A. The service worker (`app/sw.js/worker.js`, flag `ff_service_worker`)

A visit after the first one starts from the phone, also when the site is slow or cannot be reached.
It is one file without a library, published as `/kerem-orders/sw.js`.

| Request | What it does |
|---|---|
| a page | Asks the network, and the browser starts that request while the worker is still waking up. No answer after 400 ms → the kept copy; the late answer is kept for the next visit. An error of GitHub (5xx) → the kept copy. A page that is gone (404) is shown as gone. |
| `/_next/static/` (code, styles, fonts) | The kept copy. The name comes from the content, so it is right for ever. |
| `/pimg/`, `/icons/` | The kept copy. One older than 7 days is checked again behind it: a photo can be replaced in Rivhit under the same name. |
| all the rest | Not touched, as if there were no worker: Supabase, anything that is not GET, `build-id.json`, `sw.js`, `.json`, `.txt`, video, `?_v=`. What goes to another address does not even wake the worker (`addRoutes`, Chrome 123 and later): on a phone with a quarter of a core a sleeping worker cost each first question to Supabase 10-20 ms, sometimes 60. |

What must stay true when somebody changes it:

1. **A page is kept only together with every file it names.** So a kept page always starts: without a
   network, and also after a deploy that removed its files from GitHub.
2. **Only a page that has run is kept.** The page itself says so (`kt-warm`), when it is loaded and
   quiet. A broken page never gets in, and a first visit does not pay for the next one.
3. **All kept pages belong to one build.** The first page of a new build throws the others away
   (`noteBuild()`; the build is remembered as `kt_build` in localStorage).
4. **Broken or full storage = no worker.** No wait is longer than 2 seconds. When the phone is full,
   the photos go first.
5. Nothing personal is in there: the HTML is the same for every visitor and has no price and no name.
6. The address belongs to all of the owner's Pages sites. Only `kt-static-*`, `kt-photo-*`,
   `kt-html-*` and our own registration may be deleted.

At most 250 code files, 1,200 photos and 40 pages; the oldest go, but never a file that a kept page
needs. **To switch it off on every phone:** `docs/ROLLBACK.md`. A `git revert` alone does not: `sw.js` is
gone from the site then, and the worker stays on the phones.

## B. A new version, and files that are gone (`lib/siteUpdate.ts`, `lib/headGuard.ts`)

GitHub Pages holds only the files of the newest build, and HTML stays in caches for 10 minutes. So a
page of the old build can ask for a script that is not there any more.

* **`AutoUpdate`** asks for `build-id.json` when a page starts, every minute, and when somebody comes
  back to the tab. Another build → forget the kept pages, load again. It waits while a field holds
  typed text, while something is being saved, and for 30 seconds after the last touch: whoever reads what
  he has just looked for must not lose his place. When the reload still brings the old build (GitHub's
  servers do not change at the same moment): again after 1, 2, 5, 10 minutes.
* A field whose value is stored anyway says `data-autoupdate="ignore"` (the quantities of the cart).
  Before that, one product in the cart switched the updates off. In the open cart the name and phone
  that the profile filled in hold the update up, as before, until an order was refused: then the new
  build may be what helps.
* Whatever is in the middle of something that is not a request that saves says `data-autoupdate="wait"`.
  Sending an order begins with three questions, and on a bad line they take longer than half a minute.
  The page with the number of the order that was just sent says it too.
* **A script fails while the page is used** → `error.tsx` / `global-error.tsx` load the page again,
  once; if that does not help they show the message.
* **A script fails before React runs** → `lib/headGuard.ts`, a few lines in `<head>`. Without it Next
  waits for that script for ever: a page that looks fine, answers no tap and shows no error. In a test
  that was 21 of 32 loads; with it 0 of 48. (The live site had this hole before December, too.) It is an
  asynchronous module script, so that it does not wait for the styles, and the page not for it: as an
  ordinary script it made a first visit 0.1 to 0.4 s slower on a slow line.
* **Never put the build id into code.** `process.env.NEXT_PUBLIC_BUILD_ID` gives the file it stands in
  a new name in every deploy, and every phone downloads it again: 12.6 KB for one such line in a
  shared file. It stands in the HTML; read it with `buildId()`.

## C. Weight

Scripts of each page, KB gzip, real build output (test build with 432 products):

| | home | view | catalog | product | login | account | admin | quotes | inventory |
|---|---|---|---|---|---|---|---|---|---|
| before | 220 | 220 | 228 | 218 | 222 | 215 | 244 | 277 | 245 |
| after, with all of December's new code | 200 | 201 | 210 | 201 | 201 | 196 | 226 | 256 | 230 |

* **supabase-js without realtime and storage** (`ff_slim_client`): 27.7 KB less on every page. Nobody
  uses realtime. One screen uploads photos: it calls `storageFrom()` of `lib/storage.ts`, which loads
  the real code at that moment. `supabase.storage` throws an error that says so.
* **Bigger chunks for shared code** (`turbopackChunking.minChunkSize` in `next.config.ts`; the option
  is still called experimental by Next): a customer's visit −20 KB, a worker's −42 KB, because the
  pages share more. A single page is −4 to +1.4 KB and has 1-4 more files.
* **Fonts** are in the repo (`app/fonts/`, Google's own files). A first visit loads 4 instead of 6
  (−30 KB): ₪ is in the Hebrew files, the two others were loaded only for it. The build no longer
  needs Google.

The biggest parts of `/catalog` before: react-dom 52, auth-js 21, the router of Next about 29,
realtime 15, react 9, the page itself 8, a Buffer polyfill 6 (only for storage), storage-js 5.

**Measured and left out:** one CSS file per page (17.5 → 5-14 KB, but all CSS costs 2-4 ms on a phone
and the order of the rules could change); a file of its own for the accessibility widget (0.7 KB for 3
more files); parts of auth-js (about 5 KB, but only by reaching deep into the library).

**Numbers and dates** (`ils`, `num`, `day` in `lib/ui.ts`) are written by hand: the first use of `Intl` costs
30-40 ms on a slow phone, before anything can be drawn. The same text, character for character, also for a third
decimal (`tests/ui.test.mjs` compares); anything out of the ordinary still goes to `Intl`.

**`useAuth()` reads a store, not a React context** (`lib/auth.tsx`). Who is signed in becomes known right after the
first render, while Next still has parts of the page that are not hydrated. A changed context value goes over all of
them, and then React throws the drawing away and begins again: every page of a signed-in user was drawn twice.

## D. What was measured (this machine, Chromium, CPU 4 times slower, not a real phone)

| Repeat visit | without the worker | with it |
|---|---|---|
| requests before the page runs | 19 | 1-2 |
| `/catalog` with his prices, a good line (speed lab, twice, a busy machine) | 830 and 927 ms | 715 and 842 ms |
| React runs, server at 340 ms | 952 ms | 892 ms |
| React runs, server at 900 ms | 1,744 ms | 918 ms |
| `/catalog` with his prices, the site 3 seconds late | waits | about 0.8 s |
| `/catalog` with his prices, the site gone | error page | about 0.35 s |

A first visit is not slower (636 and 633 ms). The 400 ms before the kept copy steps in are the
contract's number (`PATIENCE` in `worker.js`). With 100 ms the lines of 340 and 900 ms are 659 and
456 ms, a good line gains little. The price: after a deploy more people see the old page for a moment,
and then one reload.

Not tested: Safari and the iPhone, Firefox, a real phone.

## E. How to check it

* `npm test`: `tests/{sw,siteUpdate,storage,supabaseUrl}.test.mjs`.
* `npx playwright test e2e/platform.offline.spec.ts`: 33 tests against a server that behaves like
  GitHub Pages (`scripts/serve-out.mjs`): slow, gone, 503, 404, a deploy in the middle of a visit,
  files that are gone, a visit cut off half way, full storage, the kill file.
* Two traps. Playwright's `route()` switches the HTTP cache off, so use the server instead. And Chrome
  does not replace a worker while a debugger is attached, and Playwright always attaches one: stop the
  workers in the test (`ServiceWorker.stopAllWorkers`).

---

# Performance pass — November 2026

Branch `feat/kerem-performance-20261116`, base `bec8169` (= the live site with
the approved premium design). Nothing in Supabase (schema, RLS, RPCs, edge
functions, settings), Rivhit, prices, discounts, VAT, quantities, the cart or
order submission was changed.

## 1. What was slow — evidence

| # | Bottleneck | Evidence |
|---|---|---|
| 1 | **Product photos.** Every card photo came from the `rivhit-img` edge function, which downloads the ~3 MB Rivhit original, decodes and resizes it on **every** request. There is no shared cache in front of it. | Production function logs, 24 h (aggregates only): 5,713 requests for only 834 distinct photos (all `w=480`). 200s: median **1.6 s**, p75 2.5 s, p95 6.0 s. **27 % failed with 546** (worker resource limit) after a median 4.2 s, which then cost the browser a 1.2 s wait, a retry, and sometimes the 3 MB original. |
| 2 | **Back from a product page lost the catalogue.** The category, search and sort went back to the defaults, only 48 products were shown, and the page was scrolled to the top. *(Reported by the owner.)* | Browser test: 432 products loaded → after Back 48, the card is gone, and the filters and search are reset. |
| 3 | **Returning to the tab reloaded everything.** Supabase re-emits `SIGNED_IN` with a new session object when the tab becomes visible, and every effect keyed on the session re-ran. | 8 data requests per two tab returns. On the product page the loader flashed and **the chosen quantity reset 3 → 1**. |
| 4 | **Infinite scroll could stop at 48 products.** The products arrived while the sign-in check was still on screen, so the scroll sentinel was not mounted and the observer never attached. | Reproduced on desktop (stuck at 48). It was a known, documented bug since 2026-11-10. |
| 5 | Typing in the catalogue search ~100 ms per keystroke at 4x CPU. | Profile: `ils()` built a new `Intl` formatter for every price, 110 ms of the typing profile. |
| 6 | Viewport prefetch of every product page from every card. | About 130 RSC prefetch requests and ~800 ms of IntersectionObserver work per 4 s of scrolling. |
| 7 | The `?cat=` link (home tiles) loaded "all" first. | One wasted 48-row query and the first photos of the wrong grid; the wrong products were visible for ~350 ms. |
| 8 | Search race: applying a search hid the filters, which pulled the sentinel into range. | 3 requests instead of 1 for 3 of 8 searches, about one round trip later. |
| 9 | Desktop home hero: an endless float animation under a drop-shadow filter. | Main thread busy 1,006 ms of every 3 s at 4x CPU. |
| 10 | Home: highlights row inserted after load. | CLS 0.02–0.10. |

Already fine (measured, left alone): data requests on home, `/catalog` and
`/product` start in parallel; the stale-response guards are correct; Reveal is
cheap; framer-motion and exceljs are not on any first-paint path; the
font-swap shift is ≤ 0.006; card shadows cost nothing measurable. (Supabase-js
Realtime and storage, noted here as unused, were dropped in December: part C above.)

## 2. What changed

* **Static product photos** (`lib/imageMirror.ts`, `scripts/mirror-images.mjs`,
  deploy step).
  * At deploy time, each **public** product's card photo is downloaded once from
    the existing proxy (the exact URL the browser uses, so it is byte-for-byte the
    proxy's own output, with the EXIF fix and saved rotation) and shipped under
    `/pimg/480/`.
  * GitHub Pages serves it from its CDN.
  * The list of photos really present is built into the page, so there are no 404 tries.
  * **Fallback:** anything not in the list, or a static file that fails, goes
    through the unchanged chain: proxy → one retry → original → placeholder.
    That is at most one extra, immediate attempt.
  * A new product, a changed rotation, a customer-only product and the 900/960
    product-page sizes all keep using the proxy until the next deploy.
  * The script's cache: `actions/cache` keeps the copies between deploys, so a
    normal deploy only asks for **new** photos plus at most 40 of the oldest
    (older than 14 days), so every copy is re-made about every 3 weeks.
  * The script runs two at a time, with bounded retries and a time budget.
  * When the proxy is down (Rivhit), the script notices it within a minute: two
    failures, then photos that worked before. It goes on with the copies it has.
  * What the cache does not have (GitHub may drop it) comes from the live site itself.
  * The small copy of a product that left the public list stays for a year, in a
    second list that only the management screens load (`lib/imageMirror.off.data.ts`).
  * It fails a deploy in one case: the cache is gone **and** the live site does not
    answer. The new build would replace the only copies that are left. The site
    that is up stays up; run the workflow again (or `[urgent]`: without photos).
    On any other error the site uses the proxy as before. Decision D-037.
* **Return to the same place** (`lib/catalogReturn.ts`, `/catalog`).
  * Opening a product saves the catalogue's *view state only* (filters, number
    of pages, where the card was) in `sessionStorage`. This tab only, one user,
    30 minutes, read once, cleared on sign-out.
  * Back, the breadcrumb, and "חזרה לקטלוג" all bring it back.
  * It is applied only when arriving **from a product page**. A home tile, the
    login redirect or a fresh load always starts clean.
  * If the customer scrolls, taps, or changes a filter while the pages reload,
    the restore stops: their action wins.
  * No products, prices or profile data are stored. Rows and prices are always
    fetched fresh.
* **Stable session object** (`lib/auth.tsx`): the same object is kept when the
  token and user are unchanged. A token refresh, a different user, or sign-out
  still propagates.
* **Infinite-scroll fix**: the sentinel is now held in state through a callback
  ref, so the observer attaches whenever the grid mounts.
* `ils()` uses one shared formatter. The output is identical on every value tested.
* `prefetch={false}` on the catalogue's two product links per card.
* The `?cat=` link applies the category from the first request (`lib/urlCategory.ts`).
  It falls back to "הכל" if the name is unknown.
* The infinite-scroll observer advances only while the grid shows the current
  filter, in `/catalog`, `/view` and `/collection`.
* The hero float runs twice on arrival and then rests, ending in the same position.
* Placeholder for the home highlights row while loading.
* A second `preconnect` with `crossorigin` for data requests.
* The `latin-ext` font subset, which carries ₪, is preloaded with the rest. (Until December: ₪ is in the
  Hebrew files as well.)

## 3. Measurements (lab, this machine; not field data)

Production static builds, Chromium, Supabase mocked. Median of 3, range in brackets.

**Photos on the first screen**. The proxy is simulated with the production
profile above (lognormal: median 1.6 s, p95 6 s; 27 % → 546 after ~4.2 s).
Static files get 80 ms.

| Scenario | Before (live code) | After |
|---|---|---|
| `/catalog`, phone: all photos on screen | 11.0 s [5.6–13.0] | **0.39 s** [0.38–0.40] |
| `/view`, phone | 7.9 s [6.1–11.0] | **0.38 s** [0.38–0.38] |
| `/catalog`, desktop | 12.6 s [10.8–12.8] | **0.40 s** [0.40–0.40] |
| Proxy requests / 546 failures / 3 MB originals (desktop) | 33–35 / 8–10 / 1–2 | **0 / 0 / 0** |

**Behaviour**

| Test | Before | After |
|---|---|---|
| Return-to-place suite (18 checks: Back / breadcrumb / search, phone + desktop, other user, expiry) | 9 / 18 | **18 / 18** |
| Two tab returns: data requests / product quantity | 8 / 3 → 1 | **0 / 3 → 3** |
| Catalogue regression suite (28) | 28 / 28 | 28 / 28 |
| Static photo missing → falls back to the proxy | — | 11 / 11, no errors |

**Weight / stability**

* JS: +1.7 to +3 KB gz per page, for the photo list and the new code.
* CLS, before → after:
  * home desktop 0.020 → 0.001;
  * catalog, view and product unchanged;
  * phone 0 everywhere.
* A product-page loader change was tried, made desktop CLS worse (0.12 → 0.24),
  and was **reverted**.
* Not measured here: real phones on a real network, and field Core Web Vitals.
  The live site is not reachable from this machine. The CI smoke test measures the
  real proxy from GitHub's network.

## 4. New products and new photos

* **New product or new photo** (new Rivhit picture id): shown through the proxy at
  once, as today. It is copied to a static file on the next deploy (every push to
  `main` and the daily 03:41 UTC rebuild).
* **Rotation changed in the admin screens**: the key includes the rotation, so the
  new rotation is used at once (proxy), and the static copy follows on the next deploy.
* **Photo replaced in Rivhit under the same id**: every copy is re-made about
  every 3 weeks (copies older than 14 days, up to 40 per deploy, daily rebuild).
  Today's browser cache of the proxy (30 days, immutable) is stale for longer.
* **The manager's photo screens** (review / fix) never use the static copy:
  they always show the live photo from Rivhit.

## 5. Cache and privacy

* Static photos are public product photos (the same set `/view` and `/p/` already
  show). Nothing private, and no prices.
* GitHub Pages serves every file with `max-age=600`. Repeat visits after 10 minutes
  revalidate with a cheap 304 from the CDN. This header cannot be changed on Pages.
  (Since December the service worker answers instead: part A above.)
* The return-to-place state lives in `sessionStorage` (one tab), holds no data
  rows, is tied to the user id, and expires after 30 minutes.

## 6. Risks left

* The first deploy downloads ~830 photos through the proxy, 2 at a time, within a
  10-minute budget. Photos not reached are taken on the next deploys, and the
  proxy serves them meanwhile.
* Pages artifact +~35 MB, far below the 1 GB limit.
* actions/cache: ~35 MB per deploy entry, LRU-evicted, within the free limit.

## 7. Rollback

* **Full:** `git revert -m 1 <merge commit>` through a PR. Merging it redeploys.
  The static photos simply stop being produced and used. Since December not by itself:
  the service worker would stay on the phones (`docs/ROLLBACK.md`, section 1).
* **Photos only:** remove the two "photo" steps from `deploy-pages.yml`. The data
  file stays empty, so every photo uses the proxy as before.
