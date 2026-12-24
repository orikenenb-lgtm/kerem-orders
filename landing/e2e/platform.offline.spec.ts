import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mockSupabase, newShop, PRODUCTS, seedSession } from "./mockSupabase";

// The service worker, the automatic update and the files that disappear with a
// deploy, in a real browser against a server that behaves like GitHub Pages
// (max-age=600, ETag, 404 for the files of an older build).
//
// Playwright's route() switches the HTTP cache off, and that cache plays a part in
// most questions below, so it is used only where a test says so. Nothing can reach
// the internet: every host name but this machine resolves to nowhere.

const OUT = join(__dirname, "..", "out");
const PAGES = "kt-html-v1", STATIC = "kt-static-v1", PHOTOS = "kt-photo-v1";
const KILL = readFileSync(join(__dirname, "..", "app", "sw.js", "kill.js"), "utf8");

// ------------------------------------------------------------------ harness --

const made: string[] = [];
const filesIn = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? filesIn(join(dir, f)) : [join(dir, f)]));

/** The export of this code as a published build: with a build id, and with its own
 *  names for all code files, as if every one of them had changed since the last deploy.
 *  `code`: what those names begin with. */
function publish(id: string, code = id): string {
  const dir = mkdtempSync(join(tmpdir(), `kt-${code}-`));
  made.push(dir);
  cpSync(OUT, dir, { recursive: true, filter: (f) => !/\/(frames|p)$|\.mp4$/.test(f) });
  const statics = join(dir, "_next", "static");
  const nextId = readdirSync(statics).find((f) => existsSync(join(statics, f, "_buildManifest.js")))!;
  const names = readdirSync(join(statics, "chunks")).filter((f) => /\.(js|css)$/.test(f));
  const anyName = new RegExp([nextId, ...names].map((n) => n.replace(/[.~+*?()[\]\\]/g, "\\$&")).join("|"), "g");
  for (const f of filesIn(dir).filter((x) => /\.(html|txt|js|css|json)$/.test(x))) {
    const text = readFileSync(f, "utf8").replace(anyName, (n) => (n === nextId ? code + n.slice(code.length) : `${code}-${n}`));
    writeFileSync(f, text.replace(/(<html[^>]* data-build=")[^"]*"/, `$1${id}"`));
  }
  for (const n of names) renameSync(join(statics, "chunks", n), join(statics, "chunks", `${code}-${n}`));
  renameSync(join(statics, nextId), join(statics, code + nextId.slice(code.length)));
  writeFileSync(join(dir, "build-id.json"), JSON.stringify({ id }));
  return dir;
}

let A = "", B = "";
test.beforeAll(() => { A = publish("aaaa"); B = publish("bbbb"); });
test.afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

/** Two folders as one site: what is missing in `over` comes from `under`. */
function mixed(under: string, over: string, only: (file: string) => boolean): string {
  const dir = mkdtempSync(join(tmpdir(), "kt-mixed-"));
  made.push(dir);
  cpSync(under, dir, { recursive: true });
  cpSync(over, dir, { recursive: true, filter: (f) => statSync(f).isDirectory() || only(f) });
  return dir;
}

type Request = { path: string; method: string; status: number; navigation: boolean };
type Site = { dir: string; maxAge?: number; htmlDelay?: number; down?: boolean; error?: number; onRequest?: (r: Request) => void | Promise<void> };
type World = { site: Site; url: string; log: Request[]; context: BrowserContext; page: Page; errors: string[] };

/** One phone and one site. `workers: "block"` = a browser without service workers. */
async function world(run: (w: World) => Promise<void>, { workers = "allow" as "allow" | "block" } = {}) {
  const site: Site = { dir: A, maxAge: 600 };
  const { startPages } = await import("../scripts/serve-out.mjs"); // an ES module: Playwright cannot load it any other way
  const server = await startPages(site);
  const browser = await chromium.launch({
    executablePath: "/opt/pw-browsers/chromium",
    args: ["--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--disable-component-update", "--disable-background-networking"],
  });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "he-IL", serviceWorkers: workers });
  // The diary of a tab: every page that was loaded in it, of which build, and when.
  await context.addInitScript(() => addEventListener("DOMContentLoaded", () => {
    sessionStorage.diary = JSON.stringify([...JSON.parse(sessionStorage.diary ?? "[]"), { build: document.documentElement.dataset.build ?? null, at: Date.now() }]);
  }));
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await run({ site, url: `http://127.0.0.1:${server.port}/kerem-orders/`, log: server.log as Request[], context, page, errors });
  } finally {
    await browser.close();
    server.close();
  }
}

/** The page runs: React has started in it. */
const running = (page: Page, timeout = 10_000) => page.waitForFunction(() => window.ktRuns === true, null, { timeout });
const buildOf = (page: Page) => page.evaluate(() => document.documentElement.dataset.build);
const keptIn = (page: Page, cache: string) => page.evaluate(async (c) => ((await caches.has(c)) ? (await (await caches.open(c)).keys()).map((r) => r.url) : []), cache);
/** The worker holds this page, which it does only with all its files. Of which build? */
const keptBuild = (page: Page, path: string) => page.evaluate(async ([c, p]) => (await (await caches.match(new URL(p, `${location.origin}/kerem-orders/`).href, { cacheName: c }))?.text())?.match(/data-build="([^"]*)"/)?.[1] ?? null, [PAGES, path]);
const untilKept = (page: Page, path: string, build = "aaaa") => expect.poll(() => keptBuild(page, path), { timeout: 15_000 }).toBe(build);
async function visit(w: World, path: string) {
  const from = w.log.length;
  await w.page.goto(w.url + path, { waitUntil: "commit" });
  await running(w.page);
  // Its first question about a new build is answered before the test goes on (and publishes one).
  if (!w.site.down) await expect.poll(() => w.log.slice(from).some((r) => r.path.includes("/build-id.json") && r.status === 200)).toBe(true);
}
async function visitAndKeep(w: World, path = "accessibility/", build = "aaaa") {
  await visit(w, path);
  await untilKept(w.page, path, build);
}
const diary = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.diary) as { build: string; at: number }[]);
/** The builds of all pages loaded in this tab so far. */
const loaded = async (page: Page) => (await diary(page)).map((d) => d.build).join(" ");
/** Until the tab has loaded a page of this build and it runs; nothing is said about what came before. */
async function untilBuild(page: Page, build: string) {
  await expect.poll(() => buildOf(page).catch(() => ""), { timeout: 15_000 }).toBe(build); // a page that is just being replaced has no answer
  await running(page);
}
const backToTheTab = (page: Page) => page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
/** A link of the page, followed inside the site (no page load), like a tap. */
const follow = (page: Page, path: string) => page.evaluate((p) => document.querySelector<HTMLAnchorElement>(`a[href="/kerem-orders/${p}"]`)!.click(), path);
const files = (log: Request[]) => log.filter((r) => r.path.includes("/_next/static/"));

// ------------------------------------------------------------ what it brings --

test("first visit: nothing is downloaded twice, the worker comes last, and the page is kept with all its files", async () => {
  await world(async (w) => {
    await visitAndKeep(w);
    const asked = files(w.log).map((r) => r.path);
    expect(asked.length).toBeGreaterThan(8);
    expect(new Set(asked).size, "each file once").toBe(asked.length);
    expect(w.log.filter((r) => r.navigation).length, "the page once").toBe(1);
    expect(w.log.findIndex((r) => r.path.endsWith("/sw.js"))).toBeGreaterThan(w.log.findLastIndex((r) => r.path.includes("/_next/static/")));
    // All that the page names is kept, except the script for browsers from before 2018.
    const html = readFileSync(join(A, "accessibility", "index.html"), "utf8");
    const old = html.match(/<script src="([^"]+)" noModule/i)![1];
    const named = [...new Set([...html.matchAll(/\/kerem-orders\/_next\/static\/[^"'\\ ]+?\.(?:js|css|woff2)/g)].map((m) => m[0]))].filter((p) => p !== old);
    const kept = (await keptIn(w.page, STATIC)).map((u) => new URL(u).pathname);
    expect(named.filter((p) => !kept.includes(p))).toEqual([]);
    expect(kept).not.toContain(old);
    expect(w.errors).toEqual([]);
  });
});

test("next day: no code, style or font is asked for again", async () => {
  await world(async (w) => {
    w.site.maxAge = 0; // every file is past its 10 minutes
    await visitAndKeep(w);
    w.log.length = 0;
    await visit(w, "accessibility/?from=yesterday");
    await w.page.waitForTimeout(500);
    expect(files(w.log)).toEqual([]);
    expect(w.log.filter((r) => r.navigation).length, "the page itself is asked for, so a new build shows at once").toBe(1);
  });
});

test("the database is asked without waking the worker: only what is of this site passes it", async () => {
  await world(async (w) => {
    const cdp = await w.context.newCDPSession(w.page);
    let rules: unknown;
    cdp.on("ServiceWorker.workerVersionUpdated", ({ versions }) => {
      const now = versions.find((v) => v.status === "activated") as { routerRules?: string } | undefined;
      if (now) rules = (JSON.parse(now.routerRules ?? "[]") as { condition: { not?: { urlPattern: { pathname: string; hostname: string } } }; source: string[] }[])
        .map((r) => [r.condition.not?.urlPattern.hostname, r.condition.not?.urlPattern.pathname, ...r.source]);
    });
    await cdp.send("ServiceWorker.enable");
    await visitAndKeep(w);
    await expect.poll(() => rules).toEqual([["127.0.0.1", "/kerem-orders/*", "network"]]);
  });
});

test("the site is slow, or gone: a page that was here before starts from the phone", async () => {
  await world(async (w) => {
    w.site.maxAge = 0; // or the browser's own cache has the page for ten minutes
    await visitAndKeep(w);
    await visitAndKeep(w, "login/");
    w.site.htmlDelay = 20_000;
    w.page.setDefaultNavigationTimeout(5000); // or it would simply wait for the site
    await visit(w, "accessibility/");
    await expect(w.page.locator("h1")).toBeVisible();
    w.site.down = true;
    for (const path of ["accessibility/", "login/", "accessibility/?whatever=1"]) {
      await visit(w, path);
      await expect(w.page.locator("h1").first()).toBeVisible();
    }
    expect(w.errors).toEqual([]);
    // A page that was never here: the browser's own message, as without a worker.
    await expect(w.page.goto(`${w.url}register/`)).rejects.toThrow(/ERR_/);
  });
});

test("the catalogue of a signed-in customer, the site slow by twelve seconds and then gone: products with his prices", async () => {
  await world(async (w) => {
    // With route(), so the browser's own cache is off: what comes here comes from the worker.
    await mockSupabase(w.context, { rocket: true });
    await seedSession(w.context);
    await visitAndKeep(w, "catalog/");
    /** ms from the start of the page load to the frame that has the first product with its price. */
    const priced = async () => Math.round(await (await w.page.waitForFunction((name) => Array.from(document.querySelectorAll(".kt-card")).some((c) => c.textContent!.includes(name) && c.textContent!.includes("₪12")) && performance.now(), PRODUCTS[0].name, { polling: "raf", timeout: 10_000 })).jsonValue() as number);
    await priced();
    await w.page.waitForTimeout(1000);
    const cdp = await w.context.newCDPSession(w.page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    const took: number[] = [];
    for (const trouble of [{ htmlDelay: 12_000 }, { down: true }]) {
      Object.assign(w.site, { htmlDelay: 0, down: false }, trouble);
      await w.page.goto(`${w.url}catalog/`, { waitUntil: "commit" });
      took.push(await priced());
    }
    console.log(`products with prices: site slow by 12 s ${took[0]} ms, site gone ${took[1]} ms (CPU 4 times slower)`);
    expect(took[0], "long before the site answers").toBeLessThan(8000); // 0.7 s on GitHub's machine, 1 to 4 s on a very busy one
    expect(w.errors).toEqual([]);
  });
});

test("GitHub in trouble (503): the kept page is better than that. A page that is gone (404) is gone", async () => {
  await world(async (w) => {
    w.site.maxAge = 0;
    await visitAndKeep(w);
    w.site.error = 503;
    await visit(w, "accessibility/");
    await expect(w.page.locator("h1")).toHaveText("הצהרת נגישות");
    w.site.error = 404;
    expect((await w.page.goto(`${w.url}accessibility/`))!.status()).toBe(404);
  });
});

// ------------------------------------------------------------- a new version --

test("a new build on a normal line: there at the first load, without a reload", async () => {
  await world(async (w) => {
    w.site.maxAge = 0;
    await visitAndKeep(w);
    w.site.dir = B;
    await visitAndKeep(w, "accessibility/", "bbbb");
    expect(await loaded(w.page)).toBe("aaaa bbbb");
    expect(w.errors).toEqual([]);
  });
});

test("a new build on a slow line: the old page first, then the new one by itself, with one reload", async () => {
  await world(async (w) => {
    w.site.maxAge = 0;
    await visitAndKeep(w);
    w.site.dir = B;
    w.site.htmlDelay = 1500;
    await w.page.goto(`${w.url}accessibility/`, { waitUntil: "commit" });
    await untilBuild(w.page, "bbbb");
    await w.page.waitForTimeout(3000);
    expect(await loaded(w.page), "the first visit, the kept page, the new one").toBe("aaaa aaaa bbbb");
    expect(w.errors).toEqual([]);
  });
});

test("a tab that was open during the deploy: new at the first look at it, once", async () => {
  await world(async (w) => {
    await visitAndKeep(w);
    w.site.dir = B;
    await backToTheTab(w.page);
    await untilBuild(w.page, "bbbb");
    await backToTheTab(w.page);
    await w.page.waitForTimeout(1500);
    expect(await loaded(w.page)).toBe("aaaa bbbb");
  });
});

test("the servers disagree for a while: tries again after 1, 2, 5 and 10 minutes, never a loop", async () => {
  test.slow(); // 69 made-up minutes, and every half of one waits for real requests
  await world(async (w) => {
    await w.context.clock.install();
    await visit(w, "accessibility/");
    // Says that B is there, and still sends the pages of A.
    w.site.dir = mixed(A, B, (f) => f.endsWith("build-id.json"));
    // Real time for the requests, made-up time for the waiting.
    const minutes = async (n: number) => { for (let i = 0; i < n * 2; i++) { await w.page.clock.runFor(30_000); await w.page.waitForTimeout(250); } };
    await minutes(45);
    const at = (await diary(w.page)).map((d) => d.at);
    const waits = at.slice(1).map((t, i) => (t - at[i]) / 60_000);
    // The first one is the minute until the page looks for the first time. It looks once a
    // minute, so a try may come up to a minute later than promised, but never sooner.
    const promised = [1, 1, 2, 5, 10, 10, 10];
    expect(waits.map((m, i) => m > promised[i] - 0.05 && m < promised[i] + 1), `minutes: ${waits}`).toEqual(promised.map(() => true));
    w.site.dir = B;
    await minutes(12);
    expect(await buildOf(w.page)).toBe("bbbb");
    const loads = (await diary(w.page)).length;
    await minutes(12);
    expect((await diary(w.page)).length, "and then it is over").toBe(loads);
  });
});

/** The update leaves a page alone for half a minute after the last touch. */
const halfAMinute = async (page: Page) => { await page.clock.runFor(31_000); await page.waitForTimeout(300); };

test("nobody loses what he is typing; quantities of the cart do not hold up the update", async () => {
  await world(async (w) => {
    await w.context.clock.install();
    await visit(w, "login/");
    w.site.dir = B;
    const field = w.page.locator("input").first();
    await field.fill("050");
    await halfAMinute(w.page);
    await backToTheTab(w.page);
    await w.page.waitForTimeout(1000);
    expect(await loaded(w.page)).toBe("aaaa");
    // A field whose value is stored counts only while the cursor is in it.
    await w.page.evaluate(() => { for (const i of document.querySelectorAll("input")) i.dataset.autoupdate = "ignore"; });
    await field.focus();
    await backToTheTab(w.page);
    await w.page.waitForTimeout(1000);
    expect(await loaded(w.page)).toBe("aaaa");
    await field.blur();
    await backToTheTab(w.page);
    await untilBuild(w.page, "bbbb");
  });
});

test("his finger was here a moment ago: he reads, and the page does not jump away under him", async () => {
  await world(async (w) => {
    await w.context.clock.install();
    await visit(w, "accessibility/");
    w.site.dir = B;
    await w.page.locator("h1").first().click();
    await w.page.clock.runFor(25_000);
    await backToTheTab(w.page);
    await w.page.waitForTimeout(1000);
    expect(await loaded(w.page)).toBe("aaaa");
    await w.page.clock.runFor(20_000); // nobody has to look at the tab again
    await untilBuild(w.page, "bbbb");
  });
});

test("something is being saved: the update waits until it is through", async () => {
  await world(async (w) => {
    await w.context.clock.install();
    let answer = () => {};
    const answered = new Promise<void>((ok) => { answer = ok; });
    await w.context.route(/supabase\.co\/auth\/v1\/token/, async (route) => { await answered; await route.fulfill({ status: 400, json: { code: 400, msg: "no" } }).catch(() => {}); });
    await visit(w, "login/");
    await w.page.locator('input[autocomplete="username"]').fill("someone@example.invalid");
    await w.page.locator("#login-password").fill("not a real password");
    await w.page.locator("form button[type=submit]").click();
    await w.page.evaluate(() => { for (const i of document.querySelectorAll("input")) i.dataset.autoupdate = "ignore"; });
    w.site.dir = B;
    await halfAMinute(w.page);
    await backToTheTab(w.page);
    await w.page.waitForTimeout(1500);
    expect(await loaded(w.page)).toBe("aaaa");
    answer();
    await w.page.waitForTimeout(300);
    await w.page.clock.runFor(20_000);
    await untilBuild(w.page, "bbbb"); // without another look at the tab
  });
});

/** A customer with a full cart in front of her, on /catalog. */
async function atTheCart(w: World) {
  await w.context.clock.install();
  await mockSupabase(w.context, { rocket: true, shop: newShop({ settings: [{ key: "min_order_total", value: "1000" }] }) });
  await seedSession(w.context);
  await visit(w, "catalog/");
  await w.page.getByRole("button", { name: /העגלה \(/ }).click();
  return w.page.getByRole("dialog", { name: "עגלת הקניות" });
}

test("an order is on its way, and so far it has only asked: the update waits until it is through", async () => {
  await world(async (w) => {
    const drawer = await atTheCart(w);
    let answer = () => {};
    const answered = new Promise<void>((ok) => { answer = ok; });
    await w.context.route(/rest\/v1\/price_overrides/, async (route) => { await answered; await route.fallback(); });
    await w.context.route(/rest\/v1\/orders/, (route) => route.fulfill({ status: 201, json: { id: "11111111-2222" } }));
    await drawer.getByRole("button", { name: "שליחת הזמנה למנהל" }).click();
    w.site.dir = B;
    await halfAMinute(w.page);
    await backToTheTab(w.page);
    await w.page.waitForTimeout(1500);
    expect(await loaded(w.page)).toBe("aaaa");
    answer();
    const sent = w.page.getByRole("heading", { name: "ההזמנה נשלחה!" });
    await expect(sent).toBeVisible();
    // Now she reads the number of her order: that page is not taken away either.
    await w.page.clock.runFor(90_000);
    await w.page.waitForTimeout(500);
    await expect(sent).toBeVisible();
    await w.page.getByRole("button", { name: "להזמנה נוספת" }).click();
    await halfAMinute(w.page);
    await w.page.clock.runFor(20_000);
    await untilBuild(w.page, "bbbb");
  });
});

test("the open cart: the update waits, as long as nothing went wrong. After a refused order only what she typed holds it up", async () => {
  test.slow(); // 5 s on GitHub's machine, 30 on a very busy one
  await world(async (w) => {
    const drawer = await atTheCart(w);
    const phoneField = drawer.getByLabel("טלפון"), send = drawer.getByRole("button", { name: "שליחת הזמנה למנהל" });
    await expect(phoneField).toHaveValue("050-000-1001");
    w.site.dir = B;
    const nothingHappens = async () => { await halfAMinute(w.page); await backToTheTab(w.page); await w.page.waitForTimeout(1000); expect(await loaded(w.page)).toBe("aaaa"); };
    await nothingHappens();
    // The old database is closed: only the new build knows the new address.
    await w.context.route(/rest\/v1\/orders/, (route) => route.fulfill({ status: 403, json: { code: "42501", message: "closed" } }));
    await phoneField.fill("050-1");
    await send.click();
    await expect(drawer.getByRole("alert")).toBeVisible();
    await nothingHappens();
    // The same without a phone number of her own.
    const from = w.log.length;
    await w.page.reload();
    await untilBuild(w.page, "bbbb");
    await expect.poll(() => w.log.slice(from).some((r) => r.path.includes("/build-id.json") && r.status === 200)).toBe(true); // as in visit()
    w.site.dir = A;
    // The cart was open, so it is open again (app/catalog/CartDrawer.tsx).
    await expect(phoneField).toHaveValue("050-000-1001");
    await send.click();
    await expect(drawer.getByRole("alert")).toBeVisible();
    await halfAMinute(w.page);
    await w.page.clock.runFor(60_000);
    await untilBuild(w.page, "aaaa");
    await expect(send, "the cart is still open, and full").toBeEnabled();
  });
});

// ------------------------------------- files that a deploy has taken away --

test("an old tab follows a link after a deploy: the new version opens, without an error", async () => {
  await world(async (w) => {
    await visitAndKeep(w);
    w.site.dir = B;
    await follow(w.page, "login/");
    await untilBuild(w.page, "bbbb");
    expect(new URL(w.page.url()).pathname).toBe("/kerem-orders/login/");
    await expect(w.page.locator("#login-password")).toBeVisible();
    expect(w.errors).toEqual([]);
  });
});

test("the nightly rebuild, the same build id with other files: yesterday's page starts on a slow line, an old tab goes on, nothing reloads", async () => {
  await world(async (w) => {
    w.site.maxAge = 0;
    /** What the names of the code files begin with, in this page and in a kept one. */
    const code = () => w.page.evaluate(() => [...new Set(Array.from(document.scripts, (x) => x.src.match(/\/chunks\/(\w{4})-/)?.[1]).filter(Boolean))].join());
    const keptCode = (path: string) => w.page.evaluate(async ([c, p]) => (await (await caches.match(new URL(p, `${location.origin}/kerem-orders/`).href, { cacheName: c }))?.text())?.match(/\/chunks\/(\w{4})-/)?.[1], [PAGES, path]);
    await visitAndKeep(w);
    w.site.dir = publish("aaaa", "cccc");
    await follow(w.page, "login/");
    await expect(w.page.locator("#login-password")).toBeVisible();
    await expect.poll(code).toBe("cccc");
    w.site.htmlDelay = 3000;
    await visit(w, "accessibility/");
    expect(await code(), "complete, from the phone").toBe("aaaa");
    await expect.poll(() => keptCode("accessibility/"), { timeout: 15_000 }).toBe("cccc");
    w.site.down = true;
    await visit(w, "accessibility/");
    expect(await code(), "the late answer of the last visit").toBe("cccc");
    expect(await loaded(w.page), "four pages, each loaded once").toBe("aaaa aaaa aaaa aaaa");
    expect(w.errors).toEqual([]);
  });
});

/** The code files that only the sign-in page names. */
function loginCode(dir: string) {
  const code = (page: string) => [...readFileSync(join(dir, page, "index.html"), "utf8").matchAll(/<script src="([^"]+)" async/g)].map((m) => m[1]);
  const others = code("accessibility");
  return code("login").filter((f) => !others.includes(f));
}

test("a code file is gone in the middle of a visit: the page loads the new version, it does not say that something broke", async () => {
  await world(async (w) => {
    await visit(w, "accessibility/");
    // Pages and code are new, the texts of the router still come from an old server.
    w.site.dir = mixed(A, B, (f) => !f.endsWith(".txt"));
    for (const f of loginCode(A)) rmSync(join(w.site.dir, f.replace("/kerem-orders/", "")));
    const shown: string[] = [];
    await w.page.exposeFunction("seen", (text: string) => { shown.push(text); });
    await w.page.evaluate(() => { new MutationObserver(() => { void (window as unknown as { seen(t: string): void }).seen(document.body.innerText); }).observe(document.body, { subtree: true, childList: true }); });
    await follow(w.page, "login/");
    await untilBuild(w.page, "bbbb");
    await expect(w.page.locator("#login-password")).toBeVisible();
    expect(w.log.some((r) => r.status === 404 && loginCode(A).includes(r.path)), "the file was really missing").toBe(true);
    expect(shown.join()).not.toContain("משהו השתבש");
    expect(await loaded(w.page)).toBe("aaaa bbbb");
  });
});

test("a code file stays gone: one reload, then the message, and its button loads again", async () => {
  await world(async (w) => {
    await visit(w, "accessibility/");
    const [file] = loginCode(A);
    w.site.dir = mixed(A, A, () => true);
    rmSync(join(w.site.dir, file.replace("/kerem-orders/", "")));
    w.site.onRequest = (r) => (r.path === file ? new Promise((ok) => { setTimeout(ok, 700); }) : undefined);
    await follow(w.page, "login/");
    await expect(w.page.getByText("משהו השתבש")).toBeVisible({ timeout: 15_000 });
    expect(await loaded(w.page)).toBe("aaaa aaaa");
    w.site.dir = B;
    await w.page.getByRole("button", { name: "נסו שוב" }).click();
    await untilBuild(w.page, "bbbb");
  });
});

// The loader of Next waits for ever for a script that failed before it was there, and the
// page is dead without a word. Not every time: it was 21 of 32 loads without lib/headGuard.ts.
test("the bad news comes before Next has started: a message every time, never a dead page", async () => {
  await world(async (w) => {
    w.site.maxAge = 0;
    const [file] = loginCode(A);
    w.site.dir = mixed(A, A, () => true);
    rmSync(join(w.site.dir, file.replace("/kerem-orders/", "")));
    for (let i = 0; i < 8; i++) {
      const page = await w.context.newPage();
      // It has just loaded again, so it may not do that now.
      await page.addInitScript(() => { sessionStorage.setItem("kt-auto-reload", JSON.stringify({ why: "files", tries: 1, at: Date.now() })); });
      await page.goto(`${w.url}login/`, { waitUntil: "commit" });
      await expect(page.getByText("משהו השתבש"), `load ${i + 1}`).toBeVisible({ timeout: 12_000 });
      await page.close();
    }
  }, { workers: "block" });
});

for (const [what, file] of [["the first script", 0], ["the last script", -1], ["the style sheet", "css"]] as const) {
  test(`an old page out of the browser's own cache, and ${what} is gone: it does not stay dead`, async () => {
    await world(async (w) => {
      const html = readFileSync(join(A, "login", "index.html"), "utf8");
      const named = file === "css" ? [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)][0][1] : [...html.matchAll(/<script src="([^"]+)" async/g)].map((m) => m[1]).at(file)!;
      const gone = mixed(A, A, () => true);
      rmSync(join(gone, named.replace("/kerem-orders/", "")));
      w.site.dir = gone;
      // The deploy is complete as soon as the page has met the hole.
      w.site.onRequest = (r) => { if (r.path === named) setTimeout(() => { w.site.dir = B; }, 5); };
      await w.page.goto(`${w.url}login/`, { waitUntil: "commit" });
      await untilBuild(w.page, "bbbb");
      // On a busy machine the first page is replaced before its DOMContentLoaded, where the diary is written.
      expect(await loaded(w.page)).toMatch(/^(aaaa )?bbbb$/);
    }, { workers: "block" });
  });
}

test("a code file fails once, as on the way from Wi-Fi to the mobile network: the page starts without a reload", async () => {
  await world(async (w) => {
    const [file] = loginCode(A);
    let failures = 1;
    // Cut off after Next has started and before the file is there.
    w.site.onRequest = async (r) => { if (r.path === file) { await new Promise((ok) => { setTimeout(ok, 1200); }); w.site.down = failures-- > 0; setTimeout(() => { w.site.down = false; }, 50); } };
    await w.page.goto(`${w.url}login/`, { waitUntil: "commit" });
    await running(w.page);
    await w.page.locator('input[autocomplete="username"]').fill("050");
    await w.page.waitForTimeout(3500);
    expect(await loaded(w.page)).toBe("aaaa");
    expect(w.log.filter((r) => r.path === file).length).toBe(2);
  });
});

test("a dead page that cannot be helped yet: no hurry, but every 15 seconds, and it starts when the file is there", async () => {
  await world(async (w) => {
    await w.context.clock.install();
    const first = [...readFileSync(join(A, "login", "index.html"), "utf8").matchAll(/<script src="([^"]+)" async/g)][0][1];
    w.site.dir = mixed(A, A, () => true);
    rmSync(join(w.site.dir, first.replace("/kerem-orders/", "")));
    // The made-up clock also empties performance.getEntriesByType(), so here the guard cannot look back:
    // the 404 comes after it, as on any real line.
    w.site.maxAge = 0;
    w.site.onRequest = async (r) => { if (r.path === first) await new Promise((ok) => { setTimeout(ok, 200); }); };
    await w.page.goto(`${w.url}login/`, { waitUntil: "commit" });
    const loads = async () => (await diary(w.page).catch(() => [])).length;
    await expect.poll(loads, { timeout: 15_000 }).toBe(2);
    await w.page.waitForTimeout(1500);
    expect(await loads()).toBe(2);
    await w.page.clock.runFor(16_000);
    await expect.poll(loads, { timeout: 15_000 }).toBe(3);
    w.site.dir = B;
    await w.page.waitForTimeout(500);
    await w.page.clock.runFor(16_000);
    await untilBuild(w.page, "bbbb");
  }, { workers: "block" });
});

// ----------------------------------------------------- a cache is only a cache --

test("the first visit is cut off half way: nothing half is kept, and the next visit works", async () => {
  await world(async (w) => {
    w.site.maxAge = 0;
    await visitAndKeep(w); // the worker is in charge now
    w.site.dir = B;
    let left = 6;
    w.site.onRequest = (r) => { if (r.path.includes("/bbbb-") && left-- <= 0) w.site.down = true; }; // the line dies after six files of the new build
    await w.page.goto(`${w.url}accessibility/`, { waitUntil: "commit" });
    // He does not have to do anything: the last complete version starts instead.
    await untilBuild(w.page, "aaaa");
    expect(await loaded(w.page)).toBe("aaaa bbbb aaaa");
    w.site.onRequest = undefined;
    w.site.down = false;
    await visitAndKeep(w, "accessibility/", "bbbb");
    w.site.down = true;
    await visit(w, "accessibility/");
    expect(await buildOf(w.page)).toBe("bbbb");
  });
});

test("a slow line in the middle of a deploy, and one file of the new page is not there yet: the complete old page stays", async () => {
  await world(async (w) => {
    w.site.maxAge = 0;
    await visitAndKeep(w);
    // The pages are new already, build-id.json is not, and a file is missing.
    w.site.dir = mixed(A, B, (f) => !f.endsWith("build-id.json"));
    const [file] = [...readFileSync(join(B, "accessibility", "index.html"), "utf8").matchAll(/<script src="([^"]+)" async/g)].map((m) => m[1]);
    rmSync(join(w.site.dir, file.replace("/kerem-orders/", "")));
    w.site.htmlDelay = 1500;
    await visit(w, "accessibility/");
    await w.page.waitForTimeout(5000);
    w.site.down = true;
    await visit(w, "accessibility/");
    expect(await buildOf(w.page)).toBe("aaaa");
  });
});

test("the phone is full: the site works as without a worker, and keeps pages again when there is room", async () => {
  await world(async (w) => {
    const cdp = await w.context.newCDPSession(w.page);
    const origin = new URL(w.url).origin;
    await cdp.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: 60_000 });
    await visit(w, "accessibility/");
    await w.page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await w.page.waitForTimeout(2500);
    for (const path of ["login/", "accessibility/"]) await visit(w, path);
    expect(await keptBuild(w.page, "accessibility/"), "a page without all its files is not kept").toBe(null);
    expect(w.errors).toEqual([]);
    await cdp.send("Storage.overrideQuotaForOrigin", { origin });
    await visitAndKeep(w);
    w.site.down = true;
    await visit(w, "accessibility/");
  });
});

test("only pages, code, fonts, icons and photos are ever kept: no answer of Supabase, no build-id.json, no data file, nothing sent", async () => {
  await world(async (w) => {
    w.site.maxAge = 0; // or the browser's own cache answers instead of the site
    for (const path of ["accessibility/", "login/", "view/", ""]) await visitAndKeep(w, path);
    await follow(w.page, "register/");
    await untilKept(w.page, "register/");
    w.log.length = 0;
    const answers = await w.page.evaluate(async () => {
      const get = async (path: string, init?: RequestInit) => { const r = await fetch(path, init); await r.arrayBuffer(); return r.status; };
      return [
        await get("build-id.json"), await get("/kerem-orders/build-id.json"), await get("/kerem-orders/manifest.json"), await get("/kerem-orders/sitemap.xml"), await get("/kerem-orders/login/index.txt"),
        await get("/kerem-orders/sw.js"), await get("/kerem-orders/login/"), await get("/kerem-orders/icons/icon-192.png", { method: "HEAD" }), await get("/kerem-orders/icons/icon-512.png", { headers: { range: "bytes=0-10" } }),
        await get("/kerem-orders/login/", { method: "POST", body: "secret" }), await get("/kerem-orders/_next/static/chunks/nothing.js"),
      ];
    });
    expect(answers.length).toBe(11);
    expect(w.log.map((r) => `${r.method} ${r.path}`), "all of them went to the site").toEqual(expect.arrayContaining(["POST /kerem-orders/login/", "HEAD /kerem-orders/icons/icon-192.png", "GET /kerem-orders/build-id.json"]));
    const kept = await w.page.evaluate(async () => {
      const all: string[] = [];
      for (const name of await caches.keys()) for (const r of await (await caches.open(name)).keys()) all.push(`${name} ${r.method} ${new URL(r.url).pathname}${new URL(r.url).search}`);
      return all;
    });
    const allowed = /^(kt-html-v1 GET \/kerem-orders\/([a-z]+\/)?|kt-static-v1 GET \/kerem-orders\/_next\/static\/\S+\.(js|css|woff2)|kt-photo-v1 GET \/kerem-orders\/(icons|pimg)\/\S+)$/;
    expect(kept.length).toBeGreaterThan(20);
    expect(kept.filter((k) => !allowed.test(k))).toEqual([]);
    expect(kept.some((k) => k.includes("nothing.js") || k.includes("icon-512"))).toBe(false);
  });
});

test("an address without its last slash, as people type it, works with the worker too", async () => {
  await world(async (w) => {
    await visitAndKeep(w);
    await visitAndKeep(w, "login/");
    await w.page.goto(`${w.url}login?next=1`, { waitUntil: "commit" });
    await running(w.page);
    expect(new URL(w.page.url()).pathname).toBe("/kerem-orders/login/");
    expect((await keptIn(w.page, PAGES)).every((u) => u.endsWith("/"))).toBe(true);
  });
});

test("photos come from the phone, and one that is older than a week is asked about again behind", async () => {
  await world(async (w) => {
    w.site.maxAge = 0;
    await visitAndKeep(w);
    const load = () => w.page.evaluate(() => new Promise<boolean>((ok) => { const i = new Image(); i.onload = () => ok(true); i.onerror = () => ok(false); i.src = "/kerem-orders/icons/icon-512.png"; }));
    const asked = () => w.log.filter((r) => r.path.endsWith("icon-512.png")).length;
    expect(await load()).toBe(true);
    await expect.poll(async () => (await keptIn(w.page, PHOTOS)).some((u) => u.endsWith("icon-512.png"))).toBe(true);
    await visit(w, "login/");
    expect(await load()).toBe(true);
    expect(asked()).toBe(1);
    // The same copy, eight days old.
    await w.page.evaluate(async (c) => {
      const cache = await caches.open(c);
      const [key] = (await cache.keys()).filter((r) => r.url.endsWith("icon-512.png"));
      const old = (await cache.match(key))!;
      await cache.put(key, new Response(await old.blob(), { headers: { "content-type": "image/png", date: new Date(Date.now() - 8 * 86_400_000).toUTCString() } }));
    }, PHOTOS);
    await visit(w, "accessibility/");
    expect(await load(), "shown at once").toBe(true);
    await expect.poll(asked).toBe(2);
    await visit(w, "login/");
    await load();
    await w.page.waitForTimeout(500);
    expect(asked(), "fresh for another week").toBe(2);
  });
});

test("two tabs: the old one goes on until it is looked at, then both have the new version", async () => {
  await world(async (w) => {
    await visitAndKeep(w);
    w.site.dir = B;
    const second = await w.context.newPage();
    await second.goto(`${w.url}login/`, { waitUntil: "commit" });
    await untilBuild(second, "bbbb");
    await untilKept(second, "login/", "bbbb");
    expect(await buildOf(w.page)).toBe("aaaa");
    expect(await keptBuild(second, "accessibility/"), "no page of the old build is left").toBe(null);
    await w.page.bringToFront();
    await backToTheTab(w.page);
    await untilBuild(w.page, "bbbb");
    expect(await loaded(second)).toBe("bbbb");
  });
});

// --------------------------------------------------------------- the way out --

test("the kill file: one visit cleans the phone, other sites of the owner keep theirs", async () => {
  await world(async (w) => {
    w.site.maxAge = 0;
    await visitAndKeep(w);
    await w.page.evaluate(async () => { for (const name of ["other-shop-v1", "kt-notes"]) await (await caches.open(name)).put("/x", new Response("x")); });
    const killed = mixed(A, A, () => true);
    writeFileSync(join(killed, "sw.js"), KILL);
    w.site.dir = killed;
    const cdp = await w.context.newCDPSession(w.page);
    await cdp.send("ServiceWorker.enable");
    const state = async () => {
      // Chrome stops the old worker as soon as it is idle and lets the new one in, but not while
      // a debugger is attached to it, and Playwright always is. So the test does that part.
      if (await w.page.evaluate(async () => (await navigator.serviceWorker.getRegistration("/kerem-orders/"))?.waiting?.state === "installed")) await cdp.send("ServiceWorker.stopAllWorkers");
      return w.page.evaluate(async () => ({ workers: (await navigator.serviceWorker.getRegistrations()).length, caches: (await caches.keys()).sort() }));
    };
    // The site is slow, so even this visit starts with the kept page of the old worker.
    w.site.htmlDelay = 1500;
    await visit(w, "accessibility/");
    await expect.poll(state, { timeout: 20_000 }).toEqual({ workers: 0, caches: ["kt-notes", "other-shop-v1"] });
    w.site.htmlDelay = 0;
    await w.page.goto(`${w.url}login/`, { waitUntil: "commit" });
    expect(await w.page.evaluate(() => navigator.serviceWorker.controller)).toBe(null);
    await running(w.page);
    expect(w.errors).toEqual([]);
  });
});
