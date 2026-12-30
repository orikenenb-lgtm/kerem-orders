import { devices, expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { staffAccessFor } from "./mockInventory";
import { mockSupabase, newShop, PROFILE, seedSession } from "./mockSupabase";

// The manager's list screens: prices, price lists for customers, hiding, photos. Behind them stands a small database that
// answers like PostgREST and like the functions of supabase/*.sql, so what is checked is what was WRITTEN, and for whom.
// Each test is something that went wrong on the screens of before.

type Row = Record<string, unknown>;
type Call = { method: string; path: string; q: URLSearchParams; body: Row & Row[] };
type Answer = [status: number, body: unknown, total?: number];
const door = () => { let open!: () => void; const shut = new Promise<void>((ok) => { open = ok; }); return { shut, open }; };

const like = (v: string) => new RegExp(`^${v.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/[%*]/g, ".*").replace(/_/g, ".")}$`, "is");
const is = (row: Row, key: string, value: string): boolean => {
  const [, not, op, v] = /^(not\.)?(\w+)\.([^]*)$/.exec(value)!, x = row[key];
  const yes = op === "eq" ? String(x) === v : op === "neq" ? x != null && String(x) !== v : op === "is" ? String(x ?? null) === v
    : op === "in" ? v.slice(1, -1).split(",").includes(String(x)) : op === "gt" ? String(x) > v : like(v).test(String(x ?? ""));
  return not ? !yes : yes;
};
const where = <T extends Row>(rows: T[], q: URLSearchParams): T[] => rows.filter((r) => [...q].every(([k, v]) =>
  ["select", "order", "limit", "offset", "on_conflict", "columns"].includes(k)
  || (k === "or" ? v.slice(1, -1).split(/,(?=\w+\.\w+\.)/).some((p) => is(r, p.slice(0, p.indexOf(".")), p.slice(p.indexOf(".") + 1))) : is(r, k, v))));
const page = <T extends Row>(rows: T[], q: URLSearchParams): T[] => {
  const by = (q.get("order") ?? "").split(",").filter(Boolean).map((c) => c.split("."));
  const sorted = [...rows].sort((a, b) => { for (const [c, dir] of by) if (a[c] !== b[c]) return ((a[c] as string) < (b[c] as string) ? -1 : 1) * (dir === "desc" ? -1 : 1); return 0; });
  const from = Number(q.get("offset") ?? 0);
  return sorted.slice(from, from + Number(q.get("limit") ?? 1000));
};

const product = (n: number, name: string, price: number, category: string) => ({ id: `p${String(n).padStart(3, "0")}`, name, price, category, sku: String(6900000000000 + n), barcode: "", group_id: ["כדורים", "רובים", "הפתעות"].indexOf(category), picture_link: `https://api.rivhit.co.il/online/FileService.svc/getItemPic/1/photo${n}`, rotation_override: null as number | null, orient_human_ok: false, is_active: true, hidden_manually: false });
/** Rivhit writes two spaces in every tenth name. The screen shows one. */
const GUN = product(1, "אקדח גל'י  בקופסה קרטון 192 יח", 12, "רובים");
const BALL = product(2, "כדור גומי ברצלונה איכותי 1/12 קרטון 300", 6, "כדורים");
const LONG = product(3, "כדורי ג'לי 7-8 זוהר בחושך 7000 חי 1/16 בדיספלאי 192 ק עם אורות וצלילים", 30, "כדורים");
const DOLL = product(4, "בובת בד", 20, "הפתעות"), SCOOTER = product(5, "קורקינט", 30, "הפתעות");
const MANY = 130, ALL = MANY + 5;

class Db {
  /** set_price_override() of today deletes the prices of all other customers; the new one is supabase/2026-12-walk-lists.sql. */
  fn: "today" | "new" = "today";
  products = [GUN, BALL, LONG, DOLL, SCOOTER, ...Array.from({ length: MANY }, (_, i) => product(i + 10, `צעצוע ${String(i + 1).padStart(3, "0")}`, 10, i % 10 ? "הפתעות" : "כדורים"))].map((p) => ({ ...p }));
  customers = [["north", "צעצועי הצפון"], ["world", "עולם הילד"], ["new", "חנות חדשה"]].map(([id, business_name]) => ({ id, business_name, full_name: null, discount_percent: 0, role: "customer" }));
  collections = [["A", "רשימה לצעצועי הצפון"], ["B", "מבצע חנוכה"]].map(([id, name], i) => ({ id, slug: `slug${id}`, name, show_prices: true, discount_percent: 0, is_active: true, created_at: `2026-12-0${9 - i}T00:00:00Z` }));
  members = [["A", GUN.id], ["A", SCOOTER.id], ["A", DOLL.id], ["B", SCOOTER.id], ["B", DOLL.id]].map(([collection_id, product_id], sort_order) => ({ collection_id, product_id, sort_order, price_override: null as number | null, added_at: "2026-12-01T00:00:00Z" }));
  overrides: { id: string; product_id: string; user_id: string | null; price: number }[] = [];
  hiddenGroups = new Set<number>();
  calls: Call[] = [];
  /** The server refuses this one, and does nothing. */
  fails: (c: Call) => boolean = () => false;
  /** The server did it; the answer waits. */
  late: (c: Call) => Promise<void> | undefined = () => undefined;
  private n = 0;

  /** What every customer pays for a product by a price of his own; "" = everybody. */
  prices = (id: string) => Object.fromEntries(this.overrides.filter((o) => o.product_id === id).map((o) => [o.user_id ?? "", o.price]));
  /** product: price, in one customer's list. */
  list = (id: string) => Object.fromEntries(this.members.filter((m) => m.collection_id === id).map((m) => [m.product_id, m.price_override]));
  writes = () => this.calls.filter((c) => !["GET", "HEAD"].includes(c.method) && !/^rpc\/(catalog|hidden|my)_/.test(c.path) && !(c.path === "rpc/set_price_override" && c.body.p_user_ids?.toString() === ""));
  /** The questions for products, each with its words. */
  asked = () => this.calls.filter((c) => c.path === "products" && c.method === "GET");

  answer({ method, path, q, body }: Call): Answer | null {
    const live = this.products.filter((p) => p.is_active);
    const show = (p: { hidden_manually: boolean; group_id: number; is_active: boolean }) => { p.is_active = !p.hidden_manually && !this.hiddenGroups.has(p.group_id); };
    if (path === "rpc/catalog_categories") return [200, [...new Set(live.map((p) => p.category))].map((category) => ({ category, n: live.filter((p) => p.category === category).length }))];
    if (path === "rpc/hidden_products") return [200, this.products.filter((p) => p.hidden_manually)];
    if (path === "rpc/catalog_groups") return [200, [0, 1, 2].map((g) => { const all = this.products.filter((p) => p.group_id === g); return { group_id: g, name: all[0].category, products: all.length, active: all.filter((p) => p.is_active).length, hidden: this.hiddenGroups.has(g) }; })];
    if (path === "rpc/set_product_hidden") { const p = this.products.find((x) => x.id === body.p_product)!; p.hidden_manually = !!body.p_hidden; show(p); return [200, body.p_hidden]; }
    if (path === "rpc/set_group_hidden") { const g = body.p_group as number; if (body.p_hidden) this.hiddenGroups.add(g); else this.hiddenGroups.delete(g); this.products.forEach(show); return [200, 1]; }
    if (path === "rpc/set_price_override") {
      const { p_product_id: product_id, p_price: price, p_user_ids: ids } = body as unknown as { p_product_id: string; p_price: number; p_user_ids: string[] | null };
      const put = (user_id: string | null) => { this.overrides.push({ id: `o${++this.n}`, product_id, user_id, price }); };
      if (ids === null) { this.overrides = this.overrides.filter((o) => o.product_id !== product_id || o.user_id !== null); put(null); return [200, 1]; }
      if (!ids.length) return [400, { code: "22023", message: "no customers selected", details: null, hint: this.fn === "new" ? "only_these_customers" : null }];
      this.overrides = this.overrides.filter((o) => o.product_id !== product_id || o.user_id === null || (this.fn === "new" && !ids.includes(o.user_id)));
      ids.forEach(put);
      return [200, ids.length];
    }
    if (path === "profiles") return q.get("role") ? [200, this.customers] : null;
    if (path === "price_overrides") {
      const hit = where(this.overrides, q), rows = [body].flat() as unknown as typeof this.overrides;
      if (method === "PATCH") { hit.forEach((o) => Object.assign(o, body)); return [200, hit]; }
      if (method === "DELETE") { this.overrides = this.overrides.filter((o) => !hit.includes(o)); return [200, hit]; }
      if (method === "GET") return [200, page(hit, q)];
      if (rows.some((n) => this.overrides.some((o) => o.product_id === n.product_id && o.user_id === n.user_id))) return [409, { code: "23505", message: "duplicate key value violates unique constraint" }];
      this.overrides.push(...rows.map((o) => ({ ...o, id: `o${++this.n}` })));
      return [201, null];
    }
    if (path === "collections") {
      const hit = where(this.collections, q);
      if (method === "PATCH") { hit.forEach((c) => Object.assign(c, body)); return [204, null]; }
      return [200, page(hit, q).map((c) => ({ ...c, collection_products: [{ count: this.members.filter((m) => m.collection_id === c.id).length }] }))];
    }
    if (path === "collection_products") {
      const hit = where(this.members, q), ids = (rows: typeof this.members) => rows.map(({ product_id }) => ({ product_id }));
      if (method === "GET") return [200, page(hit, q).map((m) => ({ ...m, products: this.products.find((p) => p.id === m.product_id) }))];
      if (method === "PATCH") { hit.forEach((m) => Object.assign(m, body)); return [200, ids(hit)]; }
      if (method === "DELETE") { this.members = this.members.filter((m) => !hit.includes(m)); return [200, ids(hit)]; }
      const back: typeof this.members = [];
      for (const r of [body].flat() as unknown as typeof this.members) {
        const old = this.members.find((m) => m.collection_id === r.collection_id && m.product_id === r.product_id);
        if (old && !q.has("on_conflict")) return [409, { code: "23505", message: "duplicate key value violates unique constraint" }];
        if (old && !("price_override" in r)) continue; // ignoreDuplicates
        if (old) Object.assign(old, r);
        else this.members.push(Object.assign({ price_override: null, added_at: new Date().toISOString() }, r));
        back.push(old ?? r);
      }
      return [201, ids(back)];
    }
    if (path === "products") {
      const hit = where(this.products, q);
      if (method === "PATCH") { hit.forEach((p) => Object.assign(p, body)); return [200, hit.map(({ id }) => ({ id }))]; }
      return [200, page(hit, q), hit.length];
    }
    return null;
  }
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType: _webkit, ...IPHONE_13 } = devices["iPhone 13"];
const IGNORED = [/favicon/i, /manifest/i, /font/i, /Failed to load resource/i];

async function open(browser: Browser, baseURL: string | undefined, url: string, db = new Db()) {
  const context = await browser.newContext({ ...IPHONE_13, locale: "he-IL", baseURL, permissions: ["clipboard-read", "clipboard-write"] });
  await mockSupabase(context, { rocket: true, shop: newShop({ profile: { ...PROFILE, role: "manager", full_name: "מנהלת בדיקה" }, staff: { ...staffAccessFor("owner") } }) });
  await seedSession(context, {});
  await context.route(/\/rest\/v1\//, async (r) => {
    const req = r.request(), u = new URL(req.url()), method = req.method();
    const call = { method, path: u.pathname.split("/rest/v1/")[1], q: u.searchParams, body: ["POST", "PATCH"].includes(method) ? req.postDataJSON() ?? {} : {} };
    const fails = db.fails(call), answer = fails ? null : db.answer(call);
    if (!answer && !fails) return r.fallback();
    db.calls.push(call);
    await db.late(call);
    const [status, body, total] = answer ?? [400, { code: "XX000", message: "canceling statement due to statement timeout" }];
    const headers = { "access-control-allow-origin": "*", "access-control-expose-headers": "content-range", ...(total === undefined ? {} : { "content-range": `0-${total}/${total}` }) };
    return r.fulfill(status === 204 || method === "HEAD" ? { status, headers } : { status, headers, json: body }).catch(() => undefined);
  });
  const p = await context.newPage();
  const errors: string[] = [], dialogs = { answer: true, seen: [] as string[] };
  p.on("console", (m) => { if (m.type() === "error" && !IGNORED.some((re) => re.test(m.text()))) errors.push(m.text()); });
  p.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  p.on("dialog", (d) => { dialogs.seen.push(`${d.type()}: ${d.message()}`); void (dialogs.answer ? d.accept() : d.dismiss()); });
  await p.goto("admin/hidden/"); // so that there is something to go back to
  await p.goto(url);
  return { p, db, dialogs, done: async () => { expect(errors).toEqual([]); await context.close(); } };
}
const btn = (p: Page | Locator, name: string | RegExp) => p.getByRole("button", { name, exact: typeof name === "string" });
/** After the screen moved by itself, a tap counts only 400 ms later (quotes/components/tapGuard.ts). Nobody's finger is faster. */
const tap = async (l: Locator) => { await l.page().waitForTimeout(480); await l.click(); };
const card = (p: Page, name: string) => p.locator(".kt-card").filter({ hasText: name });
const search = (p: Page) => p.locator("#main-content input[type=search], #main-content input[aria-label^=חיפוש]").first();
const top = (l: Locator) => l.evaluate((e) => e.getBoundingClientRect().top);
/** Between the search above and the bar below. */
const middle = (l: Locator) => l.evaluate((e) => e.scrollIntoView({ block: "center", behavior: "instant" }));

// ================================================== price lists for customers

test.describe("price lists for customers", () => {
  const bar = (p: Page) => p.getByRole("region", { name: "הקטלוג שנערך כרגע" });
  const fields = (p: Page) => p.locator("input[data-price-field]");
  const openList = async (p: Page, id: string) => { await tap(p.locator(`#col-toggle-${id}`)); await expect(p.locator(`#col-toggle-${id}`)).toHaveAttribute("aria-expanded", "true"); await expect(btn(bar(p), "₪ שינוי מחירים")).toBeVisible(); };
  const toPrices = async (p: Page) => { await tap(btn(bar(p), "₪ שינוי מחירים")); await expect(fields(p).first()).toBeVisible(); };

  test("prices typed for one customer never come along into the list of another", async ({ browser, baseURL }) => {
    const { p, db, dialogs, done } = await open(browser, baseURL, "admin/collections/");
    await openList(p, "A");
    await toPrices(p);
    await fields(p).nth(1).fill("28");
    await fields(p).nth(2).fill("19");
    dialogs.answer = false;
    await tap(p.locator("#col-toggle-B"));
    await expect.poll(() => dialogs.seen).toEqual(["confirm: יש 2 שינויי מחיר שלא נשמרו — לצאת בלי לשמור?"]);
    await expect(fields(p).nth(1)).toHaveValue("28");
    await expect(bar(p)).toContainText("רשימה לצעצועי הצפון");
    dialogs.answer = true;
    await openList(p, "B");
    await expect(bar(p)).toContainText("מבצע חנוכה");
    await toPrices(p);
    await expect(fields(p)).toHaveCount(2);
    for (const f of await fields(p).all()) await expect(f).toHaveValue("");
    expect(db.writes()).toEqual([]);
    await fields(p).nth(0).fill("27");
    await tap(btn(bar(p), "שמירת מחיר אחד"));
    await expect(bar(p)).toContainText("מחיר אחד נשמר בקטלוג.");
    expect([db.list("A"), db.list("B")]).toEqual([{ [GUN.id]: null, [SCOOTER.id]: null, [DOLL.id]: null }, { [SCOOTER.id]: 27, [DOLL.id]: null }]);
    await done();
  });

  test("a slow answer about one list does not put its products into the next one", async ({ browser, baseURL }) => {
    const { p, db, done } = await open(browser, baseURL, "admin/collections/");
    await openList(p, "A");
    const d = door();
    db.late = (c) => (c.method === "POST" && c.path === "collection_products" ? d.shut : undefined);
    await btn(card(p, BALL.name), "+ הוספה לקטלוג").click();
    await openList(p, "B");
    await expect(bar(p)).toContainText("2 מוצרים בקטלוג");
    d.open();
    await p.waitForTimeout(500);
    await expect(bar(p)).toContainText("2 מוצרים בקטלוג");
    await toPrices(p);
    await expect(fields(p)).toHaveCount(2);
    expect(Object.keys(db.list("A"))).toHaveLength(4);
    await done();
  });

  test("typed prices are asked about at every way out, and the back button leaves the prices before the page", async ({ browser, baseURL }) => {
    const { p, db, dialogs, done } = await open(browser, baseURL, "admin/collections/");
    await openList(p, "A");
    await toPrices(p);
    await p.goBack(); // nothing typed: no question
    await expect(fields(p)).toHaveCount(0);
    expect([dialogs.seen, new URL(p.url()).pathname]).toEqual([[], "/kerem-orders/admin/collections/"]);
    await toPrices(p);
    await fields(p).nth(1).fill("28");
    await expect(p.locator("[data-autoupdate=wait]")).toHaveCount(1); // the site does not load itself anew over them
    dialogs.answer = false;
    const stays = async (n: number, question: string) => {
      await expect.poll(() => dialogs.seen.length).toBe(n);
      expect(dialogs.seen[n - 1]).toContain(question);
      await expect(fields(p).nth(1)).toHaveValue("28");
    };
    await p.locator("#main-content").getByRole("link", { name: "ניהול", exact: true }).click();
    await stays(1, "confirm: יש שינוי מחיר אחד שלא נשמר");
    await p.goBack().catch(() => undefined);
    await stays(2, "confirm: יש שינוי מחיר אחד שלא נשמר");
    await p.goBack().catch(() => undefined); // and once more
    await stays(3, "confirm: יש שינוי מחיר אחד שלא נשמר");
    await p.close({ runBeforeUnload: true });
    await stays(4, "beforeunload:");
    dialogs.answer = true;
    await p.goBack();
    await expect(fields(p)).toHaveCount(0);
    await expect(p).toHaveURL(/\/admin\/collections\/$/);
    await p.goBack();
    await expect(p).toHaveURL(/\/admin\/hidden\/$/);
    expect(db.writes()).toEqual([]);
    await done();
  });

  test("the rule works on what its field shows, also after another list with other categories", async ({ browser, baseURL }) => {
    const { p, done } = await open(browser, baseURL, "admin/collections/");
    const scope = p.getByLabel("על אילו מוצרים");
    await openList(p, "A");
    await toPrices(p);
    await scope.selectOption("רובים");
    await tap(btn(bar(p), /חזרה לבחירת מוצרים/));
    await openList(p, "B");
    await toPrices(p);
    await expect(scope).toHaveValue("all");
    await p.getByLabel("ערך הכלל").fill("10");
    await btn(p, "מילוי כל השדות לפי הכלל").click();
    await expect(fields(p).nth(0)).toHaveValue("27");
    await expect(fields(p).nth(1)).toHaveValue("18");
    await done();
  });

  test("a price with one digit missing is asked about, and the question fits a phone", async ({ browser, baseURL }) => {
    const { p, db, dialogs, done } = await open(browser, baseURL, "admin/collections/");
    db.members.push(...db.products.slice(10, 40).map((x, i) => ({ collection_id: "A", product_id: x.id, sort_order: 10 + i, price_override: null, added_at: "2026-11-01T00:00:00Z" })));
    await openList(p, "A");
    dialogs.answer = false;
    await tap(btn(card(p, DOLL.name), "₪ שינוי מחיר"));
    await p.keyboard.type("2"); // of 20
    await p.keyboard.press("Enter");
    await expect.poll(() => dialogs.seen.length).toBe(1);
    expect(dialogs.seen[0]).toContain("₪2.00, הוא עשירית מהמחיר הרגיל (₪20.00) או פחות");
    await p.keyboard.press("ControlOrMeta+a");
    await p.keyboard.type("0.004"); // less than an agora is nothing, and nothing is refused
    await p.keyboard.press("Enter");
    await expect(card(p, DOLL.name).getByRole("alert")).toContainText("מחיר מותאם חייב להיות גדול מאפס.");
    await p.keyboard.press("Escape");
    await toPrices(p);
    for (let i = 3; i < 33; i++) await fields(p).nth(i).fill("1"); // of 10
    await tap(btn(bar(p), "שמירת 30 מחירים"));
    await expect.poll(() => dialogs.seen.length).toBe(2);
    expect(dialogs.seen[1].split("\n")).toHaveLength(11); // the heading, eight prices, "ועוד 22", the question
    expect(dialogs.seen[1]).toMatch(/ועוד 22\nלשמור בכל זאת\?$/);
    expect(db.writes()).toEqual([]);
    await done();
  });

  test("everything at once, and the server fails in the middle: it is said until he has read it, and the undo is beside the button", async ({ browser, baseURL }) => {
    const { p, db, dialogs, done } = await open(browser, baseURL, "admin/collections/");
    await openList(p, "A");
    let n = 0;
    db.fails = (c) => c.method === "POST" && c.path === "collection_products" && ++n === 2;
    await btn(p, "הוספת כל המוצרים המוצגים לקטלוג").click();
    const said = p.getByText(`נוספו 100 מתוך ${ALL - 3} ואז ההוספה נכשלה.`, { exact: false });
    await expect(said).toBeVisible();
    await expect(bar(p)).toContainText("103 מוצרים בקטלוג"); // the lists were read again
    await p.waitForTimeout(300);
    await expect(said).toBeVisible();
    await expect(said).toBeInViewport();
    await expect(p.locator("[data-autoupdate=wait]")).toHaveCount(1); // nor does a new version of the site load itself over it
    const undo = btn(p, "↩ ביטול — הסרת 100 המוצרים שנוספו עכשיו");
    await middle(btn(p, "הוספת כל המוצרים המוצגים לקטלוג"));
    await expect(undo).toBeInViewport();
    await undo.click();
    await expect(bar(p)).toContainText("הוסרו 100 מוצרים");
    expect(Object.keys(db.list("A"))).toEqual([GUN.id, SCOOTER.id, DOLL.id]);
    expect(dialogs.seen).toHaveLength(2);
    await done();
  });

  test("everything at once goes on to the end, also when he goes on to another page", async ({ browser, baseURL }) => {
    const { p, db, done } = await open(browser, baseURL, "admin/collections/");
    await openList(p, "A");
    const d = door();
    db.late = (c) => (c.method === "POST" && c.path === "collection_products" ? d.shut : undefined);
    await btn(p, "הוספת כל המוצרים המוצגים לקטלוג").click();
    await expect.poll(() => Object.keys(db.list("A")).length).toBe(103); // the first hundred
    await p.locator("#main-content").getByRole("link", { name: "ניהול", exact: true }).click();
    await expect(p).toHaveURL(/\/admin\/\?tab=products$/);
    d.open();
    await expect.poll(() => Object.keys(db.list("A")).length).toBe(ALL);
    await done();
  });

  test("the second half of a double tap does not remove what the first one added; a product with a price of its own is asked about", async ({ browser, baseURL }) => {
    const { p, db, dialogs, done } = await open(browser, baseURL, "admin/collections/");
    await openList(p, "A");
    const it = card(p, BALL.name), d = door();
    db.late = (c) => (c.method === "POST" && c.path === "collection_products" ? d.shut : undefined);
    // It comes at the very moment "הסרה" is under the finger.
    await it.evaluate((c) => {
      const o = new MutationObserver(() => { const b = c.querySelector('[aria-label^="הסרת "]'); if (b) { o.disconnect(); b.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); } });
      o.observe(c, { childList: true, subtree: true });
    });
    await btn(it, "+ הוספה לקטלוג").click();
    await expect.soft(btn(it, "מוסיף…")).toBeDisabled();
    d.open();
    await expect(btn(it, /^הסרת /)).toBeVisible();
    await p.waitForTimeout(500);
    expect(Object.keys(db.list("A"))).toContain(BALL.id);
    // Now he means it. A price that was agreed with the customer is asked about first.
    await tap(btn(it, "₪ שינוי מחיר"));
    await p.keyboard.type("5.5");
    await p.keyboard.press("Enter");
    await expect(it).toContainText("₪5.50 · מחיר מותאם");
    dialogs.answer = false;
    await tap(btn(it, /^הסרת /));
    expect(dialogs.seen).toEqual([`confirm: בקטלוג הזה נקבע ל״${BALL.name}״ מחיר ₪5.50, והוא יימחק יחד עם המוצר. להסיר?`]);
    expect(db.list("A")[BALL.id]).toBe(5.5);
    dialogs.answer = true;
    await tap(btn(it, /^הסרת /));
    await expect(bar(p)).toContainText(`״${BALL.name}״ הוסר מהקטלוג.`);
    expect(Object.keys(db.list("A"))).not.toContain(BALL.id);
    await done();
  });

  test("on the phone the price field stays inside its card, and a long name inside the screen", async ({ browser, baseURL }) => {
    const db = new Db();
    db.members[0].product_id = LONG.id;
    const { p, done } = await open(browser, baseURL, "admin/collections/", db);
    await p.setViewportSize({ width: 360, height: 740 }); // what most phones have
    await openList(p, "A");
    expect((await bar(p).boundingBox())!.height).toBeLessThan(140); // two lines of buttons: a third one takes 57 px from the products
    const it = card(p, LONG.name);
    await tap(btn(it, "₪ שינוי מחיר"));
    const out = (l: Locator) => l.evaluate((box) => { const k = box.getBoundingClientRect(); return [...box.querySelectorAll("input, button, span")].filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && (b.left < k.left - 1 || b.right > k.right + 1); }).map((e) => e.outerHTML.slice(0, 80)); });
    expect(await out(it)).toEqual([]);
    await p.keyboard.type("abc");
    await p.keyboard.press("Enter");
    await expect(it.getByRole("alert")).toContainText("מחיר לא תקין"); // beside the field: the keyboard covers the rest
    expect(await out(it)).toEqual([]);
    await toPrices(p);
    expect(await out(p.locator("#col-A"))).toEqual([]);
    expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await done();
  });

  test("from deep in the shop the prices open at their beginning, and the shop again at its own", async ({ browser, baseURL }) => {
    const { p, dialogs, done } = await open(browser, baseURL, "admin/collections/");
    await openList(p, "A");
    for (let i = 1; i < 5; i++) { await expect.poll(() => p.locator(".kt-card").count()).toBeGreaterThanOrEqual(i * 24); await p.locator(".kt-card").last().scrollIntoViewIfNeeded(); }
    await toPrices(p);
    await expect(p.getByLabel("על אילו מוצרים")).toBeInViewport();
    await expect.poll(() => top(p.locator("#col-editor-A"))).toBeGreaterThan(60);
    // Back, and "no, I stay": the browser goes to where the page stood before the prices, to the bottom of the site. He does not.
    await middle(fields(p).nth(1));
    await fields(p).nth(1).fill("28");
    dialogs.answer = false;
    await p.goBack().catch(() => undefined);
    await expect.poll(() => dialogs.seen.length).toBe(1);
    await expect(fields(p).nth(1)).toBeInViewport();
    await fields(p).nth(1).fill("");
    await tap(btn(bar(p), "→ חזרה לבחירת מוצרים"));
    await expect(p.getByText("בקטלוג (3)")).toBeInViewport();
    await done();
  });

  test("a number typed over one that is being saved is the next change, and is not lost", async ({ browser, baseURL }) => {
    const { p, db, done } = await open(browser, baseURL, "admin/collections/");
    await openList(p, "A");
    await toPrices(p);
    const save = btn(bar(p), /^שמירת/), d = door();
    db.late = (c) => (c.method === "POST" && c.path === "collection_products" ? d.shut : undefined);
    await fields(p).nth(2).fill("18");
    await tap(save);
    await expect.poll(() => db.list("A")[DOLL.id]).toBe(18);
    await fields(p).nth(2).fill("17");
    d.open();
    await expect(btn(bar(p), "שומר…")).toHaveCount(0);
    await expect(fields(p).nth(2)).toHaveValue("17");
    await tap(save);
    await expect.poll(() => db.list("A")[DOLL.id]).toBe(17);
    await done();
  });

  test("an answer that comes when he is somewhere else says what it is about", async ({ browser, baseURL }) => {
    const { p, db, done } = await open(browser, baseURL, "admin/collections/");
    const isSave = (c: Call) => c.method === "PATCH" && c.path === "collection_products";
    const price = (name: string) => p.getByLabel(`שינוי מחיר ל${name} בקטלוג`);
    await openList(p, "A");
    await btn(p, "הצגת הרשימה").click();
    let d = door();
    db.late = (c) => (isSave(c) ? d.shut : undefined);
    db.fails = isSave;
    await price(SCOOTER.name).click();
    await p.keyboard.type("28");
    await p.keyboard.press("Enter");
    await price(DOLL.name).click();
    d.open(); // the price of the scooter is refused, and he is in the field of the doll
    await expect(bar(p).getByRole("alert")).toContainText(`״${SCOOTER.name}״: שמירת המחיר נכשלה`);
    await expect(p.getByLabel(`מחיר מותאם ל${DOLL.name}`)).toHaveAttribute("aria-invalid", "false");
    db.fails = () => false;
    d = door();
    await p.keyboard.type("19");
    await p.keyboard.press("Enter");
    await openList(p, "B");
    d.open(); // the price of the doll is saved in A, and he is in B
    await expect(bar(p).getByRole("status")).toContainText(`נקבע מחיר ₪19.00 ל״${DOLL.name}״ בקטלוג ״רשימה לצעצועי הצפון״ בלבד.`);
    expect([db.list("A")[DOLL.id], db.list("B")[DOLL.id]]).toEqual([19, null]);
    await done();
  });

  test("the last reading of the list decides whether it is whole: before that there is no Excel and no rule", async ({ browser, baseURL }) => {
    const { p, db, done } = await open(browser, baseURL, "admin/collections/");
    db.overrides.push({ id: "all", product_id: LONG.id, user_id: null, price: 25 }); // everybody pays 25 and not 30
    await openList(p, "A");
    let reads = 0, d = door();
    const isRead = (c: Call) => c.method === "GET" && c.path === "collection_products";
    const excel = btn(bar(p), /ייצוא לאקסל/), alarm = p.getByText("הרשימה לא התעדכנה, ואולי חסרים בה מחירים.");
    const add = async (name: string) => { await btn(card(p, name), "+ הוספה לקטלוג").click(); await expect(btn(card(p, name), /^הסרת /)).toBeVisible(); };
    db.fails = (c) => isRead(c) && ++reads === 1;
    db.late = (c) => (isRead(c) && reads === 1 ? d.shut : undefined);
    await add(BALL.name);
    await add("צעצוע 001");
    await expect(excel).toBeEnabled();
    d.open(); // an older reading fails when the newer one is there: no alarm
    await p.waitForTimeout(400);
    await expect.soft(alarm).toHaveCount(0);
    await expect.soft(excel).toBeEnabled();
    // The other way round: the older one comes when the newer one has failed. It does not know the price of what was added last.
    reads = 0;
    d = door();
    db.fails = (c) => isRead(c) && ++reads === 2;
    await add("צעצוע 002");
    await add(LONG.name);
    await expect(alarm).toBeVisible();
    d.open();
    await p.waitForTimeout(400);
    await expect.soft(alarm).toBeVisible();
    await expect.soft(excel).toBeDisabled();
    await toPrices(p);
    await expect.soft(alarm).toBeVisible(); // here he looks at the prices
    const value = p.getByLabel("ערך הכלל"), fill = btn(p, "מילוי כל השדות לפי הכלל");
    await value.fill("10");
    await value.press("Enter");
    await expect.soft(fields(p).first()).toHaveValue(""); // not 27, a tenth less than 30
    db.fails = () => false;
    await btn(p, "נסו שוב").click();
    await expect(alarm).toHaveCount(0);
    await fill.click();
    await expect(fields(p).first()).toHaveValue("22.5");
    await done();
  });

  test("on a small phone the field that stopped the saving is not behind the bar", async ({ browser, baseURL }) => {
    const db = new Db();
    db.members[0].product_id = LONG.id; // its name makes four lines of the answer
    const { p, done } = await open(browser, baseURL, "admin/collections/", db);
    await p.setViewportSize({ width: 320, height: 640 });
    await openList(p, "A");
    await toPrices(p);
    await fields(p).nth(0).fill("x");
    await tap(btn(bar(p), "שמירת מחיר אחד"));
    await expect(bar(p).getByRole("alert")).toContainText("לא נשמר אף מחיר");
    await expect.poll(() => fields(p).nth(0).evaluate((e) => { const b = e.getBoundingClientRect(); return document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === e; })).toBe(true);
    await done();
  });

  test("what came of the saving stands in the bar he pressed, and only the newest answer", async ({ browser, baseURL }) => {
    const { p, db, done } = await open(browser, baseURL, "admin/collections/");
    await openList(p, "A");
    await toPrices(p);
    await fields(p).nth(1).fill("x");
    await fields(p).nth(2).fill("18");
    await tap(btn(bar(p), "שמירת 2 מחירים"));
    await expect(bar(p).getByRole("alert")).toContainText("לא נשמר אף מחיר");
    await expect(bar(p).getByRole("alert")).toBeInViewport();
    await expect(fields(p).nth(1)).toHaveAttribute("aria-invalid", "true");
    expect(db.writes()).toEqual([]);
    await fields(p).nth(1).fill("");
    db.fails = (c) => c.method === "POST" && c.path === "collection_products";
    await tap(btn(bar(p), "שמירת מחיר אחד"));
    await expect(bar(p).getByRole("alert")).toContainText(`המחיר לא נשמר: ${DOLL.name}. המחירים הקודמים נשארו, והשדות עדיין מלאים כדי לשמור שוב.`);
    db.fails = () => false;
    await tap(btn(bar(p), "שמירת מחיר אחד"));
    await expect(bar(p).getByRole("status")).toContainText("מחיר אחד נשמר בקטלוג.");
    await expect(bar(p).getByRole("alert")).toHaveCount(0);
    expect(db.list("A")[DOLL.id]).toBe(18);
    await done();
  });

  test("what the customer will not see is said: a link that is off, products that are gone, and \"could not be read\" is not \"empty\"", async ({ browser, baseURL }) => {
    const db = new Db();
    db.collections[1].is_active = false;
    db.products[3].is_active = false; // the doll
    const { p, done } = await open(browser, baseURL, "admin/collections/", db);
    await btn(p.locator("#col-B"), "📋 העתקת קישור").click();
    await expect(p.getByRole("alert").filter({ hasText: "אבל הוא כבוי: הלקוח לא יראה כלום" })).toBeInViewport();
    expect(await p.evaluate(() => navigator.clipboard.readText())).toMatch(/\/kerem-orders\/collection\/\?k=slugB$/);
    await openList(p, "A");
    await expect(bar(p)).toContainText("3 מוצרים בקטלוג · אחד לא מופיע ללקוח");
    db.fails = (c) => c.path === "collection_products" && c.method === "GET";
    await tap(p.locator("#col-toggle-B"));
    await expect(p.getByText("רשימת המוצרים לא נטענה.")).toBeVisible();
    await expect(p.getByText("אין עדיין מוצרים")).toHaveCount(0);
    await expect(btn(p, "+ הוספה לקטלוג").first()).toBeDisabled(); // nobody knows what is in it
    db.fails = () => false;
    await btn(p, "נסו שוב").click();
    await expect(bar(p)).toContainText("2 מוצרים בקטלוג");
    await done();
  });

  test("the Excel of a list without prices has them, and that is said before the file goes on to the chain", async ({ browser, baseURL }) => {
    const db = new Db();
    db.collections[0].show_prices = false;
    db.products[3].is_active = false; // the doll
    const { p, done } = await open(browser, baseURL, "admin/collections/", db);
    await openList(p, "A");
    const file = p.waitForEvent("download");
    await tap(btn(bar(p), /ייצוא לאקסל/));
    expect((await file).suggestedFilename()).toMatch(/^(קטלוג-רשימה לצעצועי הצפון\.xlsx|download)$/); // this Chromium drops a Hebrew name
    await expect(bar(p)).toContainText("ירד — 2 מוצרים");
    await expect(bar(p)).toContainText("מוצר אחד לא נכלל כי הוא לא מופיע ללקוח. שימו לב: בקובץ יש מחירים, למרות שהקישור מוגדר בלי מחירים.");
    await done();
  });

  test("another discount is in force when its button was pressed, and the field shows what is in force", async ({ browser, baseURL }) => {
    const { p, db, done } = await open(browser, baseURL, "admin/collections/");
    const a = p.locator("#col-A"), field = p.getByLabel("אחוז הנחה מותאם לקטלוג רשימה לצעצועי הצפון"), now = () => db.collections[0].discount_percent;
    await field.fill("15");
    await tap(btn(a, "20%"));
    await expect.poll(now).toBe(20);
    await expect(field).toHaveValue("20"); // not 15, which is in force nowhere
    await field.fill("15");
    await btn(a, "החלה").click();
    await expect.poll(now).toBe(15);
    await expect(btn(a, "החלה")).toBeDisabled();
    await field.fill("-15");
    await field.press("Enter");
    await expect(p.getByRole("alert").filter({ hasText: "אחוז ההנחה חייב להיות בין 0 ל־99.99." })).toBeInViewport();
    expect(now()).toBe(15);
    await done();
  });
});

// ==================================================================== prices

test.describe("prices", () => {
  const dialog = (p: Page) => p.getByRole("dialog");
  const edit = async (p: Page, name: string) => { await btn(card(p, name), "שינוי מחיר").click(); await expect(dialog(p)).toBeVisible(); };
  const price = (p: Page) => dialog(p).getByLabel("מחיר חדש (₪)");
  const set = (db: Db, user_id: string | null, amount: number) => { db.overrides.push({ id: `first-${user_id}`, product_id: LONG.id, user_id, price: amount }); };

  for (const fn of ["today", "new"] as const) {
    test(`a price for one customer leaves the prices of all others alone (the function of ${fn})`, async ({ browser, baseURL }) => {
      const db = new Db();
      db.fn = fn;
      set(db, null, 29);
      set(db, "north", 24);
      const { p, done } = await open(browser, baseURL, "admin/prices/", db);
      await edit(p, LONG.name);
      await dialog(p).getByText("על לקוחות מסוימים").click();
      await expect.soft(dialog(p).getByRole("checkbox", { checked: true }), "whoever is ticked gets the new price").toHaveCount(0);
      await dialog(p).getByLabel(/צעצועי הצפון/).uncheck();
      await dialog(p).getByLabel(/עולם הילד/).check();
      await price(p).fill("20");
      await btn(dialog(p), "שמירת המחיר").click();
      await expect(dialog(p)).toHaveCount(0);
      expect(db.prices(LONG.id)).toEqual({ "": 29, north: 24, world: 20 });
      await expect(p.getByRole("status").filter({ hasText: "₪20.00 ללקוח עולם הילד." })).toBeInViewport();
      // Two at once: one who has a price, and one who has none.
      await edit(p, LONG.name);
      await dialog(p).getByText("על לקוחות מסוימים").click();
      await expect(dialog(p).getByRole("checkbox").first()).toHaveAccessibleName(/צעצועי הצפון · היום ₪24\.00/); // who has a price of his own stands first
      for (const name of [/צעצועי הצפון/, /חנות חדשה/]) await dialog(p).getByLabel(name).check();
      await price(p).pressSequentially("22,50"); // a comma is a point, not a hundred times as much
      await expect(price(p)).toHaveValue("22.50");
      await btn(dialog(p), "שמירת המחיר").click();
      await expect(dialog(p)).toHaveCount(0);
      expect(db.prices(LONG.id)).toEqual({ "": 29, north: 22.5, world: 20, new: 22.5 });
      expect(db.writes().filter((c) => c.method === "DELETE")).toEqual([]);
      await expect(card(p, LONG.name)).toContainText("מחיר מיוחד ל־3 לקוחות");
      await done();
    });
  }

  test("on a small phone, and below the prices that are set, there are customers to choose from", async ({ browser, baseURL }) => {
    const db = new Db();
    set(db, null, 29);
    set(db, "north", 24);
    set(db, "world", 20);
    const { p, done } = await open(browser, baseURL, "admin/prices/", db);
    await p.setViewportSize({ width: 320, height: 640 });
    await edit(p, LONG.name);
    await dialog(p).getByText("על לקוחות מסוימים").click();
    const three = dialog(p).getByRole("checkbox").first().locator("xpath=ancestor::div[1]");
    expect((await three.boundingBox())!.height).toBeGreaterThan(3 * 44); // the dialog scrolls, not a slit in it
    await dialog(p).getByLabel(/חנות חדשה/).check();
    await price(p).fill("22");
    await btn(dialog(p), "שמירת המחיר").click();
    await expect.poll(() => db.prices(LONG.id)).toEqual({ "": 29, north: 24, world: 20, new: 22 });
    await done();
  });

  test("the price of everybody is deleted after a question, and a refusal is said in the dialog", async ({ browser, baseURL }) => {
    const db = new Db();
    set(db, null, 25);
    set(db, "north", 24);
    const { p, dialogs, done } = await open(browser, baseURL, "admin/prices/", db);
    await edit(p, LONG.name);
    const del = btn(dialog(p), "מחיקת המחיר");
    await expect(del).toHaveCount(2);
    dialogs.answer = false;
    await del.first().click();
    expect(dialogs.seen).toEqual(["confirm: למחוק את המחיר ₪25.00 שנקבע לכל הלקוחות?"]);
    expect(db.writes()).toEqual([]);
    dialogs.answer = true;
    db.fails = (c) => c.method === "DELETE";
    await del.first().click();
    await expect(dialog(p).getByRole("alert")).toHaveText("המחיר לא נמחק. בדקו את החיבור ונסו שוב.");
    db.fails = () => false;
    await del.nth(1).click();
    // Not "back to the price of Rivhit": there is one for everybody.
    await expect(p.getByText("המחיר של צעצועי הצפון נמחק. עכשיו חל עליו המחיר לכל הלקוחות, ₪25.00.", { exact: false })).toBeInViewport();
    expect(db.prices(LONG.id)).toEqual({ "": 25 });
    await done();
  });

  test("a digit too few for everybody is asked about, and what was said about another number goes away", async ({ browser, baseURL }) => {
    const { p, db, dialogs, done } = await open(browser, baseURL, "admin/prices/");
    await edit(p, GUN.name.replace(/ +/g, " "));
    await price(p).fill("0");
    await btn(dialog(p), "שמירת המחיר").click();
    await expect(dialog(p).getByRole("alert")).toContainText("מחיר 0 יהפוך את המוצר לחינם");
    await price(p).fill("1.2"); // of 12
    await expect.soft(dialog(p).getByRole("alert")).toHaveCount(0);
    await expect.soft(dialog(p)).toContainText("⚠ המחיר הוא עשירית מהמחיר ברווחית (₪12.00) או פחות.");
    dialogs.answer = false;
    await btn(dialog(p), "שמירת המחיר").click();
    expect(dialogs.seen).toEqual(["confirm: ₪1.20 הוא עשירית מהמחיר ברווחית (₪12.00) או פחות. לשמור את המחיר בכל זאת?"]);
    expect(db.writes()).toEqual([]);
    await price(p).fill("11");
    await price(p).press("Enter"); // the key that puts the keyboard of the phone away: it goes on to "for whom", and saves nothing for everybody
    await expect(dialog(p).getByLabel("על כל הלקוחות")).toBeFocused();
    expect(db.writes()).toEqual([]);
    await btn(dialog(p), "שמירת המחיר").click();
    await expect.poll(() => db.prices(GUN.id)).toEqual({ "": 11 });
    await done();
  });

  test("an answer that comes after he went on to another product closes nothing, and a failure is still said", async ({ browser, baseURL }) => {
    const { p, db, done } = await open(browser, baseURL, "admin/prices/");
    let d = door();
    const isSave = (c: Call) => c.path === "rpc/set_price_override";
    db.late = (c) => (isSave(c) ? d.shut : undefined);
    const slow = async (name: string) => { await edit(p, name); await price(p).fill("9"); await btn(dialog(p), "שמירת המחיר").click(); await btn(dialog(p), "סגירה").click(); await edit(p, LONG.name); await price(p).fill("28"); };
    await slow(DOLL.name);
    d.open();
    await expect(p.getByText(`${DOLL.name}: ₪9.00 לכל הלקוחות.`)).toBeVisible();
    await expect(price(p)).toHaveValue("28");
    await btn(dialog(p), "סגירה").click();
    d = door();
    db.fails = isSave;
    await slow("צעצוע 001");
    d.open();
    await expect(p.getByRole("alert").filter({ hasText: "צעצוע 001: השמירה נכשלה" })).toBeVisible();
    await expect(price(p)).toHaveValue("28");
    expect(db.overrides.map((o) => [o.product_id, o.price])).toEqual([[DOLL.id, 9]]);
    await done();
  });

  test("special prices and customers that could not be read are not \"none\"", async ({ browser, baseURL }) => {
    const db = new Db();
    set(db, "north", 24);
    db.fails = (c) => c.path === "price_overrides" || (c.path === "profiles" && c.q.has("role"));
    const { p, done } = await open(browser, baseURL, "admin/prices/", db);
    await expect(p.getByRole("alert").filter({ hasText: "המחירים המיוחדים לא נטענו" })).toBeVisible();
    await edit(p, LONG.name);
    await dialog(p).getByText("על לקוחות מסוימים").click();
    await expect(dialog(p)).toContainText("רשימת הלקוחות לא נטענה.");
    await expect(dialog(p)).not.toContainText("אין עדיין לקוחות");
    db.fails = () => false;
    await btn(dialog(p), "נסו שוב").click();
    await expect(dialog(p).getByRole("checkbox")).toHaveCount(3);
    await btn(dialog(p), "סגירה").click();
    await btn(p, "נסו שוב").click();
    await expect(card(p, LONG.name)).toContainText("מחיר מיוחד ללקוח אחד");
    await done();
  });

  test("products and categories that did not come are both asked for again by \"try again\"", async ({ browser, baseURL }) => {
    const db = new Db();
    db.fails = (c) => c.path === "products" || c.path === "rpc/catalog_categories";
    const { p, done } = await open(browser, baseURL, "admin/prices/", db);
    await expect(p.getByText("הטעינה נכשלה.")).toBeVisible();
    db.fails = () => false;
    await btn(p, "נסו שוב").click();
    await expect(card(p, LONG.name)).toBeVisible();
    await expect(btn(p, /^כדורים \(/)).toBeVisible();
    expect(db.calls.filter((c) => c.path === "rpc/catalog_categories")).toHaveLength(2);
    await done();
  });
});

// ==================================================================== search

test.describe("search", () => {
  for (const url of ["admin/prices/", "admin/collections/", "admin/hidden/", "admin/finished/", "admin/fix-images/", "admin/images-review/"]) {
    test(`${url}: a product is found by its name as the screen shows it, and by words that are not side by side`, async ({ browser, baseURL }) => {
      const { p, db, done } = await open(browser, baseURL, url);
      if (url.includes("collections")) await p.locator("#col-toggle-A").click();
      // Among the cards of the shop: the list of the customer has the name as well.
      const shown = p.locator(url.includes("collections") ? ".kt-card" : "#main-content"), field = search(p);
      for (const [typed, name] of [[GUN.name.replace(/ +/g, " "), GUN.name], ["ברצלונה כדור", BALL.name], ["גל׳י", GUN.name]]) {
        db.calls = [];
        await field.fill(typed);
        // Not the first list, that may still be on its way and has the product as well.
        await expect.poll(() => db.asked().some((c) => c.q.has("or") || c.q.has("name")), { message: typed }).toBe(true);
        await expect(shown.getByText("צעצוע 001"), typed).toHaveCount(0); // the list of before is gone
        await expect(shown.getByText(name, { exact: true }), typed).toBeVisible(); // exact: "nothing was found for …" has the name in it as well
        const q = db.asked().at(-1)!.q; // one condition for every word: they are joined by AND
        expect(q.getAll("or").length + q.getAll("name").length, typed).toBe(typed.split(" ").length);
      }
      await done();
    });
  }

  test("the slow answer to the first letters does not cover the answer to the whole word, nor its number", async ({ browser, baseURL }) => {
    const { p, db, done } = await open(browser, baseURL, "admin/collections/");
    await p.locator("#col-toggle-A").click();
    const field = search(p), all = btn(p, "הוספת כל המוצרים המוצגים לקטלוג");
    await expect(all).toContainText(`כל ${ALL} המוצרים`);
    const d = door();
    db.late = (c) => (c.q.get("or")?.includes("%כד%") ? d.shut : undefined);
    await field.fill("כד");
    await expect.poll(() => db.asked().some((c) => c.q.get("or")?.includes("%כד%"))).toBe(true);
    await field.fill("כדור גומי");
    await expect(p.locator(".kt-card")).toHaveCount(1);
    d.open();
    await p.waitForTimeout(300);
    await expect(p.locator(".kt-card")).toHaveCount(1);
    await expect(all).toHaveText("+ הוספת המוצר שנמצא");
    await done();
  });

  test("a category that is pressed deep in the list starts from its first product, and asks once", async ({ browser, baseURL }) => {
    const { p, db, done } = await open(browser, baseURL, "admin/prices/");
    for (let i = 1; i < 5; i++) { await expect.poll(() => p.locator(".kt-card").count()).toBeGreaterThanOrEqual(i * 24); await p.locator(".kt-card").last().scrollIntoViewIfNeeded(); }
    await p.waitForTimeout(400);
    const before = db.asked().length;
    await btn(p, /^כדורים \(/).click();
    await expect(p.locator(".kt-card")).toHaveCount(15);
    await expect(p.locator(".kt-card").first()).toBeInViewport({ ratio: 0.3 });
    await p.waitForTimeout(300);
    expect(db.asked().slice(before).map((c) => c.q.get("offset"))).toEqual(["0"]);
    await done();
  });
});

// ==================================================================== hiding

test.describe("hiding", () => {
  test("the answer to a search stands right under the field: how many there are, also of the hidden ones, or that there is nothing", async ({ browser, baseURL }) => {
    const db = new Db();
    Object.assign(db.products[3], { hidden_manually: true, is_active: false });
    const { p, done } = await open(browser, baseURL, "admin/hidden/", db);
    const answers = async (typed: string, answer: string) => { await search(p).fill(typed); await expect(p.getByText(answer)).toBeInViewport(); };
    await answers("צעצוע", `נמצאו: ${MANY} מוצרים באתר`);
    await expect(p.getByText("מוצגים 30 הראשונים.", { exact: false })).toBeVisible();
    await answers("בובת", "נמצאו: מוצר מוסתר אחד");
    await answers("הפתעות", "נמצאו: מוצר מוסתר אחד · קבוצה אחת · קטגוריה אחת");
    await answers("אין כזה דבר", "לא נמצא כלום עבור ״אין כזה דבר״.");
    db.fails = (c) => c.path === "products";
    await answers("כדור", "החיפוש נכשל. בדקו את החיבור.");
    db.fails = () => false;
    await btn(p, "נסו שוב").click();
    await expect(p.getByText("נמצאו: 2 מוצרים באתר · קבוצה אחת · קטגוריה אחת")).toBeInViewport();
    await done();
  });

  test("a product that was hidden leaves the found list, and a refusal is red and in Hebrew", async ({ browser, baseURL }) => {
    const { p, db, done } = await open(browser, baseURL, "admin/hidden/");
    await search(p).fill("כדור גומי");
    const hide = btn(p, "הסתרה"), back = btn(p, "החזרה לאתר");
    await expect(hide).toHaveCount(1);
    db.fails = (c) => c.path === "rpc/set_product_hidden";
    await tap(hide);
    await expect.soft(p.getByRole("alert").filter({ hasText: "הפעולה נכשלה. בדקו את החיבור ונסו שוב." })).toBeInViewport();
    await expect(hide).toHaveCount(1);
    db.fails = () => false;
    await tap(hide);
    await expect.poll(() => db.products[1].is_active).toBe(false);
    await expect(hide).toHaveCount(0);
    await expect(p.getByRole("status").filter({ hasText: `״${BALL.name}״ הוסתר מהאתר.` })).toBeInViewport();
    await expect(p.getByText("נמצאו: מוצר מוסתר אחד")).toBeVisible();
    await tap(back); // found by the same words, without looking for it at the bottom
    await expect(p.getByText("נמצאו: מוצר אחד באתר")).toBeVisible();
    expect(db.products[1].is_active).toBe(true);
    await done();
  });

  test("one touch on a group while scrolling does not empty the shop", async ({ browser, baseURL }) => {
    const { p, db, dialogs, done } = await open(browser, baseURL, "admin/hidden/");
    const group = p.getByLabel(/^הפתעות — קבוצה 2/);
    await expect(group).toBeChecked();
    dialogs.answer = false;
    await tap(p.locator("label").filter({ has: group }));
    await expect.poll(() => dialogs.seen).toEqual([`confirm: להסתיר מהאתר את כל הקבוצה ״הפתעות״ (${db.products.filter((x) => x.group_id === 2).length} מוצרים)? הלקוחות יפסיקו לראות אותם מיד. אפשר להחזיר בכל רגע.`]);
    expect(db.writes()).toEqual([]);
    await expect(group).toBeChecked();
    dialogs.answer = true;
    await tap(p.locator("label").filter({ has: group }));
    await expect.poll(() => db.hiddenGroups.has(2)).toBe(true);
    await expect(group).not.toBeChecked();
    await done();
  });

  test("lists that are on their way, or did not come, are not \"nothing is hidden\"", async ({ browser, baseURL }) => {
    const db = new Db(), d = door();
    db.late = (c) => (c.path === "rpc/hidden_products" ? d.shut : undefined);
    db.fails = (c) => c.path === "rpc/hidden_products";
    const { p, done } = await open(browser, baseURL, "admin/hidden/", db);
    await expect(p.getByRole("heading", { name: /^מוצרים מוסתרים/ })).toHaveText("מוצרים מוסתרים");
    await expect(p.getByText("אין כרגע מוצרים מוסתרים.")).toHaveCount(0);
    d.open();
    await expect(p.getByText("טעינת הנתונים נכשלה.", { exact: false })).toBeVisible();
    await expect(p.getByText("אין כרגע מוצרים מוסתרים.")).toHaveCount(0);
    await expect(p.getByText("(0 מתוך 0)")).toHaveCount(0);
    db.fails = () => false;
    await btn(p, "נסו שוב").click();
    await expect(p.getByText("אין כרגע מוצרים מוסתרים.")).toBeVisible();
    await done();
  });
});

// ==================================================================== photos

test.describe("photos", () => {
  test("fix-images: no party before the photos are counted, the count stays under the header, and what is not found is explained", async ({ browser, baseURL }) => {
    const db = new Db(), d = door();
    db.products[0].orient_human_ok = true;
    db.late = (c) => (c.method === "HEAD" ? d.shut : undefined);
    const { p, done } = await open(browser, baseURL, "admin/fix-images/", db);
    await expect(p.getByText("צעצוע 001")).toBeVisible();
    await expect(p.getByText("הכול נבדק", { exact: false })).toHaveCount(0);
    d.open();
    const line = p.getByText(`נבדקו 1 מתוך ${ALL}`);
    await expect(line).toBeVisible();
    await p.mouse.move(200, 500);
    await p.evaluate(() => window.scrollTo(0, 1500));
    await expect.poll(() => line.evaluate((e) => { const b = e.getBoundingClientRect(); return document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === e; }), { message: "not behind the header" }).toBe(true);
    await search(p).fill("אקדח גל'י");
    await expect(p.getByText("כדי לחפש בכולן מורידים את הסימון ״רק מה שלא בדקתי״", { exact: false })).toBeVisible();
    await expect(p.getByText("🎉")).toHaveCount(0);
    await p.getByLabel("רק מה שלא בדקתי").uncheck();
    await expect(p.getByText(GUN.name)).toBeVisible();
    await done();
  });

  test("images-review: the next page starts at its first photo", async ({ browser, baseURL }) => {
    const { p, done } = await open(browser, baseURL, "admin/images-review/");
    const next = btn(p, /^הבא/);
    await next.scrollIntoViewIfNeeded();
    await next.click();
    await expect(p.getByText("עמוד 2 מתוך 5")).toBeAttached();
    await expect(p.locator("img[alt]").first()).toBeInViewport({ ratio: 0.3 });
    expect(await top(p.locator("img[alt]").first())).toBeGreaterThan(0);
    await expect(next).toHaveText("הבא ←"); // the way one goes in Hebrew
    await done();
  });
});
