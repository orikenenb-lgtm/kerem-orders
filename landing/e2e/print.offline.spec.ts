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

test("a tax invoice: the series is opened once, one order gives one invoice, the first print is the original", async ({ browser, baseURL }) => {
  const x = await open(browser, baseURL, "admin/print/?order=x"), { page } = x, asked: [string, Record<string, unknown>][] = [];
  type Row = Record<string, unknown>;
  let start: number | null = null, invoice: Row | null = null;
  await page.context().route(/rpc\/paper(s_list|_\w+)/, async (route) => {
    const name = route.request().url().split("/rpc/")[1].split("?")[0], a = (route.request().postDataJSON() ?? {}) as Row;
    asked.push([name, a]);
    const no = (message: string) => route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ code: "P0001", message, details: null, hint: null }) });
    let out: unknown = null;
    if (name === "paper_head") out = { email: "mail@example.invalid", motto: "", card: { address: "הגפן 3", city: "חיפה", vat: "511111111" }, invoices: { open: start !== null, next: start, prefix: "91/" } };
    if (name === "paper_open") { start = a.p_start as number; out = {}; }
    if (name === "paper_of") out = invoice;
    if (name === "papers_list") out = invoice ? [invoice] : [];
    if (name === "paper_issue") {
      if (Number(a.p_total) > 5900 && !a.p_allocation && !a.p_without) return no("PAPER_ALLOCATION");
      const buyer = a.p_customer as Row;
      invoice ??= { id: "p1", number: `91/00${start}`, order_id: ID, quote_number: null, customer_name: buyer.name, total: a.p_total, issued_at: "2026-12-27T19:00:00Z", issued_name: "קובי", printed_at: null, cancelled_at: null, cancel_reason: null, booked_at: null, allocation: null,
        doc: { ...buyer, agent: "", total: a.p_total, discount: 0, discount_percent: 0, before_vat: 4048.14, vat_sum: 728.66, vat_percent: 18, allocation: a.p_allocation, maker: "קובי", lines: lines.map((l) => ({ key: l.id, code: l.product_sku, name: l.product_name, quantity: l.quantity, gross: 7, net: 5.6, total: l.quantity * 5.6 })) } };
      out = invoice;
    }
    if (name === "paper_mark") { invoice = { ...invoice!, ...(a.p_what === "printed" ? { printed_at: "2026-12-27T19:01:00Z" } : a.p_what === "booked" ? { booked_at: "2026-12-28T08:00:00Z" } : { cancelled_at: "2026-12-28T08:00:00Z", cancel_reason: a.p_reason }) }; out = invoice; }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(out) });
  });
  await page.goto(`admin/print/?order=${ID}`);
  const box = page.getByRole("region", { name: "חשבונית מס" }), sheet = page.locator("article");
  await page.getByRole("button", { name: "חשבונית מס", exact: true }).tap();
  // Closed: no invoice without the word of the accountant.
  await expect(sheet).toHaveCount(0);
  await expect(box.getByRole("button", { name: "שמירה" })).toBeDisabled();
  await box.getByLabel("המספר הראשון").fill("1001");
  await box.getByLabel(/תחילית/).fill("91/");
  await expect(box).toContainText("91/001001");
  await box.getByRole("checkbox").check();
  await box.getByRole("button", { name: "שמירה" }).tap();
  // The customer as he is known, and a question before it goes out.
  await expect(box.getByLabel("שם הלקוח")).toHaveValue("צעצועי הצפון");
  await expect(box.getByLabel("ח.פ / עוסק מורשה")).toHaveValue("511111111");
  await box.getByRole("button", { name: "הוצאת חשבונית מס" }).tap();
  expect(asked.some(([n]) => n === "paper_issue")).toBe(false);
  await box.getByRole("button", { name: "כן, להוציא" }).tap();
  await expect(sheet.getByRole("heading").first()).toHaveText("חשבונית מס");
  await expect(sheet).toContainText("91/001001");
  await expect(sheet).toContainText("מקור");
  await expect(sheet).toContainText("ע-מ/ת-ז: 511111111");
  await expect(sheet).toContainText('סה"כ לתשלום:4,776.80');
  expect(asked.filter(([n]) => n === "paper_issue").map(([, a]) => [a.p_order, a.p_total])).toEqual([[ID, 4776.8]]);
  // He went back from the print window: it is still the original. Then he printed, and the next one is a copy.
  await page.getByRole("button", { name: /הדפסה או שמירה/ }).tap();
  await page.getByRole("button", { name: "לא, אדפיס שוב" }).tap();
  await expect(sheet).toContainText("מקור");
  await page.getByRole("button", { name: /הדפסה או שמירה/ }).tap();
  await page.getByRole("button", { name: "כן", exact: true }).tap();
  await expect(sheet).toContainText("העתק");
  // It is there after a reload too, and on the list until it is entered in Rivhit.
  await page.goto("admin/print/");
  await expect(page.locator("main")).toContainText("חשבונית אחת מחכה להכנסה לרווחית.");
  await page.getByRole("button", { name: "הוכנסה לרווחית?" }).tap();
  await expect(page.locator("main")).toContainText("הכול הוכנס לרווחית.");
  await page.getByRole("link", { name: "פתיחה" }).tap();
  await expect(sheet).toContainText("91/001001");
  await box.getByRole("button", { name: "ביטול החשבונית" }).tap();
  await box.getByLabel("למה לבטל?").fill("טעות בכמות");
  await box.getByRole("button", { name: "לבטל את החשבונית" }).tap();
  await expect(sheet).toContainText("מבוטלת");
  await x.close();
});

test("above 5,000 before VAT an invoice asks for the allocation number", async ({ browser, baseURL }) => {
  const big = { ...ORDER, order_items: [{ ...lines[0], unit_price: 100, quantity: 80 }] };
  const { page, close } = await open(browser, baseURL, "admin/print/?order=x", { answer: () => big });
  await page.context().route(/rpc\/paper_\w+/, (r) => r.fulfill({ status: 200, contentType: "application/json", body: r.request().url().includes("paper_head") ? JSON.stringify({ card: {}, invoices: { open: true, next: 7, prefix: "" } }) : "null" }));
  await page.goto(`admin/print/?order=${ID}&as=invoice`);
  const go = page.getByRole("button", { name: "הוצאת חשבונית מס" });
  await expect(page.getByRole("region", { name: "חשבונית מס" })).toContainText("₪6,779.66");
  await expect(go).toBeDisabled();
  await page.getByLabel("מספר הקצאה", { exact: true }).fill("123456789");
  await expect(go).toBeEnabled();
  await page.getByLabel("מספר הקצאה", { exact: true }).fill("");
  await page.getByLabel("להוציא בלי מספר הקצאה").check();
  await expect(go).toBeEnabled();
  await close();
});
