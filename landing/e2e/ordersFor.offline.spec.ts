import { test, expect, devices, type Browser, type Page, type Route } from "@playwright/test";
import { bootstrapAnswer, mockSupabase, newShop, PRODUCTS, PROFILE, seedSession, USER } from "./mockSupabase";

// A manager orders for a customer, on a phone: first the products, and at the end, in the cart, for whom: any customer card of
// Rivhit or a new customer, any sum, that customer's prices or the manager's own. And what he is told while Rivhit does not
// answer. The rules of the database are in supabase/tests/.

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
  /** Of customer 301. null = the server has no answer. */
  before: { as_of: string | null; complete: boolean; products: Record<string, unknown[]> } | null = { as_of: null, complete: false, products: {} };
  buyers: unknown[] = [];
  asked: number[] = [];
}
async function open(browser: Browser, baseURL: string | undefined, s: Server, cart: unknown = { [CAR.id]: line(CAR, 3) }, path = "catalog/", size?: { width: number; height: number }) {
  const { defaultBrowserType: _, ...phone } = devices["Pixel 7"];
  const context = await browser.newContext({ ...phone, ...(size ? { viewport: size, screen: size } : {}), baseURL, locale: "he-IL" });
  await mockSupabase(context, { rocket: true, shop: s.shop });
  const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await context.route(/\/rpc\/(manager_customers|bought_before|bought_by|order_set_customer|rivhit_state|app_bootstrap|quotes_pending)$/, (route) => {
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
  await seedSession(context, cart);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(path);
  return { page, done: async () => { expect(errors).toEqual([]); await context.close(); } };
}
const box = (page: Page) => page.getByRole("region", { name: "לקוח ההזמנה" });
/** The first step of an order. */
const who = (page: Page) => page.getByRole("dialog", { name: "לאיזה לקוח ההזמנה?" });
const drawer = (page: Page) => page.getByRole("dialog", { name: "עגלת הקניות" });
const pick = async (page: Page, within: ReturnType<typeof box>, q: string, name: string) => {
  await within.getByRole("button", { name: /בחירת לקוח|החלפה/ }).tap();
  await within.getByRole("searchbox").fill(q);
  await within.getByRole("button", { name }).tap();
  await expect(within.getByText("הזמנה עבור")).toBeVisible();
  await expect(within.getByRole("searchbox")).toHaveCount(0);
};
const finish = (page: Page) => page.getByRole("navigation", { name: "הסרגל התחתון" }).getByRole("button", { name: /^סיום הזמנה/ });
const openCart = (page: Page) => finish(page).tap();
const price = (page: Page, id: string) => page.locator(`[data-pid="${id}"]`);
const noSideways = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test("a customer is chosen: his prices everywhere, a small sum goes, and the order is his", async ({ browser, baseURL }) => {
  const s = new Server();
  const { page, done } = await open(browser, baseURL, s);
  await expect(price(page, LEGO.id)).toContainText("₪60.00");
  await expect(page.getByText(/מינימום הזמנה: ₪/)).toHaveCount(0);
  // While he chooses products nothing says for whom, and no sum stands on the screen: only how many products there are.
  await expect(finish(page)).toHaveAccessibleName("סיום הזמנה (מוצר אחד)");
  await expect(finish(page)).toHaveText(/🛒1סיום הזמנה/);
  await expect(box(page)).toHaveCount(0);
  await expect(page.getByText("₪114.00")).toHaveCount(0);
  await openCart(page);
  const d = drawer(page);
  await expect(d).toContainText("סה״כ: ₪114.00");
  await pick(page, box(page), "הצפון", "צעצועי הצפון");
  await expect(box(page).getByRole("status")).toHaveText("המחירים עודכנו לפי ההנחה של צעצועי הצפון (10%).");
  await noSideways(page);
  // Back to the list for one more look: his prices, and still not his name.
  await page.goBack();
  await expect(price(page, LEGO.id)).toContainText("₪54.00");
  await expect(price(page, CAR.id)).toContainText("₪30.00");
  await expect(page.getByText("צעצועי הצפון")).toHaveCount(0);
  await openCart(page);
  await expect(d).toContainText("סה״כ: ₪90.00");
  await expect(d.getByRole("progressbar")).toHaveCount(0);
  await expect(d.getByLabel("שם איש קשר")).toHaveValue("צעצועי הצפון");
  await expect(d.getByLabel("טלפון", { exact: true })).toHaveCount(0); // his goes along by itself
  await d.getByRole("button", { name: "שליחת ההזמנה" }).tap();
  await expect(page.getByRole("heading", { name: "ההזמנה נשמרה!" })).toBeVisible();
  await expect(page.locator("main")).toContainText("ההזמנה של צעצועי הצפון שמורה.");
  await expect(page.locator("main")).toContainText("נכנסה לרווחית, הצעת מחיר 8123");
  expect(s.orders).toHaveLength(1);
  expect(s.orders[0]).toMatchObject({ user_id: USER.id, rivhit_customer_id: 301, business_name: "צעצועי הצפון", contact_phone: "050-7654321", contact_email: "", total: 90 });
  expect(s.items).toMatchObject([{ product_id: CAR.id, unit_price: 30, quantity: 3 }]);
  // Nothing was changed by hand, and then the order is written as it always was.
  expect(Object.keys(s.items[0])).not.toContain("manual_price");
  expect(Object.keys(s.orders[0])).not.toContain("new_customer");
  // The next order is not for him by accident: it begins with the question for whom.
  await page.getByRole("button", { name: "להזמנה נוספת" }).tap();
  await who(page).getByRole("button", { name: "בלי לקוח בינתיים" }).tap();
  await expect(price(page, CAR.id)).toContainText("₪38.00");
  await price(page, CAR.id).getByRole("button", { name: /^הוספה/ }).tap();
  await page.keyboard.type("1");
  await page.keyboard.press("Enter");
  await openCart(page);
  await expect(box(page)).toContainText("לאיזה לקוח ההזמנה?");
  await done();
});

test("a new order asks for whom, once: then his last purchase and his prices stand on every product, and his name does not", async ({ browser, baseURL }) => {
  const s = new Server();
  s.cards[0].last_order_at = "2026-12-20T10:00:00Z" as never;
  s.before = { as_of: null, complete: true, products: { [CAR.id]: [["invoice", "2026-11-03", 144, 26]] } };
  for (const size of [undefined, { width: 800, height: 1280 }]) {
    const { page, done } = await open(browser, baseURL, s, {}, "", size);
    const mark = page.getByRole("button", { name: /^(הלקוח נבחר|לאיזה לקוח\?)/ });
    await page.locator("main").getByRole("link", { name: /הזמנה חדשה/ }).tap();
    // The last customers are here at once, and no keyboard covers them.
    const his = who(page).getByRole("button", { name: /צעצועי הצפון/ });
    await expect(his).toBeVisible();
    await expect(who(page).getByRole("searchbox")).not.toBeFocused();
    for (const x of await who(page).getByRole("button").all()) expect((await x.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    await noSideways(page);
    await his.tap();
    await expect(who(page)).toHaveCount(0);
    await expect(price(page, CAR.id).locator("button[aria-haspopup=dialog]")).toHaveText("קנה 3.11.26144 יח׳ · ₪26.00");
    await expect(price(page, CAR.id)).toContainText("₪30.00");
    await expect(page.getByText("צעצועי הצפון")).toHaveCount(0);
    await expect(mark).toHaveText(/הלקוח נבחר/);
    await noSideways(page);
    // Another one, from the mark, and then none.
    await mark.tap();
    await expect(who(page).getByRole("button", { name: "להמשיך עם צעצועי הצפון" })).toBeVisible();
    await who(page).getByRole("searchbox").fill("עכו");
    await who(page).getByRole("button", { name: /קיוסק עכו/ }).tap();
    await expect(price(page, CAR.id)).toContainText("₪38.00");
    await expect(mark).toHaveText(/הלקוח נבחר/);
    await mark.tap();
    await who(page).getByRole("button", { name: "בלי לקוח בינתיים" }).tap();
    await expect(mark).toHaveText(/לאיזה לקוח\?/);
    // From the menu, on the very page that it leads to; and a customer nobody knows yet.
    const again = async () => { await page.getByRole("button", { name: "הזמנות, מסכים" }).tap(); await page.getByRole("navigation", { name: "תפריט הניהול" }).getByRole("link", { name: /הזמנה חדשה/ }).tap(); };
    await again();
    await who(page).getByRole("button", { name: "לקוח חדש" }).tap();
    await who(page).getByLabel(/שם הלקוח/).fill("חנות חדשה");
    await who(page).getByRole("button", { name: "שמירת הלקוח" }).tap();
    await expect(mark).toHaveText(/הלקוח נבחר/);
    // In the middle of an order it is not asked again.
    await price(page, CAR.id).getByRole("button", { name: /^הוספה/ }).tap();
    await page.keyboard.type("2");
    await page.keyboard.press("Enter");
    await again();
    await expect(page.getByRole("button", { name: "הזמנות, מסכים" })).toHaveAttribute("aria-expanded", "false");
    await expect(who(page)).toHaveCount(0);
    await done();
  }
});

test("a quantity is typed: the field is empty and has the cursor, on the card, in the cart and on the product", async ({ browser, baseURL }) => {
  const { page, done } = await open(browser, baseURL, new Server(), {});
  const card = price(page, CAR.id), add = card.getByRole("button", { name: /^הוספה/ }), field = card.getByRole("textbox", { name: /^כמות/ });
  await add.tap();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("");
  // He thinks again: nothing is in the order.
  await field.blur();
  await expect(add).toBeVisible();
  await add.tap();
  await page.keyboard.type("24");
  await page.keyboard.press("Enter");
  await expect(field).toHaveValue("24");
  // A tap on the number, and the next one is typed over it. Left alone, the old one is back.
  await field.tap();
  await expect(field).toHaveValue("");
  await field.blur();
  await expect(field).toHaveValue("24");
  // "+" while the field is still empty counts.
  await price(page, LEGO.id).getByRole("button", { name: /^הוספה/ }).tap();
  await price(page, LEGO.id).getByRole("button", { name: /^עוד/ }).tap();
  await expect(price(page, LEGO.id).getByRole("textbox", { name: /^כמות/ })).not.toHaveValue("");
  // At the end no number of a telephone is asked for, and a press on a product leads to it.
  await finish(page).tap();
  const d = drawer(page);
  await expect(d.getByLabel("שם איש קשר")).toBeVisible();
  await expect(d.getByLabel("טלפון", { exact: true })).toHaveCount(0);
  await d.getByRole("button", { name: `למוצר ${CAR.name}` }).tap();
  await expect(page).toHaveURL(new RegExp(`orders/product/\\?id=${CAR.id}`));
  await expect(page.locator("main")).toContainText("כבר בהזמנה: 24 יח׳");
  await page.getByRole("textbox", { name: "כמות", exact: true }).tap();
  await page.keyboard.type("6");
  await page.getByRole("button", { name: "הוספה להזמנה" }).tap();
  await expect(page.locator("main")).toContainText("(30 בעגלה)");
  await done();
});

test("a search inside a category, with the keyboard of the tablet open: where it looks and a whole row of products are above it", async ({ browser, baseURL }) => {
  const s = new Server();
  s.before = { as_of: null, complete: true, products: Object.fromEntries(PRODUCTS.map((p) => [p.id, [["invoice", "2026-11-03", 144, 26]]])) };
  const { page, done } = await open(browser, baseURL, s, {}, "catalog/", { width: 800, height: 1280 });
  await page.getByRole("button", { name: /^לאיזה לקוח/ }).tap();
  await who(page).getByRole("searchbox").fill("הצפון");
  await who(page).getByRole("button", { name: /צעצועי הצפון/ }).tap();
  // A name of an ordinary length and in packs: the highest cards there are.
  await page.getByRole("button", { name: /^עוד \d+ קטגוריות/ }).tap();
  await page.getByRole("group", { name: "סינון לפי קטגוריה" }).getByRole("button", { name: /^לגו מותגים/ }).tap();
  await page.getByRole("searchbox", { name: /חיפוש מוצר/ }).tap();
  await page.keyboard.type("לגו");
  await expect(page.getByText(/מחפשים רק ב/)).toBeVisible();
  // It takes at most 45% of the screen.
  const free = 1280 * 0.55, end = async (l: ReturnType<typeof price>) => { const b = (await l.boundingBox())!; expect(b.y).toBeGreaterThanOrEqual(0); return b.y + b.height; };
  expect(await end(page.getByText(/מחפשים רק ב/))).toBeLessThan(free);
  expect(await end(price(page, LEGO.id))).toBeLessThan(free);
  await done();
});

test("without a customer nothing goes, and he is chosen right in the cart", async ({ browser, baseURL }) => {
  const s = new Server();
  const { page, done } = await open(browser, baseURL, s);
  await openCart(page);
  const d = drawer(page), inCart = d.getByRole("region", { name: "לקוח ההזמנה" });
  await expect(inCart).toContainText("לאיזה לקוח ההזמנה?");
  // The button at the end asks right there.
  await d.getByRole("button", { name: "בחרו לקוח ושלחו" }).tap();
  await expect(who(page)).toBeVisible();
  // Escape closes the question and not the cart behind it.
  await page.keyboard.press("Escape");
  await expect(who(page)).toHaveCount(0);
  await expect(d).toBeVisible();
  expect(s.orders).toEqual([]);
  // A customer without an account and without a phone number: his order goes too, and not with the manager's number.
  await pick(page, inCart, "עכו", "קיוסק עכו");
  await d.getByRole("button", { name: "שליחת ההזמנה" }).tap();
  await expect(page.locator("main")).toContainText("ההזמנה של קיוסק עכו שמורה.");
  expect(s.orders[0]).toMatchObject({ rivhit_customer_id: 302, contact_phone: "", total: 114 });
  await done();
});

test("a long order: the customer stands first, and the sum and the button to send are in sight all the time", async ({ browser, baseURL }) => {
  const s = new Server();
  const long = Object.fromEntries(PRODUCTS.map((p) => [p.id, line(p, 60)]));
  for (const size of [undefined, { width: 800, height: 1280 }]) {
    s.orders = [];
    const { page, done } = await open(browser, baseURL, s, long, "catalog/", size);
    await page.locator("button:visible").filter({ hasText: "סיום הזמנה" }).tap();
    const d = drawer(page), go = d.getByRole("button", { name: /^(בחרו לקוח ושלחו|שליחת ההזמנה)$/ });
    await expect(box(page)).toBeInViewport({ ratio: 1 });
    await expect(go).toBeInViewport({ ratio: 1 });
    await expect(d.getByText("סה״כ", { exact: true })).toBeInViewport({ ratio: 1 });
    expect(await d.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeGreaterThan(300);
    // The pad of the last line ends above them, and the last line can be brought above them too.
    const last = d.getByRole("textbox", { name: /^כמות/ }).last();
    await last.scrollIntoViewIfNeeded();
    await last.tap();
    const pad = (await page.getByRole("group", { name: "לוח מספרים" }).boundingBox())!, sum = (await d.getByText("סה״כ", { exact: true }).boundingBox())!;
    expect(pad.y + pad.height).toBeLessThanOrEqual(sum.y);
    await page.getByRole("group", { name: "לוח מספרים" }).getByRole("button", { name: /^אישור/ }).tap();
    await go.tap();
    await who(page).getByRole("searchbox").fill("עכו");
    await who(page).getByRole("button", { name: /קיוסק עכו/ }).tap();
    await expect(go).toHaveText("שליחת ההזמנה");
    await noSideways(page);
    await go.tap();
    await expect(page.locator("main")).toContainText("ההזמנה של קיוסק עכו שמורה.");
    expect(s.orders[0]).toMatchObject({ rivhit_customer_id: 302 });
    await done();
  }
});

test("Rivhit does not answer: he is told that it is kept and not to type it again", async ({ browser, baseURL }) => {
  const s = new Server();
  s.push = () => [200, { ok: true, waiting: true, state: "unsure" }];
  const { page, done } = await open(browser, baseURL, s);
  await openCart(page);
  await pick(page, box(page), "הצפון", "צעצועי הצפון");
  await drawer(page).getByRole("button", { name: "שליחת ההזמנה" }).tap();
  await expect(page.locator("main")).toContainText("ההזמנה שמורה ותיכנס לשם לבד. אין צורך להקליד אותה שוב.");
  await done();
});

test("his discount changed since: the new prices are shown before anything goes", async ({ browser, baseURL }) => {
  const s = new Server();
  const { page, done } = await open(browser, baseURL, s, { [LEGO.id]: line(LEGO, 4) });
  await openCart(page);
  await pick(page, box(page), "הצפון", "צעצועי הצפון");
  s.cards[0].discount_percent = 20;
  const d = drawer(page), send = d.getByRole("button", { name: "שליחת ההזמנה" });
  await expect(d).toContainText("סה״כ: ₪216.00");
  await send.tap();
  await expect(d.getByRole("alert")).toContainText("המחיר התעדכן");
  expect(s.orders).toEqual([]);
  await expect(d).toContainText("סה״כ: ₪192.00");
  await send.tap();
  await expect.poll(() => s.items.length).toBe(1); // the lines go after the order
  expect(s.orders).toHaveLength(1);
  expect(s.items).toMatchObject([{ unit_price: 48, quantity: 4 }]);
  await done();
});

test("the choice is kept over a reload, and a card that was closed is said", async ({ browser, baseURL }) => {
  const s = new Server();
  const { page, done } = await open(browser, baseURL, s);
  await openCart(page);
  await pick(page, box(page), "הצפון", "צעצועי הצפון");
  await page.reload();
  // The cart opens again by itself, as it was.
  await expect(box(page)).toContainText("צעצועי הצפון");
  await expect(price(page, CAR.id)).toContainText("₪30.00");
  s.cards = s.cards.slice(1);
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
  await expect(page.getByRole("region", { name: "מחיר ההזמנה" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "תפריט הניהול" })).toHaveCount(0);
  await page.getByRole("button", { name: "העגלה (3\u00a0יח׳) · ₪114.00" }).last().tap();
  await expect(drawer(page).getByRole("button", { name: "שליחת הזמנה למנהל" })).toBeDisabled();
  await expect(drawer(page).getByRole("button", { name: /שינוי המחיר/ })).toHaveCount(0);
  await expect(drawer(page).getByRole("region", { name: "לקוח ההזמנה" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /מה קנה קודם|שינוי המחיר/ })).toHaveCount(0);
  expect(s.asked).toEqual([]);
  expect(s.searches).toEqual([]);
  await done();
});

// ----------------------------------------------------------------------- a small number pad of our own, and no opening by mistake --

test("the number pad: small, beside the product, it writes like a keyboard, and the device opens none", async ({ browser, baseURL }) => {
  const { page, done } = await open(browser, baseURL, new Server(), {});
  const pad = page.getByRole("group", { name: "לוח מספרים" }), key = (k: string) => pad.getByRole("button", { name: k, exact: true });
  const card = price(page, CAR.id), field = card.getByRole("textbox", { name: /^כמות/ });
  await expect(pad).toHaveCount(0);
  await card.getByRole("button", { name: /^הוספה/ }).tap();
  await expect(field).toHaveAttribute("inputmode", "none");
  await key("1").tap(); await key("4").tap(); await key("5").tap(); await key("מחיקה").tap(); await key("4").tap();
  await expect(field).toHaveValue("144");
  await expect(field).toBeFocused();
  const p = (await pad.boundingBox())!, c = (await card.boundingBox())!, w = page.viewportSize()!;
  // Beside the product, so he sees what he writes for; and no quarter of the screen.
  expect(p.x >= c.x + c.width || p.x + p.width <= c.x).toBe(true);
  expect(p.width * p.height).toBeLessThan((w.width * w.height) / 5);
  expect(p.x).toBeGreaterThanOrEqual(0);
  expect(p.x + p.width).toBeLessThanOrEqual(w.width);
  expect(p.y + p.height).toBeLessThanOrEqual((await page.getByRole("navigation", { name: "הסרגל התחתון" }).boundingBox())!.y);
  await noSideways(page);
  await pad.getByRole("button", { name: /^אישור/ }).tap();
  await expect(pad).toHaveCount(0);
  await expect(field).toHaveValue("144");
  // A price has a point in it, and what stood there is replaced.
  await card.getByRole("button", { name: /^שינוי המחיר/ }).tap();
  for (const k of ["2", ".", "5"]) await key(k).tap();
  await pad.getByRole("button", { name: /^אישור/ }).tap();
  await expect(card).toContainText("₪2.50");
  // In the cart too, over the page that is open there.
  await openCart(page);
  await drawer(page).getByRole("textbox", { name: /^כמות/ }).tap();
  await key("3").tap(); await key("00").tap();
  await pad.getByRole("button", { name: /^אישור/ }).tap();
  await expect(drawer(page)).toContainText("סה״כ: ₪750.00");
  await done();
});

test("the next product is one press away: \"הבא\" stores the quantity, empties the search and has the cursor in it", async ({ browser, baseURL }) => {
  for (const size of [undefined, { width: 800, height: 1280 }]) {
    const { page, done } = await open(browser, baseURL, new Server(), {}, "catalog/", size);
    const pad = page.getByRole("group", { name: "לוח מספרים" }), search = page.getByRole("searchbox", { name: /חיפוש מוצר/ }), next = pad.getByRole("button", { name: /^הבא/ });
    await search.tap();
    await page.keyboard.type("מרוצים");
    await price(page, CAR.id).getByRole("button", { name: /^הוספה/ }).tap();
    for (const k of ["1", "2"]) await pad.getByRole("button", { name: k, exact: true }).tap();
    expect((await next.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await next.tap();
    await expect(pad).toHaveCount(0);
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("");
    await expect(search).toBeInViewport({ ratio: 1 });
    await page.keyboard.type("לגו");
    await expect(price(page, LEGO.id)).toBeInViewport();
    // He writes nothing for it: the words stay, whatever he presses.
    await price(page, LEGO.id).getByRole("button", { name: /^הוספה/ }).tap();
    await next.tap();
    await expect(search).toHaveValue("לגו");
    // With "אישור" the list stays as it is, and a press on the field empties it.
    await price(page, LEGO.id).getByRole("button", { name: /^הוספה/ }).tap();
    await pad.getByRole("button", { name: "8", exact: true }).tap();
    await pad.getByRole("button", { name: /^אישור/ }).tap();
    await expect(search).toHaveValue("לגו");
    await search.tap();
    await expect(search).toHaveValue("");
    await expect(price(page, CAR.id).getByRole("textbox", { name: /^כמות/ })).toHaveValue("12");
    // A price is not the end of a product.
    await price(page, CAR.id).getByRole("button", { name: /^שינוי המחיר/ }).tap();
    await expect(pad).toBeVisible();
    await expect(next).toHaveCount(0);
    await done();
  }
});

test("a touch on the photo or the name of a product opens nothing: only the button in its corner does", async ({ browser, baseURL }) => {
  const { page, done } = await open(browser, baseURL, new Server(), {});
  const card = price(page, CAR.id);
  await card.locator("img, [role=img], span").first().tap({ position: { x: 5, y: 5 } });
  await card.getByRole("heading").tap();
  await page.waitForTimeout(300);
  await expect(page).toHaveURL(/catalog\/$/);
  await card.getByRole("link", { name: `פרטים על ${CAR.name}` }).tap();
  await expect(page.getByRole("heading", { level: 1, name: CAR.name })).toBeVisible();
  await done();
});

// ----------------------------------------------------------------------------------- what he bought before, on every product --

const tile = (page: Page, id: string) => price(page, id).locator("button[aria-haspopup=dialog]");
const times = (page: Page) => page.getByRole("dialog", { name: /^קניות קודמות/ });

test("in the place of the carton: when he bought it, how many and at what price, and that price is taken with one press", async ({ browser, baseURL }) => {
  const s = new Server();
  s.before = { as_of: null, complete: false, products: { [CAR.id]: [["order", "2026-12-20", 24, 27.5], ["invoice", "2026-11-03", 144, 26]] } };
  s.buyers = [{ customer: 301, name: "צעצועי הצפון", kind: "order", day: "2026-12-20", quantity: 24, price: 27.5 }, { customer: 309, name: "עולם הילד", kind: "invoice", day: "2026-10-01", quantity: 1200, price: 25 }];
  const { page, done } = await open(browser, baseURL, s, {});
  await expect(price(page, CAR.id).getByRole("button", { name: /^\+? ?קרטון/ })).toHaveCount(0);
  // Nobody was chosen yet: the same place asks for him.
  await expect(tile(page, CAR.id)).toHaveText("מה קנה קודם?בחירת לקוח");
  expect(s.asked).toEqual([]);
  await tile(page, CAR.id).tap();
  await times(page).getByRole("searchbox").fill("הצפון");
  await times(page).getByRole("button", { name: /צעצועי הצפון/ }).tap();
  const his = times(page).getByRole("region", { name: "הקניות שלו" });
  await expect(his.getByRole("listitem")).toHaveCount(2);
  await expect(his.getByRole("listitem").first()).toContainText("20.12.2026");
  await expect(his.getByRole("listitem").first()).toContainText("הזמנה מהאתר");
  await expect(his.getByRole("listitem").nth(1)).toContainText("144 יח׳ · ₪26.00");
  await his.getByRole("button", { name: "לתת עכשיו את המחיר ₪26.00" }).tap();
  await expect(his.getByRole("listitem").nth(1)).toContainText("✓ המחיר עכשיו");
  await times(page).getByRole("button", { name: "כל הלקוחות שקנו את המוצר" }).tap();
  await expect(times(page).getByRole("region", { name: "כל הלקוחות שקנו את המוצר" })).toContainText("עולם הילד");
  await noSideways(page);
  await times(page).getByRole("button", { name: "סגירה" }).tap();
  await expect(times(page)).toHaveCount(0);
  await expect(tile(page, CAR.id)).toHaveText("הזמין 20.12.2624 יח׳ · ₪27.50");
  await expect(price(page, CAR.id)).toContainText("₪26.00");
  await expect(price(page, CAR.id)).toContainText("מחיר ידני");
  // Not all his invoices were read, so nothing says that he never bought the other one.
  await expect(tile(page, LEGO.id)).toHaveText("קנייה קודמתאין עדיין נתון");
  expect(s.asked).toEqual([301]);
  await price(page, CAR.id).getByRole("button", { name: /^הוספה/ }).tap();
  await page.keyboard.type("10");
  await page.keyboard.press("Enter");
  await expect(tile(page, CAR.id)).toBeVisible();
  await openCart(page);
  await expect(drawer(page)).toContainText("סה״כ: ₪260.00");
  const inCart = drawer(page).getByRole("button", { name: /^הזמין 20\.12\.26/ });
  await inCart.tap();
  // Escape closes the window and not the cart behind it.
  await page.keyboard.press("Escape");
  await expect(times(page)).toHaveCount(0);
  await expect(drawer(page)).toBeVisible();
  await send(page).tap();
  await expect(page.locator("main")).toContainText("ההזמנה של צעצועי הצפון שמורה.");
  expect(s.items).toMatchObject([{ product_id: CAR.id, unit_price: 26, quantity: 10, manual_price: true }]);
  await done();
});

test("a price is changed right on the card and put back; an answer that did not come is asked for again", async ({ browser, baseURL }) => {
  const s = new Server();
  s.before = null;
  const { page, done } = await open(browser, baseURL, s, {});
  const card = price(page, CAR.id), field = card.getByRole("textbox", { name: /^מחיר ליחידה/ });
  await card.getByRole("button", { name: /^שינוי המחיר, ₪38\.00/ }).tap();
  await expect(field).toBeFocused();
  await field.fill("31,5");
  await field.press("Enter");
  await expect(card).toContainText("₪31.50");
  await expect(card).toContainText("מחיר ידני");
  await expect(price(page, LEGO.id)).toContainText("₪60.00");
  await expect(price(page, LEGO.id)).not.toContainText("מחיר ידני");
  await noSideways(page);
  await card.getByRole("button", { name: `החזרת המחיר הרגיל — ${CAR.name}` }).tap();
  await expect(card).toContainText("₪38.00");
  await expect(card).not.toContainText("מחיר ידני");
  await tile(page, LEGO.id).tap();
  await times(page).getByRole("searchbox").fill("הצפון");
  await times(page).getByRole("button", { name: /צעצועי הצפון/ }).tap();
  await expect(times(page)).toContainText("הקניות לא נטענו");
  await times(page).getByRole("button", { name: "סגירה" }).tap();
  await expect(tile(page, CAR.id)).toHaveText("הקניות לא נטענוניסיון נוסף");
  s.before = { as_of: null, complete: true, products: {} };
  await tile(page, CAR.id).tap();
  await expect(tile(page, CAR.id)).toHaveText("לא קנה את זהאין קנייה קודמת");
  await done();
});

// --------------------------------------------------------------------------------------- prices of this order only --

const percent = async (page: Page, within: ReturnType<typeof drawer> | Page, n: string) => {
  const p = within.getByRole("region", { name: "מחיר ההזמנה" });
  await p.getByRole("button", { name: /^מחיר/ }).tap();
  await p.getByLabel("הנחה לכל ההזמנה").fill(n);
  await p.getByRole("button", { name: "אישור" }).tap();
};
const unit = (page: Page) => page.getByRole("region", { name: "מחיר בהזמנה הזאת" });
const send = (page: Page) => drawer(page).getByRole("button", { name: "שליחת ההזמנה" });
const cents = (n: number) => Math.round(n * 100);
/** The sum on the screen, the sum of the order and the sum of its lines are one number. */
const sameSum = async (s: Server, shown: string) => {
  const total = cents(Number(shown.replace(/[^\d.]/g, "")));
  expect(cents(s.orders[0].total as number)).toBe(total);
  expect(s.items.reduce((n, i) => n + cents((i.unit_price as number) * (i.quantity as number)), 0)).toBe(total);
};
const sum = (page: Page) => drawer(page).getByText("סה״כ", { exact: true }).locator("xpath=following-sibling::span").innerText();

test("a percentage for the whole order and a price by hand: they stay over a reload and a customer, and are stored as they stand", async ({ browser, baseURL }) => {
  const s = new Server();
  const { page, done } = await open(browser, baseURL, s, { [CAR.id]: line(CAR, 3), [LEGO.id]: line(LEGO, 4) });
  const order = page.getByRole("region", { name: "מחיר ההזמנה" });
  await expect(order.getByRole("button")).toHaveText(/מחיר\s*רגיל/);
  await percent(page, page, "12.5");
  await expect(order).toContainText("הנחה של 12.5% לכל ההזמנה");
  await expect(price(page, LEGO.id)).toContainText("₪52.50");
  await expect(price(page, CAR.id)).toContainText("₪33.25");
  // The price of one product, at the top of its page.
  await price(page, CAR.id).getByRole("link").first().tap();
  await expect(unit(page).getByLabel("מחיר ליחידה")).toHaveValue("33.25");
  expect((await unit(page).boundingBox())!.y).toBeLessThan((await page.getByRole("heading", { level: 1 }).boundingBox())!.y - 300); // above the photo
  await unit(page).getByLabel("מחיר ליחידה").fill("20.1");
  await unit(page).getByLabel("מחיר ליחידה").press("Enter");
  await expect(unit(page)).toContainText("מחיר ידני");
  await expect(unit(page).getByRole("button", { name: "החזרה ל־₪33.25" })).toBeVisible();
  await noSideways(page);
  await page.reload();
  await expect(unit(page).getByLabel("מחיר ליחידה")).toHaveValue("20.10");
  await page.getByRole("link", { name: "הקטלוג" }).first().tap();
  await expect(price(page, CAR.id)).toContainText("₪20.10");
  await expect(price(page, CAR.id)).toContainText("מחיר ידני");
  await expect(order).toContainText("הנחה של 12.5% לכל ההזמנה");
  await openCart(page);
  // His 10% do not come on top of the 12.5, his special price is what they come off, and the price by hand stays.
  await pick(page, box(page), "הצפון", "צעצועי הצפון");
  await expect(box(page).getByRole("status")).toHaveText("המחירים נשארו לפי ההנחה של 12.5% שקבעתם להזמנה, במקום ההנחה הקבועה של צעצועי הצפון (10%).");
  await expect(drawer(page)).toContainText("סה״כ: ₪60.30");
  await expect(drawer(page)).toContainText("סה״כ: ₪210.00");
  const shown = await sum(page);
  await send(page).tap();
  await expect(page.locator("main")).toContainText("ההזמנה של צעצועי הצפון שמורה.");
  expect(s.items).toMatchObject([{ product_id: CAR.id, unit_price: 20.1, quantity: 3, manual_price: true }, { product_id: LEGO.id, unit_price: 52.5, quantity: 4, manual_price: true }]);
  await sameSum(s, shown);
  // The next order begins with the ordinary prices.
  await page.getByRole("button", { name: "להזמנה נוספת" }).tap();
  await who(page).getByRole("button", { name: "סגירה" }).tap();
  await expect(order.getByRole("button")).toHaveText(/מחיר\s*רגיל/);
  await expect(price(page, CAR.id)).toContainText("₪38.00");
  await expect(price(page, LEGO.id)).toContainText("₪60.00");
  await done();
});

test("in the cart: a price by hand is never \"changed\", another one is, and it can be put back", async ({ browser, baseURL }) => {
  const s = new Server();
  const { page, done } = await open(browser, baseURL, s, { [CAR.id]: line(CAR, 3), [LEGO.id]: line(LEGO, 4) });
  await openCart(page);
  const d = drawer(page), change = (p: typeof CAR) => d.getByRole("button", { name: new RegExp(`^שינוי המחיר, .* ליחידה — ${p.name.replace(/[/()]/g, "\\$&")}$`) });
  const field = d.getByRole("textbox", { name: /^מחיר ליחידה/ });
  await change(CAR).tap();
  await expect(field).toHaveValue("38.00");
  await field.fill("-5");
  await field.press("Enter");
  await expect(d.getByRole("alert")).toContainText("זה לא מחיר");
  await change(CAR).tap();
  await field.fill("0");
  await field.press("Enter");
  await expect(d).toContainText("סה״כ: ₪0.00");
  await d.getByRole("button", { name: `החזרת המחיר הרגיל — ${CAR.name}` }).tap();
  await expect(d).toContainText("סה״כ: ₪114.00");
  await expect(d.getByText("מחיר ידני")).toHaveCount(0);
  await change(CAR).tap();
  await field.fill("35,5");
  await field.press("Enter");
  await expect(d).toContainText("סה״כ: ₪106.50");
  await pick(page, box(page), "עכו", "קיוסק עכו");
  await expect(box(page).getByRole("status")).toBeEmpty(); // he has no discount: nothing changed
  // Both prices are others in Rivhit by now.
  s.shop.products = s.shop.products.map((p) => (p.id === CAR.id ? { ...p, price: 41 } : p.id === LEGO.id ? { ...p, price: 61 } : p));
  await send(page).tap();
  await expect(d.getByRole("alert")).toContainText(`המחיר התעדכן מאז שהוספתם לעגלה: ${LEGO.name}.`);
  await expect(d.getByRole("alert")).not.toContainText(CAR.name);
  expect(s.orders).toEqual([]);
  await expect(d).toContainText("סה״כ: ₪106.50");
  const shown = await sum(page);
  await send(page).tap();
  await expect(page.locator("main")).toContainText("ההזמנה של קיוסק עכו שמורה.");
  expect(s.items).toMatchObject([{ product_id: CAR.id, unit_price: 35.5, manual_price: true }, { product_id: LEGO.id, unit_price: 61, manual_price: false }]);
  await sameSum(s, shown);
  await done();
});

test("odd percentages: every line in whole agorot, and the sum on the screen is the sum that is stored; 100 is a gift", async ({ browser, baseURL }) => {
  for (const [pct, unitCar] of [["7.77", 35.05], ["100", 0]] as const) {
    const s = new Server();
    const cart = Object.fromEntries(PRODUCTS.map((p, i) => [p.id, line(p, p.display_qty * (i + 1))]));
    const { page, done } = await open(browser, baseURL, s, cart);
    await openCart(page);
    await percent(page, drawer(page), pct);
    await expect(drawer(page).getByRole("region", { name: "מחיר ההזמנה" })).toContainText(`הנחה של ${pct}%`);
    await pick(page, box(page), "עכו", "קיוסק עכו");
    const shown = await sum(page);
    await send(page).tap();
    await expect.poll(() => s.items.length).toBe(PRODUCTS.length);
    expect(s.items.find((i) => i.product_id === CAR.id)).toMatchObject({ unit_price: unitCar, manual_price: true });
    expect(s.items.every((i) => Number.isInteger(Number(((i.unit_price as number) * 100).toFixed(6))))).toBe(true);
    await sameSum(s, shown);
    await done();
  }
});

test("a new customer: only the name must be there, and Rivhit may be down", async ({ browser, baseURL }) => {
  const s = new Server();
  s.state = { down: true, down_since: new Date().toISOString(), waiting: 1 };
  s.push = () => [200, { ok: true, waiting: true, state: "unsure" }];
  const { page, done } = await open(browser, baseURL, s);
  await openCart(page);
  const form = box(page).getByRole("form", { name: "לקוח חדש" }), save = form.getByRole("button", { name: "שמירת הלקוח" });
  await box(page).getByRole("button", { name: "לקוח חדש" }).tap();
  await form.getByLabel("עיר").fill("עפולה");
  await save.tap();
  await expect(form.getByRole("alert")).toHaveText("כתבו את שם הלקוח.");
  await form.getByLabel(/שם הלקוח/).fill("  חנות חדשה  ");
  await form.getByLabel(/ח\.פ\./).fill("123");
  await save.tap();
  await expect(form.getByRole("alert")).toContainText("9 ספרות");
  await form.getByLabel(/ח\.פ\./).fill("51-2345678");
  await form.getByLabel("טלפון").fill("050-0000000");
  await save.tap();
  await expect(box(page)).toContainText("חנות חדשה");
  await expect(box(page)).toContainText("לקוח חדש");
  // Kept like every choice.
  await page.reload();
  await expect(box(page)).toContainText("חנות חדשה");
  await noSideways(page);
  await send(page).tap();
  await expect(page.locator("main")).toContainText("ההזמנה של חנות חדשה שמורה.");
  await expect(page.locator("main")).toContainText("אין צורך להקליד אותה שוב.");
  expect(s.orders[0]).toMatchObject({ new_customer: { name: "חנות חדשה", phone: "050-0000000", city: "עפולה", vat_number: "512345678" }, business_name: "חנות חדשה", contact_phone: "050-0000000", total: 114 });
  expect(Object.keys(s.orders[0])).not.toContain("rivhit_customer_id");
  expect(s.items).toMatchObject([{ unit_price: 38, quantity: 3 }]);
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

test("management: an order that was typed again the next day says so, and does not go by one slip of the finger", async ({ browser, baseURL }) => {
  const s = new Server();
  const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const lines = (from: number, to: number) => PRODUCTS.slice(from, to).map((p, i) => ({ id: `${from}-${i}`, product_id: p.id, product_name: p.name, product_sku: "1", unit_price: p.price, quantity: 12 }));
  const row = (n: number, more: object) => ({ id: `0000000${n}-2222-3333-4444-555555555555`, user_id: USER.id, status: "new", total: 5000, note: "", created_at: at(1), business_name: "כרם טויס", contact_name: "אבי", contact_phone: "", contact_email: "",
    rivhit_doc_id: null, rivhit_error: null, push_state: null, rivhit_customer_id: null, order_items: lines(0, 5), ...more });
  s.orders = [row(2, { created_at: at(0), total: 6000, rivhit_customer_id: 301, customer_name: "צעצועי הצפון", push_state: "unsure", order_items: lines(0, 6) }), row(1, { rivhit_error: "Document.New: HTTP 504: x" })];
  let sent = 0;
  s.push = () => { sent++; return [200, { ok: true, waiting: true, state: "unsure" }]; };
  const { page, done } = await open(browser, baseURL, s, {}, "admin/");
  const old = page.getByTestId("push-00000001"), again = page.getByTestId("push-00000002");
  await expect(old.getByRole("note")).toContainText("אולי ההזמנה הזאת הוקלדה פעמיים");
  await expect(old.getByRole("note")).toContainText("צעצועי הצפון");
  await expect(old.getByRole("note")).toContainText("5 מתוך 5 המוצרים זהים");
  await expect(again.getByRole("note")).toHaveCount(0);
  await noSideways(page);
  const said: string[] = [];
  page.once("dialog", (d) => { said.push(d.message()); void d.dismiss(); });
  await old.getByRole("button", { name: "בדיקה ושליחה" }).tap();
  await expect.poll(() => said.length).toBe(1);
  expect(said[0]).toContain("פעמיים");
  expect(sent).toBe(0);
  page.once("dialog", (d) => void d.accept());
  await old.getByRole("button", { name: "בדיקה ושליחה" }).tap();
  await expect.poll(() => sent).toBe(1);
  // Cancelled: there is nothing left to say.
  await page.getByLabel("סטטוס הזמנה 00000001").selectOption("cancelled");
  await expect(old.getByRole("note")).toHaveCount(0);
  await done();
});
