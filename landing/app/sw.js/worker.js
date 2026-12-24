/* Service worker of the Kerem Toys site, published as /kerem-orders/sw.js.
 *
 * What it is for: a visit after the first one starts from this phone, also when the
 * site is slow or cannot be reached. It keeps only files that are the same for every
 * visitor: pages (static HTML without a price or a name), code, fonts and product
 * photos. It never touches Supabase, and what it does not know goes to the network
 * as if it were not here.
 *
 * Two promises, and every rule below serves one of them:
 *   1. A new build arrives as fast as without a worker. Pages come from the network;
 *      the kept copy steps in only when that takes longer than PATIENCE.
 *   2. A kept page starts. It is kept only together with every file it names, so it
 *      runs without a network, and after a deploy that removed those files.
 *
 * Turn it off: ff_service_worker = false publishes kill.js instead (docs/ROLLBACK.md).
 * Tests: tests/sw.test.mjs, e2e/platform.offline.spec.ts. */

const STATIC = "kt-static-v1", PHOTOS = "kt-photo-v1", PAGES = "kt-html-v1";
const MOST = { [STATIC]: 250, [PHOTOS]: 1200, [PAGES]: 40 };
const PATIENCE = 400;
const PHOTO_AGE = 7 * 86_400_000;
const BASE = new URL("./", self.location.href).pathname; // "/kerem-orders/"
const FILES = `${self.location.origin}${BASE}_next/static/`;

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
/** A whole answer of this site: not an error, not a redirect, not a part of a file. */
const good = (r) => r.status === 200 && r.type === "basic" && !r.redirected;
const goodFile = (r) => good(r) && !/^text\/html/.test(r.headers.get("content-type") ?? "");

/** The kept copy, or undefined. Storage that is broken, or does not answer, must never
 *  be worse than having no copy. */
const kept = (name, url) => Promise.race([caches.match(url, { cacheName: name, ignoreVary: true }), wait(2000)]).catch(() => undefined);

async function keep(name, url, response) {
  try {
    await (await caches.open(name)).put(url, response);
    return true;
  } catch (e) {
    // The phone is full. The photos are the big part and the least missed.
    if (e.name === "QuotaExceededError") await caches.delete(PHOTOS).catch(() => {});
    return false;
  }
}

// ---------------------------------------------------------------- files --

/** Code, styles, fonts: the name comes from the content, so a copy is right for ever. */
async function file(event, url) {
  const copy = await kept(STATIC, url);
  if (copy) return copy;
  const r = await fetch(event.request);
  if (goodFile(r)) event.waitUntil(keep(STATIC, url, r.clone()));
  return r;
}

/** Photos have the name of the product's picture in Rivhit, where somebody can put
 *  another picture under the same name. So an old copy is shown and then checked. */
async function photo(event, url) {
  const copy = await kept(PHOTOS, url);
  if (!copy) {
    const r = await fetch(event.request);
    if (goodFile(r)) event.waitUntil(keep(PHOTOS, url, r.clone()));
    return r;
  }
  if (Date.now() - Date.parse(copy.headers.get("date") ?? 0) > PHOTO_AGE) {
    event.waitUntil(fetch(url, { cache: "no-cache", priority: "low" }).then((r) => goodFile(r) && keep(PHOTOS, url, r)).catch(() => {}));
  }
  return copy;
}

// ---------------------------------------------------------------- pages --

async function page(event, url) {
  // The browser has already asked for the page while this worker was waking up.
  const fresh = (async () => (await event.preloadResponse) || fetch(event.request))();
  const copy = kept(PAGES, url);
  const orFresh = (r) => r || fresh;
  const shown = await Promise.race([
    fresh.then((r) => (r.status >= 500 ? copy.then(orFresh) : r), () => copy.then(orFresh)),
    wait(PATIENCE).then(() => copy).then(orFresh),
  ]);
  // The late answer is for the next visit.
  event.waitUntil(copy.then(async (r) => { if (r && r === shown) await keepPage(url, await fresh); }).catch(() => {}));
  return shown;
}

/** The files a page needs to start. Browsers of today skip the "noModule" script. */
const filesOf = (html) => new Set(html.replace(/<script[^>]*\bnomodule\b[^>]*>/gi, "").split(`${BASE}_next/static/`).slice(1)
  .map((rest) => rest.match(/^[^"'\\\s<>()]+?\.(?:js|css|woff2)/)?.[0]).filter(Boolean).map((name) => FILES + name));

async function keepFile(url) {
  if (await kept(STATIC, url)) return true;
  const r = await fetch(url, { priority: "low" }).catch(() => null);
  return !!r && goodFile(r) && keep(STATIC, url, r);
}

async function keepPage(url, response) {
  if (!good(response)) return;
  const copy = response.clone();
  const files = await Promise.all([...filesOf(await response.text())].map(keepFile));
  if (files.every(Boolean)) await keep(PAGES, url, copy);
}

/** A page that has started, and is quiet now, says which files it has loaded. */
async function warm({ page: path, files }) {
  await Promise.all(files.filter((url) => url.startsWith(FILES)).map(keepFile));
  if (path.startsWith(BASE)) await keepPage(self.location.origin + path, await fetch(path, { priority: "low" }));
  for (const name of [STATIC, PHOTOS, PAGES]) await trim(name);
}

/** The oldest go first, but never a file that a kept page needs. */
async function trim(name) {
  const cache = await caches.open(name);
  const all = await cache.keys();
  let tooMany = all.length - MOST[name];
  if (tooMany <= 0) return;
  const needed = new Set();
  if (name === STATIC) for (const r of await (await caches.open(PAGES)).matchAll()) for (const f of filesOf(await r.text())) needed.add(f);
  for (const r of all) if (tooMany > 0 && !needed.has(r.url)) { await cache.delete(r); tooMany--; }
}

// --------------------------------------------------------------- events --

self.addEventListener("install", (event) => {
  self.skipWaiting();
  // Supabase and the rest of the world: the browser asks them itself, without waking this
  // worker first (on a slow phone that cost 10-80 ms). Newer browsers know this; the others go on as before.
  try { event.addRoutes?.({ condition: { not: { urlPattern: `${BASE}*` } }, source: "network" })?.catch(() => {}); } catch { /* a browser with other rules */ }
});

self.addEventListener("activate", (event) => event.waitUntil((async () => {
  // Other sites of the owner share this address: only our own old versions.
  for (const name of await caches.keys()) if (/^kt-(static|photo|html)-/.test(name) && !(name in MOST)) await caches.delete(name);
  await self.registration.navigationPreload?.enable();
  await self.clients.claim();
})()));

self.addEventListener("message", (event) => {
  if (event.data?.type === "kt-warm") event.waitUntil(warm(event.data).catch(() => {}));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || request.headers.has("range")) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(BASE)) return;
  if (request.mode === "navigate") {
    // Pages end with a slash. All addresses of a page have the same HTML, whatever stands
    // behind the "?", but ?_v= is the button "עדכון תוכנה": that one wants the network.
    if (url.pathname.endsWith("/") && !url.searchParams.has("_v")) event.respondWith(page(event, url.origin + url.pathname));
  } else if (url.href.startsWith(FILES)) event.respondWith(file(event, url.href));
  else if (/^(pimg|icons)\//.test(url.pathname.slice(BASE.length))) event.respondWith(photo(event, url.href));
  // Everything else is the network's: build-id.json, sw.js, data files, the texts of Next, video.
});
