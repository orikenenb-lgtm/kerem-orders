import { devices, expect, test, type Browser, type Page, type Request, type Route } from "@playwright/test";
import { bootstrapAnswer, KNOWN_REFS, mockSupabase, newShop, ORDER, PROFILE, seedSession, SESSION, USER } from "./mockSupabase";

// A customer orders by himself: he opens his personal link and is in, a manager makes the link and ends it, and his order waits for
// a manager. Who gets which account, and that nothing goes out before the approval, is decided on the server:
// landing/tests/customerLink.test.mjs, orderApproval.test.mjs, supabase/tests/customer-link.test.sql.

const PHONE = { ...devices["Pixel 7"], viewport: { width: 393, height: 852 } };
const SECRET = "Ab3-".repeat(8), SHOP = "bbbbbbbb-0000-4000-8000-000000000009", TOYS = 'צעצועי הבדיקה בע"מ';
const theShop = { ...SESSION, access_token: "of-the-shop", refresh_token: "of-the-shop", user: { ...USER, id: SHOP, email: "link-1234@phone.kerem-toys.invalid" } };

type Order = Record<string, unknown> & { id: string };
const order = (n: number, more = {}): Order => ({
  ...ORDER, id: `0000000${n}-2222-3333-4444-555555555555`, user_id: USER.id, business_name: `עסק ${n}`, customer_name: `עסק ${n}`, contact_name: "איש קשר", contact_phone: "0501234567", contact_email: "",
  rivhit_doc_id: null, rivhit_doc_link: null, rivhit_error: null, push_state: "waiting", created_at: new Date(Date.now() - n * 3_600_000).toISOString(),
  order_items: ORDER.order_items.map((i) => ({ ...i, id: `${n}-${i.id}`, product_sku: "1" })), ...more,
});
class Server {
  /** The answers of customer-link, one after the other; the last one stays. A number = that status. */
  link: (Record<string, unknown> | number | "never")[] = [{ status: "open", token_hash: "one-time", type: "magiclink" }];
  /** Does Supabase Auth take the one-time token? */
  verify: boolean[] = [true];
  opened: Record<string, unknown>[] = [];
  /** Where the function was asked to run. */
  where: (string | undefined)[] = [];
  verified: Record<string, unknown>[] = [];
  rpc: { name: string; body: Record<string, unknown> }[] = [];
  answers: Record<string, () => [number, unknown]> = {};
  orders: Order[] = [];
  pushed: unknown[] = [];
  urls: string[] = [];
}
async function open(browser: Browser, baseURL: string | undefined, s: Server, path: string, { role = null as null | "customer" | "manager", width = 393 } = {}) {
  const context = await browser.newContext({ ...PHONE, viewport: { width, height: 852 }, baseURL, locale: "he-IL", timezoneId: "Asia/Jerusalem" });
  const shop = newShop({ profile: { ...PROFILE, role: role ?? "customer", business_name: role ? "מכולת הנמל" : TOYS, full_name: role ? "מכולת הנמל" : TOYS } });
  await mockSupabase(context, { rocket: true, shop });
  const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  const next = <T,>(list: T[]): T => (list.length > 1 ? list.shift()! : list[0]);
  await context.route(/\/functions\/v1\/customer-link/, (route) => {
    s.opened.push(route.request().postDataJSON());
    s.where.push(route.request().headers()["x-region"]);
    const a = next(s.link);
    if (a === "never") return;
    return typeof a === "number" ? json(route, a, { error: "try again" }) : json(route, 200, a);
  });
  await context.route(/\/auth\/v1\/verify/, (route) => {
    s.verified.push(route.request().postDataJSON());
    return next(s.verify) ? json(route, 200, theShop) : json(route, 403, { code: 403, error_code: "otp_expired", msg: "Email link is invalid or has expired" });
  });
  await context.route(/\/rpc\/(app_bootstrap|my_usual|customer_link_\w+|order_approve|order_set_customer|order_set_new_customer|manager_customers|orders_to_approve|collect_customer|rivhit_state|quotes_pending|mirror_state)$/, (route) => {
    const name = route.request().url().split("/").pop()!, body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    // Whoever signed in by the link is another user, with his own profile.
    if (name === "app_bootstrap") {
      const his = route.request().headers().authorization === "Bearer of-the-shop", mine = his ? { ...shop, profile: { ...PROFILE, id: SHOP, email: null, role: "customer", business_name: TOYS, full_name: TOYS } } : shop;
      return json(route, 200, bootstrapAnswer(mine, body.p_have, his ? SHOP : USER.id));
    }
    s.rpc.push({ name, body });
    const a = s.answers[name]?.() ?? (name === "rivhit_state" ? [200, { down: false, down_since: null, waiting: 0 }] : name === "quotes_pending" ? [200, { corrections: [], alerts: [] }] : [200, null]);
    return json(route, ...a);
  });
  await context.route(/\/rest\/v1\/orders/, (route) => {
    const u = new URL(route.request().url()), id = u.searchParams.get("id")?.slice(3), rows = s.orders.filter((o) => !id || o.id === id);
    // As the real server: only the columns that were asked for. The answer of the manager is not read back after sending.
    const cols = u.searchParams.get("select") ?? "*", one = (o: Order) => (/^[\w,]+$/.test(cols) ? Object.fromEntries(cols.split(",").map((c) => [c, o[c] ?? null])) : o);
    return json(route, 200, /pgrst\.object/.test(route.request().headers().accept ?? "") ? rows.map(one)[0] ?? null : rows.map(one));
  });
  await context.route(/functions\/v1\/rivhit-push/, (route) => { s.pushed.push(route.request().postDataJSON()); return json(route, 200, { ok: true, waiting: true, state: "waiting" }); });
  if (role) await seedSession(context, {});
  const page = await context.newPage(), errors: string[] = [], dialogs: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("dialog", (d) => { dialogs.push(d.message()); void d.accept(); });
  page.on("request", (r: Request) => s.urls.push(r.url() + JSON.stringify(r.headers())));
  await page.goto(path);
  return { page, context, dialogs, done: async () => { expect(errors).toEqual([]); await context.close(); } };
}
const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const inCatalog = async (page: Page) => { await expect(page).toHaveURL(/\/catalog\/$/); await expect(page.locator("[data-pid]").first()).toBeVisible(); };
/** Who is signed in on this device, as the library has it. */
const signedIn = (page: Page) => page.evaluate((refs) => refs.map((r) => localStorage.getItem(`sb-${r}-auth-token`)).filter(Boolean).map((t) => JSON.parse(t!).user.id as string), KNOWN_REFS);
const noSideways = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
const fingers = async (page: Page, within: string) => expect(await page.evaluate((w) => [...document.querySelectorAll(`${w} button, ${w} a, ${w} input`)].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height < 43.5; }).map((e) => e.textContent), within)).toEqual([]);
const picture = async (page: Page, name: string) => { if (process.env.LINK_PICTURES) await page.screenshot({ path: `${process.env.LINK_PICTURES}/${name}.png` }); };

test("he opens his link and stands in the catalogue: no form, and the secret is nowhere", async ({ browser, baseURL }) => {
  const s = new Server(), { page, context, done } = await open(browser, baseURL, s, `go/#${SECRET}`);
  await inCatalog(page);
  expect(s.opened).toEqual([{ token: SECRET }]);
  expect(s.where).toEqual(["eu-central-1"]); // beside the database, or he waits six seconds
  expect(s.verified).toMatchObject([{ token_hash: "one-time", type: "magiclink" }]);
  expect(await signedIn(page)).toContain(SHOP);
  // What he usually buys was asked for on the way.
  expect(s.rpc.map((r) => r.name)).toContain("my_usual");
  expect(s.urls.filter((u) => u.includes(SECRET))).toEqual([]);
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain(SECRET);
  // The next visit needs no link.
  const again = await context.newPage();
  await again.goto("catalog/");
  await inCatalog(again);
  await done();
});

test("the address has no secret any more, also while he waits", async ({ browser, baseURL }) => {
  const s = new Server();
  s.link = ["never"];
  const w = await open(browser, baseURL, s, `go/#${SECRET}`);
  await expect(heading(w.page)).toHaveText("רגע, נכנסים…");
  await expect(w.page).toHaveURL(/\/go\/$/);
  await expect.poll(() => s.opened.length).toBe(1);
  await expect(w.page).toHaveURL(/\/go\/$/);
  // Loaded again, it is forgotten.
  await w.page.reload();
  await expect(heading(w.page)).toHaveText("פתחו שוב את הקישור");
  // Another link in the same tab.
  await w.page.evaluate((x) => { window.location.hash = x; }, SECRET);
  await expect(heading(w.page)).toHaveText("רגע, נכנסים…");
  await expect(w.page).toHaveURL(/\/go\/$/);
  await expect.poll(() => s.opened.length).toBe(2);
  await w.done();
  s.opened = [];
  s.link = [500];
  const { page, done } = await open(browser, baseURL, s, `go/#${SECRET}`);
  await expect(heading(page)).toHaveText("לא הצלחנו להתחבר");
  await expect(page).toHaveURL(/\/go\/$/);
  await expect(heading(page)).toBeFocused();
  await noSideways(page);
  await fingers(page, "main");
  // The same link, once more.
  s.link = [{ status: "open", token_hash: "second", type: "magiclink" }];
  await page.getByRole("button", { name: "נסו שוב" }).tap();
  await inCatalog(page);
  expect(s.opened).toEqual([{ token: SECRET }, { token: SECRET }]);
  await done();
});

for (const [status, title] of [["gone", "הקישור כבר לא פעיל"], ["busy", "נסו שוב בעוד כמה דקות"]] as const) {
  test(`a link that is ${status}: said kindly, with the telephone`, async ({ browser, baseURL }) => {
    const s = new Server();
    s.link = [{ status }];
    const { page, done } = await open(browser, baseURL, s, `go/#${SECRET}`, { width: 360 });
    await expect(heading(page)).toHaveText(title);
    await expect(page.locator("main a[href^='tel:']")).toBeVisible();
    await picture(page, `go-${status}`);
    expect(s.verified).toEqual([]);
    await noSideways(page);
    await done();
  });
}

test("without a link: whoever is signed in goes on, the others hear what to do", async ({ browser, baseURL }) => {
  const s = new Server(), a = await open(browser, baseURL, s, "go/");
  await expect(heading(a.page)).toHaveText("פתחו שוב את הקישור");
  await a.done();
  // Cut off on the way: not sent at all, and out of the address too.
  const c = await open(browser, baseURL, s, "go/#Ab3-Ab3");
  await expect(heading(c.page)).toHaveText("פתחו שוב את הקישור");
  await expect(c.page).toHaveURL(/\/go\/$/);
  await c.done();
  const b = await open(browser, baseURL, s, "go/", { role: "customer" });
  await inCatalog(b.page);
  await b.done();
  expect(s.opened).toEqual([]);
});

test("the same link was opened somewhere else in this second: he gets another token by himself", async ({ browser, baseURL }) => {
  const s = new Server();
  s.verify = [false, true];
  const { page, done } = await open(browser, baseURL, s, `go/#${SECRET}`);
  await inCatalog(page);
  expect(s.opened).toHaveLength(2);
  await done();
});

for (const role of ["customer", "manager"] as const) {
  test(`somebody else (${role}) is signed in on this device: he is asked, and stays`, async ({ browser, baseURL }) => {
    const s = new Server();
    s.link = [{ status: "other", name: TOYS }];
    const { page, done } = await open(browser, baseURL, s, `go/#${SECRET}`, { role });
    await expect(heading(page)).toHaveText("מישהו אחר מחובר במכשיר הזה");
    await expect(page.locator("main")).toContainText(TOYS);
    await expect(page.locator("main")).toContainText(role === "manager" ? "אתם מחוברים כמנהל" : "מכולת הנמל");
    await picture(page, `go-other-${role}`);
    expect(s.opened).toEqual([{ token: SECRET, have: USER.id }]);
    await fingers(page, "main");
    await page.getByRole("button", { name: "להישאר מחובר" }).tap();
    await expect(page).toHaveURL(role === "manager" ? /\/admin\/$/ : /\/catalog\/$/);
    expect(new Set(await signedIn(page))).toEqual(new Set([USER.id]));
    expect(s.verified).toEqual([]);
    await done();
  });
}

test("he says yes: then it is the account of the link", async ({ browser, baseURL }) => {
  const s = new Server();
  s.link = [{ status: "other", name: TOYS }, { status: "open", token_hash: "one-time", type: "magiclink" }];
  const { page, done } = await open(browser, baseURL, s, `go/#${SECRET}`, { role: "customer" });
  await page.getByRole("button", { name: `להיכנס בתור ${TOYS}` }).tap();
  await inCatalog(page);
  expect(s.opened).toEqual([{ token: SECRET, have: USER.id }, { token: SECRET }]);
  expect(await signedIn(page)).toContain(SHOP);
  await done();
});

test("his own link again: straight to the catalogue, with the session that he has", async ({ browser, baseURL }) => {
  const s = new Server();
  s.link = [{ status: "same" }];
  const { page, done } = await open(browser, baseURL, s, `go/#${SECRET}`, { role: "customer" });
  await inCatalog(page);
  expect(s.verified).toEqual([]);
  await done();
});

// ------------------------------------------------------------------ the manager
const part = { ok_at: new Date().toISOString(), tried_at: new Date().toISOString(), error: null, held: null };
const sheet = (more = {}) => ({
  state: { enabled: true, checked: true, running: false, months: 24, months_read: 24, lines_left: 0, parts: { types: part, debts: part, balances: part, docs: part, receipts: part, lines: part, pnl: part } },
  today: "2026-12-30", card: { id: 301, name: TOYS, city: "חיפה", phone: "04-0000001 / 050-0000001", active: true, ...more }, debt: 0, card_balance: 0, open: [], purchases: [], purchases_total: 0, year: 0, products: [], receipts: [], quotes: [],
});

test("a manager makes a link and sends it by himself; and ends all of them", async ({ browser, baseURL }) => {
  const s = new Server();
  s.answers = { collect_customer: () => [200, sheet()], customer_link_new: () => [200, SECRET], customer_link_cancel: () => [200, "ok"] };
  const { page, context, dialogs, done } = await open(browser, baseURL, s, "admin/customer/?id=301", { role: "manager", width: 360 });
  const make = page.getByRole("button", { name: /קישור אישי להזמנה/ }), box = page.getByRole("region", { name: "קישור אישי להזמנה" });
  await expect(make).toBeVisible();
  expect(s.rpc.map((r) => r.name)).not.toContain("customer_link_new");
  await make.tap();
  await expect(box).toContainText("הקישור מוכן");
  await expect(make).toHaveCount(0); // one press, one link
  await expect(box.getByRole("link", { name: /וואטסאפ/ })).toBeFocused();
  expect(s.rpc.filter((r) => r.name === "customer_link_new").map((r) => r.body)).toEqual([{ p_customer: 301 }]);
  const wa = new URL((await box.getByRole("link", { name: /וואטסאפ/ }).getAttribute("href"))!), text = wa.searchParams.get("text")!;
  expect(wa.origin + wa.pathname).toBe("https://wa.me/972500000001");
  expect(text).toContain(TOYS);
  expect(text).toMatch(new RegExp(`\\nhttp://127\\.0\\.0\\.1:\\d+/kerem-orders/go/#${SECRET}\\n`));
  await noSideways(page);
  await fingers(page, "main section");
  await picture(page, "manager-link");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await box.getByRole("button", { name: "העתקה" }).tap();
  await expect(box.getByRole("status")).toHaveText("הקישור הועתק.");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(new RegExp(`/go/#${SECRET}$`));
  await box.getByRole("button", { name: "ביטול כל הקישורים" }).tap();
  await expect(box.getByRole("status")).toContainText(`כל הקישורים של ${TOYS} בוטלו.`);
  expect(dialogs).toHaveLength(1);
  await expect(box.getByRole("link", { name: /וואטסאפ/ })).toHaveCount(0);
  // He is told when the customer has to choose a password anew, and when it did not work at all.
  s.answers.customer_link_cancel = () => [200, "password"];
  await box.getByRole("button", { name: "ביטול כל הקישורים" }).tap();
  await expect(box.getByRole("status")).toContainText("לבחור סיסמה חדשה");
  s.answers.customer_link_cancel = () => [500, { code: "XX000", message: "x" }];
  await box.getByRole("button", { name: "ביטול כל הקישורים" }).tap();
  await expect(box.getByRole("alert")).toContainText("הקישורים לא בוטלו");
  s.answers.customer_link_new = () => [400, { code: "P0001", message: "LINK_TOO_MANY" }];
  await make.tap();
  await expect(box.getByRole("alert")).toContainText("יותר מדי קישורים");
  await done();
});

test("a closed card has no link", async ({ browser, baseURL }) => {
  const s = new Server();
  s.answers = { collect_customer: () => [200, sheet({ active: false })] };
  const { page, done } = await open(browser, baseURL, s, "admin/customer/?id=301", { role: "manager" });
  await expect(page.locator("main")).toContainText("הכרטיס לא פעיל");
  await expect(page.getByRole("button", { name: /קישור אישי/ })).toHaveCount(0);
  await done();
});

test("an order of a customer waits for a manager: first in the list, two buttons, and only then to Rivhit", async ({ browser, baseURL }) => {
  const s = new Server();
  s.orders = [order(1), order(2, { approval: "waiting" }), order(3, { approval: "waiting", customer_name: null }), order(4, { approval: "declined", status: "cancelled" })];
  s.answers = { order_approve: () => [200, "approved"], orders_to_approve: () => [200, 1] };
  const { page, dialogs, done } = await open(browser, baseURL, s, "admin/", { role: "manager", width: 360 });
  const boxes = page.locator("[data-testid^=answer-]"), first = page.getByTestId("answer-00000002"), second = page.getByTestId("answer-00000003");
  await expect(boxes).toHaveCount(2);
  await expect(page.getByText(/2 מחכות לאישור שלכם/)).toBeVisible();
  await expect(page.locator("[data-testid^=answer-], [data-testid^=push-]").first()).toHaveAttribute("data-testid", "answer-00000002");
  await expect(first.getByRole("button")).toHaveText(["✓ אישור", "לא לאשר"]);
  await expect(page.getByTestId("push-00000002")).toHaveCount(0);
  // No card: whom he approves nobody knows yet.
  await expect(second).toContainText("לא מקושר לכרטיס ברווחית");
  await expect(second.getByRole("button")).toHaveText(["בחירת לקוח", "לקוח חדש", "לא לאשר"]);
  await expect(first).not.toContainText("לא מקושר");
  await expect(page.getByTestId("push-00000004")).toHaveText("לא אושרה, ולכן לא תיכנס לרווחית.");
  await noSideways(page);
  await fingers(page, "[data-testid^=answer-]");
  await first.scrollIntoViewIfNeeded();
  await picture(page, "manager-approve");
  await first.getByRole("button", { name: "אישור" }).tap();
  await expect(page.getByTestId("push-00000002")).toContainText("תיכנס לרווחית לבד");
  // What he saw goes along: the lines, the sum and for whom.
  expect(s.rpc.filter((r) => r.name === "order_approve").map((r) => r.body)).toEqual([{ p_order: s.orders[1].id, p_yes: true, p_lines: 2, p_total: 2760, p_for: { card: null, new: null, name: "עסק 2" } }]);
  await expect.poll(() => s.pushed).toEqual([{ action: "push_order", order_id: s.orders[1].id }]);
  // It stays where it was: a second tap does not meet the next order.
  await expect(page.locator("[data-testid^=answer-], [data-testid^=push-]").first()).toHaveAttribute("data-testid", "push-00000002");
  s.answers.order_approve = () => [200, "declined"];
  await second.getByRole("button", { name: "לא לאשר" }).tap();
  await expect(page.getByTestId("push-00000003")).toContainText("לא אושרה");
  expect(dialogs).toHaveLength(1);
  expect(s.pushed).toHaveLength(1);
  await done();
});

test("an account without a card: the manager says for whom, and only then it can be approved", async ({ browser, baseURL }) => {
  const s = new Server(), card = { rivhit_id: 301, name: "כרטיס הבדיקה", city: "עיר הבדיקה", phone: "0509990000", discount_percent: 0, user_id: null, last_order_at: null };
  s.orders = [order(1, { approval: "waiting", customer_name: null }), order(2, { approval: "waiting", customer_name: null })];
  const put = (n: number, more: Partial<Order>) => () => { Object.assign(s.orders[n], more); return [204, null] as [number, unknown]; };
  s.answers = {
    manager_customers: () => [200, [card]], order_approve: () => [200, "approved"], order_set_customer: put(0, { rivhit_customer_id: 301, customer_name: card.name }),
    order_set_new_customer: () => [400, { code: "P0001", message: "ORDER_CARD_EXISTS", details: card.name, hint: null }],
  };
  const { page, dialogs, done } = await open(browser, baseURL, s, "admin/", { role: "manager", width: 360 });
  const first = page.getByTestId("answer-00000001"), second = page.getByTestId("answer-00000002");
  await first.getByRole("button", { name: "בחירת לקוח" }).tap();
  await first.getByRole("button", { name: /כרטיס הבדיקה/ }).tap();
  await expect(first.getByRole("button")).toHaveText(["✓ אישור", "לא לאשר", "החלפת לקוח"]);
  await expect(first).not.toContainText("לא מקושר");
  await first.getByRole("button", { name: "אישור" }).tap();
  await expect.poll(() => s.pushed).toHaveLength(1);
  const saw = () => s.rpc.filter((r) => r.name === "order_approve").at(-1)!.body.p_for;
  expect(saw()).toEqual({ card: 301, new: null, name: card.name });
  // A new one. There is a card with his telephone: it is not taken without a word.
  await second.getByRole("button", { name: "לקוח חדש" }).tap();
  await second.getByLabel("שם הלקוח או העסק (חובה)").fill("לקוח הבדיקה");
  await second.getByLabel("טלפון").fill("0509990000");
  await noSideways(page);
  await fingers(page, "[data-testid^=answer-]");
  await picture(page, "manager-new-customer");
  await second.getByRole("button", { name: "שמירת הלקוח" }).tap();
  await expect(second.getByRole("alert")).toContainText("יש כבר לקוח עם הפרטים האלה: כרטיס הבדיקה");
  await expect(second.getByRole("button", { name: "אישור" })).toHaveCount(0);
  const added = { name: "לקוח הבדיקה", phone: "0509990001", city: "", vat_number: "" };
  s.answers.order_set_new_customer = put(1, { customer_name: added.name, new_customer: added });
  await second.getByLabel("טלפון").fill("0509990001");
  await second.getByRole("button", { name: "שמירת הלקוח" }).tap();
  await expect(second.getByRole("button")).toHaveText(["✓ אישור", "לא לאשר", "החלפת לקוח"]);
  expect(s.rpc.filter((r) => r.name.startsWith("order_set")).map((r) => r.body)).toEqual([
    { p_order: s.orders[0].id, p_customer: 301 },
    ...["0509990000", "0509990001"].map((phone) => ({ p_order: s.orders[1].id, p_new: { name: "לקוח הבדיקה", phone, city: "", vat_number: "" } })),
  ]);
  // His card was closed in this second: he chooses again.
  s.answers.order_approve = () => [400, { code: "P0001", message: "ORDER_NO_CARD" }];
  await second.getByRole("button", { name: "אישור" }).tap();
  await expect(page.getByText("בחרו לאיזה לקוח ההזמנה, ואשרו שוב.")).toBeVisible();
  expect(saw()).toEqual({ card: null, new: added, name: added.name });
  await expect(second.getByRole("button", { name: "בחירת לקוח" })).toBeVisible();
  // The two orders are alike, so he was asked at each approval.
  expect(dialogs.every((d) => d.includes("הזמנה דומה מאוד"))).toBe(true);
  await done();
});

test("the customer added something meanwhile, or somebody answered already: said, and the list is fresh", async ({ browser, baseURL }) => {
  const s = new Server();
  s.orders = [order(1, { approval: "waiting" })];
  s.answers = { order_approve: () => { s.orders = [order(1, { approval: "waiting", total: 3000 })]; return [400, { code: "P0001", message: "ORDER_CHANGED" }]; } };
  const { page, done } = await open(browser, baseURL, s, "admin/", { role: "manager" });
  const yes = page.getByTestId("answer-00000001").getByRole("button", { name: "אישור" });
  await yes.tap();
  await expect(page.getByText("ההזמנה או הלקוח שלה השתנו בינתיים. בדקו אותה ואשרו שוב.")).toBeVisible();
  await expect(page.locator("main")).toContainText("₪3,000.00");
  s.answers.order_approve = () => { s.orders = [order(1, { approval: "declined", status: "cancelled" })]; return [400, { code: "P0001", message: "ORDER_ANSWERED" }]; };
  await yes.tap();
  await expect(page.getByText("כבר ענו על ההזמנה הזאת.")).toBeVisible();
  await expect(page.getByTestId("push-00000001")).toContainText("לא אושרה");
  expect(s.pushed).toEqual([]);
  await done();
});

test("the customer sees where his order stands", async ({ browser, baseURL }) => {
  const s = new Server();
  s.orders = [order(1, { approval: "waiting" }), order(2, { approval: "approved" }), order(3, { approval: "declined", status: "cancelled" }), order(4, { approval: "approved", status: "done" }), order(5)];
  const { page, done } = await open(browser, baseURL, s, "account/", { role: "customer" });
  for (const [n, word] of [[1, "מחכה לאישור"], [2, "אושרה"], [3, "לא אושרה"], [4, "הושלמה"], [5, "התקבלה"]] as const) {
    await expect(page.locator("main div").filter({ hasText: `#0000000${n}` }).last().locator("..").getByText(word, { exact: true })).toBeVisible();
  }
  await expect(page.getByText("לפרטים התקשרו אלינו")).toHaveCount(1);
  // He has a password of his own; who came by a link has none.
  await expect(page.getByRole("link", { name: "החלפת סיסמה" })).toBeVisible();
  await noSideways(page);
  await done();
  const b = await open(browser, baseURL, s, `go/#${SECRET}`);
  await inCatalog(b.page);
  await b.page.goto("account/");
  await expect(b.page.locator("main")).toContainText("מחכה לאישור");
  await expect(b.page.getByRole("link", { name: "החלפת סיסמה" })).toHaveCount(0);
  await b.done();
});


test("the first screen of a manager says how many wait for him; not known is not said, and not as 0", async ({ browser, baseURL }) => {
  for (const [answer, says] of [[[200, 3], "3 מחכות לאישור"], [[200, 1], "אחת מחכה לאישור"], [[200, 0], "מה נכנס, והדפסה"], [[500, { message: "down" }], "מה נכנס, והדפסה"]] as [[number, unknown], string][]) {
    const s = new Server();
    s.answers = { orders_to_approve: () => answer };
    const x = await open(browser, baseURL, s, "./", { role: "manager" });
    const place = x.page.getByRole("link", { name: /הזמנות/ }).filter({ hasText: says });
    await expect(place).toBeVisible();
    await expect.poll(() => s.rpc.some((r) => r.name === "orders_to_approve")).toBe(true);
    await expect(place).toBeVisible();
    await picture(x.page, `home-${String(answer[1])}`);
    await x.done();
  }
});
