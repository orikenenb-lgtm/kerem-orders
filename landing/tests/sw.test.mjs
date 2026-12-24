// Unit tests for app/sw.js/worker.js and kill.js: the real files, run in a made-up
// browser (plain node). e2e/platform.offline.spec.ts repeats the main ones in Chromium.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const code = (name) => readFileSync(join(here, "..", "app", "sw.js", name), "utf8");
const ORIGIN = "https://owner.example";
const BASE = "/kerem-orders/";
const SITE = ORIGIN + BASE;
const [STATIC, PHOTOS, PAGES] = ["kt-static-v1", "kt-photo-v1", "kt-html-v1"];
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** An answer of the network. Its body can be read once, like the real thing. */
class Answer {
  constructor(body = "", { status = 200, type = "basic", redirected = false, headers = {} } = {}) {
    Object.assign(this, { body, status, type, redirected, ok: status >= 200 && status < 300, headers: new Headers({ "content-type": "application/javascript", date: new Date().toUTCString(), ...headers }), used: false });
  }
  clone() { assert.ok(!this.used, "clone() after the body was read"); return new Answer(this.body, { ...this, headers: Object.fromEntries(this.headers) }); }
  async text() { assert.ok(!this.used, "the body was read twice"); this.used = true; return this.body; }
}
const page = (build, files = ["app.js"]) => new Answer(`<html data-build="${build}"><head>${files.map((f) => `<script src="${BASE}_next/static/chunks/${f}" async=""></script>`).join("")}<script src="${BASE}_next/static/chunks/old-browsers.js" noModule=""></script></head></html>`, { headers: { "content-type": "text/html; charset=utf-8" } });

/** CacheStorage. `broken`: every call throws. `silent`: no call ever answers. `room`: how many answers fit. */
class Storage {
  constructor(more = {}) { Object.assign(this, { all: new Map(), room: Infinity }, more); }
  async gate() { if (this.broken) throw new Error("storage is broken"); if (this.silent) await new Promise(() => {}); }
  size() { return [...this.all.values()].reduce((n, c) => n + c.size, 0); }
  async open(name) {
    await this.gate();
    if (!this.all.has(name)) this.all.set(name, new Map());
    const entries = this.all.get(name);
    const key = (r) => (typeof r === "string" ? r : r.url);
    return {
      match: async (r) => { await this.gate(); return entries.get(key(r))?.clone(); },
      matchAll: async () => [...entries.values()].map((r) => r.clone()),
      keys: async () => [...entries.keys()].map((url) => ({ url })),
      delete: async (r) => entries.delete(key(r)),
      put: async (r, answer) => {
        if (this.size() >= this.room) throw Object.assign(new Error("no room"), { name: "QuotaExceededError" });
        const kept = new Answer(await answer.text(), { ...answer, headers: Object.fromEntries(answer.headers) });
        entries.delete(key(r));
        entries.set(key(r), kept);
      },
    };
  }
  async match(r, { cacheName }) { await this.gate(); return this.all.has(cacheName) ? (await this.open(cacheName)).match(r) : undefined; }
  async keys() { await this.gate(); return [...this.all.keys()]; }
  async delete(name) { if (this.stuck === name) throw new Error("cannot delete"); return this.all.delete(name); }
  names(name) { return [...(this.all.get(name)?.keys() ?? [])].map((u) => u.replace(SITE, "")); }
}

/** A phone with the worker. `net(path)` answers for the site; undefined = no line. */
function phone(net = () => new Answer(), caches = new Storage(), file = "worker.js") {
  const on = {}, asked = [], did = [];
  const self = {
    location: new URL(`${SITE}sw.js`), addEventListener: (type, fn) => { on[type] = fn; }, skipWaiting: () => did.push("skipWaiting"),
    clients: { claim: async () => did.push("claim") },
    registration: { navigationPreload: { enable: async () => did.push("preload") }, unregister: async () => did.push("unregister") },
  };
  const fetch = async (r) => {
    const url = new URL(typeof r === "string" ? r : r.url, SITE).href;
    asked.push(url.replace(SITE, ""));
    const answer = await net(url.replace(SITE, ""));
    if (!answer) throw new TypeError("Failed to fetch");
    return answer;
  };
  vm.runInNewContext(code(file), { self, caches, fetch, URL, setTimeout, Date, Promise });
  const work = [];
  const extend = (p) => { work.push(p); p.catch(() => {}); };
  /** Until the worker has nothing left to do. */
  const settled = async () => { for (let n = 0; n !== work.length;) { n = work.length; await Promise.all(work); } };
  const request = (url, more = {}) => ({ url: new URL(url, SITE).href, method: "GET", mode: "no-cors", ...more, headers: new Headers(more.headers) });
  /** The browser asks for something. undefined = the worker does not touch it. */
  const ask = (url, more = {}) => {
    let answer;
    on.fetch?.({ request: request(url, more), preloadResponse: more.preload ?? Promise.resolve(undefined), waitUntil: extend, respondWith: (p) => { answer = p; p.catch(() => {}); } });
    return answer;
  };
  const open = (path, more = {}) => ask(path, { mode: "navigate", ...more });
  const event = async (type, more = {}) => { on[type]({ ...more, waitUntil: extend }); await settled(); };
  const warm = (path = "catalog/", files = []) => event("message", { data: { type: "kt-warm", page: BASE + path, files } });
  return { on, asked, did, caches, ask, open, event, warm, settled };
}
const buildOf = async (answer) => (await (await answer).text()).match(/data-build="([^"]*)"/)?.[1];

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log("✓", name); };

await test("what it answers, and what it does not touch at all", () => {
  const p = phone();
  const yes = [["catalog/", { mode: "navigate" }], ["product/?id=1&from=x", { mode: "navigate" }], ["", { mode: "navigate" }], ["_next/static/chunks/a.js"], ["_next/static/media/a.woff2", { mode: "cors" }], ["_next/static/chunks/a.css"], ["pimg/480/1_a.jpg"], ["pimg/960/1_a.webp"], ["icons/icon-192.png"]];
  const no = [
    ["https://vpfyrbkczmdkbzezwwpb.supabase.co/rest/v1/rpc/app_bootstrap", { method: "POST" }], ["https://vpfyrbkczmdkbzezwwpb.supabase.co/rest/v1/products?select=*"], ["https://vpfyrbkczmdkbzezwwpb.supabase.co/functions/v1/rivhit-img?u=x"],
    ["https://vpfyrbkczmdkbzezwwpb.supabase.co/kerem-orders/_next/static/a.js"], ["https://fonts.gstatic.com/x.woff2"],
    ["build-id.json"], ["build-id.json?t=1"], ["sw.js"], ["manifest.json"], ["public-catalog.json?b=1"], ["sitemap.xml"], ["catalog/index.txt?_rsc=1"], ["catalog/__next.catalog.txt"], ["frames/frame_0001.jpg"], ["hero.mp4"], ["zxing/zxing_reader.wasm"],
    ["catalog/", { mode: "cors" }], ["build-id.json", { mode: "navigate" }], ["catalog", { mode: "navigate" }], ["catalog/?_v=123", { mode: "navigate" }], ["admin/quotes/?q=7&_v=1", { mode: "navigate" }],
    ["login/", { method: "POST", mode: "navigate" }], ["_next/static/chunks/a.js", { method: "HEAD" }], ["pimg/480/a.jpg", { method: "PUT" }], ["icons/icon-192.png", { method: "DELETE" }], ["pimg/480/a.jpg", { headers: { range: "bytes=0-1" } }],
    ["/", { mode: "navigate" }], ["/other-shop/", { mode: "navigate" }], ["/other-shop/_next/static/chunks/a.js"], ["/other-shop/pimg/480/a.jpg"], ["/kerem-orders-2/", { mode: "navigate" }],
  ];
  for (const [url, more] of yes) assert.ok(p.ask(url, more), `should answer ${url}`);
  for (const [url, more] of no) assert.equal(p.ask(url, more), undefined, `should not touch ${more?.method ?? "GET"} ${url}`);
});

await test("a page comes from the network, also when a copy is there; the browser's early question is the only one", async () => {
  const p = phone((path) => (path === "catalog/" ? page("old") : new Answer()));
  await p.warm();
  p.asked.length = 0;
  assert.equal(await buildOf(p.open("catalog/?cat=x", { preload: Promise.resolve(page("new")) })), "new");
  await p.settled();
  assert.deepEqual(p.asked, []);
});

await test("the network takes too long: the copy after 400 ms, and the late answer is kept with its files for the next time", async () => {
  let live = page("old", ["a.js"]);
  let delay = 0;
  const p = phone(async (path) => { if (path === "catalog/") { await sleep(delay); return live.clone(); } return new Answer(); });
  await p.warm();
  [live, delay] = [page("new", ["b.js", "c.css"]), 700];
  const t = Date.now();
  assert.equal(await buildOf(p.open("catalog/")), "old");
  assert.ok(Date.now() - t >= 390 && Date.now() - t < 650, `${Date.now() - t} ms`);
  await p.settled();
  assert.ok(["_next/static/chunks/b.js", "_next/static/chunks/c.css"].every((f) => p.caches.names(STATIC).includes(f)));
  assert.equal(await buildOf(p.open("catalog/")), "new");
  await p.settled();
});

await test("no copy: it waits for the network, however long, and its failure is the browser's failure", async () => {
  const p = phone(async () => { await sleep(600); return page("new"); });
  assert.equal(await buildOf(p.open("catalog/")), "new");
  await assert.rejects(phone(() => undefined).open("catalog/"), /Failed to fetch/);
  await assert.rejects(phone(() => undefined).open("catalog/", { preload: Promise.reject(new TypeError("Failed to fetch")) }), /Failed to fetch/);
});

await test("no line: the copy at once, for every address of the page; GitHub's own trouble (503) counts as no line, 404 does not", async () => {
  let live = () => page("old");
  const p = phone((path) => (path === "catalog/" || path.startsWith("catalog/?") ? live() : new Answer()));
  await p.warm();
  live = () => undefined;
  const t = Date.now();
  assert.equal(await buildOf(p.open("catalog/?x=1")), "old");
  assert.ok(Date.now() - t < 200);
  live = () => new Answer("Unicorn", { status: 503 });
  assert.equal(await buildOf(p.open("catalog/")), "old");
  live = () => new Answer("not here", { status: 404 });
  assert.equal((await p.open("catalog/")).status, 404);
  await p.settled();
  assert.equal(p.caches.names(PAGES).length, 1);
});

await test("a page is kept only together with all its files; the script for old browsers is not one of them", async () => {
  const missing = new Set(["_next/static/chunks/b.js"]);
  const p = phone((path) => (path.endsWith("/") ? page("new", ["a.js", "b.js"]) : missing.has(path) ? new Answer("gone", { status: 404 }) : new Answer()));
  await p.warm();
  assert.deepEqual(p.caches.names(PAGES), []);
  missing.clear();
  await p.warm();
  assert.deepEqual(p.caches.names(PAGES), ["catalog/"]);
  assert.ok(!p.asked.some((a) => a.includes("old-browsers")));
  // A newer page whose files did not all come does not push out the complete one.
  const q = phone((path) => (path.endsWith("/") ? page("newer", ["x.js"]) : undefined), p.caches);
  await q.warm();
  assert.equal(await buildOf(p.caches.match(`${SITE}catalog/`, { cacheName: PAGES })), "new");
});

await test("the files in a page: from tags, preloads and the data of Next, each once", async () => {
  const f = `${BASE}_next/static/`;
  const html = `<link rel="preload" href="${f}media/a-s.p.0x~1.woff2" as="font"/><link rel="stylesheet" href="${f}chunks/0e0ya.css" data-precedence="next"/><script src="${f}chunks/0qgq.-.c2s.js" async=""></script><script src="${f}chunks/0qgq.-.c2s.js" async></script><script>self.__next_f.push([1,"2:I[1,[\\"${f}chunks/in-data.js\\",\\"${f}chunks/turbopack-2o.js\\"]"])</script><SCRIPT SRC="${f}chunks/legacy.js" NOMODULE></SCRIPT>`;
  const p = phone((path) => (path.endsWith("/") ? new Answer(html, { headers: { "content-type": "text/html" } }) : new Answer()));
  await p.warm();
  assert.deepEqual(p.caches.names(STATIC).sort(), ["chunks/0e0ya.css", "chunks/0qgq.-.c2s.js", "chunks/in-data.js", "chunks/turbopack-2o.js", "media/a-s.p.0x~1.woff2"].map((x) => `_next/static/${x}`).sort());
});

await test("code comes from the phone; an error, a redirect or a page in its place is never kept", async () => {
  let live = new Answer("code");
  const p = phone(() => live.clone());
  const url = "_next/static/chunks/a.js";
  for (const bad of [new Answer("x", { status: 404 }), new Answer("x", { status: 206 }), new Answer("x", { redirected: true }), new Answer("x", { type: "opaque", status: 0 }), new Answer("<html>", { headers: { "content-type": "text/html" } })]) {
    live = bad;
    assert.equal((await p.ask(url)).status, bad.status, "the page gets what came");
    await p.settled();
    assert.deepEqual(p.caches.names(STATIC), []);
  }
  live = new Answer("code");
  assert.equal(await (await p.ask(url)).text(), "code");
  await p.settled();
  p.asked.length = 0;
  assert.equal(await (await p.ask(url)).text(), "code");
  assert.deepEqual(p.asked, []);
});

await test("a photo: the copy at once; older than a week it is checked behind, and a new picture is there the next time", async () => {
  let live = new Answer("first", { headers: { "content-type": "image/webp", date: new Date(Date.now() - 8 * 86_400_000).toUTCString() } });
  const p = phone(() => live.clone());
  const show = async () => { const text = await (await p.ask("pimg/480/1_a.webp")).text(); await p.settled(); return text; };
  await show();
  live = new Answer("second", { headers: { "content-type": "image/webp" } });
  assert.equal(await show(), "first");
  assert.equal(await show(), "second");
  assert.equal(p.asked.length, 2, "fresh: no question");
  // No line while checking: the old picture stays.
  const q = phone(() => undefined, new Storage());
  await (await q.caches.open(PHOTOS)).put(`${SITE}pimg/480/1_b.webp`, new Answer("mine", { headers: { date: "Mon, 01 Jan 2024 00:00:00 GMT" } }));
  assert.equal(await (await q.ask("pimg/480/1_b.webp")).text(), "mine");
  await q.settled();
  assert.deepEqual(q.caches.names(PHOTOS), ["pimg/480/1_b.webp"]);
});

await test("storage that is broken, or never answers, is never worse than no worker", async () => {
  for (const state of [{ broken: true }, { silent: true }]) {
    const p = phone((path) => (path.endsWith("/") ? page("new") : new Answer("code")), new Storage(state));
    const t = Date.now();
    assert.equal(await buildOf(p.open("catalog/")), "new");
    assert.ok(Date.now() - t < 300, "a page does not wait for storage");
    assert.equal(await (await p.ask("_next/static/chunks/a.js")).text(), "code");
    assert.equal(await (await p.ask("pimg/480/a.jpg")).text(), "code");
    assert.ok(Date.now() - t < 4500);
  }
});

await test("the phone is full: the photos make room, and no page is kept without its files", async () => {
  const caches = new Storage({ room: 6 });
  const p = phone((path) => (path.endsWith("/") ? page("new", ["a.js", "b.js"]) : new Answer()), caches);
  for (let i = 0; i < 6; i++) await p.ask(`pimg/480/${i}.jpg`);
  await p.settled();
  assert.equal(caches.names(PHOTOS).length, 6);
  await p.warm();
  assert.deepEqual([caches.names(PHOTOS), caches.names(PAGES)], [[], []]);
  await p.warm();
  assert.deepEqual(caches.names(PAGES), ["catalog/"]);
});

await test("limits: 250 files, 1,200 photos, 40 pages. The oldest go, but no file that a kept page needs", async () => {
  const p = phone((path) => (path.endsWith("/") ? page("new", ["first.js"]) : new Answer()));
  await p.warm("p/0/");
  const fill = async (name, count, url) => { const c = await p.caches.open(name); for (let i = 0; i < count; i++) await c.put(`${SITE}${url(i)}`, new Answer()); };
  await fill(STATIC, 300, (i) => `_next/static/chunks/${i}.js`);
  await fill(PHOTOS, 1300, (i) => `pimg/480/${i}.jpg`);
  for (let i = 1; i < 45; i++) await (await p.caches.open(PAGES)).put(`${SITE}p/${i}/`, page("new", ["first.js"]));
  await p.warm("p/99/");
  const [files, photos, pages] = [STATIC, PHOTOS, PAGES].map((c) => p.caches.names(c));
  assert.deepEqual([files.length, photos.length, pages.length], [250, 1200, 40]);
  assert.ok(files.includes("_next/static/chunks/first.js"), "the oldest file of all, but in use");
  assert.ok(files.includes("_next/static/chunks/299.js") && !files.includes("_next/static/chunks/0.js"));
  assert.ok(photos.includes("pimg/480/1299.jpg") && !photos.includes("pimg/480/0.jpg"));
  assert.ok(pages.includes("p/99/") && !pages.includes("p/0/"));
});

await test("a strange message does nothing", async () => {
  const p = phone((path) => (path.endsWith("/") ? page("new") : new Answer()));
  for (const data of [undefined, null, "kt-warm", { type: "other" }, { type: "kt-warm" }, { type: "kt-warm", page: "https://evil.example/", files: ["https://evil.example/a.js", `${ORIGIN}/other-shop/a.js`] }, { type: "kt-warm", page: "//evil.example/", files: [] }]) await p.event("message", { data });
  assert.deepEqual(p.asked, []);
});

await test("taking over: at once, our old versions go, other sites of the owner keep theirs", async () => {
  const caches = new Storage();
  for (const name of [STATIC, PAGES, "kt-static-v0", "kt-html-v2", "kt-notes", "other-shop-static-v1"]) await caches.open(name);
  const p = phone(undefined, caches);
  await p.event("install");
  await p.event("activate");
  assert.deepEqual(p.did, ["skipWaiting", "preload", "claim"]);
  assert.deepEqual((await caches.keys()).sort(), [STATIC, PAGES, "kt-notes", "other-shop-static-v1"].sort());
});

await test("what is not of this site does not wake it, in browsers that can do that; no other browser minds", async () => {
  const rules = [];
  await phone().event("install", { addRoutes: async (rule) => { rules.push(JSON.parse(JSON.stringify(rule))); } });
  assert.deepEqual(rules, [{ condition: { not: { urlPattern: `${BASE}*` } }, source: "network" }]);
  for (const addRoutes of [undefined, async () => { throw new TypeError("unknown condition"); }, () => { throw new TypeError("unknown"); }, () => undefined]) {
    const p = phone();
    await p.event("install", { addRoutes });
    assert.deepEqual(p.did, ["skipWaiting"]);
  }
});

await test("the kill file: no fetch listener, ours deleted, others kept, and it removes itself even when deleting fails", async () => {
  const caches = new Storage();
  for (const name of [STATIC, PHOTOS, PAGES, "kt-static-v9", "kt-notes", "other-shop-v1"]) await caches.open(name);
  const p = phone(undefined, caches, "kill.js");
  assert.equal(p.on.fetch, undefined);
  await p.event("install");
  await p.event("activate");
  assert.deepEqual([p.did, (await caches.keys()).sort()], [["skipWaiting", "unregister"], ["kt-notes", "other-shop-v1"]]);
  const stuck = new Storage({ stuck: STATIC });
  await stuck.open(STATIC);
  const q = phone(undefined, stuck, "kill.js");
  await q.event("activate").catch(() => {});
  assert.deepEqual(q.did, ["unregister"]);
});

await test("the names of the caches are the same in the worker, the kill file and lib/siteUpdate.ts", () => {
  const lib = readFileSync(join(here, "..", "lib", "siteUpdate.ts"), "utf8");
  assert.ok(lib.includes(`const PAGES = "${PAGES}"`));
  const ours = /\/\^kt-\(static\|photo\|html\)-\//;
  for (const text of [lib, code("worker.js"), code("kill.js")]) assert.match(text, ours);
  assert.ok(code("worker.js").includes(`STATIC = "${STATIC}", PHOTOS = "${PHOTOS}", PAGES = "${PAGES}"`));
});

console.log(`\n${n} service worker tests passed`);
