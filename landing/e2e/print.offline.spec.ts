import { test, expect, devices, type Browser } from "@playwright/test";
import { open as openQuotes, t } from "./quotesHarness";
import { QuotesState } from "./mockQuotes";
import { mockSupabase, newShop, PROFILE, seedSession, USER } from "./mockSupabase";

// An order on paper, from this site alone: Rivhit is never asked. 71 lines, as the longest real one.

const ID = "abcdef12-2222-4333-8444-555555555555";
const lines = Array.from({ length: 71 }, (_, i) => ({
  id: `i${String(i).padStart(3, "0")}`, product_name: `מוצר מספר ${i + 1} בקופסה A${i} 72 יח`, product_sku: `69288103${10000 + i}`, unit_price: 5.6, quantity: i ? 12 : 13,
  products: { barcode: "", category: i % 2 ? "כדורים" : "בובות", display_qty: 12, display_name: "מארז" },
}));
const ORDER = { id: ID, user_id: USER.id, status: "new", total: 4776.8, created_at: "2026-12-27T10:00:00Z", note: "למסור עד 14:00", business_name: "ישן", customer_name: "צעצועי הצפון", contact_name: "דנה", contact_phone: "050-7654321", rivhit_doc_id: null, rivhit_error: null, push_state: "waiting", order_items: lines };

async function open(browser: Browser, baseURL: string | undefined, path: string, { role = "manager", answer = (): unknown => ORDER, phone = true } = {}) {
  const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
  const context = await browser.newContext({ ...(phone ? pixel : { viewport: { width: 1200, height: 900 } }), baseURL, locale: "he-IL" });
  await mockSupabase(context, { rocket: true, shop: newShop({ profile: { ...PROFILE, role } }) });
  await context.route(/\/rest\/v1\/orders/, (route) => { const a = answer(); return a === "dead" ? route.abort() : route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(route.request().url().includes("id=eq.") ? a : [a]) }); });
  const rivhit: string[] = [];
  context.on("request", (r) => { if (/rivhit-(push|sync|express|audit)|api\.rivhit/.test(r.url())) rivhit.push(r.url()); });
  await seedSession(context, {});
  const page = await context.newPage();
  await page.addInitScript(() => { window.print = () => { (window as unknown as { printed: number }).printed = ((window as unknown as { printed?: number }).printed ?? 0) + 1; }; });
  await page.goto(path);
  return { page, rivhit, close: () => context.close() };
}

test("from the order to the paper: every line, the right sum, and a page after a page", async ({ browser, baseURL }) => {
  const { page, rivhit, close } = await open(browser, baseURL, "admin/");
  await page.getByRole("link", { name: "הדפסת הזמנה abcdef12" }).tap();
  const sheet = page.locator("article");
  await expect(sheet.getByRole("heading").first()).toHaveText("הזמנה");
  await expect(sheet).toContainText("מספר: abcdef12");
  await expect(sheet).toContainText("צעצועי הצפון");
  await expect(sheet).toContainText("למסור עד 14:00");
  await expect(sheet.locator("[data-row]")).toHaveCount(71);
  // Every page has the head of the business and its number, and the sums stand on the last one.
  const pages = await sheet.locator("section").count();
  expect(pages).toBe(3);
  await expect(sheet.locator("section").first()).toContainText("דף 1 מתוך 3");
  await expect(sheet.locator("section").first()).not.toContainText("לתשלום");
  for (let i = 0; i < pages; i++) {
    const page_ = sheet.locator("section").nth(i), foot = (await page_.locator("footer").boundingBox())!.y, last = page_.locator("[data-row], [data-end]").last();
    if (await last.count()) { const b = (await last.boundingBox())!; expect(b.y + b.height, `page ${i + 1}`).toBeLessThanOrEqual(foot + 1); }
  }
  // 13 × 5.60 + 70 × 12 × 5.60 = 4,776.80
  await expect(sheet).toContainText('סה"כ לתשלום:4,776.80');
  await expect(sheet).toContainText('סה"כ ללא מע"מ:4,048.14');
  await expect(sheet).toContainText('מע"מ 18.00%728.66');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: /הדפסה או שמירה/ }).tap();
  expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
  expect(await page.title()).toBe("הזמנה abcdef12 צעצועי הצפון");
  // The same order as a price quote.
  await page.getByRole("button", { name: "הצעת מחיר", exact: true }).tap();
  await expect(sheet.getByRole("heading").first()).toHaveText("הצעת מחיר");
  await expect(sheet).toContainText("עוסק מורשה 512481045");
  expect(rivhit).toEqual([]);
  await close();
});

test("a price quote on paper: a worker prints it from its screen, with the sums of Rivhit, and Rivhit is down", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await openQuotes(browser, baseURL, s, "worker");
  const { page } = x;
  await page.goto("admin/quotes/?q=7741");
  await expect(t(page, "q-line-1")).toBeVisible();
  const doc = s.quotes.get(7741)!.details!;
  await page.route(/functions\/v1\/quotes/, (r) => r.abort());
  await t(page, "q-print").click();
  const sheet = page.locator("article");
  await expect(sheet.getByRole("heading").first()).toHaveText("הצעת מחיר");
  await expect(sheet).toContainText("06/007741");
  await expect(sheet.locator("[data-row]")).toHaveCount(doc.items.length);
  await expect(sheet).toContainText(s.quotes.get(7741)!.customer_name!);
  await expect(sheet).toContainText(`סה"כ לתשלום:${doc.document_total.toLocaleString("en-US", { minimumFractionDigits: 2 })}`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  // One that nobody has opened here: its lines are only in Rivhit, and the page says so.
  s.quotes.get(7739)!.details = null;
  await page.goto("admin/print/?quote=7739");
  await expect(page.locator("main").getByRole("alert")).toContainText("נמצאים רק ברווחית", { timeout: 20_000 });
  await expect(page.getByRole("button", { name: "נסו שוב" })).toBeVisible();
  await page.goto("admin/print/?quote=99");
  await expect(page.locator("main").getByRole("alert")).toHaveText("ההצעה לא נמצאה.");
});

test("the sheet for packing has no prices and goes by category", async ({ browser, baseURL }) => {
  const { page, close } = await open(browser, baseURL, `admin/print/?order=${ID}`);
  await page.getByRole("button", { name: "ליקוט, בלי מחירים" }).tap();
  const sheet = page.locator("article");
  await expect(sheet).toContainText("דף ליקוט");
  await expect(sheet).not.toContainText("₪");
  const all = await sheet.locator("tbody tr").allInnerTexts();
  expect(all).toHaveLength(71);
  expect(all.findIndex((x) => x.includes("כדורים"))).toBe(36);
  expect(all.slice(36).every((x) => x.includes("כדורים"))).toBe(true);
  expect(all[1]).toContain("1 × מארז של 12");
  await close();
});

test("on paper only the sheet is left", async ({ browser, baseURL }) => {
  const { page, close } = await open(browser, baseURL, `admin/print/?order=${ID}`, { phone: false });
  await expect(page.locator("article [data-row]")).toHaveCount(71);
  await page.emulateMedia({ media: "print" });
  const seen = await page.evaluate(() => {
    const sheet = document.querySelector("article")!;
    return [...document.querySelectorAll("body *")].filter((e) => !sheet.contains(e) && !e.contains(sheet) && !["SCRIPT", "STYLE", "TEMPLATE"].includes(e.tagName) && !e.matches(".skip-link") && (e as HTMLElement).offsetHeight > 2 && getComputedStyle(e).visibility !== "hidden").map((e) => `${e.tagName} ${(e as HTMLElement).innerText?.slice(0, 40)}`);
  });
  expect(seen).toEqual([]);
  await close();
});

test("no order, no connection, and not a manager", async ({ browser, baseURL }) => {
  const none = await open(browser, baseURL, "admin/print/?order=x");
  await expect(none.page.locator("main").getByRole("alert")).toHaveText("ההזמנה לא נמצאה.");
  await none.close();
  let dead = true;
  const lost = await open(browser, baseURL, `admin/print/?order=${ID}`, { answer: () => (dead ? "dead" : ORDER) });
  await expect(lost.page.locator("main").getByRole("alert")).toContainText("ההזמנה לא נטענה", { timeout: 20_000 });
  dead = false;
  await lost.page.getByRole("button", { name: "נסו שוב" }).tap();
  await expect(lost.page.locator("article [data-row]")).toHaveCount(71);
  await lost.close();
  const customer = await open(browser, baseURL, `admin/print/?order=${ID}`, { role: "customer" });
  await customer.page.waitForURL(/\/catalog\//);
  await customer.close();
});
