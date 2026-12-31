import { test, expect, devices, type Browser, type Page } from "@playwright/test";
import { staffAccessFor } from "./mockInventory";
import { mockSupabase, newShop, PRODUCTS, PROFILE, seedSession, type Shop } from "./mockSupabase";

// The site under a thumb: what is on the first screen, and that no bar covers what it must not (docs/DECISIONS.md, D-033).

const { defaultBrowserType: _, ...PIXEL } = devices["Pixel 7"];
async function open(browser: Browser, baseURL: string | undefined, path: string, { role = "customer", width = 393, height = 780, cart = undefined as unknown, shop = {} as Partial<Shop> } = {}) {
  const context = await browser.newContext({ ...PIXEL, viewport: { width, height }, baseURL, locale: "he-IL" });
  await mockSupabase(context, { rocket: true, shop: newShop({ profile: { ...PROFILE, role }, ...(role === "manager" ? { staff: { ...staffAccessFor("owner") }, quotes: { level: "owner", view: true, pick: true, correct: true, approve: true, prices: true, stop: true, settings: true } } : {}), ...shop }) });
  await seedSession(context, cart);
  const page = await context.newPage();
  await page.goto(path);
  return { page, close: () => context.close() };
}
const bar = (page: Page) => page.getByRole("navigation", { name: "הסרגל התחתון" });
const menu = (page: Page) => page.getByRole("navigation", { name: "תפריט הניהול" });
const box = async (l: ReturnType<Page["locator"]>) => (await l.boundingBox())!;
const noSideways = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
const toEnd = (page: Page) => page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));

for (const role of ["customer", "manager"]) for (const width of [360, 393, 430]) test(`${width} px, ${role}: two ${role === "manager" ? "products with their price and \"add\"" : "whole products"} on the first screen, above the bar`, async ({ browser, baseURL }) => {
  const { page, close } = await open(browser, baseURL, "catalog/", { width, role });
  const cards = page.locator(".kt-card[data-pid]");
  await expect(cards.first()).toBeVisible();
  // A manager has his menu and the price of the order above them.
  if (role === "manager") { await expect(menu(page)).toBeVisible(); await expect(page.getByRole("region", { name: "מחיר ההזמנה" })).toBeVisible(); }
  const top = (await box(bar(page))).y;
  // Under "add" a manager has the last purchase too, and the photo did not get smaller for it.
  for (const i of [0, 1]) { const b = await box(role === "manager" ? cards.nth(i).getByRole("button", { name: /^הוספה/ }) : cards.nth(i)); expect(b.y + b.height, `card ${i}`).toBeLessThanOrEqual(top + 1); }
  // Every place in the bar is big enough for a thumb.
  for (const x of await bar(page).locator("a, button").all()) { const b = await box(x); expect(b.height).toBeGreaterThanOrEqual(48); expect(b.width).toBeGreaterThanOrEqual(60); }
  await noSideways(page);
  // The last card can be scrolled above it.
  await toEnd(page);
  await expect.poll(async () => { await toEnd(page); const b = await box(cards.last()); return b.y + b.height; }).toBeLessThanOrEqual(top);
  await close();
});

test("prices, columns and order stand behind one button, which says what is chosen", async ({ browser, baseURL }) => {
  const { page, close } = await open(browser, baseURL, "catalog/");
  const tools = page.getByRole("button", { name: /^סינון|סגירה/ });
  await expect(page.locator("#kt-sort")).toBeHidden();
  await tools.tap();
  await page.getByRole("group", { name: "סינון לפי מחיר" }).getByRole("button", { name: "₪5–10" }).tap();
  await tools.tap();
  await expect(page.locator("#kt-sort")).toBeHidden();
  await expect(tools).toContainText("₪5–10");
  await expect(page.getByText("2 מוצרים · כולל מע״מ")).toBeVisible();
  await close();
});

for (const width of [360, 393]) test(`${width} px: quantity and "add" are on the first screen of a product, and stay when he scrolls`, async ({ browser, baseURL }) => {
  const { page, close } = await open(browser, baseURL, `product/?id=${PRODUCTS[6].id}`, { width });
  const add = page.getByRole("button", { name: /הוספה לעגלה/ }), qty = page.getByLabel("כמות", { exact: true }), more = page.getByRole("button", { name: "עוד", exact: true }), less = page.getByRole("button", { name: "פחות", exact: true });
  // Nothing is chosen for him, and the button says what to do.
  await expect(qty).toHaveValue("0");
  await expect(add).toBeDisabled();
  await expect(add).toHaveText("בחרו כמות להוספה לעגלה");
  const before = await box(add);
  expect(before.y + before.height).toBeLessThanOrEqual(780);
  await less.tap();
  await expect(qty).toHaveValue("0");
  await more.tap();
  await expect(qty).toHaveValue("4"); // a whole pack
  await expect(add).toContainText("₪240.00");
  await less.tap();
  await expect(add).toBeDisabled();
  await more.tap();
  await more.tap();
  await expect(add).toContainText("₪480.00");
  await add.tap();
  // What it answers stands above the button, which has not moved.
  await expect(page.getByText(/נוסף לעגלה/)).toBeVisible();
  await expect.poll(async () => Math.round((await box(add)).y)).toBe(Math.round(before.y));
  await toEnd(page);
  await expect(add).toBeInViewport();
  await noSideways(page);
  await page.getByRole("link", { name: /למעבר לעגלה/ }).tap();
  await expect(page.getByRole("dialog", { name: "עגלת הקניות" })).toBeVisible();
  await close();
});

test("the cart opens from every page, and gives the bar back", async ({ browser, baseURL }) => {
  const { page, close } = await open(browser, baseURL, "account/");
  await expect(bar(page).getByRole("link", { name: "ההזמנות שלי" })).toHaveAttribute("aria-current", "page");
  await bar(page).getByRole("link", { name: /^העגלה/ }).tap();
  const drawer = page.getByRole("dialog", { name: "עגלת הקניות" });
  await expect(drawer).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  await drawer.getByRole("button", { name: "סגירת העגלה" }).tap();
  await expect(bar(page).getByRole("button", { name: /^העגלה/ })).toBeFocused();
  await close();
});

test("management: big buttons, all of them lead somewhere", async ({ browser, baseURL }) => {
  const { page, close } = await open(browser, baseURL, "admin/", { role: "manager" });
  const tiles = page.getByRole("navigation", { name: "מסכי הניהול" });
  await expect(tiles).toBeVisible();
  await tiles.getByRole("button", { name: /עוד/ }).tap();
  const links = await tiles.getByRole("link").evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).href));
  expect(links.length).toBe(16);
  for (const href of links) expect((await page.request.get(href)).status(), href).toBe(200);
  await noSideways(page);
  await tiles.getByRole("link", { name: /קטלוג ורווחית/ }).tap();
  await expect(page.getByRole("button", { name: "קטלוג", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(tiles).toHaveCount(0);
  await bar(page).getByRole("link", { name: "ניהול" }).tap();
  await expect(tiles).toBeVisible();
  await close();
});

for (const [width, height] of [[360, 640], [667, 375]]) test(`${width}×${height}: what "add" answers leaves room for the page, and the page still ends above it`, async ({ browser, baseURL }) => {
  const { page, close } = await open(browser, baseURL, `product/?id=${PRODUCTS[6].id}`, { width, height });
  const add = page.getByRole("button", { name: /הוספה לעגלה/ });
  const before = await box(add);
  // Five are not two whole packs: both answers at once.
  await page.getByLabel("כמות", { exact: true }).fill("5");
  await add.tap();
  await expect(page.getByText(/נוסף לעגלה/)).toBeVisible();
  const said = page.getByText(/עיגלנו ל/);
  await expect(said).toBeVisible();
  await expect.poll(async () => Math.round((await box(add)).y), "it stayed under his finger").toBe(Math.round(before.y));
  const top = (await box(said)).y;
  expect(height - top).toBeLessThan(180);
  await expect.poll(async () => { await toEnd(page); const b = await box(page.locator("footer")); return b.y + b.height; }).toBeLessThanOrEqual(top);
  await close();
});

test("the longest sums fit into both bars", async ({ browser, baseURL }) => {
  const dear = { ...PRODUCTS[6], price: 1234.56, name: "משאית מיכלית גדולה עם שלט רחוק, אורות, צלילים וסוללות נטענות בקופסת מתנה מהודרת 1/12 קרטון 144 יח" };
  const cart = { [dear.id]: { qty: 100, name: dear.name, price: dear.price, sku: dear.sku, picture_link: "", display_qty: 4, display_name: "מארז" } };
  const shop = { products: [dear, ...PRODUCTS.filter((p) => p.id !== dear.id)] };
  const { page, close } = await open(browser, baseURL, "catalog/", { width: 360, height: 640, cart, shop });
  // A manager has no sum there (D-035).
  await expect(bar(page)).toContainText("₪123,456.00");
  await expect(bar(page).locator("a, button")).toHaveCount(3);
  const fits = (l: ReturnType<Page["locator"]>) => l.evaluateAll((all) => all.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent));
  expect(await fits(bar(page).locator("a, button"))).toEqual([]);
  await noSideways(page);
  await page.goto(`product/?id=${dear.id}`);
  await page.getByLabel("כמות", { exact: true }).fill("40000");
  const add = page.getByRole("button", { name: /הוספה לעגלה/ });
  await expect(add).toContainText("₪49,382,400.00");
  expect(await fits(add)).toEqual([]);
  expect((await box(add)).height).toBeLessThan(70);
  await noSideways(page);
  await close();
});

test("an answer that is brought into sight stops above the bar", async ({ browser, baseURL }) => {
  // One product of the old order is gone, so "order again" stays here and says so under its button.
  const { page, close } = await open(browser, baseURL, "account/", { width: 360, height: 520, shop: { products: PRODUCTS.filter((p) => p.id !== "p3") } });
  await page.getByRole("button", { name: /הזמינו שוב/ }).tap();
  const cta = page.getByRole("link", { name: "מעבר לעגלה" });
  await expect(cta).toBeVisible();
  await expect.poll(async () => { const b = await box(cta); return b.y + b.height; }).toBeLessThanOrEqual((await box(bar(page))).y);
  await close();
});

test("the list behind an open cart does not move, also at its end", async ({ browser, baseURL }) => {
  const { page, close } = await open(browser, baseURL, "catalog/");
  const last = page.locator(".kt-card[data-pid]").last();
  await expect(last).toBeVisible();
  await toEnd(page);
  await page.waitForTimeout(300);
  const before = (await box(last)).y;
  await bar(page).getByRole("button", { name: /^העגלה/ }).tap();
  await expect(page.getByRole("dialog", { name: "עגלת הקניות" })).toBeVisible();
  expect(Math.abs((await box(last)).y - before), "behind the cart").toBeLessThan(2);
  await page.goBack();
  await expect(bar(page)).toBeVisible();
  expect(Math.abs((await box(last)).y - before), "and after it").toBeLessThan(2);
  await close();
});

test("on paper there is no bar, and nothing is folded away", async ({ browser, baseURL }) => {
  // A4 with the usual margins is 718 px: as narrow as a phone.
  const { page, close } = await open(browser, baseURL, "catalog/", { role: "manager", width: 718, height: 1000 });
  await expect(bar(page)).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(bar(page)).toBeHidden();
  await page.setViewportSize({ width: 600, height: 900 });
  await expect(page.locator("#kt-sort")).toBeVisible();
  await page.goto(`product/?id=${PRODUCTS[6].id}`);
  await expect(page.getByRole("button", { name: /הוספה לעגלה/ })).toBeVisible();
  expect(await page.getByRole("button", { name: /הוספה לעגלה/ }).evaluate((b) => { let e: Element | null = b; while (e && getComputedStyle(e).position !== "fixed") e = e.parentElement; return e; })).toBeNull();
  await page.goto("admin/");
  await expect(page.getByRole("heading", { name: "ניהול" })).toBeVisible();
  await expect(bar(page)).toBeHidden();
  await expect(page.getByRole("navigation", { name: "מסכי הניהול" })).toBeHidden();
  await close();
});

test("a computer has none of it", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL, locale: "he-IL" });
  await mockSupabase(context, { rocket: true, shop: newShop({ profile: { ...PROFILE, role: "manager" } }) });
  await seedSession(context);
  const page = await context.newPage();
  await page.goto("catalog/");
  // A manager has the prices, the columns and the order of the list behind one button on every screen (D-051).
  const tools = page.getByRole("button", { name: /^סינון ומיון|סגירה/ });
  await expect(page.locator("#kt-sort")).toBeHidden();
  await tools.click();
  await expect(page.locator("#kt-sort")).toBeVisible();
  await tools.click();
  await expect(bar(page)).toBeHidden();
  await expect(page.getByRole("button", { name: /^🛒 סיום הזמנה \(2 מוצרים\)$/ })).toBeVisible();
  // The menu of a manager is one normal row, and all of it is seen.
  expect((await box(menu(page))).height).toBe(44);
  for (const x of await menu(page).getByRole("button").all()) await expect(x).toBeInViewport({ ratio: 0.98 });
  await page.goto("admin/");
  await expect(page.getByRole("heading", { name: "ניהול" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "מסכי הניהול" })).toBeHidden();
  await context.close();
});

for (const [width, height] of [[800, 1280], [1280, 800]]) test(`${width}×${height}: a manager has the search and the products first, a customer his banner and his filters`, async ({ browser, baseURL }) => {
  const him = await open(browser, baseURL, "catalog/", { role: "manager", width, height });
  const first = him.page.locator(".kt-card[data-pid]").first();
  await expect(first).toBeVisible();
  await expect(him.page.getByRole("region", { name: "מחיר ההזמנה" })).toBeVisible();
  expect((await box(first)).y).toBeLessThan(345); // it was 663
  const add = await box(first.getByRole("button", { name: /^הוספה/ }));
  expect(add.y + add.height).toBeLessThanOrEqual(height);
  await expect(him.page.getByText("כל הצעצועים שילדים אוהבים")).not.toBeInViewport();
  await expect(him.page.getByText("משלוח לכל הארץ").first()).toBeHidden();
  await noSideways(him.page);
  // What is chosen behind the button is said on it.
  await him.page.getByRole("button", { name: "סינון ומיון" }).tap();
  await him.page.getByRole("group", { name: "סינון לפי מחיר" }).getByRole("button", { name: "₪5–10" }).tap();
  await him.page.getByRole("button", { name: /סגירה/ }).tap();
  await expect(him.page.getByRole("button", { name: "סינון: ₪5–10" })).toBeVisible();
  await him.close();
  const other = await open(browser, baseURL, "catalog/", { width, height });
  await expect(other.page.getByText("כל הצעצועים שילדים אוהבים")).toBeInViewport();
  await expect(other.page.locator("#kt-sort")).toBeVisible();
  await expect(other.page.getByRole("button", { name: "סינון ומיון" })).toBeHidden();
  await other.close();
});

test("the menu of a manager: four groups on every screen, nothing to slide, and each opens its screens as big buttons", async ({ browser, baseURL }) => {
  for (const width of [320, 393]) {
    const { page, close } = await open(browser, baseURL, "catalog/", { role: "manager", width });
    const groups = menu(page).getByRole("button"), links = menu(page).getByRole("link");
    for (const [path, group, name] of [["catalog/", "הזמנות", "הזמנה חדשה"], ["admin/", "הזמנות", "כל ההזמנות"], ["admin/quotes/", "הזמנות", "הצעות מחיר"], ["admin/documents/", "כספים", "חשבוניות וזיכויים"], ["admin/collect/", "כספים", "גבייה"], ["admin/reports/", "כספים", "דוחות"],
      ["admin/customers/", "לקוחות", "חיפוש והנחות"], ["admin/customer/", "לקוחות", "כרטיס לקוח"], ["admin/prices/", "מוצרים", "מחירים"], ["admin/inventory/", "מוצרים", "מלאי"], ["admin/finished/", "מוצרים", "מוצרים שנגמרו"], ["admin/hidden/", "מוצרים", "הסתרה מהאתר"],
      ["admin/collections/", "", ""], ["admin/team/", "", ""], ["", "", ""], ["account/", "", ""], [`product/?id=${PRODUCTS[0].id}`, "הזמנות", "הזמנה חדשה"]].slice(0, width === 320 ? 4 : 99)) {
      await page.goto(path);
      if (name === "חשבוניות וזיכויים") await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
      await expect(groups, path).toHaveText([/הזמנות/, /כספים/, /לקוחות/, /מוצרים/]);
      expect((await box(menu(page))).height, path).toBe(44);
      for (const x of await groups.all()) { await expect(x).toBeInViewport({ ratio: 0.98 }); expect(await x.evaluate((e) => e.scrollWidth - e.clientWidth), path).toBeLessThanOrEqual(0); }
      await expect(menu(page).locator("[data-here]"), path).toHaveCount(group ? 1 : 0);
      await noSideways(page);
      if (!group) continue;
      await menu(page).getByRole("button", { name: group }).tap();
      await expect(menu(page).locator("[aria-current]").getByText(name, { exact: true })).toBeVisible();
      for (const x of await links.all()) { await expect(x).toBeInViewport({ ratio: 0.98 }); expect((await box(x)).height).toBeGreaterThanOrEqual(60); }
      await noSideways(page);
    }
    await close();
  }
});

test("the groups of the menu: over the search field, closed by a press beside it, by Escape and by going there", async ({ browser, baseURL }) => {
  const { page, close } = await open(browser, baseURL, "catalog/", { role: "manager" });
  const money = menu(page).getByRole("button", { name: "כספים" }), links = menu(page).getByRole("link");
  await money.tap();
  await expect(links).toHaveCount(3);
  await money.tap();
  await expect(links).toHaveCount(0);
  await money.tap();
  await menu(page).getByRole("button", { name: "מוצרים" }).tap();
  await expect(links).toHaveCount(4);
  await page.keyboard.press("Escape");
  await expect(links).toHaveCount(0);
  await money.tap();
  await page.touchscreen.tap(200, 700);
  await expect(links).toHaveCount(0);
  await money.tap();
  await links.filter({ hasText: "גבייה" }).tap(); // a tap that lands on what lies above it would fail here
  await expect(page).toHaveURL(/\/admin\/collect\/$/);
  await expect(links).toHaveCount(0);
  await expect(menu(page).locator("[data-here]")).toContainText("כספים");
  await close();
});

test("nothing moves when the page comes to life: the menu of a manager has its place, and nobody else has an empty one", async ({ browser, baseURL }) => {
  for (const role of ["manager", "customer"]) {
    const { page, close } = await open(browser, baseURL, "catalog/", { role });
    await expect(page.locator(".kt-card[data-pid]").first()).toBeVisible();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("kt_identity_v1"))).toContain(role);
    for (const path of role === "manager" ? ["", "catalog/", "admin/customers/"] : ["", "catalog/"]) {
      const top = async () => (await box(page.locator("main"))).y;
      // The page as it comes, before a line of it has run. The files are held back: if they failed, it would load itself again.
      const js = /\/_next\/static\/chunks\/.*\.js/;
      await page.route(js, () => undefined);
      await page.goto(path, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => [...document.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")].every((l) => l.sheet));
      const before = await top();
      await page.unroute(js);
      await page.goto(path);
      if (role === "manager") await expect(menu(page)).toBeVisible(); else await expect(page.locator(path ? ".kt-card[data-pid]" : "main h1").first()).toBeVisible();
      if (!path) await page.waitForTimeout(600);
      expect(await top(), `${role}, ${path}`).toBe(before);
    }
    await close();
  }
});

test("a manager opens the site: his work in big buttons, and the order that he began first. A customer sees the shop", async ({ browser, baseURL }) => {
  const { page, close } = await open(browser, baseURL, "", { role: "manager", cart: { [PRODUCTS[3].id]: { name: PRODUCTS[3].name, price: 38, qty: 3 } } });
  const main = page.locator("main");
  await expect(main.getByRole("heading", { level: 1 })).toContainText("מה עושים?");
  await expect(main.getByRole("link", { name: "לקטלוג", exact: true })).toHaveCount(0);
  for (const name of ["הוספת מוצרים", "הזמנות", "הצעות מחיר", "חשבוניות", "לקוחות", "גבייה", "מלאי"]) {
    const link = main.getByRole("link", { name: new RegExp(`^\\W*${name}`) }).first();
    await expect(link, name).toBeVisible();
    expect((await page.request.get((await link.getAttribute("href"))!)).status(), name).toBe(200);
  }
  await noSideways(page);
  await main.getByRole("link", { name: /המשך ההזמנה/ }).tap();
  await expect(page.getByRole("dialog", { name: "עגלת הקניות" })).toBeVisible();
  await close();
  const other = await open(browser, baseURL, "", { role: "customer" });
  await expect(other.page.locator("main").getByRole("link", { name: "לקטלוג", exact: true })).toBeVisible();
  await expect(other.page.getByText("מה עושים?")).toHaveCount(0);
  await other.close();
});

test("a customer has no menu and no prices to change, and does not download them", async ({ browser, baseURL }) => {
  const seen: Record<string, string> = {};
  for (const role of ["manager", "customer"]) {
    const { page, close } = await open(browser, baseURL, "accessibility/", { role });
    let code = "";
    page.on("response", (r) => { if (/\/_next\/static\/.*\.js/.test(r.url())) void r.text().then((t) => { code += t; }, () => undefined); });
    await page.goto("catalog/");
    await page.locator(".kt-card[data-pid] a").first().tap();
    await expect(page).toHaveURL(/\/product\//);
    await expect(page.getByRole("button", { name: "בחרו כמות להוספה לעגלה" })).toBeVisible();
    await page.goto(`product/?id=${PRODUCTS[0].id}`);
    await page.goto("account/");
    await expect(menu(page)).toHaveCount(role === "manager" ? 1 : 0);
    await page.waitForLoadState("networkidle");
    seen[role] = code;
    await close();
  }
  for (const words of ["פריטים ומחירים", "להזמנה הזאת בלבד", "מספר עוסק או ח.פ."]) { expect(seen.manager, words).toContain(words); expect(seen.customer, words).not.toContain(words); }
});
