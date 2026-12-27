import { test, expect, devices, type Browser, type Page, type Route } from "@playwright/test";
import { bootstrapAnswer, mockSupabase, newShop, PRODUCTS, PROFILE, seedSession, USER } from "./mockSupabase";

// A manager orders for a customer, on a phone: any customer card of Rivhit, any sum, that customer's prices. And what he
// is told while Rivhit does not answer. The rules of the database are in supabase/tests/orders-for-customers.test.sql.

const card = (rivhit_id: number, name: string, more = {}) => ({ rivhit_id, name, city: "חיפה", phone: "050-7654321", discount_percent: 0, user_id: null as string | null, last_order_at: null, ...more });
const DANA = "dddddddd-0000-4000-8000-000000000001";
const LEGO = PRODUCTS[6], CAR = PRODUCTS[3]; // ₪60 in packs of 4 · ₪38
const line = (p: typeof CAR, qty: number, price = p.price) => ({ qty, name: p.name, price, sku: p.sku, picture_link: p.picture_link, display_qty: p.display_qty, display_name: p.display_name });

class Server {
  cards = [card(301, "צעצועי הצפון", { discount_percent: 10, user_id: DANA }), card(302, "קיוסק עכו", { phone: "" })];
  shop = newShop({ profile: { ...PROFILE, role: "manager", full_name: "אבי כרם", phone: "050-1112222" }, overrides: [{ product_id: CAR.id, user_id: DANA, price: 30 }] });
  orders: Record<string, unknown>[] = [];
  items: Record<string, unknown>[] = [];
  push: () => [number, unknown] = () => [200, { ok: true, doc_id: 8123 }];
  state = { down: false, down_since: null as string | null, waiting: 0 };
  searches: string[] = [];
  set: unknown[] = [];
  offline = false;
}
async function open(browser: Browser, baseURL: string | undefined, s: Server, cart: unknown = { [CAR.id]: line(CAR, 3) }, path = "catalog/") {
  const { defaultBrowserType: _, ...phone } = devices["Pixel 7"];
  const context = await browser.newContext({ ...phone, baseURL, locale: "he-IL" });
  await mockSupabase(context, { rocket: true, shop: s.shop });
  const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await context.route(/\/rpc\/(manager_customers|order_set_customer|rivhit_state|app_bootstrap|quotes_pending)$/, (route) => {
    const name = route.request().url().split("/").pop(), body = route.request().postDataJSON() ?? {};
    if (s.offline) return route.abort();
    if (name === "rivhit_state") return json(route, 200, s.state);
    if (name === "quotes_pending") return json(route, 200, { corrections: [], alerts: [] });
    if (name === "app_bootstrap") return json(route, 200, bootstrapAnswer(s.shop, body.p_have));
    if (name === "order_set_customer") {
      s.set.push(body);
      const o = s.orders.find((x) => x.id === body.p_order)!, c = s.cards.find((x) => x.rivhit_id === body.p_customer)!;
      Object.assign(o, { rivhit_customer_id: c.rivhit_id, customer_name: c.name });
      return json(route, 204, null);
    }
    s.searches.push(body.p_q);
    return json(route, 200, body.p_q ? s.cards.filter((c) => `${c.name} ${c.rivhit_id}`.includes(body.p_q)) : []);
  });
  await context.route(/\/rest\/v1\/(orders|order_items)/, (route) => {
    const r = route.request(), body = r.postDataJSON?.() as Record<string, unknown> | Record<string, unknown>[] | null;
    if (r.method() === "POST" && r.url().includes("order_items")) { s.items.push(...(body as Record<string, unknown>[])); return json(route, 201, null); }
    if (r.method() === "POST") { const o = { id: `0000000${s.orders.length + 1}-2222-3333-4444-555555555555`, ...(body as object) }; s.orders.push(o); return json(route, 201, { id: o.id }); }
    if (r.method() === "GET" && r.url().includes("maybeSingle")) return json(route, 200, s.orders[0]);
    const id = new URL(r.url()).searchParams.get("id")?.slice(3);
    return json(route, 200, id ? s.orders.find((o) => o.id === id) ?? null : s.orders);
  });
  await context.route(/functions\/v1\/rivhit-push/, (route) => json(route, ...s.push()));
  await seedSession(context, cart);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(path);
  return { page, done: async () => { expect(errors).toEqual([]); await context.close(); } };
}
const box = (page: Page) => page.getByRole("region", { name: "לקוח ההזמנה" });
const drawer = (page: Page) => page.getByRole("dialog", { name: "עגלת הקניות" });
const pick = async (page: Page, within: ReturnType<typeof box>, q: string, name: string) => {
  await within.getByRole("button", { name: /בחירת לקוח|החלפה/ }).tap();
  await within.getByRole("searchbox").fill(q);
  await within.getByRole("button", { name }).tap();
  await expect(within.getByText("הזמנה עבור")).toBeVisible();
  await expect(within.getByRole("searchbox")).toHaveCount(0);
};
const openCart = (page: Page) => page.getByRole("button", { name: /העגלה/ }).first().tap();
const noSideways = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test("a customer is chosen: his prices everywhere, a small sum goes, and the order is his", async ({ browser, baseURL }) => {
  const s = new Server();
  const { page, done } = await open(browser, baseURL, s);
  const price = (id: string) => page.locator(`[data-pid="${id}"]`);
  await expect(price(LEGO.id)).toContainText("₪60.00");
  await expect(page.getByText(/מינימום הזמנה: ₪/)).toHaveCount(0);
  await pick(page, box(page), "הצפון", "צעצועי הצפון");
  await expect(box(page)).toContainText("הנחה של 10%");
  await expect(price(LEGO.id)).toContainText("₪54.00");
  await expect(price(CAR.id)).toContainText("₪30.00");
  await noSideways(page);
  await openCart(page);
  const d = drawer(page);
  await expect(d).toContainText("סה״כ: ₪90.00");
  await expect(d.getByRole("progressbar")).toHaveCount(0);
  await expect(d.getByLabel("שם איש קשר")).toHaveValue("צעצועי הצפון");
  await expect(d.getByLabel("טלפון")).toHaveValue("050-7654321");
  await d.getByRole("button", { name: "שליחת ההזמנה" }).tap();
  await expect(page.getByRole("heading", { name: "ההזמנה נשמרה!" })).toBeVisible();
  await expect(page.locator("main")).toContainText("ההזמנה של צעצועי הצפון שמורה.");
  await expect(page.locator("main")).toContainText("נכנסה לרווחית, הצעת מחיר 8123");
  expect(s.orders).toHaveLength(1);
  expect(s.orders[0]).toMatchObject({ user_id: USER.id, rivhit_customer_id: 301, business_name: "צעצועי הצפון", contact_phone: "050-7654321", contact_email: "", total: 90 });
  expect(s.items).toMatchObject([{ product_id: CAR.id, unit_price: 30, quantity: 3 }]);
  // The next order is not for him by accident.
  await page.getByRole("button", { name: "להזמנה נוספת" }).tap();
  await expect(box(page)).toContainText("עוד לא נבחר לקוח");
  await expect(price(CAR.id)).toContainText("₪38.00");
  await done();
});

test("without a customer nothing goes, and he is chosen right in the cart", async ({ browser, baseURL }) => {
  const s = new Server();
  const { page, done } = await open(browser, baseURL, s);
  await openCart(page);
  const d = drawer(page), inCart = d.getByRole("region", { name: "לקוח ההזמנה" });
  await expect(inCart).toContainText("לאיזה לקוח ההזמנה?");
  await d.getByRole("button", { name: "בחרו לקוח ושלחו" }).tap();
  await expect(d.getByRole("alert")).toContainText("בחרו לאיזה לקוח ההזמנה");
  expect(s.orders).toEqual([]);
  // A customer without an account and without a phone number: his order goes too, and not with the manager's number.
  await pick(page, inCart, "עכו", "קיוסק עכו");
  await d.getByRole("button", { name: "שליחת ההזמנה" }).tap();
  await expect(page.locator("main")).toContainText("ההזמנה של קיוסק עכו שמורה.");
  expect(s.orders[0]).toMatchObject({ rivhit_customer_id: 302, contact_phone: "", total: 114 });
  await done();
});

test("Rivhit does not answer: he is told that it is kept and not to type it again", async ({ browser, baseURL }) => {
  const s = new Server();
  s.push = () => [200, { ok: true, waiting: true, state: "unsure" }];
  const { page, done } = await open(browser, baseURL, s);
  await pick(page, box(page), "הצפון", "צעצועי הצפון");
  await openCart(page);
  await drawer(page).getByRole("button", { name: "שליחת ההזמנה" }).tap();
  await expect(page.locator("main")).toContainText("ההזמנה שמורה ותיכנס לשם לבד. אין צורך להקליד אותה שוב.");
  await done();
});

test("his discount changed since: the new prices are shown before anything goes", async ({ browser, baseURL }) => {
  const s = new Server();
  const { page, done } = await open(browser, baseURL, s, { [LEGO.id]: line(LEGO, 4) });
  await pick(page, box(page), "הצפון", "צעצועי הצפון");
  s.cards[0].discount_percent = 20;
  await openCart(page);
  const d = drawer(page), send = d.getByRole("button", { name: "שליחת ההזמנה" });
  await expect(d).toContainText("סה״כ: ₪216.00");
  await send.tap();
  await expect(d.getByRole("alert")).toContainText("המחיר התעדכן");
  expect(s.orders).toEqual([]);
  await expect(d).toContainText("סה״כ: ₪192.00");
  await send.tap();
  await expect.poll(() => s.orders.length).toBe(1);
  expect(s.items).toMatchObject([{ unit_price: 48, quantity: 4 }]);
  await done();
});

test("the choice is kept over a reload, and a card that was closed is said", async ({ browser, baseURL }) => {
  const s = new Server();
  const { page, done } = await open(browser, baseURL, s);
  await pick(page, box(page), "הצפון", "צעצועי הצפון");
  await page.reload();
  await expect(box(page)).toContainText("צעצועי הצפון");
  await expect(page.locator(`[data-pid="${CAR.id}"]`)).toContainText("₪30.00");
  s.cards = s.cards.slice(1);
  await openCart(page);
  await drawer(page).getByRole("button", { name: "שליחת ההזמנה" }).tap();
  await expect(drawer(page).getByRole("alert")).toContainText("כבר לא פעיל ברווחית");
  expect(s.orders).toEqual([]);
  await done();
});

test("a customer sees none of it, and his minimum stays", async ({ browser, baseURL }) => {
  const s = new Server();
  s.shop = newShop();
  const { page, done } = await open(browser, baseURL, s);
  await expect(page.getByText(/מינימום הזמנה: ₪/)).toBeVisible();
  await expect(box(page)).toHaveCount(0);
  await openCart(page);
  await expect(drawer(page).getByRole("button", { name: "שליחת הזמנה למנהל" })).toBeDisabled();
  await expect(drawer(page).getByRole("region", { name: "לקוח ההזמנה" })).toHaveCount(0);
  expect(s.searches).toEqual([]);
  await done();
});

test("management: Rivhit is down, an old order gets its customer and goes", async ({ browser, baseURL }) => {
  const s = new Server();
  s.state = { down: true, down_since: new Date(Date.now() - 3600_000).toISOString(), waiting: 2 };
  s.orders = [{ id: "00000001-2222-3333-4444-555555555555", user_id: USER.id, status: "new", total: 114, note: "", created_at: new Date().toISOString(), business_name: "כרם טויס", contact_name: "אבי", contact_phone: "", contact_email: "",
    rivhit_doc_id: null, rivhit_error: "Document.New: HTTP 504: x", push_state: null, rivhit_customer_id: null, order_items: [{ id: "i", product_name: CAR.name, product_sku: "1", unit_price: 38, quantity: 3 }] }];
  const { page, done } = await open(browser, baseURL, s, {}, "admin/");
  await expect(page.getByTestId("rivhit-down")).toContainText("2 הזמנות שמורות וייכנסו לשם לבד");
  const p = page.getByTestId("push-00000001");
  await expect(p).toContainText("אין אישור מרווחית");
  await expect(p).not.toContainText("504");
  await p.getByRole("button", { name: "בחירת לקוח" }).tap();
  await p.getByRole("searchbox").fill("עכו");
  await p.getByRole("button", { name: "קיוסק עכו" }).tap();
  await expect(page.locator("main")).toContainText("קיוסק עכו");
  expect(s.set).toEqual([{ p_order: s.orders[0].id, p_customer: 302 }]);
  await expect(p.getByRole("button", { name: "החלפת לקוח" })).toBeVisible();
  s.push = () => { Object.assign(s.orders[0], { push_state: "unsure", rivhit_error: "x" }); return [200, { ok: true, waiting: true, state: "unsure" }]; };
  await p.getByRole("button", { name: "בדיקה ושליחה" }).tap();
  await expect(p).toContainText("אין צורך להקליד אותה שוב");
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(0);
  await noSideways(page);
  await done();
});
