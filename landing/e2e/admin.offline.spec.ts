import { test, expect, devices, type Browser, type Locator, type Page, type Route } from "@playwright/test";
import { staffAccessFor } from "./mockInventory";
import { mockSupabase, newShop, ORDER, PRODUCTS, PROFILE, seedSession, USER } from "./mockSupabase";

// ניהול, as the owner works with it: on a phone, with one finger, and with money in it. The fake database below follows
// the rules of the real one where a screen depends on them (what a link does to a discount, who may set one).

type Row = Record<string, unknown> & { id: string };
type Call = { name: string; body: Record<string, unknown> };

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const person = (n: number, full_name: string, business_name: string, more: Record<string, unknown> = {}): Row => ({
  ...PROFILE, id: `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`, email: `person${n}@example.com`, full_name, business_name, phone: `04-000-00${10 + n}`, role: "customer",
  discount_percent: 0, max_discount_percent: 15, vat_number: "", city: "", street: "", house_number: "", zip_code: "", delivery_notes: "", created_at: ago(n * 1440),
  rivhit_customer_id: null, rivhit_agent_id: null, agent_user_id: null, agent_source: null, ...more,
});
const order = (n: number, more: Record<string, unknown> = {}): Row => ({
  ...ORDER, id: `${String(n).padStart(8, "0")}-2222-3333-4444-555555555555`, user_id: USER.id, business_name: `עסק ${n}`, contact_name: "איש קשר", contact_phone: "0501234567", contact_email: "",
  rivhit_doc_id: null, rivhit_doc_link: null, rivhit_error: null, created_at: ago(n * 60), order_items: ORDER.order_items.map((i) => ({ ...i, id: `${n}-${i.id}`, product_sku: "6929420705910" })), ...more,
});

class Db {
  me = person(0, "אבי כרם", "", { id: USER.id, email: USER.email, role: "manager" });
  people: Row[] = [this.me];
  cards = [
    { rivhit_id: 301, name: "צעצועי הצפון", city: "חיפה", phone: "04-000-0010", email: "", agent_id: null as number | null, discount_percent: 12 },
    { rivhit_id: 302, name: "עולם הילד סניף 2", city: "עכו", phone: "04-000-0011", email: "", agent_id: 12 as number | null, discount_percent: 0 },
    { rivhit_id: 303, name: 'כל בו הגליל בע"מ', city: "", phone: "", email: "", agent_id: null as number | null, discount_percent: 15 },
  ];
  orders: Row[] = [];
  products = PRODUCTS.map((p) => ({ ...p, is_active: true }));
  runs: Record<string, unknown>[] = [{ id: "r1", status: "done", mode: "sync", what: "products", summary: { products: { synced: 12, from_rivhit: 1204 } }, error: null, created_at: ago(5), finished_at: ago(4) }];
  audit: Record<string, unknown> | null = null;
  team: Record<string, unknown>[] = [];
  express: Record<string, unknown>[] = [];
  calls: Call[] = [];
  /** An answer of its own for one table, function or rpc: [status, body], or "dead" = no network. */
  odd: Record<string, ((method: string, body: Record<string, unknown>) => [number, unknown] | "dead" | undefined) | undefined> = {};
  of = (name: string) => this.calls.filter((c) => c.name === name).map((c) => c.body);

  answer(method: string, url: URL, body: Record<string, unknown>): [number, unknown, number?] | "dead" {
    const name = url.pathname.split("/").pop()!;
    this.calls.push({ name: method === "GET" ? name : `${method} ${name}`, body: method === "GET" ? Object.fromEntries(url.searchParams) : body });
    const odd = this.odd[name]?.(method, body);
    if (odd) return odd;
    const eq = (k: string) => { const v = url.searchParams.get(k); return v?.startsWith("eq.") ? v.slice(3) : null; };
    if (url.pathname.includes("/rpc/")) {
      const one = (id: unknown) => this.people.find((p) => p.id === id)!;
      if (name === "set_customer_discount") {
        if (one(body.p_customer).role !== "customer") return [400, { code: "P0001", message: "אפשר להגדיר הנחה ללקוח בלבד" }];
        one(body.p_customer).discount_percent = body.p_percent;
        return [200, body.p_percent];
      }
      if (name === "set_customer_agent") { Object.assign(one(body.p_customer), { agent_user_id: body.p_agent, agent_source: "manager" }); return [204, null]; }
      if (name === "claim_customer") return [200, "חנות חדשה"];
      if (name === "team_list") return [200, this.team];
      if (name === "latest_sync_audit") return [200, this.audit ? [this.audit] : []];
      if (name === "quotes_pending") return [200, { corrections: [], alerts: [] }];
      return [200, []];
    }
    if (url.pathname.includes("/functions/")) {
      if (name === "rivhit-express") return [200, body.action === "admin_list" ? { rows: this.express } : { ok: true }];
      if (name === "rivhit-push") { const o = this.orders.find((x) => x.id === body.order_id)!; o.rivhit_doc_id = 7001; return [200, { ok: true, doc_id: 7001 }]; }
      return [200, { ok: true }];
    }
    if (name === "profiles") {
      let rows = this.people.filter((p) => (!eq("id") || p.id === eq("id")) && (!eq("role") || p.role === eq("role")) && (!eq("rivhit_agent_id") || String(p.rivhit_agent_id) === eq("rivhit_agent_id")));
      if (url.searchParams.has("agent_user_id")) rows = rows.filter((p) => p.agent_user_id);
      if (method === "PATCH") for (const p of rows) {
        Object.assign(p, body);
        // trg_pull_discount_on_link (supabase/discount-setup.sql): the discount of the card, in the same moment.
        const card = this.cards.find((c) => c.rivhit_id === body.rivhit_customer_id);
        if (card) p.discount_percent = card.discount_percent;
        // trg_zz_assign_agent_on_link (supabase/2026-10-agent-customers.sql): and the agent of the card.
        const agent = card?.agent_id && p.agent_source !== "manager" && this.people.find((a) => a.role === "agent" && a.rivhit_agent_id === card.agent_id);
        if (agent) Object.assign(p, { agent_user_id: agent.id, agent_source: "rivhit" });
      }
      return [200, rows];
    }
    if (name === "customers") return [200, this.cards];
    if (name === "orders") {
      const rows = this.orders.filter((o) => (!eq("id") || o.id === eq("id")) && (!eq("user_id") || o.user_id === eq("user_id")));
      if (method === "PATCH") for (const o of rows) Object.assign(o, body);
      return [200, rows];
    }
    if (name === "products") {
      // PostgREST joins several or= with AND. In ILIKE "_" is any one character, and a space is one space.
      const likes = url.searchParams.getAll("or").map((o) => new RegExp(o.match(/name\.ilike\.%(.*?)%/)![1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/_/g, "."), "i"));
      const rows = this.products.filter((p) => likes.every((l) => l.test(p.name) || l.test(p.sku)));
      if (method === "PATCH") return [200, rows.slice(0, 2).map((p) => ({ id: p.id }))];
      return [200, rows.slice(0, 50), rows.length];
    }
    if (name === "rivhit_sync_runs") return [200, this.runs];
    return [200, []];
  }
}

const HEAD = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "access-control-expose-headers": "*" };
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType: _webkit, viewport: _size, ...ANDROID } = devices["Pixel 7"];
/** The library asks for a table again three times, for 7 seconds, before it says that there is no answer. */
const GIVES_UP = { timeout: 15_000 };

async function visit(browser: Browser, baseURL: string | undefined, db: Db, { width = 393, height = 786 } = {}) {
  const context = await browser.newContext({ ...ANDROID, viewport: { width, height }, locale: "he-IL", timezoneId: "Asia/Jerusalem", baseURL });
  const staff = db.me.role === "manager" ? { ...staffAccessFor("owner") } : staffAccessFor(null);
  await mockSupabase(context, { rocket: true, shop: newShop({ profile: db.me, staff }) });
  await seedSession(context, {});
  const mine = async (r: Route) => {
    const q = r.request();
    if (q.method() === "OPTIONS") return r.fulfill({ status: 204, headers: HEAD });
    let body: Record<string, unknown> = {};
    try { body = (q.postDataJSON() ?? {}) as Record<string, unknown>; } catch { /* none */ }
    const got = db.answer(q.method(), new URL(q.url()), body);
    if (got === "dead") return r.abort("failed");
    const [status, answer, total] = got;
    // One row is asked for as an object: PostgREST answers 406 when there is none.
    const one = /pgrst\.object/.test(q.headers().accept ?? "") && Array.isArray(answer);
    if (one && answer.length !== 1) return r.fulfill({ status: 406, headers: HEAD, json: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" } });
    return r.fulfill({ status, headers: { ...HEAD, ...(total !== undefined ? { "content-range": `0-49/${total}` } : {}) }, ...(status === 204 ? {} : { json: one ? answer[0] : answer }) });
  };
  await context.route(/\/rest\/v1\/(profiles|customers|orders|products|rivhit_sync_runs|rivhit_moves)(\?|$)/, mine);
  await context.route(/\/rest\/v1\/rpc\/(set_|claim_|release_|mirror_state|team_list|latest_sync_audit|quotes_pending|quotes_access_list|catalog_groups)/, mine);
  await context.route(/\/functions\/v1\/(?!rivhit-img)/, mine);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|manifest|font|Failed to load resource/i.test(m.text())) errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  const dialogs = { answer: true, seen: [] as string[] };
  page.on("dialog", (d) => { dialogs.seen.push(d.message()); void (dialogs.answer ? d.accept() : d.dismiss()); });
  return { page, dialogs, done: async () => { expect(errors).toEqual([]); await context.close(); } };
}
const btn = (p: Page | Locator, name: string | RegExp) => p.getByRole("button", { name, exact: typeof name === "string" });
const toTab = async (p: Page, name: string) => { await p.goto("admin/"); await btn(p, name).click(); };
const overflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** Is it on the screen as it stands now, without scrolling? */
const seen = (l: Locator) => expect(l).toBeInViewport({ ratio: 0.9 });
/** What the page itself says. (Next has an alert of its own, for the name of the page.) */
const alertOf = (p: Page) => p.locator("main").getByRole("alert");
/** The box of one person, in ניהול ← לקוחות and in /admin/customers: the list is the last thing on both. */
const account = (p: Page, name: string) => p.locator("main > div").last().locator("> div").filter({ has: p.getByText(name, { exact: true }) }).first();
const FIELD = "אחוז הנחה קבועה";

// ================================================================= orders ===

test("orders: an answer to a press far down the list is on the screen, and the card says why the sending failed", async ({ browser, baseURL }) => {
  const db = new Db();
  db.orders = Array.from({ length: 6 }, (_, i) => order(i + 1));
  const x = await visit(browser, baseURL, db);
  await x.page.goto("admin/");
  const last = x.page.getByLabel("סטטוס הזמנה 00000006");
  await expect(last).toBeVisible();
  await last.scrollIntoViewIfNeeded();
  expect(await x.page.evaluate(() => scrollY)).toBeGreaterThan(1000);

  db.odd.orders = (m) => (m === "PATCH" ? [500, { message: "boom" }] : undefined);
  await last.selectOption("done");
  const alert = alertOf(x.page);
  await expect(alert).toContainText("עדכון הסטטוס נכשל, נסו שוב.");
  await seen(alert);
  await expect(last).toHaveValue("new");
  await btn(x.page, "סגירת ההודעה").click();
  await expect(alert).toHaveCount(0);

  // Rivhit refuses: in the words of a reader, and written on the card as well.
  db.odd["rivhit-push"] = (_, b) => { Object.assign(db.orders.find((o) => o.id === b.order_id)!, { rivhit_error: 'Document.New HTTP 500: {"error_code":-1,"client_message":"internal error"}', push_state: "refused" }); return [500, { error: "no Rivhit token" }]; };
  const send = btn(x.page, "שליחה עכשיו").last();
  await send.scrollIntoViewIfNeeded();
  await send.click();
  await expect(alert).toContainText("השליחה לרווחית נכשלה. נסו שוב בעוד דקה.");
  await seen(alert);
  await expect(x.page.getByText("⚠ רווחית לא קיבלה את ההזמנה.")).toBeVisible();
  await expect(btn(x.page, "שליחה עכשיו").last()).toBeEnabled();
  await expect(x.page.locator("main")).not.toContainText(/Rivhit|HTTP|error/i);

  // The sending worked and only its answer was lost: the order has its document, and nothing is said to have failed.
  db.odd["rivhit-push"] = (_, b) => { Object.assign(db.orders.find((o) => o.id === b.order_id)!, { rivhit_doc_id: 7002, rivhit_error: null }); return "dead"; };
  await btn(x.page, "שליחה עכשיו").last().click();
  await expect(x.page.getByText("✓ ברווחית — מסמך #7002")).toBeVisible();
  await expect(alert).toHaveCount(0);

  // "Yes", but no document anywhere, and nobody says that it waits: that is not a success.
  db.odd["rivhit-push"] = () => [200, { ok: true }];
  await btn(x.page, "שליחה עכשיו").last().click();
  await expect(alert).toContainText("רווחית לא אישרה את השליחה. ההזמנה שמורה, ואפשר לנסות שוב בעוד כמה דקות.");
  await x.done();
});

test("orders: a cancelled one is sent to Rivhit only after a question", async ({ browser, baseURL }) => {
  const db = new Db();
  db.orders = [order(1, { status: "cancelled" }), order(2)];
  const x = await visit(browser, baseURL, db);
  await x.page.goto("admin/");
  await expect(x.page.getByText("2 הזמנות · אחת התקבלה")).toBeVisible();
  x.dialogs.answer = false;
  await btn(x.page, "שליחה עכשיו").first().click();
  expect(x.dialogs.seen).toEqual(["ההזמנה הזאת בוטלה. לשלוח אותה לרווחית בכל זאת?"]);
  expect(db.of("POST rivhit-push")).toEqual([]);
  x.dialogs.answer = true;
  await btn(x.page, "שליחה עכשיו").first().click();
  await expect(x.page.getByText("✓ ברווחית — מסמך #7001")).toBeVisible();
  // The other one is sent at once, as always.
  await btn(x.page, "שליחה עכשיו").click();
  await expect(x.page.getByText("✓ ברווחית — מסמך #7001")).toHaveCount(2);
  expect(x.dialogs.seen).toHaveLength(2);
  await x.done();
});

test("orders: the quantity stands behind a name that ends in Latin letters, and nothing is wider than the screen", async ({ browser, baseURL }) => {
  for (const width of [393, 320]) {
    const db = new Db();
    const items = [["מוצר A02", 27], ["לגו לוחמים ענק 1/4 קרטון 72 יח", 1200]].map(([product_name, quantity], i) => ({ id: `i${i}`, product_name, quantity, unit_price: 4.5, product_sku: "6929420705910" }));
    db.orders = [order(1, { order_items: items, note: "שורה ראשונה\nשורה שנייה", contact_email: "alexander.abramovich.benshushan.and.partners.ltd@wholesale-toys-example.co.il" }), order(2, { order_items: [] })];
    const x = await visit(browser, baseURL, db, { width });
    await x.page.goto("admin/");
    const line = x.page.getByText("× 27");
    await expect(line).toBeVisible();
    // The end of the name is its left side, and the quantity begins to the left of it, or in the next line.
    const { name, qty } = await line.evaluate((e) => {
      const text = (n: Node): Node => (n.nodeType === 3 ? n : text(n.firstChild!));
      const row = e.closest("div")!.firstElementChild!;
      const at = (n: Node, from: number, to: number) => { const r = document.createRange(); r.setStart(n, from); r.setEnd(n, to); const b = r.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top }; };
      const first = [...row.childNodes].map(text).find((n) => n.textContent!.includes("A02"))!;
      const i = first.textContent!.indexOf("A02");
      return { name: at(first, i, i + 3), qty: { left: e.getBoundingClientRect().left, right: e.getBoundingClientRect().right, top: e.getBoundingClientRect().top } };
    });
    expect(qty.top > name.top + 5 || qty.right <= name.left + 1, JSON.stringify({ name, qty })).toBe(true);
    await expect(x.page.getByText("× 1,200")).toBeVisible();
    // The word that the customer reads on his own screens, for when he calls about it.
    await expect(x.page.getByText("· קוד 6929420705910")).toHaveCount(2);
    await expect(x.page.getByText("2 הזמנות · 2 התקבלו")).toBeVisible();
    await expect(x.page.getByText(/^אין מוצרים בהזמנה הזאת\. כנראה השליחה נקטעה באמצע/)).toHaveCount(1);
    expect(await overflow(x.page)).toBe(0);
    expect(await x.page.getByText("הערה: שורה ראשונה").evaluate((e) => getComputedStyle(e).whiteSpace)).toBe("pre-line");
    // The last sum of the page can be read to its end: the button "עדכון תוכנה" lay on it, and there was nothing left to scroll.
    await x.page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    expect(await x.page.getByText("סה״כ").last().evaluate((e) => {
      const sum = e.nextElementSibling!, b = sum.getBoundingClientRect();
      return [b.left + 2, b.right - 2].map((x) => sum.contains(document.elementFromPoint(x, b.top + b.height / 2)));
    })).toEqual([true, true]);
    await x.done();
  }
});

// ============================================================== catalogue ===

test("products on a phone: code, price and arrow are inside the card, and the box can be hit with a finger", async ({ browser, baseURL }) => {
  for (const width of [393, 320]) {
    const x = await visit(browser, baseURL, new Db(), { width });
    await toTab(x.page, "קטלוג");
    const tick = x.page.getByRole("checkbox", { name: "סימון מכונית שלט מרוצים 72 יח לעדכון קבוצתי" });
    await expect(tick).toBeVisible();
    const card = tick.locator("xpath=ancestor::div[2]");
    const box = (await card.boundingBox())!;
    for (const part of [card.getByText("6900260202012"), card.getByText("₪38.00"), btn(card, "עריכת המארז של מכונית שלט מרוצים 72 יח")]) {
      const b = (await part.boundingBox())!;
      expect(b.x, String(part)).toBeGreaterThanOrEqual(box.x);
      expect(b.x + b.width, String(part)).toBeLessThanOrEqual(box.x + box.width + 0.5);
    }
    // Beside the box, still on its finger-wide place: it is ticked, and the editor stays closed.
    await tick.scrollIntoViewIfNeeded();
    const t = (await tick.boundingBox())!;
    await x.page.touchscreen.tap(t.x + t.width + 8, t.y - 8);
    await expect(tick).toBeChecked();
    await expect(x.page.getByText("איך המוצר נמכר ללקוח?")).toHaveCount(0);
    // The bar for many at once is in sight, however far down he ticked.
    const far = x.page.getByRole("checkbox").last();
    await far.scrollIntoViewIfNeeded();
    await far.check();
    await seen(x.page.getByLabel("יחידות במארז לכל המסומנים"));
    await expect(x.page.getByText("עדכון קבוצתי · 2 מסומנים")).toBeVisible();
    expect(await overflow(x.page)).toBe(0);
    await x.done();
  }
});

test("many products at once: what the database did not change is not a success", async ({ browser, baseURL }) => {
  const db = new Db();
  const x = await visit(browser, baseURL, db);
  await toTab(x.page, "קטלוג");
  for (const i of [0, 1, 2]) await x.page.getByRole("checkbox").nth(i).check();
  await x.page.getByLabel("יחידות במארז לכל המסומנים").fill("12");
  await btn(x.page, "עדכון").click();
  await expect(alertOf(x.page)).toHaveText("עודכנו רק 2 מתוך 3. נסו שוב.");
  db.odd.products = (m) => (m === "PATCH" ? [200, []] : undefined);
  await btn(x.page, "עדכון").click();
  await expect(alertOf(x.page)).toHaveText("לא עודכן אף מוצר. נסו שוב.");
  db.odd.products = (m) => (m === "PATCH" ? [403, { message: "new row violates row-level security policy" }] : undefined);
  await btn(x.page, "עדכון").click();
  await expect(alertOf(x.page)).toHaveText("העדכון הקבוצתי נכשל. נסו שוב.");
  await x.done();
});

test("the row of a product opens from the keyboard, and the chosen tab is announced", async ({ browser, baseURL }) => {
  const x = await visit(browser, baseURL, new Db(), { width: 1280, height: 900 });
  await toTab(x.page, "קטלוג");
  const open = btn(x.page, "עריכת המארז של מכונית שלט מרוצים 72 יח");
  await expect(open).toHaveAttribute("aria-expanded", "false");
  await open.press("Enter");
  await expect(open).toHaveAttribute("aria-expanded", "true");
  await expect(btn(x.page, "נמכר ביחידות")).toHaveAttribute("aria-pressed", "true");
  await open.press("Enter");
  await expect(x.page.getByText("איך המוצר נמכר ללקוח?")).toHaveCount(0);
  await expect(btn(x.page, "קטלוג")).toHaveAttribute("aria-pressed", "true");
  await expect(btn(x.page, "הזמנות")).toHaveAttribute("aria-pressed", "false");
  await x.done();
});

test("a refused update and a refused check are said, in Hebrew, where he pressed", async ({ browser, baseURL }) => {
  const db = new Db();
  db.audit = { checked_at: ago(12), status: "error", differences: null, summary: { error: "Item.List: HTTP 502: <html><head><title>502 Bad Gateway</title>" } };
  db.runs = [{ ...db.runs[0], status: "error", error: "Item.List: HTTP 502: <html><head><title>502 Bad Gateway</title>" }, { ...db.runs[0], id: "r2", created_at: ago(20), finished_at: ago(19) }];
  const x = await visit(browser, baseURL, db);
  await toTab(x.page, "קטלוג");
  await expect(x.page.getByText("רווחית לא ענתה. העדכון ינסה שוב לבד.")).toBeVisible();
  await expect(x.page.getByText(/נבדק .* · רווחית לא ענתה\. הבדיקה תרוץ שוב לבד\./)).toBeVisible();
  db.odd["rivhit-audit"] = () => [500, { error: "boom" }];
  await btn(x.page, "בדיקה עכשיו").click();
  const alert = alertOf(x.page);
  await expect(alert).toContainText("הבדיקה נכשלה. נסו שוב בעוד דקה.");
  await seen(alert);
  for (const answer of [[401, { error: "unauthorized" }] as [number, unknown], "dead" as const]) {
    db.odd["rivhit-sync"] = () => answer;
    await btn(x.page, "עדכון עכשיו").click();
    await expect(alert).toContainText("העדכון לא יצא לדרך. בדקו את החיבור ונסו שוב בעוד דקה.");
    await seen(alert);
    await btn(x.page, "סגירת ההודעה").click();
  }
  await expect(x.page.locator("main")).not.toContainText(/HTTP|html|Edge Function|boom|Failed/i);
  await x.done();
});

test("Rivhit named only a part of the shop: nothing changed, and only he can say that it is so", async ({ browser, baseURL }) => {
  const db = new Db();
  db.runs = [{ ...db.runs[0], status: "error", error: "SHORT_LIST: רווחית החזירה רשימה חלקית: היו באתר 726 מוצרים, ורק 150 מהם ברשימה. לא שונה כלום." }];
  const x = await visit(browser, baseURL, db);
  await toTab(x.page, "קטלוג");
  await expect(x.page.getByText("רווחית החזירה רשימה חלקית: היו באתר 726 מוצרים, ורק 150 מהם ברשימה. לא שונה כלום.").first()).toBeVisible(); // and in the list of the runs
  await expect(x.page.locator("main")).not.toContainText("SHORT_LIST");
  db.odd["rivhit-sync"] = () => [200, {}];
  await btn(x.page, "עדכון עכשיו").click();
  await expect.poll(() => db.of("POST rivhit-sync")).toEqual([{ mode: "sync", what: "both" }]);
  x.dialogs.answer = false;
  await btn(x.page, "בדקתי ברווחית, לעדכן בכל זאת").click();
  expect(x.dialogs.seen).toHaveLength(1);
  expect(db.of("POST rivhit-sync")).toHaveLength(1);
  x.dialogs.answer = true;
  await btn(x.page, "בדקתי ברווחית, לעדכן בכל זאת").click();
  await expect.poll(() => db.of("POST rivhit-sync")[1]).toEqual({ mode: "sync", what: "both", accept: true });
  await x.done();
});

test("the copy of Rivhit: what is saved here and from when; half of it, or an old one, is never called whole", async ({ browser, baseURL }) => {
  const db = new Db(), ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  const parts = (quotes: number, at = ago(0.2)) => [{ key: "products", at, have: 7574, all: null }, { key: "customers", at: ago(0.9), have: 566, all: null }, { key: "quotes", at, have: quotes, all: 3643 }, { key: "invoices", at, have: 2781, all: 2781 }];
  let answer: [number, unknown] = [500, { message: "boom" }];
  db.odd.mirror_state = () => answer;
  const x = await visit(browser, baseURL, db), box = x.page.getByRole("region", { name: "עותק של רווחית" });
  await toTab(x.page, "קטלוג");
  await expect(btn(x.page, "הורדת גיבוי לאקסל")).toBeVisible();
  await expect(box).toHaveCount(0); // no answer: nothing is claimed
  answer = [200, { parts: parts(540), waiting: 2 }];
  await toTab(x.page, "קטלוג");
  await expect(box).toContainText("עוד רצה לבד");
  await expect(x.page.getByTestId("mirror-quotes")).toContainText("540 מתוך 3,643");
  await expect(box).toContainText("2 הזמנות שמורות וייכנסו לרווחית לבד.");
  answer = [200, { parts: parts(3643), waiting: 0 }];
  await toTab(x.page, "קטלוג");
  await expect(box).toContainText("גם אם רווחית נופלת, ממשיכים לעבוד");
  answer = [200, { parts: parts(3643, ago(20)), waiting: 0 }];
  await toTab(x.page, "קטלוג");
  await expect(box).toContainText("לא התעדכן בשעות האחרונות");
  await x.done();
});

test("before the server has answered nothing is claimed; the number at the top is the whole catalogue's, whatever is searched", async ({ browser, baseURL }) => {
  const db = new Db();
  let open!: () => void;
  const door = new Promise<void>((ok) => { open = ok; });
  const x = await visit(browser, baseURL, db);
  let asked = 0;
  await x.page.route(/\/rest\/v1\/(rivhit_sync_runs|products)/, async (r) => { if (r.request().method() === "GET" && r.request().url().includes("/products")) asked++; await door; await r.fallback(); });
  await toTab(x.page, "קטלוג");
  await expect(x.page.getByText("בודקים מתי היה העדכון האחרון…")).toBeVisible();
  await expect(x.page.getByText("… מוצרים פעילים")).toBeVisible();
  await expect(x.page.getByText("עוד לא בוצע עדכון")).toHaveCount(0);
  await expect(x.page.getByText("0 מוצרים פעילים")).toHaveCount(0);
  // He types before the first list is here. Its products are not shown any more, how many there are at all is.
  const field = x.page.getByLabel("חיפוש מוצר לפי שם או קוד");
  await field.fill("רובוט");
  await expect.poll(() => asked).toBe(2);
  open();
  await expect(x.page.getByText(/^✓ הסנכרון תקין — עודכן לפני [45] דקות/)).toBeVisible();
  await expect(x.page.getByText("12 מוצרים פעילים")).toBeVisible();
  await expect(x.page.getByRole("checkbox")).toHaveCount(1);
  await field.fill("קקטוס");
  await expect(x.page.getByText("לא נמצא מוצר עבור ״קקטוס״.")).toBeVisible();
  await expect(x.page.getByText("12 מוצרים פעילים")).toBeVisible();
  await field.fill("רובוט");
  await expect(x.page.getByText("רובוט מכונית צהוב בקופסה 72 יח")).toBeVisible();
  await expect(x.page.getByText("לא נמצא מוצר")).toHaveCount(0);
  await expect(x.page.getByText("12 מוצרים פעילים")).toBeVisible();
  // The update of three hours ago.
  db.runs = [{ ...db.runs[0], created_at: ago(181), finished_at: ago(180) }];
  await toTab(x.page, "קטלוג");
  await expect(x.page.getByText("⚠ הסנכרון האחרון היה לפני 3 שעות, והוא אמור לרוץ כל 15 דקות. לחצו על ״עדכון עכשיו״.")).toBeVisible();
  await x.done();
});

test("a product is found by the name that stands on the screen, and by its words in any order", async ({ browser, baseURL }) => {
  const db = new Db();
  // As it comes from Rivhit: two spaces in the middle. A browser shows one.
  const gun = "אקדח גל'י  בקופסה קרטון 192 יח";
  db.products.push({ ...db.products[0], id: "gun", sku: "6957772604454", name: gun });
  const x = await visit(browser, baseURL, db);
  await toTab(x.page, "קטלוג");
  await expect(x.page.getByText("13 מוצרים פעילים")).toBeVisible();
  const field = x.page.getByLabel("חיפוש מוצר לפי שם או קוד");
  const rows = x.page.getByRole("checkbox");
  // As he reads it; with the mark that a phone writes; other order; the code; the code with a word.
  for (const typed of ["אקדח גל'י בקופסה קרטון 192 יח", "אקדח גל׳י", "192 אקדח", "6957772604454", "4454 אקדח"]) {
    await field.fill(typed);
    await expect(rows, typed).toHaveCount(1);
    await expect(rows, typed).toHaveAccessibleName(/אקדח גל'י/);
  }
  await field.fill("אקדח רובוט");
  await expect(x.page.getByText("לא נמצא מוצר עבור ״אקדח רובוט״.")).toBeVisible();
  await x.done();
});

test("a server that does not answer: no zeros, in any of the lists", async ({ browser, baseURL }) => {
  test.slow();
  const db = new Db();
  for (const name of ["orders", "profiles", "customers", "products", "rivhit_sync_runs", "team_list"]) db.odd[name] = () => [500, { message: "boom" }];
  const x = await visit(browser, baseURL, db);
  const main = x.page.locator("main");
  await x.page.goto("admin/");
  await expect(alertOf(x.page)).toContainText("טעינת ההזמנות נכשלה.", GIVES_UP);
  await expect(main).not.toContainText(/\b0 |אין הזמנות/);
  await expect(btn(x.page, "סגירת ההודעה")).toHaveCount(0); // it is true as long as nothing was loaded
  await btn(x.page, "קטלוג").click();
  await expect(x.page.getByText("לא הצלחנו לבדוק מתי היה העדכון האחרון.")).toBeVisible(GIVES_UP);
  await expect(alertOf(x.page)).toContainText("טעינת הקטלוג נכשלה.", GIVES_UP);
  await expect(main).not.toContainText(/0 מוצרים|אין מוצרים|לא נמצא/);
  await btn(x.page, "לקוחות").click();
  await expect(alertOf(x.page)).toContainText("טעינת הלקוחות נכשלה.", GIVES_UP);
  await expect(main).not.toContainText(/0 חשבונות|0 לקוחות/);
  await x.page.goto("admin/customers/");
  await expect(alertOf(x.page)).toContainText("טעינת הלקוחות נכשלה. בדקו את החיבור.", GIVES_UP);
  await expect(main).not.toContainText(/0 לקוחות|\(0\)|0 רשומים/);
  // The agents come, only the count of their cards does not: that is not "0 cards" either.
  db.odd.profiles = undefined;
  await x.page.goto("admin/agents/");
  await expect(alertOf(x.page)).toContainText("טעינת הסוכנים נכשלה.", GIVES_UP);
  await expect(main).not.toContainText("(0)");
  await x.page.goto("admin/team/");
  await expect(alertOf(x.page)).toContainText("טעינת הרשימה נכשלה. בדקו את החיבור.");
  await expect(main).not.toContainText(/0 עם הרשאה|0 רשומים|השמירה/);
  db.odd = {};
  db.team = [{ user_id: USER.id, full_name: "אבי כרם", business_name: "", email: USER.email, role: "manager", level: "owner" }];
  await btn(x.page, "נסו שוב").click();
  await expect(x.page.getByTestId("team-row")).toHaveCount(1);
  await x.done();
});

test("the tab stands in the address: back, a refresh and the crumb lead to it, and the orders are not asked for on the way", async ({ browser, baseURL }) => {
  const db = new Db();
  db.orders = [order(1)];
  const x = await visit(browser, baseURL, db);
  await x.page.goto("admin/");
  await expect(x.page.getByText("עסק 1")).toBeVisible();
  await btn(x.page, "קטלוג").click();
  await expect(x.page).toHaveURL(/\/admin\/\?tab=products$/);
  const link = x.page.getByRole("link", { name: "רשימת הלקוחות ←" });
  await link.scrollIntoViewIfNeeded();
  const asked = db.of("orders").filter((q) => String(q.select).includes("order_items(*)")).length;
  await link.click();
  await expect(x.page.getByRole("heading", { level: 1, name: "לקוחות" })).toBeVisible();
  await x.page.goBack();
  await expect(btn(x.page, "קטלוג")).toHaveAttribute("aria-pressed", "true");
  await seen(link); // where he left
  await link.click();
  const crumb = x.page.locator("main").getByRole("link", { name: "ניהול", exact: true });
  await expect(x.page.getByRole("searchbox")).toBeVisible(); // the page itself, and no more its frame
  expect((await crumb.boundingBox())!.height).toBeGreaterThan(43);
  await crumb.click();
  await expect(btn(x.page, "קטלוג")).toHaveAttribute("aria-pressed", "true");
  await x.page.reload();
  await expect(btn(x.page, "קטלוג")).toHaveAttribute("aria-pressed", "true");
  await expect(x.page.getByText("12 מוצרים פעילים")).toBeVisible();
  expect(db.of("orders").filter((q) => String(q.select).includes("order_items(*)"))).toHaveLength(asked);
  // The menu leads to the beginning, also from here.
  await btn(x.page, /תפריט/).click();
  await x.page.locator("header").getByRole("link", { name: "ניהול", exact: true }).click();
  await expect(btn(x.page, "הזמנות")).toHaveAttribute("aria-pressed", "true");
  await expect(x.page.getByText("עסק 1")).toBeVisible();
  await x.done();
});

// ====================================================== customers in ניהול ===

test("customers: found by the phone however it is saved and typed; the card is found by its name, never by a digit of it", async ({ browser, baseURL }) => {
  const db = new Db();
  db.people.push(person(1, "שלמה אברמוביץ", "עולם הילד", { email: null, phone: "052-1234567", vat_number: "51-234567-8" }), person(2, "דנה לוי", "צעצועי הצפון"));
  const x = await visit(browser, baseURL, db);
  await toTab(x.page, "לקוחות");
  const search = x.page.getByLabel("חיפוש לקוח לפי שם, טלפון או אימייל");
  for (const typed of ["0521234567", "052-1234567", "+972 52-123-4567", "שלמה 1234567", "512345678"]) {
    await search.fill(typed);
    await expect(x.page.getByText("נמצא אחד מתוך 3"), typed).toBeVisible();
    await expect(x.page.getByText("עולם הילד", { exact: true })).toBeVisible();
  }
  await search.fill("0529999999");
  await expect(x.page.getByText(/לא נמצא לקוח שמתאים/)).toBeVisible();
  await x.page.goto("admin/customers/");
  for (const typed of ["0521234567", "512345678"]) {
    await x.page.getByRole("searchbox").fill(typed);
    await expect(x.page.getByText("1 מתוך 3"), typed).toBeVisible();
  }
  await expect(x.page.getByText("עולם הילד", { exact: true })).toBeVisible();

  // The card: only what fits the name, and a word when there is none.
  await toTab(x.page, "לקוחות");
  await search.fill("שלמה");
  const find = x.page.getByLabel("חיפוש לקוח רווחית לפי שם או טלפון");
  await find.fill("סניף 0");
  await expect(x.page.getByText("לא נמצא כרטיס כזה ברווחית.")).toBeVisible();
  await expect(btn(x.page, /04-000/)).toHaveCount(0);
  await find.fill("סניף 2");
  await expect(btn(x.page, "עולם הילד סניף 2 · עכו · 04-000-0011")).toBeVisible();
  await expect(btn(x.page, /צעצועי הצפון|כל בו/)).toHaveCount(0);
  await find.fill("הגליל בע״מ");
  await expect(btn(x.page, 'כל בו הגליל בע"מ')).toBeVisible();
  await find.fill("040000010");
  await expect(btn(x.page, /צעצועי הצפון/)).toBeVisible();
  await x.done();
});

test("linking shows the discount that the database took from the card, and taking the card away says that it stayed", async ({ browser, baseURL }) => {
  const db = new Db();
  db.people.push(person(1, "לקוח חדש", "חנות חדשה", { phone: "050-000-0003" }));
  const x = await visit(browser, baseURL, db);
  await toTab(x.page, "לקוחות");
  const box = account(x.page, "חנות חדשה");
  await expect(box.getByLabel(FIELD)).toHaveValue("0");
  await box.getByLabel("חיפוש לקוח רווחית לפי שם או טלפון").fill("כל בו");
  await btn(box, 'כל בו הגליל בע"מ').click();
  await expect(box.getByText('✓ מקושר: כל בו הגליל בע"מ #303')).toBeVisible();
  await expect(box.getByLabel(FIELD)).toHaveValue("15");
  await expect(box.getByText("הלקוח רואה את כל המחירים אחרי 15% הנחה")).toBeVisible();
  expect(db.of("PATCH profiles")).toEqual([{ rivhit_customer_id: 303 }]);
  // The field says it. A word more only when a discount that he had was replaced.
  await expect(x.page.getByRole("status")).toHaveCount(0);
  const said = x.page.getByRole("status").filter({ hasText: "נותק מהכרטיס" });
  await btn(box, "ניתוק").click();
  await expect(said).toContainText("״חנות חדשה״ נותק מהכרטיס. ההנחה הקבועה שלו היא עכשיו 15%, ולפני הקישור הייתה 0%. אפשר לשנות אותה כאן.");
  await expect(box.getByLabel(FIELD)).toHaveValue("15");
  // Linked on another day: what he had before is not known here.
  Object.assign(db.people[1], { rivhit_customer_id: 303 });
  await x.page.reload();
  await btn(box, "ניתוק").click();
  await expect(said).toContainText("״חנות חדשה״ נותק מהכרטיס. ההנחה הקבועה שלו, 15%, נשארה. אפשר לשנות אותה כאן.");
  // Refused, and refused without a word (no row was changed): nothing is shown as done.
  for (const answer of [[403, { message: "new row violates row-level security policy" }], [200, []]] as [number, unknown][]) {
    db.odd.profiles = (m) => (m === "PATCH" ? answer : undefined);
    await box.getByLabel("חיפוש לקוח רווחית לפי שם או טלפון").fill("כל בו");
    await btn(box, 'כל בו הגליל בע"מ').click();
    await expect(alertOf(x.page)).toContainText("שמירת הקישור נכשלה. נסו שוב.");
    await expect(box.getByText(/מקושר:/)).toHaveCount(0);
    await btn(x.page, "סגירת ההודעה").click();
  }
  await x.done();
});

test("the wrong card: the discount that it took away and the agent that it brought are said, with the old number", async ({ browser, baseURL }) => {
  const db = new Db();
  const shop = person(1, "משה כהן", "חנות חדשה", { discount_percent: 12, phone: "050-111-2222" });
  db.people.push(shop, person(2, "יוסי סוכן", "", { role: "agent", rivhit_agent_id: 12 }));
  const x = await visit(browser, baseURL, db);
  await toTab(x.page, "לקוחות");
  const box = account(x.page, "חנות חדשה");
  const said = x.page.getByRole("status").filter({ hasText: "״חנות חדשה״" });
  // A stranger's card, without a discount: his 12% are gone in the same moment.
  await box.getByLabel("חיפוש לקוח רווחית לפי שם או טלפון").fill("סניף 2");
  await btn(box, /עולם הילד סניף 2/).click();
  await expect(box.getByLabel(FIELD)).toHaveValue("0");
  // What he types there now stays: only a change of the card in Rivhit replaces it (supabase/2026-12-discount-stays.sql).
  await expect(said).toContainText("״חנות חדשה״ קושר לכרטיס. ההנחה הקבועה שלו היא עכשיו 0%, ולפני הקישור הייתה 12%. אפשר לשנות אותה כאן.");
  await seen(said);
  // The old number stands nowhere else: no new version of the site loads itself over it.
  await expect(said).toHaveAttribute("data-autoupdate", "wait");
  await btn(box, "ניתוק").click();
  await expect(said).toContainText("״חנות חדשה״ נותק מהכרטיס. ההנחה הקבועה שלו היא עכשיו 0%, ולפני הקישור הייתה 12%. אפשר לשנות אותה כאן. הסוכן שבא עם הכרטיס, יוסי סוכן, נשאר. אפשר לשנות אותו ברשימת הלקוחות.");
  await box.getByLabel(FIELD).fill("12");
  await btn(box, "שמירה").click();
  await expect.poll(() => shop.discount_percent).toBe(12);
  // In the list of the customers: who he is, and that his card is gone.
  await x.page.goto("admin/customers/");
  const card = await open(x.page, "חנות חדשה");
  await expect(card.getByLabel("הסוכן האחראי על הלקוח").locator("option:checked")).toHaveText("יוסי סוכן · 12");
  await expect(card.getByText("הסוכן נשאר מכרטיס שכבר לא מקושר. הלקוח לא מקושר לכרטיס ברווחית.")).toBeVisible();
  await expect(card.getByText("לפי כרטיס הלקוח ברווחית")).toHaveCount(0);
  await x.done();
});

test("the fixed discount: a slip is never saved as something else, and every way in is held to the same rule", async ({ browser, baseURL }) => {
  const db = new Db();
  const shop = person(1, "משה כהן", "עולם הילד", { discount_percent: 12 });
  db.people.push(shop, person(2, "יוסי סוכן", "", { role: "agent" }));
  const x = await visit(browser, baseURL, db);
  await toTab(x.page, "לקוחות");
  const box = account(x.page, "עולם הילד");
  const field = box.getByLabel(FIELD);
  const save = btn(box, "שמירה");
  const rule = box.getByText("הנחה היא מספר בין 0 ל־99.");
  const sent = () => db.of("POST set_customer_discount");
  await expect(field).toHaveValue("12");

  for (const slip of ["150", "100", "99.9", "-15", "7..5", "1 5", "abc"]) {
    await field.fill(slip);
    await expect(rule, slip).toBeVisible();
    await expect(save, slip).toHaveCount(0);
    await field.press("Enter");
  }
  // Emptied: nothing to save, and when he leaves it the real number is back.
  await field.fill("");
  await expect(save).toHaveCount(0);
  await field.blur();
  await expect(field).toHaveValue("12");
  await expect(rule).toHaveCount(0);
  expect(sent()).toEqual([]);

  // A tap, and what he types takes the place of the old number.
  await field.tap();
  await x.page.keyboard.type("15");
  await expect(field).toHaveValue("15");
  await save.click();
  await expect(box.getByText("הלקוח רואה את כל המחירים אחרי 15% הנחה")).toBeVisible();
  // A comma is a point: 7,5 was saved as 75.
  await field.fill("7,5");
  await save.click();
  await expect(box.getByText("הלקוח רואה את כל המחירים אחרי 7.5% הנחה")).toBeVisible();
  expect(sent()).toEqual([{ p_customer: shop.id, p_percent: 15 }, { p_customer: shop.id, p_percent: 7.5 }]);
  // Half and more (a 5 before the old 0): only after a question. "No" sends nothing.
  await field.fill("50");
  x.dialogs.answer = false;
  await save.click();
  expect(x.dialogs.seen).toEqual(["לתת ל״עולם הילד״ 50% הנחה על כל המחירים?"]);
  expect(sent()).toHaveLength(2);
  x.dialogs.answer = true;
  await save.click();
  await expect.poll(() => shop.discount_percent).toBe(50);
  // 0 takes the discount away, because he typed it.
  await field.fill("0");
  await save.click();
  await expect.poll(() => shop.discount_percent).toBe(0);
  await expect(save).toHaveCount(0);

  // Refused far down the list: said where he looks, and the number stays as typed, not saved.
  db.odd.set_customer_discount = () => [400, { message: "permission denied for table profiles" }];
  await field.fill("5");
  await save.click();
  await expect(alertOf(x.page)).toContainText("שמירת ההנחה נכשלה. נסו שוב.");
  await seen(alertOf(x.page));
  await expect(save).toBeVisible();
  expect(shop.discount_percent).toBe(0);

  // Neither the manager nor an agent has a discount of his own.
  await expect(account(x.page, "יוסי סוכן").getByText("סוכן", { exact: true })).toBeVisible();
  await expect(x.page.getByLabel(FIELD)).toHaveCount(1);
  // Nothing went past the function that writes the log.
  expect(db.of("PATCH profiles")).toEqual([]);
  await x.done();
});

test("a new password is read out as it was typed, and saved as it is read out", async ({ browser, baseURL }) => {
  const db = new Db();
  db.express = [{ id: "e1", full_name: "שלמה אברמוביץ", business_name: "", phone: "052-1234567", linked_to: 302, card: 302, card_name: "עולם הילד", at: ago(60), revoked: false }];
  const x = await visit(browser, baseURL, db);
  await toTab(x.page, "לקוחות");
  await btn(x.page, "סיסמה חדשה").click();
  await x.page.getByLabel("סיסמה חדשה לשלמה אברמוביץ").fill("Kerem2026! ");
  await btn(x.page, "שמירה").click();
  const said = x.page.getByRole("status").filter({ hasText: "נשמר. מסרו לשלמה אברמוביץ" });
  await expect(said).toHaveText("נשמר. מסרו לשלמה אברמוביץ: טלפון 052-1234567 והסיסמה Kerem2026!");
  await expect(said).toHaveAttribute("data-autoupdate", "wait"); // he reads it out: the page does not load itself again meanwhile
  // On the screen too the ! stands to the right of the 6.
  const at = await said.locator("bdi").last().evaluate((e) => { const n = e.firstChild!; const x1 = (i: number) => { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); return r.getBoundingClientRect().left; }; return { six: x1(8), mark: x1(9) }; });
  expect(at.mark).toBeGreaterThan(at.six);
  expect(db.of("POST rivhit-express").at(-1)).toEqual({ action: "admin_set_password", user_id: "e1", password: "Kerem2026!" });
  await x.done();
});

test("who came in by himself: a refused ניתוק is said in his own row, and a list that did not come can be asked for again", async ({ browser, baseURL }) => {
  const db = new Db();
  db.express = Array.from({ length: 12 }, (_, i) => ({ id: `e${i}`, full_name: `לקוח ${i}`, business_name: "", phone: "052-1234567", linked_to: 301, card: 301, card_name: `חנות ${i}`, at: ago(60), revoked: false }));
  db.odd["rivhit-express"] = (_, b) => (b.action === "admin_list" ? "dead" : [500, { error: "boom" }]);
  const x = await visit(browser, baseURL, db);
  await toTab(x.page, "לקוחות");
  const alert = alertOf(x.page);
  await expect(alert).toContainText("טעינת הרשימה נכשלה.");
  db.odd["rivhit-express"] = (_, b) => (b.action === "admin_list" ? undefined : [500, { error: "boom" }]);
  await btn(alert, "נסו שוב").click();
  await expect(alert).toHaveCount(0);
  const row = x.page.getByRole("listitem").filter({ hasText: "חנות 10" });
  await btn(row, "ניתוק מהכרטיס").click();
  await expect(row.getByRole("alert")).toHaveText("הניתוק נכשל. נסו שוב.");
  await seen(row.getByRole("alert"));
  await expect(btn(row, "ניתוק מהכרטיס")).toBeEnabled();
  await x.done();
});

// ======================================================== /admin/customers ===

const open = async (p: Page, name: string) => {
  const box = account(p, name);
  await btn(box, "פרטים").click();
  return box;
};

test("customer card: an emptied discount can not be saved, one count for one thing, and an empty filter says so", async ({ browser, baseURL }) => {
  const db = new Db();
  const shop = person(1, "משה כהן", "עולם הילד", { discount_percent: 12 });
  const agent = person(2, "יוסי סוכן", "", { role: "agent", max_discount_percent: 0, rivhit_agent_id: 12 });
  db.people.push(shop, agent, person(3, "דנה לוי", "צעצועי הצפון"));
  db.orders = [order(1, { user_id: shop.id, status: "processing" })];
  const x = await visit(browser, baseURL, db);
  await x.page.goto("admin/customers/");
  await expect(x.page.getByText("4 רשומים, מהם 2 לקוחות")).toBeVisible();
  await expect(btn(x.page, "כולם (4)")).toBeVisible();
  await expect(x.page.getByText("הזמנה אחת · ₪2,760.00")).toBeVisible();
  // An agent is not a customer who has not ordered yet.
  await expect(account(x.page, "צעצועי הצפון").getByText("עוד לא הזמין")).toBeVisible();
  await expect(account(x.page, "יוסי סוכן").getByText("עוד לא הזמין")).toHaveCount(0);
  await btn(x.page, "יוסי סוכן · 12 (0)").click();
  await expect(x.page.getByText("אין לקוחות בסינון הזה.")).toBeVisible();
  await btn(x.page, "כולם (4)").click();

  const box = await open(x.page, "עולם הילד");
  await expect(box.getByText("בטיפול", { exact: true })).toBeVisible();
  const field = box.getByLabel("אחוז הנחה עבור עולם הילד");
  const save = btn(box, "שמירת ההנחה");
  for (const no of ["", "150", "-5", "7..5"]) { await field.fill(no); await expect(save, no).toBeDisabled(); await field.press("Enter"); }
  await field.blur();
  await field.tap();
  await x.page.keyboard.type("7,5");
  await save.click();
  await expect(box.getByRole("status").filter({ hasText: "נשמר: 7.5% הנחה" })).toBeVisible();
  await seen(box.getByRole("status").filter({ hasText: "נשמר: 7.5% הנחה" }));
  expect(db.of("POST set_customer_discount")).toEqual([{ p_customer: shop.id, p_percent: 7.5 }]);
  db.odd.set_customer_discount = () => "dead";
  await field.fill("9");
  await save.click();
  await expect(box.getByRole("alert")).toHaveText("שמירת ההנחה נכשלה. נסו שוב.");
  // Closed and opened again: the number is the real one, and the old answer is gone.
  await btn(box, "סגירה").click();
  await btn(box, "פרטים").click();
  await expect(field).toHaveValue("7.5");
  await expect(box.getByRole("alert")).toHaveCount(0);

  // The agent: his real ceiling, and only a ceiling can be saved.
  const card = await open(x.page, "יוסי סוכן");
  const cap = card.getByLabel("תקרת ההנחה של הסוכן");
  await expect(cap).toHaveValue("0");
  for (const no of ["", "500", "-5"]) { await cap.fill(no); await expect(btn(card, "שמירת התקרה"), no).toBeDisabled(); }
  await cap.fill("10");
  await btn(card, "שמירת התקרה").click();
  await expect(card.getByText("נשמר: סוכן עד 10%")).toBeVisible();
  expect(db.of("PATCH profiles")).toEqual([{ role: "agent", max_discount_percent: 10 }]);
  // The database left it as it was, without an error: that is not "saved".
  db.odd.profiles = (m) => (m === "PATCH" ? [200, [{ role: "customer" }]] : undefined);
  await cap.fill("20");
  await btn(card, "שמירת התקרה").click();
  await expect(card.getByRole("alert")).toHaveText("השמירה נכשלה. נסו שוב.");
  // It has a reason, and says it: he would try again for ever.
  const rule = "נכנסו לחשבון הזה עם קישור אישי של לקוח, ולכן אי אפשר לתת לו הרשאות. פתחו לעובד חשבון חדש.";
  db.odd.profiles = (m) => (m === "PATCH" ? [400, { code: "P0001", message: rule, details: null, hint: null }] : undefined);
  await cap.fill("30");
  await btn(card, "שמירת התקרה").click();
  await expect(card.getByRole("alert")).toHaveText(rule);
  await x.done();
});

test("an agent leaves: asked first, his number is free for the next one, and his customers are found under \"no agent\"", async ({ browser, baseURL }) => {
  const db = new Db();
  const agent = person(1, "יוסי סוכן", "", { role: "agent", max_discount_percent: 10, rivhit_agent_id: 12 });
  const shop = person(2, "משה כהן", "עולם הילד", { agent_user_id: agent.id, agent_source: "manager", rivhit_customer_id: 301 });
  db.people.push(agent, shop);
  const x = await visit(browser, baseURL, db);
  await x.page.goto("admin/customers/");
  let box = await open(x.page, "יוסי סוכן");
  x.dialogs.answer = false;
  await btn(box, "ביטול הרשאת סוכן").click();
  expect(x.dialogs.seen).toEqual(["לבטל ליוסי סוכן את הרשאת הסוכן? מספר הסוכן שלו ברווחית (12) יתפנה לסוכן אחר."]);
  expect(db.of("PATCH profiles")).toEqual([]);
  x.dialogs.answer = true;
  await btn(box, "ביטול הרשאת סוכן").click();
  await expect(box.getByText("נשמר: לקוח רגיל")).toBeVisible();
  expect(agent).toMatchObject({ role: "customer", rivhit_agent_id: null });

  await expect(btn(x.page, "ללא סוכן (2)")).toBeVisible();
  await btn(x.page, "ללא סוכן (2)").click();
  box = await open(x.page, "עולם הילד");
  const field = box.getByLabel("הסוכן האחראי על הלקוח");
  await expect(field.locator("option:checked")).toHaveText("יוסי סוכן (כבר לא סוכן)");
  // His card in Rivhit has no agent, so there is nothing to go back to.
  await expect(btn(box, "חזרה לשיוך לפי רווחית")).toHaveCount(0);
  await field.selectOption({ label: "ללא סוכן" });
  await expect(box.getByRole("status").filter({ hasText: "נשמר: ללא סוכן" })).toBeVisible();
  await seen(box.getByRole("status").filter({ hasText: "נשמר: ללא סוכן" }));
  expect(db.of("POST set_customer_agent")).toEqual([{ p_customer: shop.id, p_agent: null }]);

  // And a new one is made only after a question that says what he will be able to do.
  await btn(x.page, "כולם (3)").click();
  await btn(box, "סגירה").click();
  box = await open(x.page, "עולם הילד");
  await box.getByLabel("תקרת ההנחה של הסוכן").fill("8");
  await btn(box, "הפיכה לסוכן").click();
  expect(x.dialogs.seen.at(-1)).toBe("להפוך את משה כהן לסוכן? הוא יוכל לתת הנחות עד 8% ללקוחות שישויכו אליו.");
  await expect.poll(() => shop.role).toBe("agent");
  await x.done();
});

test("an agent: no alarm about a discount that he did not type, his customers only, and a short number is not sent", async ({ browser, baseURL }) => {
  const db = new Db();
  Object.assign(db.me, { role: "agent", max_discount_percent: 10, full_name: "יוסי סוכן" });
  const shop = person(1, "משה כהן", "עולם הילד", { discount_percent: 12, agent_user_id: USER.id, agent_source: "rivhit" });
  db.people.push(shop);
  const x = await visit(browser, baseURL, db);
  await x.page.goto("admin/customers/");
  await expect(x.page.getByText("לקוח רשום אחד")).toBeVisible();
  await x.page.getByRole("searchbox").fill("משה");
  await expect(x.page.getByText("1 מתוך 1")).toBeVisible();
  const box = await open(x.page, "עולם הילד");
  await expect(box.getByRole("alert")).toHaveCount(0);
  const field = box.getByLabel("אחוז הנחה עבור עולם הילד");
  await field.fill("13");
  await expect(box.getByRole("alert")).toHaveText("מעל התקרה שלכם (10%).");
  await expect(btn(box, "שמירת ההנחה")).toBeDisabled();
  await field.fill("10");
  await btn(box, "שמירת ההנחה").click();
  await expect(box.getByText("נשמר: 10% הנחה")).toBeVisible();
  await x.page.getByLabel("טלפון או ח״פ של הלקוח").fill("052123");
  await btn(x.page, "משיכה אליי").click();
  await expect(x.page.getByText("הקלידו טלפון מלא או ח״פ (לפחות 8 ספרות).")).toBeVisible();
  expect(db.of("POST claim_customer")).toEqual([]);
  await x.page.getByLabel("טלפון או ח״פ של הלקוח").fill("052-1234567");
  await btn(x.page, "משיכה אליי").click();
  await expect(x.page.getByText("הלקוח ״חנות חדשה״ משויך אליכם עכשיו.")).toBeVisible();
  await x.done();
});

// ========================================================= agents and team ===

test("agents: without a ceiling no agent is made; whoever may not be here goes straight to the catalogue", async ({ browser, baseURL }) => {
  const db = new Db();
  const x = await visit(browser, baseURL, db, { width: 320, height: 640 });
  db.people.push(person(1, "אלכסנדר", "", { role: "agent", email: "alexander.abramovich.benshushan@example.co.il", max_discount_percent: 0 }), person(2, "רון", "", { role: "agent", email: "t521234567@phone.kerem-toys.invalid", phone: "052-1234567" }));
  await x.page.goto("admin/agents/");
  await expect(x.page).toHaveTitle("סוכנים — כרם טויס");
  await expect(x.page.getByText("0 לקוחות באתר · עד 0% הנחה")).toBeVisible();
  await expect(x.page.getByText("נכנס עם מספר טלפון · 052-1234567")).toBeVisible();
  await expect(x.page.locator("main")).not.toContainText("phone.kerem-toys");
  expect(await overflow(x.page)).toBe(0);
  await x.page.getByLabel("שם מלא").fill("דני לוי");
  await x.page.getByLabel(/^אימייל/).fill("dani@example.com");
  await x.page.getByLabel(/^סיסמה/).fill("abc123 ");
  await x.page.getByLabel("תקרת הנחה (%)").fill("");
  await expect(x.page.getByText("חסר: תקרת הנחה בין 0 ל־100")).toBeVisible();
  await expect(btn(x.page, "יצירת סוכן")).toBeDisabled();
  await x.page.getByLabel("תקרת הנחה (%)").fill("12");
  await btn(x.page, "יצירת סוכן").click();
  await expect.poll(() => db.of("POST create-agent")).toEqual([{ full_name: "דני לוי", phone: "", email: "dani@example.com", password: "abc123", max_discount_percent: 12 }]);
  await x.done();

  const guest = new Db();
  guest.me.role = "customer";
  const y = await visit(browser, baseURL, guest);
  const been: string[] = [];
  y.page.on("framenavigated", (f) => been.push(new URL(f.url()).pathname));
  await y.page.goto("admin/agents/");
  await expect(y.page).toHaveURL(/\/catalog\/?$/);
  expect(been.some((p) => /\/admin\/?$/.test(p))).toBe(false);
  await y.done();
});

test("agents: the answer comes into the window when the button stands at its edge", async ({ browser, baseURL }) => {
  const db = new Db();
  db.people.push(person(1, "", "", { role: "agent", rivhit_agent_id: 77, email: "t521234567@phone.kerem-toys.invalid" }));
  const x = await visit(browser, baseURL, db);
  await x.page.goto("admin/agents/");
  const form = x.page.getByRole("region", { name: "יצירת סוכן" });
  const press = async (number: string) => {
    await x.page.getByLabel("שם מלא").fill("דני לוי");
    await x.page.getByLabel(/^אימייל/).fill("dani@example.com");
    await x.page.getByLabel(/^סיסמה/).fill("abc123");
    await x.page.getByLabel(/^מספר סוכן/).fill(number);
    const make = btn(form, "יצירת סוכן");
    await make.evaluate((e) => window.scrollTo(0, e.getBoundingClientRect().bottom + window.scrollY - window.innerHeight + 10));
    await make.click();
  };
  await press("77");
  await expect(form.getByRole("alert")).toHaveText("מספר סוכן 77 כבר משויך למשתמש אחר. לא נוצר כלום.");
  await seen(form.getByRole("alert"));
  expect(db.of("POST create-agent")).toEqual([]);
  db.odd["create-agent"] = () => [200, { ok: true, id: "new" }];
  await press("78");
  await expect(form.getByRole("status")).toContainText("הסוכן דני לוי נוצר.");
  await seen(form.getByRole("status"));
  await x.done();
});

test("team: whoever signs in with his phone is not shown by the inner address of the system", async ({ browser, baseURL }) => {
  const db = new Db();
  const inner = "t521234567@phone.kerem-toys.invalid";
  db.team = [
    { user_id: USER.id, full_name: "אבי כרם", business_name: "", email: USER.email, role: "manager", level: "owner" },
    { user_id: "u2", full_name: "שלמה אברמוביץ", business_name: "", email: inner, role: "customer", level: null },
    { user_id: "u3", full_name: "", business_name: "", email: inner.replace("521", "522"), role: "customer", level: null },
  ];
  const x = await visit(browser, baseURL, db);
  await x.page.goto("admin/team/");
  await expect(x.page.getByText("נכנס עם מספר טלפון")).toHaveCount(2);
  await expect(x.page.locator("main")).not.toContainText("phone.kerem-toys");
  await x.page.getByRole("searchbox").fill("kerem-toys");
  await expect(x.page.getByText("לא נמצא אף אחד.")).toBeVisible();
  // The answer to a save comes into the window, also when the row stood at its edge.
  await x.page.getByRole("searchbox").fill("");
  db.odd.set_staff_level = () => [400, { code: "P0001", message: "STAFF_LAST_OWNER" }];
  const row = x.page.getByTestId("team-row").last();
  await row.getByRole("combobox").selectOption("viewer");
  const save = btn(row, "שמירה");
  await save.evaluate((e) => window.scrollTo(0, e.getBoundingClientRect().bottom + window.scrollY - window.innerHeight + 10));
  await save.press("Enter");
  await expect(row.getByRole("alert")).toHaveText("אי אפשר להסיר את הבעלים האחרון.");
  await seen(row.getByRole("alert"));
  await x.done();
});
