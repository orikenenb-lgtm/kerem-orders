import { test, expect, devices, type Browser, type Page } from "@playwright/test";
import { mockSupabase, newShop, PRODUCTS, PROFILE, seedSession } from "./mockSupabase";

// The site under a thumb: what is on the first screen, and that no bar covers what it must not (docs/DECISIONS.md, D-033).

const { defaultBrowserType: _, ...PIXEL } = devices["Pixel 7"];
async function open(browser: Browser, baseURL: string | undefined, path: string, { role = "customer", width = 393, height = 780 } = {}) {
  const context = await browser.newContext({ ...PIXEL, viewport: { width, height }, baseURL, locale: "he-IL" });
  await mockSupabase(context, { rocket: true, shop: newShop({ profile: { ...PROFILE, role } }) });
  await seedSession(context);
  const page = await context.newPage();
  await page.goto(path);
  return { page, close: () => context.close() };
}
const bar = (page: Page) => page.getByRole("navigation", { name: "הסרגל התחתון" });
const box = async (l: ReturnType<Page["locator"]>) => (await l.boundingBox())!;
const noSideways = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
const toEnd = (page: Page) => page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));

for (const width of [360, 393, 430]) test(`${width} px: two whole products on the first screen, above the bar`, async ({ browser, baseURL }) => {
  const { page, close } = await open(browser, baseURL, "catalog/", { width });
  const cards = page.locator(".kt-card[data-pid]");
  await expect(cards.first()).toBeVisible();
  const top = (await box(bar(page))).y;
  for (const i of [0, 1]) { const b = await box(cards.nth(i)); expect(b.y + b.height, `card ${i}`).toBeLessThanOrEqual(top + 1); }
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
  const add = page.getByRole("button", { name: /הוספה לעגלה/ });
  await expect(add).toContainText("₪240.00");
  const before = await box(add);
  expect(before.y + before.height).toBeLessThanOrEqual(780);
  await page.getByRole("button", { name: "עוד", exact: true }).tap();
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
  expect(links.length).toBe(13);
  for (const href of links) expect((await page.request.get(href)).status(), href).toBe(200);
  await noSideways(page);
  await tiles.getByRole("link", { name: /קטלוג ורווחית/ }).tap();
  await expect(page.getByRole("button", { name: "קטלוג", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(tiles).toHaveCount(0);
  await bar(page).getByRole("link", { name: "ניהול" }).tap();
  await expect(tiles).toBeVisible();
  await close();
});

test("a computer has none of it", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL, locale: "he-IL" });
  await mockSupabase(context, { rocket: true, shop: newShop({ profile: { ...PROFILE, role: "manager" } }) });
  await seedSession(context);
  const page = await context.newPage();
  await page.goto("catalog/");
  await expect(page.locator("#kt-sort")).toBeVisible();
  await expect(bar(page)).toBeHidden();
  await expect(page.getByRole("button", { name: /^🛒 העגלה/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "סינון ומיון" })).toBeHidden();
  await page.goto("admin/");
  await expect(page.getByRole("heading", { name: "ניהול" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "מסכי הניהול" })).toBeHidden();
  await context.close();
});
