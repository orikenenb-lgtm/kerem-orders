import { test, expect, type Locator, type Page } from "@playwright/test";
import { box, calm, CAR, drawer, LEGO, line, noSideways, open, openCart, percent, price, send, sendNew, Server, tile, times, unit, who } from "./managerShop";
import { PRODUCTS } from "./mockSupabase";

// An order of a manager stays what he sees: the customer he chose last, the number he typed, the sum he read, and the button he
// pressed. On a tablet that he holds in one hand, with an answer that comes late, and with "back".

const TABLET = { width: 753, height: 1205 };
const pad = (page: Page) => page.getByRole("group", { name: "לוח מספרים" });
const mark = (page: Page) => page.getByRole("button", { name: /^(הלקוח נבחר|לאיזה לקוח\?|טוען את הלקוח)/ });
const search = (page: Page) => page.getByRole("searchbox", { name: /חיפוש מוצר/ });
const add = (page: Page, id: string) => price(page, id).getByRole("button", { name: /^הוספה/ });
const qty = (page: Page, id: string) => price(page, id).getByRole("textbox", { name: /^כמות/ });
const inCart = (page: Page) => page.evaluate(() => Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem("kt_cart_v2") ?? "{}") as Record<string, { qty: number }>).map(([k, v]) => [k, v.qty])));
const catalog = /\/catalog\/(\?.*)?$/;
/** Both customers are among the last ones, so they stand there without a search. A: 10%, and ₪30 for the car. */
const shop = () => { const s = new Server(); for (const c of s.cards) c.last_order_at = "2026-12-20T10:00:00Z" as never; return s; };
const A = /צעצועי הצפון/, B = /קיוסק עכו/;
/** The special prices of the customer that he takes now are on their way until `come`. What is asked for after him is not. */
const slow = (s: Server) => { let come = () => {}; const gate = new Promise<void>((r) => { come = r; }); s.pricesAfter = () => { s.pricesAfter = () => Promise.resolve(); return gate; }; return () => come(); };
const toCart = (page: Page) => page.locator("button:visible").filter({ hasText: "סיום הזמנה" }).first().evaluate((e: HTMLElement) => e.click());
const choose = async (page: Page, name: RegExp) => { await mark(page).tap(); await who(page).getByRole("button", { name }).last().tap(); await expect(who(page)).toHaveCount(0); await calm(page); };
const setPrice = async (page: Page, n: string) => { await price(page, CAR.id).getByRole("button", { name: /^שינוי המחיר/ }).tap(); await price(page, CAR.id).getByRole("textbox", { name: /^מחיר ליחידה/ }).fill(n); await page.keyboard.press("Enter"); };
const middle = async (l: Locator) => { const b = (await l.boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2] as const; };
/** What is really seen at the top, in the middle and at the bottom of it. */
const covered = (l: Locator) => l.evaluate((e) => {
  const r = e.getBoundingClientRect();
  return [r.top + 3, (r.top + r.bottom) / 2, r.bottom - 3].some((y) => { const t = document.elementFromPoint(r.left + r.width / 2, y); return !t || !(e.contains(t) || t.contains(e)); });
});

test("the last decision about the customer counts: one whose prices come late does not come back", async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const ways: [string, (page: Page) => Promise<void>, string][] = [
    ["goes on with the one before", async (page) => { await who(page).getByRole("button", { name: /^להמשיך עם/ }).tap(); }, "קיוסק עכו"],
    ["nobody for now", async (page) => { await who(page).getByRole("button", { name: "בלי לקוח בינתיים" }).tap(); }, "לאיזה לקוח ההזמנה?"],
    ["Escape", async (page) => { await page.keyboard.press("Escape"); }, "קיוסק עכו"],
    ["the button back", async (page) => { await page.goBack(); }, "קיוסק עכו"],
    ["×", async (page) => { await who(page).getByRole("button", { name: "סגירה" }).tap(); }, "קיוסק עכו"],
    ["another one, in the same list", async (page) => { await who(page).getByRole("button", { name: B }).last().tap(); }, "קיוסק עכו"],
    ["closed, opened, another one", async (page) => { await page.keyboard.press("Escape"); await choose(page, B); }, "קיוסק עכו"],
    ["a new customer", async (page) => {
      await who(page).getByRole("button", { name: "לקוח חדש" }).tap();
      await who(page).getByLabel(/שם הלקוח/).fill("חנות חדשה");
      await who(page).getByRole("button", { name: "שמירת הלקוח" }).tap();
    }, "חנות חדשה"],
  ];
  for (const [how, decide, is] of ways) {
    const s = shop();
    const { page, done } = await open(browser, baseURL, s, undefined, "catalog/", TABLET);
    await choose(page, B);
    const come = slow(s);
    await mark(page).tap();
    const row = who(page).getByRole("button", { name: A });
    await row.tap();
    await expect(row, how).toContainText("טוען…");
    await expect(who(page).getByRole("status"), how).toHaveText("טוען את המחירים של צעצועי הצפון…");
    await decide(page);
    await expect(who(page), how).toHaveCount(0);
    const late = page.waitForResponse(/price_overrides/);
    come();
    await late;
    await page.waitForTimeout(150);
    await expect(price(page, CAR.id), how).toContainText("₪38.00");
    await openCart(page);
    await expect(box(page), how).toContainText(is);
    await expect(box(page), how).not.toContainText("צעצועי הצפון");
    await done();
  }
});

test("nothing is sent while a customer is on his way, and he does not begin the next order", async ({ browser, baseURL }) => {
  const s = shop();
  s.realCart = true;
  const { page, done } = await open(browser, baseURL, s, undefined, "catalog/", TABLET);
  await choose(page, B);
  await openCart(page);
  const come = slow(s), wait = drawer(page).getByRole("button", { name: "טוען את הלקוח…" });
  await box(page).getByRole("button", { name: "החלפה" }).tap();
  await box(page).getByRole("button", { name: A }).tap();
  await expect(wait).toBeDisabled();
  // He gives him up: the button is for the one before again, and that is whose order goes.
  await box(page).getByRole("button", { name: "סגירה" }).tap();
  await send(page).tap();
  await expect(page.locator("main")).toContainText("ההזמנה של קיוסק עכו שמורה.");
  come();
  await page.waitForTimeout(300);
  await page.getByRole("button", { name: "להזמנה נוספת" }).tap();
  await expect(who(page).getByRole("button", { name: A })).toBeVisible();
  await expect(who(page).getByRole("button", { name: /^להמשיך עם/ })).toHaveCount(0);
  // In another tab he chooses somebody else meanwhile: the last one wins there too.
  const again = slow(s);
  await who(page).getByRole("button", { name: A }).tap();
  const other = await page.context().newPage();
  await other.goto("catalog/");
  await choose(other, B);
  await page.bringToFront();
  again();
  await page.waitForTimeout(300);
  await page.keyboard.press("Escape");
  await add(page, CAR.id).tap();
  await page.keyboard.type("2");
  await page.keyboard.press("Enter");
  await openCart(page);
  await expect(box(page)).toContainText("קיוסק עכו");
  await done();
});

test("his prices did not come: he is told, and nobody was chosen", async ({ browser, baseURL }) => {
  const s = shop();
  s.pricesFail = true;
  const { page, done } = await open(browser, baseURL, s, undefined, "catalog/", TABLET);
  await mark(page).tap();
  await who(page).getByRole("button", { name: A }).tap();
  await expect(who(page).getByRole("alert")).toContainText("המחירים של הלקוח לא נטענו");
  await page.keyboard.press("Escape");
  await expect(mark(page)).toHaveText(/לאיזה לקוח\?/);
  await done();
});

test("a price and a percentage of an order that he gave up do not go to the next customer; in the middle of an order they stay", async ({ browser, baseURL }) => {
  const s = shop();
  const { page, done } = await open(browser, baseURL, s, {}, "catalog/", TABLET);
  const byHand = (n: string) => setPrice(page, n);
  await choose(page, A);
  await byHand("11");
  await percent(page, page, "15");
  await expect(price(page, CAR.id)).toContainText("₪11.00");
  // Another customer, and nothing is in the cart.
  await choose(page, B);
  await expect(price(page, CAR.id)).toContainText("₪38.00");
  await expect(price(page, LEGO.id)).toContainText("₪60.00");
  // The next one, by "הזמנה חדשה".
  await byHand("12");
  await page.goto("");
  await page.locator("main").getByRole("link", { name: /הזמנה חדשה/ }).tap();
  await who(page).getByRole("button", { name: /^להמשיך עם/ }).tap();
  await expect(price(page, CAR.id)).toContainText("₪38.00");
  // With lines in the cart what he set stays, whoever it is for.
  await byHand("13");
  await add(page, CAR.id).tap();
  await page.keyboard.type("3");
  await page.keyboard.press("Enter");
  await choose(page, A);
  await expect(price(page, CAR.id)).toContainText("₪13.00");
  await done();
});

test("\"back\" closes the number pad, keeps the number and stays; without the pad it leads where it always led", async ({ browser, baseURL }) => {
  const { page, done } = await open(browser, baseURL, shop(), {}, "", TABLET);
  await page.locator("main").getByRole("link", { name: /הזמנה חדשה/ }).tap();
  await who(page).getByRole("button", { name: "בלי לקוח בינתיים" }).tap();
  await expect(who(page)).toHaveCount(0);
  // The quantity and the price, on a card.
  await add(page, CAR.id).tap();
  await pad(page).getByRole("button", { name: "7" }).tap();
  await page.goBack();
  await expect(pad(page)).toHaveCount(0);
  await expect(page).toHaveURL(catalog);
  await expect.poll(() => inCart(page)).toEqual({ [CAR.id]: 7 });
  await price(page, CAR.id).getByRole("button", { name: /^שינוי המחיר/ }).tap();
  await price(page, CAR.id).getByRole("textbox", { name: /^מחיר ליחידה/ }).fill("33");
  await page.goBack();
  await expect(pad(page)).toHaveCount(0);
  await expect(page).toHaveURL(catalog);
  await expect(price(page, CAR.id)).toContainText("₪33.00");
  // On an open product, which one press on "back" closes afterwards, and one more leaves the catalogue.
  await price(page, LEGO.id).getByRole("link", { name: /^פרטים/ }).tap();
  await page.getByRole("textbox", { name: "כמות" }).tap();
  await pad(page).getByRole("button", { name: "8" }).tap();
  await page.goBack();
  await expect(pad(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/product\//);
  await expect(page.getByRole("textbox", { name: "כמות" })).toHaveValue("8");
  await unit(page).getByRole("textbox").tap();
  await unit(page).getByRole("textbox").fill("50");
  await page.goBack();
  await expect(page).toHaveURL(/\/product\//);
  await expect(unit(page)).toContainText("מחיר ידני");
  await page.goBack();
  await expect(page).toHaveURL(catalog);
  await expect(price(page, LEGO.id)).toContainText("₪50.00");
  // The pad was closed with "אישור": its step in the history is passed over.
  await qty(page, CAR.id).tap();
  await pad(page).getByRole("button", { name: "9" }).tap();
  await pad(page).getByRole("button", { name: /^אישור/ }).tap();
  await page.goBack();
  await expect(page).toHaveURL(/\/kerem-orders\/$/);
  await done();
});

test("a number that is still in its field is kept when he leaves the page or the tablet closes it", async ({ browser, baseURL }) => {
  const s = shop();
  s.realCart = true;
  const { page, done } = await open(browser, baseURL, s, {}, "catalog/", TABLET);
  await add(page, CAR.id).tap();
  await pad(page).getByRole("button", { name: "6" }).tap();
  await page.reload();
  await expect(qty(page, CAR.id)).toHaveValue("6");
  await qty(page, CAR.id).tap();
  await pad(page).getByRole("button", { name: "5" }).tap();
  // Another app comes to the front. Whether the tablet keeps this page, nobody knows.
  await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
  expect(await inCart(page)).toEqual({ [CAR.id]: 5 });
  await done();
});

test("after a correction of the server the next press is a new decision", async ({ browser, baseURL }) => {
  for (const between of [0, 300]) {
    const s = shop();
    const { page, done } = await open(browser, baseURL, s, { [LEGO.id]: line(LEGO, 4) }, "catalog/", TABLET);
    await choose(page, B);
    await openCart(page);
    s.shop.products = s.shop.products.map((p) => (p.id === LEGO.id ? { ...p, price: 75 } : p));
    // Twice, as with a finger that is not sure whether it hit.
    const at = await middle(send(page));
    await page.touchscreen.tap(...at);
    if (between) { await expect(drawer(page).getByRole("alert")).toBeVisible(); await page.waitForTimeout(between); }
    await page.touchscreen.tap(...at);
    await expect(drawer(page).getByRole("alert")).toContainText("בדקו את הסכום ולחצו על ״שליחה בסכום המעודכן״.");
    await expect(drawer(page)).toContainText("סה״כ: ₪300.00");
    await expect(sendNew(page)).toBeDisabled();
    await page.waitForTimeout(500);
    expect(s.orders).toEqual([]);
    await sendNew(page).tap();
    await expect(page.locator("main")).toContainText("ההזמנה של קיוסק עכו שמורה.");
    expect(s.orders).toMatchObject([{ total: 300 }]);
    await done();
  }
});

test("a quantity that is rounded up moves nothing, and the press right after it counts", async ({ browser, baseURL }) => {
  const { page, done } = await open(browser, baseURL, shop(), {}, "catalog/", TABLET);
  await expect(page.locator("[data-pid]")).toHaveCount(PRODUCTS.length);
  const cards = await page.locator("[data-pid]").evaluateAll((all) => all.map((e) => (e as HTMLElement).dataset.pid!));
  // The one right under it: in two columns two places on.
  const under = cards[cards.indexOf(LEGO.id) + 2] ?? cards[cards.indexOf(LEGO.id) - 2];
  await add(page, LEGO.id).tap();
  await pad(page).getByRole("button", { name: "5" }).tap();
  /** Where the card stands on the page, however far it is scrolled. */
  const place = () => price(page, under).evaluate((e) => Math.round(e.getBoundingClientRect().top + window.scrollY));
  const before = await place();
  await page.touchscreen.tap(...await middle(add(page, under)));
  await expect(qty(page, under)).toBeFocused();
  expect(await inCart(page)).toEqual({ [LEGO.id]: 8 });
  await expect(price(page, LEGO.id).getByRole("status")).toContainText("עיגלנו ל־8 יחידות");
  expect(await place()).toBe(before);
  // A field that closes without a number makes its card lower: that press counts too.
  await page.touchscreen.tap(...await middle(add(page, CAR.id)));
  await expect(qty(page, CAR.id)).toBeFocused();
  await done();
});

test("\"הבא\" after a number that was rounded up says it at the search, until he writes", async ({ browser, baseURL }) => {
  const { page, done } = await open(browser, baseURL, shop(), {}, "catalog/", TABLET);
  const said = page.locator("p[role=status]").filter({ hasText: "עיגלנו ל־" }); // the card, which is somewhere in the list now, says it too
  await search(page).tap();
  await page.keyboard.type("לגו");
  await add(page, LEGO.id).tap();
  await pad(page).getByRole("button", { name: "5" }).tap();
  await pad(page).getByRole("button", { name: /^הבא/ }).tap();
  await expect(search(page)).toHaveValue("");
  await expect(search(page)).toBeFocused();
  await expect(said).toHaveCount(1);
  await expect(said).toContainText(LEGO.name);
  await expect(said).toContainText("עיגלנו ל־8");
  await expect(said).toBeInViewport({ ratio: 1 });
  await page.keyboard.type("מ");
  await expect(said).toHaveCount(0);
  // Whole packs: nothing to say. (Two presses on "הבא" within 350 ms are one that was made twice.)
  await page.waitForTimeout(400);
  await search(page).fill("לגו");
  await qty(page, LEGO.id).tap();
  await pad(page).getByRole("button", { name: "4" }).tap();
  await pad(page).getByRole("button", { name: /^הבא/ }).tap();
  await expect(search(page)).toHaveValue("");
  await expect(said).toHaveCount(0);
  await done();
});

test("the second tap of a double one on \"הבא\" or \"אישור\" hits nothing behind the pad, and the next real one counts", async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const all = Object.fromEntries(PRODUCTS.map((p) => [p.id, line(p, 60)]));
  for (const size of [undefined, TABLET, { width: 1205, height: 753 }]) for (const name of [/^הבא/, /^אישור/]) {
    const { page, done } = await open(browser, baseURL, shop(), all, "catalog/", size);
    for (const at of [0, 1, 2, 3]) {
      const card = page.locator("[data-pid]").nth(at), id = (await card.getAttribute("data-pid"))!;
      await qty(page, id).tap();
      await pad(page).getByRole("button", { name: "8" }).tap();
      const now = await middle(pad(page).getByRole("button", { name }));
      await page.touchscreen.tap(...now);
      await page.touchscreen.tap(...now);
      await page.waitForTimeout(200);
      expect(Object.entries(await inCart(page)).filter(([k, n]) => k !== id && n !== 60)).toEqual([]);
      await expect(times(page)).toHaveCount(0);
      await expect(pad(page)).toHaveCount(0);
      await expect(page).toHaveURL(catalog);
      if (String(name).includes("הבא")) await expect(search(page)).toBeFocused();
      // A tap somewhere else, at once: it counts.
      await qty(page, id).tap();
      await page.keyboard.type("60");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(400); // the next card may stand where the button was
    }
    await done();
  }
});

test("yesterday's customer: forgotten on a page that stayed open, and asked about in the middle of an order", async ({ browser, baseURL }) => {
  const s = shop();
  const { page, done } = await open(browser, baseURL, s, {}, "catalog/", TABLET);
  const nextDay = async (days: number) => { await page.clock.setFixedTime(Date.now() + days * 86_400_000); await page.evaluate(() => window.dispatchEvent(new Event("focus"))); };
  await choose(page, A);
  await expect(price(page, CAR.id)).toContainText("₪30.00");
  await page.evaluate(() => window.dispatchEvent(new Event("focus"))); // he only looked at another app
  await expect(mark(page)).toHaveText(/הלקוח נבחר/);
  await nextDay(1);
  await expect(mark(page)).toHaveText(/לאיזה לקוח\?/);
  await expect(price(page, CAR.id)).toContainText("₪38.00");
  await expect(who(page)).toHaveCount(0);
  // With products in the cart nothing changes under his hands: he is asked, once.
  await choose(page, A);
  await add(page, CAR.id).tap();
  await page.keyboard.type("3");
  await page.keyboard.press("Enter");
  await nextDay(2);
  await expect(who(page)).toContainText("הלקוח נבחר לפני יותר מ־12 שעות");
  await who(page).getByRole("button", { name: "להמשיך עם צעצועי הצפון?" }).tap();
  await expect(who(page)).toHaveCount(0);
  await expect(price(page, CAR.id)).toContainText("₪30.00");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(who(page)).toHaveCount(0);
  // No answer is not a yes.
  await nextDay(3);
  await page.keyboard.press("Escape");
  await expect(mark(page)).toHaveText(/לאיזה לקוח\?/);
  await expect(price(page, CAR.id)).toContainText("₪38.00");
  expect(await inCart(page)).toEqual({ [CAR.id]: 3 });
  await done();
});

test("the window of the customers stands still while he writes, and a slow or a failed list says so", async ({ browser, baseURL }) => {
  const s = shop();
  for (let i = 0; i < 8; i++) s.cards.push({ ...s.cards[1], rivhit_id: 400 + i, name: `מכולת מספר ${i}`, last_order_at: "2026-12-20T10:00:00Z" as never });
  for (const size of [TABLET, { width: 1205, height: 753 }, undefined]) {
    const { page, done } = await open(browser, baseURL, s, {}, "catalog/", size);
    const field = who(page).getByRole("searchbox"), rows = who(page).getByRole("listitem");
    let come = () => {};
    const wait = () => { s.listAfter = new Promise<void>((r) => { come = r; }); };
    wait();
    await mark(page).tap();
    await expect(who(page).getByRole("status")).toHaveText("טוען את הלקוחות האחרונים…");
    const at = (await field.boundingBox())!, window = (await who(page).boundingBox())!;
    come();
    await expect(rows).toHaveCount(10);
    if (size === TABLET) for (const b of await who(page).getByRole("button", { name: /^(לקוח חדש|בלי לקוח בינתיים)$/ }).all()) expect((await b.boundingBox())!.y + 48).toBeLessThan(TABLET.height * 0.55);
    wait();
    await field.fill("עכו");
    // Until the answer is here he sees the rows of before.
    await expect(who(page).getByRole("status")).toHaveText("מחפש…");
    await expect(rows).toHaveCount(10);
    await expect(who(page).getByRole("status")).toHaveText("החיבור איטי, עוד רגע…");
    come();
    await expect(rows).toHaveCount(1);
    expect(await field.boundingBox()).toEqual(at);
    expect(await who(page).boundingBox()).toEqual(window);
    s.listFails = true;
    await field.fill("עכ");
    await expect(who(page).getByRole("alert")).toContainText("החיפוש לא הצליח.");
    await field.fill("");
    await expect(who(page).getByRole("alert")).toContainText("רשימת הלקוחות לא נטענה.");
    s.listFails = false;
    await who(page).getByRole("button", { name: "נסו שוב" }).tap();
    await expect(rows).toHaveCount(10);
    await noSideways(page);
    await done();
  }
});

test("a new customer: every field and \"שמירה\" are above the keyboard, and a tap beside the window throws nothing away", async ({ browser, baseURL }) => {
  for (const size of [TABLET, { width: 1205, height: 753 }, { width: 393, height: 852 }, { width: 360, height: 640 }]) {
    const { page, done } = await open(browser, baseURL, shop(), undefined, "catalog/", size);
    const free = size.height * 0.55;
    const form = page.getByRole("form", { name: "לקוח חדש" });
    const whole = async () => {
      for (const x of [...await form.getByRole("textbox").all(), form.getByRole("button", { name: "שמירת הלקוח" })]) {
        const b = (await x.boundingBox())!;
        expect(b.y, JSON.stringify(size)).toBeGreaterThan(0);
        expect(b.y + b.height, JSON.stringify(size)).toBeLessThanOrEqual(free);
      }
    };
    await mark(page).tap();
    await who(page).getByRole("button", { name: "לקוח חדש" }).tap();
    await whole();
    await form.getByLabel(/שם הלקוח/).fill("חנות חדשה");
    await page.touchscreen.tap(4, size.height - 4);
    await expect(form.getByLabel(/שם הלקוח/)).toHaveValue("חנות חדשה");
    await page.keyboard.press("Escape");
    await expect(who(page)).toHaveCount(0);
    await calm(page);
    // In the cart: the same, and the tap beside it.
    await toCart(page);
    await box(page).getByRole("button", { name: "לקוח חדש" }).tap();
    await whole();
    await form.getByLabel(/שם הלקוח/).fill("חנות חדשה");
    await page.touchscreen.tap(4, 300);
    await expect(form.getByLabel(/שם הלקוח/)).toHaveValue("חנות חדשה");
    await box(page).getByRole("button", { name: "סגירה" }).tap();
    await page.touchscreen.tap(4, 300);
    await expect(drawer(page)).toHaveCount(0);
    await done();
  }
});

test("he searches with the keyboard open: photo, name, price and \"הוספה\" of the first row are above it", async ({ browser, baseURL }) => {
  test.setTimeout(60_000);
  for (const cols of ["auto", "2", "3"]) for (const cat of [null, CAR.category]) {
    const { page, done } = await open(browser, baseURL, shop(), {}, `catalog/${cat ? `?cat=${encodeURIComponent(cat)}` : ""}`, TABLET);
    await page.evaluate((c) => localStorage.setItem("kt_grid_cols", c), cols);
    await page.reload();
    await search(page).tap();
    await page.keyboard.type(CAR.name.split(" ")[0]);
    await expect(price(page, CAR.id)).toBeVisible();
    await page.waitForTimeout(200);
    const free = TABLET.height * 0.55, first = page.locator("[data-pid]").first();
    const bar = (await search(page).boundingBox())!, photo = (await first.locator("a").first().locator("xpath=..").boundingBox())!, button = (await first.getByRole("button", { name: /^הוספה/ }).boundingBox())!;
    expect(photo.y, `${cols} ${cat}`).toBeGreaterThan(bar.y + bar.height);
    expect(photo.height, `${cols} ${cat}`).toBeGreaterThanOrEqual(120);
    expect(button.y + button.height, `${cols} ${cat}`).toBeLessThanOrEqual(free);
    await done();
  }
  // The tablet lies down: the name, the price and the button.
  for (const cat of [null, CAR.category]) {
    const { page, done } = await open(browser, baseURL, shop(), {}, `catalog/${cat ? `?cat=${encodeURIComponent(cat)}` : ""}`, { width: 1205, height: 753 });
    await search(page).tap();
    await page.keyboard.type(CAR.name.split(" ")[0]);
    await page.waitForTimeout(200);
    const button = (await page.locator("[data-pid]").first().getByRole("button", { name: /^הוספה/ }).boundingBox())!;
    expect(button.y + button.height, `lying ${cat}`).toBeLessThanOrEqual(753 * 0.55);
    await noSideways(page);
    await done();
  }
});

test("the cart: what the button does, how many products, the note of the order, and the name that belongs to another customer", async ({ browser, baseURL }) => {
  const s = shop();
  const { page, done } = await open(browser, baseURL, s, { [CAR.id]: line(CAR, 3), [LEGO.id]: line(LEGO, 8) }, `catalog/?cat=${encodeURIComponent(CAR.category)}`, TABLET);
  await openCart(page);
  const d = drawer(page), note = d.getByLabel(/הערה להזמנה/), contact = d.getByLabel("שם איש קשר");
  await expect(d.getByRole("heading", { name: "העגלה (2 מוצרים)" })).toBeVisible();
  // It asks for whom, and that is what it says.
  const last = d.getByRole("button").last();
  await expect(d.getByRole("button", { name: "בחירת לקוח" })).toHaveCount(2);
  await expect(d.getByRole("button", { name: "בחירת לקוח" }).last()).toHaveText((await last.innerText()).trim());
  await box(page).getByRole("button", { name: "בחירת לקוח" }).tap();
  await box(page).getByRole("button", { name: A }).tap();
  await expect(box(page)).toContainText("הזמנה עבור");
  await contact.fill("רינה");
  await note.fill("בבוקר, מהכניסה האחורית");
  await page.reload();
  await expect(note).toHaveValue("בבוקר, מהכניסה האחורית");
  await contact.fill("רינה");
  await box(page).getByRole("button", { name: "החלפה" }).tap();
  await box(page).getByRole("button", { name: B }).tap();
  await expect(contact).toHaveValue("קיוסק עכו");
  // It fails: he is not told to phone himself.
  const fails = /\/rest\/v1\/orders/;
  await page.context().route(fails, (route) => (route.request().method() === "POST" ? route.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : route.fallback()));
  await send(page).tap();
  await expect(d.getByRole("alert")).toContainText("שליחת ההזמנה נכשלה, והעגלה שמורה.");
  await expect(d.getByRole("alert")).not.toContainText("התקשרו");
  await expect(d.getByRole("alert").getByRole("link")).toHaveCount(0);
  await page.context().unroute(fails);
  await send(page).tap();
  await expect(page.locator("main")).toContainText("ההזמנה של קיוסק עכו שמורה.");
  expect(s.orders).toMatchObject([{ rivhit_customer_id: 302, note: "בבוקר, מהכניסה האחורית" }]);
  // The next order: all products, and nothing is left of this one.
  await page.getByRole("button", { name: "להזמנה נוספת" }).tap();
  await who(page).getByRole("button", { name: B }).tap();
  await expect(page).not.toHaveURL(/cat=/);
  await expect(page.getByRole("button", { name: "הכל", exact: true })).toHaveAttribute("aria-pressed", "true");
  await add(page, CAR.id).tap();
  await page.keyboard.type("2");
  await page.keyboard.press("Enter");
  await openCart(page);
  await expect(note).toHaveValue("");
  await done();
});

test("the end of the cart covers nothing that he is in, also with an alert and with big letters", async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const all = Object.fromEntries(PRODUCTS.map((p) => [p.id, line(p, 60)]));
  for (const zoom of [1, 2]) for (const size of [{ width: 360, height: 640 }, TABLET, { width: 393, height: 852 }]) {
    const s = shop(), tag = `${size.width} ${zoom * 100}%`;
    const { page, done } = await open(browser, baseURL, s, all, "catalog/", size);
    await choose(page, B);
    if (zoom === 2) await page.addStyleTag({ content: "html{font-size:200% !important}" });
    await toCart(page);
    const d = drawer(page), alert = d.getByRole("alert"), note = d.getByLabel(/הערה להזמנה/), last = d.getByRole("textbox", { name: /^כמות/ }).last();
    const free = async () => { for (const f of [last, note, d.getByLabel("שם איש קשר")]) { await d.evaluate((e) => e.scrollTo(0, 0)); await f.focus(); await page.waitForTimeout(80); expect(await covered(f), tag).toBe(false); } };
    await page.waitForTimeout(350);
    await free();
    s.shop.products = PRODUCTS.map((p) => ({ ...p, price: p.price + 1 }));
    await send(page).tap();
    await expect(alert).toBeVisible();
    await page.waitForTimeout(400);
    // The alert is in sight from its beginning.
    expect(await alert.evaluate((e) => { const r = e.getBoundingClientRect(), t = document.elementFromPoint(r.left + r.width / 2, r.top + 14); return !!t && e.contains(t); }), tag).toBe(true);
    await expect(sendNew(page)).toBeInViewport({ ratio: 1 });
    await free();
    await done();
  }
});

test("a question over the cart: \"back\" closes only the question", async ({ browser, baseURL }) => {
  const { page, done } = await open(browser, baseURL, shop(), undefined, "catalog/", TABLET);
  await openCart(page);
  await drawer(page).getByRole("button", { name: "בחירת לקוח" }).last().tap();
  await expect(who(page)).toBeVisible();
  await page.goBack();
  await expect(who(page)).toHaveCount(0);
  await expect(drawer(page)).toBeVisible();
  await page.goBack();
  await expect(drawer(page)).toHaveCount(0);
  // What he bought before is a window too.
  await tile(page, CAR.id).tap();
  await expect(times(page)).toBeVisible();
  await page.goBack();
  await expect(times(page)).toHaveCount(0);
  await expect(page).toHaveURL(catalog);
  await done();
});

test("\"הבא\" empties also a search that came back with the page", async ({ browser, baseURL }) => {
  const { page, done } = await open(browser, baseURL, shop(), undefined, "catalog/", TABLET);
  await search(page).tap();
  await page.keyboard.type("לגו");
  await price(page, LEGO.id).getByRole("link", { name: /^פרטים/ }).tap();
  await expect(page).toHaveURL(/\/product\//);
  await page.reload();
  await expect(unit(page)).toBeVisible();
  await page.goBack();
  await expect(search(page)).toHaveValue("לגו");
  await add(page, LEGO.id).tap();
  await pad(page).getByRole("button", { name: "4" }).tap();
  await pad(page).getByRole("button", { name: /^הבא/ }).tap();
  await expect(search(page)).toHaveValue("");
  await done();
});

test("the press belongs to the customer that the finger went down on, also when the list changes under it", async ({ browser, baseURL }) => {
  const s = shop();
  s.cards.push({ ...s.cards[1], rivhit_id: 400, name: "מכולת השכונה" });
  const { page, done } = await open(browser, baseURL, s, {}, "catalog/", TABLET);
  const row = (name: RegExp) => who(page).getByRole("button", { name }).last(), other = row(/מכולת השכונה/);
  const touch = await page.context().newCDPSession(page);
  const finger = (type: "touchStart" | "touchEnd", at?: readonly [number, number]) => touch.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: at[0], y: at[1] }] : [] });
  /** He writes, and the list of before is still there when he presses its first row. */
  const write = async () => {
    await mark(page).tap();
    await expect(row(A)).toBeVisible();
    let come = () => {};
    s.listAfter = new Promise<void>((r) => { come = r; });
    const at = await middle(row(A));
    await who(page).getByRole("searchbox").fill("מכולת");
    await expect.poll(() => s.searches.at(-1)).toBe("מכולת");
    return { at, come };
  };
  // The answer comes while the finger is down.
  let { at, come } = await write();
  await finger("touchStart", at);
  come();
  await expect(other).toBeVisible();
  await page.waitForTimeout(400);
  await finger("touchEnd");
  await page.waitForTimeout(300);
  await expect(who(page)).toBeVisible();
  await expect(mark(page)).toHaveText(/לאיזה לקוח\?/);
  await page.keyboard.press("Escape");
  await calm(page);
  // The answer comes a moment before it.
  ({ at, come } = await write());
  come();
  await page.waitForFunction(() => [...document.querySelectorAll("dialog [data-card]")].some((e) => (e as HTMLElement).dataset.card === "400"));
  await finger("touchStart", at);
  await finger("touchEnd");
  await page.waitForTimeout(100);
  await expect(who(page)).toBeVisible();
  // Then the row is his.
  await other.tap();
  await expect(who(page)).toHaveCount(0);
  await expect(mark(page)).toContainText("הלקוח נבחר");
  await done();
});

test("a double tap counts once: on a customer in the cart, and on \"הוספה להזמנה\" of an open product", async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const cart = Object.fromEntries(PRODUCTS.slice(0, 8).map((p) => [p.id, line(p, 60)]));
  const { page, done } = await open(browser, baseURL, shop(), cart, "catalog/", TABLET);
  await openCart(page);
  const was = await inCart(page);
  for (const part of [0.05, 0.2, 0.35, 0.5, 0.65, 0.8, 0.95]) for (const wait of [120, 280]) {
    await box(page).getByRole("button", { name: /בחירת לקוח|החלפה/ }).tap();
    const row = box(page).getByRole("button", { name: B }).last();
    await expect(row).toBeEnabled();
    const b = (await row.boundingBox())!, at = [b.x + b.width * part, b.y + b.height / 2] as const;
    await page.touchscreen.tap(...at);
    await page.waitForTimeout(wait);
    await page.touchscreen.tap(...at);
    await page.waitForTimeout(400);
    expect(await inCart(page), `${part} ${wait}`).toEqual(was);
    await expect(drawer(page).getByRole("button", { name: /^ביטול המחיקה/ })).toHaveCount(0);
    await expect(box(page)).toContainText("קיוסק עכו");
  }
  await done();

  const two = await open(browser, baseURL, shop(), {}, `product/?id=${CAR.id}`, TABLET);
  await two.page.getByRole("textbox", { name: "כמות" }).tap();
  await pad(two.page).getByRole("button", { name: "7" }).tap();
  const put = two.page.getByRole("button", { name: /הוספה להזמנה/ }), at = await middle(put);
  await two.page.touchscreen.tap(...at);
  await two.page.waitForTimeout(150);
  await two.page.touchscreen.tap(...at);
  await expect.poll(() => inCart(two.page)).toEqual({ [CAR.id]: 7 });
  await two.page.waitForTimeout(400);
  expect(await inCart(two.page)).toEqual({ [CAR.id]: 7 });
  await two.done();
});

test("the next order is not mixed up with the one before: two new customers, and a number typed on the way", async ({ browser, baseURL }) => {
  const s = shop();
  const { page, done } = await open(browser, baseURL, s, {}, "catalog/", TABLET);
  const fresh = async (name: string) => {
    await mark(page).tap();
    // The one before is new too, and his details are in the form.
    await who(page).getByRole("button", { name: "לקוח חדש" }).tap();
    await who(page).getByLabel(/שם הלקוח/).fill(name);
    await who(page).getByRole("button", { name: "שמירת הלקוח" }).tap();
    await expect(who(page)).toHaveCount(0);
    await calm(page);
  };
  await fresh("חנות ראשונה");
  await setPrice(page, "11");
  await expect(price(page, CAR.id)).toContainText("₪11.00");
  await fresh("חנות שנייה");
  await expect(price(page, CAR.id)).toContainText("₪38.00");

  // Ten go. While they are on their way he writes twelve for the next one.
  await add(page, CAR.id).tap();
  await page.keyboard.type("10");
  await openCart(page);
  let come = () => {};
  const gate = new Promise<void>((r) => { come = r; });
  await page.route(/\/rest\/v1\/order_items/, async (route) => { if (route.request().method() === "POST") await gate; await route.fallback(); });
  await send(page).tap();
  await expect(drawer(page).getByRole("button", { name: "שולח…" })).toBeVisible();
  await page.goBack();
  await expect(drawer(page)).toHaveCount(0);
  await qty(page, CAR.id).tap();
  await qty(page, CAR.id).fill("12");
  await search(page).tap();
  expect(await inCart(page)).toEqual({ [CAR.id]: 12 });
  come();
  await expect.poll(() => s.items).toMatchObject([{ quantity: 10 }]);
  await page.waitForTimeout(300); // the answer
  expect(await inCart(page)).toEqual({ [CAR.id]: 12 });
  await done();
});

test("from an open product \"הקטלוג\" leads to the catalogue, also after the number pad was open", async ({ browser, baseURL }) => {
  const { page, done } = await open(browser, baseURL, shop(), {}, "catalog/", TABLET);
  const p = PRODUCTS.find((x) => PRODUCTS.some((y) => y !== x && y.category === x.category))!;
  await price(page, p.id).getByRole("link", { name: /פרטים/ }).tap();
  await page.getByRole("textbox", { name: "כמות" }).tap();
  await pad(page).getByRole("button", { name: "7" }).tap();
  await page.getByRole("button", { name: /הוספה להזמנה/ }).tap();
  await page.getByRole("region", { name: /דומים/ }).getByRole("link").first().tap();
  await expect(page).not.toHaveURL(new RegExp(p.id));
  await page.getByRole("navigation", { name: "נתיב" }).getByRole("link", { name: /קטלוג/ }).tap();
  await expect(page).toHaveURL(catalog);
  await done();
});

test("what was said of an order that he gave up is not said of the next one", async ({ browser, baseURL }) => {
  const s = shop();
  const { page, done } = await open(browser, baseURL, s, { [LEGO.id]: line(LEGO, 4) }, "catalog/", TABLET);
  await choose(page, B);
  await openCart(page);
  s.shop.products = s.shop.products.map((p) => (p.id === LEGO.id ? { ...p, price: 75 } : p));
  await send(page).tap();
  await expect(sendNew(page)).toBeEnabled();
  // Another customer: his order was never corrected.
  await box(page).getByRole("button", { name: "החלפה" }).tap();
  await box(page).getByRole("button", { name: A }).tap();
  await expect(box(page)).toContainText("הזמנה עבור");
  await expect(drawer(page).getByRole("alert")).toHaveCount(0);
  await expect(send(page)).toBeEnabled();
  expect(s.orders).toEqual([]);
  await done();
});
