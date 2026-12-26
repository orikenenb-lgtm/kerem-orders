import { devices, expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import ts from "typescript";
import { staffAccessFor } from "./mockInventory";
import { fin, Finished, mockFinished, type FinProduct } from "./mockFinished";
import { mockSupabase, newShop, PROFILE, seedSession } from "./mockSupabase";

// "נגמר": a product that ran out goes to "ניגמרים" in Rivhit and off the site, and back. Proved OFFLINE. Behind it stand
// two books, the site's and Rivhit's (mockFinished.ts), so what is checked is what was WRITTEN: once, or not at all.

const ROCKET = process.env.E2E_ROCKET === "1";
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType: _webkit, ...PHONE } = devices["iPhone 13"];
const IGNORED = [/favicon/i, /manifest/i, /font/i, /Failed to load resource/i];

/** Rivhit writes two spaces in every tenth name. The screen shows one. */
const JELLY = fin(1, "כדורי ג'לי 7-8 זוהר בחושך 7000 חי 1/16 בדיספלאי 192 ק עם אורות וצלילים", "כדורים", -14);
const GUN = fin(2, "אקדח גל'י  בקופסה קרטון 192 יח", "רובים", -3), BALL = fin(3, "כדור גומי ברצלונה איכותי 1/12 קרטון 300", "כדורים", -1), SCOOTER = fin(4, "קורקינט", "הפתעות", 0);
const DOLL = fin(5, "בובת בד", "הפתעות", 12), SOAP = fin(6, "סט בועות סבון", "מוצרי טליה מותגים", 40, { sku: "0071234567892" });
const SEA = fin(7, "כדור ים ישן", "ניגמרים", 0), RIFLE = fin(8, "רובה חיצים פלסטיק 48 יח", "ניגמרים", 2);
const TENNIS = fin(9, "כדור טניס", "כדורים", 60, { hidden_manually: true, is_active: false });
const PRODUCTS = [JELLY, GUN, BALL, SCOOTER, DOLL, SOAP, SEA, RIFLE, TENNIS];
const show = (p: FinProduct) => p.name.replace(/ +/g, " ");

function world(products = PRODUCTS): Finished {
  const f = new Finished(products);
  for (const [p, from, hours] of [[SEA, "כדורים", 30], [RIFLE, "רובים", 24 * 9]] as const) if (products.includes(p)) f.movedInRivhit(p.id, from, hours);
  return f;
}
const door = () => { let open!: () => void; const shut = new Promise<void>((ok) => { open = ok; }); return { shut, open }; };

type Opts = { role?: "manager" | "customer" | "guest"; url?: string; width?: number; height?: number };
async function open(browser: Browser, baseURL: string | undefined, f = world(), { role = "manager", url = "admin/finished/", width = 390, height = 780 }: Opts = {}) {
  const context = await browser.newContext({ ...(width < 700 ? PHONE : {}), viewport: { width, height }, locale: "he-IL", baseURL });
  const manager = role === "manager";
  const shop = f.shop(newShop({ profile: { ...PROFILE, ...(manager ? { role: "manager", full_name: "מנהלת בדיקה" } : {}) }, staff: manager ? { ...staffAccessFor("owner") } : [] }));
  await mockSupabase(context, { rocket: ROCKET, shop });
  await mockFinished(context, f);
  if (role !== "guest") await seedSession(context, {});
  const p = await context.newPage();
  const errors: string[] = [], asked: string[] = [];
  p.on("console", (m) => { if (m.type() === "error" && !IGNORED.some((re) => re.test(m.text()))) errors.push(m.text()); });
  p.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  /** "Leave this page?", which the browser asks as long as something waits here that is not at Rivhit yet. */
  const leaving = { asked: 0, yes: true };
  p.on("dialog", (d) => {
    if (d.type() === "beforeunload") { leaving.asked++; void (leaving.yes ? d.accept() : d.dismiss()); return; }
    errors.push(`a dialog of the browser: ${d.message()}`);
    void d.dismiss();
  });
  p.on("request", (r) => asked.push(r.url()));
  await p.goto(url);
  return { p, f, asked, context, leaving, done: async () => { expect(errors).toEqual([]); await context.close(); } };
}

const btn = (p: Page | Locator, name: string | RegExp) => p.getByRole("button", { name, exact: typeof name === "string" });
const part = (p: Page, title: string) => p.getByRole("region", { name: title, exact: true });
/** The line of a product, wherever it stands first. */
const line = (p: Page | Locator, x: FinProduct) => p.locator(`[data-product="${x.id}"]`).first();
const take = (l: Locator) => l.getByRole("button", { name: /^נגמר: / });
const back = (l: Locator) => l.getByRole("button", { name: /^להחזיר: / });
/** "נסו שוב", "בדיקה חוזרת", "ביטול" … of one line. */
const help = (l: Locator, name: string) => l.getByRole("button", { name: new RegExp(`^${name}: `) });
const question = (p: Page) => p.getByTestId("finished-ask");
/** A tap counts only 400 ms after the question opened, and after it was answered. Nobody's finger is faster. */
const GUARD = 480;
const answer = async (p: Page, yes: boolean | string = true) => {
  await p.waitForTimeout(GUARD);
  await question(p).getByRole("button", typeof yes === "string" ? { name: yes } : { name: yes ? /^כן, / : /^(ביטול|חזרה)$/ }).click();
  // Its step leaves the history some 20 ms later, and a page that is loaded again in just that moment would not be. No finger is that fast.
  await expect.poll(() => p.evaluate(() => !!(window.history.state as { ktStep?: number } | null)?.ktStep)).toBe(false);
};
/** After the lines moved by themselves a tap counts only 400 ms later (quotes/components/tapGuard.ts). */
const tap = async (l: Locator) => { await l.waitFor(); await l.page().waitForTimeout(GUARD); await l.click(); };
/** "נגמר", yes. */
const finish = async (p: Page, l: Locator) => { await tap(take(l)); await answer(p); };
/** The library asks three times more when a question that changes nothing gets no answer (1, 2 and 4 seconds later). */
const DEAD = 4, LATER = { timeout: 12_000 };
const GONE = "✓ עבר ל״ניגמרים״ וירד מהאתר.";
/** A camera that sees this code from the moment of `window.look`. */
const camera = (p: Page, code: string, look = true) => p.evaluate(([code, look]) => {
  class Reader { static async getSupportedFormats() { return ["ean_13"]; } async detect() { return (window as { look?: boolean }).look ? [{ rawValue: code }] : []; } }
  Object.assign(window, { BarcodeDetector: Reader, look });
  const stream = () => { const c = document.createElement("canvas"); c.getContext("2d")!.fillRect(0, 0, 9, 9); return c.captureStream(10); };
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => stream() } });
  Object.defineProperty(HTMLMediaElement.prototype, "readyState", { configurable: true, get: () => 4 });
}, [code, look] as const);
const sales = (f: Finished) => f.products.filter((x) => x.is_active).map((x) => x.name);

test.describe("the screen", () => {
  test("what ran out by Rivhit's stock, what was moved, from where and by whom", async ({ browser, baseURL }) => {
    const { p, done } = await open(browser, baseURL);
    const likely = part(p, "כנראה נגמרו"), moved = part(p, "הועברו לאחרונה");
    await expect(likely.getByRole("heading")).toHaveText("כנראה נגמרו (4)");
    await expect(likely.locator("[data-product]")).toHaveCount(4);
    expect(await likely.locator("[data-product]").evaluateAll((all) => all.map((e) => e.getAttribute("data-product")))).toEqual([JELLY, GUN, BALL, SCOOTER].map((x) => x.id));
    await expect(line(likely, JELLY)).toContainText("כדורים · מלאי ברווחית: \u200E-14");
    await expect(likely).toContainText("כדאי להציץ במדף");
    await expect(moved.getByRole("heading")).toHaveText("הועברו לאחרונה (2)");
    await expect(line(moved, SEA)).toContainText(/, \d\d:\d\d · מ״כדורים״ · ברווחית/);
    await expect(back(line(moved, SEA))).toBeVisible();
    await expect(part(p, "העברות שלא הסתיימו")).toHaveCount(0);
    await expect(p).toHaveTitle(/מוצרים שנגמרו/);
    await done();
  });

  test("lists that could not be read are not \"nothing ran out\"; without the file for the database the search still works", async ({ browser, baseURL }) => {
    const f = world();
    f.cut.set("finished_products", 1); // a question to a function is not asked again by itself
    const { p, done } = await open(browser, baseURL, f);
    await expect(p.getByRole("alert").filter({ hasText: "טעינת הרשימות נכשלה. בדקו את החיבור ונסו שוב." })).toBeVisible();
    await expect(part(p, "כנראה נגמרו")).toHaveCount(0);
    f.missing = true;
    await btn(p, "נסו שוב").click();
    await expect(p.getByText("הרשימות של המסך הזה עוד לא הופעלו בשרת. החיפוש עובד.")).toBeVisible();
    await p.getByRole("searchbox").fill("בובת");
    await finish(p, line(p, DOLL));
    await expect(line(p, DOLL).getByRole("alert")).toHaveText("ההעברה ל״ניגמרים״ עוד לא הופעלה בשרת.");
    expect(f.updates).toEqual([]);
    await done();
  });

  test("a server that never answers, and one that answers nonsense: neither is \"loading\" for ever", async ({ browser, baseURL }) => {
    const { p, f, context, done } = await open(browser, baseURL, world(), { url: "" });
    await context.clock.install();
    const never = new Promise<void>(() => {});
    f.late = { finished_products: never, search: never };
    await p.goto("admin/finished/");
    await expect(p.getByText("טוען…")).toBeVisible();
    await expect.poll(() => f.callsOf("finished_products").length).toBe(1);
    await context.clock.runFor(21_000);
    await expect(p.getByRole("alert").filter({ hasText: "טעינת הרשימות נכשלה. בדקו את החיבור ונסו שוב." })).toBeVisible();
    const field = p.getByRole("searchbox"), found = part(p, "תוצאות החיפוש");
    await field.fill("בובת");
    await context.clock.runFor(400);
    await expect(found.getByRole("status")).toHaveText("מחפש…");
    await expect.poll(() => f.callsOf("search").length).toBe(1);
    await context.clock.runFor(21_000);
    await expect(found.getByRole("alert")).toHaveText("החיפוש נכשל. בדקו את החיבור.");
    f.late = {};
    for (const body of ["{}", "\"x\"", "null"]) {
      await p.route(/\/rest\/v1\/products\?.*or=/, (r) => r.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body }), { times: 1 });
      await field.fill(`בובת ${body.length}`);
      await context.clock.runFor(400);
      await expect(found.getByRole("alert")).toHaveText("החיפוש נכשל. בדקו את החיבור.");
    }
    await context.clock.runFor(500);
    await btn(found, "נסו שוב").click();
    await context.clock.runFor(400);
    await expect(found.getByRole("status")).toHaveText("לא נמצא מוצר עבור ״בובת 4״.");
    await done();
  });

  test("nothing ran out: it says so", async ({ browser, baseURL }) => {
    const { p, done } = await open(browser, baseURL, world([DOLL]));
    await expect(p.getByText("אין עכשיו באתר מוצרים עם מלאי 0 או פחות ברווחית.")).toBeVisible();
    await expect(p.getByText("ב־30 הימים האחרונים לא עבר שום מוצר ל״ניגמרים״.")).toBeVisible();
    await done();
  });

  test("whoever is not a manager does not get here", async ({ browser, baseURL }) => {
    for (const [role, where] of [["customer", /\/catalog\/?$/], ["guest", /\/login\/?$/]] as const) {
      const { p, f, done } = await open(browser, baseURL, world(), { role });
      await expect(p).toHaveURL(where, { timeout: 15_000 });
      expect(f.calls.filter((c) => c.name.startsWith("finished"))).toEqual([]);
      await done();
    }
  });

  for (const [from, name, sent] of [["admin/?tab=products", "מוצרים שנגמרו ←", "מעבירים אותו מכאן"], ["admin/hidden/", "עדיף להעביר אותו ל״ניגמרים״", null]] as const) {
    test(`it is one tap away from ${from}`, async ({ browser, baseURL }) => {
      const { p, done } = await open(browser, baseURL, world(), { url: from });
      if (sent) await expect(p.getByRole("link", { name: sent })).toHaveAttribute("href", /\/admin\/finished\/$/);
      await p.getByRole("link", { name }).click();
      await expect(p).toHaveURL(/\/admin\/finished\/$/);
      await expect(part(p, "כנראה נגמרו")).toBeVisible();
      await done();
    });
  }
});

test.describe("one button, one question", () => {
  test("nothing in the list moves when the question opens, \"no\" changes nothing, and \"yes\" moves it once", async ({ browser, baseURL }) => {
    const { p, f, asked, done } = await open(browser, baseURL);
    const l = line(p, JELLY), rows = p.locator("[data-product]");
    const places = () => rows.evaluateAll((all) => all.map((e) => { const b = e.getBoundingClientRect(); return [Math.round(b.top + scrollY), Math.round(b.height)]; }));
    await expect(rows).toHaveCount(6);
    const before = await places();
    await take(l).click();
    await expect(question(p)).toHaveText(`להעביר את ״${JELLY.name}״ ל״ניגמרים״ ברווחית ולהוריד מהאתר?כן, להעבירביטול`);
    await expect(question(p)).toBeInViewport({ ratio: 1 });
    expect(await places()).toEqual(before);
    await answer(p, false);
    await expect(question(p)).toHaveCount(0);
    expect(f.calls.filter((c) => c.name !== "finished_products")).toEqual([]);
    await p.waitForTimeout(GUARD);

    const d = door();
    f.slow.rivhit = d.shut;
    await finish(p, l);
    await expect(l.getByRole("status")).toHaveText("מעביר…");
    await expect(l).toContainText("מעביר…");
    await expect(p.locator("[data-autoupdate=wait]")).toHaveCount(1); // a new version of the site does not load itself now
    expect(sales(f)).toContain(JELLY.name); // Rivhit first
    const shopAsked = () => asked.filter((u) => (ROCKET ? /rpc\/app_bootstrap/ : /\/products\?.*is_active=eq\.true/).test(u)).length, was = shopAsked();
    d.open();
    await expect(l.getByRole("status")).toHaveText(GONE);
    expect(f.updates).toEqual([{ product: JELLY.name, group: 999 }]);
    expect(f.callsOf("finished_request").map((c) => c.args)).toEqual([{ p_product_id: JELLY.id, p_back: false }]);
    expect(sales(f)).not.toContain(JELLY.name);
    await expect.poll(shopAsked).toBeGreaterThan(was); // this very phone forgets it too
    // It stands where it stood, as tall as it was, and in the other list with who and when.
    await expect(part(p, "הועברו לאחרונה").getByRole("heading")).toHaveText("הועברו לאחרונה (3)");
    await expect(part(p, "כנראה נגמרו").getByRole("heading")).toHaveText("כנראה נגמרו (3)"); // four lines, and one of them is done
    await expect(line(part(p, "הועברו לאחרונה"), JELLY)).toContainText(/היום, \d\d:\d\d · מ״כדורים״ · על ידי מנהלת בדיקה/);
    expect((await places()).slice(0, 4)).toEqual(before.slice(0, 4));
    await done();
  });

  test("a double tap asks once, sends once, and does not open the question of the next product", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    // Two clicks at the same place, as a finger does it.
    const twice = async (b: Locator) => { const at = (await b.boundingBox())!; const x = at.x + at.width / 2, y = at.y + at.height / 2; await p.mouse.click(x, y); await p.waitForTimeout(90); await p.mouse.click(x, y, { clickCount: 2 }); };
    await take(line(p, JELLY)).scrollIntoViewIfNeeded();
    await twice(take(line(p, JELLY)));
    await expect(question(p)).toHaveCount(1);
    await expect(question(p)).toContainText(JELLY.name);
    await p.waitForTimeout(GUARD);
    const yes = question(p).getByRole("button", { name: "כן, להעביר" });
    // The button of the next product lies right under "yes".
    await line(p, GUN).evaluate((row, at) => { const b = row.querySelector("button")!; b.style.position = "fixed"; b.style.left = `${at.x}px`; b.style.top = `${at.y}px`; }, (await yes.boundingBox())!);
    await twice(yes);
    await expect(line(p, JELLY).getByRole("status")).toHaveText(GONE);
    await expect(question(p)).toHaveCount(0);
    expect(f.callsOf("finished_request")).toHaveLength(1);
    expect(f.callsOf("apply")).toHaveLength(1);
    await done();
  });

  test("a quick thumb: \"yes\" counts as soon as the question is there, and also in the moment when another line changes", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    const middle = async (b: Locator) => { const at = (await b.boundingBox())!; return [at.x + at.width / 2, at.y + at.height / 2] as const; };
    const yes = question(p).getByRole("button", { name: "כן, להעביר" });
    const d = door();
    f.slow.rivhit = d.shut;
    f.rivhitWill = ["refuses"]; // the line of this one gets taller
    await take(line(p, JELLY)).scrollIntoViewIfNeeded();
    const at = await middle(take(line(p, JELLY)));
    // The page moved, and "yes" is right under the finger: the second half of the same tap is no answer.
    await p.mouse.click(...at);
    await question(p).evaluate((card, [x, y]) => { const b = card.querySelector("button")!.getBoundingClientRect(); card.style.transform = `translate(${x - b.left - b.width / 2}px, ${y - b.top - b.height / 2}px)`; }, at);
    await p.mouse.click(...at, { clickCount: 2 });
    await p.waitForTimeout(100);
    await expect(question(p)).toBeVisible();
    expect(f.requests).toEqual([]);
    await p.keyboard.press("Escape");
    // Anywhere else it is one, however quick.
    await p.mouse.click(...at);
    await p.mouse.click(...(await middle(yes)));
    await expect(line(p, JELLY).getByRole("status")).toHaveText("מעביר…");
    await tap(take(line(p, BALL)));
    const there = await middle(yes);
    await p.waitForTimeout(GUARD);
    d.open();
    await expect(line(p, JELLY).getByRole("alert")).toBeVisible();
    await p.mouse.click(...there);
    await expect(line(p, BALL).getByRole("status")).toHaveText(GONE);
    expect(f.requests).toHaveLength(2);
    await done();
  });

  test("one question at a time: a tap beside it closes it, and Escape does", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    await take(line(p, GUN)).click();
    await expect(question(p)).toContainText(show(GUN));
    await take(line(p, SCOOTER)).click();
    await expect(question(p)).toHaveCount(1);
    await expect(question(p)).toContainText(SCOOTER.name);
    await p.keyboard.press("Enter"); // of a scanner: the card has the focus, and none of its buttons
    await expect(question(p)).toHaveCount(1);
    await p.keyboard.press("Escape");
    await expect(question(p)).toHaveCount(0);
    await take(line(p, GUN)).click();
    await p.getByRole("heading", { level: 1 }).click();
    await expect(question(p)).toHaveCount(0);
    expect(f.callsOf("finished_request")).toEqual([]);
    await done();
  });

  test("the next one can be pressed while the first is on its way; to Rivhit they go one after the other", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    const d = door();
    f.slow.rivhit = d.shut;
    await finish(p, line(p, JELLY));
    await finish(p, line(p, GUN));
    await finish(p, line(p, BALL));
    await expect(line(p, JELLY).getByRole("status")).toHaveText("מעביר…");
    for (const x of [GUN, BALL]) await expect(line(p, x).getByRole("status")).toHaveText("ממתין לתורו…");
    expect(f.requests.map((r) => r.status)).toEqual(["in_progress", "pending", "pending"]); // written down at once: a reload loses none
    expect(f.updates).toEqual([]);
    d.open();
    for (const x of [JELLY, GUN, BALL]) await expect(line(p, x).getByRole("status")).toHaveText(GONE);
    expect(f.updates.map((u) => u.product)).toEqual([JELLY.name, GUN.name, BALL.name]);
    expect(f.busiest).toBe(1);
    await done();
  });

  test("and back: into the category it came from, and onto the site", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    const l = line(part(p, "הועברו לאחרונה"), RIFLE);
    await tap(back(l));
    await expect(question(p)).toContainText(`להחזיר את ״${RIFLE.name}״ ל״רובים״ ברווחית ולהציג שוב באתר?`);
    await answer(p);
    await expect(l.getByRole("status")).toHaveText("✓ חזר ל״רובים״ וחזר לאתר.");
    expect(f.updates).toEqual([{ product: RIFLE.name, group: 12 }]);
    expect(sales(f)).toContain(RIFLE.name);
    // Straight from "✓ עבר" as well, and then once more: the button is always the other one.
    const g = line(p, GUN);
    await finish(p, g);
    await expect(g.getByRole("status")).toHaveText(GONE);
    await tap(back(g));
    await expect(question(p)).toContainText(`להחזיר את ״${show(GUN)}״ ל״רובים״`);
    await answer(p);
    await expect(g.getByRole("status")).toHaveText("✓ חזר ל״רובים״ וחזר לאתר.");
    await expect(take(g)).toBeVisible();
    expect(f.the(GUN.id)).toMatchObject({ group_id: 12, category: "רובים", is_active: true });
    await done();
  });

  test("what was hidden on the site by hand comes back in Rivhit only, and that is what it says", async ({ browser, baseURL }) => {
    const f = world();
    Object.assign(f.the(SEA.id), { hidden_manually: true });
    const { p, done } = await open(browser, baseURL, f);
    const l = line(part(p, "הועברו לאחרונה"), SEA);
    await tap(back(l));
    await expect(question(p)).toContainText(`להחזיר את ״${SEA.name}״ ל״כדורים״ ברווחית? באתר הוא יישאר מוסתר.`);
    await answer(p);
    await expect(l.getByRole("status")).toHaveText("✓ חזר ל״כדורים״ ברווחית. באתר הוא עדיין מוסתר.");
    await expect(l.getByRole("link", { name: "הסתרה מהאתר" })).toHaveAttribute("href", /\/admin\/hidden\/$/);
    expect(sales(f)).not.toContain(SEA.name);
    await done();
  });

  test("while it stood there its price went away in Rivhit, or is another one now: nobody buys it at the old one, and it says so", async ({ browser, baseURL }) => {
    const f = world();
    f.priceInRivhit.set(SEA.id, 0).set(RIFLE.id, 99);
    const { p, done } = await open(browser, baseURL, f);
    for (const [x, words] of [[SEA, "✓ חזר ל״כדורים״ ברווחית. לאתר הוא יחזור כשיהיו לו שם ומחיר ברווחית."], [RIFLE, "✓ חזר ל״רובים״ ברווחית. לאתר הוא חוזר תוך 15 דקות."]] as const) {
      const l = line(part(p, "הועברו לאחרונה"), x);
      await tap(back(l));
      await answer(p);
      await expect(l.getByRole("status")).toHaveText(words);
      await expect(take(l)).toBeVisible();
      expect(sales(f)).not.toContain(x.name);
    }
    await done();
  });
});

test.describe("when it does not work", () => {
  test("no network: nothing was changed, and the same button tries again", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    const l = line(p, GUN);
    f.cut.set("finished_request", 1);
    await finish(p, l);
    await expect(l.getByRole("alert")).toHaveText("אין חיבור. שום דבר לא השתנה.");
    expect(f.requests).toEqual([]);
    await tap(help(l, "נסו שוב"));
    await expect(l.getByRole("status")).toHaveText(GONE);
    expect(f.updates).toHaveLength(1);
    await done();
  });

  test("the request was written down and its answer got lost: the second try goes on with the same one", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    const l = line(p, GUN);
    f.lost.set("finished_request", 1);
    await finish(p, l);
    await expect(l.getByRole("alert")).toContainText("אין חיבור.");
    expect(f.requests).toHaveLength(1);
    await tap(help(l, "נסו שוב"));
    await expect(l.getByRole("status")).toHaveText(GONE);
    expect(f.requests).toHaveLength(1);
    expect(f.updates).toHaveLength(1);
    await done();
  });

  test("the line is cut while Rivhit takes it: the server knows what came of it, and nothing is sent again", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    f.lost.set("apply", 1);
    await finish(p, line(p, GUN));
    await expect(line(p, GUN).getByRole("status")).toHaveText(GONE);
    expect(f.callsOf("apply")).toHaveLength(1);
    // And when the server cannot be asked either.
    f.lost.set("apply", 1);
    f.cut.set("read", DEAD);
    await finish(p, line(p, BALL));
    await expect(line(p, BALL).getByRole("status")).toContainText("עוד לא ידוע אם ההעברה נעשתה", LATER);
    await tap(help(line(p, BALL), "בדיקה חוזרת"));
    await expect(line(p, BALL).getByRole("status")).toHaveText(GONE);
    expect(f.updates.map((u) => u.product)).toEqual([GUN.name, BALL.name]);
    expect(f.callsOf("apply")).toHaveLength(2);
    await done();
  });

  test("nobody knows whether Rivhit took it: checking again is safe, it is written once", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    const l = line(p, GUN);
    f.rivhitWill = ["mute"];
    await finish(p, l);
    await expect(l.getByRole("status")).toHaveText("לא ידוע אם רווחית קלטה את ההעברה. הבדיקה החוזרת בטוחה: שום דבר לא נכתב פעמיים.");
    await tap(help(l, "בדיקה חוזרת"));
    await expect(l.getByRole("status")).toHaveText(GONE);
    expect(f.updates).toHaveLength(1);
    expect(f.requests).toHaveLength(1);
    await done();
  });

  test("Rivhit does not answer, and Rivhit says no: both in words, with the button that helps", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    const l = line(p, GUN);
    f.rivhitWill = ["silent", "refuses"];
    await finish(p, l);
    await expect(l.getByRole("alert")).toHaveText("רווחית לא ענתה, ושום דבר עוד לא השתנה.");
    await tap(help(l, "נסו שוב"));
    await expect(l.getByRole("alert")).toHaveText("רווחית לא קיבלה את ההעברה: הפריט חסום לעדכון. שום דבר לא השתנה.");
    expect(f.requests).toHaveLength(1);
    await tap(help(l, "נסו שוב")); // that one is over, so this is a new one
    await expect(l.getByRole("status")).toHaveText(GONE);
    expect(f.requests).toHaveLength(2);
    expect(f.updates).toHaveLength(1);
    await done();
  });

  test("his father was faster in Rivhit: into another category, or into this one", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    f.rivhit.set(GUN.id, 13);
    await finish(p, line(p, GUN));
    await expect(line(p, GUN).getByRole("alert")).toContainText("בינתיים המוצר עבר ברווחית לקטגוריה אחרת, ולכן שום דבר לא השתנה.");
    f.rivhit.set(BALL.id, 999); // the site does not know it yet
    await finish(p, line(p, BALL));
    await expect(line(p, BALL).getByRole("status")).toHaveText(GONE);
    Object.assign(f.the(SCOOTER.id), { group_id: 999, category: "ניגמרים", is_active: false }); // the site knows it, this page does not
    await finish(p, line(p, SCOOTER));
    await expect(line(p, SCOOTER).getByRole("status")).toHaveText("המוצר כבר ב״ניגמרים״ ולא מופיע באתר.");
    await expect(back(line(p, SCOOTER))).toBeVisible();
    expect(f.updates).toEqual([]);
    await done();
  });

  test("somebody is changing its name, he is no manager any more, where it came from is not known", async ({ browser, baseURL }) => {
    const f = world();
    f.renaming(GUN.id);
    f.moves = f.moves.filter((m) => m.product_id !== SEA.id);
    f.products.push({ ...SEA, id: SEA.id.replace(/7$/, "8"), name: "כדור ים בלי היסטוריה" });
    const { p, done } = await open(browser, baseURL, f);
    await finish(p, line(p, GUN));
    await expect(line(p, GUN).getByRole("alert")).toContainText("יש למוצר הזה שינוי אחר שעוד לא הסתיים (שם, ברקוד או מחיר).");
    await expect(line(p, GUN).getByRole("link", { name: "לספירת המלאי" })).toHaveAttribute("href", /\/admin\/inventory\/$/);
    await p.getByRole("searchbox").fill("כדור ים ישן");
    await tap(back(line(p, SEA)));
    await expect(question(p)).toContainText("לקטגוריה הקודמת שלו");
    await answer(p);
    await expect(line(p, SEA).getByRole("alert")).toContainText("לא ידוע מאיזו קטגוריה המוצר בא");
    await tap(help(line(p, SEA), "סגירה"));
    await expect(back(line(p, SEA))).toBeVisible();
    await tap(btn(p, "סגירת החיפוש"));
    f.forbidden = true;
    await finish(p, line(p, BALL));
    await expect(line(p, BALL).getByRole("alert")).toHaveText("רק מנהלים יכולים להעביר מוצרים.");
    expect([f.updates, f.callsOf("apply")]).toEqual([[], []]);
    await done();
  });

  test("in a simulation nothing is moved, and it does not say so", async ({ browser, baseURL }) => {
    const f = world();
    f.live = false;
    const { p, done } = await open(browser, baseURL, f);
    await finish(p, line(p, GUN));
    await expect(line(p, GUN).getByRole("status")).toHaveText("מצב סימולציה: שום דבר לא השתנה ברווחית או באתר.");
    f.lost.set("apply", 1); // the request is "done", and nobody told this phone that it was only a simulation
    await finish(p, line(p, BALL));
    await expect(line(p, BALL).getByRole("status")).toHaveText("מצב סימולציה: שום דבר לא השתנה ברווחית או באתר.");
    expect(sales(f)).toEqual(expect.arrayContaining([GUN.name, BALL.name]));
    await done();
  });

  test("Rivhit has it, and then the request cannot be read for some seconds: moved is moved, both ways, and no simulation", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    f.cut.set("read", DEAD);
    await finish(p, line(p, GUN));
    await expect(line(p, GUN).getByRole("status")).toHaveText(GONE, LATER);
    const l = line(part(p, "הועברו לאחרונה"), RIFLE);
    f.cut.set("read", DEAD);
    await tap(back(l));
    await answer(p);
    await expect(l.getByRole("status")).toHaveText("✓ חזר לקטגוריה הקודמת וחזר לאתר.", LATER);
    expect(f.updates).toEqual([{ product: GUN.name, group: 999 }, { product: RIFLE.name, group: 12 }]);
    await done();
  });

  test("Rivhit has it and the site could not be written: it leaves the site with the next update", async ({ browser, baseURL }) => {
    const f = world();
    f.siteStuck = true;
    const { p, done } = await open(browser, baseURL, f);
    await finish(p, line(p, GUN));
    await expect(line(p, GUN).getByRole("status")).toHaveText("✓ עבר ל״ניגמרים״ ברווחית. מהאתר הוא יורד תוך 15 דקות.");
    await done();
  });
});

test.describe("a page that was closed in the middle", () => {
  test("the unfinished ones stand on top: one goes on by itself, one with a tap, one is given up", async ({ browser, baseURL }) => {
    const f = world();
    f.leftOver(GUN.id, "pending");
    const running = f.leftOver(DOLL.id, "in_progress"), refused = f.leftOver(SOAP.id, "failed", false, "הפריט חסום לעדכון");
    f.leftOver(SEA.id, "unknown", true, "Item.Update: timeout after 20000 ms");
    const { p, done } = await open(browser, baseURL, f);
    const top = part(p, "העברות שלא הסתיימו");
    await expect(top.locator("[data-product]")).toHaveCount(4);
    await expect(top.getByRole("heading")).toHaveText("העברות שלא הסתיימו (4)");
    await expect(part(p, "כנראה נגמרו").locator("[data-product]")).toHaveCount(3); // and nowhere else
    await expect(line(top, GUN).getByRole("status")).toHaveText("ההעברה נרשמה ועוד לא נעשתה.");
    await expect(line(top, SEA).getByRole("status")).toContainText("לא ידוע אם רווחית קלטה את ההחזרה.");
    await expect(line(top, SOAP).getByRole("alert")).toContainText("הפריט חסום לעדכון");
    // The server goes on alone, and the page hears of it.
    await expect(line(top, DOLL).getByRole("status")).toHaveText("מעביר…");
    running.status = "pending";
    await f.apply(running);
    await expect(line(top, DOLL).getByRole("status")).toHaveText(GONE, { timeout: 10_000 });
    await tap(help(line(top, GUN), "להמשיך"));
    await expect(line(top, GUN).getByRole("status")).toHaveText(GONE);
    expect(f.updates).toEqual([DOLL, GUN].map((x) => ({ product: x.name, group: 999 })));
    // One that stops in a list further down stays there. The number is that of the lines he sees on top.
    f.rivhitWill = ["refuses"];
    await finish(p, line(p, JELLY));
    await finish(p, line(p, BALL));
    await expect(line(p, BALL).getByRole("status")).toHaveText(GONE);
    await expect(line(part(p, "הועברו לאחרונה"), BALL)).toBeVisible();
    await expect(line(part(p, "כנראה נגמרו"), JELLY).getByRole("alert")).toBeVisible();
    await expect(top.locator("[data-product]")).toHaveCount(4);
    await expect(top.getByRole("heading")).toHaveText("העברות שלא הסתיימו (2)");
    await expect(part(p, "כנראה נגמרו").getByRole("heading")).toHaveText("כנראה נגמרו (2)");
    // Given up: with a question, because Rivhit may have it.
    await tap(help(line(top, SEA), "סגירה"));
    await expect(question(p)).toContainText("לסגור בלי לבדוק? אם רווחית כבר קלטה את השינוי של ״כדור ים ישן״, האתר יתעדכן לבד תוך 15 דקות.");
    await answer(p);
    await expect(back(line(top, SEA))).toBeVisible();
    await tap(help(line(top, SOAP), "סגירה")); // refused is over: nothing to ask
    await expect(take(line(top, SOAP))).toBeVisible();
    expect(refused.status).toBe("cancelled");
    await expect(top.getByRole("heading")).toHaveText("העברות שלא הסתיימו");
    await expect(top).toContainText("הכול הסתיים.");
    await p.reload(); // he has just come: the one that stopped further down stands on top now, and none of those that are over
    await expect(top.getByRole("heading")).toHaveText("העברות שלא הסתיימו (1)");
    await expect(line(top, JELLY).getByRole("alert")).toContainText("הפריט חסום לעדכון");
    await done();
  });

  test("the unfinished ones do not push the search away when they arrive, nor what he has just scanned", async ({ browser, baseURL }) => {
    const f = world(), d = door();
    f.leftOver(GUN.id, "pending");
    f.leftOver(SOAP.id, "failed", false, "הפריט חסום לעדכון");
    f.leftOver(DOLL.id, "unknown");
    f.late.finished_products = d.shut;
    const { p, done } = await open(browser, baseURL, f, { width: 360 });
    const field = p.getByRole("searchbox"), at = async () => Math.round((await field.boundingBox())!.y);
    await expect(p.getByText("טוען…")).toBeVisible();
    const was = await at();
    d.open();
    await expect(part(p, "העברות שלא הסתיימו").locator("[data-product]")).toHaveCount(3);
    expect(await at()).toBe(was);
    expect(await p.locator("main section").evaluateAll((all) => all.map((e) => e.getAttribute("aria-label")))).toEqual(["העברות שלא הסתיימו", "כנראה נגמרו", "הועברו לאחרונה"]);
    await p.keyboard.type(SCOOTER.sku, { delay: 8 });
    await p.keyboard.press("Enter");
    await expect(take(line(part(p, "תוצאות החיפוש"), SCOOTER))).toBeInViewport({ ratio: 1 });
    expect(await at()).toBe(was);
    await done();
  });

  test("he presses \"update\" while two wait their turn: the browser asks, he stays, and all are moved", async ({ browser, baseURL }) => {
    const { p, f, leaving, done } = await open(browser, baseURL);
    leaving.yes = false;
    const d = door();
    f.slow.rivhit = d.shut;
    for (const x of [JELLY, GUN, BALL]) await finish(p, line(p, x));
    await expect.poll(() => f.requests.length).toBe(3);
    await p.evaluate(() => { location.reload(); });
    await expect.poll(() => leaving.asked).toBe(1);
    d.open();
    for (const x of [JELLY, GUN, BALL]) await expect(line(p, x).getByRole("status")).toHaveText(GONE);
    // Nothing waits any more: nobody asks.
    leaving.yes = true;
    await p.reload();
    await expect(line(part(p, "הועברו לאחרונה"), BALL)).toBeVisible();
    expect(leaving.asked).toBe(1);
    // One alone goes to Rivhit at once, and the server finishes it without the page.
    const e = door();
    f.slow.rivhit = e.shut;
    await finish(p, line(p, SCOOTER));
    await expect.poll(() => f.requests.at(-1)?.status).toBe("in_progress");
    await p.waitForTimeout(300);
    await p.reload();
    expect(leaving.asked).toBe(1);
    e.open();
    await expect.poll(() => f.the(SCOOTER.id).group_id).toBe(999);
    await done();
  });

  test("he loads the page again right after \"yes\", and loses nothing", async ({ browser, baseURL }) => {
    const { p, f, leaving, done } = await open(browser, baseURL);
    const d = door();
    f.slow.rivhit = d.shut;
    await finish(p, line(p, JELLY));
    await finish(p, line(p, GUN));
    await expect.poll(() => f.requests.length).toBe(2);
    await p.reload();
    expect(leaving.asked).toBe(1);
    const top = part(p, "העברות שלא הסתיימו");
    await expect(line(top, JELLY).getByRole("status")).toHaveText("מעביר…");
    d.open();
    await expect(line(top, JELLY).getByRole("status")).toHaveText(GONE, { timeout: 10_000 });
    await tap(help(line(top, GUN), "להמשיך"));
    await expect(line(top, GUN).getByRole("status")).toHaveText(GONE);
    await expect(top).toContainText("הכול הסתיים.");
    expect(f.updates.map((u) => u.product)).toEqual([JELLY.name, GUN.name]);
    await done();
  });

  test("the server's run died: it is taken up again", async ({ browser, baseURL }) => {
    const f = world();
    f.leftOver(GUN.id, "in_progress").dead = true;
    const { p, done } = await open(browser, baseURL, f);
    const l = line(part(p, "העברות שלא הסתיימו"), GUN);
    await tap(help(l, "בדיקה חוזרת"));
    await expect(l.getByRole("status")).toHaveText(GONE);
    await done();
  });

  test("one that can never be finished is closed, and a new one takes its place", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    const l = line(p, GUN);
    f.rivhitWill = ["mute"];
    await finish(p, l);
    f.touched.add(GUN.id); // his father changed its price there meanwhile
    await tap(help(l, "בדיקה חוזרת"));
    await expect(l.getByRole("status")).toHaveText("המוצר השתנה ברווחית באמצע, ולכן ההעברה נעצרה.");
    await tap(help(l, "להתחיל מחדש"));
    await expect(l.getByRole("status")).toHaveText(GONE);
    expect(f.requests.map((r) => r.status)).toEqual(["cancelled", "done"]);
    expect(f.updates).toHaveLength(1);
    await done();
  });

  test("the answer was lost, and his father took it back in Rivhit a minute later: looking again does not send it over his head", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    const l = line(p, GUN);
    f.rivhitWill = ["mute"];
    await finish(p, l);
    await expect(l.getByRole("status")).toContainText("לא ידוע אם רווחית קלטה את ההעברה.");
    f.rivhit.set(GUN.id, GUN.group_id);
    await tap(help(l, "בדיקה חוזרת"));
    await expect(l.getByRole("status")).toHaveText("ההעברה לא מופיעה ברווחית: היא לא הגיעה, או שמישהו ביטל אותה שם. היא לא נשלחה שוב.");
    expect(f.updates).toHaveLength(1);
    expect(sales(f)).toContain(GUN.name);
    await tap(help(l, "נסו שוב")); // he still wants it: a new request, and the second one that somebody asked for
    await expect(l.getByRole("status")).toHaveText(GONE);
    expect(f.requests.map((r) => r.status)).toEqual(["failed", "done"]);
    expect(f.updates).toHaveLength(2);
    await done();
  });

  test("whoever goes from button to button hears for which product each of them is", async ({ browser, baseURL }) => {
    const f = world();
    f.leftOver(DOLL.id, "pending");
    f.leftOver(SOAP.id, "failed", false, "הפריט חסום לעדכון");
    f.leftOver(SCOOTER.id, "unknown");
    const { p, done } = await open(browser, baseURL, f);
    const top = part(p, "העברות שלא הסתיימו");
    await expect(top.locator("[data-product]")).toHaveCount(3);
    const names = await top.getByRole("button").evaluateAll((all) => all.map((b) => `${b.textContent} | ${b.getAttribute("aria-label")}`));
    expect(names.sort()).toEqual([[DOLL, "להמשיך", "ביטול"], [SOAP, "נסו שוב", "סגירה"], [SCOOTER, "בדיקה חוזרת", "סגירה"]]
      .flatMap(([x, ...both]) => (both as string[]).map((b) => `${b} | ${b}: ${(x as FinProduct).name}`)).sort());
    await done();
  });

  test("a request that waits for him is cancelled with a question, and the product is free again", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    const l = line(p, GUN);
    f.rivhitWill = ["silent"];
    await finish(p, l);
    await tap(help(l, "ביטול"));
    await expect(question(p)).toContainText(`לבטל את הבקשה? עוד לא השתנה כלום, ו״${show(GUN)}״ יישאר כמו שהוא.`);
    await answer(p);
    await expect(take(l)).toBeVisible();
    expect(f.requests.map((r) => r.status)).toEqual(["cancelled"]);
    expect(f.updates).toEqual([]);
    await done();
  });
});

test.describe("the search", () => {
  test("by words in any order, by a part of the code; what is not on the site is said beside it", async ({ browser, baseURL }) => {
    const { p, done } = await open(browser, baseURL);
    const field = p.getByRole("searchbox"), found = part(p, "תוצאות החיפוש");
    await field.fill("ברצלונה כדור");
    await expect(found.locator("[data-product]")).toHaveCount(1);
    await expect(line(found, BALL)).toContainText("כדורים · מלאי ברווחית: \u200E-1");
    await field.fill("כדור");
    await expect(found.getByRole("status").first()).toHaveText("נמצאו 4 מוצרים.");
    expect(await found.locator("[data-product]").evaluateAll((all) => all.map((e) => e.getAttribute("data-product")))).toEqual([BALL, JELLY, TENNIS, SEA].sort((a, b) => Number(b.is_active) - Number(a.is_active) || (a.name < b.name ? -1 : 1)).map((x) => x.id));
    await expect(line(found, SEA)).toContainText("כבר ב״ניגמרים״");
    await expect(back(line(found, SEA))).toBeVisible();
    await expect(line(found, TENNIS)).toContainText("לא מוצג באתר");
    await expect(take(line(found, TENNIS))).toBeVisible();
    // Back from there: the line does not say any more that it is in "ניגמרים".
    await tap(back(line(found, SEA)));
    await answer(p);
    await expect(line(found, SEA).getByRole("status")).toHaveText("✓ חזר ל״כדורים״ וחזר לאתר.");
    await expect(line(found, SEA)).not.toContainText("כבר ב״ניגמרים״");
    await field.fill("אין כזה דבר");
    await expect(found.getByRole("status").first()).toHaveText("לא נמצא מוצר עבור ״אין כזה דבר״.");
    await tap(btn(p, "סגירת החיפוש"));
    await expect(field).toHaveValue("");
    await expect(part(p, "כנראה נגמרו")).toBeVisible();
    await done();
  });

  test("a scanner types into the field and presses Enter: every scan takes the place of the one before, also after a tap on a button", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    const field = p.getByRole("searchbox"), found = part(p, "תוצאות החיפוש");
    const scan = async (code: string) => { await p.waitForTimeout(150); await p.keyboard.type(code, { delay: 8 }); await p.keyboard.press("Enter"); };
    await field.focus();
    await scan(DOLL.sku);
    await expect(found.locator("[data-product]")).toHaveCount(1);
    await expect(line(found, DOLL)).toBeVisible();
    await scan(SCOOTER.sku);
    await expect(field).toHaveValue(SCOOTER.sku);
    await expect(line(found, SCOOTER)).toBeVisible();
    await finish(p, line(found, SCOOTER)); // the cursor is not in the field any more
    await expect(line(found, SCOOTER).getByRole("status")).toHaveText(GONE);
    await scan("71234567892"); // UPC-A, and Rivhit has it with two zeros in front
    await expect(line(found, SOAP)).toBeVisible();
    await scan("7290000000017");
    await expect(found.getByRole("status")).toHaveText("לא נמצא מוצר עבור ״7290000000017״.");
    expect(f.updates).toHaveLength(1);
    await done();
  });

  test("a scan while he is far down in the lists: he sees what came of it", async ({ browser, baseURL }) => {
    const many = Array.from({ length: 20 }, (_, i) => fin(20 + i, `מוצר ${i}`, "כדורים", -i));
    for (const [width, height] of [[1366, 600], [390, 780]]) {
      const { p, done } = await open(browser, baseURL, world([...many, ...PRODUCTS]), { width, height });
      await expect(line(p, many[19])).toBeVisible();
      for (const [delay, seen] of [[8, take(line(p, DOLL))], [120, p.getByText("הסריקה לא נקלטה. סרקו שוב.")]] as const) {
        await p.evaluate(() => window.scrollTo(0, 1500));
        await p.keyboard.type(DOLL.sku, { delay });
        await p.keyboard.press("Enter");
        await expect(seen).toBeInViewport({ ratio: 1 });
        const head = await p.locator("header").first().evaluate((e) => e.getBoundingClientRect().bottom);
        await expect.poll(async () => (await seen.boundingBox())!.y).toBeGreaterThan(head);
        await btn(p, "סגירת החיפוש").click();
      }
      await done();
    }
  });

  test("by hand: Enter searches at once. On a phone the keyboard goes, at a desk the next letters take the place of the old ones", async ({ browser, baseURL }) => {
    for (const width of [390, 1280]) {
      const { p, done } = await open(browser, baseURL, world(), { width });
      const field = p.getByRole("searchbox"), found = part(p, "תוצאות החיפוש");
      await field.pressSequentially("בובת", { delay: 90 });
      await field.press("Enter");
      await expect(line(found, DOLL)).toBeVisible();
      if (width < 700) await expect(field).not.toBeFocused();
      else {
        await p.keyboard.type("קורק", { delay: 90 });
        await expect(field).toHaveValue("קורק");
        await expect(line(found, SCOOTER)).toBeVisible();
      }
      await done();
    }
  });

  test("a search that failed says so and is asked again; the slow answer to old words is dropped", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    const field = p.getByRole("searchbox"), found = part(p, "תוצאות החיפוש");
    f.cut.set("search", DEAD);
    await field.fill("בובת");
    await expect(found.getByRole("alert")).toHaveText("החיפוש נכשל. בדקו את החיבור.", LATER);
    await tap(btn(found, "נסו שוב"));
    await expect(line(found, DOLL)).toBeVisible();
    const d = door();
    f.late.search = d.shut;
    await field.fill("כדור");
    await expect.poll(() => f.callsOf("search").length).toBe(2);
    f.late.search = undefined;
    await field.fill("קורקינט");
    await expect(line(found, SCOOTER)).toBeVisible();
    d.open();
    await p.waitForTimeout(300);
    await expect(found.locator("[data-product]")).toHaveCount(1);
    await done();
  });

  test("the camera of the stock count reads a code into the field", async ({ browser, baseURL }) => {
    const { p, done } = await open(browser, baseURL);
    await camera(p, DOLL.sku);
    await btn(p, "סריקת ברקוד במצלמה").click();
    await expect(line(part(p, "תוצאות החיפוש"), DOLL)).toBeVisible();
    await expect(p.getByRole("dialog", { name: "סריקת ברקוד במצלמה" })).toHaveCount(0);
    await expect(p.getByRole("searchbox")).toHaveValue(DOLL.sku);
    await done();
  });

  test("one that was found here and stopped stands on top of the lists as soon as the search is closed", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    const field = p.getByRole("searchbox"), top = part(p, "העברות שלא הסתיימו");
    f.rivhitWill = ["mute"];
    await field.fill("בובת");
    await finish(p, line(p, DOLL));
    await expect(line(p, DOLL).getByRole("status")).toContainText("לא ידוע אם רווחית קלטה את ההעברה.");
    await tap(btn(p, "סגירת החיפוש"));
    await expect(top.getByRole("heading")).toHaveText("העברות שלא הסתיימו (1)");
    // The same when he had gone on before it stopped: what is said over the page sends him here.
    const d = door();
    f.slow.rivhit = d.shut;
    f.rivhitWill = ["mute"];
    await field.fill("בועות");
    await finish(p, line(p, SOAP));
    await field.fill("קורקינט");
    await expect(line(p, SCOOTER)).toBeVisible();
    d.open();
    await expect(p.getByRole("alert").filter({ hasText: "״סט בועות סבון״" })).toContainText("ממשיכים במסך ״מוצרים שנגמרו״.");
    await tap(btn(p, "סגירת החיפוש"));
    await expect(top.getByRole("heading")).toHaveText("העברות שלא הסתיימו (2)");
    for (const x of [DOLL, SOAP]) {
      await tap(help(line(top, x), "בדיקה חוזרת"));
      await expect(line(top, x).getByRole("status")).toHaveText(GONE);
    }
    expect(f.updates).toHaveLength(2);
    await done();
  });

  test("he goes on to the next product before the first is through: what came of it is said over whatever he looks at", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL);
    const field = p.getByRole("searchbox");
    let d = door();
    f.slow.rivhit = d.shut;
    await field.fill("בובת");
    await finish(p, line(p, DOLL));
    await field.fill("קורקינט");
    await expect(line(p, SCOOTER)).toBeVisible();
    d.open();
    await expect(p.getByRole("status").filter({ hasText: "✓ ״בובת בד״ עבר ל״ניגמרים״ וירד מהאתר." })).toBeInViewport();
    // A failure stays until he has read it, also on another screen, and also when the next one went well.
    d = door();
    f.slow.rivhit = d.shut;
    f.rivhitWill = ["refuses"];
    await finish(p, line(p, SCOOTER));
    await field.fill("אקדח");
    await finish(p, line(p, GUN));
    await tap(p.getByRole("link", { name: "ניהול", exact: true }).first());
    await expect(p).toHaveURL(/\/admin\/(\?tab=products)?$/);
    d.open();
    const said = p.getByRole("alert").filter({ hasText: "״קורקינט״: רווחית לא קיבלה את ההעברה: הפריט חסום לעדכון. שום דבר לא השתנה." });
    const good = p.getByRole("status").filter({ hasText: `✓ ״${show(GUN)}״ עבר ל״ניגמרים״ וירד מהאתר.` });
    await expect(good).toBeInViewport();
    await expect(said).toBeInViewport();
    await expect(good).toHaveCount(0, { timeout: 10_000 });
    await expect(said).toBeVisible();
    await btn(said, "סגירת ההודעה").click();
    await expect(said).toHaveCount(0);
    await done();
  });
});

test.describe("on the page of a product", () => {
  const staff = (p: Page) => p.getByRole("group", { name: "להנהלה" });

  test("a manager takes it off there: the page says so and stays, and the catalogue behind it does not have it any more", async ({ browser, baseURL }) => {
    // More of its kind than fit under it: without it in the list others would come up there, under his finger.
    const toys = Array.from({ length: 14 }, (_, i) => fin(20 + i, `${i < 7 ? "אוטו" : "רכבת"} ${i}`, DOLL.category, 5));
    const { p, f, asked, done } = await open(browser, baseURL, world([...toys, ...PRODUCTS]), { url: "catalog/" });
    await p.locator(`[data-pid="${DOLL.id}"] a`).first().click();
    await expect(p.getByRole("heading", { level: 1, name: DOLL.name })).toBeVisible();
    await expect(take(staff(p))).toBeVisible();
    const similar = p.getByRole("region", { name: "מוצרים דומים" }).getByRole("link");
    await expect(similar).toHaveCount(8);
    const kin = await similar.allTextContents(), before = asked.length;
    await finish(p, staff(p));
    await expect(staff(p).getByRole("status")).toHaveText(GONE);
    expect(sales(f)).not.toContain(DOLL.name);
    await expect.poll(() => asked.slice(before).some((u) => (ROCKET ? /rpc\/app_bootstrap/ : /\/products\?.*is_active=eq\.true/).test(u))).toBe(true);
    await p.waitForTimeout(500); // the list was read again
    expect(await similar.allTextContents()).toEqual(kin);
    await expect(p.getByRole("heading", { level: 1, name: DOLL.name })).toBeVisible();
    await expect(p.getByText("המוצר לא נמצא")).toHaveCount(0);
    await p.goBack();
    await expect(p.locator(`[data-pid="${SOAP.id}"]`)).toBeVisible();
    await expect(p.locator(`[data-pid="${DOLL.id}"]`)).toHaveCount(0);
    await done();
  });

  test("by its link too, and back again", async ({ browser, baseURL }) => {
    const { p, f, done } = await open(browser, baseURL, world(), { url: `product/?id=${SOAP.id}`, width: 1280, height: 900 });
    await finish(p, staff(p));
    await expect(staff(p).getByRole("status")).toHaveText(GONE);
    await p.waitForTimeout(700);
    await tap(back(staff(p)));
    await expect(question(p)).toContainText("ל״מוצרי טליה מותגים״");
    await answer(p);
    await expect(staff(p).getByRole("status")).toHaveText("✓ חזר ל״מוצרי טליה מותגים״ וחזר לאתר.");
    expect(f.updates).toEqual([{ product: SOAP.name, group: 999 }, { product: SOAP.name, group: 14 }]);
    expect(sales(f)).toContain(SOAP.name);
    await done();
  });

  test("a customer sees nothing of it and downloads nothing of it", async ({ browser, baseURL }) => {
    const files = async (role: "manager" | "customer") => {
      const { p, asked, done } = await open(browser, baseURL, world(), { role, url: `product/?id=${DOLL.id}` });
      await expect(p.getByRole("heading", { level: 1, name: DOLL.name })).toBeVisible();
      await expect(staff(p)).toHaveCount(role === "manager" ? 1 : 0);
      await p.waitForTimeout(500);
      const got = [...new Set(asked.map((u) => new URL(u).pathname))];
      await done();
      return got;
    };
    const his = await files("customer"), boss = await files("manager");
    const js = (all: string[]) => all.filter((f) => f.endsWith(".js"));
    expect(js(his).filter((f) => !js(boss).includes(f))).toEqual([]);
    expect(js(boss).length).toBeGreaterThan(js(his).length);
    expect(his.filter((f) => /finished|product_edit|inventory/.test(f))).toEqual([]);
  });
});

test.describe("the back button of the phone", () => {
  const HERE = /\/admin\/finished\/$/, DASH = /\/admin\/\?tab=products$/;
  /** From the dashboard, as he comes. */
  const come = async (browser: Browser, baseURL: string | undefined) => {
    const x = await open(browser, baseURL, world(), { url: "admin/?tab=products" });
    await x.p.getByRole("link", { name: "מוצרים שנגמרו ←" }).click();
    await expect(part(x.p, "כנראה נגמרו")).toBeVisible();
    return x;
  };

  test("closes the question and changes nothing; the next one leaves the screen. An answer leaves no step behind", async ({ browser, baseURL }) => {
    const { p, f, done } = await come(browser, baseURL);
    const l = line(p, GUN);
    await take(l).click();
    await expect(question(p)).toBeVisible();
    await p.goBack();
    await expect(question(p)).toHaveCount(0);
    await expect(p).toHaveURL(HERE);
    expect(f.requests).toEqual([]);
    await tap(take(l));
    await answer(p, false);
    await finish(p, l);
    await expect(l.getByRole("status")).toHaveText(GONE);
    await p.goBack();
    await expect(p).toHaveURL(DASH);
    await done();
  });

  test("the question of the next product takes the place of this one and stays, and there is still one step", async ({ browser, baseURL }) => {
    const { p, done } = await come(browser, baseURL);
    for (const x of [GUN, SCOOTER, SCOOTER]) await take(line(p, x)).click(); // the last tap is on the button of the open question itself
    await p.waitForTimeout(400);
    await expect(question(p)).toHaveCount(1);
    await expect(question(p)).toContainText(SCOOTER.name);
    await p.goBack();
    await expect(question(p)).toHaveCount(0);
    await expect(p).toHaveURL(HERE);
    await p.goBack();
    await expect(p).toHaveURL(DASH);
    await done();
  });

  test("a thumb that is quicker than the browser: the next question comes while the step of the last one is still on its way back", async ({ browser, baseURL }) => {
    const { p, done } = await come(browser, baseURL);
    await take(line(p, GUN)).click();
    await expect(question(p)).toBeVisible();
    // As on a phone that is busy: both taps are waiting, and the browser gets to its own work after them.
    await p.evaluate((next) => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      const { back } = window.history;
      window.history.back = function () { back.call(this); document.querySelector<HTMLButtonElement>(`[data-product="${next}"] button`)!.click(); };
    }, SCOOTER.id);
    await p.waitForTimeout(600);
    await expect(question(p)).toContainText(SCOOTER.name);
    await p.goBack();
    await expect(question(p)).toHaveCount(0);
    await expect(p).toHaveURL(HERE);
    await p.goBack();
    await expect(p).toHaveURL(DASH);
    await done();
  });

  test("a tap on a link beside the question closes it, and the next one goes there; nothing jumps", async ({ browser, baseURL }) => {
    const { p, done } = await come(browser, baseURL);
    const away = p.getByRole("link", { name: "ניהול", exact: true }).first();
    // On a phone that is busy the step of the question goes back late, and the next page could be there before that.
    await p.evaluate(() => { const soon = window.setTimeout; window.setTimeout = ((run: () => void, ms?: number) => soon(run, ms || 250)) as typeof window.setTimeout; });
    await take(line(p, JELLY)).click();
    await away.click();
    await expect(question(p)).toHaveCount(0);
    await p.waitForTimeout(400);
    await expect(p).toHaveURL(HERE);
    // He moves the page while he thinks about it: it stays where he has it.
    for (const [close, y] of [[() => p.keyboard.press("Escape"), 260], [() => p.goBack(), 140]] as const) {
      await take(line(p, JELLY)).click();
      await p.evaluate((to) => window.scrollTo(0, to), y);
      await close();
      await expect(question(p)).toHaveCount(0);
      await p.waitForTimeout(400);
      expect(await p.evaluate(() => Math.round(scrollY))).toBe(y);
    }
    await away.click();
    await expect(p).toHaveURL(/\/admin\/(\?tab=products)?$/);
    await p.goBack();
    await expect(p).toHaveURL(HERE);
    await expect(part(p, "כנראה נגמרו")).toBeVisible();
    await p.goBack();
    await expect(p).toHaveURL(DASH);
    await done();
  });

  test("closes the camera, and a code that was read leaves no step behind", async ({ browser, baseURL }) => {
    const { p, done } = await come(browser, baseURL);
    const eye = p.getByRole("dialog", { name: "סריקת ברקוד במצלמה" });
    await camera(p, DOLL.sku, false);
    await btn(p, "סריקת ברקוד במצלמה").click();
    await expect(eye).toContainText("כוונו את הברקוד למסגרת.");
    await p.goBack();
    await expect(eye).toHaveCount(0);
    await expect(p).toHaveURL(HERE);
    await btn(p, "סריקת ברקוד במצלמה").click();
    await expect(eye).toBeVisible();
    await p.evaluate(() => { (window as { look?: boolean }).look = true; });
    await expect(line(part(p, "תוצאות החיפוש"), DOLL)).toBeVisible();
    await p.waitForTimeout(300);
    await expect(p.getByRole("searchbox")).toHaveValue(DOLL.sku);
    await p.goBack();
    await expect(p).toHaveURL(DASH);
    await done();
  });

  test("on the page of a product it closes the question, and then it goes back to the catalogue", async ({ browser, baseURL }) => {
    const { p, done } = await open(browser, baseURL, world(), { url: "catalog/" });
    await p.locator(`[data-pid="${DOLL.id}"] a`).first().click();
    const title = p.getByRole("heading", { level: 1, name: DOLL.name });
    await take(p.getByRole("group", { name: "להנהלה" })).click();
    await expect(question(p)).toBeVisible();
    await p.goBack();
    await expect(question(p)).toHaveCount(0);
    await expect(title).toBeVisible();
    await p.goBack();
    await expect(p).toHaveURL(/\/catalog\/$/);
    await expect(p.locator(`[data-pid="${DOLL.id}"]`)).toBeVisible();
    await done();
  });
});

// ------------------------------------------- the button alone, in somebody else's screen --

const REACT = { react: "react/cjs/react.production.js", "react/jsx-runtime": "react/cjs/react-jsx-runtime.production.js", "react-dom": "react-dom/cjs/react-dom.production.js", "react-dom/client": "react-dom/cjs/react-dom-client.production.js", scheduler: "scheduler/cjs/scheduler.production.js" };
const OURS = ["app/admin/components/FinishedButton.tsx", "app/admin/components/finishedMoves.ts", "app/admin/components/backCloses.ts", "lib/finished.ts", "lib/inventory.ts", "lib/ui.ts"];
/** What stands around them: a manager, and a server that does what it is asked. */
const AROUND = {
  link: "exports.default = (p) => require('react').createElement('a', p);", auth: "exports.useAuth = () => ({ isManager: true });",
  catalogStore: "exports.refreshCatalog = async () => {};", identity: "exports.whenWiped = () => {};", api: "exports.invokeSync = async () => ({ ok: true, data: { status: 'done', mode: 'live' } }); exports.closeItemEdit = async () => ({ ok: true, data: null });",
  supabaseClient: `exports.supabase = { rpc: async (_name, a) => { window.asked.push(a.p_product_id); return { data: 'request', error: null, status: 200 }; }, from: (table) => ({ select: () => ({ eq: (_k, id) => ({ maybeSingle: async () => ({
    data: table === 'products' ? { group_id: 999, is_active: false } : { id, status: 'done', last_error: null, old_group_id: 11, new_group_id: 999, old_category: 'כדורים', new_category: 'ניגמרים' } }) }) }) }) };`,
};
type Card = { id: string; name: string };
declare global { interface Window { asked: string[]; told: string[]; card: (product: Card) => void } }

/** Runs in the page: draws <FinishedButton> on a card whose product changes, as after the next scan. (The same way as in photos.offline.spec.ts.) */
function hostOf(sources: Record<string, string>) {
  const made: Record<string, { exports: Record<string, unknown> }> = {};
  const load = (name: string): Record<string, unknown> => {
    const key = sources[name] ? name : name.split("/").pop()!;
    if (!made[key]) { made[key] = { exports: {} }; new Function("require", "module", "exports", "process", sources[key])(load, made[key], made[key].exports, { env: {} }); }
    return made[key].exports;
  };
  window.asked = []; window.told = [];
  const { createElement } = load("react") as unknown as typeof import("react");
  const root = (load("react-dom/client") as unknown as typeof import("react-dom/client")).createRoot(document.getElementById("root")!);
  const Button = load("FinishedButton").default as React.ComponentType<{ product: Card; onMoved: (back: boolean) => void }>;
  window.card = (product) => root.render(createElement(Button, { product, onMoved: (back) => window.told.push(`${product.name} ${back ? "back" : "gone"}`) }));
}

test.describe("in somebody else's screen", () => {
  test("a card that shows the next product: an open question is gone, and its \"yes\" can move nobody else", async ({ browser }) => {
    const context = await browser.newContext(PHONE), p = await context.newPage(), errors: string[] = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.route("http://card.test/", (r) => r.fulfill({ contentType: "text/html", body: '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><div id="root"></div>' }));
    await p.goto("http://card.test/");
    const { resolve } = createRequire(__filename), libs = join(resolve("react/package.json"), "../..");
    const ours = OURS.map((file) => [file.replace(/^.*\/|\.tsx?$/g, ""), ts.transpileModule(readFileSync(join(__dirname, "..", file), "utf8"), { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText]);
    await p.evaluate(hostOf, { ...Object.fromEntries(Object.entries(REACT).map(([name, file]) => [name, readFileSync(join(libs, file), "utf8")])), ...Object.fromEntries(ours), ...AROUND });
    const card = async (x: FinProduct) => { await p.evaluate((y) => window.card(y), { id: x.id, name: x.name }); await expect(p.getByRole("button", { name: `נגמר: ${show(x)}` })).toBeVisible(); };
    const button = take(p.locator("body"));
    await card(DOLL);
    await button.click();
    await expect(question(p)).toContainText(DOLL.name);
    await card(BALL);
    await expect(question(p)).toHaveCount(0);
    expect(await p.evaluate(() => window.asked)).toEqual([]);
    // One that was moved is told once, and not again when its card comes back.
    await finish(p, p.locator("body"));
    await expect(p.getByRole("status")).toHaveText(GONE);
    await card(DOLL);
    await p.evaluate((y) => window.card(y), { id: BALL.id, name: BALL.name });
    await expect(p.getByRole("status")).toHaveText(GONE);
    expect(await p.evaluate(() => [window.asked, window.told])).toEqual([[BALL.id], [`${BALL.name} gone`]]);
    expect(errors).toEqual([]);
    await context.close();
  });
});

test.describe("on every screen", () => {
  for (const width of [320, 390, 800, 1280]) {
    test(`${width} px: nothing sticks out, and every button is as high as a finger`, async ({ browser, baseURL }) => {
      const f = world();
      f.leftOver(DOLL.id, "unknown");
      const { p, done } = await open(browser, baseURL, f, { width });
      const fits = async (what: string) => {
        expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), what).toBeLessThanOrEqual(0);
        const small = await p.locator("main button, main a, [data-testid=finished-ask] button").evaluateAll((all) => all.filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 43.5).map((e) => e.outerHTML.slice(0, 90)));
        expect(small, what).toEqual([]);
      };
      await expect(part(p, "העברות שלא הסתיימו")).toBeVisible();
      await fits("the lists");
      f.rivhitWill = ["mute", "refuses"];
      await finish(p, line(p, JELLY));
      await finish(p, line(p, GUN));
      await expect(line(p, GUN).getByRole("alert")).toBeVisible();
      await tap(take(line(p, BALL)));
      await expect(question(p)).toBeInViewport({ ratio: 1 });
      await fits("stopped, and a question");
      await p.getByRole("searchbox").fill("כדור");
      await expect(part(p, "תוצאות החיפוש").locator("[data-product]")).toHaveCount(4);
      await fits("the search");
      await p.goto(`product/?id=${DOLL.id}`);
      await expect(p.getByRole("group", { name: "להנהלה" })).toBeVisible();
      await fits("the product");
      await done();
    });
  }
});
