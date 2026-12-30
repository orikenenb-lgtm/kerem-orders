import { expect, test, type Browser, type BrowserContext, type Page, type Route } from "@playwright/test";
import { bootstrapAnswer, KNOWN_REFS, newShop, PRODUCTS, PROFILE, projectRef, publicSnapshotAnswer, SESSION, USER, type Shop } from "./mockSupabase";

// What a walk over the shop found (December 2026), one test for each thing that was broken or was about money: typed
// quantities, sums, cartons, the cart and its back button, sending, "order again", ranges by price. OFFLINE, on a phone.

// --------------------------------------------------------------------------------------------------------- the server --

type Product = Shop["products"][number];
type Line = { qty: number; name: string; price: number; sku: string; picture_link: string; display_qty?: number; display_name?: string };
const make = (id: string, name: string, price: number, more: Partial<Product> = {}): Product => ({ ...PRODUCTS[2], id, name, price, category: "כדורים", sku: `69${id}`, ...more });
const pack = (n: number): Partial<Product> => ({ display_qty: n, sell_by: "display" });
const JELLY = make("jelly", "כדורי ג'לי 2000 יח ענק 40 יח", 10), CARDS = make("cards", "קלפי דרדסים 1/36 ק 2880", 1, pack(36)), BOOK = make("book", "חוברת צביעה ומדבקות סטיצ 1/12", 2, pack(12));
const BALL = make("ball", "כדור סל גרפיטי לבן מקצועי", 30, { category: "מותגים" }), CAR = make("car", "מכונית שלט מרוצים 72 יח", 38, { category: "מכוניות שלט" });
const ALL = [JELLY, CARDS, BOOK, BALL, CAR, make("doll", "בובה פיפי תינוקת מפוארת בקופסה 30 יח", 55, { category: "עגלות בובה" }), make("five", "סיכות לכדורים בבליסטר 600 יח", 5), make("six", "צמיד חיות בדיספלאי 1/12 ק 216", 5.5)];

type Order = Record<string, unknown> & { id: string; user_id: string; order_items: Record<string, unknown>[] };
class Db {
  shop: Shop;
  orders: Order[] = [];
  items: Record<string, unknown>[] = [];
  /** Answers that wait, and answers of our own, by "METHOD table". */
  late: Record<string, Promise<void> | undefined> = {};
  instead: Record<string, ((r: Route) => Promise<void>) | undefined> = {};
  calls: string[] = [];
  constructor(products: Product[] = ALL, more: Partial<Shop> = {}) {
    const n: Record<string, number> = {};
    for (const p of products) n[p.category] = (n[p.category] ?? 0) + 1;
    this.shop = newShop({ products, categories: Object.entries(n).map(([category, k]) => ({ category, n: k })), profile: { ...PROFILE }, ...more });
  }
  /** Keeps this answer back until the returned function is called. */
  hold(what: string): () => void { let go = () => {}; this.late[what] = new Promise((ok) => { go = ok; }); return go; }
  async answer(route: Route): Promise<void> {
    const r = route.request(), url = new URL(r.url()), table = url.pathname.split("/").pop()!, what = `${r.method()} ${table}`, q = url.searchParams;
    const say = (json: unknown, status = 200, headers = {}) => route.fulfill({ status, json, headers }).catch(() => undefined);
    this.calls.push(what);
    await this.late[what];
    if (this.instead[what]) return this.instead[what]!(route);
    if (url.pathname.includes("/auth/")) return say(SESSION);
    if (url.pathname.includes("/functions/")) return say({ ok: true });
    const mine = q.get("user_id")?.replace("eq.", ""), one = r.headers().accept?.includes("object");
    switch (table) {
      case "app_bootstrap": return say(bootstrapAnswer(this.shop, (r.postDataJSON() as { p_have?: string } | null)?.p_have));
      case "profiles": return say(one ? this.shop.profile : [this.shop.profile]);
      case "price_overrides": return say(this.shop.overrides);
      case "site_settings": return say(this.shop.settings);
      case "products": { const ids = q.get("id")?.slice(4, -1).split(",").map((x) => x.replace(/"/g, "")); return say(this.shop.products.filter((p) => !ids || ids.includes(p.id)).map((p) => ({ ...p, is_active: true }))); }
      case "orders":
        if (r.method() === "POST") { const o = { ...(r.postDataJSON() as object), id: `aaaaaaaa-0000-4000-8000-00000000000${this.orders.length}`, order_items: [], created_at: new Date().toISOString() } as unknown as Order; this.orders.push(o); return say({ id: o.id }, 201); }
        return say(this.orders.filter((o) => (!mine || o.user_id === mine) && (!q.get("select")?.includes("!inner") || o.order_items.length)));
      case "order_items": {
        const rows = r.postDataJSON() as Record<string, unknown>[];
        this.items.push(...rows);
        this.orders.find((o) => o.id === rows[0].order_id)?.order_items.push(...rows.map((x, i) => ({ id: `i${i}`, ...x })));
        return say(null, 201);
      }
      default: return say([]);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------- the phone --

const PHONE = { viewport: { width: 393, height: 786 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, locale: "he-IL" };
const COMPUTER = { viewport: { width: 1440, height: 900 }, locale: "he-IL" };
const REFS = [...new Set([projectRef(), ...KNOWN_REFS])];
const line = (p: Product, qty: number, price = p.price): Line => ({ qty, name: p.name, price, sku: p.sku, picture_link: p.picture_link, display_qty: p.display_qty, display_name: p.display_name });
type Phone = { page: Page; context: BrowserContext; done: () => Promise<void> };

/** Signed in some time ago. What is on the phone is written once, so a reload finds what the page left. */
async function phone(browser: Browser, baseURL: string | undefined, db: Db, cart: Record<string, Line> = {}, { device = PHONE as object, stored = {} as Record<string, string> } = {}): Promise<Phone> {
  const context = await browser.newContext({ ...device, baseURL, serviceWorkers: "block" });
  await context.route(/\.supabase\.co\//, (r) => db.answer(r));
  await context.route(/api\.rivhit\.co\.il|functions\/v1\/rivhit-img/, (r) => r.fulfill({ contentType: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg' width='480' height='480'><rect width='480' height='480' fill='#cde'/></svg>" }));
  const values: Record<string, string> = { kt_cart_v2: JSON.stringify(cart), ...stored };
  for (const ref of REFS) values[`sb-${ref}-auth-token`] = JSON.stringify(SESSION);
  await context.addInitScript((v) => { if (!localStorage.getItem("test_seeded")) { localStorage.setItem("test_seeded", "1"); for (const [k, x] of Object.entries(v)) localStorage.setItem(k, x); } }, values);
  const page = await context.newPage(), errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|manifest|Failed to load resource/i.test(m.text())) errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  return { page, context, done: async () => { expect(errors, errors.join("\n")).toEqual([]); await context.close(); } };
}

const card = (page: Page, p: Product) => page.locator(`.kt-card[data-pid="${p.id}"]`);
const cartOf = (page: Page) => page.evaluate(() => Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem("kt_cart_v2") ?? "{}") as Record<string, { qty: number }>).map(([id, l]) => [id, l.qty])));
const cartButton = (page: Page) => page.getByRole("button", { name: /^(🛒 )?העגלה/ });
const drawer = (page: Page) => page.getByRole("dialog", { name: "עגלת הקניות" });
const send = (page: Page) => drawer(page).getByRole("button", { name: "שליחת הזמנה למנהל" });
const alert = (page: Page) => drawer(page).getByRole("alert");
const sent = (page: Page) => page.getByRole("heading", { name: "ההזמנה נשלחה!" });
const quantity = (page: Page) => page.getByLabel("כמות", { exact: true });
const addButton = (page: Page) => page.getByRole("button", { name: /הוספה לעגלה/ });
const search = (page: Page) => page.locator("#kt-catalog-search");
const menu = async (page: Page, name: string) => { await page.getByRole("button", { name: "תפריט" }).tap(); await page.locator("header").getByRole("link", { name, exact: true }).tap(); };
/** As a person does it: the cursor at the end, and one key after the other. */
async function erase(page: Page, field = quantity(page)) { await field.focus(); await page.keyboard.press("End"); for (let i = 0; i < 5; i++) await page.keyboard.press("Backspace"); }

// ---------------------------------------------------------------------------------------------------- typed quantities --

test("the product page: nothing is chosen at first, the number can be erased, and 50 is 50, on the button and in the cart", async ({ browser, baseURL }) => {
  const x = await phone(browser, baseURL, new Db()), { page } = x;
  await page.goto("catalog/");
  await card(page, BALL).getByRole("link", { name: `פרטים על ${BALL.name}` }).tap();
  await expect(quantity(page)).toHaveValue("0");
  await expect(addButton(page)).toBeDisabled();
  await erase(page);
  await expect(quantity(page)).toHaveValue("");
  await expect(addButton(page), "an empty field is nothing").toBeDisabled();
  await page.keyboard.type("50");
  await expect(quantity(page)).toHaveValue("50");
  await expect(addButton(page)).toContainText("₪1,500.00");
  await addButton(page).tap();
  await expect(page.getByText("✓ נוסף לעגלה (50 בעגלה)")).toBeVisible();
  expect(await cartOf(page)).toEqual({ ball: 50 });
  // + and − go on from what was typed; what is no quantity is none.
  await page.getByRole("button", { name: "עוד", exact: true }).tap();
  await expect(quantity(page)).toHaveValue("51");
  await page.getByRole("button", { name: "פחות", exact: true }).tap();
  await page.getByRole("button", { name: "פחות", exact: true }).tap();
  await expect(quantity(page)).toHaveValue("49");
  for (const [typed, is, sum] of [["0", "0", "בחרו כמות"], ["", "0", "בחרו כמות"], ["1,200", "1200", "₪36,000.00"], ["050", "50", "₪1,500.00"], ["7 יח", "7", "₪210.00"], ["123456789", "99999", "₪2,999,970.00"]]) {
    await quantity(page).fill(typed);
    await quantity(page).blur();
    await expect(quantity(page), `"${typed}"`).toHaveValue(is);
    await expect(addButton(page), `"${typed}"`).toContainText(sum);
  }
  await x.done();
});

test("a product with a least quantity: + goes to it from nothing, and − from it back to nothing", async ({ browser, baseURL }) => {
  const x = await phone(browser, baseURL, new Db([{ ...BALL, min_order_qty: 6 }])), { page } = x;
  await page.goto(`product/?id=${BALL.id}`);
  await page.getByRole("button", { name: "עוד", exact: true }).tap();
  await expect(quantity(page)).toHaveValue("6");
  await page.getByRole("button", { name: "פחות", exact: true }).tap();
  await expect(quantity(page)).toHaveValue("0");
  await expect(addButton(page)).toBeDisabled();
  await x.done();
});

test("the product page of something sold in packs says so: 13 becomes 24, and why", async ({ browser, baseURL }) => {
  const x = await phone(browser, baseURL, new Db()), { page } = x;
  await page.goto(`product/?id=${BOOK.id}`);
  await expect(page.getByText("מארז = 12 יחידות, נמכר במארזים שלמים")).toBeVisible();
  await expect(quantity(page)).toHaveValue("0");
  await page.getByRole("button", { name: "עוד", exact: true }).tap();
  await expect(quantity(page), "a whole pack").toHaveValue("12");
  await erase(page);
  await page.keyboard.type("36");
  await expect(addButton(page)).toContainText("₪72.00");
  await erase(page);
  await page.keyboard.type("13");
  await expect(addButton(page), "what will be added").toContainText("₪48.00");
  await addButton(page).tap(); // straight from the field
  await expect(page.getByText("עיגלנו ל־24 יחידות — המוצר נמכר במארזים שלמים.")).toBeVisible();
  await expect(quantity(page)).toHaveValue("24");
  await expect(page.getByText("✓ נוסף לעגלה (24 בעגלה)")).toBeVisible();
  expect(await cartOf(page)).toEqual({ book: 24 });
  await page.getByRole("button", { name: "עוד", exact: true }).tap();
  await expect(quantity(page)).toHaveValue("36");
  await expect(page.getByText(/^עיגלנו/)).toHaveCount(0);
  // From the page of a product of its own too, the link leads into the open cart.
  await page.getByRole("link", { name: /למעבר לעגלה/ }).tap();
  await expect(drawer(page).getByText(BOOK.name)).toBeVisible();
  await x.done();
});

test("the carton button takes the carton, not the 2,000 balls inside; and four cartons of 2,880 are 11,520", async ({ browser, baseURL }) => {
  const x = await phone(browser, baseURL, new Db()), { page } = x;
  await page.goto("catalog/");
  const carton = (p: Product, name: string) => card(page, p).getByRole("button", { name: `${name} — ${p.name}` });
  await carton(JELLY, "קרטון (40)").tap();
  await expect(card(page, JELLY).getByLabel(`כמות — ${JELLY.name}`)).toHaveValue("40");
  await carton(CARDS, "קרטון (2,880)").tap();
  for (const units of ["5760", "8640", "11520"]) {
    await carton(CARDS, "+ קרטון (2,880)").tap();
    await expect(card(page, CARDS).getByLabel(`כמות — ${CARDS.name}`)).toHaveValue(units);
  }
  expect(await cartOf(page)).toEqual({ jelly: 40, cards: 11_520 });
  // Straight from the typed number to the button: that became whole packs, and nothing moved away from under the finger.
  await card(page, CARDS).getByLabel(`כמות — ${CARDS.name}`).fill("40");
  await carton(CARDS, "+ קרטון (2,880)").tap();
  await expect(card(page, CARDS).getByLabel(`כמות — ${CARDS.name}`)).toHaveValue("2952");
  await x.done();
});

// --------------------------------------------------------------------------------------------------------------- money --

test("a cart of exactly the minimum can be sent, one agora less cannot", async ({ browser, baseURL }) => {
  // 2 × 4.80 + 96 × 2.00 + 589 × 5.60 = 3,500.00, and 3499.9999999999995 when a computer just adds it up.
  const three = [make("a", "בובה בד קיטי וקלפים", 6), make("b", "כדור הפתעה עכביש", 2.5), make("c", "קלפי פוקימון שחור", 7)], cheap = make("d", "עט", 0.01);
  for (const [who, extra] of [["exactly", 0], ["one agora less", -1]] as const) {
    const db = new Db([...three, cheap], { profile: { ...PROFILE, discount_percent: 20 } });
    const cart: Record<string, Line> = { a: line(three[0], 2, 4.8), b: line(three[1], 96, 2), c: line(three[2], extra ? 588 : 589, 5.6) };
    if (extra) cart.d = line(cheap, 559, 0.01);
    const x = await phone(browser, baseURL, db, cart), { page } = x;
    await page.goto("catalog/");
    await expect(page.getByText(/^מינימום הזמנה: ₪3,500 · בעגלה: ₪3,499.99$/), who).toHaveCount(extra ? 1 : 0);
    await cartButton(page).tap();
    await expect(drawer(page).getByText(extra ? "עוד ₪0.01 למינימום ההזמנה" : "הגעתם למינימום ההזמנה 🎉")).toBeVisible();
    if (extra) await expect(send(page)).toBeDisabled();
    else {
      await send(page).tap();
      await expect(sent(page)).toBeVisible();
      expect(db.orders.map((o) => o.total)).toEqual([3500]);
    }
    await x.done();
  }
});

test("everything that changed is said by name before an order goes out", async ({ browser, baseURL }) => {
  const db = new Db(), { page, done } = await phone(browser, baseURL, db, { ball: line(BALL, 100), car: line(CAR, 100), five: line(ALL[6], 100), book: line(BOOK, 30) });
  await page.goto("catalog/");
  await cartButton(page).tap();
  await expect(send(page)).toBeEnabled();
  const change = (id: string, more: Partial<Product>) => { db.shop.products = db.shop.products.map((p) => (p.id === id ? { ...p, ...more } : p)); };
  db.shop.products = db.shop.products.filter((p) => p.id !== "five");
  change("ball", { price: 33 });
  await send(page).tap();
  const again = "בדקו את הסכום ולחצו שוב על ״שליחת הזמנה למנהל״.";
  await expect(alert(page)).toHaveText(`מוצר אחד כבר לא זמין והוסר מהעגלה: ${ALL[6].name}. המחיר התעדכן מאז שהוספתם לעגלה: ${BALL.name}. הכמות עודכנה למארזים שלמים: ${BOOK.name}. ${again}`);
  await expect(alert(page), "where he pressed").toBeInViewport({ ratio: 1 });
  await expect(send(page)).toBeInViewport();
  expect(await cartOf(page)).toEqual({ ball: 100, car: 100, book: 36 });
  // Now the cart is too small for an order. How much is missing is said by the line above, which goes along when he adds
  // something: in the message the number would be the old one.
  db.shop.products = db.shop.products.filter((p) => p.id !== "car");
  await send(page).tap();
  await expect(alert(page)).toHaveText(`מוצר אחד כבר לא זמין והוסר מהעגלה: ${CAR.name}. הסכום ירד מתחת למינימום. השלימו את העגלה ולחצו שוב על ״שליחת הזמנה למנהל״.`);
  await expect(drawer(page).getByText("עוד ₪128.00 למינימום ההזמנה")).toBeVisible();
  await drawer(page).getByLabel(`כמות — ${BALL.name}`).fill("120");
  await drawer(page).getByLabel(`כמות — ${BALL.name}`).press("Enter");
  db.shop.products = [CAR];
  await send(page).tap();
  await expect(alert(page)).toHaveText("כל המוצרים שהיו בעגלה כבר לא זמינים, והעגלה ריקה עכשיו. בחרו מוצרים אחרים בקטלוג.");
  expect(db.orders).toEqual([]);
  await done();
});

test("his special prices cannot be read at that moment: the ones he sees count, and the cart does not get the list price", async ({ browser, baseURL }) => {
  const db = new Db();
  db.shop.overrides = [{ product_id: BALL.id, user_id: USER.id, price: 20 }];
  const x = await phone(browser, baseURL, db, { ball: line(BALL, 200, 20) }), { page } = x;
  await page.goto("catalog/");
  await expect(card(page, BALL)).toContainText("מחיר מיוחד");
  await cartButton(page).tap();
  await expect(send(page)).toBeEnabled();
  db.instead["GET price_overrides"] = (r) => r.fulfill({ status: 400, json: { code: "XX000", message: "no" } });
  await send(page).tap();
  await expect(sent(page)).toBeVisible();
  expect(db.items).toMatchObject([{ unit_price: 20, quantity: 200 }]);
  await x.done();
});

test("ranges and sorting go by the price he pays: with 12% off, ₪4.40 is not in ₪5–10", async ({ browser, baseURL }) => {
  const db = new Db(ALL, { profile: { ...PROFILE, discount_percent: 12 } });
  db.shop.overrides = [{ product_id: CAR.id, user_id: USER.id, price: 1 }];
  const x = await phone(browser, baseURL, db), { page } = x;
  await page.goto("catalog/");
  const prices = () => page.locator(".kt-card[data-pid]").evaluateAll((all) => all.map((c) => Number(/₪([\d.]+)/.exec(c.textContent ?? "")![1])));
  const range = (name: string) => page.getByRole("group", { name: "סינון לפי מחיר" }).getByRole("button", { name, exact: true });
  await page.getByRole("button", { name: "סינון ומיון" }).tap();
  await range("פחות מ־₪5").tap();
  await expect.poll(async () => (await prices()).sort((a, b) => a - b)).toEqual([0.88, 1, 1.76, 4.4, 4.84]);
  await range("₪5–10").tap();
  await expect.poll(prices).toEqual([8.8]);
  await range("כל המחירים").tap();
  await page.locator("#kt-sort").selectOption("price_desc");
  await expect.poll(prices).toEqual([48.4, 26.4, 8.8, 4.84, 4.4, 1.76, 1, 0.88]);
  // An empty range says so, and leads back. (It said: "write only a part of the name".)
  await range("₪100+").tap();
  await expect(page.getByText("אין כאן מוצרים בטווח המחירים הזה.")).toBeVisible();
  await page.locator("main").getByRole("button", { name: "כל המחירים" }).last().tap();
  await expect(page.locator(".kt-card[data-pid]")).toHaveCount(ALL.length);
  await x.done();
});

// ------------------------------------------------------------------------------------------------------------ the cart --

test("the phone's back button closes the cart: he stays where he was, and what he typed counts", async ({ browser, baseURL }) => {
  const x = await phone(browser, baseURL, new Db(), { ball: line(BALL, 2), book: line(BOOK, 12) }), { page } = x;
  await page.goto("account/");
  await expect(page.getByText("עוד לא ביצעתם הזמנות.")).toBeVisible();
  await menu(page, "קטלוג");
  await cartButton(page).tap();
  await drawer(page).getByLabel("הערה להזמנה (לא חובה)").fill("לפני חמישי");
  await drawer(page).getByLabel(`כמות — ${BOOK.name}`).fill("30");
  await page.goBack();
  await expect(drawer(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/catalog\/$/);
  await expect(card(page, BALL)).toBeVisible();
  expect(await cartOf(page)).toEqual({ ball: 2, book: 36 });
  // Closed in any other way it leaves no step behind: one more "back" leads to the page before.
  for (const close of [() => drawer(page).getByRole("button", { name: "סגירת העגלה" }).tap(), () => page.keyboard.press("Escape"), () => page.touchscreen.tap(8, 400)]) {
    await cartButton(page).tap();
    await expect(drawer(page).getByLabel("הערה להזמנה (לא חובה)")).toHaveValue("לפני חמישי");
    await close();
    await expect(drawer(page)).toHaveCount(0);
    await expect(cartButton(page)).toBeFocused();
    await expect.poll(() => page.evaluate(() => (history.state as { ktCart?: string }).ktCart)).toBeUndefined();
  }
  await page.goBack();
  await expect(page.getByRole("heading", { name: "ההזמנות שלי" })).toBeVisible();
  await x.done();
});

test("loaded again while the cart is open (a phone does it to a page in the background): it is open again, and back closes it", async ({ browser, baseURL }) => {
  const x = await phone(browser, baseURL, new Db(), { ball: line(BALL, 2) }), { page } = x;
  await page.goto("account/");
  await expect(page.getByText("עוד לא ביצעתם הזמנות.")).toBeVisible();
  await menu(page, "קטלוג");
  await cartButton(page).tap();
  await expect(drawer(page)).toBeVisible();
  for (const again of [1, 2]) {
    await page.reload();
    await expect(drawer(page).getByText(BALL.name), `loaded again, ${again}`).toBeVisible();
  }
  await page.goBack();
  await expect(drawer(page)).toHaveCount(0);
  await expect(card(page, BALL)).toBeVisible();
  // No step is left behind, and a closed cart stays closed.
  await page.reload();
  await expect(cartButton(page)).toBeVisible();
  await expect(drawer(page)).toHaveCount(0);
  await cartButton(page).tap();
  await page.reload();
  await drawer(page).getByRole("button", { name: "סגירת העגלה" }).tap();
  await expect(cartButton(page)).toBeVisible();
  await expect.poll(() => page.evaluate(() => (history.state as { ktCart?: string }).ktCart)).toBeUndefined();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "ההזמנות שלי" })).toBeVisible();
  await x.done();
});

test("a line that goes out of the cart can come back, to its place, however it went; and a double tap takes one line", async ({ browser, baseURL }) => {
  const many = Array.from({ length: 14 }, (_, i) => make(`m${i}`, `בובה דגם ${String.fromCharCode(1488 + i)}`, 10));
  const x = await phone(browser, baseURL, new Db(many), Object.fromEntries(many.map((p, i) => [p.id, line(p, i === 9 ? 1 : 5)]))), { page } = x;
  await page.goto("catalog/");
  await cartButton(page).tap();
  const undo = drawer(page).getByRole("button", { name: "ביטול המחיקה" }), before = await cartOf(page), ids = Object.keys(before);
  // The next line comes under the finger, so the second tap of a double tap is on that one.
  await drawer(page).getByRole("button", { name: `מחיקת ${many[7].name} מהעגלה` }).scrollIntoViewIfNeeded();
  await page.evaluate(async (names) => {
    for (const name of names) {
      document.querySelector<HTMLElement>(`[aria-label="מחיקת ${name} מהעגלה"]`)!.click();
      await new Promise((ok) => requestAnimationFrame(ok));
    }
  }, [many[7].name, many[8].name]);
  expect(Object.keys(await cartOf(page))).toEqual(ids.filter((id) => id !== "m7"));
  await expect(undo, "also deep inside a long cart").toBeInViewport({ ratio: 1 });
  await undo.tap();
  expect(Object.entries(await cartOf(page))).toEqual(Object.entries(before));
  // − on the last unit, and a typed 0.
  await page.waitForTimeout(600);
  await drawer(page).getByRole("button", { name: `פחות — ${many[9].name}` }).tap();
  expect(Object.keys(await cartOf(page))).not.toContain("m9");
  await undo.tap();
  expect(Object.entries(await cartOf(page))).toEqual(Object.entries(before));
  await drawer(page).getByLabel(`כמות — ${many[3].name}`).fill("0");
  await drawer(page).getByLabel(`כמות — ${many[3].name}`).press("Enter");
  expect(Object.keys(await cartOf(page))).not.toContain("m3");
  await undo.tap();
  expect(Object.entries(await cartOf(page))).toEqual(Object.entries(before));
  await x.done();
});

test("a quantity that is still being typed is in the order, also when the press does not take the cursor out of the field", async ({ browser, baseURL }) => {
  const db = new Db(), x = await phone(browser, baseURL, db, { ball: line(BALL, 200), book: line(BOOK, 12) }), { page } = x;
  await page.goto("catalog/");
  await cartButton(page).tap();
  await expect(send(page)).toBeEnabled();
  await drawer(page).getByLabel(`כמות — ${BOOK.name}`).fill("30");
  await send(page).dispatchEvent("click"); // as a screen reader presses it
  await expect(sent(page)).toBeVisible();
  expect(db.items).toMatchObject([{ product_id: "ball", quantity: 200 }, { product_id: "book", quantity: 36 }]);
  expect(db.orders).toMatchObject([{ total: 6072 }]);
  expect(await cartOf(page)).toEqual({});
  await x.done();
});

test("while an order is on its way its cart cannot be changed, and what he adds from the list meanwhile stays", async ({ browser, baseURL }) => {
  const db = new Db(), x = await phone(browser, baseURL, db, { ball: line(BALL, 200) }), { page } = x;
  await page.goto("catalog/");
  await cartButton(page).tap();
  const arrive = db.hold("POST orders");
  await send(page).tap();
  await expect(drawer(page).getByRole("button", { name: "שולח…" })).toBeDisabled();
  for (const control of [drawer(page).getByLabel(`כמות — ${BALL.name}`), drawer(page).getByRole("button", { name: `עוד — ${BALL.name}` }), drawer(page).getByRole("button", { name: `מחיקת ${BALL.name} מהעגלה` }), drawer(page).getByLabel("הערה להזמנה (לא חובה)")]) await expect(control).toBeDisabled();
  await drawer(page).getByRole("button", { name: "סגירת העגלה" }).tap();
  await card(page, CAR).getByRole("button", { name: `הוספה לעגלה — ${CAR.name}` }).tap();
  await card(page, BALL).getByRole("button", { name: `עוד — ${BALL.name}` }).tap();
  arrive();
  await expect(sent(page)).toBeVisible();
  expect(db.items).toMatchObject([{ product_id: "ball", quantity: 200 }]);
  expect(await cartOf(page)).toEqual({ ball: 1, car: 1 });
  await x.done();
});

test("he closes the cart while the order is on its way, and it fails: the cart opens by itself and says so", async ({ browser, baseURL }) => {
  const db = new Db(), x = await phone(browser, baseURL, db, { ball: line(BALL, 200) }), { page } = x, product = page.getByRole("heading", { name: CAR.name, level: 1 });
  db.instead["POST orders"] = (r) => r.fulfill({ status: 400, json: { code: "XX000", message: "no" } });
  await page.goto("catalog/");
  // The second time he is looking at a product when the answer comes.
  for (const away of [false, true]) {
    await cartButton(page).tap();
    const arrive = db.hold("POST orders");
    await send(page).tap();
    await expect(drawer(page).getByRole("button", { name: "שולח…" })).toBeDisabled();
    await page.goBack();
    await expect(drawer(page)).toHaveCount(0);
    if (away) await card(page, CAR).getByRole("link", { name: `פרטים על ${CAR.name}` }).tap();
    await expect(product).toHaveCount(away ? 1 : 0);
    arrive();
    await expect(alert(page)).toContainText("שליחת ההזמנה נכשלה, והעגלה שמורה.");
    await expect(alert(page)).toBeInViewport({ ratio: 1 });
    expect(await cartOf(page)).toEqual({ ball: 200 });
    await page.goBack();
    await expect(drawer(page)).toHaveCount(0);
    await expect(product, "back closes only the cart").toHaveCount(away ? 1 : 0);
  }
  await page.goBack();
  await expect(card(page, BALL)).toBeVisible();
  await x.done();
});

test("a name and a full phone number are asked for; without a network he hears it at once", async ({ browser, baseURL }) => {
  const db = new Db(ALL, { profile: { ...PROFILE, full_name: "", phone: "" } }), x = await phone(browser, baseURL, db, { ball: line(BALL, 200) }), { page } = x;
  await page.goto("catalog/");
  await cartButton(page).tap();
  const name = drawer(page).getByLabel("שם איש קשר"), tel = drawer(page).getByLabel("טלפון");
  await expect(send(page)).toBeEnabled();
  await name.fill("   ");
  await send(page).tap();
  await expect(alert(page)).toHaveText("חסר שם איש קשר. מלאו אותו ושלחו שוב.");
  await name.fill(" דנה ");
  for (const bad of ["", "abc", "12345", "050-852"]) {
    await tel.fill(bad);
    await send(page).tap();
    await expect(alert(page), bad).toContainText("מספר הטלפון חסר או לא מלא.");
  }
  expect(db.orders).toEqual([]);
  await expect(tel, "the number does not turn round while it is typed").toHaveCSS("direction", "ltr");
  await tel.fill("+972 50 852 4448");
  await x.context.setOffline(true);
  await send(page).tap();
  await expect(alert(page)).toHaveText("אין חיבור לאינטרנט, וההזמנה לא נשלחה. העגלה שמורה: נסו שוב כשהחיבור יחזור.", { timeout: 1000 });
  await x.context.setOffline(false);
  await send(page).tap();
  await expect(sent(page)).toBeVisible();
  expect(db.orders).toMatchObject([{ contact_name: "דנה", contact_phone: "+972 50 852 4448" }]);
  await x.done();
});

test("after an order \"קטלוג\" in the menu shows the catalogue; and whoever does not see the screen hears what happened", async ({ browser, baseURL }) => {
  const db = new Db(), x = await phone(browser, baseURL, db, { ball: line(BALL, 200) }), { page } = x;
  await page.goto("catalog/");
  const title = await page.title();
  await card(page, CAR).getByRole("button", { name: `הוספה לעגלה — ${CAR.name}` }).tap();
  await expect(page.getByText("בעגלה 201 יחידות, ₪6,038.00")).toHaveAttribute("role", "status");
  await cartButton(page).tap();
  await send(page).tap();
  await expect(sent(page)).toBeVisible();
  await expect(page.getByRole("main", { name: "ההזמנה נשלחה!" })).toBeFocused();
  await expect(page).toHaveTitle("ההזמנה נשלחה — כרם טויס");
  await menu(page, "קטלוג");
  await expect(card(page, BALL)).toBeVisible();
  await expect(sent(page)).toHaveCount(0);
  await expect(page).toHaveTitle(title);
  await x.done();
});

test("his sign-in ended: the sign-in page is told so. Whoever signs out by himself is not told that it ended", async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  for (const at of ["catalog/", "account/", `product/?id=${BALL.id}`]) for (const byHimself of [false, true]) {
    const x = await phone(browser, baseURL, new Db(), { ball: line(BALL, 2) }), { page } = x;
    await page.goto(at);
    await expect(page.getByRole("button", { name: "תפריט" })).toBeVisible();
    if (at === "catalog/") {
      await cartButton(page).tap();
      await expect(drawer(page)).toBeVisible();
    } else await expect(at === "account/" ? page.getByText("עוד לא ביצעתם הזמנות.") : addButton(page)).toBeVisible();
    if (byHimself) {
      if (at === "catalog/") await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "תפריט" }).tap();
      await page.getByRole("button", { name: "התנתקות" }).tap();
      await expect(page.locator("main").getByRole("link", { name: "התחברות" })).toBeVisible();
      await page.waitForTimeout(500);
      expect(page.url(), at).not.toContain("ended");
    } else {
      const other = await x.context.newPage();
      await other.goto("accessibility/");
      await other.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("sb-")) localStorage.removeItem(k); });
      await expect(page, at).toHaveURL(/\/login\/\?ended=1$/);
      await page.waitForTimeout(500);
      await expect(page, "and the step of the open cart does not lead away from it").toHaveURL(/\/login\/\?ended=1$/);
      expect(Object.keys(await cartOf(page))).toEqual(["ball"]);
    }
    await x.context.close();
  }
});

// ----------------------------------------------------------------------------------------------------------- my orders --

const old = (id: string, items: [Product | null, string, number][], user_id: string = USER.id): Order => ({
  id: `${id}-2222-4333-8444-555555555555`, user_id, status: "done", total: 100, note: "עד יום חמישי\nלא בצהריים", created_at: "2026-11-01T10:00:00Z",
  order_items: items.map(([p, product_name, quantity], i) => ({ id: `${id}-${i}`, product_id: p?.id ?? "gone", product_name, unit_price: 26.4, quantity })),
});

test("my orders: only his own and only real ones, and the quantity does not run into the name", async ({ browser, baseURL }) => {
  const db = new Db(), x = await phone(browser, baseURL, db), { page } = x;
  db.orders = [old("11111111", [[CAR, CAR.name, 1440]]), old("22222222", []), old("33333333", [[BALL, "של לקוח אחר", 1]], "somebody-else")];
  await page.goto("account/");
  await expect(page.getByText("#11111111")).toBeVisible();
  await expect(page.getByText("#22222222"), "its lines never arrived, and he was told that it failed").toHaveCount(0);
  await expect(page.getByText("של לקוח אחר"), "a manager and an agent may read them, but they are not his").toHaveCount(0);
  await expect(page.getByText("1,440 יח׳ × ₪26.40")).toBeVisible();
  await expect(page.getByText(/עד יום חמישי/)).toHaveCSS("white-space-collapse", "preserve-breaks");
  await x.done();
});

test("an old order again: the answer stands where he pressed, the cart never gets smaller, and it opens by itself", async ({ browser, baseURL }) => {
  const db = new Db(), x = await phone(browser, baseURL, db, { ball: line(BALL, 72) }), { page } = x;
  const filler = Array.from({ length: 12 }, (_, i) => [CAR, `${CAR.name} ${i}`, 1] as [Product, string, number]);
  db.orders = [old("11111111", filler), old("22222222", filler), old("33333333", [[null, "מוצר שנעלם", 1], [BALL, BALL.name, 3]]), old("44444444", [[null, "מוצר שנעלם", 1]]), old("55555555", [[BALL, BALL.name, 100], [BOOK, BOOK.name, 13]])];
  await page.goto("account/");
  const again = (id: string) => page.getByRole("button", { name: `הזמינו שוב — הזמנה ${id}` }), answer = page.getByRole("status");
  await expect(again("33333333")).toBeEnabled();
  // At the lower edge of the screen, where the answer under the button would be out of sight.
  await again("33333333").evaluate((b) => b.scrollIntoView({ block: "end" }));
  await again("33333333").tap();
  await expect(answer).toContainText("מוצר אחד נוסף לעגלה. מוצר אחד כבר לא זמין: מוצר שנעלם.");
  await expect(answer).toBeInViewport({ ratio: 1 });
  await expect(again("33333333")).toBeInViewport();
  expect(await cartOf(page), "72 stay 72").toEqual({ ball: 72 });
  await again("44444444").tap();
  await expect(answer).toHaveText("כל המוצרים בהזמנה הזאת כבר לא זמינים.");
  await expect(answer).toBeInViewport({ ratio: 1 });
  await again("55555555").tap();
  await expect(page).toHaveURL(/\/catalog\/$/);
  await expect(drawer(page).getByText(BOOK.name)).toBeVisible();
  expect(await cartOf(page)).toEqual({ ball: 100, book: 24 });
  await x.done();
});

// ------------------------------------------------------------------------------------------------------------ the list --

test("nothing leaves its card and no number is cut, on every width, before and after \"הוספה\"", async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const x = await phone(browser, baseURL, new Db(ALL.map((p) => (p === CAR ? { ...p, price: 264 } : p)))), { page } = x;
  await page.goto("catalog/");
  await expect(card(page, BALL)).toBeVisible();
  const wrong = () => page.evaluate(() => {
    const bad: string[] = [];
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth) bad.push("the page is wider than the screen");
    for (const c of document.querySelectorAll(".kt-card[data-pid]")) {
      const box = c.getBoundingClientRect(), s = getComputedStyle(c), lines = (n: Node) => { const r = document.createRange(); r.selectNodeContents(n); return new Set([...r.getClientRects()].map((q) => Math.round(q.top))).size; };
      for (const e of c.querySelectorAll("span, s")) if (/^₪[\d.,]+$/.test(e.firstChild?.nodeValue ?? "") && (lines(e.firstChild!) > 1 || e.getBoundingClientRect().left < box.left)) bad.push(`${c.getAttribute("data-pid")}: ${e.textContent} is broken`);
      for (const e of c.querySelectorAll<HTMLElement>("button, input")) {
        const r = e.getBoundingClientRect(), name = `${c.getAttribute("data-pid")}: ${e.textContent || (e as HTMLInputElement).value}`;
        if (r.left < box.left + parseFloat(s.paddingLeft) - 1 || r.right > box.right - parseFloat(s.paddingRight) + 1) bad.push(`${name} sticks out`);
        if (e.scrollWidth > e.clientWidth) bad.push(`${name} is cut`);
        // A word that is broken has more lines than words.
        if (lines(e) > (e.textContent ?? "").trim().split(/\s+/).length) bad.push(`${name} is broken`);
      }
    }
    return bad;
  });
  const inCart = (units: number) => page.evaluate(([n, ids]) => {
    localStorage.setItem("kt_cart_v2", JSON.stringify(Object.fromEntries((n ? ids as string[] : []).map((id) => [id, { qty: n, name: id, price: 1, sku: "", picture_link: "" }]))));
    window.dispatchEvent(new StorageEvent("storage", { key: "kt_cart_v2" }));
  }, [units, ALL.map((p) => p.id)] as const);
  const inRow = (d: string) => page.evaluate((v) => { localStorage.setItem("kt_grid_cols", v); window.dispatchEvent(new Event("kt-grid-cols-change")); }, d);
  for (const units of [0, 2880, 99_999]) {
    await inCart(units);
    for (const d of ["auto", "3", "4"]) {
      await inRow(d);
      for (const width of [320, 360, 393, 640, 768, 1280, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        await page.waitForTimeout(80);
        expect(await wrong(), `${units} in the cart, ${d} in a row, ${width} wide`).toEqual([]);
      }
    }
  }
  // The letters can be made bigger (the accessibility button), and the number then needs more room.
  await inCart(2880);
  await inRow("auto");
  for (const letters of ["110%", "125%"]) for (const width of [360, 393, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate((v) => { document.documentElement.style.fontSize = v; }, letters);
    await page.waitForTimeout(80);
    expect(await wrong(), `letters ${letters}, ${width} wide`).toEqual([]);
  }
  await x.done();
});

test("the chosen category stands in sight, a search finds categories by name, and one product is \"מוצר אחד\"", async ({ browser, baseURL }) => {
  const kinds = ["דספלאים מותגים", "50 אחוז הנחה", "הפתעות", "מוצרי בנים", "מוצרי טליה", "מותגים", "לגו מותגים", "סקוויזי וסקוצי", "חדש 1", "רובים"];
  const x = await phone(browser, baseURL, new Db(kinds.map((category, i) => make(`k${i}`, `מוצר ${String.fromCharCode(1488 + i)}`, 10, { category })))), { page } = x;
  await page.goto(`catalog/?cat=${encodeURIComponent("רובים")}`);
  const row = page.getByRole("group", { name: "סינון לפי קטגוריה" }), lit = row.locator('[aria-pressed="true"]');
  await expect(lit).toContainText("רובים");
  await expect(lit).toBeInViewport({ ratio: 1 });
  await expect(page.locator("main ul").getByText("מוצר אחד")).toBeVisible();
  await page.getByRole("button", { name: /^עוד \d+ קטגוריות/ }).tap();
  await row.getByRole("button", { name: "לגו מותגים" }).tap();
  await expect(lit).toContainText("לגו מותגים");
  await expect(lit).toBeInViewport({ ratio: 1 });
  await search(page).fill("מותגים");
  const named = page.locator("main").getByRole("button", { name: /\(\d+\)$/ });
  await expect(named).toHaveText(["דספלאים מותגים (1)", "מותגים (1)", "לגו מותגים (1)"]);
  await named.nth(1).tap();
  await expect(search(page)).toHaveValue("");
  await expect(lit).toHaveText("מותגים (1)");
  await expect(lit).toBeInViewport({ ratio: 1 });
  await search(page).fill("lego");
  await expect(page.getByText("השמות בקטלוג כתובים בעברית")).toBeVisible();
  await page.getByRole("button", { name: "ניקוי החיפוש" }).tap();
  await expect(search(page)).toHaveValue("");
  await expect(search(page)).toBeFocused();
  await x.done();
});

test("the keyboard reaches the cart right after the menu, and not behind all the cards", async ({ browser, baseURL }) => {
  const x = await phone(browser, baseURL, new Db(), { ball: line(BALL, 1) }, { device: COMPUTER }), { page } = x;
  await page.goto("catalog/");
  await expect(cartButton(page)).toBeVisible();
  await expect(page.getByText("בעגלה יחידה אחת, ₪30.00"), "read aloud").toHaveAttribute("role", "status");
  await page.locator("header").getByRole("button", { name: "התנתקות" }).focus();
  await page.keyboard.press("Tab");
  await expect(cartButton(page)).toBeFocused();
  // The page behind the open cart loses its scrollbar. The place of the bar is kept, or everything jumps sideways. (The bars
  // of this browser have no width, so the page is told that there is one of 15.)
  await page.evaluate(() => { const width = document.documentElement.clientWidth + 15; Object.defineProperty(window, "innerWidth", { configurable: true, get: () => width }); });
  await page.keyboard.press("Enter");
  await expect(drawer(page)).toBeVisible();
  await expect(page.locator("body")).toHaveCSS("padding-right", "15px");
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toHaveCount(0);
  await expect(page.locator("body")).toHaveCSS("padding-right", "0px");
  await x.done();
});

test("a phone on its side, and paper: the search bar does not lie over the products", async ({ browser, baseURL }) => {
  const x = await phone(browser, baseURL, new Db(), { ball: line(BALL, 2) }), { page } = x;
  await page.goto("catalog/");
  await expect(cartButton(page)).toBeVisible();
  const sticks = () => search(page).evaluate((field) => { for (let e: Element | null = field; e; e = e.parentElement) if (getComputedStyle(e).position === "sticky") return true; return false; });
  // 393 × 400: upright, with the keyboard open. The field he types in stays where it is.
  for (const [width, height, is] of [[393, 786, true], [393, 400, true], [786, 330, false]] as const) {
    await page.setViewportSize({ width, height });
    expect(await sticks(), `${width} × ${height}`).toBe(is);
  }
  await page.setViewportSize(PHONE.viewport);
  await page.emulateMedia({ media: "print" });
  expect(await sticks(), "paper").toBe(false);
  await expect(cartButton(page), "it would be printed on every sheet").toBeHidden();
  await x.done();
});

test("on a computer: two full rows of similar products, nothing smaller with three in a row, no strip under a short page", async ({ browser, baseURL }) => {
  const many = Array.from({ length: 14 }, (_, i) => make(`m${i}`, `בובה דגם ${String.fromCharCode(1488 + i)}`, 10));
  const x = await phone(browser, baseURL, new Db(many), { m0: line(many[0], 2) }, { device: COMPUTER }), { page } = x;
  await page.goto("catalog/");
  const sizes = () => card(page, many[0]).evaluate((c) => [...c.querySelectorAll<HTMLElement>("button, span")].filter((e) => /^(₪10\.00|−|\+)$/.test(e.textContent ?? "")).map((e) => `${e.textContent} ${getComputedStyle(e).fontSize} ${e.offsetHeight}`));
  await expect(card(page, many[0]).getByRole("button", { name: `עוד — ${many[0].name}` })).toBeVisible();
  const usual = await sizes();
  expect(usual).toHaveLength(3);
  await page.getByRole("group", { name: "כמה מוצרים בשורה" }).getByRole("button", { name: "3", exact: true }).click();
  await expect(page.locator('[data-density="3"]')).toBeVisible();
  expect(await sizes()).toEqual(usual);
  await page.getByRole("group", { name: "כמה מוצרים בשורה" }).getByRole("button").first().click();
  await card(page, many[5]).getByRole("link", { name: `פרטים על ${many[5].name}` }).click();
  const similar = page.getByRole("region", { name: "מוצרים דומים" }).getByRole("link");
  await expect(similar).toHaveCount(8);
  for (const width of [1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const tops = await similar.evaluateAll((all) => all.map((e) => Math.round(e.getBoundingClientRect().top)));
    expect(tops.filter((y) => y === tops[0]), `${width} wide`).toHaveLength(4);
  }
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("product/?id=00000000-0000-4000-8000-000000000000");
  await expect(page.getByRole("heading", { name: "המוצר לא נמצא" })).toBeVisible();
  expect(await page.locator("footer").evaluate((f) => f.getBoundingClientRect().bottom), "of 1080").toBeGreaterThan(1075);
  await x.done();
});

test("the photo of a product: a press makes it twice as big in its frame, and nothing beside it moves", async ({ browser, baseURL }) => {
  const WITH = make("with", "מוצר עם תמונה", 10, { picture_link: "https://api.rivhit.co.il/online/FileService.svc/getItemPic/1/1" }), WITHOUT = make("without", "מוצר בלי תמונה", 10);
  for (const device of [undefined, COMPUTER]) {
    const x = await phone(browser, baseURL, new Db([WITH, WITHOUT]), {}, device ? { device } : {}), { page } = x;
    await page.goto("catalog/");
    await card(page, WITH).getByRole("link", { name: `פרטים על ${WITH.name}` }).click();
    const enlarge = page.getByRole("button", { name: "הגדלת התמונה" }), img = page.locator("#main-content img").first(), title = page.locator("main:visible h1");
    await expect(enlarge).toBeVisible();
    await expect(img).toHaveJSProperty("complete", true);
    const sizes = async () => [(await img.boundingBox())!.width, (await title.boundingBox())!.y, await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)];
    const [small, at] = await sizes();
    await page.waitForTimeout(450); // so soon after opening it is the second of two taps on the card
    await enlarge.click();
    const smaller = page.getByRole("button", { name: "הקטנת התמונה" });
    await expect(smaller).toBeVisible();
    const [big, stays, wide] = await sizes();
    expect(big / small, "twice as big").toBeGreaterThan(1.9);
    expect([stays, wide]).toEqual([at, 0]);
    // It begins in the middle, and all of it can be reached.
    const frame = smaller.locator(".."), scrolled = () => frame.evaluate((f) => [Math.abs(f.scrollLeft) / (f.scrollWidth - f.clientWidth), f.scrollTop / (f.scrollHeight - f.clientHeight)]);
    for (const part of await scrolled()) expect(part).toBeCloseTo(0.5, 1);
    if (device) {
      const b = (await frame.boundingBox())!;
      await page.mouse.move(b.x + b.width * 0.1, b.y + b.height * 0.9);
      await expect.poll(async () => (await scrolled()).map((n) => Math.round(n * 10) / 10), "it follows the mouse").toEqual([0.9, 0.9]);
      // The wheel is the page's, also over the big photo.
      await page.mouse.wheel(0, 120);
      await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(60);
      await page.mouse.wheel(0, -500);
      await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
      // Pressed in a corner it begins with that corner: no leap when the mouse moves by a hair.
      await page.mouse.click(b.x + b.width * 0.8, b.y + b.height * 0.2);
      await expect(enlarge).toBeVisible();
      await page.mouse.click(b.x + b.width * 0.8, b.y + b.height * 0.2);
      await expect(smaller).toBeVisible();
      await expect.poll(async () => (await scrolled()).map((n) => Math.round(n * 10) / 10), "it begins under the mouse").toEqual([0.2, 0.2]); // counted from the right
    }
    await smaller.click();
    await expect(enlarge).toBeVisible();
    expect((await sizes()).slice(0, 2)).toEqual([small, at]);
    // Where the photo cannot be loaded there is nothing to enlarge.
    await page.goBack();
    await card(page, WITHOUT).getByRole("link", { name: `פרטים על ${WITHOUT.name}` }).click();
    await expect(title).toHaveText(WITHOUT.name);
    await expect(page.locator("#main-content").getByText("אין תמונה").first()).toBeVisible();
    await expect(enlarge).toHaveCount(0);
    await expect(page.getByText("🔍")).toHaveCount(0);
    await x.done();
  }
});

test("what stays at the top of a phone leaves most of the screen to the products, and all categories are one press away", async ({ browser, baseURL }) => {
  const kinds = ["דספלאים מותגים", "50 אחוז הנחה", "הפתעות", "מוצרי בנים", "מוצרי טליה", "מותגים", "לגו מותגים", "סקוויזי וסקוצי", "חדש 1", "רובים"];
  const goods = Array.from({ length: 40 }, (_, i) => make(`k${i}`, `מוצר ${i}`, 10, { category: kinds[i % 10] }));
  for (const [width, height] of [[393, 786], [360, 740], [320, 640]]) {
    const x = await phone(browser, baseURL, new Db(goods), {}, { device: { viewport: { width, height }, hasTouch: true, isMobile: true } }), { page } = x;
    await page.goto("catalog/");
    await expect(page.locator("[data-pid]").first()).toBeVisible();
    await page.evaluate(() => scrollTo(0, 1200));
    const more = page.getByRole("button", { name: "עוד 4 קטגוריות" });
    await expect(more).toBeInViewport({ ratio: 1 });
    const { bottom } = await page.locator('[class*="sticky"]').first().evaluate((e) => e.getBoundingClientRect());
    expect(bottom / height, `${width}: the part that stays`).toBeLessThan(0.4);
    // The button does not scroll away with the row, and does not lie on it.
    const row = page.getByRole("group", { name: "סינון לפי קטגוריה" });
    await row.evaluate((r) => { r.scrollLeft = -r.scrollWidth; });
    await expect(more).toBeInViewport({ ratio: 1 });
    const [a, b] = [(await more.boundingBox())!, (await row.boundingBox())!];
    expect(a.x + a.width).toBeLessThanOrEqual(b.x + 1);
    await more.tap();
    await expect(row.getByRole("button")).toHaveCount(11);
    await page.getByRole("button", { name: "✕ סגירת הקטגוריות" }).tap();
    await expect(more).toBeVisible();
    await x.done();
  }
});

test("the big tile of the sales on the home page: today's name of the category, or the one before it, or no tile", async ({ browser, baseURL }) => {
  const good = (id: string, category: string) => make(id, `מוצר ${id}`, 10, { category });
  for (const [names, says] of [[["מבצעים נטו", "50 אחוז הנחה"], "מבצעים נטו"], [["50 אחוז הנחה"], "50 אחוז הנחה"], [[], null]] as const) {
    const db = new Db([good("a", "כדורים"), ...names.flatMap((c, i) => [good(`x${i}`, c), good(`y${i}`, c)])]), x = await phone(browser, baseURL, db), { page } = x;
    for (const name of ["catalog_public_snapshot", "catalog_public_categories", "catalog_public"]) db.instead[`POST ${name}`] = (r) => { const a = publicSnapshotAnswer(db.shop, false); return r.fulfill({ json: name.endsWith("snapshot") ? a : name.endsWith("categories") ? a.categories : a.products }); };
    await page.goto("");
    await expect(page.getByRole("link", { name: /כדורים/ }).first()).toBeVisible();
    const tile = page.getByRole("region", { name: "חדש במלאי ומבצעים" }).getByRole("link");
    if (!says) await expect(tile).toHaveCount(0);
    else {
      await expect(tile).toHaveText(new RegExp(`מבצעים2 מוצרים בקטגוריה ״${says}״`));
      await tile.click();
      await expect(page).toHaveURL((url) => url.searchParams.get("cat") === says);
      await expect(page.locator("[data-pid]")).toHaveCount(2);
    }
    await x.done();
  }
});

test("a lost phone: the way to a new password stands on the page of the orders", async ({ browser, baseURL }) => {
  const db = new Db(), x = await phone(browser, baseURL, db), { page } = x;
  let sent: unknown = null;
  db.instead["PUT user"] = async (r) => { sent = r.request().postDataJSON(); await r.fulfill({ json: USER }); };
  await page.goto("account/");
  await expect(page.getByText("החלפת סיסמה מנתקת את כל שאר המכשירים.")).toBeVisible();
  await page.getByRole("link", { name: "החלפת סיסמה" }).tap();
  await page.getByLabel("סיסמה חדשה").fill("חדשה-1234");
  await page.getByLabel("אימות סיסמה").fill("חדשה-1234");
  await page.getByRole("button", { name: "שמירת הסיסמה" }).tap();
  await expect.poll(() => (sent as { password?: string } | null)?.password).toBe("חדשה-1234");
  await x.done();
});

test("two quick taps on a card open the product, and do not enlarge its photo as well", async ({ browser, baseURL }) => {
  const WITH = make("with", "מוצר עם תמונה", 10, { picture_link: "https://api.rivhit.co.il/online/FileService.svc/getItemPic/1/1" });
  const x = await phone(browser, baseURL, new Db([WITH]), {}, { device: COMPUTER }), { page } = x;
  await page.goto("catalog/");
  const a = (await card(page, WITH).locator("a").first().boundingBox())!;
  // Where the photo of the opened product will be: the card is brought under the same place.
  for (const [dx, dy] of [[0.5, 0.5], [0.5, 0.9]]) {
    await page.mouse.click(a.x + a.width * dx, a.y + a.height * dy);
    await expect(page.locator("main:visible h1")).toHaveText(WITH.name);
    const photo = (await page.getByRole("button", { name: "הגדלת התמונה" }).boundingBox())!;
    await page.mouse.click(photo.x + photo.width / 2, photo.y + photo.height / 2);
    await expect(page.getByRole("button", { name: "הגדלת התמונה" }), "still small").toBeVisible();
    await page.waitForTimeout(450);
    await page.mouse.click(photo.x + photo.width / 2, photo.y + photo.height / 2);
    await expect(page.getByRole("button", { name: "הקטנת התמונה" })).toBeVisible();
    await page.goBack();
  }
  await x.done();
});

test("a search stays in the category he stands in, says so, and leads to the others when he wants them", async ({ browser, baseURL }) => {
  const SALE = make("sale", "כדור מבצע גדול", 5, { category: "מבצעים נטו" }), SALE2 = make("sale2", "בובת מבצע", 5, { category: "מבצעים נטו" });
  const db = new Db([...ALL, SALE, SALE2]);
  const { page, done } = await phone(browser, baseURL, db); await page.goto("catalog/");
  const find = search(page), names = page.locator("[data-pid] h3");
  await page.getByRole("group", { name: "סינון לפי קטגוריה" }).getByRole("button", { name: /^מבצעים נטו/ }).tap();
  await expect(names).toHaveCount(2);
  await expect(find).toHaveAttribute("placeholder", "חיפוש ב״מבצעים נטו״…");
  await find.fill("כדור");
  await expect(names).toHaveText(["כדור מבצע גדול"]);
  await expect(page.locator("main")).toContainText("מחפשים רק ב״מבצעים נטו״");
  await page.getByRole("button", { name: /^בכל הקטגוריות \(עוד \d+\)$/ }).tap();
  await expect(card(page, BALL)).toBeVisible();
  await expect(card(page, SALE)).toBeVisible();
  await page.getByRole("button", { name: "רק ב״מבצעים נטו״" }).tap();
  await expect(names).toHaveText(["כדור מבצע גדול"]);
  // What only others have is shown, and it says that it is not from here.
  await find.fill("מכונית שלט");
  await expect(card(page, CAR)).toBeVisible();
  await expect(page.locator("main")).toContainText("אין ב״מבצעים נטו״. מוצג מה שיש בקטגוריות אחרות");
  // Without a category it looks everywhere, as it always did.
  await find.fill("");
  await page.getByRole("group", { name: "סינון לפי קטגוריה" }).getByRole("button", { name: "הכל" }).tap();
  await find.fill("כדור");
  await expect(card(page, BALL)).toBeVisible();
  await expect(page.locator("main")).not.toContainText("מחפשים רק");
  await done();
});
