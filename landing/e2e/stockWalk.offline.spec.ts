import { test, expect, type Browser, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { BY_SKU, callsOf, INV_PRODUCTS, mockInventory, newInvState, seedDraftCount, staffAccessFor, type InvProduct, type InvState } from "./mockInventory";

// What a walk through the whole stock count found: a scan that landed in the wrong field or pressed a button, an
// answer far away from the button, an old count that changed because somebody looked for an item. A worker holds a
// terminal of 360 x 640 whose scanner types, and he looks at the shelf, not at the screen: nothing that a scanner
// types may be lost without a word, press a button, or change a number.

const ROBOT = BY_SKU("6928810168960"), FROZEN = BY_SKU("6928817371677"), BALL = BY_SKU("0071234567892"), HELI = BY_SKU("6924050751115");
/** A real count has dozens of items: the end of its list is thousands of pixels away from its beginning. */
const MANY: InvProduct[] = Array.from({ length: 40 }, (_, i) => ({
  ...ROBOT, unit_name: "יחידה", display_qty: 12, id: `11111111-0000-4000-8000-0000000090${String(i).padStart(2, "0")}`, rivhit_id: 5900 + i, name: `פריט בדיקה ${i + 1}`, sku: `72900000020${String(i).padStart(2, "0")}`, stock_quantity: 30, category: i < 20 ? "בובות" : "רכבים",
}));
test.beforeAll(() => { INV_PRODUCTS.push(...MANY); });
test.afterAll(() => { INV_PRODUCTS.splice(INV_PRODUCTS.indexOf(MANY[0]), MANY.length); });

const SIZE = { terminal: { width: 360, height: 640 }, phone: { width: 390, height: 664 }, small: { width: 320, height: 568 } };
const IGNORED = [/favicon/i, /manifest/i, /font/i, /Failed to load resource/i];

async function open(browser: Browser, baseURL: string | undefined, s: InvState, o: { as?: string; device?: keyof typeof SIZE } = {}) {
  const level = o.as ?? "owner";
  s.staff = { access: staffAccessFor(level), ...s.staff };
  const context = await browser.newContext({ viewport: SIZE[o.device ?? "terminal"], deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "he-IL", timezoneId: "Asia/Jerusalem", baseURL, serviceWorkers: "block", acceptDownloads: true });
  await mockInventory(context, s, ["owner", "manager_full", "manager"].includes(level) ? "manager" : "customer");
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !IGNORED.some((re) => re.test(m.text()))) errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  const dialogs = { answer: true, seen: [] as string[] };
  page.on("dialog", (d) => { dialogs.seen.push(d.message()); void (dialogs.answer ? d.accept() : d.dismiss()); });
  const go = async (id: string, view = "count") => {
    await page.goto(`admin/inventory/?count=${id}&view=${view}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("inv-counter")).toBeVisible();
    await page.waitForTimeout(100); // nobody pulls the trigger in the same millisecond
  };
  return { page, context, dialogs, go, done: async () => { expect(errors).toEqual([]); await context.close(); } };
}

/** Keys that carry their own times: on a slow machine too a scanner is as fast as it is, and a pause as long as it says.
 *  `at` = when the key before them was pressed. The answer is the time of the last one. */
async function burst(page: Page, keys: string[], pause = { before: -1, ms: 0 }, at = Date.now()): Promise<number> {
  const cdp = await page.context().newCDPSession(page);
  await Promise.all(keys.flatMap((k, i) => {
    at += i === pause.before ? pause.ms : 3;
    const text = k === "Enter" ? "\r" : k.length === 1 ? k : undefined;
    const key = { key: k, code: k.length === 1 ? `Digit${k}` : k, windowsVirtualKeyCode: k === "Enter" ? 13 : k === "Tab" ? 9 : k.charCodeAt(0), timestamp: at / 1000 };
    return [cdp.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", text, ...key }), cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key })];
  }));
  await cdp.detach();
  await page.waitForTimeout(Math.max(0, at - Date.now())); // the next key comes after these
  return at;
}
/** The trigger of the scanner: it types into whatever has the focus. */
const gun = (page: Page, code: string) => burst(page, [...code, "Enter"]);
/** The keyboard on the glass, and some terminals with the code: the key has no name, and the field changes at once. */
async function asText(page: Page, text: string) {
  await page.evaluate(() => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Unidentified", keyCode: 229, bubbles: true })));
  await page.keyboard.insertText(text);
}
const gunAsText = async (page: Page, code: string) => { await asText(page, code); await page.keyboard.press("Enter"); };
const btn = (p: Page | Locator, name: string | RegExp) => p.getByRole("button", { name, exact: typeof name === "string" });
const qty = (p: Page) => p.getByTestId("inv-qty");
const item = (p: Page) => p.getByTestId("inv-item-name");
/** Inside the screen: Next keeps an empty alert of its own beside it. */
const alerts = (p: Page) => p.locator("main").getByRole("alert");
const alert = (p: Page, text: string | RegExp) => alerts(p).filter({ hasText: text });
const status = (p: Page, text: string | RegExp) => p.getByRole("status").filter({ hasText: text });
/** All of it is on the screen, and not under the header, which stays at the top. */
async function seen(page: Page, what: Locator) {
  await expect(what).toBeInViewport({ ratio: 0.99 });
  const header = await page.locator("header").first().evaluate((h) => h.getBoundingClientRect().bottom);
  expect((await what.boundingBox())!.y).toBeGreaterThanOrEqual(Math.max(0, header) - 1);
}
const forty = (s: InvState) => seedDraftCount(s, MANY.map((p) => [p.sku, 31, 30]));
/** A count that was sent, and is over. */
const finished = (s: InvState, skus = [ROBOT.sku, FROZEN.sku]) => {
  const id = seedDraftCount(s, skus.map((k) => [k, 42]));
  Object.assign(s.counts.find((c) => c.id === id)!, { status: "done", mode: "simulation", note: "מדפים 1–4", approved_at: "2026-11-24T10:00:00Z", finished_at: "2026-11-24T10:01:00Z" });
  for (const l of s.lines) if (l.count_id === id) Object.assign(l, { sync_status: "done", rivhit_doc_number: "10457", rivhit_after_qty: 42, delta: 2 });
  return id;
};

test.describe("nothing that a scanner types is lost, changes a number or presses a button", () => {
  test("a code that nobody knows: the next scan opens its item", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s, { as: "count_only" });
    await x.go(seedDraftCount(s, []));
    await gun(x.page, "1234567890128");
    await expect(alert(x.page, "ברקוד לא נמצא: 1234567890128")).toBeVisible();
    await gun(x.page, ROBOT.sku);
    await expect(item(x.page)).toHaveText(ROBOT.name);
    await expect(x.page.locator("#inv-search")).toHaveValue("");
    expect(callsOf(s, "inv_search")).toHaveLength(0);
    await x.done();
  });

  for (const [how, scan] of [["typed", gun], ["handed over as a text", gunAsText]] as const) {
    test(`into the search field, ${how}: the item opens, and what he had written stays`, async ({ browser, baseURL }) => {
      const s = newInvState();
      const x = await open(browser, baseURL, s);
      await x.go(seedDraftCount(s, []));
      const q = x.page.locator("#inv-search");
      await q.fill("פריט");
      await q.press("Enter");
      await expect(x.page.getByRole("group", { name: "תוצאות חיפוש" })).toBeVisible();
      await q.focus();
      await scan(x.page, HELI.sku);
      await expect(item(x.page)).toHaveText(HELI.name);
      await expect(q).toHaveValue("פריט");
      expect(callsOf(s, "inv_search").map((c) => c.args.p_q)).toEqual(["פריט"]);
      await x.done();
    });

    test(`into the quantity, ${how}: a number that was not saved stays, and the next box waits`, async ({ browser, baseURL }) => {
      const s = newInvState();
      const x = await open(browser, baseURL, s);
      await x.go(seedDraftCount(s, []));
      await gun(x.page, ROBOT.sku);
      await expect(qty(x.page)).toBeFocused();
      await qty(x.page).fill("12");
      await scan(x.page, HELI.sku);
      await expect(alert(x.page, `יש כמות שלא נשמרה ל״${ROBOT.name}״`)).toBeVisible();
      await expect(qty(x.page)).toHaveValue("12");
      await expect(item(x.page)).toHaveText(ROBOT.name);
      expect(s.lines).toHaveLength(0);
      // With an empty field it is simply the next item.
      await qty(x.page).fill("");
      await scan(x.page, HELI.sku);
      await expect(item(x.page)).toHaveText(HELI.name);
      await expect(qty(x.page)).toHaveValue("");
      expect(s.lines).toHaveLength(0);
      await x.done();
    });

    test(`into the number of the list, ${how}: the number does not change, the scanned item opens`, async ({ browser, baseURL }) => {
      const s = newInvState();
      const x = await open(browser, baseURL, s);
      const id = seedDraftCount(s, [[ROBOT.sku, 42]]);
      await x.go(id, "items");
      await btn(x.page, `שינוי הכמות של ${ROBOT.name}`).click();
      const f = x.page.getByLabel(/כמות חדשה/);
      await expect(f).toBeFocused();
      await scan(x.page, HELI.sku);
      await expect(item(x.page)).toHaveText(HELI.name);
      expect(callsOf(s, "inv_save_line")).toHaveLength(0);
      expect(s.lines[0].counted_qty).toBe(42);
      expect(x.dialogs.seen).toEqual([]);

      // With a number that he typed and did not save: it stays, and he hears why the item does not open.
      await x.go(id, "items");
      await btn(x.page, `שינוי הכמות של ${ROBOT.name}`).click();
      await f.fill("45");
      await scan(x.page, HELI.sku);
      await expect(alert(x.page, `יש כמות שלא נשמרה ל״${ROBOT.name}״`)).toBeVisible();
      await expect(f).toHaveValue("45");
      expect(callsOf(s, "inv_save_line")).toHaveLength(0);
      await x.done();
    });
  }

  test("into the number of the list, and the code begins with the same digits: the whole code is looked for", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s);
    const id = seedDraftCount(s, [[ROBOT.sku, 69]]);
    for (const scan of [gun, gunAsText]) {
      await x.go(id, "items");
      await btn(x.page, `שינוי הכמות של ${ROBOT.name}`).click();
      await expect(x.page.getByLabel(/כמות חדשה/)).toBeFocused(); // 69 is marked: the code takes its place
      await scan(x.page, HELI.sku);
      await expect(item(x.page)).toHaveText(HELI.name);
    }
    expect(callsOf(s, "inv_lookup").map((c) => c.args.p_code)).toEqual([HELI.sku, HELI.sku]);
    expect(s.lines[0].counted_qty).toBe(69);
    await x.done();
  });

  test("a code with a pause in it (a weak Bluetooth line): no field keeps a piece of it, and no other product opens", async ({ browser, baseURL }) => {
    const s = newInvState();
    // The end of the robot's code after its first two digits is the code of another product.
    const other = { ...BALL, id: "11111111-0000-4000-8000-000000009900", rivhit_id: 5990, name: "מוצר אחר", sku: ROBOT.sku.slice(2) };
    INV_PRODUCTS.push(other);
    try {
      const x = await open(browser, baseURL, s, { as: "count_only" });
      const id = seedDraftCount(s, [[HELI.sku, 10]]);
      await x.go(id);
      const torn = (before: number, ms: number) => burst(x.page, [...ROBOT.sku, "Enter"], { before, ms });
      const missed = alert(x.page, "הסריקה לא נקלטה. סרקו שוב."), missedInQty = alert(x.page, "הסריקה לא נקלטה. בדקו את הכמות וסרקו שוב.");
      // Two digits and a short pause; six at the speed of a scanner and a long one; nearly all of it, and an end too short for a burst.
      for (const [cut, pause] of [[2, 160], [6, 500], [10, 500]]) {
        await gun(x.page, FROZEN.sku);
        await expect(item(x.page)).toHaveText(FROZEN.name);
        await expect(qty(x.page)).toBeFocused();
        await torn(cut, pause);
        await expect(missedInQty).toBeVisible();
        await expect(qty(x.page)).toHaveValue("");
        await qty(x.page).fill("12"); // he had typed something already
        await torn(cut, pause);
        await expect(missedInQty).toBeVisible();
        await expect(qty(x.page)).toHaveValue("12");
        await btn(x.page, "ביטול").click();
        await x.page.waitForTimeout(100);

        const q = x.page.locator("#inv-search");
        await q.fill("בובה");
        await torn(cut, pause);
        await expect(missed).toBeVisible();
        await expect(q).toHaveValue("בובה");
        await q.blur();
      }
      expect(callsOf(s, "inv_lookup").map((c) => c.args.p_code)).toEqual([FROZEN.sku, FROZEN.sku, FROZEN.sku]);
      expect(callsOf(s, "inv_search")).toHaveLength(0);

      // A whole code right after a number: he typed with one hand and pulled the trigger with the other. The number is his.
      await gun(x.page, FROZEN.sku);
      await expect(item(x.page)).toHaveText(FROZEN.name);
      await expect(qty(x.page)).toBeFocused();
      await burst(x.page, ["1", "5", ...ROBOT.sku, "Enter"], { before: 2, ms: 200 });
      await expect(alert(x.page, `יש כמות שלא נשמרה ל״${FROZEN.name}״`)).toBeVisible();
      await expect(qty(x.page)).toHaveValue("15");
      // The same with a code whose last digit is wrong (38 of ours): number and code together are too long for one barcode.
      await qty(x.page).fill("");
      await burst(x.page, ["1", "5", ..."6946452601081", "Enter"], { before: 2, ms: 300 });
      await expect(alert(x.page, `יש כמות שלא נשמרה ל״${FROZEN.name}״`)).toBeVisible();
      await expect(qty(x.page)).toHaveValue("15");
      // Also the 0 of "20" that he typed slowly: with a 0 in front of it a barcode is still whole.
      await qty(x.page).fill("2");
      await burst(x.page, ["0", ...ROBOT.sku, "Enter"], { before: 1, ms: 300 });
      await expect(alert(x.page, `יש כמות שלא נשמרה ל״${FROZEN.name}״`)).toBeVisible();
      await expect(qty(x.page)).toHaveValue("20");
      // And when nothing lies between his last digit and the code, also when both came as a text.
      for (const number of ["15", "20"]) {
        await qty(x.page).fill("");
        await burst(x.page, [...number, ...ROBOT.sku, "Enter"], { before: 1, ms: 200 });
        await expect(alert(x.page, `יש כמות שלא נשמרה ל״${FROZEN.name}״`)).toBeVisible();
        await expect(qty(x.page)).toHaveValue(number);
      }
      await qty(x.page).fill("1");
      await asText(x.page, "5");
      await gunAsText(x.page, ROBOT.sku);
      await expect(alert(x.page, `יש כמות שלא נשמרה ל״${FROZEN.name}״`)).toBeVisible();
      await expect(qty(x.page)).toHaveValue("15");
      // With one digit nobody can know. He is told to look at the number too, not only to scan again.
      await qty(x.page).fill("");
      await burst(x.page, ["5", ..."6946452601081", "Enter"], { before: 1, ms: 300 });
      await expect(missedInQty).toBeVisible();
      await expect(qty(x.page)).toHaveValue("");
      // 14 digits, as some scanners make them of 13: the 0 in the empty field is not his, and nothing is counted as 0 pieces.
      await x.page.waitForTimeout(1_100);
      await gun(x.page, `0${ROBOT.sku}`);
      await expect(alert(x.page, `ברקוד לא נמצא: 0${ROBOT.sku}`)).toBeVisible();
      await expect(btn(x.page, new RegExp(ROBOT.name)), "it is offered").toBeVisible();
      await expect(qty(x.page)).toHaveCount(0);

      await x.go(id, "items");
      await btn(x.page, `שינוי הכמות של ${HELI.name}`).click();
      const f = x.page.getByLabel(/כמות חדשה/);
      await expect(f).toBeFocused();
      await torn(2, 160); // over the marked number
      await expect(missedInQty).toBeVisible();
      await expect(f).toHaveValue("10");
      await f.selectText();
      await gun(x.page, `7${ROBOT.sku}`); // the 7 is his
      await expect(alert(x.page, `יש כמות שלא נשמרה ל״${HELI.name}״`)).toBeVisible();
      await expect(f).toHaveValue("7");
      expect(callsOf(s, "inv_save_line")).toHaveLength(0);

      // A person who types a long number by hand is no scanner.
      await f.fill("");
      await f.pressSequentially("125000", { delay: 160 });
      await x.page.keyboard.press("Enter");
      await expect(alert(x.page, "הכמות גבוהה מאוד — לאשר? 125,000 יח׳")).toBeVisible();
      await expect(f).toHaveValue("125000");
      await x.done();
    } finally { INV_PRODUCTS.splice(INV_PRODUCTS.indexOf(other), 1); }
  });

  test("a scanner that ends its code with two keys: the second one saves nothing and presses nothing", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s, { as: "count_only" });
    const twice = (code: string, second = "Enter") => burst(x.page, [...code, "Enter", second]);
    await x.page.goto("admin/inventory/", { waitUntil: "domcontentloaded" });
    await expect(btn(x.page, "ספירה חדשה")).toBeEnabled();
    await btn(x.page, "ספירה חדשה").focus(); // with the keyboard: a finger gives the focus back
    await twice(ROBOT.sku);
    await expect(alert(x.page, "כדי לסרוק פתחו קודם ספירה")).toBeVisible();
    await x.page.waitForTimeout(300);
    expect(s.counts).toHaveLength(0);

    const id = seedDraftCount(s, [[HELI.sku, 10]]);
    await x.go(id);
    for (const second of ["Enter", "Tab"]) {
      await gun(x.page, ROBOT.sku);
      await expect(item(x.page)).toHaveText(ROBOT.name);
      await qty(x.page).fill("12");
      await twice(FROZEN.sku, second);
      await expect(alert(x.page, `יש כמות שלא נשמרה ל״${ROBOT.name}״`)).toBeVisible();
      await expect(qty(x.page)).toHaveValue("12");
      await expect(qty(x.page)).toBeFocused();
      await qty(x.page).fill("");
      await twice(FROZEN.sku, second);
      await expect(item(x.page)).toHaveText(FROZEN.name);
      await expect(qty(x.page)).toBeFocused();
      await expect(alerts(x.page)).toHaveCount(0); // nobody asks for the quantity of an item that he has just scanned
    }

    await x.go(id, "items");
    await btn(x.page, `שינוי הכמות של ${HELI.name}`).click();
    const f = x.page.getByLabel(/כמות חדשה/);
    await f.fill("7");
    await twice(ROBOT.sku);
    await expect(alert(x.page, `יש כמות שלא נשמרה ל״${HELI.name}״`)).toBeVisible();
    await x.page.waitForTimeout(300);
    await expect(f).toHaveValue("7");
    expect(callsOf(s, "inv_save_line")).toHaveLength(0);
    // His own Enter, after that, is his.
    await x.page.keyboard.press("Enter");
    await expect(status(x.page, `נשמר: ${HELI.name} — 7 יח׳.`)).toBeVisible();
    await x.done();
  });

  test("a search that was asked twice, and then two boxes: the item of the first box is not the last word", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s, { as: "count_only" });
    await x.go(seedDraftCount(s, []));
    // The answer to the second search takes longest: it comes while the first box is looked for.
    const late = [100, 700];
    await x.page.route(/\/rpc\/inv_search$/, async (r) => { await new Promise((ok) => setTimeout(ok, late.shift())); await r.fallback(); });
    await x.page.route(/\/rpc\/inv_lookup$/, async (r) => { await new Promise((ok) => setTimeout(ok, 900)); await r.fallback(); });
    const q = x.page.locator("#inv-search");
    await q.fill("רובוט");
    await q.press("Enter");
    await q.fill("מסוק");
    await q.press("Enter");
    await x.page.waitForTimeout(250); // the first answer is here: "nothing is being looked for" would not be true
    await gun(x.page, ROBOT.sku);
    await expect(alert(x.page, "הסריקה לא נקלטה. סרקו שוב.")).toBeVisible();
    await expect(x.page.getByRole("group", { name: "תוצאות חיפוש" }).getByRole("button")).toHaveText([new RegExp(HELI.name)]); // what he asked last
    expect(callsOf(s, "inv_lookup")).toHaveLength(0);
    await gun(x.page, ROBOT.sku);
    await expect(item(x.page)).toHaveText(ROBOT.name);
    await x.done();
  });

  test("on the summary: the button that was tapped last is not pressed again, and the item opens", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s);
    await x.go(seedDraftCount(s, [[ROBOT.sku, 42]]), "review");
    x.dialogs.answer = false;
    for (const name of ["ביטול הספירה", "אישור הספירה"]) {
      x.dialogs.seen.length = 0;
      await btn(x.page, name).click();
      expect(x.dialogs.seen).toHaveLength(1);
      await gun(x.page, HELI.sku);
      await expect(item(x.page)).toHaveText(HELI.name);
      expect(x.dialogs.seen, `the scan pressed "${name}"`).toHaveLength(1);
      await btn(x.page, "סיכום ואישור").click();
    }
    expect(s.counts[0].status).toBe("draft");
    await x.done();
  });

  test("on the history and in the list: the tab that was tapped last is not pressed again", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s);
    await x.go(seedDraftCount(s, [[ROBOT.sku, 42]]), "history");
    for (const name of ["היסטוריה", /^רשימה/]) {
      await btn(x.page, name).click();
      await gun(x.page, HELI.sku);
      await expect(item(x.page)).toHaveText(HELI.name);
    }
    await x.done();
  });

  test("beside a count that was approved: nothing changes, and he is told where to scan", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s);
    const id = finished(s);
    for (const [view, tab] of [["review", "סיכום ומצב"], ["items", /^רשימה/], ["history", "היסטוריה"]] as const) {
      await x.go(id, view);
      await btn(x.page, tab).click();
      await gun(x.page, HELI.sku);
      const said = alert(x.page, "הספירה הזאת כבר לא פתוחה. כדי לספור עוד פריט עברו למסך ״ספירה״ וסרקו שם.");
      await expect(said).toBeVisible();
      await seen(x.page, said);
      await expect(x.page).toHaveURL(new RegExp(`view=${view}`));
    }
    expect(callsOf(s, "inv_reopen_count").length + callsOf(s, "inv_open_count").length).toBe(0);
    expect(s.counts[0].status).toBe("done");
    await x.done();
  });

  test("on the start screen: no button is pressed, and he hears what to do first", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s, { as: "count_only" });
    await x.page.goto("admin/inventory/", { waitUntil: "domcontentloaded" });
    await expect(btn(x.page, "ספירה חדשה")).toBeEnabled();
    await gun(x.page, ROBOT.sku);
    await expect(alert(x.page, "כדי לסרוק פתחו קודם ספירה")).toBeVisible();
    // Slower than a scanner may type: not a word would be worse than one word too many.
    await x.page.keyboard.type(ROBOT.sku, { delay: 90 });
    await x.page.keyboard.press("Enter");
    await expect(alert(x.page, "הסריקה לא נקלטה. סרקו שוב.")).toBeVisible();
    const note = x.page.getByLabel(/^הערה/);
    await note.fill("מדף 1");
    await gun(x.page, ROBOT.sku);
    await expect(alert(x.page, "כדי לסרוק פתחו קודם ספירה")).toBeVisible();
    await expect(note).toHaveValue("מדף 1");
    await burst(x.page, [...ROBOT.sku, "Enter"], { before: 4, ms: 300 }); // with a hole in it
    await expect(note).toHaveValue("מדף 1");
    expect(s.counts).toHaveLength(0);
    await x.done();
  });

  test("right after 'go on with the count', before it is here: the item opens when it comes, also when half of the code came before", async ({ browser, baseURL }) => {
    for (const early of [ROBOT.sku.length + 1, 7]) { // the first keys of the scan, Enter counts too
      const s = newInvState();
      const x = await open(browser, baseURL, s, { as: "count_only" });
      const id = seedDraftCount(s, [[HELI.sku, 10]]);
      await x.page.goto("admin/inventory/", { waitUntil: "domcontentloaded" });
      let arrive!: () => void;
      s.late = { inventory_count_lines: new Promise<void>((ok) => { arrive = ok; }) };
      await btn(x.page, "המשך ספירה").click();
      await expect(status(x.page, "טוען את הספירה…")).toBeVisible();
      const keys = [...ROBOT.sku, "Enter"];
      const at = await burst(x.page, keys.slice(0, early));
      arrive();
      await expect(x.page.getByTestId("inv-counter")).toBeVisible();
      await burst(x.page, keys.slice(early), undefined, at);
      await expect(item(x.page)).toHaveText(ROBOT.name);
      expect(callsOf(s, "inv_lookup").map((c) => c.args.p_code)).toEqual([ROBOT.sku]);
      await expect(x.page).toHaveURL(new RegExp(`\\?count=${id}&view=count$`));
      await x.done();
    }
    // A scan with a hole in it opens nothing. He hears it when the count is here, and only then.
    const s = newInvState();
    const x = await open(browser, baseURL, s, { as: "count_only" });
    seedDraftCount(s, [[HELI.sku, 10]]);
    await x.page.goto("admin/inventory/", { waitUntil: "domcontentloaded" });
    let arrive!: () => void;
    s.late = { inventory_count_lines: new Promise<void>((ok) => { arrive = ok; }) };
    await btn(x.page, "המשך ספירה").click();
    await expect(status(x.page, "טוען את הספירה…")).toBeVisible();
    await burst(x.page, [...ROBOT.sku, "Enter"], { before: 3, ms: 300 });
    arrive();
    await expect(alert(x.page, "הסריקה לא נקלטה. סרקו שוב.")).toBeVisible();
    await btn(x.page, /^רשימה/).click();
    await expect(x.page.getByText(HELI.name)).toBeVisible();
    await btn(x.page, "ספירה").click();
    await expect(x.page.getByTestId("inv-scan-input")).toBeVisible();
    await expect(alerts(x.page)).toHaveCount(0);
    expect(callsOf(s, "inv_lookup")).toHaveLength(0);
    await x.done();
  });

  test("he types the number before the item is open: it does not take only the end of it, whatever the item waits for", async ({ browser, baseURL }) => {
    for (const [what, slow] of [["a save", /\/rpc\/inv_save_line$/], ["a count that is opened again", /\/rpc\/inv_reopen_count$/], ["a new count", /\/rpc\/inv_open_count$/], ["the count itself", /\/rest\/v1\/inventory_count_lines/]] as const) {
      const s = newInvState();
      const x = await open(browser, baseURL, s);
      const id = what === "a save" || what === "the count itself" ? seedDraftCount(s, [[ROBOT.sku, 42]]) : finished(s);
      if (what === "a new count") { Object.assign(s.counts[0], { status: "syncing", finished_at: null }); s.lines[1].sync_status = "in_progress"; }
      let arrive!: () => void, there!: () => void;
      const road = new Promise<void>((ok) => { arrive = ok; }), asked = new Promise<void>((ok) => { there = ok; });
      if (what === "the count itself") await x.page.goto("admin/inventory/", { waitUntil: "domcontentloaded" }); else await x.go(id);
      await x.page.route(slow, async (r) => { there(); await road; await r.fallback(); });
      if (what === "a save") {
        await gun(x.page, HELI.sku);
        await expect(item(x.page)).toHaveText(HELI.name);
        await qty(x.page).fill("3");
        await x.page.keyboard.press("Enter");
      } else if (what === "the count itself") await btn(x.page, "המשך ספירה").click();
      else await gun(x.page, FROZEN.sku);
      await asked;
      if (what === "a save" || what === "the count itself") await gun(x.page, FROZEN.sku);
      await x.page.keyboard.press("1");
      arrive();
      for (const digit of "2345") { await x.page.waitForTimeout(150); await x.page.keyboard.press(digit); }
      await expect(item(x.page), what).toHaveText(FROZEN.name);
      await expect(qty(x.page), what).toHaveValue("");
      await expect(qty(x.page), what).toBeFocused();
      expect(s.lines.map((l) => l.counted_qty), what).toEqual(what === "a save" ? [42, 3] : what === "the count itself" ? [42] : [42, 42]);
      await x.done();
    }
  });

  test("while the camera is open: the camera closes and the item opens", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s, { as: "count_only" });
    await x.context.addInitScript(() => { Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: () => new Promise(() => undefined) } }); });
    await x.go(seedDraftCount(s, []));
    await btn(x.page, /סריקת ברקוד/).click();
    await expect(x.page.getByRole("dialog")).toBeVisible();
    await gun(x.page, ROBOT.sku);
    await expect(item(x.page)).toHaveText(ROBOT.name);
    await expect(x.page.getByRole("dialog")).toHaveCount(0);
    await x.done();
  });

  test("the camera reads a code that nobody knows: he goes on with the name; a code that is known opens its item", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s, { as: "count_only" });
    await x.context.addInitScript(() => {
      const w = window as unknown as { seenByCamera: string; BarcodeDetector: unknown };
      w.seenByCamera = "1234567890128";
      w.BarcodeDetector = class { static getSupportedFormats = async () => ["ean_13"]; detect = async () => [{ rawValue: w.seenByCamera }]; };
      const canvas = document.createElement("canvas");
      setInterval(() => canvas.getContext("2d")!.fillRect(0, 0, 9, 9), 50);
      Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: async () => canvas.captureStream(20) } });
    });
    await x.go(seedDraftCount(s, []));
    await btn(x.page, /סריקת ברקוד/).click();
    await expect(alert(x.page, "ברקוד לא נמצא: 1234567890128")).toBeVisible({ timeout: 10_000 });
    await expect(x.page.locator("#inv-search")).toBeFocused();
    await x.page.evaluate((code) => { (window as unknown as { seenByCamera: string }).seenByCamera = code; }, ROBOT.sku);
    await btn(x.page, /סריקת ברקוד/).click();
    await expect(item(x.page)).toHaveText(ROBOT.name, { timeout: 10_000 });
    await expect(qty(x.page)).toBeFocused();
    await x.done();
  });

  test("while the form of the item is open: a change that was not sent is not thrown away", async ({ browser, baseURL }) => {
    const s = newInvState({ itemDetails: { [ROBOT.id]: { price: 12.9, description: "" } } });
    const x = await open(browser, baseURL, s);
    await x.go(seedDraftCount(s, []));
    await gun(x.page, ROBOT.sku);
    await btn(x.page, "עריכת פריט").click();
    const form = x.page.getByRole("region", { name: "עריכת פריט" });
    const name = form.getByLabel(/^תיאור פריט \(שם/);
    await name.fill("רובוט חדש");
    await form.getByRole("heading", { name: "עריכת פריט" }).click(); // the focus leaves the field
    await gun(x.page, HELI.sku);
    await expect(alert(x.page, "בטופס ״עריכת פריט״ יש שינוי שלא הושלם")).toBeVisible();
    await expect(name).toHaveValue("רובוט חדש");
    await expect(item(x.page)).toHaveText(ROBOT.name);
    // The other ways to leave the item: a scan into the quantity, another item from the search, a quantity that is saved.
    const said = alert(x.page, "בטופס ״עריכת פריט״ יש שינוי שלא הושלם");
    await qty(x.page).fill("");
    await gun(x.page, HELI.sku);
    await expect(said).toBeVisible();
    await qty(x.page).fill("7");
    await expect(said).toHaveCount(0);
    await x.page.waitForTimeout(200); // his own Enter, not the second end of the scan
    await qty(x.page).press("Enter");
    await expect(said).toBeVisible();
    await qty(x.page).fill("");
    await x.page.locator("#inv-search").fill("מסוק");
    await x.page.locator("#inv-search").press("Enter");
    await x.page.getByRole("group", { name: "תוצאות חיפוש" }).getByRole("button").first().click();
    await expect(said).toBeVisible();
    await expect(name).toHaveValue("רובוט חדש");
    await expect(item(x.page)).toHaveText(ROBOT.name);
    expect(s.lines).toHaveLength(0);
    // Nothing was changed: the next item opens.
    await name.fill(ROBOT.name);
    await form.getByRole("heading", { name: "עריכת פריט" }).click();
    await gun(x.page, HELI.sku);
    await expect(item(x.page)).toHaveText(HELI.name);
    await expect(form).toHaveCount(0);
    await x.done();
  });

  test("right after a number that is too high to believe: the scan does not confirm it", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s, { as: "count_only" });
    const id = seedDraftCount(s, [[HELI.sku, 10]]);
    await x.go(id);
    await gun(x.page, ROBOT.sku);
    await qty(x.page).fill("5000"); // meant 500
    await x.page.keyboard.press("Enter");
    const ask = alert(x.page, "הכמות גבוהה מאוד — לאשר? 5,000 יח׳, וברווחית רשומות 40.");
    await expect(ask).toBeVisible();
    await seen(x.page, btn(ask, "כן, לשמור"));
    await gun(x.page, FROZEN.sku);
    await expect(alert(x.page, `יש כמות שלא נשמרה ל״${ROBOT.name}״`)).toBeVisible();
    await expect(qty(x.page)).toHaveValue("5000");
    expect(callsOf(s, "inv_save_line")).toHaveLength(0);
    // Enter twice is not a yes either; the button is. (Not in the same moment as the scanner: that one would be its own.)
    await x.page.waitForTimeout(200);
    await qty(x.page).press("Enter");
    await qty(x.page).press("Enter");
    await expect(ask).toBeVisible();
    expect(callsOf(s, "inv_save_line")).toHaveLength(0);
    await btn(ask, "כן, לשמור").click();
    await expect(status(x.page, `נשמר: ${ROBOT.name} — 5,000 יח׳.`)).toBeVisible();

    await x.go(id, "items");
    await btn(x.page, `שינוי הכמות של ${HELI.name}`).click();
    await x.page.getByLabel(/כמות חדשה/).fill("7000");
    await x.page.keyboard.press("Enter");
    await expect(alert(x.page, "הכמות גבוהה מאוד")).toBeVisible();
    await gun(x.page, FROZEN.sku);
    await expect(alert(x.page, `יש כמות שלא נשמרה ל״${HELI.name}״`)).toBeVisible();
    expect(s.lines.find((l) => l.product_id === HELI.id)!.counted_qty).toBe(10);
    await x.page.waitForTimeout(200);
    await x.page.getByLabel(/כמות חדשה/).press("Enter");
    await btn(x.page, "כן, לשמור").click();
    await expect(status(x.page, `נשמר: ${HELI.name} — 7,000 יח׳.`)).toBeVisible();
    expect(x.dialogs.seen).toEqual([]);
    await x.done();
  });

  test("another item chosen from the search does not throw a typed number away", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s);
    await x.go(seedDraftCount(s, []));
    await gun(x.page, ROBOT.sku);
    await qty(x.page).fill("12");
    await x.page.locator("#inv-search").fill("מסוק");
    await x.page.locator("#inv-search").press("Enter");
    await x.page.getByRole("group", { name: "תוצאות חיפוש" }).getByRole("button").first().click();
    const said = alert(x.page, `יש כמות שלא נשמרה ל״${ROBOT.name}״`);
    await expect(said).toBeVisible();
    await seen(x.page, said);
    await expect(qty(x.page)).toHaveValue("12");
    await x.done();
  });
});

test.describe("a save that takes long", () => {
  for (const [what, prepare, text] of [
    ["fails", (s: InvState) => { s.failSaves = 1; }, "השמירה נכשלה — הערך נשמר במכשיר. הסריקה הבאה לא נקלטה: אחרי השמירה סרקו אותה שוב."],
    ["is refused", (s: InvState) => { s.lines.push({ ...s.lines[0], id: "3333dddd-0000-4000-8000-00000000eeee", product_id: HELI.id, product_name: HELI.name, counted_qty: 7, counted_by: "somebody else" }); }, "הסריקה הבאה לא נקלטה: אחרי השמירה סרקו אותה שוב."],
  ] as const) test(`and ${what}: he hears that the box he scanned meanwhile was not taken`, async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s);
    await x.go(seedDraftCount(s, [[ROBOT.sku, 42]]));
    await gun(x.page, HELI.sku);
    await expect(item(x.page)).toHaveText(HELI.name);
    let arrive!: () => void;
    const road = new Promise<void>((ok) => { arrive = ok; });
    await x.page.route(/\/rpc\/inv_save_line$/, async (r) => { await road; await r.fallback(); });
    prepare(s);
    await qty(x.page).fill("3");
    await x.page.keyboard.press("Enter");
    await gun(x.page, FROZEN.sku);
    arrive();
    await expect(alert(x.page, text)).toBeVisible();
    await expect(item(x.page).or(x.page.getByTestId("inv-conflict-theirs"))).toBeVisible();
    expect(callsOf(s, "inv_lookup")).toHaveLength(1);
    await x.done();
  });

  test("and works: the box that he scanned meanwhile opens, also when the terminal hands its code over as a text", async ({ browser, baseURL }) => {
    for (const scan of [gun, gunAsText]) {
      const s = newInvState();
      const x = await open(browser, baseURL, s, { as: "count_only" });
      await x.go(seedDraftCount(s, []));
      await gun(x.page, HELI.sku);
      await expect(item(x.page)).toHaveText(HELI.name);
      let arrive!: () => void;
      const road = new Promise<void>((ok) => { arrive = ok; });
      await x.page.route(/\/rpc\/inv_save_line$/, async (r) => { await road; await r.fallback(); });
      await qty(x.page).fill("3");
      await x.page.keyboard.press("Enter");
      await scan(x.page, FROZEN.sku);
      arrive();
      await expect(item(x.page)).toHaveText(FROZEN.name);
      await expect(qty(x.page)).toHaveValue("");
      expect(s.lines.map((l) => [l.product_id, l.counted_qty])).toEqual([[HELI.id, 3]]);
      await x.done();
    }
  });

  test("and works, but the scan meanwhile had a hole in it: 'saved' does not hide that it was not taken", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s, { as: "count_only" });
    await x.go(seedDraftCount(s, []));
    await gun(x.page, HELI.sku);
    await expect(item(x.page)).toHaveText(HELI.name);
    let arrive!: () => void;
    const road = new Promise<void>((ok) => { arrive = ok; });
    await x.page.route(/\/rpc\/inv_save_line$/, async (r) => { await road; await r.fallback(); });
    await qty(x.page).fill("3");
    await x.page.keyboard.press("Enter");
    await burst(x.page, [...FROZEN.sku, "Enter"], { before: 3, ms: 300 });
    await expect(alert(x.page, "הסריקה לא נקלטה. סרקו שוב.")).toBeVisible();
    arrive();
    const said = alert(x.page, `נשמר: ${HELI.name} — 3 יח׳. הסריקה לא נקלטה. סרקו שוב.`);
    await seen(x.page, said);
    await expect(said).not.toContainText("נספר"); // the last word is what he has to do
    await expect(item(x.page)).toHaveCount(0);
    expect(callsOf(s, "inv_lookup")).toHaveLength(1);
    await x.done();
  });

  test("in the list: the answer to the save does not hide that the box he scanned meanwhile was not taken", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s, { as: "count_only" });
    await x.go(seedDraftCount(s, [[HELI.sku, 10]]), "items");
    await btn(x.page, `שינוי הכמות של ${HELI.name}`).click();
    let arrive!: () => void;
    const road = new Promise<void>((ok) => { arrive = ok; });
    await x.page.route(/\/rpc\/inv_save_line$/, async (r) => { await road; await r.fallback(); });
    await x.page.getByLabel(/כמות חדשה/).fill("12");
    await x.page.keyboard.press("Enter");
    await gun(x.page, FROZEN.sku);
    await expect(alert(x.page, "הסריקה לא נקלטה. סרקו שוב.")).toBeVisible();
    arrive();
    await expect(alert(x.page, `נשמר: ${HELI.name} — 12 יח׳. הסריקה לא נקלטה. סרקו שוב.`)).toBeVisible();
    expect(s.lines.map((l) => l.counted_qty)).toEqual([12]);
    expect(callsOf(s, "inv_lookup")).toHaveLength(0);
    // Now it is taken.
    await gun(x.page, FROZEN.sku);
    await expect(item(x.page)).toHaveText(FROZEN.name);
    await x.done();
  });
});

test.describe("a number that waits on the phone is tried again, and he scans the next box meanwhile", () => {
  for (const fails of [true, false]) test(fails ? "it fails again: the box opens, and he reads whose number still waits" : "it is saved beside another item that is open: the box opens", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s, { as: "count_only" });
    await x.go(seedDraftCount(s, []));
    await gun(x.page, ROBOT.sku);
    s.failSaves = 1;
    await qty(x.page).fill("5");
    await x.page.keyboard.press("Enter");
    await expect(alert(x.page, "השמירה נכשלה — הערך נשמר במכשיר.")).toBeVisible();
    await btn(x.page, "ביטול").first().click();
    if (!fails) { await gun(x.page, FROZEN.sku); await expect(item(x.page)).toHaveText(FROZEN.name); }
    let arrive!: () => void;
    const road = new Promise<void>((ok) => { arrive = ok; });
    await x.page.route(/\/rpc\/inv_save_line$/, async (r) => { await road; await r.fallback(); });
    if (fails) s.failSaves = 1;
    await btn(alert(x.page, "ערך אחד שמור במכשיר"), "נסו שוב").click();
    await gun(x.page, HELI.sku);
    arrive();
    await expect(item(x.page)).toHaveText(HELI.name);
    await expect(alert(x.page, "הסריקה הבאה לא נקלטה")).toHaveCount(0);
    if (fails) await expect(alert(x.page, `השמירה של ״${ROBOT.name}״ נכשלה — הערך נשמר במכשיר.`)).toBeVisible();
    expect(s.lines.map((l) => [l.product_id, l.counted_qty])).toEqual(fails ? [] : [[ROBOT.id, 5]]);
    await x.done();
  });
});

test.describe("the answer stands where he looks", () => {
  test("the quantity and its button are on the screen when the item opens, also after the prices came", async ({ browser, baseURL }) => {
    for (const [device, counted] of [["terminal", false], ["terminal", true], ["phone", false], ["small", true]] as const) {
      const s = newInvState({ itemDetails: { [FROZEN.id]: { price: 12.9, description: "בובה רכה במיוחד, 30 ס״מ, שלוש סוללות כלולות, מתאים מגיל שלוש ומעלה" } } });
      s.staff = { access: staffAccessFor("owner"), costs: { [FROZEN.id]: 7.5 } };
      const x = await open(browser, baseURL, s, { device });
      let late!: () => void;
      s.late = { inv_item_details: new Promise<void>((ok) => { late = ok; }) };
      await x.go(seedDraftCount(s, counted ? [[FROZEN.sku, 120]] : []));
      await gun(x.page, FROZEN.sku);
      await expect(qty(x.page)).toBeFocused();
      late();
      await expect(x.page.getByTestId("inv-desc")).toBeVisible();
      await seen(x.page, qty(x.page));
      if (counted) await seen(x.page, btn(x.page, "החלפת הכמות"));
      else await seen(x.page, item(x.page)); // what he scanned: there is room for its name too
      await seen(x.page, btn(x.page, "שמור והמשך"));
      await x.done();
    }
  });

  test("a save that fails: said beside the button, with the way to try again", async ({ browser, baseURL }) => {
    const s = newInvState({ itemDetails: { [ROBOT.id]: { price: 12.9, description: "מכונית שלט רחוק" } } });
    const x = await open(browser, baseURL, s);
    await x.go(seedDraftCount(s, []));
    await gun(x.page, ROBOT.sku);
    await qty(x.page).fill("99999999");
    const words = x.page.getByTestId("inv-item-card").getByText("כמות גדולה מדי (עד 10,000,000).");
    await expect(words).toHaveCount(1);
    await x.page.keyboard.press("Enter");
    const wrong = x.page.getByTestId("inv-item-card").getByRole("alert");
    await seen(x.page, wrong);
    await expect(words).toHaveCount(1); // not twice, one above the other

    s.failSaves = 1;
    await qty(x.page).fill("5");
    await btn(x.page, "שמור והמשך").click();
    await expect(wrong).toContainText("השמירה נכשלה — הערך נשמר במכשיר.");
    await seen(x.page, wrong);
    await seen(x.page, btn(x.page, "שמור והמשך"));
    await wrong.getByRole("button", { name: "נסו שוב" }).click();
    const ok = status(x.page, `נשמר: ${ROBOT.name} — 5 יח׳.`);
    await expect(ok).toBeVisible();
    await seen(x.page, ok);
    expect(s.lines.map((l) => l.counted_qty)).toEqual([5]);
    await x.done();
  });

  test("a save that fails, and then he corrects the number: 'try again' does not save the old one", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s, { as: "count_only" });
    await x.go(seedDraftCount(s, [[FROZEN.sku, 100]]));
    const again = btn(x.page.getByTestId("inv-item-card"), "נסו שוב");
    await gun(x.page, ROBOT.sku);
    s.failSaves = 1;
    await qty(x.page).fill("5");
    await btn(x.page, "שמור והמשך").click();
    await expect(again).toBeVisible();
    await qty(x.page).fill("6");
    await expect(again).toHaveCount(0);
    await btn(x.page, "שמור והמשך").click();
    await expect(status(x.page, `נשמר: ${ROBOT.name} — 6 יח׳.`)).toBeVisible();
    await expect(alerts(x.page)).toHaveCount(0); // the 5 does not wait on the phone either

    // The same when he chose "add" and meant "replace".
    await gun(x.page, FROZEN.sku);
    await btn(x.page, "הוספה לכמות").click();
    s.failSaves = 1;
    await qty(x.page).fill("20");
    await btn(x.page, "שמור והמשך").click();
    await expect(again).toBeVisible();
    await btn(x.page, "החלפת הכמות").click();
    await expect(again).toHaveCount(0);
    await btn(x.page, "שמור והמשך").click();
    await expect(status(x.page, `נשמר: ${FROZEN.name} — 20 יח׳.`)).toBeVisible();
    expect(s.lines.map((l) => [l.product_name, l.counted_qty])).toEqual([[FROZEN.name, 20], [ROBOT.name, 6]]);
    await x.done();
  });

  test("a list of 40 items: the answer stands in the card of the item", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s, { as: "count_only" });
    await x.go(forty(s), "items");
    const change = btn(x.page, /^שינוי הכמות/).last();
    const save = async (n: string) => { await x.page.getByLabel(/כמות חדשה/).fill(n); await btn(x.page, "שמירה").click(); };
    await change.click();
    await save("99999999");
    await expect(alerts(x.page)).toHaveCount(1);
    await seen(x.page, alerts(x.page));

    // A number that is too high to believe: asked in the same place. He corrects it, and the question is gone.
    await save("25000");
    await expect(alert(x.page, "הכמות גבוהה מאוד — לאשר? 25,000 יח׳, וברווחית רשומות 30.")).toBeVisible();
    await seen(x.page, alerts(x.page));
    await x.page.getByLabel(/כמות חדשה/).fill("2500");
    await expect(alerts(x.page)).toHaveCount(0);
    expect(callsOf(s, "inv_save_line")).toHaveLength(0);

    s.failSaves = 1;
    await save("26");
    await expect(alert(x.page, "השמירה נכשלה — הערך נשמר במכשיר.")).toBeVisible();
    await seen(x.page, alerts(x.page));
    await save("26");
    const ok = status(x.page, /^נשמר: פריט בדיקה \d+ — 26 יח׳\.$/);
    await expect(ok).toBeVisible();
    await seen(x.page, ok);
    expect(s.lines.filter((l) => l.counted_qty === 26)).toHaveLength(1);
    await x.done();
  });

  test("a summary of 40 items: the answer to the approval stands above its button", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = forty(s);
    s.lines[7].rivhit_baseline_qty = null; // not checked yet
    const x = await open(browser, baseURL, s);
    await x.go(id, "review");
    const approve = x.page.getByTestId("inv-approve");
    s.syncReachable = false;
    await approve.click();
    const no = alert(x.page, "פריט אחד לא אומת מול רווחית (אין חיבור?). נסו שוב בעוד רגע — שום דבר לא נשלח.");
    await expect(no).toBeVisible();
    await seen(x.page, no);
    await seen(x.page, approve);

    s.syncReachable = true;
    await approve.click();
    const checked = status(x.page, "כל הפריטים אומתו מול רווחית. לחצו ״אישור הספירה״ שוב כדי לשלוח.");
    await expect(checked).toBeVisible();
    await seen(x.page, checked);
    expect(callsOf(s, "inv_approve")).toHaveLength(0);

    s.refuse = { inv_approve: "canceling statement due to statement timeout" };
    await approve.click();
    const refused = alert(x.page, "הפעולה נכשלה. נסו שוב.");
    await expect(refused).toBeVisible();
    await seen(x.page, refused);

    s.refuse = {};
    await approve.click();
    const over = status(x.page, "הושלם (סימולציה — שום דבר לא נכתב ברווחית).");
    await expect(over).toBeVisible();
    await seen(x.page, over);
    expect(callsOf(s, "inv_approve")).toHaveLength(2);
    await x.done();
  });

  test("an item that needs care: the answer stands beside it, not at the end of the list", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = forty(s);
    Object.assign(s.counts[0], { status: "needs_attention", mode: "simulation" });
    s.lines.forEach((l, i) => Object.assign(l, i === 3 ? { sync_status: "failed", last_error: "פריט לא קיים" } : { sync_status: "done" }));
    const x = await open(browser, baseURL, s);
    await x.go(id, "review");
    const table = x.page.getByTestId("inv-review-table");
    await expect(table).toContainText("רווחית דחתה את העדכון: פריט לא קיים. שום מסמך לא נוצר.");
    await btn(table, "דלג על הפריט").click();
    await table.getByLabel(/סיבה/).fill("הפריט לא קיים");
    await btn(table, "אישור הדילוג").click();
    const said = table.getByRole("status").filter({ hasText: "הפריט דולג. הספירה הושלמה" });
    await expect(said).toBeVisible();
    await seen(x.page, said);
    await x.done();
  });

  test("the state of every item is seen on a phone, and nothing sticks out", async ({ browser, baseURL }) => {
    for (const device of ["terminal", "small"] as const) {
      const s = newInvState();
      const id = seedDraftCount(s, [[ROBOT.sku, 1712, 1700], [FROZEN.sku, 100], [HELI.sku, 10], [BALL.sku, 5]]);
      Object.assign(s.counts[0], { status: "needs_attention", mode: "live", storage_name: "מחסן ראשי", note: "https://example.com/averyveryverylongwordwithoutanyspaceinsideofitthatdoesnotend" });
      Object.assign(s.lines[0], { sync_status: "changed", last_error: "המלאי ברווחית השתנה מאז הספירה (1700 → 1712) — יש לספור שוב" });
      Object.assign(s.lines[1], { sync_status: "done", rivhit_doc_number: "10457", rivhit_after_qty: 100 });
      Object.assign(s.lines[2], { sync_status: "unknown" });
      Object.assign(s.lines[3], { sync_status: "skipped" });
      const x = await open(browser, baseURL, s, { device });
      await x.go(id, "review");
      const table = x.page.getByTestId("inv-review-table");
      await expect(table).toContainText("ברווחית עכשיו: 100 · מסמך 10457");
      await expect(table).toContainText("(היה \u200E1700, עכשיו \u200E1712)");
      const fits = await table.evaluate((t) => t.parentElement!.scrollWidth - t.parentElement!.clientWidth);
      expect(fits, `the table at ${SIZE[device].width}`).toBeLessThanOrEqual(0);
      expect(await x.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await x.page.goto("admin/inventory/", { waitUntil: "domcontentloaded" });
      await expect(btn(x.page, "למצב הספירה")).toBeVisible();
      expect(await x.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await x.done();
    }
  });
});

test.describe("a count that is over", () => {
  test("looking for an item changes nothing; an item that is chosen opens it, and it can be closed again", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = finished(s);
    const x = await open(browser, baseURL, s);
    await x.go(id);
    const state = x.page.getByTestId("inv-status");
    await x.page.locator("#inv-search").fill("מסוק");
    await x.page.locator("#inv-search").press("Enter");
    const found = x.page.getByRole("group", { name: "תוצאות חיפוש" }).getByRole("button");
    await expect(found).toHaveCount(1);
    await gun(x.page, "1234567890128");
    await expect(alert(x.page, "ברקוד לא נמצא")).toBeVisible();
    await expect(state).toHaveText("הושלם");
    expect(s.counts).toHaveLength(1);
    expect(s.counts[0].status).toBe("done");
    expect(callsOf(s, "inv_reopen_count").length + callsOf(s, "inv_open_count").length).toBe(0);

    await x.page.locator("#inv-search").fill("מסוק");
    await x.page.locator("#inv-search").press("Enter");
    await found.click();
    await expect(item(x.page)).toHaveText(HELI.name);
    await seen(x.page, status(x.page, "הספירה נפתחה מחדש להמשך")); // with the item open: not behind the header
    await seen(x.page, btn(x.page, "שמור והמשך"));
    await expect(state).toHaveText("טיוטה");

    // He changes his mind. Cancelled it cannot be (its items are in Rivhit), so that button is not offered.
    await btn(x.page, "ביטול").click();
    await btn(x.page, "סיכום ואישור").click();
    await expect(btn(x.page, "ביטול הספירה")).toHaveCount(0);
    x.dialogs.seen.length = 0;
    await btn(x.page, "סגירת הספירה").click();
    await expect(status(x.page, "הספירה נסגרה. שום דבר לא נשלח לרווחית.")).toBeVisible();
    expect(x.dialogs.seen).toEqual(["אין בספירה פריטים חדשים לשליחה. לסגור אותה שוב?\nשום דבר לא יישלח לרווחית."]);
    await expect(state).toHaveText("הושלם");
    expect(s.lines.map((l) => [l.sync_status, l.counted_qty, l.rivhit_doc_number])).toEqual([["done", 42, "10457"], ["done", 42, "10457"]]);
    await x.done();
  });

  test("closed again on a dead line: said, and the button to go on stays", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = finished(s);
    s.counts[0].status = "draft";
    const x = await open(browser, baseURL, s);
    await x.go(id, "review");
    s.syncReachable = false;
    await btn(x.page, "סגירת הספירה").click();
    await expect(alert(x.page, "הספירה עוד לא נסגרה. לחצו ״נסו שוב״.")).toBeVisible({ timeout: 15_000 });
    expect(s.counts[0].status).toBe("approved");
    s.syncReachable = true;
    await btn(x.page, "המשך עדכון").click();
    await expect(x.page.getByTestId("inv-count-status")).toHaveText("הושלם");
    await x.done();
  });

  test("opened again by a scan, and then the line breaks: he hears it, and the item opens when he tries again", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = finished(s);
    const x = await open(browser, baseURL, s);
    await x.go(id);
    let dead = true;
    await x.page.route(/\/rest\/v1\/inventory_counts/, (r) => (dead ? r.abort("failed") : r.fallback()));
    await gun(x.page, HELI.sku);
    const said = alerts(x.page).filter({ has: btn(x.page, "נסו שוב") });
    await expect(said).toBeVisible({ timeout: 15_000 });
    expect(s.counts[0].status).toBe("draft");
    dead = false;
    await btn(said, "נסו שוב").click();
    await expect(item(x.page)).toHaveText(HELI.name);
    await expect(x.page.getByTestId("inv-status")).toHaveText("טיוטה");
    await x.done();
  });

  test("two boxes one right after the other: the first opens, and he hears that the second was not taken, wherever it came", async ({ browser, baseURL }) => {
    // The second one comes while the first is looked for, while the count is opened again or a new one is on its way, or while the item is on its way there.
    for (const status of ["done", "syncing", "draft"] as const) for (const slow of [/\/rpc\/inv_lookup$/, /\/rpc\/inv_(reopen|open)_count$/, /\/rest\/v1\/inventory_count_lines/, /\/rpc\/inv_product$/]) {
      if (status === "draft" && slow.source !== "\\/rpc\\/inv_lookup$") continue;
      if (status === "done" && slow.source.includes("inv_product$")) continue; // the same count: nothing to fetch
      const s = newInvState();
      const id = finished(s);
      if (status !== "done") Object.assign(s.counts[0], { status, finished_at: null });
      if (status === "syncing") s.lines[1].sync_status = "in_progress";
      const x = await open(browser, baseURL, s);
      await x.go(id);
      let arrive!: () => void, there!: () => void;
      const road = new Promise<void>((ok) => { arrive = ok; }), asked = new Promise<void>((ok) => { there = ok; });
      await x.page.route(slow, async (r) => { there(); await road; await r.fallback(); });
      await gun(x.page, HELI.sku);
      await asked;
      await x.page.waitForTimeout(100);
      await gun(x.page, BALL.sku);
      arrive();
      await expect(item(x.page), `${status} ${slow}`).toHaveText(HELI.name);
      const said = alert(x.page, "הסריקה לא נקלטה. סרקו שוב.");
      await seen(x.page, said);
      if (status !== "draft") await expect(said).toContainText(status === "done" ? "הספירה נפתחה מחדש להמשך" : "נפתחה ספירה חדשה");
      await expect(qty(x.page)).toHaveValue("");
      await x.done();
    }
  });

  test("made while the server only simulated: it stays closed, and the scan goes on in a new count", async ({ browser, baseURL }) => {
    const s = newInvState({ live: true });
    const id = finished(s);
    const x = await open(browser, baseURL, s);
    await x.go(id, "review");
    await expect(x.page.getByTestId("inv-count-status")).toBeVisible();
    await expect(x.page.getByTestId("inv-reopen")).toHaveCount(0);
    await btn(x.page, "ספירה").click();
    await gun(x.page, HELI.sku);
    await expect(item(x.page)).toHaveText(HELI.name);
    await expect(status(x.page, "נפתחה ספירה חדשה. הספירה הקודמת שמורה ולא השתנתה.")).toBeVisible();
    expect(s.counts.map((c) => c.status)).toEqual(["done", "draft"]);
    expect(callsOf(s, "inv_reopen_count")).toHaveLength(0);
    await x.done();
  });

  test("nobody wrote that it is done: the screen does it by itself", async ({ browser, baseURL }) => {
    const s = newInvState();
    finished(s);
    Object.assign(s.counts[0], { status: "syncing", finished_at: null });
    const x = await open(browser, baseURL, s);
    await x.page.goto("admin/inventory/", { waitUntil: "domcontentloaded" });
    await expect.poll(() => s.counts[0].status, { timeout: 12_000 }).toBe("done");
    expect(callsOf(s, "sync:sync_count")).toHaveLength(1);
    await x.done();
  });

  test("still being sent: the scan goes on in a new count, he is told so, and a refresh does not scan again", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = finished(s);
    Object.assign(s.counts[0], { status: "syncing", finished_at: null });
    s.lines[1].sync_status = "in_progress";
    const x = await open(browser, baseURL, s, { as: "count_only" });
    await x.go(id);
    // Only looking: no second count.
    await x.page.locator("#inv-search").fill("מסוק");
    await x.page.locator("#inv-search").press("Enter");
    await expect(x.page.getByRole("group", { name: "תוצאות חיפוש" }).getByRole("button")).toHaveCount(1);
    expect(s.counts).toHaveLength(1);

    await x.page.locator("#inv-search").blur();
    await gun(x.page, HELI.sku);
    await expect(item(x.page)).toHaveText(HELI.name);
    await seen(x.page, status(x.page, "נפתחה ספירה חדשה. הספירה הקודמת שמורה ולא השתנתה."));
    await seen(x.page, btn(x.page, "שמור והמשך"));
    expect(s.counts).toHaveLength(2);
    await expect(x.page).toHaveURL(new RegExp(`\\?count=${s.counts[1].id}&view=count$`));
    await qty(x.page).fill("7");
    await x.page.keyboard.press("Enter");
    await expect(status(x.page, "נשמר")).toBeVisible();
    expect(s.lines.at(-1)).toMatchObject({ count_id: s.counts[1].id, product_id: HELI.id, counted_qty: 7, code_scanned: HELI.sku });
    await x.page.reload({ waitUntil: "domcontentloaded" });
    await expect(x.page.getByTestId("inv-counter")).toHaveText("נספר פריט אחד");
    await expect(x.page.getByTestId("inv-scan-input")).toBeVisible();
    await x.page.waitForTimeout(500);
    await expect(x.page.getByTestId("inv-item-card")).toHaveCount(0);
    expect(callsOf(s, "inv_lookup")).toHaveLength(1);
    await x.done();
  });

  test("'count again' from the summary, saved, and the page is refreshed: the item does not open again", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = finished(s);
    Object.assign(s.counts[0], { status: "needs_attention", finished_at: null });
    Object.assign(s.lines[0], { sync_status: "changed", rivhit_doc_number: null, last_error: "המלאי ברווחית השתנה מאז הספירה (40 → 43) — יש לספור שוב" });
    const x = await open(browser, baseURL, s);
    await x.go(id, "review");
    await btn(x.page, "ספור מחדש").click();
    await expect(item(x.page)).toHaveText(ROBOT.name);
    await qty(x.page).fill("44");
    await x.page.keyboard.press("Enter");
    await expect(status(x.page, "נשמר")).toBeVisible();
    await expect.poll(() => s.counts[0].status, { timeout: 30_000 }).toBe("done"); // the screen sends it
    await x.page.reload({ waitUntil: "domcontentloaded" });
    await expect(x.page.getByTestId("inv-status")).toHaveText("הושלם");
    await x.page.waitForTimeout(500);
    await expect(alerts(x.page)).toHaveCount(0);
    await expect(x.page.getByTestId("inv-item-card")).toHaveCount(0);
    await x.done();
  });

  test("on the start screen: named for what it is, with its note, and the button leads to its state", async ({ browser, baseURL }) => {
    const s = newInvState();
    finished(s);
    const busy = finished(s, [HELI.sku]);
    Object.assign(s.counts[1], { status: "needs_attention", note: "מחסן אחורי" });
    s.lines.at(-1)!.sync_status = "failed";
    const x = await open(browser, baseURL, s);
    await x.page.goto("admin/inventory/", { waitUntil: "domcontentloaded" });
    const openOnes = x.page.getByRole("region", { name: "ספירות פתוחות" });
    await expect(openOnes).toContainText("ספירה שאושרה");
    await expect(openOnes).not.toContainText("ספירה פתוחה");
    await expect(x.page.getByRole("region", { name: "ספירות קודמות" })).toContainText("מדפים 1–4");
    await btn(openOnes, "למצב הספירה").click();
    await expect(x.page).toHaveURL(new RegExp(`count=${busy}&view=review`));
    await expect(x.page.getByTestId("inv-review-table")).toContainText("דורש טיפול");
    await x.done();
  });

  test("its Excel has the date of the count, and no difference for an item that was not checked", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = finished(s);
    s.counts[0].created_at = "2026-08-03T07:00:00Z";
    s.lines[0].rivhit_baseline_qty = null;
    const x = await open(browser, baseURL, s);
    await x.go(id, "items");
    const file = x.page.waitForEvent("download");
    await btn(x.page, "ייצוא הספירה לאקסל").click();
    await expect(status(x.page, "ספירת-מלאי-2026-08-03.xlsx ירד (2 פריטים).")).toBeVisible();
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(readFileSync(await (await file).path()) as unknown as ArrayBuffer);
    const row = (name: string) => { let r: unknown[] = []; book.getWorksheet("ספירה")!.eachRow((x) => { const v = x.values as unknown[]; if (v[2] === name) r = v.slice(5, 8); }); return r; };
    expect(row(ROBOT.name)).toEqual([undefined, 42, undefined]);
    expect(row(FROZEN.name)).toEqual([120, 42, -78]);
    await x.done();
  });
});

test.describe("two people, one count", () => {
  test("both counted a new item, each on his shelf: the numbers can be added", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s);
    await x.go(seedDraftCount(s, [[ROBOT.sku, 42]]));
    await gun(x.page, HELI.sku);
    await expect(item(x.page)).toHaveText(HELI.name);
    s.lines.push({ ...s.lines[0], id: "3333dddd-0000-4000-8000-00000000eeee", product_id: HELI.id, product_name: HELI.name, counted_qty: 7, counted_by: "somebody else" });
    await qty(x.page).fill("3");
    await x.page.keyboard.press("Enter");
    const box = x.page.getByRole("alert", { name: "התנגשות" });
    await expect(box).toContainText("מישהו אחר עדכן את הפריט הזה בינתיים");
    // A scan now is not lost without a word: first the choice.
    await gun(x.page, FROZEN.sku);
    await expect(alert(x.page, `קודם בחרו מה לעשות עם ״${HELI.name}״`)).toBeVisible();
    await btn(box, "להוסיף 3 ל-7 = 10").click();
    await expect(status(x.page, `נשמר: ${HELI.name} — 10 יח׳.`)).toBeVisible();
    expect(s.lines.find((l) => l.product_id === HELI.id)!.counted_qty).toBe(10);
    await x.done();
  });

  test("deleted meanwhile: he hears it, and may save it or leave it deleted", async ({ browser, baseURL }) => {
    for (const keep of [true, false]) {
      const s = newInvState();
      const x = await open(browser, baseURL, s);
      await x.go(seedDraftCount(s, [[ROBOT.sku, 42], [HELI.sku, 7]]));
      await gun(x.page, HELI.sku);
      await btn(x.page, "החלפת הכמות").click();
      s.lines.splice(1, 1);
      await qty(x.page).fill("8");
      await x.page.keyboard.press("Enter");
      const box = x.page.getByRole("alert", { name: "התנגשות" });
      await expect(box).toContainText("הפריט נמחק מהספירה בינתיים");
      await expect(box).not.toContainText("לא ידועה");
      await btn(box, keep ? "לשמור 8" : "להשאיר מחוק").click();
      await expect(status(x.page, keep ? `נשמר: ${HELI.name} — 8 יח׳.` : `״${HELI.name}״ נשאר מחוק מהספירה.`)).toBeVisible();
      expect(s.lines.filter((l) => l.product_id === HELI.id).map((l) => l.counted_qty)).toEqual(keep ? [8] : []);
      await expect(alerts(x.page)).toHaveCount(0);
      await x.done();
    }
  });

  test("approved meanwhile: his number is not lost, and the screen shows the state of the count", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s, { as: "count_only" });
    await x.go(seedDraftCount(s, [[ROBOT.sku, 42]]));
    await gun(x.page, HELI.sku);
    await expect(item(x.page)).toHaveText(HELI.name);
    s.counts[0].status = "approved";
    await qty(x.page).fill("8");
    await x.page.keyboard.press("Enter");
    await expect(alert(x.page, `לא נשמר: ${HELI.name} — 8 יח׳. הספירה כבר במצב ״ממתין לעדכון״ — אי אפשר לשנות בה כמויות. הכמות נשארה במכשיר הזה.`)).toBeVisible();
    await expect(x.page.getByTestId("inv-status")).toHaveText("ממתין לעדכון");
    await x.page.reload({ waitUntil: "domcontentloaded" });
    await expect(alert(x.page, "ערך אחד שמור במכשיר ועוד לא נשמר בשרת")).toContainText(`${HELI.name} — 8 יח׳`);
    await x.done();
  });
});

test.describe("the item itself", () => {
  test("changed in Rivhit: the card shows the new name, code and price, and the quantity he typed stays", async ({ browser, baseURL }) => {
    const s = newInvState({ itemDetails: { [ROBOT.id]: { price: 12.9, description: "" } }, applyEdits: true });
    const x = await open(browser, baseURL, s);
    await x.go(seedDraftCount(s, []));
    await gun(x.page, ROBOT.sku);
    await expect(x.page.getByTestId("inv-price")).toContainText("12.90");
    await qty(x.page).fill("40");
    await btn(x.page, "עריכת פריט").click();
    const form = x.page.getByRole("region", { name: "עריכת פריט" });
    await expect(form.getByRole("heading", { name: "עריכת פריט" })).toBeInViewport({ ratio: 0.99 });
    await form.getByLabel(/^תיאור פריט \(שם/).fill("רובוט מכונית אדום");
    await form.getByLabel(/מחיר בסיס/).fill("14.5");
    await btn(form, "שליחת השינוי לרווחית").click();
    await expect(form.getByRole("status").filter({ hasText: "מצב הבקשה" })).toContainText("הושלם");
    await btn(form, "סגירה").click();
    await expect(item(x.page)).toHaveText("רובוט מכונית אדום");
    await expect(x.page.getByTestId("inv-price")).toContainText("14.50");
    await expect(qty(x.page)).toHaveValue("40");
    await x.done();
  });

  test("Rivhit did not answer: nothing is 'being updated', it can be sent again; refused: why, and a new request", async ({ browser, baseURL }) => {
    const s = newInvState({ itemDetails: { [ROBOT.id]: { price: 12.9, description: "" } }, editOutcome: { status: "pending", error: "רווחית הגבילה את קצב הבקשות — יש להמשיך בעוד דקה" } });
    const x = await open(browser, baseURL, s);
    await x.go(seedDraftCount(s, []));
    await gun(x.page, ROBOT.sku);
    await btn(x.page, "עריכת פריט").click();
    const form = x.page.getByRole("region", { name: "עריכת פריט" });
    await form.getByLabel(/מחיר בסיס/).fill("14.5");
    await btn(form, "שליחת השינוי לרווחית").click();
    await expect(form.getByRole("alert")).toHaveText("הבקשה נשמרה, אבל רווחית לא ענתה ושום דבר עוד לא השתנה. לחצו ״נסו שוב״.");

    s.editOutcome = { status: "failed", error: "הפריט שונה ברווחית מאז הבקשה (price) — לא עודכן" };
    await btn(form, "נסו שוב").click();
    await expect(form.getByRole("alert")).toHaveText("רווחית דחתה את השינוי: הפריט שונה ברווחית מאז הבקשה (מחיר) — לא עודכן. שום דבר לא השתנה.");
    await expect(btn(form, "סגירת הבקשה")).toHaveCount(0);
    s.editOutcome = undefined;
    await btn(form, "בקשה חדשה").click();
    await form.getByLabel(/מחיר בסיס/).fill("15");
    await btn(form, "שליחת השינוי לרווחית").click();
    await expect(form.getByRole("status").filter({ hasText: "מצב הבקשה" })).toContainText("הושלם");
    expect(s.edits.map((e) => e.status)).toEqual(["failed", "done"]);
    await x.done();
  });
});

test.describe("small things", () => {
  test("pieces and packs in words that a person says", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s);
    await x.go(seedDraftCount(s, [[MANY[0].sku, 30]]));
    await gun(x.page, MANY[0].sku);
    const card = x.page.getByTestId("inv-item-card");
    await expect(card).toContainText("כבר נספר: 30 יח׳");
    await expect(card).toContainText("כמות שנספרה (יח׳)");
    await expect(card).toContainText("מארז = 12 יח׳ — סופרים ביחידות");
    await btn(x.page, "החלפת הכמות").click();
    for (const [n, packs] of [["12", "≈ 1 מארז"], ["24", "≈ 2 מארזים"], ["6", "≈ 0.5 מארזים"]]) {
      await qty(x.page).fill(n);
      await expect(x.page.locator("#inv-qty-help")).toHaveText(packs);
    }
    await expect(card).not.toContainText("יחידה");
    await x.done();
  });

  test("the search says that there are more than 30, and finds a name with two spaces and words that are apart", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s);
    await x.go(seedDraftCount(s, []));
    const look = async (t: string) => { await x.page.locator("#inv-search").fill(t); await x.page.locator("#inv-search").press("Enter"); };
    const found = x.page.getByRole("group", { name: "תוצאות חיפוש" });
    await look("בדיקה פריט");
    await expect(found.getByRole("button")).toHaveCount(30);
    await expect(found).toContainText("מוצגים 30 הפריטים הראשונים. לא מצאתם? הוסיפו עוד מילה מהשם.");
    await look("פריט בדיקה 17");
    await expect(found.getByRole("button")).toHaveCount(1);
    await expect(found).not.toContainText("מוצגים 30");
    await x.done();
  });

  test("a barcode is seen as a whole in the scan field, and the way back is as high as a finger", async ({ browser, baseURL }) => {
    const s = newInvState();
    for (const device of ["terminal", "small"] as const) {
      const x = await open(browser, baseURL, s, { device });
      await x.go(seedDraftCount(s, []));
      const f = x.page.getByTestId("inv-scan-input");
      await f.fill("7290008880885");
      expect(await f.evaluate((e) => e.scrollWidth - e.clientWidth), `at ${SIZE[device].width}`).toBeLessThanOrEqual(0);
      for (const name of ["ניהול", "ספירת מלאי"]) {
        const b = await x.page.locator("main").getByRole("link", { name, exact: true }).boundingBox();
        expect(b!.height, name).toBeGreaterThanOrEqual(44);
        expect(b!.width, name).toBeGreaterThanOrEqual(30);
      }
      await x.done();
      s.counts.length = 0;
    }
  });

  test("a worker who may not approve: the tab does not promise it, and he hears who does", async ({ browser, baseURL }) => {
    const s = newInvState();
    const x = await open(browser, baseURL, s, { as: "count_only" });
    await x.page.goto("admin/inventory/", { waitUntil: "domcontentloaded" });
    await expect(btn(x.page, "ספירה חדשה")).toBeEnabled();
    await expect(x.page.locator("main").getByText("ספירת מלאי", { exact: true })).toHaveCount(1);
    await x.go(seedDraftCount(s, [[ROBOT.sku, 42]]));
    await btn(x.page, "סיכום").click();
    await expect(x.page.getByText("הספירה שמורה. מנהל יבדוק ויאשר אותה.")).toBeVisible();
    await expect(x.page.getByTestId("inv-review-summary")).toContainText("פריט אחד נספר");
    await x.done();
  });

  test("the start screen without a count: how to get an Excel, and a report that looks like it can be opened", async ({ browser, baseURL }) => {
    const x = await open(browser, baseURL, newInvState());
    await x.page.goto("admin/inventory/", { waitUntil: "domcontentloaded" });
    const excel = x.page.getByRole("region", { name: "ייצוא מלאי" });
    await expect(excel).toContainText("פותחים ספירה, מכניסים פריטים, ואז מייצאים מתוך הספירה (מסך ״רשימה״ או ״סיכום״).");
    const report = x.page.getByTestId("inv-export-stock-toggle");
    expect(await report.evaluate((e) => getComputedStyle(e).display)).toBe("list-item"); // with the triangle of the browser
    expect((await report.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await x.done();
  });

  test("the history speaks Hebrew, with the sign before the number", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = finished(s);
    const ev = (kind: string, detail: unknown, n: number) => s.events.push({ id: 90_000 + n, at: "2026-11-24T10:00:00Z", actor: null, count_id: id, product_id: ROBOT.id, kind, detail });
    ev("count_reopened", { from: "done" }, 1);
    ev("line_unknown", { reason: "timeout" }, 2);
    ev("doc_sent", { delta: -164, doc_number: "10457" }, 3);
    ev("line_released", { reason: "a_new_word" }, 4);
    const x = await open(browser, baseURL, s);
    await x.go(id, "history");
    const list = x.page.getByRole("list", { name: "היסטוריית הספירה" });
    await expect(list).toContainText("הספירה נפתחה מחדש להמשך");
    await expect(list).toContainText("רווחית לא ענתה בזמן");
    await expect(list).toContainText("הפרש \u200E-164");
    expect(await list.innerText()).not.toMatch(/[a-z]/i);
    await x.done();
  });
});
