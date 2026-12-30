import { test, expect, devices, type Browser, type BrowserContextOptions, type Page, type Route } from "@playwright/test";
import { bootstrapAnswer, mockSupabase, newShop, PRODUCTS, PROFILE, seedSession } from "./mockSupabase";

// "דיבור או הדבקה": a manager says or pastes a list and gets the right lines (app/catalog/SayOrder.tsx). The rules of the words are in
// tests/orderWords.test.mjs. The browser of the tests has a speech recognition
// that hears nobody: a false one takes its place and does what Chrome on Android does.

const CARD = { rivhit_id: 301, name: "צעצועי הצפון", city: "חיפה", phone: "", discount_percent: 10, user_id: null, overrides: [] };
const [FROZEN, CARDS, , CAR, , SPINNER, LEGO, , , , SLIME] = PRODUCTS;
const TWO = [...PRODUCTS, { ...PRODUCTS[8], id: "p13", name: "כדור גומי ספיידרמן 1/12 קרטון 300", sku: "6943484452031" }];

type Mic = { round: number; says: (...parts: string[]) => void; end: () => void; fail: (error: string) => void; log: string[] };
declare global { interface Window { mic: Mic } }
/** Every step comes from the test, so nothing depends on the clock. */
function falseMic() {
  let now: { onresult: (e: unknown) => void; onerror: (e: unknown) => void; onend: () => void } | null = null;
  const mic: Mic = {
    round: 0, log: [],
    says: (...parts) => now?.onresult({ results: parts.map((p, i) => ({ isFinal: i < parts.length - 1, 0: { transcript: p } })) }),
    end: () => { const r = now; now = null; r?.onend(); },
    fail: (error) => { const r = now; now = null; r?.onerror({ error }); r?.onend(); },
  };
  class Recognition {
    lang = ""; onresult = () => {}; onerror = () => {}; onend = () => {};
    start() { now = Object.assign(this); mic.round++; mic.log.push(`start ${this.lang}`); }
    stop() { mic.log.push("stop"); }
    abort() { mic.log.push("abort"); if (now === (this as unknown)) now = null; }
  }
  Object.assign(window, { mic, SpeechRecognition: Recognition, webkitSpeechRecognition: Recognition });
}

type Options = { cart?: unknown; role?: string; mic?: boolean; customer?: boolean; products?: typeof PRODUCTS; device?: BrowserContextOptions; before?: Record<string, unknown[]> };
async function open(browser: Browser, baseURL: string | undefined, { cart = {}, role = "manager", mic = true, customer, products = PRODUCTS, device, before = {} }: Options = {}) {
  const { defaultBrowserType: _, ...phone } = devices["Pixel 7"];
  const context = await browser.newContext({ ...phone, ...device, baseURL, locale: "he-IL" });
  const shop = newShop({ products, profile: { ...PROFILE, role, full_name: "אבי כרם" } });
  await mockSupabase(context, { rocket: true, shop });
  const json = (route: Route, body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  await context.route(/\/rpc\/(manager_customers|bought_before|rivhit_state|app_bootstrap|quotes_pending)$/, (route) => {
    const name = route.request().url().split("/").pop();
    return json(route, name === "app_bootstrap" ? bootstrapAnswer(shop, (route.request().postDataJSON() ?? {}).p_have) : name === "bought_before" ? { as_of: null, complete: true, products: before }
      : name === "rivhit_state" ? { down: false, down_since: null, waiting: 0 } : name === "quotes_pending" ? { corrections: [], alerts: [] } : []);
  });
  await seedSession(context, cart);
  if (mic) await context.addInitScript(falseMic);
  else await context.addInitScript(() => { Object.assign(window, { SpeechRecognition: undefined, webkitSpeechRecognition: undefined }); });
  if (customer) await context.addInitScript(([uid, card]) => localStorage.setItem(`kt_order_for:${uid}`, JSON.stringify({ ...(card as object), at: Date.now() })), [PROFILE.id, CARD] as const);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("catalog/");
  return { page, done: async () => { expect(errors).toEqual([]); await context.close(); } };
}
const sheet = (page: Page) => page.getByRole("dialog", { name: "דיבור או הדבקה" });
const field = (page: Page) => sheet(page).getByLabel("מוצרים וכמויות");
const line = (page: Page, said: string) => sheet(page).getByRole("list", { name: "מה הבנו" }).locator(":scope > li").filter({ hasText: said });
const start = async (page: Page) => { await page.getByRole("button", { name: "דיבור או הדבקה" }).click(); await expect(sheet(page)).toBeVisible(); };
const cart = (page: Page) => page.evaluate(() => Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem("kt_cart_v2") ?? "{}") as Record<string, { qty: number; price: number }>).map(([id, l]) => [id, [l.qty, l.price]])));
const many = (page: Page, said: string) => line(page, said).getByRole("textbox", { name: /^כמות/ });
const noSideways = async (page: Page) => expect(await sheet(page).evaluate((s) => Math.max(...[s, ...s.querySelectorAll("*")].map((e) => (getComputedStyle(e).overflowX === "visible" ? 0 : e.scrollWidth - e.clientWidth))))).toBeLessThanOrEqual(0);

test("a pasted message: what is clear goes in at his prices, whole packs, and the rest is asked", async ({ browser, baseURL }) => {
  const { page, done } = await open(browser, baseURL, { products: TWO, customer: true, cart: { [CAR.id]: { qty: 3, name: CAR.name, price: 34.2, sku: CAR.sku, picture_link: "" } } });
  await start(page);
  await field(page).fill("היי אבי צריך:\nפרוזן בדיספלאי 30\nמכונית שלט מרוצים - 5\nכדור גומי 24\nסליים לוחמים\nחצי קרטון לגו לוחמים\nתודה");
  // 30 become three packs of 12, and he is told.
  await expect(many(page, "פרוזן בדיספלאי 30")).toHaveValue("36");
  await expect(line(page, "פרוזן בדיספלאי 30")).toContainText("עיגלנו ל־36 יחידות");
  await expect(line(page, "פרוזן בדיספלאי 30")).toContainText("₪10.80 ליחידה");
  await expect(line(page, "מכונית שלט")).toContainText("כבר יש בהזמנה 3. ביחד יהיו 8.");
  await expect(many(page, "חצי קרטון")).toHaveValue("36");
  // Two balls, and a slime without a number: neither is guessed.
  await expect(line(page, "כדור גומי 24")).toContainText("איזה מוצר?");
  await expect(line(page, "סליים לוחמים")).toContainText("כמה?");
  await expect(sheet(page)).toContainText("2 שורות מחכות לתשובה שלכם, ולא תיכנס להזמנה עד אז.");
  await noSideways(page);
  await sheet(page).getByRole("button", { name: "הוספת 3 מוצרים להזמנה" }).tap();
  expect(await cart(page)).toEqual({ [CAR.id]: [8, 34.2], [FROZEN.id]: [36, 10.8], [LEGO.id]: [36, 54] });
  // The two stay, and what went in is not there to go in again.
  await expect(sheet(page).getByText("✓ נוספו 3 מוצרים. 2 שורות עוד מחכות לכם.")).toBeVisible();
  await expect(sheet(page).getByRole("button", { name: "אין עדיין מה להוסיף" })).toBeDisabled();
  await line(page, "כדור גומי 24").getByRole("button", { name: /ספיידרמן/ }).tap();
  await expect(many(page, "כדור גומי 24")).toHaveValue("24");
  await many(page, "סליים לוחמים").tap();
  await page.keyboard.type("12");
  await page.keyboard.press("Enter");
  await sheet(page).getByRole("button", { name: "הוספת 2 מוצרים להזמנה" }).tap();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByText("✓ נוספו 5 מוצרים")).toBeVisible();
  await expect(page.getByRole("button", { name: "דיבור או הדבקה" })).toBeFocused();
  expect(await cart(page)).toEqual({ [CAR.id]: [8, 34.2], [FROZEN.id]: [36, 10.8], [LEGO.id]: [36, 54], p13: [24, 5.4], [SLIME.id]: [12, 3.6] });
  // The next list begins empty.
  await start(page);
  await expect(field(page)).toHaveValue("");
  await done();
});

test("he speaks with pauses: what is repeated is there once, it goes on by itself, and stops with a press", async ({ browser, baseURL }) => {
  const { page, done } = await open(browser, baseURL);
  await start(page);
  await expect(sheet(page).getByText("את הקול שומע שירות הדיבור של הדפדפן")).toBeVisible();
  await sheet(page).getByRole("button", { name: "לחצו ודברו" }).tap();
  await expect(sheet(page).getByRole("button", { name: "מקשיב. לחצו לסיום" })).toBeVisible();
  await page.evaluate(() => { window.mic.says("פרוזן"); window.mic.says("פרוזן", "פרוזן בדיספלאי", "פרוזן בדיספלאי שישים"); });
  await expect(field(page)).toHaveValue("פרוזן בדיספלאי שישים");
  await expect(many(page, "פרוזן בדיספלאי שישים")).toHaveValue("60");
  await page.evaluate(() => { window.mic.end(); window.mic.says("סליים לוחמים"); });
  // Nothing is asked about a line that he is still saying the number of, and nothing goes in before he is done.
  await expect(field(page)).toHaveValue("פרוזן בדיספלאי שישים\nסליים לוחמים");
  await expect(sheet(page).getByRole("button", { name: /להזמנה$/ })).toHaveCount(0);
  await page.evaluate(() => { window.mic.end(); window.mic.says("עשרים וארבע"); });
  await expect(field(page)).toHaveValue("פרוזן בדיספלאי שישים\nסליים לוחמים עשרים וארבע");
  await sheet(page).getByRole("button", { name: "סיימתי לדבר" }).tap();
  // The last words come after the press.
  await page.evaluate(() => { window.mic.says("עשרים וארבע ומסוק", "עשרים וארבע ומסוק מכבי אש שש"); window.mic.end(); });
  await expect(sheet(page).getByRole("button", { name: "לחצו ודברו" })).toBeVisible();
  expect(await page.evaluate(() => [window.mic.round, window.mic.log[0]])).toEqual([3, "start he-IL"]);
  await sheet(page).getByRole("button", { name: "הוספת 3 מוצרים להזמנה" }).tap();
  expect(await cart(page)).toEqual({ [FROZEN.id]: [60, 12], [SLIME.id]: [24, 4], p12: [6, 36] });
  // It is said once.
  await start(page);
  await expect(sheet(page).getByText("את הקול שומע שירות הדיבור של הדפדפן")).toHaveCount(0);
  await done();
});

test("silence ends it, typing ends it, and what comes later is not written", async ({ browser, baseURL }) => {
  const { page, done } = await open(browser, baseURL);
  await start(page);
  const speak = sheet(page).getByRole("button", { name: "לחצו ודברו" });
  await speak.tap();
  await page.evaluate(() => { window.mic.fail("no-speech"); window.mic.fail("no-speech"); });
  await expect(speak).toBeVisible();
  await expect(sheet(page).getByRole("alert")).toHaveCount(0);
  await speak.tap();
  await page.evaluate(() => window.mic.says("סליים"));
  await expect(field(page)).toHaveValue("סליים");
  await field(page).fill("סליים לוחמים 24");
  await expect(speak).toBeVisible();
  await page.evaluate(() => window.mic.says("סליים משהו אחר"));
  await expect(field(page)).toHaveValue("סליים לוחמים 24");
  // Spoken after typed: under it.
  await speak.tap();
  await page.evaluate(() => { window.mic.says("לגו 8"); });
  await expect(field(page)).toHaveValue("סליים לוחמים 24\nלגו 8");
  await sheet(page).getByRole("button", { name: "סגירה" }).tap();
  expect(await page.evaluate(() => window.mic.log.at(-1))).toBe("abort");
  // Closed by mistake: his words are still there.
  await start(page);
  await expect(field(page)).toHaveValue("סליים לוחמים 24\nלגו 8");
  await done();
});

for (const [error, words, gone] of [["not-allowed", "הדפדפן לא נתן להשתמש במיקרופון.", true], ["network", "אין חיבור לשירות הדיבור.", false], ["audio-capture", "הדיבור לא עובד במכשיר הזה.", true]] as const) {
  test(`the microphone says ${error}: one line, and the keyboard's microphone is the way`, async ({ browser, baseURL }) => {
    const { page, done } = await open(browser, baseURL);
    await start(page);
    await sheet(page).getByRole("button", { name: "לחצו ודברו" }).tap();
    await page.evaluate((e) => window.mic.fail(e), error);
    await expect(sheet(page).getByRole("alert")).toHaveText(`${words} אפשר ללחוץ על המיקרופון שבמקלדת, ולדבר לתוך השדה.`);
    await expect(sheet(page).getByRole("button", { name: "לחצו ודברו" })).toHaveCount(gone ? 0 : 1);
    await field(page).fill("לגו לוחמים 8");
    await expect(sheet(page).getByRole("button", { name: "הוספת מוצר אחד להזמנה" })).toBeEnabled();
    await done();
  });
}

test("a browser without speech has the field and no microphone, and a customer has nothing of it", async ({ browser, baseURL }) => {
  const a = await open(browser, baseURL, { mic: false });
  await start(a.page);
  await expect(sheet(a.page).getByRole("button", { name: "לחצו ודברו" })).toHaveCount(0);
  await field(a.page).fill("בדיקה של דרקון נושף 12");
  await expect(line(a.page, "דרקון נושף")).toContainText("לא מצאנו את המוצר");
  await a.done();
  const b = await open(browser, baseURL, { role: "customer" });
  await expect(b.page.locator("[data-pid]").first()).toBeVisible();
  await expect(b.page.getByRole("button", { name: "דיבור או הדבקה" })).toHaveCount(0);
  await b.done();
});

test("a line is corrected: another product, another number with our own pad, one line out, the same thing twice", async ({ browser, baseURL }) => {
  const { page, done } = await open(browser, baseURL, { products: TWO, customer: true, before: { p13: [["invoice", "2026-11-13", 48, 6]] } });
  await start(page);
  await field(page).fill("לגו לוחמים 8\nכדור גומי 24\nפרוזן בדיספלאי 12\nקלפים זהב 24 או 36\nלגו לוחמים 4");
  // What this customer bought before is the first answer, and still a question.
  await expect(line(page, "כדור גומי 24").getByRole("listitem").getByRole("button")).toHaveText([/ספיידרמן/, /סטיצ/]);
  await line(page, "כדור גומי 24").getByRole("button", { name: /סטיצ/ }).tap();
  // Not the right one after all: a search among all products.
  await line(page, "כדור גומי 24").getByRole("button", { name: /^מוצר אחר/ }).tap();
  await line(page, "כדור גומי 24").getByRole("searchbox").fill("סביבון");
  await line(page, "כדור גומי 24").getByRole("button", { name: /סביבון/ }).tap();
  await expect(line(page, "כדור גומי 24")).toContainText(SPINNER.name);
  // Two numbers: one press.
  await line(page, "קלפים זהב").getByRole("button", { name: "36", exact: true }).tap();
  await expect(many(page, "קלפים זהב")).toHaveValue("45");
  // Our pad stands over the sheet, not behind it.
  await many(page, "לגו לוחמים 8").tap();
  const pad = page.getByRole("group", { name: "לוח מספרים" });
  await pad.getByRole("button", { name: "1", exact: true }).tap();
  await pad.getByRole("button", { name: "6", exact: true }).tap();
  await pad.getByRole("button", { name: /אישור/ }).tap();
  await expect(many(page, "לגו לוחמים 8")).toHaveValue("16");
  await line(page, "פרוזן").getByRole("button", { name: /^הסרה/ }).tap();
  await expect(line(page, "פרוזן")).toHaveCount(0);
  await expect(line(page, "לגו לוחמים 4")).toContainText("המוצר הזה כבר ברשימה. להוסיף גם את זה?");
  await sheet(page).getByRole("button", { name: "הוספת 3 מוצרים להזמנה" }).tap();
  expect(await cart(page)).toEqual({ [LEGO.id]: [16, 54], [CARDS.id]: [45, 6.3], [SPINNER.id]: [24, 10.8] });
  await done();
});

test("back and Escape close the sheet and not the catalogue, and the keyboard stays inside", async ({ browser, baseURL }) => {
  const { page, done } = await open(browser, baseURL);
  await start(page);
  await page.goBack();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/catalog\/$/);
  await start(page);
  await page.keyboard.press("Shift+Tab");
  for (let i = 0; i < 6; i++) { expect(await sheet(page).evaluate((s) => s.contains(document.activeElement))).toBe(true); await page.keyboard.press("Tab"); }
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.locator("[data-pid]").first()).toBeVisible();
  await done();
});

for (const [name, viewport] of [["a narrow phone", { width: 360, height: 740 }], ["the tablet", { width: 800, height: 1280 }], ["the tablet on its side", { width: 1280, height: 800 }]] as const) {
  test(`on ${name} everything is in reach`, async ({ browser, baseURL }) => {
    const { page, done } = await open(browser, baseURL, { products: TWO, device: { viewport } });
    await start(page);
    await field(page).fill("פרוזן בדיספלאי 60\nכדור גומי 24\nסליים לוחמים 24 או 36\nדרקון נושף אש 12\nמכונית שלט מרוצים 6");
    await expect(line(page, "מכונית")).toBeVisible();
    await noSideways(page);
    await expect(sheet(page).getByRole("button", { name: "הוספת 2 מוצרים להזמנה" })).toBeInViewport({ ratio: 1 });
    const small = await sheet(page).evaluate((s) => [...s.querySelectorAll("button, input, textarea")].map((e) => ({ t: e.getAttribute("aria-label") ?? e.textContent, r: e.getBoundingClientRect(), f: parseFloat(getComputedStyle(e).fontSize), field: e.tagName !== "BUTTON" })).filter((x) => x.r.height < 44 || x.r.width < 44 || (x.field && x.f < 16)).map((x) => `${x.t}: ${x.r.width}×${x.r.height}, ${x.f}px`));
    expect(small).toEqual([]);
    const shots = process.env.E2E_SHOTS;
    if (shots) { await page.screenshot({ path: `${shots}/${viewport.width}-top.png` }); await line(page, "מכונית").scrollIntoViewIfNeeded(); await page.screenshot({ path: `${shots}/${viewport.width}-end.png` }); }
    await done();
  });
}
