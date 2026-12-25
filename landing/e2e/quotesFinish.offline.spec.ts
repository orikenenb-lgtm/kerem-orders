import { test, expect, type Page } from "@playwright/test";
import { fin, Finished, mockFinished } from "./mockFinished";
import { QuotesState } from "./mockQuotes";
import { btn, DEVICES, keys, layout, line, LIST, lookAgain, marksOf, open, QUOTE, reachable, read, scan, shot, still, t } from "./quotesHarness";

// "The most important thing: when I finish a product it is marked by itself, so that I do not put it in twice. And
// when the order is finished and I did not do some of the products, it tells me." (The owner's son, 25 December.)

const ROBOT = "6928810168960", CAR = "6900260202012", BALL = "6943484452030";
const said = (p: Page) => t(p, "q-scan-msg");
const ask = (p: Page) => t(p, "q-status-ask");
const statusOf = (s: QuotesState) => s.quotes.get(7741)!.pick_status;

for (const device of DEVICES) {
  test.describe(device, () => {
    test("one scan marks the product with all its units; the next one sends it down; scanned again, he hears that it is in", async ({ browser, baseURL }) => {
      const s = new QuotesState();
      const x = await open(browser, baseURL, s, "worker", device);
      const { page } = x;
      await page.goto(QUOTE);
      await expect(t(page, "q-left")).toHaveText("נשארו 5 מוצרים");
      await scan(page, ROBOT);
      await expect(said(page)).toHaveText("✓ 24 מתוך 24 · רובוט מכונית צהוב בקופסה 72 יח");
      await expect(t(page, "q-lines").getByTestId("q-line-1")).toHaveAttribute("data-state", "picked"); // still before his eyes
      await expect(t(page, "q-left")).toHaveText("נשארו 4 מוצרים");
      await scan(page, CAR);
      await expect(t(page, "q-picked").getByTestId("q-line-1")).toBeVisible();
      await expect(t(page, "q-lines").getByTestId("q-line-1")).toHaveCount(0);
      await layout(x, "two products are in");
      await shot(x, "80-one-scan", false);

      await scan(page, ROBOT);
      await expect(said(page)).toHaveText("כבר לוקטו כל ה־24, לא לשים שוב: רובוט מכונית צהוב בקופסה 72 יח");
      await expect(said(page)).toHaveRole("alert");
      await reachable(said(page));
      await expect(line(page, 1)).toBeInViewport();
      await expect(t(page, "q-waiting")).toHaveCount(0);
      expect(marksOf(s)).toEqual([[1, "picked", 24], [4, "picked", 1]]);
      await layout(x, "it is in already");
      await shot(x, "81-already-in", false);
      await x.done();
    });

    test("the order is finished with products that were not done: they are shown, dealt with on the spot, and only then it is finished", async ({ browser, baseURL }) => {
      const s = new QuotesState();
      const x = await open(browser, baseURL, s, "worker", device);
      const { page } = x;
      await page.goto(QUOTE);
      await scan(page, ROBOT);
      await still(page);
      await btn(page, "לסיים את ההזמנה").click();
      await expect(ask(page).getByRole("heading")).toHaveText("רגע, נשארו 4 מוצרים שלא סומנו");
      for (const n of [3, 4, 5, 6]) await expect(t(page, `q-left-${n}`)).toBeVisible();
      await expect(t(page, "q-left-1")).toHaveCount(0);
      expect(statusOf(s)).toBe("picking");
      await layout(x, "what is not in");
      await shot(x, "82-not-done", false);
      await read(page);
      // One is not on the shelf, one was in all the time, and one he goes to fetch: the scanner works here too.
      await t(page, "q-left-3").getByRole("button", { name: "חסר" }).click();
      await t(page, "q-left-6").getByRole("button", { name: "לוקט" }).click();
      await scanAnywhere(page, CAR);
      await expect(ask(page)).toContainText("✓ 1 מתוך 1 · מכונית שלט מרוצים");
      await expect(t(page, "q-left-4")).toHaveAttribute("data-state", "picked");
      await expect(ask(page).getByRole("heading")).toHaveText("רגע, נשאר מוצר אחד שלא סומן");
      // Back to the list: to the one that is left, and to nothing else. (The answer to the scan pushed the rows down: no tap counts just then.)
      await still(page);
      await btn(ask(page), "להמשיך ללקט").click();
      await expect(line(page, 5)).toBeInViewport();
      await expect(t(page, "q-left")).toHaveText("נשאר מוצר אחד");
      await still(page);
      await btn(line(page, 5), "לוקט").click();
      // The last one: the bar says so by itself, wherever he stands.
      const end = btn(page, "✓ הכול סומן. לסיים את ההזמנה");
      await reachable(end);
      await layout(x, "everything is marked");
      await shot(x, "83-all-marked", false);
      await still(page);
      await end.click();
      await expect(ask(page).getByRole("heading")).toHaveText("לא הכול נכנס להזמנה"); // one was missing, and the quote still bills it
      await expect(ask(page)).toContainText("בובת פרוזן מדברת 1/12 קרטון · 3 יח׳");
      await shot(x, "84-short", false);
      await read(page);
      await btn(ask(page), "לסיים את ההזמנה בלי לתקן").click();
      await expect(ask(page)).toHaveCount(0);
      await expect(t(page, "q-finished")).toContainText('✓ סומנה "לוקטה"');
      await expect(t(page, "q-finish")).toHaveCount(0);
      expect(statusOf(s)).toBe("picked");
      expect(marksOf(s)).toEqual([[1, "picked", 24], [3, "missing", 0], [4, "picked", 1], [5, "picked", 12], [6, "picked", 6]]);
      await layout(x, "finished");
      await shot(x, "85-finished", false);
      await still(page);
      await btn(t(page, "q-finished"), "לכל ההצעות").click();
      await expect(t(page, "q-card-7741")).toContainText("לוקטה");
      await x.done();
    });
  });
}

test("everything is in: one press and it is finished, without a question", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await page.goto(QUOTE);
  for (const n of [1, 3, 4, 5, 6]) await btn(line(page, n), "לוקט").tap(); // one after the other, and none is lost
  await btn(page, "✓ הכול סומן. לסיים את ההזמנה").tap();
  await expect(t(page, "q-finished")).toContainText('✓ סומנה "לוקטה"');
  await expect(ask(page)).toHaveCount(0);
  await expect(t(page, "q-waiting")).toHaveCount(0);
  expect(marksOf(s)).toHaveLength(5);
  expect(statusOf(s)).toBe("picked");
  await x.done();
});

test("finished all the same: the screen goes on saying what was left out", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await page.goto(QUOTE);
  for (const n of [1, 3, 4]) await btn(line(page, n), "לוקט").tap();
  await btn(page, "לסיים את ההזמנה").tap();
  await read(page);
  await btn(ask(page), "לסיים את ההזמנה בכל זאת").tap();
  await expect(t(page, "q-finished")).toContainText('סומנה "לוקטה", ו־2 מוצרים לא סומנו');
  await page.reload();
  await expect(t(page, "q-finished")).toContainText("2 מוצרים לא סומנו");
  await expect(t(page, "q-left")).toHaveText("נשארו 2 מוצרים");
  await x.done();
});

test("fewer than in the quote: he writes how many, and a scan does not overrule him", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await page.goto(QUOTE);
  await scan(page, ROBOT);
  await still(page);
  await t(page, "q-qty").fill("8");
  await btn(t(page, "q-panel"), "שמירה").tap();
  await expect(line(page, 1)).toContainText("לוקטו 8 מתוך 24");
  await scan(page, ROBOT);
  await expect(said(page)).toContainText("כבר לוקטו 8 מתוך 24");
  await expect(line(page, 1)).toHaveAttribute("data-state", "partial");
  await expect.poll(() => marksOf(s)).toEqual([[1, "partial", 8]]);
  // At the end it is asked about, and one touch fills it.
  await still(page);
  await btn(page, "לסיים את ההזמנה").tap();
  await read(page);
  await expect(t(page, "q-left-1").getByRole("button")).toHaveText(["לוקטו כל ה־24", "לשנות כמות"]); // no "missing": he would mean the rest, and the 8 would be gone
  // Four more went in: he writes how many there are now, not how many came.
  await btn(t(page, "q-left-1"), "לשנות כמות").tap();
  await expect(ask(page)).toHaveCount(0);
  await expect(line(page, 1).getByTestId("q-qty")).toHaveAttribute("placeholder", "כמה יש בסך הכול");
  await expect(line(page, 1)).toBeInViewport();
  await still(page);
  await line(page, 1).getByTestId("q-qty").fill("12");
  await btn(t(page, "q-panel"), "שמירה").tap();
  await expect.poll(() => marksOf(s)).toEqual([[1, "partial", 12]]);
  await still(page);
  await btn(page, "לסיים את ההזמנה").tap();
  await read(page);
  await btn(t(page, "q-left-1"), "לוקטו כל ה־24").tap();
  await expect.poll(() => marksOf(s)).toEqual([[1, "picked", 24]]);
  await x.done();
});

test("only 8 of 24 were there: he is done with it, it goes down, and the end of the order speaks of it first", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await page.goto(QUOTE);
  await scan(page, ROBOT);
  await still(page);
  await t(page, "q-qty").fill("0");
  await btn(t(page, "q-panel"), "שמירה").tap();
  await expect(t(page, "q-panel").getByRole("alert")).toHaveText('לא נכנס כלום? לוחצים למעלה על "חסר".');
  await t(page, "q-qty").fill("8");
  await btn(t(page, "q-panel"), "שמירה").tap();
  await expect(t(page, "q-progress")).toHaveText("1/5");
  await expect(t(page, "q-left")).toHaveText("נשארו 4 מוצרים");
  await scan(page, CAR);
  await expect(t(page, "q-fewer").getByRole("heading")).toHaveText("נכנס רק חלק (1)");
  await expect(t(page, "q-fewer").getByTestId("q-line-1")).toContainText("לוקטו 8 מתוך 24");
  await layout(x, "a part is in");
  await shot(x, "88-fewer", false);
  // The rest is dealt with in the window. When nothing is open any more, what did not get in stands on top.
  await still(page);
  await btn(page, "לסיים את ההזמנה").tap();
  await read(page);
  for (const n of [3, 5, 6]) await t(page, `q-left-${n}`).getByRole("button", { name: n === 6 ? "חסר" : "לוקט", exact: true }).tap();
  await expect(ask(page).getByRole("heading")).toHaveText("לא הכול נכנס להזמנה");
  expect(await ask(page).getByRole("listitem").evaluateAll((l) => l.map((e) => e.getAttribute("data-testid")))).toEqual(["q-left-6", "q-left-1", "q-left-3", "q-left-5"]);
  await expect(t(page, "q-left-6")).toBeInViewport();
  await shot(x, "89-short-first", false);
  await x.done();
});

test("a button in the window pressed by mistake: pressed again it is taken back, and a double tap takes nothing back", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await page.goto(QUOTE);
  await btn(page, "לסיים את ההזמנה").tap();
  await read(page);
  const it = t(page, "q-left-3"), b = (await btn(it, "לוקט").boundingBox())!, press = () => page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
  await press();
  await page.waitForTimeout(150);
  await press();
  await expect(it).toHaveAttribute("data-state", "picked");
  await page.waitForTimeout(1_100);
  await press();
  await expect(it).toHaveAttribute("data-state", "none");
  await expect.poll(() => s.marks).toEqual([]);
  await expect(ask(page).getByRole("heading")).toHaveText("רגע, נשארו 5 מוצרים שלא סומנו");
  await x.done();
});

test("the back button of the phone closes the window and the question, and not the order", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x, chooser = t(page, "q-chooser");
  await page.goto(LIST);
  await t(page, "q-card-7741").tap();
  await expect(t(page, "q-left")).toHaveText("נשארו 5 מוצרים");
  await page.waitForTimeout(700);
  await btn(page, "לסיים את ההזמנה").tap();
  await expect(ask(page)).toBeVisible();
  await scanAnywhere(page, BALL);
  await expect(chooser).toBeVisible();
  await page.goBack();
  await expect(chooser).toHaveCount(0);
  await expect(ask(page)).toBeVisible();
  await page.goBack();
  await expect(ask(page)).toHaveCount(0);
  await expect(line(page, 1)).toBeVisible();
  // Closed by its own button, nothing of it is left behind: one step back is the list.
  await still(page);
  await btn(page, "לסיים את ההזמנה").tap();
  await read(page);
  await btn(ask(page), "להמשיך ללקט").tap();
  await expect(ask(page)).toHaveCount(0);
  await expect(line(page, 1)).toBeInViewport();
  await page.waitForTimeout(300);
  // And the way to the correction leaves one step, too.
  for (const n of [1, 4, 5, 6]) { await still(page); await btn(line(page, n), "לוקט").tap(); }
  await still(page);
  await btn(line(page, 3), "חסר").tap();
  await still(page);
  await btn(page, "✓ הכול סומן. לסיים את ההזמנה").tap();
  await read(page);
  await btn(ask(page), "לתקן את ההצעה עכשיו").tap();
  await expect(t(page, "q-editor")).toBeVisible();
  expect(statusOf(s)).toBe("picked"); // he said that it is finished, and it is
  await page.goBack();
  await expect(t(page, "q-finished")).toContainText('סומנה "לוקטה"');
  await page.goBack();
  await expect(t(page, "q-card-7741")).toBeVisible();
  await x.done();
});

test("finished while his marks still wait on the phone: they go first, and without a network the order stays open", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x, bar = page.locator(".kt-q-sticky");
  await page.goto(QUOTE);
  await expect(t(page, "q-left")).toHaveText("נשארו 5 מוצרים");
  x.net.offline = true;
  for (const n of [1, 3, 4, 5, 6]) await btn(line(page, n), "לוקט").tap();
  await expect(t(page, "q-waiting")).toContainText("אין חיבור");
  const end = btn(page, "✓ הכול סומן. לסיים את ההזמנה");
  await end.tap();
  await expect(bar.getByRole("alert")).toHaveText("אין חיבור, והסימונים עוד לא נשלחו. ההזמנה לא נסגרה. נסו שוב.");
  await shot(x, "90-not-sent", false);
  // The network is back, and the phone would try again only in some seconds.
  x.net.offline = false;
  await still(page);
  await end.tap();
  await expect(t(page, "q-finished")).toContainText('✓ סומנה "לוקטה"');
  expect(marksOf(s)).toHaveLength(5);
  const kinds = s.events.filter((e) => e.quote_number === 7741).map((e) => (e.kind === "pick_status" ? `to ${e.detail.to}` : e.kind));
  expect(kinds.lastIndexOf("line_marked")).toBeLessThan(kinds.indexOf("to picked"));
  await x.done();
});

test("the field for a part opens where he sees it, also on the last card of the screen", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("admin/quotes/?q=7740");
  await expect(t(page, "q-progress")).toHaveText("0/162");
  const part = btn(line(page, 9), "חלקי");
  await part.evaluate((e) => window.scrollBy(0, e.getBoundingClientRect().bottom - window.innerHeight + 12));
  await still(page);
  const b = (await part.boundingBox())!;
  await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
  await expect(line(page, 9).getByTestId("q-qty")).toBeInViewport({ ratio: 1 });
  await reachable(line(page, 9).getByTestId("q-qty"));
  await x.done();
});

test("plus one, as fast as a thumb can: every tap counts, and the button stays where it was", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await page.goto(QUOTE);
  await btn(line(page, 1), "חלקי").tap();
  await still(page);
  const plus = line(page, 1).getByRole("button", { name: "+1" }), b = (await plus.boundingBox())!;
  for (let i = 0; i < 5; i++) { await page.touchscreen.tap(b.x + b.width / 2, b.y + 6); await page.waitForTimeout(120); }
  await expect(line(page, 1)).toContainText("לוקטו 5 מתוך 24");
  expect((await plus.boundingBox())!.y).toBeCloseTo(b.y, 0);
  await expect.poll(() => marksOf(s)).toEqual([[1, "partial", 5]]);
  await x.done();
});

test("the same product on two lines: one scan is one line, and the second is asked about again", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await page.goto(QUOTE);
  const chooser = t(page, "q-chooser");
  for (const [n, qty] of [[5, 12], [6, 6]]) {
    await scan(page, BALL);
    await still(page);
    await chooser.getByRole("button", { name: new RegExp(`שורה ${n}`) }).tap();
    await expect(said(page)).toHaveText(n === 5 ? "✓ 12 מתוך 12 (יש עוד שורה כזאת, 6 יח׳) · כדור גומי סטיץ' איכותי" : "✓ 6 מתוך 6 · כדור גומי סטיץ' איכותי");
    await expect.poll(() => s.mark(7741, n)).toMatchObject({ state: "picked", picked_qty: qty });
  }
  await scan(page, BALL);
  await expect(said(page)).toContainText("לא לשים שוב");
  await x.done();
});

test("no network in the middle of an order, and the phone is closed: every product that was scanned arrives, whole", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await page.goto(QUOTE);
  await expect(t(page, "q-left")).toHaveText("נשארו 5 מוצרים");
  x.net.offline = true;
  await scan(page, ROBOT);
  await scan(page, CAR);
  await expect(t(page, "q-waiting")).toContainText("2 סימונים ממתינים לשליחה (אין חיבור, ננסה שוב לבד)");
  expect(s.marks).toEqual([]);
  x.net.offline = false;
  await page.reload();
  await expect.poll(() => marksOf(s)).toEqual([[1, "picked", 24], [4, "picked", 1]]);
  await expect(t(page, "q-left")).toHaveText("נשארו 3 מוצרים");
  await expect(t(page, "q-twice")).toHaveCount(0); // sent once, and nobody else was there
  await scan(page, ROBOT);
  await expect(said(page)).toContainText("כבר לוקטו כל ה־24, לא לשים שוב");
  await x.done();
});

test("a colleague wrote 8 of 24 a moment ago: the scan asks which one is right, and the next scan does not answer for him", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await page.goto(QUOTE);
  await expect(t(page, "q-left")).toHaveText("נשארו 5 מוצרים");
  s.rpc("worker2", "quote_mark_line", { p_number: 7741, p_line: 1, p_item_id: 101, p_line_quantity: 24, p_state: "partial", p_picked_qty: 8, p_note: null, p_expected_version: 0 });
  await scan(page, ROBOT);
  await expect(line(page, 1).getByTestId("q-conflict")).toBeVisible();
  await scan(page, ROBOT);
  await expect(said(page)).toHaveText("יש כאן שני סימונים שונים: רובוט מכונית צהוב בקופסה 72 יח. קודם בוחרים מה נכון.");
  await still(page);
  await btn(line(page, 1), /הסימון של משה פרץ נכון/).tap();
  await expect(line(page, 1)).toContainText("לוקטו 8 מתוך 24");
  await expect.poll(() => marksOf(s)).toEqual([[1, "partial", 8]]);
  // Missing for him, in for the colleague: a scan does not make the two marks one.
  x.net.offline = true;
  await still(page);
  await btn(line(page, 4), "חסר").tap();
  s.rpc("worker2", "quote_mark_line", { p_number: 7741, p_line: 4, p_item_id: 103, p_line_quantity: 1, p_state: "picked", p_picked_qty: 1, p_note: null, p_expected_version: 0 });
  x.net.offline = false;
  await lookAgain(page);
  await expect(line(page, 4).getByTestId("q-conflict")).toBeVisible();
  await scan(page, CAR);
  await expect(said(page)).toContainText("יש כאן שני סימונים שונים: מכונית שלט מרוצים.");
  await expect(line(page, 4).getByTestId("q-conflict")).toBeInViewport();
  await x.done();
});

test("the scanner reads the same box twice: nothing is wrong, and nothing is said; a second box is", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await page.goto(QUOTE);
  await scan(page, CAR);
  await scan(page, CAR);
  await page.waitForTimeout(300);
  await expect(said(page)).toHaveText("✓ 1 מתוך 1 · מכונית שלט מרוצים");
  await page.waitForTimeout(2_000);
  await scan(page, CAR);
  await expect(said(page)).toHaveText("כבר לוקט, לא לשים שוב: מכונית שלט מרוצים");
  expect(marksOf(s)).toEqual([[4, "picked", 1]]);
  // Piece by piece every scan is one more, however fast.
  await t(page, "q-one-by-one").tap();
  await scan(page, CAR);
  await expect(said(page)).toHaveText("כבר לוקט, לא לשים שוב: מכונית שלט מרוצים");
  await x.done();
});

test("one product, marked and finished in one go on a slow network: his own first mark is not 'somebody changed it'", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await page.goto("admin/quotes/?q=7739");
  await expect(page.getByText("✓ נבדק מול רווחית")).toBeVisible();
  x.net.delay = 500;
  await btn(line(page, 1), "לוקט").tap();
  await btn(page, "✓ הכול סומן. לסיים את ההזמנה").tap();
  await expect(t(page, "q-finished")).toContainText('✓ סומנה "לוקטה"');
  await expect(page.getByText("מישהו כבר שינה")).toHaveCount(0);
  expect(s.quotes.get(7739)!.pick_status).toBe("picked");
  await x.done();
});

test("piece by piece, for whoever wants it: this phone remembers", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await page.goto(QUOTE);
  await t(page, "q-one-by-one").tap();
  await expect(said(page)).toHaveText("מעכשיו כל סריקה היא יחידה אחת.");
  await scan(page, ROBOT);
  await expect(said(page)).toContainText("1 מתוך 24");
  await page.reload();
  await scan(page, ROBOT);
  await expect(said(page)).toContainText("2 מתוך 24");
  await expect(t(page, "q-one-by-one")).toHaveAttribute("aria-pressed", "true");
  await still(page);
  await t(page, "q-one-by-one").tap();
  await scan(page, CAR);
  await expect.poll(() => marksOf(s)).toEqual([[1, "partial", 2], [4, "picked", 1]]);
  await x.done();
});

test("a mark that was wrong: from the list of what is in it goes back to what is left, and the screen goes with it", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await page.goto(QUOTE);
  await scan(page, ROBOT);
  await scan(page, CAR);
  await expect(t(page, "q-picked").getByTestId("q-line-1")).toBeVisible();
  await still(page);
  await line(page, 1).getByRole("button").tap();
  await still(page);
  await btn(line(page, 1), "ניקוי הסימון").tap();
  await expect(t(page, "q-lines").getByTestId("q-line-1")).toHaveAttribute("data-state", "none");
  await expect(line(page, 1)).toBeInViewport();
  await expect.poll(() => marksOf(s)).toEqual([[4, "picked", 1]]);
  // A mistake among those that are in is corrected there: it does not run away. Closed, it goes to the others of its kind.
  await still(page);
  await scan(page, ROBOT);
  await expect(t(page, "q-picked").getByTestId("q-line-4")).toBeVisible();
  await still(page);
  await line(page, 4).getByRole("button").tap();
  await still(page);
  await btn(line(page, 4), "חסר").tap();
  await expect(t(page, "q-picked").getByTestId("q-line-4")).toHaveAttribute("data-state", "missing");
  await still(page);
  await line(page, 4).getByRole("button").first().tap();
  await expect(t(page, "q-missing").getByTestId("q-line-4")).toBeVisible();
  await x.done();
});

test("no network at the end: it says so in the window, and nothing is called finished", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await page.goto(QUOTE);
  await expect(line(page, 1)).toBeVisible();
  x.net.offline = true;
  await btn(line(page, 1), "לוקט").tap();
  await btn(page, "לסיים את ההזמנה").tap();
  await read(page);
  await btn(ask(page), "לסיים את ההזמנה בכל זאת").tap();
  await expect(ask(page).getByRole("alert")).toContainText("אין");
  await expect(t(page, "q-finished")).toHaveCount(0);
  await shot(x, "86-finish-offline", false);
  x.net.offline = false;
  await btn(ask(page), "לסיים את ההזמנה בכל זאת").tap();
  await expect(t(page, "q-finished")).toBeVisible();
  await expect.poll(() => marksOf(s)).toEqual([[1, "picked", 24]]);
  expect(statusOf(s)).toBe("picked");
  await x.done();
});

test("Escape and the Enter of a scanner press nothing in the window", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker", "desktop");
  const { page } = x;
  await page.goto(QUOTE);
  await btn(page, "לסיים את ההזמנה").click();
  await scanAnywhere(page, "7290000099999");
  await expect(ask(page)).toContainText("הפריט לא בהצעה");
  await expect(ask(page).getByRole("heading")).toHaveText("רגע, נשארו 5 מוצרים שלא סומנו");
  // The same product on two lines: the question lies over the window, and Escape answers only that.
  await scanAnywhere(page, BALL);
  await expect(t(page, "q-chooser")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(t(page, "q-chooser")).toHaveCount(0);
  await expect(ask(page)).toBeVisible();
  await expect(ask(page)).not.toContainText("בחרו שורה");
  await page.keyboard.press("Escape");
  await expect(ask(page)).toHaveCount(0);
  expect(statusOf(s)).toBe("new");
  expect(s.marks).toEqual([]);
  await x.done();
});

test("162 products on a small phone: marked while scrolling, nothing moves before his eyes, and what is left stays on top", async ({ browser, baseURL }) => {
  test.setTimeout(60_000);
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("admin/quotes/?q=7740");
  await expect(t(page, "q-progress")).toHaveText("0/162");
  for (let n = 1; n <= 24; n++) {
    if (n === 5) continue; // a line of text
    // Scrolled by a thumb, and tapped where the button is: Playwright's own tap scrolls the page to its liking.
    await line(page, n).evaluate((e) => window.scrollBy(0, e.getBoundingClientRect().top - 240));
    const next = page.locator(`#q-line-${n + 1}`), top = () => next.evaluate((e) => Math.round(e.getBoundingClientRect().top));
    const at = (await btn(line(page, n), "לוקט").boundingBox())!, before = await top();
    await page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2);
    await expect(line(page, n)).toHaveAttribute("data-state", "picked");
    expect(Math.abs((await top()) - before), `line ${n}`).toBeLessThanOrEqual(1);
  }
  await expect.poll(() => s.marks.length).toBe(23);
  await expect(t(page, "q-left")).toHaveText("נשארו 139 מוצרים");
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(t(page, "q-lines").locator('[data-state="picked"]')).toHaveCount(0);
  await expect(t(page, "q-picked").getByRole("listitem")).toHaveCount(23);
  await layout(x, "360 px, 162 products");
  await page.goto(LIST);
  await expect(t(page, "q-card-7740")).toContainText("סומנו 23");
  await x.done();
});

test("a double tap: the window that comes up under the finger is not answered, and nothing in the list is pressed when it goes", async ({ browser, baseURL }) => {
  test.setTimeout(60_000);
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x, v = page.viewportSize()!;
  await page.goto(QUOTE);
  const end = btn(page, "לסיים את ההזמנה"), twice = async (px: number, py: number) => { await page.touchscreen.tap(px, py); await page.waitForTimeout(150); await page.touchscreen.tap(px, py); };
  // The button stands wherever he stopped scrolling: over "all the same", over "missing" of some product, over its name.
  for (const from of [0.4, 0.5, 0.6, 0.7, 0.8, 0.88, 0.94]) for (const side of [0.25, 0.5]) {
    await end.evaluate((e, y) => window.scrollBy(0, e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2 - y), v.height * from);
    await still(page);
    const at = (await end.boundingBox())!;
    await twice(v.width * side, at.y + at.height / 2);
    await expect(ask(page), `${from}/${side}`).toBeVisible();
    await page.waitForTimeout(700);
    await expect(ask(page), `${from}/${side}`).toBeVisible();
    expect([s.marks.length, statusOf(s)], `${from}/${side}`).toEqual([0, "new"]);
    const back = (await btn(ask(page), "להמשיך ללקט").boundingBox())!;
    await twice(v.width * side, back.y + back.height / 2);
    await expect(ask(page)).toHaveCount(0);
    await page.waitForTimeout(150);
    expect([s.marks.length, statusOf(s)], `${from}/${side}, back`).toEqual([0, "new"]);
    await expect(t(page, "q-panel")).toHaveCount(0);
  }
  await x.done();
});

test("he took 8 of 24, wrote it and went on without saving: it counts as 8, whatever he does next", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x, mark = (n: number) => s.marks.filter((m) => m.line === n).map((m) => [m.state, m.picked_qty]);
  const opened = async (n: number) => { await still(page); if (!(await line(page, n).getByTestId("q-qty").count())) await line(page, n).getByRole("button").first().tap(); await still(page); };
  await page.goto(QUOTE);
  // On to another product.
  await scan(page, ROBOT);
  await still(page);
  await t(page, "q-qty").fill("8");
  await line(page, 4).getByRole("button").first().tap();
  await expect(line(page, 1)).toContainText("לוקטו 8 מתוך 24");
  await expect.poll(() => mark(1)).toEqual([["partial", 8]]);
  // More than there is in the quote: he stays, and is told why.
  await still(page);
  await line(page, 5).getByRole("button").first().tap();
  await t(page, "q-qty").fill("90");
  await line(page, 6).getByRole("button").first().tap();
  await expect(said(page)).toHaveText("בשורה 5 יש כמות שלא נשמרה (90). שמרו או מחקו אותה.");
  await expect(line(page, 5).getByTestId("q-qty")).toHaveValue("90");
  await still(page);
  await btn(page, "לסיים את ההזמנה").tap();
  await expect(ask(page)).toHaveCount(0);
  await expect(line(page, 5).getByTestId("q-qty")).toHaveValue("90");
  // The buttons of the same product: that is what he says now, not the number.
  await still(page);
  await btn(line(page, 5).getByRole("group"), "לוקט").tap();
  await expect(line(page, 5).getByTestId("q-qty")).toHaveValue("");
  // Everything is marked, and the number is still in its field when he finishes.
  await opened(1);
  await btn(line(page, 1).getByRole("group"), "לוקט").tap();
  for (const n of [3, 4, 6]) { await still(page); await btn(line(page, n), "לוקט").tap(); }
  await expect(btn(page, "✓ הכול סומן. לסיים את ההזמנה")).toBeVisible();
  await opened(5);
  await line(page, 5).getByTestId("q-qty").fill("7");
  await btn(page, "✓ הכול סומן. לסיים את ההזמנה").tap();
  await expect(ask(page).getByRole("heading")).toHaveText("לא הכול נכנס להזמנה");
  await expect(t(page, "q-left-5")).toContainText("לוקטו 7 מתוך 12");
  await expect.poll(() => mark(5)).toEqual([["partial", 7]]);
  // And when he leaves the whole screen.
  await read(page);
  await btn(ask(page), "חזרה").tap();
  await opened(5);
  await line(page, 5).getByTestId("q-qty").fill("5");
  await page.getByRole("link", { name: "הצעות מחיר" }).tap();
  await expect(t(page, "q-card-7741")).toBeVisible();
  await expect.poll(() => mark(5)).toEqual([["partial", 5]]);
  await x.done();
});

test("162 products: the one that was scanned stands right under the bar, however far away it was", async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  for (const [w, h, device] of [[360, 640, "phone"], [1280, 900, "desktop"]] as const) {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker", device);
    const { page } = x;
    await page.setViewportSize({ width: w, height: h });
    await page.goto("admin/quotes/?q=7740");
    await expect(t(page, "q-progress")).toHaveText("0/162");
    const codeOf = (n: number) => { const l = s.quotes.get(7740)!.details!.items.find((i) => i.line === n)!; return s.products.find((p) => p.rivhit_id === l.item_id)?.barcode || l.catalog_number; };
    for (const n of [120, 7, 160, 60, 61, 140, 30]) {
      await scan(page, codeOf(n));
      await expect(line(page, n)).toHaveAttribute("data-state", "picked");
      await page.waitForTimeout(700);
      const gap = await page.evaluate((n) => document.getElementById(`q-line-${n}`)!.getBoundingClientRect().top - document.querySelector(".kt-q-sticky")!.getBoundingClientRect().bottom, n);
      expect(gap, `${w}: line ${n}`).toBeGreaterThanOrEqual(0);
      expect(gap, `${w}: line ${n}`).toBeLessThan(60);
    }
    await x.done();
  }
});

test("two workers, one order: whoever puts the same product in second is told at once, also when the network was away", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const a = await open(browser, baseURL, s, "worker"), b = await open(browser, baseURL, s, "worker2");
  for (const x of [a, b]) { await x.page.goto(QUOTE); await expect(line(x.page, 1)).toBeVisible(); await expect(t(x.page, "q-left")).toHaveText("נשארו 5 מוצרים"); }
  const twice = t(b.page, "q-twice");
  await scan(a.page, ROBOT);
  await expect.poll(() => marksOf(s)).toEqual([[1, "picked", 24]]);
  await scan(b.page, ROBOT); // his phone did not ask yet
  await expect(twice).toHaveText(`זה כבר סומן במכשיר אחר. לבדוק שלא נכנס פעמיים:רובוט מכונית צהוב בקופסה 72 יח · 24 יח׳ (${s.marks[0].marked_name})הבנתי`);
  await expect(twice).toHaveRole("alert");
  await expect(said(b.page)).toHaveCount(0); // no green "it is in" over it
  await reachable(btn(twice, "הבנתי"));
  await expect(line(b.page, 1)).toBeInViewport();
  await layout(b, "taken twice");
  await shot(b, "87-twice", false);
  await still(b.page);
  await btn(twice, "הבנתי").tap();
  await expect(twice).toHaveCount(0);
  await expect(t(a.page, "q-twice")).toHaveCount(0);
  // Without a network for a while: told as soon as it is back.
  b.net.offline = true;
  await still(b.page);
  await btn(line(b.page, 4), "לוקט").tap();
  await still(b.page);
  await btn(line(b.page, 6), "לוקט").tap();
  await btn(line(a.page, 4), "לוקט").tap();
  await btn(line(a.page, 6), "לוקט").tap();
  await expect.poll(() => s.marks.length).toBe(3);
  b.net.offline = false;
  await lookAgain(b.page);
  await expect(twice).toContainText("אלה כבר סומנו במכשיר אחר");
  await expect(twice.getByRole("listitem")).toHaveCount(2);
  await a.done();
  await b.done();
});

for (const how of ["a colleague cleared a mark", "two marks differ", "Rivhit has other lines"] as const) {
  test(`the list moves while his finger is on its way (${how}): no other product is marked`, async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    // Six minutes later, for the clock that says when Rivhit is asked again. The finger has its own.
    await page.addInitScript(() => { const now = Date.now.bind(Date); Date.now = () => now() + ((window as unknown as { later?: number }).later ?? 0); });
    await page.goto(QUOTE);
    await expect(page.getByText("✓ נבדק מול רווחית")).toBeVisible();
    if (how === "two marks differ") x.net.offline = true;
    await scan(page, CAR);
    await still(page);
    await scan(page, ROBOT); // the car goes down
    await still(page);
    if (how === "Rivhit has other lines") await t(page, "q-qty").fill("8");
    await line(page, 3).evaluate((e) => window.scrollBy(0, e.getBoundingClientRect().top - 240));
    await still(page);
    const b = (await btn(line(page, 5), "לוקט").boundingBox())!, top = (await line(page, 5).boundingBox())!.y;
    const theirs = (state: string | null, version: number) => s.rpc("worker2", "quote_mark_line", { p_number: 7741, p_line: 4, p_item_id: 103, p_line_quantity: 1, p_state: state, p_picked_qty: state && 0, p_note: null, p_expected_version: version });
    if (how === "a colleague cleared a mark") {
      theirs(null, s.mark(7741, 4)!.version);
      await lookAgain(page);
    } else if (how === "two marks differ") {
      theirs("missing", 0);
      x.net.offline = false;
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
    } else {
      s.editInRivhit(7741, (d) => { d.items = [{ ...d.items[0], item_id: 105, description: "סביבון לחצן אורות וצלילים", catalog_number: "6024070687866", quantity: 10 }, ...d.items].map((i, n) => ({ ...i, line: n + 1 })); });
      s.advance(6 * 60_000);
      await page.evaluate(() => { (window as unknown as { later: number }).later = 6 * 60_000; window.dispatchEvent(new Event("focus")); });
    }
    await page.waitForFunction(([was, other]) => {
      const e = document.getElementById("q-line-5");
      return !!e && (other ? !!e.textContent?.includes("מכונית שלט מרוצים") : Math.abs(e.getBoundingClientRect().top - was) > 8);
    }, [top, how === "Rivhit has other lines" ? 1 : 0] as const, { timeout: 6_000, polling: "raf" });
    await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
    await still(page);
    const marks = s.marks.map((m) => [m.item_id, m.state, m.marked_name]);
    expect(marks.filter(([item]) => item === 103), "the car, that lies under his finger now").toEqual(how === "two marks differ" ? [[103, "missing", "משה פרץ"]] : how === "Rivhit has other lines" ? [[103, "picked", "דנה לוי"]] : []);
    expect(marks.filter(([item]) => item === 105), "what was typed for the product that stood on this line before").toEqual([]);
    expect(s.marks.filter((m) => m.line === 5 && m.item_id === 104)).toEqual([]); // the tap did nothing at all, and the next one counts
    await btn(page.locator("li", { hasText: "כדור גומי" }).first(), "לוקט").tap();
    await expect.poll(() => s.marks.filter((m) => m.item_id === 104).length).toBe(1);
    await x.done();
  });
}

test("the window asks again: what a colleague dealt with since the last look is not left, and it says who did", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await page.goto(QUOTE);
  await expect(t(page, "q-left")).toHaveText("נשארו 5 מוצרים");
  s.rpc("worker2", "quote_mark_line", { p_number: 7741, p_line: 5, p_item_id: 104, p_line_quantity: 12, p_state: "picked", p_picked_qty: 12, p_note: null, p_expected_version: 0 });
  await btn(page, "לסיים את ההזמנה").tap();
  await expect(ask(page).getByRole("heading")).toHaveText("רגע, נשארו 4 מוצרים שלא סומנו");
  await expect(t(page, "q-left-5")).toHaveAttribute("data-state", "picked");
  await expect(t(page, "q-left-5")).toContainText("משה פרץ");
  await expect(t(page, "q-left-1")).not.toContainText("דנה");
  await x.done();
});

test("an empty shelf: a manager moves the product to 'finished' from there, in Rivhit and off the site; a worker is not asked", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const doll = s.products.find((p) => p.rivhit_id === 102)!;
  const f = new Finished([fin(1, doll.name, "הפתעות", 3, { id: doll.id, rivhit_id: 102 })]);
  const x = await open(browser, baseURL, s, "manager");
  const { page } = x;
  await mockFinished(page.context(), f);
  await page.goto(QUOTE);
  await expect(t(page, "q-left")).toHaveText("נשארו 5 מוצרים");
  await btn(line(page, 3), "חסר").tap();
  await expect(line(page, 3)).toContainText("לא יחזור למלאי?");
  await still(page);
  await layout(x, "a manager at an empty shelf");
  await shot(x, "92-gone", false);
  const it = `נגמר: ${doll.name}`, card = page.getByTestId("finished-ask");
  await btn(line(page, 3), it).tap();
  await expect(card).toContainText(doll.name);
  await reachable(card);
  await shot(x, "93-gone-question", false);
  await page.waitForTimeout(450);
  await card.getByRole("button", { name: /^כן/ }).tap();
  await expect(line(page, 3)).toContainText("✓");
  expect(f.updates).toEqual([{ product: doll.name, group: 999 }]);
  await expect(line(page, 3)).toHaveAttribute("data-state", "missing"); // the order is not touched by it
  // The list hears that it is not sold any more. What came of it, and the way back, stay.
  doll.is_active = false;
  await lookAgain(page);
  await expect(btn(line(page, 3), `להחזיר: ${doll.name}`)).toBeVisible();
  await shot(x, "94-gone-done", false);
  // It goes down with the next scan, with its button.
  await still(page);
  await scan(page, ROBOT);
  await expect(t(page, "q-missing").getByTestId("q-line-3")).toBeVisible();
  await layout(x, "it went down");
  await x.done();

  const w = await open(browser, baseURL, new QuotesState(), "worker");
  await w.page.goto(QUOTE);
  await btn(line(w.page, 3), "חסר").tap();
  await expect(line(w.page, 3)).toHaveAttribute("data-state", "missing");
  await w.page.waitForTimeout(500);
  await expect(line(w.page, 3)).not.toContainText("לא יחזור למלאי?");
  await w.done();
});

test("everything is in and there is no network: the bar says so where he pressed, and that it is working on it", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x, bar = page.locator(".kt-q-sticky");
  await page.goto(QUOTE);
  for (const n of [1, 3, 4, 5, 6]) await btn(line(page, n), "לוקט").tap();
  await expect(t(page, "q-waiting")).toHaveCount(0);
  x.net.offline = true;
  await btn(page, "✓ הכול סומן. לסיים את ההזמנה").tap();
  await expect(bar.getByRole("alert")).toContainText("אין חיבור");
  await reachable(bar.getByRole("alert"));
  expect(statusOf(s)).toBe("picking");
  x.net.offline = false;
  x.net.delay = 700;
  await btn(page, "✓ הכול סומן. לסיים את ההזמנה").tap();
  await expect(btn(bar, "שומר…")).toBeDisabled();
  await expect(bar.getByRole("alert")).toHaveCount(0);
  await expect(t(page, "q-finished")).toContainText('✓ סומנה "לוקטה"');
  await x.done();
});

/** With no field in focus, as in a window that lies over the screen. */
async function scanAnywhere(page: Page, code: string) {
  await page.evaluate(() => { if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur(); });
  await keys(page, code);
}
