import { devices, expect, test, type Browser, type Page, type Route } from "@playwright/test";
import { bootstrapAnswer, mockSupabase, newShop, PRODUCTS, PROFILE, seedSession } from "./mockSupabase";
import type { CollectState, CustomerSheet, Debts, OpenDoc, Reports } from "../lib/collect";

// גבייה, כרטיס לקוח and דוחות on a phone. What is proved here: that nothing unknown looks like 0, that the page says from when
// the numbers are, and that a demand for money leaves only by a person's hand. The sums are made in the database:
// supabase/tests/collect.test.sql. No real customer is in this file.

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
const PHONE = { ...pixel, viewport: { width: 393, height: 852 } };
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const part = (more = {}) => ({ ok_at: ago(1) as string | null, tried_at: ago(1), error: null as string | null, held: null as CollectState["parts"]["debts"]["held"], ...more });
const state = (more: Partial<CollectState> = {}): CollectState => ({
  enabled: true, checked: true, running: false, months: 24, months_read: 24, lines_left: 0,
  parts: { types: part(), debts: part(), balances: part(), docs: part(), receipts: part(), lines: part(), pnl: part() }, ...more,
});
const debtor = (customer_id: number, name: string, debt: number, more = {}) => ({ customer_id, name, city: "חיפה", phone: "050-0000001", debt, docs: 2, late: 0, late_since: null, late_days: null, card_balance: debt, ...more });
const open_ = (number: number, balance: number, more = {}): OpenDoc => ({ type: 1, type_name: "חשבונית מס", number, issued: "2026-10-01", due: "2026-11-01", total: balance, paid: 0, balance, late_days: null, ...more });
const debts = (): Debts => ({
  state: state(), today: "2026-12-27", total: 48_210.5, late: 21_000, in_credit: { count: 1, sum: 300 },
  customers: [
    debtor(301, "צעצועי הצפון בע\"מ", 30_000, { late: 20_000, late_since: "2026-10-28", late_days: 84, docs: 3 }), debtor(302, "קיוסק הנמל", 12_210.5, { city: "עכו", phone: "04-0000002" }),
    debtor(303, "עולם הילד", 5_000, { late: 1_000, late_since: "2026-12-26", late_days: 1, card_balance: 800, docs: 1 }), debtor(304, "חנות בלי טלפון", 1_000, { phone: "" }),
  ],
});
const sheet = (): CustomerSheet => ({
  state: state({ lines_left: 3 }), today: "2026-12-27", card: { id: 301, name: "צעצועי הצפון בע\"מ", city: "חיפה", phone: "04-0000001 / 050-0000001", active: true }, debt: 30_000, card_balance: 30_000,
  open: [open_(5001, 20_000, { total: 25_000, paid: 5_000, late_days: 84 }), open_(5002, 10_000, { due: "2027-01-30" })],
  purchases: [
    { type: 3, type_name: "חשבונית זיכוי", number: 90, date: "2026-12-20", amount: -118, cancelled: false, lines: 1 }, { type: 1, type_name: "חשבונית מס", number: 5002, date: "2026-12-14", amount: 10_000, cancelled: false, lines: 2 },
    { type: 1, type_name: "חשבונית מס", number: 5001, date: "2026-10-01", amount: 25_000, cancelled: false, lines: null }, { type: 1, type_name: "חשבונית מס", number: 4800, date: "2026-08-01", amount: 700, cancelled: true, lines: 4 },
  ],
  purchases_total: 4, year: 34_882,
  products: PRODUCTS.slice(0, 10).map((p, i) => ({ item: 100 + i, name: p.name, sku: p.sku ?? "", price: 12.5 + i, quantity: 24, date: "2026-12-14", units: 48, times: i ? 1 : 2, picture_link: p.picture_link, rotation_override: null, on_site: i !== 3 })),
  receipts: [{ number: 77, date: "2026-11-05", amount: 5_000 }], quotes: [{ number: null, date: "2026-12-27", amount: 940 }, { number: 7800, date: "2026-12-26", amount: 1_200 }],
});
const reports = (): Reports => ({
  state: state({ months_read: 23 }), today: "2026-12-27", total: 910_000, missing_lines: 2,
  months: Array.from({ length: 12 }, (_x, i) => ({ month: `2026-${String(i + 1).padStart(2, "0")}-01`, amount: i === 0 ? null : 60_000 + ((i * 37) % 11) * 5_000, docs: i === 0 ? null : 100 + i })),
  customers: [{ id: 301, name: "צעצועי הצפון בע\"מ", amount: 220_000, docs: 31 }, { id: 303, name: "עולם הילד", amount: 90_000, docs: 1 }],
  products: PRODUCTS.slice(0, 5).map((p, i) => ({ item: 100 + i, name: p.name, units: 1_440 - i * 100, amount: 40_000 - i * 7_000, customers: 20 - i, picture_link: p.picture_link, rotation_override: null })),
  pnl: [{ year: 2026, groups: [{ code: 1, name: "הכנסות", balance: 771_186.44 }, { code: 2, name: "הוצאות הנהלה", balance: -52_300 }] }],
});

type World = { role: "manager" | "customer"; debts: unknown; sheet: unknown; reports: unknown; status: Record<string, number>; asked: { name: string; body: Record<string, unknown> }[]; sent: unknown[]; sync: (mode: string) => unknown };
const world = (more: Partial<World> = {}): World => ({ role: "manager", debts: debts(), sheet: sheet(), reports: reports(), status: {}, asked: [], sent: [], sync: () => ({ outcome: "ok", failed: {} }), ...more });
async function open(browser: Browser, baseURL: string | undefined, w: World, path: string, cart?: unknown) {
  const context = await browser.newContext({ ...PHONE, baseURL, locale: "he-IL", timezoneId: "Asia/Jerusalem" });
  const shop = newShop({ profile: { ...PROFILE, role: w.role } });
  await mockSupabase(context, { rocket: true, shop });
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await context.route(/\/rpc\/(collect_\w+|manager_customers|rivhit_state|app_bootstrap|quotes_pending)$/, (route) => {
    const name = route.request().url().split("/").pop()!, body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    if (name === "app_bootstrap") return json(route, bootstrapAnswer(shop, body.p_have as never));
    if (name === "rivhit_state") return json(route, { down: false, down_since: null, waiting: 0 });
    if (name === "quotes_pending") return json(route, { corrections: [], alerts: [] });
    w.asked.push({ name, body });
    if (w.status[name]) return json(route, { code: w.status[name] === 404 ? "PGRST202" : "XX000", message: "x" }, w.status[name]);
    if (name === "manager_customers") return json(route, [{ rivhit_id: 301, name: "צעצועי הצפון בע\"מ", city: "חיפה", phone: "050-0000001", discount_percent: 10, user_id: null, last_order_at: null }]);
    if (name === "collect_open_docs") return json(route, [open_(5001, 20_000, { total: 25_000, paid: 5_000, late_days: 84 }), open_(5002, 10_000, { due: "2027-01-30" }), open_(8, -100, { type_name: "חשבונית זיכוי" })]);
    if (name === "collect_document") return json(route, body.p_number === 5001 ? null : [{ line: 1, item: 100, name: "כדור גומי", sku: "1", quantity: 24, price: 12.5, total: 300 }, { line: 2, item: 0, name: "הערה בלי מחיר", sku: "", quantity: 1, price: 0, total: 0 }]);
    return json(route, name === "collect_debts" ? w.debts : name === "collect_customer" ? w.sheet : w.reports);
  });
  await context.route(/functions\/v1\/collect-sync/, (route) => { const b = route.request().postDataJSON(); w.sent.push(b); return json(route, w.sync(b.mode)); });
  await seedSession(context, cart as never);
  const page = await context.newPage(), errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(path);
  return { page, done: async () => { expect(errors).toEqual([]); await context.close(); } };
}
const picture = async (page: Page, name: string) => { if (process.env.COLLECT_PICTURES) { await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.COLLECT_PICTURES}/collect-${name}.png`, fullPage: true }); } };
const noSideways = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
const main = (page: Page) => page.locator("main");
/** Everything that can be pressed is as high as a finger. */
const fingers = async (page: Page) => expect(await page.evaluate(() => [...document.querySelectorAll("main button, main a, main input")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height < 43.5; }).map((e) => e.textContent))).toEqual([]);

test("who owes: the whole sum, the highest first, red for late, and a text that he sends himself", async ({ browser, baseURL }) => {
  const w = world(), { page, done } = await open(browser, baseURL, w, "admin/collect/");
  await expect(page.getByTestId("total")).toHaveText("₪48,210.50");
  await expect(page.getByTestId("late")).toHaveText("₪21,000.00");
  await expect(main(page)).toContainText(/המספרים הם של רווחית, נכון ל: (היום|אתמול), \d\d:\d\d\. תשלום שעוד לא נרשם שם מופיע כאן עדיין כחוב\./);
  await expect(page.locator("[data-testid^=debtor-]")).toHaveCount(4);
  expect(await page.locator("[data-testid^=debtor-]").evaluateAll((x) => x.map((e) => e.getAttribute("data-testid")))).toEqual(["debtor-301", "debtor-302", "debtor-303", "debtor-304"]);
  const first = page.getByTestId("debtor-301");
  await expect(first.getByText("פתוח כבר 84 ימים")).toHaveCSS("color", "rgb(176, 0, 32)");
  await expect(page.getByTestId("debtor-302")).not.toContainText("פתוח כבר");
  await noSideways(page);
  await fingers(page);
  await picture(page, "1-list");
  await first.getByRole("button").first().tap();
  await expect(first).toContainText("חשבונית מס 5001");
  await expect(first).toContainText("שולמו ₪5,000.00 מתוך ₪25,000.00");
  expect(await first.getByRole("link", { name: /שיחה/ }).getAttribute("href")).toBe("tel:0500000001");
  const wa = new URL((await first.getByRole("link", { name: /וואטסאפ/ }).getAttribute("href"))!);
  expect(wa.origin + wa.pathname).toBe("https://wa.me/972500000001");
  expect(wa.searchParams.get("text")).toContain("₪30,000.00");
  expect(wa.searchParams.get("text")).toContain("אם כבר שילמתם");
  await noSideways(page);
  await fingers(page);
  await picture(page, "2-open");
  // No mobile phone, no WhatsApp; no phone at all is said; two sums in Rivhit: a warning, and no sum in the text.
  await page.getByTestId("debtor-302").getByRole("button").first().tap();
  await expect(page.getByTestId("debtor-302").getByRole("link", { name: /שיחה/ })).toBeVisible();
  await expect(page.getByTestId("debtor-302").getByRole("link", { name: /וואטסאפ/ })).toHaveCount(0);
  await page.getByTestId("debtor-304").getByRole("button").first().tap();
  await expect(page.getByTestId("debtor-304")).toContainText("אין מספר טלפון");
  const odd = page.getByTestId("debtor-303");
  await odd.getByRole("button").first().tap();
  await expect(odd).toContainText("לבדוק לפני שפונים");
  expect(new URL((await odd.getByRole("link", { name: /וואטסאפ/ }).getAttribute("href"))!).searchParams.get("text")).not.toContain("₪");
  await page.getByRole("button", { name: "רק מעל 60 יום" }).tap();
  await expect(page.locator("[data-testid^=debtor-]")).toHaveCount(2);
  await page.getByRole("button", { name: "כל החובות" }).tap();
  await page.getByRole("searchbox").fill("0500000001");
  await expect(page.locator("[data-testid^=debtor-]")).toHaveCount(2);
  await page.getByRole("searchbox").fill("קיוסק עכו");
  await expect(page.locator("[data-testid^=debtor-]")).toHaveCount(1);
  await page.getByRole("searchbox").fill("אין כזה");
  await expect(main(page)).toContainText("לא נמצא לקוח כזה בין החייבים.");
  expect(w.sent).toEqual([]);
  await done();
});

test("before the first reading nothing looks like 0, on all three screens", async ({ browser, baseURL }) => {
  const none = part({ ok_at: null, error: "HTTP:504" }), s = state({ enabled: false, checked: false, months_read: 0, parts: { ...state().parts, debts: none, docs: none, balances: none, pnl: none } });
  const w = world({
    debts: { state: s, today: "2026-12-27", total: null, late: null, in_credit: null, customers: null },
    sheet: { ...sheet(), state: s, debt: null, card_balance: null, open: null, purchases: [], purchases_total: 0, year: 0, products: [], receipts: [] },
    reports: { ...reports(), state: s, total: null, months: reports().months.map((m) => ({ ...m, amount: null, docs: null })), customers: [], products: [], pnl: null },
  });
  const { page, done } = await open(browser, baseURL, w, "admin/collect/");
  await expect(main(page)).toContainText("עוד אין כאן נתונים מרווחית, ולכן לא ידוע כמה חייבים. הקריאה מרווחית עוד לא הופעלה. רווחית לא ענתה");
  await expect(main(page)).not.toContainText("₪");
  await expect(page.getByRole("button", { name: "עדכון עכשיו" })).toHaveCount(0);
  await picture(page, "3-empty");
  await page.goto("admin/customer/?id=301");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("צעצועי הצפון בע\"מ");
  await expect(main(page)).toContainText("לא ידוע מה נקנה");
  await expect(main(page)).not.toContainText("₪0");
  await expect(main(page)).not.toContainText("אין חוב");
  // What the site knows by itself is here already.
  await expect(main(page)).toContainText("הזמנה מהאתר, מחכה לרווחית");
  await picture(page, "4-customer-empty");
  await page.goto("admin/reports/");
  await expect(main(page)).toContainText("לא ידוע מה נקנה");
  await expect(main(page)).not.toContainText("₪");
  await done();
});

test("Rivhit is down, or sent half of it: the old numbers stay, and he decides", async ({ browser, baseURL }) => {
  const d = debts(), w = world({ debts: d });
  d.state.checked = false;
  d.state.parts.debts = part({ ok_at: ago(50), error: "HTTP:504" });
  w.sync = () => ({ outcome: "down", failed: { debts: "HTTP:504" } });
  const { page, done } = await open(browser, baseURL, w, "admin/collect/");
  await expect(main(page)).toContainText("מוצגים המספרים האחרונים שנקראו.");
  await expect(main(page)).toContainText("לא להסתמך עליהם עדיין");
  await expect(page.getByTestId("total")).toHaveText("₪48,210.50");
  await page.getByTestId("debtor-301").getByRole("button").first().tap();
  await expect(page.getByTestId("debtor-301").getByRole("link", { name: /וואטסאפ/ })).toHaveCount(0);
  await picture(page, "5-down");
  await page.getByRole("button", { name: "עדכון עכשיו" }).tap();
  await expect(main(page)).toContainText("רווחית לא נתנה תשובה טובה. המספרים שכאן לא השתנו.");
  d.state.parts.debts = part({ error: "HELD", held: { count: 3, sum: 900, before_count: 80, before_sum: 47_910.5, at: ago(0) } });
  w.sync = (mode) => (mode === "accept" ? { outcome: "ok", failed: {} } : { outcome: "ok", failed: { debts: "HELD" } });
  await page.getByRole("button", { name: "עדכון עכשיו" }).tap();
  await expect(main(page)).toContainText("רק 3 מסמכים פתוחים, בסך ₪900.00 במקום 80, בסך ₪47,910.50");
  await picture(page, "6-held");
  page.once("dialog", (x) => void x.dismiss());
  await page.getByRole("button", { name: "בדקתי, המספר החדש נכון" }).tap();
  expect(w.sent).toEqual([{ mode: "refresh" }, { mode: "refresh" }]);
  page.once("dialog", (x) => void x.accept());
  d.state.parts.debts = part();
  await page.getByRole("button", { name: "בדקתי, המספר החדש נכון" }).tap();
  await expect(main(page)).toContainText("עודכן עכשיו.");
  await expect(page.getByRole("button", { name: "בדקתי, המספר החדש נכון" })).toHaveCount(0);
  expect(w.sent.at(-1)).toEqual({ mode: "accept" });
  await done();
});

test("one customer: his debt, what he bought, the last price of each product, and an order for him", async ({ browser, baseURL }) => {
  const w = world(), { page, done } = await open(browser, baseURL, w, "admin/collect/", { [PRODUCTS[3].id]: { qty: 2, name: PRODUCTS[3].name, price: 38, sku: "1", picture_link: "", display_qty: 1, display_name: "" } });
  await page.getByTestId("debtor-301").getByRole("button").first().tap();
  await page.getByRole("link", { name: "כרטיס לקוח" }).tap();
  await expect(page.getByTestId("debt")).toHaveText("₪30,000.00");
  expect(w.asked.find((a) => a.name === "collect_customer")?.body).toEqual({ p_customer: 301 });
  // The last purchase is an invoice, and not the credit that came after it.
  await expect(page.getByRole("region", { name: "הקנייה האחרונה" })).toContainText("14.12.2026");
  await expect(page.getByRole("region", { name: "הקנייה האחרונה" })).toContainText("₪10,000.00");
  await expect(page.getByTestId("bill-4800")).toContainText("בוטלה");
  await expect(main(page)).toContainText("3 חשבוניות עוד בלי פירוט המוצרים");
  await page.getByTestId("bill-5002").getByRole("button").tap();
  await expect(page.getByTestId("bill-5002")).toContainText("24 × ₪12.50");
  await page.getByTestId("bill-5001").getByRole("button").tap();
  await expect(page.getByTestId("bill-5001")).toContainText("עוד לא נקרא מרווחית");
  await expect(page.getByTestId("bought-100")).toContainText("סה״כ 48 ב־2 פעמים");
  await expect(page.getByTestId("bought-103")).toContainText("לא באתר");
  await noSideways(page);
  await fingers(page);
  await picture(page, "7-customer");
  await page.getByRole("searchbox", { name: "חיפוש מוצר" }).fill(PRODUCTS[3].name);
  await expect(page.locator("[data-testid^=bought-]")).toHaveCount(1);
  let asked = "";
  page.once("dialog", (x) => { asked = x.message(); void x.dismiss(); });
  await page.getByRole("button", { name: "הזמנה חדשה עבורו" }).tap();
  expect(asked).toContain("בעגלה יש כבר מוצר אחד");
  await expect(page).toHaveURL(/customer/);
  page.once("dialog", (x) => void x.accept());
  await page.getByRole("button", { name: "הזמנה חדשה עבורו" }).tap();
  await expect(page).toHaveURL(/catalog/);
  // The name stands at the end of the order, not above the products (D-035).
  await page.getByRole("navigation", { name: "הסרגל התחתון" }).getByRole("button", { name: /סיום הזמנה/ }).tap();
  await expect(page.getByRole("region", { name: "לקוח ההזמנה" })).toContainText("צעצועי הצפון");
  await done();
});

test("a customer by search, one that is not there, and a server that does not know the screen", async ({ browser, baseURL }) => {
  const w = world({ sheet: null }), { page, done } = await open(browser, baseURL, w, "admin/customer/");
  await page.getByRole("searchbox").fill("הצפון");
  await expect(page.getByRole("link", { name: /צעצועי הצפון/ })).toHaveAttribute("href", /customer\/\?id=301$/);
  await page.goto("admin/customer/?id=999");
  await expect(main(page)).toContainText("אין לקוח עם המספר 999.");
  w.status.collect_debts = 404;
  await page.goto("admin/collect/");
  await expect(main(page)).toContainText("המסך הזה עוד לא הופעל בשרת.");
  w.status.collect_debts = 500;
  await page.goto("admin/collect/");
  await expect(page.getByRole("alert").filter({ hasText: "הנתונים לא נטענו" })).toBeVisible();
  await expect(main(page)).not.toContainText("₪");
  delete w.status.collect_debts;
  await page.getByRole("button", { name: "נסו שוב" }).tap();
  await expect(page.getByTestId("total")).toBeVisible();
  await done();
});

test("reports: a month that was not read is no 0, and another period never shows the old numbers", async ({ browser, baseURL }) => {
  const w = world(), { page, done } = await open(browser, baseURL, w, "admin/reports/");
  await expect(page.getByTestId("sales")).toHaveText("₪910,000.00");
  await expect(page.getByRole("listitem").filter({ hasText: "ינואר 2026" })).toContainText("עוד לא נקרא");
  await expect(page.getByRole("listitem").filter({ hasText: "ינואר 2026" })).not.toContainText("₪");
  await expect(page.getByRole("link", { name: /צעצועי הצפון/ })).toHaveAttribute("href", /id=301/);
  await expect(page.getByRole("region", { name: "הכנסות והוצאות 2026" })).toContainText("הוצאות הנהלה");
  await noSideways(page);
  await picture(page, "8-reports");
  w.status.collect_reports = 500;
  await page.getByRole("button", { name: "שנה שעברה" }).tap();
  await expect(page.getByRole("alert").filter({ hasText: "הנתונים לא נטענו" })).toBeVisible();
  await expect(page.getByTestId("sales")).toHaveCount(0);
  const asked = w.asked.filter((a) => a.name === "collect_reports").at(-1)!.body as { p_from: string; p_to: string };
  expect(asked.p_from.slice(4) + asked.p_to.slice(4)).toBe("-01-01-12-31");
  await done();
});

test("a customer does not get in, and nothing is asked for him", async ({ browser, baseURL }) => {
  const w = world({ role: "customer" }), { page, done } = await open(browser, baseURL, w, "admin/collect/");
  await expect(page).toHaveURL(/catalog/);
  expect(w.asked).toEqual([]);
  await done();
});

test("bought, paid and left: of everybody, of one, and invoice by invoice; a quote that stands twice is one row", async ({ browser, baseURL }) => {
  const d = debts(), x = sheet();
  Object.assign(d, { bought: 300_000, paid: 251_789.5 });
  Object.assign(d.customers![0], { bought: 120_000, paid: 90_000 });
  Object.assign(x, { bought: 110_000, paid: 90_000, before: 10_000, exact: false });
  d.old = { count: 3, sum: 7_500 };
  const left: Record<number, number | null> = { 90: null, 5002: 10_000, 5001: 20_000, 4800: null };
  x.purchases = [...x.purchases.map((p) => ({ ...p, left: left[p.number] })), { type: 1, type_name: "חשבונית מס", number: 4700, date: "2026-07-01", amount: 900, cancelled: false, lines: 1, left: 0 }];
  x.quotes = [{ number: 7613, date: "2026-12-26", amount: 1_200 }, { number: 7612, date: "2026-12-26", amount: 1_200 }, { number: 7500, date: "2026-12-20", amount: 1_200 }];
  const w = world({ debts: d, sheet: x });
  const { page, done } = await open(browser, baseURL, w, "admin/collect/");
  await expect(page.getByTestId("all-bought")).toHaveText("₪300,000.00");
  await expect(page.getByTestId("all-paid")).toHaveText("₪251,789.50");
  await expect(page.getByTestId("debtor-301")).toContainText("קנה ₪120,000.00 · שילם ₪90,000.00");
  await expect(page.getByTestId("debtor-302")).not.toContainText("שילם"); // not known, so not 0
  await expect(page.locator("main")).toContainText("ועוד ₪7,500.00 אצל 3 לקוחות שמסומנים ברווחית כלא פעילים");
  await page.goto("admin/customer/?id=301");
  await expect(page.getByTestId("bought")).toHaveText("₪110,000.00");
  await expect(page.locator("main")).toContainText("לפני כן כבר היה חייב ₪10,000.00.");
  await expect(page.locator("main")).toContainText("לא רשום על איזו חשבונית כל תשלום");
  await expect(page.getByTestId("paid")).toHaveText("₪90,000.00");
  await expect(page.getByTestId("debt")).toHaveText("₪30,000.00");
  await expect(page.getByTestId("bill-5002")).toContainText("לא שולם");
  await expect(page.getByTestId("bill-5001")).toContainText("שולם חלקית, נשארו ₪20,000.00");
  await expect(page.getByTestId("bill-4700")).toContainText("שולם");
  await expect(page.getByTestId("bill-90")).not.toContainText("שולם");
  await expect(page.getByText("נראה כפול ברווחית: גם 7612")).toHaveCount(1);
  await page.getByRole("button", { name: "רק מה שלא שולם (2)" }).tap();
  await expect(page.getByTestId("bill-4700")).toHaveCount(0);
  await expect(page.getByTestId("bill-5001")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await done();
});

test("as long as an invoice may be missing, nothing says how much he bought or paid", async ({ browser, baseURL }) => {
  const x = { ...sheet(), bought: null };
  const { page, done } = await open(browser, baseURL, world({ sheet: x }), "admin/customer/?id=301");
  await expect(page.getByTestId("debt")).toHaveText("₪30,000.00");
  await expect(page.getByTestId("paid")).toHaveCount(0);
  await expect(page.locator("main")).toContainText("יופיע אחרי שכל החשבוניות ייקראו");
  await done();
});
