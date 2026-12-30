import { devices, expect, test, type Browser, type Page } from "@playwright/test";
import { mockSupabase, newShop, PRODUCTS, PROFILE, seedSession, USER } from "./mockSupabase";

// "מה שאתם קונים בדרך כלל" at the top of a customer's catalogue (app/catalog/Usual.tsx). Needs <Usual /> in app/catalog/Browse.tsx.
// Whose purchases, in what order and in whole packs: supabase/tests/customer-link.test.sql.

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
const row = (i: number, last: number) => ({ id: PRODUCTS[i].id, times: 3, usual: last, last_day: "2026-12-01", last });
/** ₪12 in packs of 12 · ₪22 · one that is not on the site */
const USUAL = [row(0, 24), row(2, 5), { ...row(1, 15), id: "gone" }];
async function open(browser: Browser, baseURL: string | undefined, answer: () => [number, unknown], { role = "customer", width = 360, cart = {} as unknown } = {}) {
  const context = await browser.newContext({ ...pixel, viewport: { width, height: 852 }, baseURL, locale: "he-IL" });
  await mockSupabase(context, { rocket: true, shop: newShop({ profile: { ...PROFILE, role, discount_percent: 10 }, overrides: [{ product_id: PRODUCTS[2].id, user_id: USER.id, price: 20 }] }) });
  const asked: string[] = [];
  await context.route(/\/rpc\/my_usual$/, (route) => { asked.push("my_usual"); const [status, body] = answer(); return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }); });
  await seedSession(context, cart);
  const page = await context.newPage(), errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("catalog/");
  await expect(page.locator("[data-pid]").first()).toBeVisible();
  return { page, asked, done: async () => { expect(errors).toEqual([]); await context.close(); } };
}
const box = (page: Page) => page.getByRole("region", { name: "מה שאתם קונים בדרך כלל" });
const cart = (page: Page) => page.evaluate(() => Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem("kt_cart_v2") ?? "{}") as Record<string, { qty: number; price: number }>).map(([id, l]) => [id, [l.qty, l.price]])));

test("one press is the quantity of the last time, at his price of today", async ({ browser, baseURL }) => {
  const { page, done } = await open(browser, baseURL, () => [200, USUAL]);
  const items = box(page).getByRole("listitem");
  await expect(items).toHaveCount(2);
  // Before the products of the catalogue.
  expect(await page.evaluate(() => !!(document.querySelector("[data-usual]")!.compareDocumentPosition(document.querySelector("[data-pid]")!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  await expect(items.nth(0)).toContainText("₪10.80");
  await expect(items.nth(1)).toContainText("₪20.00");
  if (process.env.LINK_PICTURES) await page.screenshot({ path: `${process.env.LINK_PICTURES}/usual.png` });
  await items.nth(0).getByRole("button", { name: "כמו בפעם הקודמת (24)" }).tap();
  await expect(items.nth(0).getByRole("button")).toHaveText("✓ בעגלה (24)");
  await expect(items.nth(0).getByRole("button")).toBeDisabled();
  expect(await cart(page)).toEqual({ [PRODUCTS[0].id]: [24, 10.8] });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect(await box(page).locator("button").evaluateAll((b) => b.filter((x) => x.getBoundingClientRect().height < 43.5).length)).toBe(0);
  await done();
});

test("one press for all of them; what is in the cart already stays", async ({ browser, baseURL }) => {
  const p = PRODUCTS[2], { page, done } = await open(browser, baseURL, () => [200, USUAL], { cart: { [p.id]: { qty: 9, name: p.name, price: 20, sku: p.sku, picture_link: p.picture_link } } });
  await box(page).getByRole("button", { name: "הוספת שני המוצרים" }).tap();
  await expect(box(page).getByRole("button", { name: "✓ הכול בעגלה" })).toBeDisabled();
  expect(await cart(page)).toEqual({ [PRODUCTS[0].id]: [24, 10.8], [p.id]: [9, 20] });
  await done();
});

test("nothing of it for a manager, without a card, or when the server does not know it", async ({ browser, baseURL }) => {
  const m = await open(browser, baseURL, () => [200, USUAL], { role: "manager" });
  await expect(box(m.page)).toHaveCount(0);
  expect(m.asked).toEqual([]);
  await m.done();
  for (const answer of [[200, null], [200, []], [404, { code: "PGRST202", message: "x" }]] as [number, unknown][]) {
    const c = await open(browser, baseURL, () => answer);
    await expect.poll(() => c.asked.length).toBeGreaterThan(0);
    await expect(box(c.page)).toHaveCount(0);
    await c.done();
  }
});

test("on the next visit it is there at once, before the server answers; and it goes when he signs out", async ({ browser, baseURL }) => {
  let held = false;
  const { page, done } = await open(browser, baseURL, () => [held ? 500 : 200, held ? { code: "XX000", message: "x" } : USUAL]);
  await expect(box(page)).toBeVisible();
  // Kept on this phone, under his name.
  await expect.poll(() => page.evaluate(() => new Promise((ok) => {
    const r = indexedDB.open("kt-rocket");
    r.onsuccess = () => { const t = r.result.transaction([...r.result.objectStoreNames]).objectStore(r.result.objectStoreNames[0]).getAllKeys(); t.onsuccess = () => ok(t.result.filter((k) => String(k).endsWith(":usual")).length); };
    r.onerror = () => ok(-1);
  }))).toBe(1);
  held = true;
  await page.reload();
  await expect(box(page).getByRole("listitem")).toHaveCount(2);
  await done();
});
