import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Browser, type BrowserContext, type Page, type Route } from "@playwright/test";
import { runQuery, type Query } from "../lib/catalogQuery";
import { bootstrapAnswer, KNOWN_REFS, newShop, projectRef, publicSnapshotAnswer, SESSION, USER, type Shop } from "./mockSupabase";

// The fast shop (docs/performance/ROCKET.md, sections 5 to 7), on a phone and OFFLINE: the catalogue that lives in the
// browser, the product that opens inside it, the one cart, the products in the HTML, and the order that is checked again.
//
// The server here is a small one of its own, with several people and a list as long as the real one. Every test about
// what a customer sees runs twice: with the new functions of the database and without them.
//
// The default test build has no products, so the tests of the products in the HTML are skipped. To run them, build with
//   KEREM_PUBLIC_PRODUCTS_FIXTURE=<file> npm run build
// where <file> is { categories: [{ category, n }], products: [{ id, name, picture_link, category, rotation_override }] };
// scripts/speedLab.mjs --prepare writes one.

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, locale: "he-IL" };
const IGNORED = /favicon|manifest|Failed to load resource/i;

// --------------------------------------------------------------------------------------------------------- the server --

type Product = Shop["products"][number];
type Built = { rows: { id: string; name: string; category: string; picture_link: string; rotation_override: number | null }[] };
const FILE = join(__dirname, "..", "out", "public-catalog.json");
/** The products that are in the HTML of this build. */
const BUILT = existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as Built).rows : [];

const KINDS = ["כדור גומי", "בובת פרוזן", "רובוט מכונית", "לגו לוחמים", "סביבון עץ", "פאזל מיקי", "אקדח בועות", "קלפים זהב"];
const LOOKS = ["ענק", "איכותי", "מוזיקלי", "נטען", "מיני", "לילדים"];
/** As many as in the real shop. What the build does not say (price, code, packs) is made up here. */
const LIST: Product[] = (BUILT.length ? BUILT : Array.from({ length: 689 }, (_, i) => ({
  id: `p${String(i).padStart(4, "0")}`, name: `${KINDS[i % KINDS.length]} ${LOOKS[i % LOOKS.length]} דגם ${String(i).padStart(3, "0")} ${72 + (i % 5) * 24} יח`,
  category: `קטגוריה ${1 + (i * 7) % 20}`, picture_link: `https://api.rivhit.co.il/online/FileService.svc/getItemPic/1/${i}`, rotation_override: i % 3 ? 180 : null,
}))).map((r, i) => {
  const pack = i % 5 === 3 ? 12 : 1;
  return {
    ...r, price: 2 + (i * 37 % 1200) / 10, sku: `69${String(1e11 + i * 7919).slice(1)}`, barcode: "", stock_quantity: 5, unit_name: "יחידה",
    display_qty: pack, display_name: "מארז", carton_qty: null, min_order_qty: 1, order_step: 1, sell_by: pack > 1 ? "display" : "unit",
  } as unknown as Product;
});
/** The server's order: by name, then id. */
const sorted = (rows: Product[]) => [...rows].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1));
const categoriesOf = (rows: Product[]) => [...new Set(rows.map((r) => r.category))].map((category) => ({ category, n: rows.filter((r) => r.category === category).length }));

type Person = { id: string; email: string; full_name: string; business_name: string; phone: string; role: string; discount_percent: number };
const person = (n: number, more: Partial<Person> = {}): Person =>
  ({ id: `00000000-0000-4000-8000-00000000000${n}`, email: `p${n}@test.invalid`, full_name: `לקוח ${n}`, business_name: `חנות ${n}`, phone: `050-000000${n}`, role: "customer", discount_percent: 0, ...more });
type Who = "dana" | "noa" | "avi";
type Order = { id: string; user_id: string; total: number; order_items?: unknown[] } & Record<string, unknown>;

class Server {
  rocket = true;
  people: Record<Who, Person> = { dana: person(1, { discount_percent: 12 }), noa: person(2), avi: person(3, { role: "manager" }) };
  quotes: Partial<Record<Who, unknown>> = {};
  shop: Shop;
  orders: Order[] = [];
  items: Record<string, unknown>[] = [];
  calls: { name: string; who: string | null; args: Record<string, unknown> }[] = [];
  /** No network. */
  down = false;
  /** The answer to this call gets lost: the server has done it, and the phone hears nothing. */
  lost = "";
  /** Answers that come later than the others, by the name of the call. */
  late: Record<string, Promise<void> | undefined> = {};
  private gate: Promise<void> | null = null;
  constructor(rows: Product[] = LIST) {
    this.shop = newShop({ products: rows, categories: categoriesOf(sorted(rows)), overrides: [] });
    // Hers alone, and one for everybody.
    this.shop.overrides = [{ product_id: this.nth(1).id, user_id: this.people.dana.id, price: 7.77 }, { product_id: this.nth(2).id, user_id: null, price: 3.5 }];
  }
  nth(i: number): Product { return sorted(this.shop.products)[i]; }
  /** The first one by name that is like this. */
  first(like: (p: Product) => boolean): Product { return sorted(this.shop.products).find(like)!; }
  change(id: string, more: Partial<Product>) { this.shop.products = this.shop.products.map((p) => (p.id === id ? { ...p, ...more } : p)); }
  hide(id: string) { this.shop.products = this.shop.products.filter((p) => p.id !== id); this.shop.categories = categoriesOf(sorted(this.shop.products)); }
  /** Keeps every answer back until the returned function is called. */
  hold(): () => void {
    let open = () => {};
    this.gate = new Promise((ok) => { open = () => { this.gate = null; ok(); }; });
    return open;
  }
  names(from = 0) { return this.calls.slice(from).map((c) => c.name); }
  /** What this person pays, worked out here once more: her own price, else the list price (or everybody's) less her discount. */
  pays(who: Who, p: Product): number {
    const mine = this.shop.overrides.find((o) => o.product_id === p.id && o.user_id === this.people[who].id)?.price;
    if (mine !== undefined) return mine;
    const list = this.shop.overrides.find((o) => o.product_id === p.id && o.user_id === null)?.price ?? p.price;
    return Math.round(list * (100 - this.people[who].discount_percent)) / 100;
  }

  async answer(route: Route): Promise<void> {
    const req = route.request(), url = new URL(req.url());
    const token = (req.headers().authorization ?? "").replace("Bearer ", "");
    const who = (Object.keys(this.people) as Who[]).find((k) => this.people[k].id === token) ?? null;
    const name = url.pathname.split("/").pop()!;
    const args = (req.method() === "GET" || req.method() === "HEAD" ? {} : req.postDataJSON() ?? {}) as Record<string, unknown>;
    const what = url.pathname.includes("/auth/") ? `auth:${url.searchParams.get("grant_type") ?? name}` : `${req.method() === "GET" || url.pathname.includes("/rpc/") ? "" : `${req.method()} `}${name}`;
    const done = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
      (this.lost === what ? route.abort("connectionreset") : route.fulfill({ status, json: body, headers })).catch(() => undefined); // the page may be gone
    if (this.down) return route.abort("internetdisconnected");
    if (url.pathname.includes("/functions/v1/rivhit-img")) return route.fulfill({ contentType: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg' width='480' height='480'><rect width='480' height='480' fill='#cde'/></svg>" });
    this.calls.push({ name: what, who, args });
    if (this.gate) await this.gate;
    await this.late[what];
    if (this.down) return route.abort("internetdisconnected");
    if (url.pathname.includes("/auth/v1/")) {
      const him = (Object.keys(this.people) as Who[]).find((k) => this.people[k].email === args.email || `refresh-${k}` === args.refresh_token) ?? who;
      return done(him ? sessionOf(this.people[him], him) : {});
    }
    if (url.pathname.includes("/functions/")) return done({ ok: true });
    const missing = () => done({ code: "PGRST202", message: `Could not find the function public.${name} in the schema cache`, details: null, hint: null }, 404);
    const me = who && this.people[who];
    const mine = this.shop.overrides.filter((o) => me?.role === "manager" || o.user_id === null || o.user_id === me?.id);
    const rows = sorted(this.shop.products);
    const page = <T,>(all: T[]) => { const from = Number(url.searchParams.get("offset") ?? 0); return all.slice(from, from + Number(url.searchParams.get("limit") ?? 1000)); };
    switch (name) {
      case "app_bootstrap":
        if (!this.rocket) return missing();
        if (!who || !me) return done({ code: "42501", message: "permission denied", details: null, hint: null }, 401);
        return done(bootstrapAnswer({ ...this.shop, profile: me, quotes: this.quotes[who] ?? [] }, args.p_have, me.id));
      case "catalog_public_snapshot":
        if (!this.rocket) return missing();
        if (args.p_prices && this.shop.pricesClosed) return done({ code: "42501", message: "PRICES_CLOSED", details: null, hint: null }, 401);
        return done(publicSnapshotAnswer(this.shop, args.p_prices === true, args.p_have));
      case "catalog_public": case "catalog_public_prices": {
        const all = publicSnapshotAnswer(this.shop, name.endsWith("prices")) as unknown as { products: object[] };
        if (name.endsWith("prices") && this.shop.pricesClosed) return done({ code: "42501", message: "permission denied", details: null, hint: null }, 401);
        const off = Number(args.off ?? 0);
        return done(all.products.slice(off, off + Math.min(Number(args.lim), 60)).map((p) => ({ ...p, in_stock: true, rank: 1, total: rows.length })));
      }
      case "catalog_categories": case "catalog_public_categories": return done(this.shop.categories);
      case "my_staff_access": return done({ level: null, view: false });
      case "my_quote_access": return done((who && this.quotes[who]) ?? { view: false });
      case "site_settings": return done(this.shop.settings);
      case "profiles": return done(req.headers().accept?.includes("object") ? me : [me]);
      case "price_overrides": return done(mine);
      case "products": {
        const ids = url.searchParams.get("id")?.match(/^in\.\((.*)\)$/)?.[1].split(",").map((x) => x.replace(/"/g, ""));
        return done(page(ids ? rows.filter((r) => ids.includes(r.id)) : rows).map((r) => ({ ...r, is_active: true })));
      }
      case "orders":
        if (req.method() === "POST") { const o = { ...args, id: `aaaaaaaa-0000-4000-8000-${String(this.orders.length + 1).padStart(12, "0")}` } as unknown as Order; this.orders.push(o); return done({ id: o.id }, 201); }
        return done(this.orders.filter((o) => o.user_id === me?.id));
      case "order_items":
        if (req.method() === "HEAD") return done(null, 200, { "content-range": `*/${this.items.filter((i) => url.searchParams.get("order_id") === `eq.${i.order_id}`).length}`, "access-control-expose-headers": "content-range" });
        this.items.push(...(args as unknown as Record<string, unknown>[]));
        return done(null, 201);
      default: return done([]);
    }
  }
}
const sessionOf = (p: Person, who: Who) => ({ ...SESSION, access_token: p.id, refresh_token: `refresh-${who}`, user: { ...USER, id: p.id, email: p.email, user_metadata: { full_name: p.full_name } } });

// ---------------------------------------------------------------------------------------------------------- the phone --

const REFS = [...new Set([projectRef(), ...KNOWN_REFS])];
const signIn = (page: Page, s: Server, who: Who) => page.evaluate(([refs, v]) => { for (const ref of refs as string[]) localStorage.setItem(`sb-${ref}-auth-token`, JSON.stringify(v)); }, [REFS, sessionOf(s.people[who], who)] as const);
type Cart = Record<string, { qty: number; price: number; name: string } & Record<string, unknown>>;
const lineOf = (p: Product, qty: number, price: number) => ({ qty, name: p.name, price, sku: p.sku, picture_link: p.picture_link, display_qty: p.display_qty, display_name: p.display_name });

type Phone = { context: BrowserContext; page: Page; errors: string[]; done: () => Promise<void> };
/** A phone on which `who` signed in some time ago (null = a guest). What is on it is written once, so a reload finds what the page left. */
async function phone(browser: Browser, baseURL: string | undefined, s: Server, who: Who | null = "dana", { cart = {}, stored = {} }: { cart?: Cart; stored?: Record<string, string> } = {}): Promise<Phone> {
  const context = await browser.newContext({ ...PHONE, baseURL, serviceWorkers: "block" });
  await context.route(/\.supabase\.co\//, (r) => s.answer(r));
  await context.route(/api\.rivhit\.co\.il/, (r) => r.abort());
  const values: Record<string, string> = { ...stored };
  if (who) for (const ref of REFS) values[`sb-${ref}-auth-token`] = JSON.stringify(sessionOf(s.people[who], who));
  if (Object.keys(cart).length) values.kt_cart_v2 = JSON.stringify(cart);
  await context.addInitScript((v) => {
    try { if (!localStorage.getItem("test_seeded")) { localStorage.setItem("test_seeded", "1"); for (const [k, x] of Object.entries(v)) localStorage.setItem(k, x); } } catch { /* blocked on purpose */ }
  }, values);
  const page = await context.newPage();
  const errors: string[] = [];
  watch(page, errors);
  return { context, page, errors, done: async () => { expect(errors, errors.join("\n")).toEqual([]); await context.close(); } };
}
function watch(page: Page, errors: string[]) {
  page.on("console", (m) => { if (m.type() === "error" && !IGNORED.test(m.text())) errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
}

/** One of her old orders, with one line. */
const orderOf = (p: Person, name: string, n = 1): Order =>
  ({ id: `${n}1111111-2222-4333-8444-555555555555`, user_id: p.id, status: "new", total: 5, note: "", created_at: "2026-11-01T10:00:00Z", order_items: [{ id: `line-${n}`, product_id: "x", product_name: name, unit_price: 1, quantity: 5 }] });

const list = "main:not([hidden]) .kt-card[data-pid]";
const cards = (page: Page) => page.locator(list);
const card = (page: Page, p: { id: string }) => page.locator(`.kt-card[data-pid="${p.id}"]`);
const money = (n: number) => `₪${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** "72 יח" on a card is one piece (a space that does not break). */
const names = async (page: Page) => (await page.locator("main:not([hidden]) .kt-card h3").allTextContents()).map((n) => n.replace(/\u00a0/g, " "));
const search = (page: Page) => page.locator("#kt-catalog-search");
const chip = (page: Page, name: string) => page.locator('[aria-label="סינון לפי קטגוריה"] button').filter({ hasText: name }).first();
const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("kt_cart_v2") ?? "{}") as Record<string, { qty: number; price: number }>);
/** On the page of a product: the first step, and into the cart. */
const addOne = async (page: Page) => { await page.getByRole("button", { name: "עוד", exact: true }).tap(); await page.getByRole("button", { name: /הוספה לעגלה/ }).tap(); };
const openLink = (page: Page, p: Product) => card(page, p).getByRole("link", { name: `פרטים על ${p.name}` });
/** Where a card is on the screen. Not by its box: that is a little smaller under a finger. */
const topOf = (page: Page, p: Product) => card(page, p).evaluate((e) => (e as HTMLElement).offsetTop - scrollY);
/** Taps a card. Returns where it was at that moment. */
async function openAt(page: Page, p: Product): Promise<number> {
  await card(page, p).evaluate((e) => e.addEventListener("click", () => { sessionStorage.tapped = String((e as HTMLElement).offsetTop - scrollY); }, { capture: true, once: true }));
  await openLink(page, p).tap();
  return page.evaluate(() => Number(sessionStorage.tapped));
}
/** What the phone keeps for the next visit is written when the browser has a free moment. */
const kept = (page: Page, key: string) => expect.poll(() => page.evaluate((k) => new Promise<boolean>((ok) => {
  const r = indexedDB.open("kt-rocket", 1);
  r.onupgradeneeded = () => { r.transaction!.abort(); };
  r.onerror = () => ok(false);
  r.onsuccess = () => { const q = r.result.transaction("kv").objectStore("kv").get(k); q.onsuccess = () => { r.result.close(); ok(q.result !== undefined); }; };
}), key)).toBe(true);
/** Every [product, first price] that is drawn in any frame, from the start of the next page on. */
const filmPrices = (page: Page) => page.addInitScript(() => {
  const w = window as unknown as { film: Set<string> };
  w.film = new Set();
  const look = () => {
    for (const c of document.querySelectorAll(".kt-card[data-pid]")) w.film.add(`${c.getAttribute("data-pid")} ${/₪[\d,]+\.\d\d/.exec(c.textContent ?? "")?.[0] ?? "-"}`);
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
});
/** Ask with expect.poll: a frame is filmed a moment after it is drawn. */
const film = (page: Page, p: Product) => page.evaluate((id) => [...(window as unknown as { film: Set<string> }).film].filter((x) => x.startsWith(`${id} `)).map((x) => x.split(" ")[1]), p.id);
const backToTheTab = (page: Page) => page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
/** A minute later: what was confirmed is no longer fresh. */
const later = (page: Page, ms = 61_000) => page.clock.fastForward(ms);

// ------------------------------------------------------------------------------------------------------ the catalogue --

for (const rocket of [true, false]) {
  test.describe(rocket ? "with the new functions" : "without them (the site is published before the SQL)", () => {
    const server = (rows?: Product[]) => { const s = new Server(rows); s.rocket = rocket; return s; };

    test("first visit: no price is drawn before hers is known, and then only hers", async ({ browser, baseURL }) => {
      const s = server(), x = await phone(browser, baseURL, s);
      const [plain, special, forAll] = [s.nth(0), s.nth(1), s.nth(2)];
      await filmPrices(x.page);
      const answer = s.hold();
      await x.page.goto("catalog/");
      // The frame of the page, and nothing that claims to be known.
      await expect(x.page.getByRole("heading", { name: "הקטלוג הסיטונאי" })).toHaveCount(1);
      await expect(search(x.page)).toBeVisible();
      await expect(x.page.getByText("טוען מוצרים…")).toHaveCount(1);
      answer();
      await expect(card(x.page, plain)).toContainText(money(s.pays("dana", plain)));
      await expect(card(x.page, plain)).toContainText("-12%");
      await expect(card(x.page, special)).toContainText("מחיר מיוחד");
      await expect(card(x.page, special)).not.toContainText("%");
      await expect(card(x.page, forAll)).toContainText(money(3.08)); // 3.50 for everybody, less her 12%
      for (const p of [plain, special, forAll]) await expect.poll(() => film(x.page, p), p.name).toEqual([money(s.pays("dana", p))]);
      if (rocket) expect(s.names().filter((n) => n !== "my_usual")).toEqual(["app_bootstrap"]); // my_usual goes beside it, and nothing waits for it
      await x.done();
    });

    test("next visit, the server far away: her prices in the first drawing, and everything works", async ({ browser, baseURL }) => {
      const s = server(), x = await phone(browser, baseURL, s);
      await x.page.goto("catalog/");
      await expect(cards(x.page).first()).toBeVisible();
      await kept(x.page, "rows:member");
      await filmPrices(x.page);
      const changed = s.nth(0), gone = s.nth(3);
      const old = s.pays("dana", changed);
      s.change(changed.id, { price: 99 });
      s.hide(gone.id);
      const answer = s.hold();
      await x.page.reload();
      await expect(card(x.page, changed)).toContainText(money(old));
      await expect(card(x.page, s.nth(1))).toContainText(money(7.77));
      // Search, category, price, product, cart: no answer has come yet.
      const word = s.nth(40).name.split(" ")[0];
      await search(x.page).fill(word);
      await expect(x.page.getByRole("group", { name: "סינון לפי קטגוריה" })).toHaveCount(0);
      for (const n of await names(x.page)) expect(n).toContain(word);
      await search(x.page).fill("");
      await chip(x.page, s.shop.categories[1].category).tap();
      await expect(chip(x.page, s.shop.categories[1].category)).toHaveAttribute("aria-pressed", "true");
      await expect(cards(x.page)).toHaveCount(Math.min(96, s.shop.categories[1].n)); // the second page comes by itself
      await chip(x.page, "הכל").tap();
      await card(x.page, changed).getByRole("button", { name: "הוספה" }).tap();
      await openLink(x.page, s.nth(1)).tap();
      await expect(x.page.getByRole("heading", { level: 1, name: s.nth(1).name })).toBeVisible();
      await x.page.goBack();
      await search(x.page).fill(word.slice(0, 2));
      answer();
      await search(x.page).fill("");
      await expect(card(x.page, changed)).toContainText(money(87.12));
      await expect(card(x.page, gone)).toHaveCount(0);
      await expect.poll(async () => (await film(x.page, changed)).sort()).toEqual([money(old), money(87.12)].sort());
      expect((await stored(x.page))[changed.id].price, "the line keeps the price it was filled with").toBe(old);
      await x.done();
    });

    test("the server changes things while she looks: each corrects itself, and she stays where she is", async ({ browser, baseURL }) => {
      const s = server(), x = await phone(browser, baseURL, s);
      await x.page.clock.install();
      await x.page.goto("catalog/");
      await expect(cards(x.page)).toHaveCount(96, { timeout: 15_000 }); // the next page came by itself
      const [here, below] = [s.nth(30), s.nth(60)];
      await card(x.page, here).evaluate((e) => e.scrollIntoView({ block: "center" }));
      await x.page.waitForTimeout(500); // the cards that came into sight have their real heights now
      const was = await topOf(x.page, here);
      s.change(here.id, { price: 50 });
      s.people.dana.discount_percent = 20;
      s.shop.overrides.push({ product_id: below.id, user_id: s.people.dana.id, price: 1.11 });
      await later(x.page);
      await backToTheTab(x.page);
      await expect(card(x.page, here)).toContainText(money(40));
      await expect(card(x.page, here)).toContainText("-20%");
      await expect(card(x.page, below)).toContainText(money(1.11));
      expect(Math.abs((await topOf(x.page, here)) - was)).toBeLessThan(2);
      await expect(x.page.getByText("הנחה קבועה של 20%")).toHaveCount(1);
      await x.done();
    });

    test("a product is hidden while it is in the cart: the order is not sent before she has seen it", async ({ browser, baseURL }) => {
      const s = server();
      const [gone, stays, dearer] = [s.nth(4), s.nth(5), s.nth(6)];
      const x = await phone(browser, baseURL, s, "dana", { cart: { [gone.id]: lineOf(gone, 600, s.pays("dana", gone)), [stays.id]: lineOf(stays, 600, s.pays("dana", stays)), [dearer.id]: lineOf(dearer, 600, s.pays("dana", dearer)) } });
      await x.page.goto("catalog/");
      await expect(card(x.page, gone)).toBeVisible();
      s.hide(gone.id);
      const drawer = x.page.getByRole("dialog", { name: "עגלת הקניות" });
      const send = drawer.getByRole("button", { name: "שליחת הזמנה למנהל" });
      await x.page.getByRole("button", { name: /העגלה \(/ }).tap();
      await expect(drawer.getByText(gone.name)).toBeVisible();
      await send.tap();
      await expect(drawer.getByRole("alert")).toHaveText(`מוצר אחד כבר לא זמין והוסר מהעגלה: ${gone.name}. בדקו את הסכום ולחצו שוב על ״שליחת הזמנה למנהל״.`);
      expect(Object.keys(await stored(x.page)).sort()).toEqual([stays.id, dearer.id].sort());
      expect(s.orders).toEqual([]);
      s.change(dearer.id, { price: dearer.price + 1 });
      await send.tap();
      await expect(drawer.getByRole("alert")).toHaveText(`המחיר התעדכן מאז שהוספתם לעגלה: ${dearer.name}. בדקו את הסכום ולחצו שוב על ״שליחת הזמנה למנהל״.`);
      expect((await stored(x.page))[dearer.id].price).toBe(s.pays("dana", s.nth(5)));
      expect(s.orders).toEqual([]);
      await drawer.getByLabel("הערה להזמנה (לא חובה)").fill("לפני חמישי");
      await send.tap();
      await expect(x.page.getByRole("heading", { name: "ההזמנה נשלחה!" })).toBeVisible();
      // What is sent, field by field.
      const lines = [stays, s.shop.products.find((p) => p.id === dearer.id)!].map((p) => ({ product_id: p.id, product_sku: p.sku, product_name: p.name, unit_price: s.pays("dana", p), quantity: 600 }));
      expect(s.items.map(({ order_id, ...l }) => { expect(order_id).toBe(s.orders[0].id); return l; }).sort((a, b) => String(a.product_id).localeCompare(String(b.product_id)))).toEqual(lines.sort((a, b) => a.product_id.localeCompare(b.product_id)));
      const { total, ...order } = s.orders[0];
      expect(total).toBeCloseTo(lines.reduce((n, l) => n + l.unit_price * l.quantity, 0), 6);
      expect(order).toEqual({ id: expect.any(String), user_id: s.people.dana.id, note: "לפני חמישי", contact_name: "לקוח 1", contact_phone: "050-0000001", contact_email: "p1@test.invalid", business_name: "חנות 1", status: "new" });
      expect(await stored(x.page)).toEqual({});
      await x.done();
    });

    test("all 689 products, scrolled to the end: each once, in the server's order, and nobody is asked", async ({ browser, baseURL }) => {
      const s = server(), x = await phone(browser, baseURL, s);
      await x.page.goto("catalog/");
      await expect(cards(x.page).first()).toBeVisible();
      const before = s.calls.length;
      await expect.poll(async () => { await x.page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight)); return cards(x.page).count(); }, { timeout: 30_000 }).toBe(s.shop.products.length);
      await expect(x.page.getByText(`זהו — רואים את כל ${s.shop.products.length} המוצרים ✔`)).toBeVisible();
      expect(await names(x.page)).toEqual(sorted(s.shop.products).map((p) => p.name));
      expect(s.names(before)).toEqual([]);
      await x.done();
    });

    test("the public pages for a guest: products, prices only on /prices, and a closed price list", async ({ browser, baseURL }) => {
      const s = server(), x = await phone(browser, baseURL, s, null);
      const [plain, forAll] = [s.nth(0), s.nth(2)];
      const guest = (p: Product) => x.page.locator(".kt-card").filter({ hasText: p.name }).first();
      await x.page.goto("view/");
      await expect(guest(plain)).toBeVisible();
      await expect(x.page.getByText(`${s.shop.products.length} מוצרים · לצפייה בלבד`)).toBeVisible();
      expect((await x.page.locator(".kt-card").allTextContents()).join()).not.toContain("₪");
      await x.page.goto("prices/");
      await expect(guest(plain)).toContainText(money(plain.price));
      await expect(guest(forAll)).toContainText(money(3.5));
      await guest(plain).tap();
      await expect(x.page.getByRole("dialog", { name: plain.name })).toContainText(money(plain.price));
      await x.page.getByRole("button", { name: "סגירת התצוגה המקדימה" }).tap();
      await expect(guest(plain)).toBeFocused();
      await kept(x.page, "rows:prices");
      s.shop.pricesClosed = true;
      await x.page.reload();
      await expect(x.page.getByText("טעינת הקטלוג נכשלה. בדקו את החיבור ונסו שוב.")).toBeVisible();
      await expect(x.page.locator(".kt-card")).toHaveCount(0);
      await x.done();
    });
  });
}

test("the price list, first visit: the page asks before its code has come, and only once. Later the code asks, and says what it has", async ({ browser, baseURL }) => {
  const s = new Server(), x = await phone(browser, baseURL, s, null);
  const asked = (from = 0) => s.calls.slice(from).filter((c) => c.name === "catalog_public_snapshot").map((c) => c.args);
  const priced = expect(x.page.locator(".kt-card").filter({ hasText: s.nth(0).name }).first());
  let codeComes = () => {};
  const code = new Promise<void>((ok) => { codeComes = ok; });
  await x.context.route(/\/_next\/static\/.*\.js/, async (r) => { await code; await r.continue(); });
  await x.page.goto("prices/", { waitUntil: "commit" });
  await expect.poll(() => asked()).toEqual([{ p_prices: true, p_have: null }]);
  codeComes();
  await priced.toContainText(money(s.nth(0).price));
  await kept(x.page, "rows:prices");
  expect(asked(), "the code took that answer").toHaveLength(1);
  const before = s.calls.length;
  await x.page.reload();
  await expect.poll(() => asked(before)).toEqual([{ p_prices: true, p_have: expect.any(String) }]);
  await priced.toContainText(money(s.nth(0).price));
  await x.done();
});

test("search on the screen: the products and the order of the server's rules, with every letter", async ({ browser, baseURL }) => {
  const s = new Server(), x = await phone(browser, baseURL, s);
  await x.page.goto("catalog/");
  await expect(cards(x.page).first()).toBeVisible();
  const rows = sorted(s.shop.products) as unknown as Parameters<typeof runQuery>[0]["rows"];
  // Prices: what she pays, as on the cards.
  const expected = (q: Partial<Query>) => runQuery({ rows }, { text: "", category: "all", sort: "name", ...q }, "member", (r) => s.pays("dana", r as unknown as Product));
  const one = s.nth(100), words = one.name.split(" ");
  // A word, two words, part of a code, a slip of the finger, a wrong letter, nothing like it, signs with a meaning in SQL.
  const texts = [words[0], `${words[0]} ${words[1]}`, one.sku!.slice(0, 9), one.sku!.slice(3), `${words[0].slice(0, -1)}ל`, `${words[1]}${words[1].slice(-1)}`, "קסילופון", "100%", "_", "ב", " ", `${words[0]}  `, "(,)"];
  for (const text of texts) {
    await search(x.page).fill(text);
    const want = expected({ text });
    if (!want.rows.length) await expect(x.page.getByText(/^לא נמצאו מוצרים/)).toBeVisible();
    else await expect.poll(async () => (await names(x.page)).slice(0, 48), { message: text }).toEqual(want.rows.slice(0, 48).map((r) => r.name));
    await expect(x.page.getByText("לא מצאנו התאמה מדויקת"), text).toHaveCount(want.fuzzy ? 1 : 0);
  }
  await search(x.page).fill("");
  await x.page.getByRole("button", { name: "סינון ומיון" }).tap();
  for (const [label, lo, hi] of [["פחות מ־₪5", undefined, 5], ["₪10–20", 10, 20], ["₪100+", 100, undefined]] as const) {
    await x.page.getByRole("group", { name: "סינון לפי מחיר" }).getByRole("button", { name: label, exact: true }).tap();
    for (const sort of ["price_desc", "price_asc", "name"] as const) {
      await x.page.locator("#kt-sort").selectOption(sort);
      await expect.poll(async () => (await names(x.page)).slice(0, 48), { message: `${label} ${sort}` }).toEqual(expected({ lo, hi, sort }).rows.slice(0, 48).map((r) => r.name));
    }
  }
  expect(s.names().filter((n) => n !== "my_usual")).toEqual(["app_bootstrap"]); // my_usual goes beside it, and nothing waits for it
  await x.done();
});

test("a new question is answered from its first product, also from deep inside the list", async ({ browser, baseURL }) => {
  const s = new Server(), x = await phone(browser, baseURL, s);
  await x.page.goto("catalog/");
  await expect(cards(x.page)).toHaveCount(96);
  await card(x.page, s.nth(70)).scrollIntoViewIfNeeded();
  const { category } = s.shop.categories[2];
  await chip(x.page, category).tap();
  const first = sorted(s.shop.products).find((p) => p.category === category)!;
  await expect(card(x.page, first)).toBeInViewport();
  const bar = await search(x.page).boundingBox();
  expect(bar!.y, "the search stays in reach").toBeLessThan(300);
  await x.done();
});

test("one tap draws one card again, not the whole page", async ({ browser, baseURL }) => {
  const s = new Server(), x = await phone(browser, baseURL, s);
  // Every card that is drawn looks for the size of a carton in its name.
  await x.page.addInitScript(() => {
    const w = window as unknown as { drawn: number };
    w.drawn = 0;
    const { match } = String.prototype;
    String.prototype.match = function (this: string, by: RegExp) { if (by instanceof RegExp && by.test("קרטון 5")) w.drawn++; return match.call(this, by); } as typeof match;
  });
  await x.page.goto("catalog/");
  await expect(cards(x.page)).toHaveCount(96);
  const drawn = () => x.page.evaluate(() => (window as unknown as { drawn: number }).drawn);
  expect(await drawn(), "the counter counts").toBeGreaterThanOrEqual(96);
  const cost = async (act: () => Promise<unknown>) => { const before = await drawn(); await act(); await x.page.waitForTimeout(300); return (await drawn()) - before; };
  const p = s.nth(0);
  expect(await cost(() => card(x.page, p).getByRole("button", { name: "הוספה" }).tap())).toBe(1);
  expect(await cost(() => card(x.page, p).getByRole("button", { name: `עוד — ${p.name}` }).tap())).toBe(1);
  expect(await cost(async () => { await openLink(x.page, p).tap(); await x.page.goBack(); }), "there and back").toBe(0);
  await x.done();
});

// ------------------------------------------------------------------------------- the product inside the catalogue --

test.describe("a product opens inside the catalogue", () => {
  /** Two pages down, a card in the middle of the screen. */
  async function deepInTheList(browser: Browser, baseURL: string | undefined, s = new Server()) {
    const x = await phone(browser, baseURL, s);
    await x.page.goto("catalog/");
    await expect(cards(x.page)).toHaveCount(96);
    const p = s.nth(61);
    await card(x.page, p).evaluate((e) => e.scrollIntoView({ block: "center" }));
    await x.page.waitForTimeout(500);
    return { x, s, p, title: await x.page.title() };
  }
  const heading = (page: Page, p: Product) => page.locator("main:not([hidden])").getByRole("heading", { level: 1, name: p.name });

  test("its address, its title and the focus; the way back is to the same place, by every way", async ({ browser, baseURL }) => {
    const { x, s, p, title } = await deepInTheList(browser, baseURL);
    const asked = s.calls.length;
    const files: string[] = [];
    x.page.on("request", (r) => { if (/\/(product|catalog)\//.test(r.url())) files.push(r.url()); });
    const entrances = () => x.page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSAnimation && document.querySelector("main")!.contains((a.effect as KeyframeEffect).target) && a.playState === "running").length);
    const back: [string, () => Promise<unknown>][] = [
      ["the back button", () => x.page.goBack()],
      ["the breadcrumb", () => x.page.getByRole("navigation", { name: "נתיב" }).getByRole("link", { name: "הקטלוג" }).tap()],
    ];
    for (const [how, go] of back) {
      const was = await openAt(x.page, p);
      await expect(heading(x.page, p), how).toBeVisible();
      await expect(x.page).toHaveURL(new RegExp(`/product/\\?id=${p.id}$`));
      await expect(x.page).toHaveTitle(`${p.name} — כרם טויס`);
      await expect(x.page.locator("main#main-content")).toHaveCount(1);
      await expect(x.page.locator("main#main-content")).toBeFocused();
      expect(await x.page.evaluate(() => scrollY)).toBe(0);
      await expect(cartButton(x.page), "the product has a bar of its own").toHaveCount(0);
      await go();
      await expect(card(x.page, p)).toBeInViewport();
      expect(await entrances(), "nothing makes its entrance again").toBe(0);
      expect(Math.abs((await topOf(x.page, p)) - was), how).toBeLessThan(2);
      await expect(x.page).toHaveURL(/\/catalog\/$/);
      await expect(x.page).toHaveTitle(title);
      await expect(openLink(x.page, p), how).toBeFocused();
      await expect(cards(x.page)).toHaveCount(96);
    }
    // "To the cart" opens it, over the list at the same place.
    const was = await openAt(x.page, p);
    await addOne(x.page);
    await x.page.getByRole("link", { name: /למעבר לעגלה/ }).tap();
    await expect(drawerOf(x.page).getByText(p.name)).toBeVisible();
    await expect(x.page).toHaveURL(/\/catalog\/$/);
    await expect(x.page).toHaveTitle(title);
    await x.page.goBack();
    await expect(drawerOf(x.page)).toHaveCount(0);
    await expect(x.page).toHaveURL(/\/catalog\/$/);
    await expect(card(x.page, p)).toBeInViewport();
    expect(Math.abs((await topOf(x.page, p)) - was)).toBeLessThan(2);
    // A moment later the list is as it always is: nothing starts late, and what she adds now shows it.
    await expect(x.page.locator("main")).not.toHaveAttribute("data-back");
    expect(await entrances()).toBe(0);
    const other = s.nth(60);
    await card(x.page, other).getByRole("button", { name: `הוספה לעגלה — ${other.name}` }).tap();
    await expect(card(x.page, other).getByText("✓ בעגלה")).toHaveCSS("animation-duration", "0.22s");
    expect(s.names(asked)).toEqual([]);
    expect(files, "nothing is downloaded for it").toEqual([]);
    expect((await stored(x.page))[p.id].qty).toBe(p.display_qty);
    await x.done();
  });

  test("similar products one after the other; back goes one step, the catalogue is one tap away from all of them", async ({ browser, baseURL }) => {
    const { x, s, p } = await deepInTheList(browser, baseURL);
    const was = await openAt(x.page, p);
    /** The neighbours by name: four on each side, and at an end of the list as many as there are. */
    const similarTo = (to: Product) => {
      const all = sorted(s.shop.products).filter((r) => r.category === to.category), from = Math.max(0, Math.min(all.findIndex((r) => r.id === to.id) - 4, all.length - 9));
      return all.slice(from, from + 9).filter((r) => r.id !== to.id);
    };
    const similar = similarTo(p);
    const strip = x.page.getByRole("region", { name: "מוצרים דומים" });
    await expect(strip.getByRole("link")).toHaveCount(similar.length);
    await expect(strip.getByRole("link").first()).toContainText(similar[0].name);
    await expect(strip.getByRole("link").first()).toContainText(money(s.pays("dana", similar[0])));
    await x.page.getByRole("button", { name: "עוד", exact: true }).tap();
    await strip.getByRole("link").first().tap();
    await expect(heading(x.page, similar[0])).toBeVisible();
    await expect(x.page.getByLabel("כמות", { exact: true })).toHaveValue("0"); // not what he chose for the one before
    expect(await x.page.evaluate(() => scrollY)).toBe(0);
    await strip.getByRole("link").nth(1).tap();
    await expect(heading(x.page, similarTo(similar[0])[1])).toBeVisible();
    await x.page.goBack();
    await expect(heading(x.page, similar[0])).toBeVisible();
    await x.page.goBack();
    await expect(heading(x.page, p)).toBeVisible();
    await x.page.goForward();
    await expect(heading(x.page, similar[0])).toBeVisible();
    await x.page.getByRole("navigation", { name: "נתיב" }).getByRole("link", { name: "הקטלוג" }).tap();
    await expect(card(x.page, p)).toBeInViewport();
    expect(Math.abs((await topOf(x.page, p)) - was)).toBeLessThan(2);
    // And forward again, past the catalogue.
    await x.page.goForward();
    await expect(heading(x.page, p)).toBeVisible();
    await x.done();
  });

  test("a refresh behind the open product: the price corrects itself, the chosen quantity stays", async ({ browser, baseURL }) => {
    const s = new Server(), x = await phone(browser, baseURL, s);
    await x.page.clock.install();
    await x.page.goto("catalog/");
    const p = s.nth(0);
    await openLink(x.page, p).tap();
    for (let i = 0; i < 3; i++) await x.page.getByRole("button", { name: "עוד", exact: true }).tap();
    const chosen = await x.page.getByLabel("כמות", { exact: true }).inputValue();
    s.change(p.id, { price: 200 });
    await later(x.page);
    await backToTheTab(x.page);
    await expect(x.page.locator("main").first()).toContainText(money(176));
    await expect(x.page.getByLabel("כמות", { exact: true })).toHaveValue(chosen);
    // Hidden by the manager: said as soon as the server says it.
    s.hide(p.id);
    await later(x.page);
    await backToTheTab(x.page);
    await expect(x.page.getByRole("heading", { name: "המוצר לא נמצא" })).toBeVisible();
    await x.page.getByRole("link", { name: "→ חזרה לקטלוג" }).tap();
    await expect(cards(x.page).first()).toBeVisible();
    await expect(card(x.page, p)).toHaveCount(0);
    await x.done();
  });

  test("loaded again on the product, or away to another page and back: the catalogue is where it was", async ({ browser, baseURL }) => {
    const { x, s, p } = await deepInTheList(browser, baseURL);
    const { category } = p;
    const was = await openAt(x.page, p);
    await x.page.reload(); // now it is the route /product/
    await expect(heading(x.page, p)).toBeVisible();
    await expect(x.page.locator("main").first()).toContainText(money(s.pays("dana", p)));
    await x.page.goBack();
    await expect(card(x.page, p)).toBeInViewport();
    await expect.poll(async () => Math.abs((await topOf(x.page, p)) - was)).toBeLessThan(3);

    // With a filter, over the orders page.
    await chip(x.page, category).tap();
    await openLink(x.page, p).tap();
    await expect(heading(x.page, p)).toBeVisible();
    await x.page.getByRole("button", { name: "תפריט" }).tap();
    await x.page.getByRole("link", { name: "ההזמנות שלי" }).first().tap();
    await expect(x.page.getByRole("heading", { name: "ההזמנות שלי" })).toBeVisible();
    await expect(x.page).not.toHaveTitle(new RegExp(p.name));
    await x.page.goBack();
    await expect(heading(x.page, p)).toBeVisible();
    await x.page.goBack();
    await expect(chip(x.page, category)).toHaveAttribute("aria-pressed", "true");
    await expect(card(x.page, p)).toBeInViewport();
    await x.done();
  });

  test("the menu leads to the catalogue from an open product too", async ({ browser, baseURL }) => {
    const { x, p } = await deepInTheList(browser, baseURL);
    const was = await openAt(x.page, p);
    await expect(heading(x.page, p)).toBeVisible();
    // Hidden the plain way. With "content-visibility: hidden" Chrome 158 left the list empty for good after 1 in 10
    // returns through the menu, on a busy machine only, so a test that looks at the result alone would mostly miss it.
    await expect(x.page.locator("main[hidden]")).toHaveCSS("display", "none");
    await x.page.getByRole("button", { name: "תפריט" }).tap();
    await x.page.locator("header").getByRole("link", { name: "קטלוג", exact: true }).tap();
    await expect(x.page).toHaveURL(/\/catalog\/$/);
    await expect(card(x.page, p)).toBeInViewport();
    await expect.poll(async () => Math.abs((await topOf(x.page, p)) - was)).toBeLessThan(3);
    await expect(heading(x.page, p)).toHaveCount(0);
    await x.done();
  });

  test("a link to a product: a new tab, a stranger, and an id that is not there", async ({ browser, baseURL }) => {
    const s = new Server(), x = await phone(browser, baseURL, s);
    await x.page.goto("catalog/");
    const p = s.nth(0);
    const [tab] = await Promise.all([x.context.waitForEvent("page"), openLink(x.page, p).click({ modifiers: ["ControlOrMeta"] })]);
    watch(tab, x.errors);
    await expect(heading(tab, p)).toBeVisible();
    await expect(x.page).toHaveURL(/\/catalog\/$/);
    await tab.goto("product/?id=nothing-like-that");
    await expect(tab.getByRole("heading", { name: "המוצר לא נמצא" })).toBeVisible();
    await tab.goto("product/");
    await expect(tab.getByRole("heading", { name: "המוצר לא נמצא" })).toBeVisible();
    await x.done();
    const guest = await phone(browser, baseURL, s, null);
    await guest.page.goto(`product/?id=${p.id}`);
    await expect(guest.page).toHaveURL(/\/login\/$/);
    await guest.done();
  });

  test("the code of the product view is gone since a deploy: the ordinary link is followed", async ({ browser, baseURL }) => {
    const s = new Server(), x = await phone(browser, baseURL, s);
    // Every script that this page asks for after its start is missing.
    let started = false;
    await x.context.route(/\/_next\/static\/chunks\/.*\.js/, (r) => (started ? r.fulfill({ status: 404, body: "" }) : r.fallback()));
    await x.page.addInitScript(() => { window.requestIdleCallback = () => 0; }); // the page never has a free moment
    await x.page.goto("catalog/");
    await expect(cards(x.page).first()).toBeVisible();
    started = true;
    const p = s.nth(0);
    x.page.once("framenavigated", () => { started = false; });
    await openLink(x.page, p).tap();
    await expect(heading(x.page, p)).toBeVisible();
    await x.context.close(); // the browser itself writes about the missing file
  });
});

// ----------------------------------------------------------------------------------------------------------- the cart --

test.describe("one cart", () => {
  test("two tabs and two screens: no line is lost, and every screen shows it", async ({ browser, baseURL }) => {
    const s = new Server(), x = await phone(browser, baseURL, s);
    const single = (p: Product) => p.display_qty === 1;
    const one = s.first(single), two = s.first((p) => single(p) && p !== one);
    s.shop.overrides = [{ product_id: two.id, user_id: s.people.dana.id, price: 7.77 }];
    const other = await x.context.newPage();
    watch(other, x.errors);
    await x.page.goto("catalog/");
    await other.goto(`product/?id=${two.id}`);
    await card(x.page, one).getByRole("button", { name: "הוספה" }).tap();
    await addOne(other);
    await expect(other.getByText("✓ נוסף לעגלה (1 בעגלה)")).toBeVisible();
    await expect(card(x.page, two).getByLabel(`כמות — ${two.name}`)).toHaveValue("1");
    await openLink(x.page, two).tap();
    await addOne(x.page);
    await expect(x.page.getByText("✓ נוסף לעגלה (2 בעגלה)")).toBeVisible();
    await x.page.goBack();
    await expect(card(x.page, two).getByLabel(`כמות — ${two.name}`)).toHaveValue("2");
    expect(await stored(x.page)).toMatchObject({ [one.id]: { qty: 1, price: s.pays("dana", one) }, [two.id]: { qty: 2, price: 7.77 } });
    await x.done();
  });

  test("packs are rounded and said so; a deleted line comes back; photos are turned as in the catalogue", async ({ browser, baseURL }) => {
    const s = new Server();
    const pack = s.first((p) => p.display_qty === 12), turned = s.first((p) => (p.rotation_override as unknown) === 180 && p !== pack);
    const x = await phone(browser, baseURL, s, "dana", { cart: { [turned.id]: lineOf(turned, 24, 1) } });
    await x.page.goto("catalog/");
    await card(x.page, pack).getByRole("button", { name: "הוספה" }).tap();
    const field = card(x.page, pack).getByLabel(`כמות — ${pack.name}`);
    await expect(field).toHaveValue("12");
    await field.fill("13");
    await field.press("Enter");
    await expect(field).toHaveValue("24");
    await expect(card(x.page, pack).getByRole("status")).toContainText("עיגלנו ל־24 יחידות — המוצר נמכר במארזים שלמים.");
    await x.page.getByRole("button", { name: /העגלה \(48 יח׳\)/ }).tap();
    const drawer = x.page.getByRole("dialog", { name: "עגלת הקניות" });
    await expect(drawer.getByRole("img", { name: turned.name })).toHaveAttribute("src", BUILT.length ? /_r180\.webp$|rot=180/ : /rot=180/);
    await drawer.getByRole("button", { name: `מחיקת ${pack.name} מהעגלה` }).tap();
    expect(Object.keys(await stored(x.page))).toEqual([turned.id]);
    await drawer.getByRole("button", { name: "ביטול המחיקה" }).tap();
    expect((await stored(x.page))[pack.id].qty).toBe(24);
    await x.page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(x.page.getByRole("button", { name: /העגלה \(48 יח׳\)/ })).toBeFocused();
    await x.done();
  });

  test("an old order again: today's prices, whole packs, and what is gone is named", async ({ browser, baseURL }) => {
    const s = new Server();
    const pack = s.first((p) => p.display_qty === 12), single = s.first((p) => p.display_qty === 1), before = s.first((p) => p !== pack && p !== single);
    s.shop.overrides = [{ product_id: single.id, user_id: s.people.dana.id, price: 7.77 }];
    s.orders = [{ id: "11111111-2222-4333-8444-555555555555", user_id: s.people.dana.id, status: "done", total: 100, note: "", created_at: "2026-11-01T10:00:00Z", order_items: [
      { id: "i1", product_id: single.id, product_name: single.name, unit_price: 1, quantity: 5 }, { id: "i2", product_id: pack.id, product_name: pack.name, unit_price: 1, quantity: 13 }, { id: "i3", product_id: "gone", product_name: "מוצר שנעלם", unit_price: 1, quantity: 1 },
    ] }];
    const x = await phone(browser, baseURL, s, "dana", { cart: { [before.id]: lineOf(before, 12, 1) } });
    await x.page.goto("account/");
    await x.page.getByRole("button", { name: "הזמינו שוב" }).tap();
    await expect(x.page.getByRole("status")).toContainText("2 מוצרים נוספו לעגלה. מוצר אחד כבר לא זמין: מוצר שנעלם.");
    expect(await stored(x.page)).toMatchObject({ [before.id]: { qty: 12 }, [single.id]: { qty: 5, price: 7.77 }, [pack.id]: { qty: 24, price: s.pays("dana", pack) } });
    await x.page.getByRole("link", { name: "מעבר לעגלה" }).tap();
    await expect(drawerOf(x.page).getByRole("heading", { name: /העגלה \(41 יח׳\)/ })).toBeVisible();
    await x.done();
  });

  test("an old order again, and her own prices do not come: said, and the list price does not go into the cart as hers", async ({ browser, baseURL }) => {
    const s = new Server(), single = s.first((p) => p.display_qty === 1);
    s.shop.overrides = [{ product_id: single.id, user_id: s.people.dana.id, price: 7.77 }];
    s.orders = [{ ...orderOf(s.people.dana, single.name), order_items: [{ id: "i1", product_id: single.id, product_name: single.name, unit_price: 1, quantity: 5 }] }];
    const x = await phone(browser, baseURL, s), again = x.page.getByRole("button", { name: "הזמינו שוב" });
    await x.page.goto("account/");
    await expect(again).toBeEnabled();
    const prices = /\/rest\/v1\/price_overrides/;
    await x.context.route(prices, (r) => r.fulfill({ status: 500, json: { message: "no" } }));
    await again.tap();
    await expect(x.page.getByRole("status")).toHaveText("ההזמנה החוזרת נכשלה. נסו שוב בעוד רגע.");
    expect(await stored(x.page)).toEqual({});
    await x.context.unroute(prices);
    await again.tap();
    await expect(x.page).toHaveURL(/\/catalog\/$/);
    expect(await stored(x.page)).toMatchObject({ [single.id]: { qty: 5, price: 7.77 } });
    await x.done();
  });
});

// ------------------------------------------------------------------------------------------------- bad and no network --

test("no network: the last visit, a quiet line, everything but sending works, and the order is not lost", async ({ browser, baseURL }) => {
  const s = new Server(), x = await phone(browser, baseURL, s, "dana", { cart: { [LIST[0].id]: lineOf(LIST[0], 6000, 1) } });
  await x.page.clock.install();
  await x.page.goto("catalog/");
  await expect(cards(x.page).first()).toBeVisible();
  await kept(x.page, "rows:member");
  s.down = true;
  await later(x.page, 11 * 60_000);
  await x.page.reload();
  await expect(card(x.page, s.nth(1))).toContainText(money(7.77));
  await expect(x.page.getByText("אין חיבור כרגע. מוצג הקטלוג מהביקור האחרון.")).toBeVisible();
  const p = s.nth(5);
  await search(x.page).fill(p.name);
  await expect(cards(x.page).first()).toContainText(p.name);
  await openLink(x.page, p).tap();
  await addOne(x.page);
  await x.page.goBack();
  await x.page.getByRole("button", { name: /העגלה \(/ }).tap();
  const drawer = x.page.getByRole("dialog", { name: "עגלת הקניות" });
  await drawer.getByRole("button", { name: "שליחת הזמנה למנהל" }).tap();
  // The library tries every read four times, so it takes about 7 seconds; the clock helps.
  await expect.poll(async () => { await later(x.page, 5000); return drawer.getByRole("alert").allTextContents(); }, { timeout: 20_000 }).toEqual([failed]);
  expect(Object.keys(await stored(x.page)).length).toBe(2);
  expect(s.orders).toEqual([]);
  s.down = false;
  await x.page.evaluate(() => { window.dispatchEvent(new Event("online")); });
  await expect(x.page.getByText("אין חיבור כרגע. מוצג הקטלוג מהביקור האחרון.")).toHaveCount(0);
  await x.done();
});

test("no network on the very first visit: says so, and tries again on request", async ({ browser, baseURL }) => {
  const s = new Server(), x = await phone(browser, baseURL, s);
  s.down = true;
  await x.page.goto("catalog/");
  await expect(x.page.getByText("טעינת הקטלוג נכשלה. בדקו את החיבור ונסו שוב.")).toBeVisible();
  await x.page.goto(`product/?id=${s.nth(0).id}`);
  await expect(x.page.getByText("טעינת הקטלוג נכשלה. בדקו את החיבור ונסו שוב.")).toBeVisible();
  await expect(x.page.getByRole("heading", { name: "המוצר לא נמצא" })).toHaveCount(0);
  s.down = false;
  await x.page.getByRole("button", { name: "נסו שוב" }).tap();
  await expect(x.page.getByRole("heading", { level: 1, name: s.nth(0).name })).toBeVisible();
  await x.done();
});

test("every page of a signed-in customer has its title, its menu and a place for its content while nobody answers", async ({ browser, baseURL }) => {
  for (const visit of ["first", "next"] as const) {
    const s = new Server(), x = await phone(browser, baseURL, s);
    s.orders = [orderOf(s.people.dana, "כדור מההזמנה")];
    if (visit === "next") {
      await x.page.goto("account/");
      await expect(x.page.getByText("כדור מההזמנה")).toBeVisible();
      await kept(x.page, "rows:member");
    }
    s.hold();
    const p = s.nth(0);
    for (const [path, title, first, next] of [
      ["catalog/", "הקטלוג הסיטונאי", x.page.getByText("טוען מוצרים…"), card(x.page, p)],
      ["account/", "ההזמנות שלי", x.page.getByText("טוען…"), x.page.getByText("כדור מההזמנה")],
      [`product/?id=${p.id}`, visit === "next" ? p.name : null, x.page.getByText("טוען…"), x.page.getByRole("button", { name: /הוספה לעגלה/ })],
    ] as const) {
      await x.page.goto(path);
      if (title) await expect(x.page.getByRole("heading", { level: 1, name: title }), path).toHaveCount(1);
      await expect(visit === "first" ? first : next, path).toHaveCount(1);
      await x.page.getByRole("button", { name: "תפריט" }).tap();
      await expect(x.page.locator("header").getByRole("link", { name: "ההזמנות שלי" }), path).toBeVisible();
      await expect(x.page.locator("header").getByRole("button", { name: "התנתקות" }), path).toBeVisible();
    }
    await x.done();
  }
});

test("my orders: the list of the last visit at once, then what is new, also when she returns to the tab", async ({ browser, baseURL }) => {
  const s = new Server(), x = await phone(browser, baseURL, s);
  const { dana } = s.people;
  s.orders = [orderOf(dana, "הזמנה ראשונה")];
  await x.page.goto("account/");
  await expect(x.page.getByText("הזמנה ראשונה")).toBeVisible();
  await kept(x.page, `last:${dana.id}:orders`);
  s.orders.unshift(orderOf(dana, "הזמנה שנייה", 2));
  const answer = s.hold();
  await x.page.reload();
  await expect(x.page.getByText("הזמנה ראשונה")).toBeVisible();
  await expect(x.page.getByText("הזמנה שנייה")).toHaveCount(0);
  answer();
  await expect(x.page.getByText("הזמנה שנייה")).toBeVisible();
  s.orders.unshift(orderOf(dana, "הזמנה שלישית", 3));
  await backToTheTab(x.page);
  await expect(x.page.getByText("הזמנה שלישית")).toBeVisible();
  await x.done();
});

/** A cart that is large enough to be sent, at her prices of today. */
const enough = (s: Server) => { const p = s.first((r) => r.display_qty === 1 && r.price > 20), pays = s.pays("dana", p); return { [p.id]: lineOf(p, Math.ceil(4000 / pays), pays) }; };
const cartButton = (page: Page) => page.getByRole("button", { name: /^(🛒 )?העגלה/ });
const drawerOf = (page: Page) => page.getByRole("dialog", { name: "עגלת הקניות" });

test("first visit with a cart from yesterday: it is there at once, and can be sent when her name is known: the order has it", async ({ browser, baseURL }) => {
  const s = new Server(), { dana } = s.people, x = await phone(browser, baseURL, s, "dana", { cart: enough(s) });
  const answer = s.hold();
  await x.page.goto("catalog/");
  await cartButton(x.page).tap();
  await expect(drawerOf(x.page).getByRole("button", { name: "טוען…" })).toBeDisabled();
  await expect(drawerOf(x.page).getByRole("button", { name: "שליחת הזמנה למנהל" })).toHaveCount(0);
  answer();
  await expect(drawerOf(x.page).getByLabel("שם איש קשר")).toHaveValue(dana.full_name);
  await drawerOf(x.page).getByRole("button", { name: "שליחת הזמנה למנהל" }).tap();
  await expect(x.page.getByText("ההזמנה נשלחה!")).toBeVisible();
  expect(s.orders).toMatchObject([{ business_name: dana.business_name, contact_name: dana.full_name, contact_phone: dana.phone }]);
  await x.done();
});

for (const before of ["הזמנה ישנה", "עוד לא ביצעתם הזמנות."]) {
  test(`an order that was just sent: my orders asks first, and does not say "${before}" from memory`, async ({ browser, baseURL }) => {
    const s = new Server(), x = await phone(browser, baseURL, s, "dana", { cart: enough(s) });
    if (before === "הזמנה ישנה") s.orders = [orderOf(s.people.dana, before)];
    await x.page.goto("account/");
    await expect(x.page.getByText(before)).toBeVisible();
    if (s.orders.length) await kept(x.page, `last:${s.people.dana.id}:orders`);
    else await x.page.waitForTimeout(500);
    await x.page.goto("catalog/");
    await cartButton(x.page).tap();
    await drawerOf(x.page).getByRole("button", { name: "שליחת הזמנה למנהל" }).tap();
    await expect(x.page.getByText("ההזמנה נשלחה!")).toBeVisible();
    const answer = s.hold();
    await x.page.getByRole("button", { name: "ההזמנות שלי" }).tap();
    await expect(x.page.getByRole("heading", { name: "ההזמנות שלי" })).toBeVisible();
    await x.page.waitForTimeout(500); // time enough to read what the phone keeps
    await expect(x.page.getByText("טוען…")).toBeVisible();
    await expect(x.page.getByText(before)).toHaveCount(0);
    answer();
    await expect(x.page.getByText("#aaaaaaaa")).toBeVisible();
    await x.done();
  });
}

test("an order was sent, and she goes back: the product she had left through the menu, then the catalogue, and nothing says \"sent\" any more", async ({ browser, baseURL }) => {
  const s = new Server(), x = await phone(browser, baseURL, s, "dana", { cart: enough(s) }), p = s.nth(3);
  const name = x.page.locator("main:not([hidden])").getByRole("heading", { level: 1, name: p.name }), sent = x.page.getByText("ההזמנה נשלחה!");
  await x.page.goto("catalog/");
  await openLink(x.page, p).tap();
  await expect(name).toBeVisible();
  await x.page.getByRole("button", { name: "תפריט" }).tap();
  await x.page.locator("header").getByRole("link", { name: "קטלוג", exact: true }).tap();
  await expect(x.page).toHaveURL(/\/catalog\/$/);
  await cartButton(x.page).tap();
  await drawerOf(x.page).getByRole("button", { name: "שליחת הזמנה למנהל" }).tap();
  await expect(sent).toBeVisible();
  // The link of the keyboard user leads to the text, not away from the number of the order.
  await x.page.locator(".skip-link").evaluate((a) => (a as HTMLElement).click());
  await expect(x.page).toHaveURL(/#main-content$/);
  await expect(sent).toBeVisible();
  await x.page.goBack();
  await expect(sent).toBeVisible();
  await x.page.goBack();
  await expect(name).toBeVisible();
  await expect(sent).toHaveCount(0);
  await expect(x.page.locator("#main-content")).toBeFocused();
  await x.page.goBack();
  await expect(card(x.page, p)).toBeInViewport();
  await expect(sent).toHaveCount(0);
  expect(s.orders).toHaveLength(1);
  await x.done();
});

// ------------------------------------------------------------------------------------------------ two people, one phone --

test("two customers on one phone: nobody sees prices, orders or the cart of the other", async ({ browser, baseURL }) => {
  const s = new Server(), x = await phone(browser, baseURL, s, "dana", { cart: { [LIST[9].id]: lineOf(LIST[9], 12, 1.23) } });
  s.orders = [orderOf(s.people.dana, "הזמנה של דנה"), orderOf(s.people.noa, "הזמנה של נועה", 2)];
  const [plain, special] = [s.nth(0), s.nth(1)];
  await filmPrices(x.page);
  await x.page.goto("account/");
  await expect(x.page.getByText("הזמנה של דנה")).toBeVisible();
  await x.page.goto("catalog/");
  await expect(card(x.page, special)).toContainText(money(7.77));
  await expect(x.page.getByRole("button", { name: /העגלה \(12 יח׳\)/ })).toBeVisible();
  await search(x.page).fill("סוד של דנה");
  await search(x.page).fill("");
  await openLink(x.page, special).tap();

  await x.page.getByRole("button", { name: "תפריט" }).tap();
  await x.page.getByRole("button", { name: "התנתקות" }).tap();
  await expect(x.page.locator("main").getByRole("link", { name: "התחברות" })).toBeVisible();
  await x.page.goBack().catch(() => null);
  await expect(x.page).toHaveURL(/\/login\/$/);
  await x.page.evaluate(() => { (window as unknown as { film: Set<string> }).film.clear(); });
  // The next one signs in on the same phone, on a slow day.
  await x.page.getByLabel("אימייל או טלפון").fill(s.people.noa.email);
  await x.page.getByLabel("סיסמה", { exact: true }).fill("not a real one");
  await x.page.getByRole("button", { name: "התחברות", exact: true }).tap();
  await expect(card(x.page, special)).toContainText(money(special.price));
  await expect.poll(() => film(x.page, special)).toEqual([money(special.price)]);
  await expect(card(x.page, plain)).toContainText(money(plain.price));
  await expect(x.page.getByText("הנחה קבועה")).toHaveCount(0);
  await expect(cartButton(x.page), "nothing in it").toHaveAccessibleName("העגלה");
  await card(x.page, plain).getByRole("button", { name: "הוספה" }).tap();
  await x.page.getByRole("button", { name: "תפריט" }).tap();
  await x.page.getByRole("link", { name: "ההזמנות שלי" }).first().tap();
  await expect(x.page.getByText("הזמנה של נועה")).toBeVisible();
  await expect(x.page.getByText("הזמנה של דנה")).toHaveCount(0);

  // And the first one again, by a sign-in in another tab: her lines waited for her.
  const other = await x.context.newPage();
  await other.goto("accessibility/");
  await signIn(other, s, "dana");
  await expect(x.page.getByText("הזמנה של דנה")).toBeVisible();
  await expect(x.page.getByText("הזמנה של נועה")).toHaveCount(0);
  await x.page.goto("catalog/");
  await expect(x.page.getByRole("button", { name: /העגלה \(12 יח׳\)/ })).toBeVisible();
  await expect(card(x.page, special)).toContainText(money(7.77));
  await x.done();
});

// ------------------------------------------------------------------------------------- an order whose answer does not come --

const sendButton = (page: Page) => drawerOf(page).getByRole("button", { name: "שליחת הזמנה למנהל" });
const failed = "שליחת ההזמנה נכשלה, והעגלה שמורה. בדקו את החיבור ונסו שוב. אם זה חוזר, התקשרו אלינו: 050-852-4448";

test("only the answer to the order gets lost: she reads that it was sent, and the shop has it once", async ({ browser, baseURL }) => {
  const s = new Server(), x = await phone(browser, baseURL, s, "dana", { cart: enough(s) });
  await x.page.goto("catalog/");
  await cartButton(x.page).tap();
  s.lost = "POST order_items";
  await sendButton(x.page).tap();
  await expect(x.page.getByText("ההזמנה נשלחה!")).toBeVisible();
  expect(s.orders).toHaveLength(1);
  expect(s.items).toMatchObject([{ order_id: s.orders[0].id }]);
  expect(await stored(x.page)).toEqual({});
  await x.done();
});

test("the line is dead right after the order: nobody can say whether it arrived, and the second press does not order again", async ({ browser, baseURL }) => {
  const s = new Server(), x = await phone(browser, baseURL, s, "dana", { cart: enough(s) });
  let dead = true;
  await x.context.route(/\/rest\/v1\/order_items/, (r) => (dead && r.request().method() === "HEAD" ? r.abort("internetdisconnected") : r.fallback()));
  await x.page.goto("catalog/");
  await cartButton(x.page).tap();
  s.lost = "POST order_items";
  await sendButton(x.page).tap();
  await expect(drawerOf(x.page).getByRole("alert")).toHaveText(failed, { timeout: 15_000 }); // the library asks for 7 seconds
  s.lost = "";
  dead = false;
  await sendButton(x.page).tap();
  await expect(x.page.getByText("ההזמנה נשלחה!")).toBeVisible();
  expect(s.orders).toHaveLength(1);
  expect(s.items).toHaveLength(1);
  expect(await stored(x.page)).toEqual({});
  await x.done();
});

test("the lines are written only after the question about them: the second press finds them, and does not order again", async ({ browser, baseURL }) => {
  const s = new Server(), x = await phone(browser, baseURL, s, "dana", { cart: enough(s) });
  let early = true;
  await x.context.route(/\/rest\/v1\/order_items/, (r) => (early && r.request().method() === "HEAD" ? r.fulfill({ status: 200, headers: { "content-range": "*/0", "access-control-allow-origin": "*", "access-control-expose-headers": "content-range" } }) : r.fallback()));
  await x.page.goto("catalog/");
  await cartButton(x.page).tap();
  s.lost = "POST order_items";
  await sendButton(x.page).tap();
  await expect(drawerOf(x.page).getByRole("alert")).toHaveText(failed);
  s.lost = "";
  early = false;
  await sendButton(x.page).tap();
  await expect(x.page.getByText("ההזמנה נשלחה!")).toBeVisible();
  expect(s.orders).toHaveLength(1);
  expect(await stored(x.page)).toEqual({});
  await x.done();
});

test("nobody can say whether it arrived, and she adds a note before the second press: the note is in an order", async ({ browser, baseURL }) => {
  const s = new Server(), x = await phone(browser, baseURL, s, "dana", { cart: enough(s) });
  let dead = true;
  await x.context.route(/\/rest\/v1\/order_items/, (r) => (dead && r.request().method() === "HEAD" ? r.abort("internetdisconnected") : r.fallback()));
  await x.page.goto("catalog/");
  await cartButton(x.page).tap();
  s.lost = "POST order_items";
  await sendButton(x.page).tap();
  await expect(drawerOf(x.page).getByRole("alert")).toHaveText(failed, { timeout: 15_000 });
  s.lost = "";
  dead = false;
  await drawerOf(x.page).locator("textarea").fill("להתקשר לפני המשלוח");
  await sendButton(x.page).tap();
  await expect(x.page.getByText("ההזמנה נשלחה!")).toBeVisible();
  expect(s.orders.map((o) => (o as unknown as { note: string }).note)).toEqual(["", "להתקשר לפני המשלוח"]);
  await x.done();
});

test("the order is there without its lines: she is never told that it was sent, and her cart stays", async ({ browser, baseURL }) => {
  const s = new Server(), cart = enough(s), x = await phone(browser, baseURL, s, "dana", { cart });
  // A gateway answers in the place of the server, so there is no code in it.
  await x.context.route(/\/rest\/v1\/order_items/, (r) => (r.request().method() === "POST" ? r.fulfill({ status: 503, json: { message: "no healthy upstream" } }) : r.fallback()));
  await x.page.goto("catalog/");
  await cartButton(x.page).tap();
  await sendButton(x.page).tap();
  await expect(drawerOf(x.page).getByRole("alert")).toHaveText(failed);
  await expect(x.page.getByText("ההזמנה נשלחה!")).toHaveCount(0);
  expect(await stored(x.page)).toEqual(cart);
  await x.done();
});

test("the prices changed since she filled her cart: she sees the message where she pressed, and the second press sends the new price", async ({ browser, baseURL }) => {
  const s = new Server(), many = Object.fromEntries(sorted(s.shop.products).filter((p) => p.display_qty === 1).slice(5, 15).map((p) => [p.id, lineOf(p, 60, s.pays("dana", p))]));
  const x = await phone(browser, baseURL, s, "dana", { cart: many }), id = Object.keys(many)[4];
  await x.page.goto("catalog/");
  await cartButton(x.page).tap();
  await expect(sendButton(x.page)).toBeEnabled();
  s.change(id, { price: s.shop.products.find((p) => p.id === id)!.price + 10 });
  await sendButton(x.page).tap();
  const message = drawerOf(x.page).getByRole("alert");
  await expect(message).toContainText("המחיר התעדכן");
  await expect(message).toBeInViewport({ ratio: 1 });
  expect(s.orders).toEqual([]);
  await sendButton(x.page).tap();
  await expect(x.page.getByText("ההזמנה נשלחה!")).toBeVisible();
  expect(s.items.find((i) => i.product_id === id)!.unit_price).toBe(s.pays("dana", s.shop.products.find((p) => p.id === id)!));
  await x.done();
});

test("she looks at her orders while the new one is still being sent: the next look does not open without it", async ({ browser, baseURL }) => {
  const s = new Server(), x = await phone(browser, baseURL, s, "dana", { cart: enough(s) });
  s.orders = [orderOf(s.people.dana, "הזמנה ישנה")];
  await x.page.goto("catalog/");
  await cartButton(x.page).tap();
  let arrive = () => {};
  s.late["POST orders"] = new Promise((ok) => { arrive = ok; });
  await sendButton(x.page).tap();
  await drawerOf(x.page).getByRole("button", { name: "סגירת העגלה" }).tap();
  const go = async (name: string) => { await x.page.getByRole("button", { name: "תפריט" }).tap(); await x.page.locator("header").getByRole("link", { name, exact: true }).tap(); };
  await go("ההזמנות שלי");
  await expect(x.page.getByText("הזמנה ישנה")).toBeVisible();
  await kept(x.page, `last:${s.people.dana.id}:orders`);
  arrive();
  await expect.poll(() => s.names().includes("rivhit-push") || s.names().includes("POST rivhit-push")).toBe(true);
  await go("קטלוג");
  await expect(cards(x.page).first()).toBeVisible();
  const answer = s.hold();
  await go("ההזמנות שלי");
  await x.page.waitForTimeout(500); // time enough to read what the phone keeps
  await expect(x.page.getByText("הזמנה ישנה")).toHaveCount(0);
  answer();
  await expect(x.page.getByText("#aaaaaaaa")).toBeVisible();
  await x.done();
});

test("\"order again\" waits until her discount is known: the cart gets her prices", async ({ browser, baseURL }) => {
  const s = new Server(), p = s.first((r) => r.display_qty === 1 && r.price > 20), x = await phone(browser, baseURL, s, "dana");
  s.orders = [{ ...orderOf(s.people.dana, p.name), order_items: [{ id: "line-1", product_id: p.id, product_name: p.name, unit_price: p.price, quantity: 5 }] }];
  let answer = () => {};
  s.late.app_bootstrap = new Promise((ok) => { answer = ok; });
  await x.page.goto("account/");
  const again = x.page.getByRole("button", { name: "הזמינו שוב" });
  await expect(again).toBeDisabled();
  answer();
  await expect(again).toBeEnabled();
  await again.tap();
  await expect.poll(async () => (await stored(x.page))[p.id]?.price).toBe(s.pays("dana", p));
  await x.done();
});

test("somebody else signs in while an order is still being checked: his cart stays his, and so does what is typed in it", async ({ browser, baseURL }) => {
  const s = new Server(), his = { [LIST[9].id]: lineOf(LIST[9], 12, LIST[9].price) }, { noa } = s.people;
  const x = await phone(browser, baseURL, s, "dana", { cart: enough(s), stored: { [`kt_cart_v2:${noa.id}`]: JSON.stringify(his) } });
  await x.page.goto("catalog/");
  await cartButton(x.page).tap();
  await expect(sendButton(x.page)).toBeEnabled();
  await drawerOf(x.page).getByLabel("שם איש קשר").fill("השם שדנה הקלידה");
  await drawerOf(x.page).locator("textarea").fill("הערה של דנה");
  for (const id of Object.keys(await stored(x.page))) s.change(id, { price: 99 }); // so the check writes her cart anew
  let answer = () => {};
  s.late.products = new Promise((ok) => { answer = ok; });
  await sendButton(x.page).tap();
  await expect.poll(() => s.names()).toContain("products");
  const other = await x.context.newPage();
  await other.goto("accessibility/");
  await signIn(other, s, "noa");
  await expect(cartButton(x.page)).toHaveAccessibleName(/\(12\s יח׳\)|\(12\sיח׳\)/);
  answer();
  await x.page.waitForTimeout(500);
  expect(await stored(x.page)).toEqual(his);
  await cartButton(x.page).tap();
  await expect(drawerOf(x.page).getByLabel("שם איש קשר")).toHaveValue(noa.full_name);
  await expect(drawerOf(x.page).locator("textarea")).toHaveValue("");
  expect(s.orders).toEqual([]);
  await x.done();
});

test("somebody else signs in while the last answer to an order is on its way: he reads nothing of it, and her lines do not wait for her", async ({ browser, baseURL }) => {
  const s = new Server(), his = { [LIST[9].id]: lineOf(LIST[9], 12, LIST[9].price) }, { dana, noa } = s.people, hers = `kt_cart_v2:${dana.id}`;
  const x = await phone(browser, baseURL, s, "dana", { cart: enough(s), stored: { [`kt_cart_v2:${noa.id}`]: JSON.stringify(his) } });
  await x.page.goto("catalog/");
  await cartButton(x.page).tap();
  let answer = () => {};
  s.late["POST order_items"] = new Promise((ok) => { answer = ok; });
  await sendButton(x.page).tap();
  await expect.poll(() => s.names()).toContain("POST order_items");
  const other = await x.context.newPage();
  await other.goto("accessibility/");
  await signIn(other, s, "noa");
  await expect(cartButton(x.page)).toHaveAccessibleName(/\(12\s יח׳\)|\(12\sיח׳\)/);
  expect(await x.page.evaluate((k) => localStorage.getItem(k), hers)).not.toBeNull();
  answer();
  await expect.poll(() => x.page.evaluate((k) => localStorage.getItem(k), hers)).toBeNull();
  await expect(x.page.getByText("ההזמנה נשלחה!")).toHaveCount(0);
  expect(await stored(x.page)).toEqual(his);
  expect([s.orders.length, s.items.length]).toEqual([1, 1]);
  await x.done();
});

test("the menu: price quotes for whoever has them, without a question of its own", async ({ browser, baseURL }) => {
  const s = new Server();
  s.quotes = { dana: { view: true, pick: true } };
  for (const [who, times] of [["dana", 1], ["noa", 0], ["avi", 1]] as const) {
    const x = await phone(browser, baseURL, s, who);
    const from = s.calls.length;
    await x.page.goto("catalog/");
    await expect(cards(x.page).first()).toBeVisible();
    await x.page.getByRole("button", { name: "תפריט" }).tap();
    await expect(x.page.locator("header").getByRole("link", { name: "הצעות מחיר" })).toHaveCount(times);
    await expect(x.page.locator("header").getByRole("link", { name: "ניהול" })).toHaveCount(who === "avi" ? 1 : 0);
    expect(s.names(from).filter((n) => n !== "my_usual")).toEqual(["app_bootstrap"]); // my_usual goes beside it, and nothing waits for it
    await x.done();
  }
});

// ----------------------------------------------------------------------------------- links, and products in the HTML --

test("a link to a category: only its products are ever drawn, also from the home page; an unknown one opens everything", async ({ browser, baseURL }) => {
  test.setTimeout(90_000); // ten page loads
  for (const who of [null, "dana"] as const) {
    const s = new Server(), x = await phone(browser, baseURL, s, who);
    const { category } = s.shop.categories[3];
    const only = sorted(s.shop.products).filter((p) => p.category === category).map((p) => p.name);
    const path = who ? "catalog/" : "view/";
    /** The names on the screen in every frame (the ones that a person can see). */
    await x.page.addInitScript(() => {
      const seen = ((window as unknown as { shown: Set<string> }).shown = new Set<string>());
      const look = () => {
        if (/\/(view|catalog)\//.test(location.pathname)) for (const h of document.querySelectorAll(".kt-card h3")) if (h.checkVisibility({ visibilityProperty: true })) seen.add((h.textContent ?? "").replace(/\u00a0/g, " "));
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    const check = async (how: string) => {
      await expect(chip(x.page, category), how).toHaveAttribute("aria-pressed", "true");
      await expect.poll(async () => (await names(x.page)).slice(0, 12), { message: how }).toEqual(only.slice(0, 12));
      const wrong = (await x.page.evaluate(() => [...(window as unknown as { shown: Set<string> }).shown])).filter((n) => !only.includes(n));
      expect(wrong, how).toEqual([]);
    };
    await x.page.goto(`${path}?cat=${encodeURIComponent(category)}`);
    await check("the first visit");
    await x.page.reload();
    await check("again");
    await x.page.goto("");
    const tile = x.page.locator('main a[href*="?cat="]').filter({ hasText: category }).first();
    await expect(tile).toHaveAttribute("href", new RegExp(path));
    await tile.tap();
    await check("from the home page");
    await x.page.goto(`${path}?cat=${encodeURIComponent("אין קטגוריה כזאת")}`);
    await expect(chip(x.page, "הכל")).toHaveAttribute("aria-pressed", "true");
    await expect.poll(async () => (await names(x.page)).length).toBeGreaterThanOrEqual(48);
    await x.done();
  }
});

test("the home page has the right buttons from the first paint: a customer's, or a guest's", async ({ browser, baseURL }) => {
  for (const who of ["dana", null] as const) {
    const s = new Server(), x = await phone(browser, baseURL, s, who);
    let go = () => {};
    const code = new Promise<void>((ok) => { go = ok; });
    await x.context.route(/\/_next\/static\/.*\.js/, async (r) => { await code; await r.fallback(); });
    await x.page.goto("", { waitUntil: "commit" });
    const button = (name: string | RegExp) => x.page.getByRole("main").getByRole("link", { name });
    const check = async (when: string) => {
      await expect(x.page.getByRole("heading", { level: 1 }), when).toBeVisible();
      await expect(button(/^לקטלוג$/), when).toHaveCount(who ? 1 : 0);
      for (const name of ["התחברות", "פתיחת חשבון", /כניסה מהירה עם ח״פ/]) await expect(button(name), when).toHaveCount(who ? 0 : 1);
    };
    await check("before any code");
    const top = () => x.page.locator("#home-cats").evaluate((e) => e.getBoundingClientRect().top);
    const was = BUILT.length ? await top() : 0;
    go();
    await expect(x.page.locator("header").getByText(who ? "התנתקות" : "פתיחת חשבון")).toHaveCount(1);
    await check("after it");
    if (BUILT.length) expect(await top(), "nothing moves").toBe(was);
    await x.done();
  }
});

test("no page corrects its HTML with an error: guest and customer, first and next visit, three in a row", async ({ browser, baseURL }) => {
  test.setTimeout(180_000); // 52 pages, and a quarter of a second to look at each: 17 s on GitHub's machine, over a minute on a very busy one
  const s = new Server();
  s.orders = Array.from({ length: 30 }, (_, n) => orderOf(s.people.dana, LIST[n].name, n + 1)); // so many that the last ones are not drawn at first
  for (const who of [null, "dana"] as const) {
    const x = await phone(browser, baseURL, s, who, { stored: { kt_grid_cols: "3" }, cart: who ? { [LIST[0].id]: lineOf(LIST[0], 12, 5) } : {} });
    for (let visit = 0; visit < 2; visit++) for (const path of ["", "view/", "view/?cat=x", "prices/", "catalog/", `product/?id=${s.nth(0).id}`, "account/", "login/", "register/", "forgot/", "accessibility/", "p/", "collection/?k=x"]) {
      await x.page.goto(path);
      await x.page.waitForTimeout(250);
      // An unfinished animation or a mark that was forgotten would hide the page for good.
      await expect.poll(() => x.page.evaluate(() => document.documentElement.dataset.deep), path).toBeUndefined();
      expect(await x.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBeLessThanOrEqual(1);
    }
    await x.done();
  }
});

test.describe("products in the HTML", () => {
  test.skip(!BUILT.length, "this build has no products (see the top of this file)");

  test("without any code: the first products and all categories, and never a price", async ({ browser, baseURL }) => {
    const context = await browser.newContext({ ...PHONE, baseURL, javaScriptEnabled: false });
    const page = await context.newPage();
    for (const [path, count] of [["view/", 48], ["prices/", 48], ["", 8]] as const) {
      await page.goto(path);
      if (path) await expect(page.locator(".kt-card")).toHaveCount(count);
      else await expect(page.locator("#home-products")).toBeVisible();
      expect((await page.content()).match(/₪\s?[\d,]+\.\d/g), path).toBeNull();
      await expect(page.getByText(categoriesOf(LIST)[0].category).first()).toBeVisible();
    }
    for (const f of ["public-catalog.json", "prices/index.html", "prices/index.txt"]) if (existsSync(join(__dirname, "..", "out", f))) expect(readFileSync(join(__dirname, "..", "out", f), "utf8"), f).not.toMatch(/"price"|"sku"|"barcode"/);
    await context.close();
  });

  test("a product that was hidden since the deploy disappears, a new name is corrected, and prices come from the server", async ({ browser, baseURL }) => {
    const s = new Server(), x = await phone(browser, baseURL, s, null);
    const [gone, renamed] = [BUILT[0], BUILT[1]];
    s.hide(gone.id);
    s.change(renamed.id, { name: `${renamed.name} חדש`, price: 41 });
    const answer = s.hold();
    await x.page.goto("prices/");
    await expect(x.page.locator(".kt-card")).not.toHaveCount(0);
    expect((await x.page.locator(".kt-card").allTextContents()).join()).not.toContain("₪");
    answer();
    await expect(x.page.locator(".kt-card").filter({ hasText: `${renamed.name} חדש` })).toContainText(money(41));
    await expect(x.page.locator(".kt-card").filter({ hasText: gone.name })).toHaveCount(0);
    await x.done();
  });

  test("the static file is enough to search and browse while the server is silent", async ({ browser, baseURL }) => {
    const s = new Server(), x = await phone(browser, baseURL, s, null);
    s.hold();
    await x.page.goto("view/");
    const p = BUILT[BUILT.length - 5];
    await x.page.locator("#kt-public-search").fill(p.name);
    await expect(x.page.locator(".kt-card").first()).toContainText(p.name);
    await x.done();
  });
});
