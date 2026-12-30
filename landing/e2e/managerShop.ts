// A manager who writes an order, on a pretend server: the customers, what they bought, and what he sent. (ordersFor and orderSafe.)
import { expect, devices, type Browser, type Page, type Route } from "@playwright/test";
import { bootstrapAnswer, mockSupabase, newShop, PRODUCTS, PROFILE, seedSession } from "./mockSupabase";

export const card = (rivhit_id: number, name: string, more = {}) => ({ rivhit_id, name, city: "חיפה", phone: "050-7654321", discount_percent: 0, user_id: null as string | null, last_order_at: null, ...more });
export const DANA = "dddddddd-0000-4000-8000-000000000001";
export const LEGO = PRODUCTS[6], CAR = PRODUCTS[3]; // ₪60 in packs of 4 · ₪38
export const line = (p: typeof CAR, qty: number, price = p.price) => ({ qty, name: p.name, price, sku: p.sku, picture_link: p.picture_link, display_qty: p.display_qty, display_name: p.display_name });

export class Server {
  cards = [card(301, "צעצועי הצפון", { discount_percent: 10, user_id: DANA }), card(302, "קיוסק עכו", { phone: "" })];
  shop = newShop({ profile: { ...PROFILE, role: "manager", full_name: "אבי כרם", phone: "050-1112222" }, overrides: [{ product_id: CAR.id, user_id: DANA, price: 30 }] });
  orders: Record<string, unknown>[] = [];
  items: Record<string, unknown>[] = [];
  push: () => [number, unknown] = () => [200, { ok: true, doc_id: 8123 }];
  state = { down: false, down_since: null as string | null, waiting: 0 };
  searches: string[] = [];
  set: unknown[] = [];
  offline = false;
  /** His special prices, and the list of customers, come only after this. */
  pricesAfter = (): Promise<unknown> => Promise.resolve();
  listAfter: Promise<unknown> = Promise.resolve();
  /** After a reload the cart is what the site stored, and not the one that the test began with. */
  realCart = false;
  pricesFail = false;
  listFails = false;
  /** Of customer 301. null = the server has no answer. */
  before: { as_of: string | null; complete: boolean; products: Record<string, unknown[]> } | null = { as_of: null, complete: false, products: {} };
  buyers: unknown[] = [];
  asked: number[] = [];
}
export async function open(browser: Browser, baseURL: string | undefined, s: Server, cart: unknown = { [CAR.id]: line(CAR, 3) }, path = "catalog/", size?: { width: number; height: number }) {
  const { defaultBrowserType: _, ...phone } = devices["Pixel 7"];
  const context = await browser.newContext({ ...phone, ...(size ? { viewport: size, screen: size } : {}), baseURL, locale: "he-IL" });
  await mockSupabase(context, { rocket: true, shop: s.shop });
  const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await context.route(/\/rest\/v1\/price_overrides/, async (route) => { await s.pricesAfter(); return s.pricesFail ? json(route, 500, { code: "XX000", message: "x" }) : route.fallback(); });
  await context.route(/\/rpc\/(manager_customers|bought_before|bought_by|order_set_customer|rivhit_state|app_bootstrap|quotes_pending)$/, async (route) => {
    const name = route.request().url().split("/").pop(), body = route.request().postDataJSON() ?? {};
    if (s.offline) return route.abort();
    if (name === "rivhit_state") return json(route, 200, s.state);
    if (name === "quotes_pending") return json(route, 200, { corrections: [], alerts: [] });
    if (name === "app_bootstrap") return json(route, 200, bootstrapAnswer(s.shop, body.p_have));
    if (name === "bought_by") return json(route, 200, s.buyers);
    if (name === "bought_before") {
      s.asked.push(body.p_customer);
      return s.before ? json(route, 200, body.p_customer === 301 ? s.before : { as_of: null, complete: true, products: {} }) : json(route, 500, { code: "XX000", message: "x" });
    }
    if (name === "order_set_customer") {
      s.set.push(body);
      const o = s.orders.find((x) => x.id === body.p_order)!, c = s.cards.find((x) => x.rivhit_id === body.p_customer)!;
      Object.assign(o, { rivhit_customer_id: c.rivhit_id, customer_name: c.name });
      return json(route, 204, null);
    }
    s.searches.push(body.p_q);
    await s.listAfter;
    if (s.listFails) return json(route, 500, { code: "XX000", message: "x" });
    return json(route, 200, body.p_q ? s.cards.filter((c) => `${c.name} ${c.rivhit_id}`.includes(body.p_q)) : s.cards.filter((c) => c.last_order_at));
  });
  await context.route(/\/rest\/v1\/(orders|order_items)/, (route) => {
    const r = route.request(), body = r.postDataJSON?.() as Record<string, unknown> | Record<string, unknown>[] | null;
    if (r.method() === "POST" && r.url().includes("order_items")) { s.items.push(...(body as Record<string, unknown>[])); return json(route, 201, null); }
    if (r.method() === "POST") { const o = { id: `0000000${s.orders.length + 1}-2222-3333-4444-555555555555`, ...(body as object) }; s.orders.push(o); return json(route, 201, { id: o.id }); }
    if (r.method() === "GET" && r.url().includes("maybeSingle")) return json(route, 200, s.orders[0]);
    const id = new URL(r.url()).searchParams.get("id")?.slice(3);
    // What he changed is stored, or a list that is read again right after it would bring back the old one.
    if (r.method() === "PATCH") Object.assign(s.orders.find((o) => o.id === id) ?? {}, body);
    if (!id) return json(route, 200, s.orders);
    // As the real server: only the columns that were asked for. The status is not among those that are read back after sending.
    const one = s.orders.find((o) => o.id === id), cols = new URL(r.url()).searchParams.get("select");
    return json(route, 200, one ? (cols && /^[\w,]+$/.test(cols) ? Object.fromEntries(cols.split(",").map((c) => [c, one[c] ?? null])) : one) : null);
  });
  await context.route(/functions\/v1\/rivhit-push/, (route) => json(route, ...s.push()));
  await seedSession(context, cart, s.realCart);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(path);
  return { page, done: async () => { expect(errors).toEqual([]); await context.close(); } };
}
export const box = (page: Page) => page.getByRole("region", { name: "לקוח ההזמנה" });
/** The first step of an order. */
export const who = (page: Page) => page.getByRole("dialog", { name: "לאיזה לקוח ההזמנה?" });
export const drawer = (page: Page) => page.getByRole("dialog", { name: "עגלת הקניות" });
/** No person presses twice as fast as a test. A second tap on the same spot within 350 ms is dropped (lib/pad.ts), and a window that
 *  was closed takes its step out of the history a moment later. */
export const calm = async (page: Page) => { await page.waitForTimeout(400); await expect.poll(() => page.evaluate(() => (history.state as { ktStep?: number } | null)?.ktStep ?? 0)).toBe(0); };
export const pick = async (page: Page, within: ReturnType<typeof box>, q: string, name: string) => {
  await within.getByRole("button", { name: /בחירת לקוח|החלפה/ }).tap();
  await within.getByRole("searchbox").fill(q);
  await within.getByRole("button", { name }).tap();
  await expect(within.getByText("הזמנה עבור")).toBeVisible();
  await expect(within.getByRole("searchbox")).toHaveCount(0);
};
export const finish = (page: Page) => page.getByRole("navigation", { name: "הסרגל התחתון" }).getByRole("button", { name: /^סיום הזמנה/ });
export const openCart = (page: Page) => finish(page).tap();
export const price = (page: Page, id: string) => page.locator(`[data-pid="${id}"]`);
export const noSideways = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

export const tile = (page: Page, id: string) => price(page, id).locator("button[aria-haspopup=dialog]");
export const times = (page: Page) => page.getByRole("dialog", { name: /^קניות קודמות/ });

export const percent = async (page: Page, within: ReturnType<typeof drawer> | Page, n: string) => {
  const p = within.getByRole("region", { name: "מחיר ההזמנה" });
  await p.getByRole("button", { name: /^מחיר/ }).tap();
  await p.getByLabel("הנחה לכל ההזמנה").fill(n);
  await p.getByRole("button", { name: "אישור" }).tap();
};
export const unit = (page: Page) => page.getByRole("region", { name: "מחיר בהזמנה הזאת" });
export const send = (page: Page) => drawer(page).getByRole("button", { name: "שליחת ההזמנה" });
/** The same button after the server corrected the order. */
export const sendNew = (page: Page) => drawer(page).getByRole("button", { name: "שליחה בסכום המעודכן" });
export const cents = (n: number) => Math.round(n * 100);
/** The sum on the screen, the sum of the order and the sum of its lines are one number. */
export const sameSum = async (s: Server, shown: string) => {
  const total = cents(Number(shown.replace(/[^\d.]/g, "")));
  expect(cents(s.orders[0].total as number)).toBe(total);
  expect(s.items.reduce((n, i) => n + cents((i.unit_price as number) * (i.quantity as number)), 0)).toBe(total);
};
export const sum = (page: Page) => drawer(page).getByText("סה״כ", { exact: true }).locator("xpath=following-sibling::span").innerText();
