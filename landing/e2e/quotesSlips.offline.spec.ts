import { test, expect, type Page } from "@playwright/test";
import { fin, Finished, mockFinished } from "./mockFinished";
import { QuotesState } from "./mockQuotes";
import { btn, keys, line, LIST, marksOf, open, openEditor, qty, QUOTE, read, still, t, toReview } from "./quotesHarness";

// Taps that are quicker than the screen, and answers that come later than the tap. Found by people who tried to break the
// second part of the picking screen on 25 December, on a phone of 360 x 640.

const ROBOT = "6928810168960";
const small = (p: Page) => p.setViewportSize({ width: 360, height: 640 });
const ask = (p: Page) => t(p, "q-status-ask");
const statusOf = (s: QuotesState) => s.quotes.get(7741)!.pick_status;
/** A mark from before, or of somebody else. */
async function mark(s: QuotesState, who: "worker" | "worker2", n: number, state: "picked" | "partial" | "missing", number = 7741, units?: number) {
  if (!s.quotes.get(number)!.details) await s.callEdge("worker", { action: "details", number });
  const i = s.quotes.get(number)!.details!.items.find((q) => q.line === n)!;
  s.rpc(who, "quote_mark_line", {
    p_number: number, p_line: n, p_item_id: i.item_id, p_line_quantity: i.quantity, p_state: state, p_picked_qty: state === "missing" ? 0 : units ?? i.quantity, p_note: null,
    p_expected_version: s.mark(number, n)?.version ?? 0,
  });
}
type Box = { x: number; y: number; width: number; height: number };
/** Again and again on the same place, as fast as a thumb can. */
async function drum(p: Page, b: Box, times: number) {
  for (let i = 0; i < times; i++) { await p.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2); await p.waitForTimeout(140); }
}
/** Something that comes when the test says so. */
function gate() { let free: () => void = () => undefined; return { shut: new Promise<void>((ok) => { free = ok; }), free: () => free() }; }

test("a manager without a network: the screen stays, and the button 'finished' comes as soon as it can be fetched", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const doll = s.products.find((p) => p.rivhit_id === 102)!;
  const x = await open(browser, baseURL, s, "manager");
  const { page } = x;
  let cut = true, refused = 0, came = 0;
  await page.context().route(/\/_next\/static\/chunks\/.*\.js/, async (route) => {
    const r = await route.fetch(), body = await r.text();
    if (!body.includes("finished-ask")) return route.fulfill({ response: r, body });
    if (cut) { refused++; return route.abort("internetdisconnected"); }
    came++;
    return route.fulfill({ response: r, body });
  });
  await page.goto(QUOTE);
  await expect(t(page, "q-left")).toHaveText("נשארו 5 מוצרים");
  await expect.poll(() => refused).toBeGreaterThan(0);
  await btn(line(page, 3), "חסר").tap();
  await expect(line(page, 3)).toHaveAttribute("data-state", "missing");
  await page.waitForTimeout(700);
  await expect(page.locator("[data-line]")).toHaveCount(5);
  await expect(line(page, 3)).not.toContainText("לא יחזור למלאי?");
  cut = false;
  await btn(line(page, 5), "חסר").tap();
  await expect(btn(line(page, 3), `נגמר: ${doll.name}`)).toBeVisible();
  await expect(line(page, 5)).toContainText("לא יחזור למלאי?");
  // Fetched when the order was opened: at the shelf it is there without a network too.
  came = 0;
  await page.reload();
  await expect.poll(() => came).toBe(1);
  cut = x.net.offline = true;
  await page.context().setOffline(true);
  await btn(line(page, 1), "חסר").tap();
  await expect(line(page, 1)).toContainText("לא יחזור למלאי?");
  await x.done();
});

test("plus one at a product that was missing: it stays under his finger, and no other product is touched", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  for (const n of [2, 3, 6, 8, 9, 11, 12, 14]) await mark(s, "worker", n, "missing", 7740);
  for (let n = 16; n < 40; n++) if (s.quotes.get(7740)!.details!.items.some((i) => i.line === n && i.quantity > 8)) await mark(s, "worker", n, "picked", 7740);
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await small(page);
  await page.goto("admin/quotes/?q=7740");
  const l = line(page, 3), plus = l.getByRole("button", { name: "+1" });
  await l.getByRole("button").first().tap();
  await still(page);
  await plus.scrollIntoViewIfNeeded();
  await still(page);
  const b = (await plus.boundingBox())!;
  await drum(page, b, 10);
  await expect(l).toContainText("לוקטו 10 מתוך 24");
  expect((await plus.boundingBox())!.y).toBeCloseTo(b.y, 0);
  const rest = () => s.marks.filter((m) => m.quote_number === 7740 && m.state !== "missing" && m.line < 16).map((m) => [m.line, m.state, m.picked_qty]);
  await expect.poll(rest).toEqual([[3, "partial", 10]]);
  // He closes it, and it goes to the others of its kind.
  await still(page);
  await l.getByRole("button").first().tap();
  await expect(t(page, "q-fewer").getByTestId("q-line-3")).toHaveAttribute("data-slim", "");
  await expect(t(page, "q-missing").getByRole("listitem")).toHaveCount(7);
  // The same with one that was picked, and the number is written.
  await still(page);
  const last = t(page, "q-picked").getByRole("listitem").last(), id = (await last.getAttribute("data-testid"))!, card = t(page, id);
  await last.getByRole("button").first().tap();
  await still(page);
  const top = (await card.boundingBox())!.y;
  await card.getByTestId("q-qty").fill("5");
  await btn(card, "שמירה").tap();
  await expect(card).toContainText("לוקטו 5 מתוך");
  await still(page);
  expect((await card.boundingBox())!.y).toBeCloseTo(top, 0);
  await x.done();
});

test("plus one at the last product of the order: it does not slide away with the first tap", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  for (const n of [3, 4, 5, 6]) await mark(s, "worker", n, "picked");
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await small(page);
  await page.goto(QUOTE);
  await expect(t(page, "q-left")).toHaveText("נשאר מוצר אחד");
  await btn(line(page, 1), "חלקי").tap();
  const plus = line(page, 1).getByRole("button", { name: "+1" });
  await plus.scrollIntoViewIfNeeded();
  await page.waitForTimeout(900);
  const b = (await plus.boundingBox())!;
  await drum(page, b, 8);
  await expect(line(page, 1)).toContainText("לוקטו 8 מתוך 24");
  expect((await plus.boundingBox())!.y).toBeCloseTo(b.y, 0);
  await expect(t(page, "q-left")).toHaveText("הכול סומן");
  await expect.poll(() => marksOf(s)[0]).toEqual([1, "partial", 8]);
  await x.done();
});

test("the back button closes the camera, and leaves neither the order nor the correction", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x, camera = page.getByRole("dialog", { name: "סריקת ברקוד במצלמה" });
  await page.addInitScript(() => Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: () => new Promise(() => undefined) } }));
  await page.goto(LIST);
  await t(page, "q-card-7741").tap();
  await expect(t(page, "q-left")).toHaveText("נשארו 5 מוצרים");
  await still(page);
  await btn(page, "סריקה במצלמה").tap();
  await expect(camera).toBeVisible();
  await page.goBack();
  await expect(camera).toHaveCount(0);
  await expect(line(page, 1)).toBeVisible();
  // A scan closes it too, and takes its step along.
  await still(page);
  await btn(page, "סריקה במצלמה").tap();
  await expect(camera).toBeVisible();
  await keys(page, ROBOT);
  await expect(camera).toHaveCount(0);
  await expect(line(page, 1)).toHaveAttribute("data-state", "picked");
  await still(page);
  await t(page, "q-edit").tap();
  await expect(t(page, "q-editor")).toBeVisible();
  await still(page);
  await btn(page, "סריקה במצלמה").tap();
  await expect(camera).toBeVisible();
  await page.goBack();
  await expect(camera).toHaveCount(0);
  await expect(t(page, "q-editor")).toBeVisible();
  await page.goBack();
  await expect(line(page, 1)).toBeVisible();
  await page.goBack();
  await expect(t(page, "q-card-7741")).toBeVisible();
  await x.done();
});

for (const what of ["a colleague's other mark", "another quantity in Rivhit"] as const) {
  test(`the answer to his last marks brings ${what}: he sees it, and only then the order is finished`, async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await small(page);
    await page.goto(QUOTE);
    await expect(t(page, "q-left")).toHaveText("נשארו 5 מוצרים");
    x.net.offline = true;
    for (const n of [1, 3, 4, 5, 6]) { await btn(line(page, n), "לוקט").tap(); await page.waitForTimeout(120); }
    if (what === "a colleague's other mark") await mark(s, "worker2", 5, "missing");
    else {
      const d = s.rivhit.docs.get(7741)!, i = d.items.find((q) => q.line === 5)!;
      Object.assign(i, { quantity: 30, total_line: 180 });
      d.document_total = d.items.reduce((a, q) => a + q.total_line, 0);
      s.advance(61_000);
      await s.cron("sync_list");
      await s.callEdge("worker", { action: "details", number: 7741 });
    }
    await still(page);
    x.net.offline = false;
    await btn(page, "✓ הכול סומן. לסיים את ההזמנה").tap();
    await expect(ask(page).getByRole("heading")).toHaveText("רגע, נשאר מוצר אחד שלא סומן");
    expect(statusOf(s)).toBe("picking");
    await read(page);
    if (what === "a colleague's other mark") {
      await btn(t(page, "q-left-5"), "יש כאן שני סימונים שונים. לבחור מה נכון").tap();
      await still(page);
      await btn(line(page, 5), "הסימון שלי נכון").tap();
    } else {
      await btn(t(page, "q-left-5"), "לוקט").tap();
      await expect.poll(() => s.mark(7741, 5)).toMatchObject({ state: "picked", picked_qty: 30 });
      await page.waitForTimeout(750);
      await btn(ask(page), "חזרה").tap();
    }
    await still(page);
    await btn(page, "✓ הכול סומן. לסיים את ההזמנה").tap();
    await expect(t(page, "q-finished")).toContainText('✓ סומנה "לוקטה"');
    expect(statusOf(s)).toBe("picked");
    await x.done();
  });
}

test("back to the picking while it is being saved: the order stays open", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await small(page);
  await page.goto(QUOTE);
  await expect(t(page, "q-left")).toHaveText("נשארו 5 מוצרים");
  for (const how of ["button", "phone"] as const) {
    const g = gate();
    x.net.late.quote_mark_line = g.shut;
    await btn(line(page, how === "button" ? 1 : 3), "לוקט").tap(); // it hangs
    await still(page);
    await btn(page, "לסיים את ההזמנה").tap();
    await read(page);
    await btn(ask(page), "לסיים את ההזמנה בכל זאת").tap();
    await expect(btn(ask(page), "שומר…")).toBeDisabled();
    if (how === "button") await btn(ask(page), "להמשיך ללקט").tap(); else await page.goBack();
    await expect(ask(page)).toHaveCount(0);
    delete x.net.late.quote_mark_line;
    g.free();
    await expect(t(page, "q-waiting")).toHaveCount(0);
    await page.waitForTimeout(400);
    expect(statusOf(s)).toBe("picking");
    await expect(btn(page, "לסיים את ההזמנה")).toBeEnabled();
  }
  // And when he means it, it is finished.
  await btn(page, "לסיים את ההזמנה").tap();
  await read(page);
  await btn(ask(page), "לסיים את ההזמנה בכל זאת").tap();
  await expect(ask(page)).toHaveCount(0);
  expect(statusOf(s)).toBe("picked");
  await x.done();
});

test("'all 24 are in' pressed by mistake: pressed again it is 8 as before; and what a colleague put in stays", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  await mark(s, "worker", 1, "partial", 7741, 8);
  const x = await open(browser, baseURL, s, "worker");
  const { page } = x;
  await small(page);
  await page.goto(QUOTE);
  await expect(t(page, "q-left")).toHaveText("נשארו 4 מוצרים");
  await btn(page, "לסיים את ההזמנה").tap();
  await read(page);
  const part = t(page, "q-left-1"), other = t(page, "q-left-3");
  await btn(part, "לוקטו כל ה־24").tap();
  await expect.poll(() => marksOf(s)).toEqual([[1, "picked", 24]]);
  await page.waitForTimeout(1_050);
  await btn(part, "לוקט").tap();
  await expect(part).toContainText("לוקטו 8 מתוך 24");
  await expect.poll(() => marksOf(s)).toEqual([[1, "partial", 8]]);
  await mark(s, "worker2", 3, "picked");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(other).toHaveAttribute("data-state", "picked");
  await page.waitForTimeout(1_050);
  await btn(other, "לוקט").tap();
  await page.waitForTimeout(500);
  await expect(other).toHaveAttribute("data-state", "picked");
  expect(marksOf(s)).toEqual([[1, "partial", 8], [3, "picked", 3]]);
  await x.done();
});

test("moved to 'finished' from the shelf: what came of it, and the way back, go down with the row", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const doll = s.products.find((p) => p.rivhit_id === 102)!;
  const x = await open(browser, baseURL, s, "manager");
  const { page } = x;
  await mockFinished(page.context(), new Finished([fin(1, doll.name, "הפתעות", 3, { id: doll.id, rivhit_id: 102 })]));
  await page.goto(QUOTE);
  await btn(line(page, 3), "חסר").tap();
  await still(page);
  await btn(line(page, 3), `נגמר: ${doll.name}`).tap();
  await page.waitForTimeout(450);
  await page.getByTestId("finished-ask").getByRole("button", { name: /^כן/ }).tap();
  await expect(line(page, 3)).toContainText("✓ עבר ל״ניגמרים״ וירד מהאתר.");
  const down = t(page, "q-missing").getByTestId("q-line-3");
  for (const sold of [true, false]) { // before the list knows it, and after
    doll.is_active = sold;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    if (sold) { await still(page); await t(page, "inv-scan-input").focus(); await keys(page, ROBOT); }
    await expect(down).toHaveAttribute("data-slim", "");
    await page.waitForTimeout(400);
    await expect(down).toContainText("✓ עבר ל״ניגמרים״ וירד מהאתר.");
    await expect(down).not.toContainText("לא יחזור למלאי?");
    await expect(btn(down, `להחזיר: ${doll.name}`)).toBeVisible();
  }
  await x.done();
});

test.describe("what is really in the box", () => {
  async function editing(browser: Parameters<typeof open>[0], baseURL: string | undefined, rows: readonly number[]) {
    const s = new QuotesState();
    s.settings.approval_required = false;
    s.settings.writes_enabled = true;
    for (const n of rows) await mark(s, "worker", n, "picked");
    const x = await open(browser, baseURL, s, "worker");
    await small(x.page);
    await openEditor(x.page);
    return { ...x, s };
  }

  for (const below of [100, 130]) {
    test(`a double tap on the answer sends nothing (${below} px of the page still below)`, async ({ browser, baseURL }) => {
      const { page, s, done } = await editing(browser, baseURL, [1]);
      await qty(page, 1).fill("2");
      await toReview(page);
      await still(page);
      await page.evaluate((px) => window.scrollTo(0, document.documentElement.scrollHeight - innerHeight - px), below);
      await still(page);
      const b = (await btn(t(page, "q-taken"), "רק מה שכתוב כאן").boundingBox())!;
      await drum(page, b, 2);
      await expect(t(page, "q-taken")).toHaveCount(0);
      await page.waitForTimeout(700);
      await expect(t(page, "q-review")).toBeVisible();
      expect(s.last().status).toBe("draft");
      await t(page, "q-submit").tap();
      await expect(t(page, "q-done")).toBeVisible();
      await done();
    });
  }

  test("the same product on two lines counts together: he is asked only when more is marked than is written", async ({ browser, baseURL }) => {
    test.slow();
    const { page, s, done } = await editing(browser, baseURL, [1, 5, 6]); // 24 robots; 12 and 6 of the same ball
    await qty(page, 5).fill("18");
    await t(page, "q-e-6").getByRole("button", { name: /^הסרת / }).tap();
    await toReview(page);
    await expect(t(page, "q-submit")).toBeEnabled();
    await expect(t(page, "q-taken")).toHaveCount(0);
    await still(page);
    await t(page, "q-back-to-edit").tap();
    // 10 and 8 are 18 as well.
    await still(page);
    await t(page, "q-e-6").getByRole("button", { name: /^להחזיר את השורה/ }).tap();
    await qty(page, 5).fill("10");
    await qty(page, 6).fill("8");
    await toReview(page);
    await expect(t(page, "q-submit")).toBeEnabled();
    await expect(t(page, "q-taken")).toHaveCount(0);
    await still(page);
    await t(page, "q-back-to-edit").tap();
    // 15 on one line: 3 too many. After the honest answer 15 stay marked, and not the 12 of that line.
    await still(page);
    await qty(page, 5).fill("15");
    await t(page, "q-e-6").getByRole("button", { name: /^הסרת / }).tap();
    await toReview(page);
    await expect(t(page, "q-taken").getByRole("listitem")).toHaveText([/: סומנו 18, כאן 15$/]);
    await expect(t(page, "q-submit")).toBeDisabled();
    await still(page);
    await btn(t(page, "q-taken"), "רק מה שכתוב כאן").tap();
    await expect(t(page, "q-submit")).toBeEnabled();
    await expect.poll(() => marksOf(s)).toEqual([[1, "picked", 24], [5, "picked", 12], [6, "partial", 3]]);
    await done();
  });

  test("removed and scanned in again as a new line: the 24 are in the box as they were", async ({ browser, baseURL }) => {
    const { page, s, done } = await editing(browser, baseURL, [1]);
    await t(page, "q-e-1").getByRole("button", { name: /^הסרת / }).tap();
    await still(page);
    await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
    await keys(page, ROBOT);
    await expect(btn(page, "להוסיף שורה חדשה")).toBeVisible();
    await still(page);
    await btn(page, "להוסיף שורה חדשה").tap();
    await still(page);
    await t(page, "q-e-added-101").getByTestId("q-e-qty").fill("24");
    await toReview(page);
    await expect(t(page, "q-submit")).toBeEnabled();
    await expect(t(page, "q-taken")).toHaveCount(0);
    expect(marksOf(s)).toEqual([[1, "picked", 24]]);
    await done();
  });
});
