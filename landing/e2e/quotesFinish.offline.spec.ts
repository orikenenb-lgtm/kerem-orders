import { test, expect, type Page } from "@playwright/test";
import { QuotesState } from "./mockQuotes";
import { btn, DEVICES, keys, layout, line, LIST, marksOf, open, QUOTE, reachable, scan, shot, still, t } from "./quotesHarness";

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
      await expect(said(page)).toHaveText("כבר לוקט, לא לשים שוב: רובוט מכונית צהוב בקופסה 72 יח");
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
      // One is not on the shelf, one was in all the time, and one he goes to fetch: the scanner works here too.
      await t(page, "q-left-3").getByRole("button", { name: "חסר" }).click();
      await t(page, "q-left-6").getByRole("button", { name: "לוקט" }).click();
      await scanAnywhere(page, CAR);
      await expect(ask(page)).toContainText("✓ 1 מתוך 1 · מכונית שלט מרוצים");
      await expect(t(page, "q-left-4")).toHaveAttribute("data-state", "picked");
      await expect(ask(page).getByRole("heading")).toHaveText("רגע, נשאר מוצר אחד שלא סומן");
      // Back to the list: to the one that is left, and to nothing else.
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
      await btn(ask(page), "לסיים את ההזמנה בלי לתקן").click();
      await expect(ask(page)).toHaveCount(0);
      await expect(t(page, "q-finished")).toContainText('✓ סומנה "לוקטה"');
      await expect(t(page, "q-finish")).toHaveCount(0);
      expect(statusOf(s)).toBe("picked");
      expect(marksOf(s)).toEqual([[1, "picked", 24], [3, "missing", 0], [4, "picked", 1], [5, "picked", 12], [6, "picked", 6]]);
      await layout(x, "finished");
      await shot(x, "85-finished", false);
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
  await btn(t(page, "q-left-1"), "לוקטו כל ה־24").tap();
  await expect.poll(() => marksOf(s)).toEqual([[1, "picked", 24]]);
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
    await expect.poll(() => s.mark(7741, n)).toMatchObject({ state: "picked", picked_qty: qty });
  }
  await scan(page, BALL);
  await expect(said(page)).toContainText("כבר לוקט, לא לשים שוב");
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
  // A mistake among those that are in is corrected there: it does not run away.
  await still(page);
  await scan(page, ROBOT);
  await expect(t(page, "q-picked").getByTestId("q-line-4")).toBeVisible();
  await still(page);
  await line(page, 4).getByRole("button").tap();
  await still(page);
  await btn(line(page, 4), "חסר").tap();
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

/** With no field in focus, as in a window that lies over the screen. */
async function scanAnywhere(page: Page, code: string) {
  await page.evaluate(() => { if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur(); });
  await keys(page, code);
}
