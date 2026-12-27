import { expect, test, type Browser, type Route } from "@playwright/test";
import ExcelJS from "exceljs";
import { staffAccessFor } from "./mockInventory";
import { mockSupabase, newShop, ORDER, PRODUCTS, PROFILE, seedSession } from "./mockSupabase";

// "הורדת גיבוי לאקסל" on a phone: the file that comes down is opened and read, and
// a part that can not be read means no file and a sentence that names it. (Paging,
// formulas and odd characters: tests/backup.test.mjs.)

const HEAD = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "access-control-expose-headers": "*" };
type Tables = Record<string, unknown[] | "broken">;

async function visit(browser: Browser, baseURL: string | undefined, tables: Tables) {
  const context = await browser.newContext({ viewport: { width: 393, height: 786 }, isMobile: true, hasTouch: true, locale: "he-IL", timezoneId: "Asia/Jerusalem", baseURL });
  await mockSupabase(context, { rocket: true, shop: newShop({ profile: { ...PROFILE, role: "manager" }, staff: { ...staffAccessFor("owner") } }) });
  await seedSession(context, {});
  const rivhit: string[] = [];
  context.on("request", (r) => { if (/functions\/v1\/(?!rivhit-img)/.test(r.url())) rivhit.push(r.url()); });
  await context.route(/\/rest\/v1\/(orders|order_items|customers|products|price_overrides|rivhit_sync_runs)\?/, async (r: Route) => {
    const url = new URL(r.request().url());
    const rows = tables[url.pathname.split("/").pop()!] ?? [];
    if (rows === "broken") return r.fulfill({ status: 500, headers: HEAD, json: { message: "upstream" } });
    return r.fulfill({ headers: { ...HEAD, "content-range": `0-${Math.max(0, rows.length - 1)}/${rows.length}` }, json: url.searchParams.has("id") && url.searchParams.get("id")!.startsWith("gt.") ? [] : rows });
  });
  await context.route(/\/rest\/v1\/rpc\/(is_manager|quotes_search|quote_get)/, async (r) => {
    if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers: HEAD });
    const name = new URL(r.request().url()).pathname.split("/").pop();
    const { p_offset } = (r.request().postDataJSON() ?? {}) as { p_offset?: number };
    const quote = { number: 5321, customer_name: "צעצועי הצפון", doc_date: "2026-12-24", amount: 1200, line_count: 1, pick_status: "picked" };
    return r.fulfill({ headers: HEAD, json: name === "is_manager" ? true : name === "quotes_search" ? (p_offset ? [] : [quote]) : { lines: [{ line: 1, description: "בובה", quantity: 4, price_nis: 300, total_line: 1200 }] } });
  });
  // Rivhit is down: whatever asks it, waits for nothing.
  await context.route(/\/functions\/v1\/(?!rivhit-img)/, (r) => r.fulfill({ status: 502, headers: HEAD, json: {} }));
  const page = await context.newPage();
  await page.goto("admin/?tab=products");
  return { page, context, rivhit };
}
const goods = (): Tables => ({
  orders: [{ ...ORDER, business_name: "=חנות", created_at: "2026-12-27T08:30:00Z" }],
  order_items: ORDER.order_items.map((i) => ({ ...i, order_id: ORDER.id })),
  customers: [{ id: "c1", rivhit_id: 301, name: "צעצועי הצפון", is_active: true }],
  products: PRODUCTS.map((p) => ({ ...p, is_active: true })),
  price_overrides: [], rivhit_sync_runs: [],
});

test("backup: one tap, the whole file, without a question to Rivhit", async ({ browser, baseURL }) => {
  const { page, context, rivhit } = await visit(browser, baseURL, goods());
  const button = page.getByRole("button", { name: "הורדת גיבוי לאקסל" });
  await button.scrollIntoViewIfNeeded();
  expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  rivhit.length = 0;
  const [file] = await Promise.all([page.waitForEvent("download"), button.click()]);
  expect(rivhit).toEqual([]);
  expect(file.suggestedFilename()).toMatch(/^(גיבוי-כרם-טויס-\d{4}-\d{2}-\d{2}-\d{4}\.xlsx|download)$/); // this Chromium drops a Hebrew name
  await expect(page.getByRole("status").filter({ hasText: "הגיבוי ירד" })).toContainText(`${PRODUCTS.length} מוצרים`);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(await file.path());
  expect(wb.worksheets.map((w) => [w.name, w.rowCount - 1])).toEqual([["מידע", expect.any(Number)], ["הזמנות", 1], ["שורות הזמנה", 2], ["לקוחות", 1], ["מוצרים", PRODUCTS.length], ["הצעות מחיר", 1], ["שורות הצעות", 1]]);
  expect(wb.getWorksheet("הזמנות")!.getRow(2).getCell(2).value).toBe("=חנות");
  // The clock of the phone: 08:30 in Greenwich is 10:30 here.
  expect((wb.getWorksheet("הזמנות")!.getRow(2).getCell(1).value as Date).toISOString()).toBe("2026-12-27T10:30:00.000Z");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/backup-ok.png` });
  await context.close();
});

test("backup: a part that can not be read is named, and there is no file", async ({ browser, baseURL }) => {
  const { page, context } = await visit(browser, baseURL, { ...goods(), customers: "broken" });
  let files = 0;
  page.on("download", () => { files++; });
  await page.getByRole("button", { name: "הורדת גיבוי לאקסל" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "לא הצלחנו לקרוא את הלקוחות, ולכן לא ירד קובץ" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "הורדת גיבוי לאקסל" })).toBeEnabled();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/backup-failed.png` });
  expect(files).toBe(0);
  await context.close();
});
