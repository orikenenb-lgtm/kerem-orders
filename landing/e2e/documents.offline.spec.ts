import { devices, expect, test, type Browser, type Page, type Route } from "@playwright/test";
import { bootstrapAnswer, mockSupabase, newShop, PROFILE, seedSession } from "./mockSupabase";
import type { DocList, Issued, OpenDoc } from "../lib/documents";

// Invoices and credit notes on a phone (app/admin/documents). What is proved here: one press is one document whatever happens to the
// answer, what goes out is what he saw, and an invoice that went out is never changed but replaced. How it is sent:
// tests/documents.test.mjs. What the database refuses: supabase/tests/documents.test.sql. No real customer is in this file.

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
const PHONE = { ...pixel, viewport: { width: 393, height: 852 } };
const line = (item_id: number, description: string, quantity: number, price_nis: number) => ({ item_id, catalog_number: item_id ? `C${item_id}` : "", description, quantity, price_nis, bruto_price_nis: price_nis, storage_id: 1 });
const doc = (more: Partial<OpenDoc> = {}): OpenDoc => ({
  type: 1, number: 4581, customer_id: 301, customer_name: "צעצועי הצפון בע\"מ", date: "30/12/2026", comments: "", total: 350, cancelled: false, closed: false, reversal: false, hash: "h1", allocation: null, other: null,
  fixable: { ok: true, reason: null }, lines: [line(501, "כדור גומי", 24, 12.5), line(0, "הובלה", 1, 50)], ...more,
});
const LIST: DocList = { on: true, waiting: [], rows: [
  { type: 1, number: 4581, date: "2026-12-30", customer_id: 301, customer_name: "צעצועי הצפון בע\"מ", amount: 350, cancelled: false, replaced_by: null },
  { type: 3, number: 1502, date: "2026-12-29", customer_id: 302, customer_name: "קיוסק הנמל", amount: 40, cancelled: false, replaced_by: null },
  { type: 1, number: 4570, date: "2026-12-28", customer_id: 302, customer_name: "קיוסק הנמל", amount: 700, cancelled: true, replaced_by: 4571 },
] };
const CUSTOMER = { rivhit_id: 301, name: "צעצועי הצפון בע\"מ", city: "חיפה", phone: "050-0000001", discount_percent: null, price_list_id: null };
const BALL = { id: "p9", rivhit_id: 501, name: "כדור גומי", sku: "6943484452030", barcode: "", price: 6, stock_quantity: 100, picture_link: null, rotation_override: null, is_active: true };

type Body = Record<string, unknown> & { action: string };
type World = { role: string; docs: Record<string, OpenDoc>; made: Map<string, Issued>; calls: Body[]; on: boolean; down?: boolean; issue: (b: Body, w: World) => "lost" | { status: number; body: unknown } | null };
const world = (more: Partial<World> = {}): World => ({ role: "manager", docs: { "1-4581": doc() }, made: new Map(), calls: [], on: true, issue: () => null, ...more });

async function open(browser: Browser, baseURL: string | undefined, w: World, path: string) {
  const context = await browser.newContext({ ...PHONE, baseURL, locale: "he-IL", timezoneId: "Asia/Jerusalem" });
  const shop = newShop({ profile: { ...PROFILE, role: w.role } });
  await mockSupabase(context, { rocket: true, shop });
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify(body) });
  await context.route(/\/rpc\/(documents_list|document_get|document_paper|paper_head|quotes_customers|quotes_products|bought_before|app_bootstrap|rivhit_state|quotes_pending)$/, (route) => {
    const name = route.request().url().split("/").pop()!, b = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    if (name === "app_bootstrap") return json(route, bootstrapAnswer(shop, b.p_have as never));
    if (name === "rivhit_state") return json(route, { down: false, down_since: null, waiting: 0 });
    if (name === "quotes_pending") return json(route, { corrections: [], alerts: [] });
    if (name === "quotes_customers") return json(route, [CUSTOMER]);
    if (name === "quotes_products") return json(route, [BALL]);
    if (name === "bought_before") return json(route, { as_of: null, complete: true, products: { p9: [["invoice", "2026-11-12", 24, 5.6]] } });
    if (name === "paper_head") return json(route, { email: "mail@example.invalid", motto: "", card: { address: "הגפן 3", city: "חיפה", vat: "511111111" }, invoices: { open: false } });
    if (name === "document_paper") { const m = w.made.get(String(b.p_id)); return json(route, m ? { ...m, comments: "תודה", lines: issued(w)[0].lines } : null); }
    if (name === "document_get") return json(route, w.made.get(String(b.p_id)) ?? null);
    return json(route, { ...LIST, on: w.on, rows: LIST.rows.filter((r) => b.p_type === null || r.type === b.p_type) });
  });
  await context.route(/functions\/v1\/documents/, (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 200, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" } });
    const b = route.request().postDataJSON() as Body;
    w.calls.push(b);
    if (b.action === "open") { const d = w.docs[`${b.type}-${b.number}`]; return d ? json(route, d) : json(route, { error: "DOCUMENT_NOT_FOUND", message: "המסמך לא נמצא ברווחית" }, 404); }
    if (b.action === "copy" && w.down) return json(route, { error: "DOCUMENT_RIVHIT_ERROR", message: "רווחית לא ענתה." }, 502);
    if (b.action === "copy") return json(route, { link: `https://api.rivhit.co.il/pdf/${b.type}-${b.number}` });
    const said = w.issue(b, w);
    if (said && said !== "lost") return json(route, said.body, said.status);
    if (!w.made.has(String(b.id))) {
      const credit = b.kind === "credit", gone = b.kind === "fix" || b.kind === "cancel";
      w.made.set(String(b.id), { id: String(b.id), kind: b.kind as Issued["kind"], status: "done", new_number: b.kind === "cancel" ? null : credit ? 1503 : 4582, cancel_number: gone ? 1503 : null, link: b.kind === "cancel" ? null : "https://api.rivhit.co.il/pdf/new",
        last_error: null, total: Number(b.total), source_number: (b.source_number as number | null) ?? null, customer_id: 301, customer_name: CUSTOMER.name });
    }
    return said === "lost" ? route.abort() : json(route, w.made.get(String(b.id)));
  });
  await seedSession(context, {});
  const page = await context.newPage(), errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(path);
  return { page, done: async () => { expect(errors).toEqual([]); await context.close(); } };
}
const issued = (w: World) => w.calls.filter((c) => c.action === "issue");
const main = (page: Page) => page.locator("main");
const picture = async (page: Page, name: string) => { if (process.env.DOC_PICTURES) { await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.DOC_PICTURES}/doc-${name}.png`, fullPage: true }); } };
const fits = async (page: Page) => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  // As high as a finger, except the previous price under a line, which has the whole width of the card.
  expect(await page.evaluate(() => [...document.querySelectorAll("main button, main input, main a[style*='min-height']")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height < 35.5; }).map((e) => e.textContent))).toEqual([]);
};
const field = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true });

test("a new invoice: customer, product, his last price, and one document for two quick presses", async ({ browser, baseURL }) => {
  const w = world(), { page, done } = await open(browser, baseURL, w, "admin/documents/");
  await expect(page.getByTestId("doc-1-4581")).toContainText("חשבונית מס 4581 · 30.12.2026");
  await expect(page.getByTestId("doc-3-1502")).toContainText("−₪40.00");
  await expect(page.getByTestId("doc-1-4570")).toContainText("תוקנה בחשבונית 4571");
  await fits(page); await picture(page, "1-list");
  await page.getByRole("link", { name: "+ חשבונית" }).tap();
  await page.getByTestId("q-customer-search").fill("צפון");
  await page.getByTestId("q-customer-301").tap();
  await expect(page.getByTestId("doc-who")).toHaveText(CUSTOMER.name);
  await page.getByTestId("q-product-search").fill("כדור");
  await page.getByTestId("q-product-501").tap();
  await field(page, "כמות: כדור גומי").fill("24");
  await page.getByRole("button", { name: /קנה ב־₪5\.60 \(12\.11\.2026\)/ }).tap();
  await expect(page.getByTestId("doc-total")).toHaveText("₪134.40");
  await page.getByRole("button", { name: "+ הנחה" }).tap();
  await page.getByTestId("doc-next").tap();
  await expect(main(page)).toContainText("חסר מחיר: הנחה");
  await field(page, "מחיר: הנחה").fill("4.40");
  await expect(page.getByTestId("doc-total")).toHaveText("₪130.00");
  await fits(page); await picture(page, "2-write");
  await page.getByTestId("doc-next").tap();
  await expect(page.getByTestId("doc-check-total")).toHaveText("₪130.00");
  await expect(main(page)).toContainText("מזה מע״מ ₪19.83");
  await fits(page); await picture(page, "3-check");
  expect(issued(w)).toHaveLength(0);
  await expect(page.getByTestId("doc-issue")).toBeEnabled();
  await page.getByTestId("doc-issue").dblclick();
  await expect(page.getByTestId("doc-result")).toContainText("חשבונית מס 4582 יצאה.");
  expect(await page.getByTestId("doc-paper").getAttribute("href")).toBe("https://api.rivhit.co.il/pdf/new");
  await picture(page, "4-done");
  expect(issued(w)).toHaveLength(1);
  expect(issued(w)[0]).toMatchObject({ kind: "invoice", customer_id: 301, total: 130, source_number: null, quote_number: null, sure: false, lines: [{ item_id: 501, quantity: 24, price_nis: 5.6 }, { item_id: 0, description: "הנחה", quantity: 1, price_nis: -4.4 }] });
  await done();
});

test("an invoice from a quote: its lines and its discount, and a second one only when he says so", async ({ browser, baseURL }) => {
  const w = world({ docs: { "6-7780": doc({ type: 6, number: 7780, total: 340, fixable: null }) }, issue: (b) => (b.sure ? null : { status: 409, body: { error: "DOCUMENT_SIMILAR:4581", message: "כבר יש מסמך כזה ללקוח הזה" } }) });
  const { page, done } = await open(browser, baseURL, w, "admin/documents/?new=invoice&from=6-7780");
  await expect(main(page)).toContainText("נלקחו מהצעת מחיר 7780");
  await expect(page.getByTestId("doc-row")).toHaveCount(3);
  await expect(page.getByTestId("doc-total")).toHaveText("₪340.00");
  await page.getByTestId("doc-next").tap();
  await page.getByTestId("doc-issue").tap();
  await expect(main(page)).toContainText("כבר יש מסמך כזה ללקוח הזה: חשבונית מס 4581. להוציא עוד אחת?");
  expect(w.made.size).toBe(0);
  await page.getByRole("button", { name: "כן, להוציא עוד חשבונית" }).tap();
  await expect(page.getByTestId("doc-result")).toContainText("4582 יצאה");
  expect(issued(w).map((x) => [x.sure, x.quote_number])).toEqual([[false, 7780], [true, 7780]]);
  expect(new Set(issued(w).map((x) => x.id)).size).toBe(1);
  await done();
});

test("a mistake in an invoice that went out: a new one in its place", async ({ browser, baseURL }) => {
  const w = world(), { page, done } = await open(browser, baseURL, w, "admin/documents/?doc=1-4581");
  await expect(main(page)).toContainText("₪350.00");
  expect(await page.getByTestId("doc-paper").getAttribute("href")).toBe("https://api.rivhit.co.il/pdf/1-4581");
  await fits(page); await picture(page, "5-sheet");
  await page.getByRole("link", { name: "תיקון החשבונית" }).tap();
  await expect(main(page)).toContainText("חשבונית חדשה, והישנה תבוטל לבד");
  await field(page, "כמות: כדור גומי").fill("20");
  await page.getByRole("button", { name: "מחיקת השורה: הובלה" }).tap();
  await page.getByTestId("doc-next").tap();
  await expect(main(page)).toContainText("בישנה היה ₪350.00. היא תבוטל בזיכוי מלא");
  await picture(page, "6-fix");
  await page.getByTestId("doc-issue").tap();
  await expect(page.getByTestId("doc-result")).toContainText("חשבונית מתוקנת 4582 יצאה, וחשבונית 4581 בוטלה בזיכוי 1503.");
  expect(issued(w)[0]).toMatchObject({ kind: "fix", source_number: 4581, base_hash: "h1", total: 250, customer_id: 301 });
  await done();
});

test("a credit note about some of an invoice, and cancelling all of it", async ({ browser, baseURL }) => {
  const w = world(), { page, done } = await open(browser, baseURL, w, "admin/documents/?doc=1-4581");
  await page.getByRole("link", { name: "זיכוי על חלק" }).tap();
  await expect(page.getByTestId("doc-total")).toHaveText("₪0.00");
  await page.getByTestId("doc-next").tap();
  await expect(main(page)).toContainText("עוד לא נבחר על מה הזיכוי.");
  await field(page, "כמות: כדור גומי").fill("25");
  await page.getByTestId("doc-next").tap();
  await expect(main(page)).toContainText("אי אפשר לזכות יותר ממה שהיה בחשבונית");
  await field(page, "כמות: כדור גומי").fill("2");
  await page.getByTestId("doc-next").tap();
  await page.getByTestId("doc-issue").tap();
  await expect(page.getByTestId("doc-result")).toContainText("זיכוי 1503 יצא.");
  expect(issued(w)[0]).toMatchObject({ kind: "credit", source_number: 4581, base_hash: null, total: 25, lines: [{ item_id: 501, quantity: 2, price_nis: 12.5 }] });

  await page.goto("admin/documents/?doc=1-4581");
  await page.getByRole("button", { name: "ביטול מלא" }).tap();
  await expect(main(page)).toContainText("זיכוי על כל הסכום: ₪350.00");
  await page.getByLabel("למה? (יופיע בזיכוי)").fill("לקוח אחר");
  await page.getByRole("button", { name: "לבטל את חשבונית 4581" }).tap();
  await expect(page.getByTestId("doc-result")).toContainText("חשבונית 4581 בוטלה בזיכוי 1503.");
  expect(issued(w)[1]).toMatchObject({ kind: "cancel", source_number: 4581, base_hash: "h1", comments: "לקוח אחר", lines: [] });
  await done();
});

test("the answer is lost: it is found, and not made again. Also after the page was closed in the middle", async ({ browser, baseURL }) => {
  const w = world({ issue: () => "lost" }), { page, done } = await open(browser, baseURL, w, "admin/documents/?new=credit&customer=301");
  await expect(page.getByTestId("doc-who")).toHaveText(CUSTOMER.name);
  await page.getByRole("button", { name: "+ חזרות" }).tap();
  await field(page, "מחיר: חזרות").fill("80");
  await page.getByTestId("doc-next").tap();
  await page.getByTestId("doc-issue").tap();
  await expect(page.getByTestId("doc-result")).toContainText("זיכוי 1503 יצא.");
  expect(issued(w)).toHaveLength(1);

  // The page closes before any answer: what he wrote is there, with the same id, and what was made is shown instead of a new one.
  await page.goto("admin/documents/?new=credit&customer=301");
  await page.getByRole("button", { name: "+ חוסרים" }).tap();
  await field(page, "מחיר: חוסרים").fill("12");
  await page.reload();
  await expect(main(page)).toContainText("המשכנו ממה שהתחלתם");
  await expect(field(page, "מחיר: חוסרים")).toHaveValue("12");
  const id = await page.evaluate(() => (JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith("kt-doc:"))!)!) as { id: string }).id);
  w.made.set(id, { ...[...w.made.values()][0], id, new_number: 1504 });
  await page.reload();
  await expect(page.getByTestId("doc-result")).toContainText("זיכוי 1504 יצא.");
  expect(issued(w)).toHaveLength(1);
  await done();
});

test("a day without Rivhit: an invoice is opened from our copy and printed, a new one is kept, and until it is out the paper does not say tax invoice", async ({ browser, baseURL }) => {
  const w = world({ down: true, docs: { "1-4581": doc({ stale: "2026-12-31T08:00:00Z", before_vat: 296.61 }) }, issue: (b, x) => {
    const row: Issued = { id: String(b.id), kind: "invoice", status: "approved", new_number: null, cancel_number: null, link: null, last_error: "רווחית לא ענתה", total: Number(b.total), source_number: null, customer_id: 301, customer_name: CUSTOMER.name };
    x.made.set(row.id, row);
    return { status: 200, body: row };
  } });
  const { page, done } = await open(browser, baseURL, w, "admin/documents/?doc=1-4581");
  await expect(main(page)).toContainText("רווחית לא עונה עכשיו. זה העותק ששמור אצלנו");
  await expect(page.getByRole("link", { name: /תיקון החשבונית/ })).toBeVisible();
  await fits(page); await picture(page, "down-1-open");
  await page.getByTestId("doc-paper").tap();
  const sheet = page.locator("article");
  await expect(sheet.getByRole("heading").first()).toHaveText("חשבונית מס");
  for (const text of ["01/004581", "העתק", CUSTOMER.name, "כדור גומי", "הובלה", "350.00", "296.61", "53.39"]) await expect(sheet).toContainText(text);
  await expect(page.getByRole("button", { name: "לפני מע״מ" })).toHaveCount(0);
  await picture(page, "down-2-copy");

  await page.goto("admin/documents/?new=invoice&customer=301");
  await page.getByTestId("q-product-search").fill("כדור");
  await page.getByTestId("q-product-501").tap();
  await field(page, "כמות: כדור גומי").fill("10");
  await field(page, "מחיר: כדור גומי").fill("5");
  await page.getByTestId("doc-next").tap();
  await page.getByTestId("doc-issue").tap();
  await expect(page.getByTestId("doc-result")).toContainText("לבד");
  await fits(page); await picture(page, "down-3-waits");
  await page.getByTestId("doc-paper").tap();
  await expect(sheet.getByRole("heading").first()).toHaveText("חשבון עסקה");
  for (const text of ["לא חשבונית מס", "חשבונית מס תישלח בהמשך", "תודה", "כדור גומי", "50.00"]) await expect(sheet).toContainText(text);
  await picture(page, "down-4-paper");
  // Rivhit is back, and it went out by itself: the same address now shows the invoice.
  const row = [...w.made.values()][0];
  Object.assign(row, { status: "done", new_number: 4582, last_error: null });
  await page.reload();
  await expect(sheet.getByRole("heading").first()).toHaveText("חשבונית מס");
  await expect(sheet).toContainText("01/004582");
  await expect(sheet).not.toContainText("תישלח בהמשך");
  expect(issued(w)).toHaveLength(1);
  await done();
});

test("what may not be done is not offered: a paid invoice, a cancelled quote, sending that is off, and whoever is no manager", async ({ browser, baseURL }) => {
  const w = world({ on: false, docs: { "1-4581": doc({ closed: true }), "6-7780": doc({ type: 6, cancelled: true, fixable: null }) } });
  const { page, done } = await open(browser, baseURL, w, "admin/documents/?doc=1-4581");
  await expect(main(page)).toContainText("סגורה ברווחית, כי שולמה");
  await expect(page.getByRole("link", { name: "זיכוי על חלק" })).toBeVisible();
  await expect(page.getByRole("link", { name: "תיקון החשבונית" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "ביטול מלא" })).toHaveCount(0);
  await page.goto("admin/documents/?new=invoice&from=6-7780");
  await expect(main(page)).toContainText("ההצעה הזאת בוטלה או הוחלפה");
  await page.goto("admin/documents/");
  await expect(main(page)).toContainText("ההוצאה מהאתר כבויה עכשיו");
  await done();
  const c = await open(browser, baseURL, world({ role: "customer" }), "admin/documents/?new=invoice");
  await expect(c.page).toHaveURL(/catalog/);
  await c.done();
});
