import { test, expect, type Browser, type Locator } from "@playwright/test";
import { PEOPLE, PRODUCTS, QuotesState } from "./mockQuotes";
import { btn, EDIT, itemUrl, keys, layout, line, LIST, lookAgain, marksOf, newDocs, open, openEditor, prepared, qty, QUOTE, reachable, read, scan, shot, still, submit, syncList, t, toReview, writeNote, type Session } from "./quotesHarness";

// Situations of real work in which a mark, a change or a warning was once lost,
// or a customer could end with two live quotes. Same offline world as
// quotes.offline.spec.ts: the real screens, the real edge function, a fake Rivhit.

/** Two taps on the same spot of the screen, as an impatient thumb does it. */
async function twice(x: Session, where: Locator, gap = 150) {
  await where.evaluate((e) => e.scrollIntoView({ block: "center" })); // not under the header or the bar
  await still(x.page);
  const b = (await where.boundingBox())!;
  const at = [b.x + b.width / 2, b.y + b.height / 2] as const;
  const tap = () => (x.device === "phone" ? x.page.touchscreen.tap(...at) : x.page.mouse.click(...at));
  await tap();
  await x.page.waitForTimeout(gap);
  await tap();
  await still(x.page);
}
/** Approved and sent. The new quote is there, and the old one would not cancel. */
async function twoOpen(s: QuotesState): Promise<string> {
  s.settings.writes_enabled = true;
  s.rivhit.faults = { "Document.Cancel": "ignore" };
  const id = await prepared(s);
  s.rpc("approver", "quote_approve", { p_id: id, p_expected_version: 2 });
  await s.cron();
  expect(s.last()).toMatchObject({ status: "created", new_number: 7750 });
  await syncList(s);
  return id;
}

test.describe("two open quotes of one customer", () => {
  for (const device of ["phone", "desktop"] as const) {
    test(`${device}: both are marked red everywhere, the new one is neither picked nor corrected, and it opens by itself when it is over`, async ({ browser, baseURL }) => {
      const s = new QuotesState();
      const id = await twoOpen(s);
      const w = await open(browser, baseURL, s, "worker", device);
      const { page } = w;
      await page.goto(LIST);
      for (const n of [7741, 7750]) await expect(t(page, `q-card-${n}`).getByTestId("q-card-pair")).toContainText("שתי הצעות פתוחות לאותו לקוח: 7741 ו-7750");
      await layout(w, "list with two open quotes");
      await shot(w, "60-two-open-list", false);

      await t(page, "q-card-7750").click();
      await expect(t(page, "q-pair")).toContainText("לא ללקט ולא לספק את 7750");
      await expect(line(page, 1)).toBeVisible();
      for (const what of [t(page, "q-edit"), btn(page, "לוקט"), page.getByLabel("מצב ההצעה")]) await expect(what).toHaveCount(0);
      await expect(t(page, "inv-scan-input")).toBeHidden();
      await keys(page, "6928810168960");
      await expect(t(page, "q-scan-msg")).toContainText("הסריקה לא נספרה");
      await layout(w, "the new one of two");
      await shot(w, "61-two-open-new", false);
      await page.goto("admin/quotes/?q=7750&view=edit");
      await expect(t(page, "q-stop")).toContainText("שתי הצעות פתוחות");
      await expect(t(page, "q-editor")).toHaveCount(0);
      // Whatever a phone sends, the database refuses.
      const q = s.quotes.get(7750)!;
      expect(() => s.rpc("worker", "quote_mark_line", { p_number: 7750, p_line: 1, p_item_id: 101, p_line_quantity: 20, p_state: "picked", p_picked_qty: 20, p_note: null, p_expected_version: 0 })).toThrow("QUOTE_UNFINISHED:7741");
      expect(() => s.rpc("worker", "quote_save_correction", {
        p_id: "40000000-0000-4000-8000-000000000001", p_kind: "correction", p_source_number: 7750, p_customer_id: null, p_comments: null, p_reason: null, p_base_hash: q.details_hash, p_expected_version: 0,
        p_lines: q.details!.items.map((i) => ({ src_line: i.line, item_id: i.item_id, quantity: i.line === 1 ? 5 : i.quantity, price_nis: null })),
      })).toThrow("QUOTE_UNFINISHED:7741");

      await page.goto(QUOTE);
      await expect(t(page, "q-pair")).toContainText("לא לספק את שתיהן");
      await btn(page.getByLabel("מצב ההצעה"), "נמסרה").click();
      await expect(t(page, "q-status-ask")).toContainText("שתי הצעות פתוחות לאותו לקוח");

      const m = await open(browser, baseURL, s, "manager", device);
      await m.page.goto("admin/");
      await expect(t(m.page, "admin-quotes-waiting")).toContainText("ללקוח אחד יש שתי הצעות פתוחות");
      await shot(m, "62-admin-home", false);
      await t(m.page, "admin-quotes-waiting").click();
      await expect(m.page).toHaveURL(/admin\/quotes\/\?view=approvals/);
      await m.page.goto(LIST);
      await expect(t(m.page, "q-approvals-badge")).toHaveText("1");
      await expect(t(m.page, "q-approvals-badge")).toHaveAttribute("data-urgent", "true");
      await expect(t(m.page, "q-two-open-first")).toContainText("7741 ו-7750");
      await layout(m, "list of a manager");
      await shot(m, "63-two-open-manager", false);
      await btn(t(m.page, "q-two-open-first"), "לטיפול").click();
      await expect(m.page).toHaveURL(new RegExp(id));
      await expect(t(m.page, "q-two-open")).toBeVisible();

      // Rivhit cancels the old one after all: the new quote is an ordinary one.
      s.rivhit.faults = {};
      s.advance(130_000);
      await s.cron();
      expect(s.last().status).toBe("done");
      await page.goto("admin/quotes/?q=7750");
      await expect(btn(line(page, 1), "לוקט")).toBeVisible();
      await expect(t(page, "q-pair")).toHaveCount(0);
      await expect(t(page, "q-edit")).toBeVisible();
      await w.done();
      await m.done();
    });
  }

  test("the old one was cancelled, and someone changed the new one before we were done: a manager is told, nothing is called finished", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.settings.writes_enabled = true;
    s.rivhit.faults = { "Document.Cancel": "late" };
    const id = await prepared(s);
    s.rpc("approver", "quote_approve", { p_id: id, p_expected_version: 2 });
    await s.cron();
    s.editInRivhit(7750, (d) => { d.items[0].quantity = 2; });
    s.advance(130_000); // the cancel has arrived
    await s.cron();
    expect(s.last()).toMatchObject({ status: "needs_attention", last_error: "NEW_CHANGED" });
    const x = await open(browser, baseURL, s, "approver");
    await x.page.goto(itemUrl(id));
    await expect(t(x.page, "q-last-error")).toContainText("ההצעה הישנה כבר בוטלה, אבל ההצעה החדשה ברווחית לא זהה למה שאושר");
    await t(x.page, "q-last-error").getByText("מה שונה").click();
    await expect(t(x.page, "q-last-error")).toContainText("שורה 1, כמות: אושר 20, ברווחית 2");
    await expect(t(x.page, "q-two-open")).toHaveCount(0); // only one is open
    await layout(x, "the new quote changed");
    await shot(x, "64-new-changed");
    await x.done();
  });

  test("the office changed the old quote in the last moment: it is finished, and what was lost is said", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.settings.writes_enabled = true;
    s.rivhit.faults = { "Document.Cancel": "late" };
    const id = await prepared(s);
    s.rpc("approver", "quote_approve", { p_id: id, p_expected_version: 2 });
    await s.cron();
    s.editInRivhit(7741, (d) => { d.items[4].quantity = 40; });
    s.advance(130_000);
    await s.cron();
    expect(s.last().status).toBe("done");
    const x = await open(browser, baseURL, s, "approver");
    await x.page.goto("admin/quotes/?view=approvals");
    const alert = x.page.locator('[data-testid^="q-alert-"]');
    await expect(alert).toContainText("הצעה 7741 שונתה ברווחית אחרי שהתיקון הוכן ולפני שבוטלה");
    await alert.getByText("מה שונה").click();
    await expect(alert).toContainText("שורה 5, כמות: היה 12, ברווחית 40");
    await layout(x, "late change");
    await shot(x, "65-late-change");
    // The button shows the old quote itself, not the one that replaced it.
    await btn(alert, "להצעה 7741").click();
    await expect(line(x.page, 5)).toContainText("40");
    await expect(x.page).toHaveURL(/q=7741&old=1/);
    await x.done();
  });

  test("Rivhit says it made the quote and we cannot find it: only a person who searched may close it", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.settings.writes_enabled = true;
    s.rivhit.faults = { "Document.New": "lost_after" };
    s.rivhit.corrupt = (d) => { d.order = ""; }; // our marker is gone
    const id = await prepared(s);
    s.rpc("approver", "quote_approve", { p_id: id, p_expected_version: 2 });
    await s.cron();
    s.rivhit.faults = {};
    for (let i = 0; i < 4 && s.last().status !== "needs_attention"; i++) { s.advance(700_000); await s.cron(); }
    expect(s.last()).toMatchObject({ status: "needs_attention", last_error: "DUPLICATE_REF", new_number: null });
    expect(newDocs(s)).toEqual([7750]);
    s.advance(700_000);
    const x = await open(browser, baseURL, s, "approver");
    const { page } = x;
    await page.goto(itemUrl(id));
    await t(page, "q-resolve-open").click();
    await page.getByRole("radio", { name: /ההצעה הישנה \(7741\) נשארת/ }).check();
    await t(page, "q-resolve-note").fill("אין הצעה חדשה");
    await t(page, "q-resolve-send").click();
    await expect(t(page, "q-item-msg")).toContainText("רווחית אומרת שההצעה החדשה כן נוצרה, אבל לא מצאנו אותה");
    expect(s.last().status).toBe("needs_attention");
    await expect(t(page, "q-resolve-send")).toBeDisabled();
    await layout(x, "search by hand");
    await shot(x, "66-search-by-hand");
    s.cancelInRivhit(7750);
    await t(page, "q-resolve-searched").getByRole("checkbox").check();
    await t(page, "q-resolve-send").click();
    await expect(t(page, "q-item-msg")).toContainText("ההצעה הישנה היא התקפה");
    expect(s.last().status).toBe("cancelled");
    await x.done();
  });
});

test.describe("a scanner and a thumb", () => {
  test("a slow scanner right after a tap: the scan counts, and the tapped button is not pressed again; a broken scan is announced", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await page.goto(QUOTE);
    await btn(line(page, 5), "חלקי").tap();
    await line(page, 5).getByRole("button", { name: "+1" }).tap();
    await expect(line(page, 5)).toContainText("לוקטו 1 מתוך 12");
    await page.keyboard.type("6928810168960", { delay: 40 });
    await page.keyboard.press("Enter");
    await expect(line(page, 1)).toHaveAttribute("data-state", "picked");
    await still(page);
    await btn(line(page, 4), "לוקט").tap();
    await expect(line(page, 4)).toHaveAttribute("data-state", "picked");
    // A hole in the middle. Part of a code may be the code of another product, so nothing is counted.
    await page.keyboard.type("692881", { delay: 40 });
    await page.waitForTimeout(400);
    await page.keyboard.type("0168960", { delay: 40 });
    await page.keyboard.press("Enter");
    await expect(t(page, "q-scan-msg")).toContainText("הסריקה לא נקלטה. סרקו שוב.");
    await shot(x, "67-broken-scan", false);
    // A label with a space in it: its tail is the barcode of another product here.
    await keys(page, "KT 6943484452030");
    await expect(t(page, "q-scan-msg")).toContainText("הברקוד מכיל תווים לא חוקיים");
    await expect(t(page, "q-waiting")).toHaveCount(0);
    expect(marksOf(s)).toEqual([[1, "picked", 24], [4, "picked", 1], [5, "partial", 1]]);
    await x.done();
  });

  test("the same in the editor: a scan after a tap on 'remove' adds a product and removes nothing", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    await t(page, "q-e-4").getByRole("button", { name: /^הסרת/ }).tap();
    await expect(t(page, "q-e-4")).toHaveAttribute("data-removed", "true");
    await page.keyboard.type("6929420705910", { delay: 45 });
    await page.keyboard.press("Enter");
    await expect(t(page, "q-e-added-201")).toBeVisible();
    await expect(t(page, "q-e-4")).toHaveAttribute("data-removed", "true");
    await x.done();
  });

  test("a double tap marks one line; it stays in its place, and goes down with the next scan", async ({ browser, baseURL }) => {
    for (const gap of [130, 250]) {
      const s = new QuotesState();
      const x = await open(browser, baseURL, s, "worker");
      const { page } = x;
      await page.goto(QUOTE);
      await expect(line(page, 1)).toBeVisible();
      await twice(x, btn(line(page, 1), "לוקט"), gap);
      await expect(t(page, "q-waiting")).toHaveCount(0);
      expect(marksOf(s), `${gap} ms`).toEqual([[1, "picked", 24]]);
      // He sees what he marked, and nothing slides under his finger: the next ones count however fast he is.
      const where = () => line(page, 5).evaluate((e) => Math.round(e.getBoundingClientRect().top + window.scrollY));
      const before = await where();
      for (const n of [3, 4]) await btn(line(page, n), "לוקט").tap();
      expect(await where()).toBe(before);
      await expect(t(page, "q-lines").getByTestId("q-line-1")).toHaveAttribute("data-state", "picked");
      // Off the screen, but the place where it goes is on it: still nothing moves.
      await line(page, 6).evaluate((e) => e.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(200);
      await expect(t(page, "q-lines").getByTestId("q-line-1")).toHaveCount(1);
      await scan(page, "6900260202012");
      await expect(t(page, "q-picked").getByTestId("q-line-1")).toHaveAttribute("data-state", "picked");
      await expect(t(page, "q-lines").getByTestId("q-line-1")).toHaveCount(0);
      await x.done();
    }
  });

  test("a double tap in the question 'which line' counts the one scan, on the chosen line", async ({ browser, baseURL }) => {
    for (const [width, chosen, gap] of [[360, 5, 130], [390, 6, 250], [390, 6, 130], [360, 5, 250]] as const) {
      const s = new QuotesState();
      const x = await open(browser, baseURL, s, "worker");
      const { page } = x;
      await page.setViewportSize({ width, height: 664 });
      await page.goto(QUOTE);
      await expect(line(page, 1)).toBeVisible();
      await scan(page, "6943484452030");
      await twice(x, t(page, "q-chooser").getByRole("button", { name: new RegExp(`שורה ${chosen}`) }), gap);
      await expect(t(page, "q-waiting")).toHaveCount(0);
      expect(marksOf(s), `${width} px, ${gap} ms`).toEqual([[chosen, "picked", chosen === 5 ? 12 : 6]]);
      await x.done();
    }
  });

  test("a double tap on 'remove' takes out one product; it can be taken back; a removed line stays removed", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    for (const code of ["7290000099999", "6987544151517", "6929420705910"]) await scan(page, code);
    const added = page.locator('[data-testid^="q-e-added-"]');
    await expect(added).toHaveCount(3);
    const order = await added.evaluateAll((es) => es.map((e) => e.getAttribute("data-testid")));
    await twice(x, added.first().getByRole("button", { name: /^הסרת/ }));
    await expect(added).toHaveCount(2);
    await expect(t(page, "q-gone")).toContainText("הוסר:");
    await expect(t(page, "q-add-msg")).toHaveCount(0); // "added: …" is no longer true
    await shot(x, "68-removed", false);
    await btn(t(page, "q-gone"), "ביטול ההסרה").click();
    expect(await added.evaluateAll((es) => es.map((e) => e.getAttribute("data-testid")))).toEqual(order);
    await twice(x, t(page, "q-e-4").getByRole("button", { name: /^הסרת/ }));
    await expect(t(page, "q-e-4")).toHaveAttribute("data-removed", "true");
    await x.done();
  });

  test("the message of the last scan leaves when the worker marks something himself", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await page.goto(QUOTE);
    await expect(line(page, 1)).toBeVisible();
    await scan(page, "6928810168960");
    await expect(t(page, "q-scan-msg")).toContainText("24 מתוך 24");
    await still(page);
    await btn(line(page, 1), "חסר").click();
    await expect(line(page, 1)).toHaveAttribute("data-state", "missing");
    await expect(t(page, "q-scan-msg")).toHaveCount(0);
    await x.done();
  });

  for (const [width, height] of [[390, 664], [360, 560], [1280, 900], [740, 360]] as const) {
    test(`editing at ${width}×${height}: the answer to a scan is on the screen wherever the page is scrolled to`, async ({ browser, baseURL }) => {
      const s = new QuotesState();
      const x = await open(browser, baseURL, s, "worker", width === 1280 ? "desktop" : "phone");
      const { page } = x;
      await page.setViewportSize({ width, height });
      await openEditor(page, "admin/quotes/?q=7740&view=edit");
      const far = async () => { await t(page, "q-e-80").scrollIntoViewIfNeeded(); await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()); await still(page); };
      const type = async (code: string) => { await page.keyboard.type(code, { delay: 5 }); await page.keyboard.press("Enter"); };
      const said = t(page, "q-add-msg");
      await far();
      await type("7290001000120");
      await expect(said).toContainText("כבר בהצעה, בשורה 120");
      for (const what of [said, btn(page, "להוסיף שורה חדשה"), qty(page, 120)]) await reachable(what);
      await shot(x, `69-edit-scan-existing-${width}`, false);
      await far();
      await type("6929420705910");
      await expect(said).toContainText(PRODUCTS[5].name);
      await reachable(said);
      await far();
      await type("1234567890128");
      await expect(said).toContainText("1234567890128");
      await reachable(said);
      await layout(x, `edit at ${width}`);
      await x.done();
    });
  }
});

test.describe("what the worker and the manager have to know", () => {
  test("goods are missing: the list says so, and 'picked' offers the correction with the picked quantities", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await page.goto(QUOTE);
    await btn(line(page, 3), "חסר").click();
    await btn(line(page, 5), "חלקי").click();
    await t(page, "q-qty").fill("7");
    await still(page); // the field may have come up from under the edge
    await btn(t(page, "q-panel"), "שמירה").click();
    for (const n of [1, 4, 6]) await btn(line(page, n), "לוקט").click(); // with a product that is not marked it speaks of that first
    await expect.poll(() => s.marks.length).toBe(5);
    await btn(page.getByLabel("מצב ההצעה"), "לוקטה").click();
    await read(page);
    await btn(t(page, "q-status-ask"), "לתקן את ההצעה עכשיו").click();
    await expect(t(page, "q-apply-picking")).toHaveText("לעדכן כמויות לפי מה שלוקט (2)");
    await page.goto(LIST);
    await expect(t(page, "q-card-7741")).toContainText("חסרה שורה אחת");
    await expect(t(page, "q-card-7741")).toContainText("שורה אחת חלקית");
    await layout(x, "list with missing goods");
    await x.done();
  });

  test("one scan marked 24, only 20 were there, and he writes it in the correction: nobody is told to put back 4 that were never taken", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.settings.approval_required = false;
    s.settings.writes_enabled = true;
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await page.goto(QUOTE);
    await scan(page, "6928810168960");
    await still(page);
    await btn(line(page, 4), "לוקט").click();
    await expect.poll(() => marksOf(s)).toEqual([[1, "picked", 24], [4, "picked", 1]]);
    await openEditor(page);
    await qty(page, 1).fill("20");
    await t(page, "q-e-4").getByRole("button", { name: /הסר/ }).click();
    await toReview(page);
    const taken = t(page, "q-taken");
    await expect(taken.getByRole("listitem")).toHaveCount(2);
    await expect(t(page, "q-submit")).toBeDisabled();
    await layout(x, "what got into the box");
    await shot(x, "91-taken", false);
    await still(page);
    await btn(taken, "רק מה שכתוב כאן").click();
    await expect(taken).toHaveCount(0);
    await expect.poll(() => marksOf(s)).toEqual([[1, "partial", 20], [4, "missing", 0]]);
    await still(page); // "send" has just slid up to where the question stood
    await t(page, "q-submit").click();
    await expect.poll(() => s.last().status).toBe("approved");
    for (let i = 0; i < 6 && s.last().status !== "done"; i++) await s.cron();
    expect(s.last().status).toBe("done");
    const made = s.last().new_number!;
    expect(s.mark(made, 1)).toMatchObject({ state: "picked", picked_qty: 20, note: null });
    expect(s.quotes.get(made)!.note ?? "").not.toContain("להחזיר למדף");
    await x.done();
  });

  test("a correction that was begun and not sent is on the list, on the quote and in 'mine', also from another phone", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await page.goto(LIST);
    await t(page, "q-card-7741").click();
    await t(page, "q-edit").click();
    await expect(t(page, "q-editor")).toBeVisible();
    await qty(page, 1).fill("20");
    await page.goBack();
    await expect(t(page, "q-unsent")).toContainText("התחלתם לתקן את הצעה 7741, ועוד לא שלחתם את התיקון.");
    await page.goBack();
    await expect(t(page, "q-unsent")).toContainText("7741");
    await layout(x, "list with a draft");
    await shot(x, "70-unsent", false);
    await page.getByRole("button", { name: /התיקונים שלי/ }).click();
    await btn(t(page, "q-unsent"), "המשך").click();
    await expect(qty(page, 1)).toHaveValue("20");
    await t(page, "q-save-draft").click();
    await expect(t(page, "q-edit-msg")).toContainText("נשמר");
    const other = await open(browser, baseURL, s, "worker", "desktop");
    await other.page.goto(LIST);
    await expect(t(other.page, "q-unsent")).toContainText("7741");
    await btn(t(other.page, "q-unsent"), "המשך").click();
    await expect(qty(other.page, 1)).toHaveValue("20");
    await submit(other.page);
    // It was sent from the other one: nothing waits here any more.
    await page.goto(LIST);
    await expect(t(page, "q-card-7741")).toContainText("תיקון פתוח");
    await expect(t(page, "q-unsent")).toHaveCount(0);
    await x.done();
    await other.done();
  });

  test("a phone that is passed on: a question before the logout, and the next worker sees whose marks wait on it", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const a = await open(browser, baseURL, s, "worker");
    const { page } = a;
    await page.goto(QUOTE);
    await expect(line(page, 1)).toBeVisible();
    a.net.offline = true;
    await btn(line(page, 4), "לוקט").click();
    await btn(line(page, 3), "לוקט").click();
    await expect(t(page, "q-waiting")).toContainText("2 סימונים ממתינים");
    a.dialogs.answer = false;
    await btn(page, "תפריט").click();
    await btn(page, "התנתקות").click();
    await expect.poll(() => a.dialogs.seen.at(-1)).toContain("במכשיר הזה יש 2 סימונים שעוד לא נשלחו");
    await expect(line(page, 4)).toHaveAttribute("data-state", "picked"); // stayed
    const kept = await page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith("kt_quote_marks")));
    expect(kept).toHaveLength(1);
    await a.done();

    const b = await open(browser, baseURL, s, "worker2");
    await b.page.addInitScript((rows) => { for (const [k, v] of rows) localStorage.setItem(k, v); }, kept);
    await b.page.goto(LIST);
    await expect(t(b.page, "q-others-marks")).toContainText("במכשיר הזה יש 2 סימונים של דנה לוי להצעה 7741, שעוד לא נשלחו");
    await b.page.goto(QUOTE);
    await expect(t(b.page, "q-others-marks")).toContainText("דנה לוי");
    await layout(b, "marks of another worker");
    await shot(b, "71-others-marks", false);
    expect(s.marks).toEqual([]);
    await b.done();
  });

  test("a mark that waits for a decision is one tap away, also in a long quote", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await page.goto("admin/quotes/?q=7740");
    await expect(line(page, 1)).toBeVisible();
    x.net.offline = true;
    await scan(page, "7290001000100");
    s.rpc("worker2", "quote_mark_line", { p_number: 7740, p_line: 100, p_item_id: 1100, p_line_quantity: 1, p_state: "missing", p_picked_qty: 0, p_note: null, p_expected_version: 0 });
    await still(page);
    await page.evaluate(() => window.scrollTo({ top: 0 }));
    x.net.offline = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(t(page, "q-waiting")).toContainText("סימון אחד מחכה להחלטה שלכם");
    await expect(t(page, "q-conflict")).not.toBeInViewport();
    await still(page);
    await t(page, "q-show-conflict").click();
    await expect(t(page, "q-conflict")).toBeInViewport();
    await shot(x, "72-show-conflict", false);
    await x.done();
  });

  test("changed in Rivhit while it is being picked: the new lines come, and by the old ones nothing is marked", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await page.goto(QUOTE);
    await btn(line(page, 3), "לוקט").click();
    await expect(t(page, "q-waiting")).toHaveCount(0);
    const change = async (first: number) => {
      s.editInRivhit(7741, (d) => { d.items[0].quantity = first; });
      await syncList(s);
      expect(s.quotes.get(7741)!.details_at).toBeNull();
    };
    await change(6);
    // The phone does not know yet. The mark is refused, the lines come, and he sees why.
    await btn(line(page, 1), "לוקט").click();
    await expect(line(page, 1)).toContainText("כמות 6".slice(5));
    await expect(t(page, "q-failed-marks")).toContainText("השורה השתנתה ברווחית");
    expect(marksOf(s)).toEqual([[3, "picked", 3]]);
    await still(page);
    await btn(line(page, 1), "לוקט").click();
    await expect.poll(() => s.mark(7741, 1)).toMatchObject({ state: "picked", picked_qty: 6 });

    // Rivhit does not answer: no marking by lines that are known to be old.
    await change(8);
    s.rivhit.down = true;
    await lookAgain(page);
    await expect(t(page, "q-stale")).toContainText("ההצעה השתנתה ברווחית");
    await reachable(t(page, "q-stale"));
    await expect(btn(page, "לוקט")).toHaveCount(0);
    await layout(x, "old lines");
    await shot(x, "73-stale", false);
    s.rivhit.down = false;
    await lookAgain(page);
    await expect(t(page, "q-stale")).toHaveCount(0);
    await expect(t(page, "q-dropped-marks")).toContainText("שורה 1");
    await expect(line(page, 1)).toHaveAttribute("data-state", "none");
    await expect(line(page, 3)).toHaveAttribute("data-state", "picked");
    await x.done();
  });

  test("the sending is turned on while the approvals are open: the stop button is there, and nobody sends without knowing", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const id = await prepared(s);
    const x = await open(browser, baseURL, s, "approver");
    const { page } = x;
    await page.goto("admin/quotes/?view=approvals");
    await expect(t(page, "q-sending-off")).toBeVisible();
    await expect(t(page, "q-stop-all")).toHaveCount(0);
    await t(page, `q-pending-${id}`).click();
    await expect(t(page, "q-approve")).toHaveText("אישור (יישלח כשהשליחה תודלק)");
    await expect(t(page, "q-approve")).toBeEnabled();
    s.settings.writes_enabled = true; // the owner, on another device
    await t(page, "q-approve").click();
    await expect(t(page, "q-item-msg")).toContainText("עוד לא אושר: השליחה לרווחית הודלקה בינתיים");
    expect(s.last().status).toBe("submitted");
    await expect(t(page, "q-approve")).toHaveText("אישור ושליחה לרווחית");
    await expect(t(page, "q-sending-off")).toHaveCount(0);
    await btn(page, "לכל האישורים").click();
    await expect(t(page, "q-stop-all")).toBeVisible();
    s.settings.writes_enabled = false;
    await lookAgain(page);
    await expect(t(page, "q-stop-all")).toHaveCount(0);
    s.settings.writes_enabled = true;
    await lookAgain(page);
    await expect(t(page, "q-stop-all")).toBeVisible();
    // No answer about the sending: the red button is not hidden on a guess.
    x.net.fail["edge:status"] = { status: 503 };
    await page.reload();
    await expect(t(page, "q-stop-all")).toBeVisible();
    await expect(t(page, "q-sending-off")).toHaveCount(0);
    await x.done();
  });

  test("an item without a price: the worker sends it, the manager sees it, sets the price and approves", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    Object.assign(s.settings, { writes_enabled: true, approval_required: false, allowed_customer_ids: null }); // even without approval it waits for a person
    const w = await open(browser, baseURL, s, "worker");
    await w.page.goto("admin/quotes/?view=new");
    await t(w.page, "q-customer-search").fill("הצפון");
    await t(w.page, "q-customer-400").click();
    await scan(w.page, "7290000088888");
    await expect(t(w.page, "q-e-added-204")).toBeVisible();
    await toReview(w.page);
    await t(w.page, "q-submit").click();
    await expect(t(w.page, "q-done")).toContainText("חסר מחיר לפריט שנוסף. המנהל יקבע אותו ויאשר");
    await shot(w, "74-done-missing-price", false);
    expect(s.last()).toMatchObject({ status: "submitted", kind: "new" });
    await s.cron();
    expect(newDocs(s)).toEqual([]);

    const m = await open(browser, baseURL, s, "approver");
    await m.page.goto("admin/quotes/?view=approvals");
    await expect(t(m.page, "q-group-waiting")).toContainText("חסר מחיר");
    await t(m.page, `q-pending-${s.last().id}`).click();
    await expect(t(m.page, "q-approve")).toHaveCount(0);
    await layout(m, "approval without a price");
    await shot(m, "75-approval-missing-price");
    expect(() => s.rpc("approver", "quote_approve", { p_id: s.last().id, p_expected_version: s.last().version })).toThrow("QUOTE_PRICE_MISSING:204");
    await t(m.page, "q-set-price").click();
    await t(m.page, "q-e-price").fill("45");
    await submit(m.page);
    await expect(t(m.page, "q-done-sent")).toContainText("הצעה 7750 יצאה ברווחית");
    expect(s.rivhit.docs.get(7750)).toMatchObject({ document_total: 45, customer_id: 400 });
    await w.done();
    await m.done();
  });

  test("a customer who is not on the list yet: worker and manager read why it waits", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    Object.assign(s.settings, { writes_enabled: true, approval_required: false });
    const w = await open(browser, baseURL, s, "worker");
    await openEditor(w.page, "admin/quotes/?q=7739&view=edit");
    await qty(w.page, 1).fill("8");
    await submit(w.page);
    const why = "הלקוח עוד לא ברשימת הלקוחות שמותר לשלוח אליהם, ולכן התיקון ממתין.";
    await expect(t(w.page, "q-done")).not.toContainText("בדקות הקרובות");
    await expect(t(w.page, "q-not-allowed")).toContainText(why);
    await btn(w.page, "לתיקונים שלי").click();
    await expect(t(w.page, `q-mine-${s.last().id}`)).toContainText(why);
    const m = await open(browser, baseURL, s, "approver");
    await m.page.goto("admin/quotes/?view=approvals");
    await expect(t(m.page, "q-group-sending")).toContainText(why);
    await t(m.page, `q-pending-${s.last().id}`).click();
    await expect(t(m.page, "q-last-error")).toContainText(why);
    await w.done();
    await m.done();
  });

  test("the quote was cancelled, closed or replaced in Rivhit before the approval: the real reason, and the button that helps", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const id = await prepared(s);
    const x = await open(browser, baseURL, s, "approver");
    const { page } = x;
    s.editInRivhit(7741, (d) => { d.is_closed = true; });
    await page.goto(itemUrl(id));
    await expect(t(page, "q-source-dead")).toContainText("הצעה 7741 נסגרה ברווחית. אין מה לשלוח, ולכן צריך לבטל את התיקון.");
    s.cancelInRivhit(7741);
    await page.reload();
    await expect(t(page, "q-source-dead")).toContainText("הצעה 7741 בוטלה ברווחית.");
    await expect(t(page, "q-source-changed")).toHaveCount(0);
    await expect(btn(page, "עדכון התיקון לפי ההצעה המעודכנת")).toHaveCount(0);
    await expect(t(page, "q-approve")).toHaveCount(0);
    await layout(x, "source cancelled");
    await shot(x, "76-source-cancelled");
    await t(page, "q-cancel-dead").click();
    await expect(t(page, "q-item-msg")).toContainText("בוטל.");
    expect(s.last().status).toBe("cancelled");
    await x.done();
  });

  test("after a correction: the old quote can be opened, what was changed is on the page, and its number is found", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.settings.writes_enabled = true;
    const id = await prepared(s);
    s.rpc("approver", "quote_approve", { p_id: id, p_expected_version: 2 });
    await s.cron();
    expect(s.last().status).toBe("done");
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await page.goto(LIST);
    await expect(t(page, "q-card-7750")).toBeVisible();
    await expect(t(page, "q-card-7741")).toHaveCount(0);
    await t(page, "q-search").fill("7741"); // the paper in his hand has the old number
    await expect(t(page, "q-card-7741")).toContainText("הוחלפה ב-7750");
    await expect(page.getByText("לחפש ברווחית")).toHaveCount(0);
    await page.goto("admin/quotes/?q=7750");
    await btn(page, "להצעה הישנה").click();
    await expect(page).toHaveURL(/q=7741&old=1/);
    await expect(line(page, 1)).toContainText("24");
    await expect(btn(page, "לוקט")).toHaveCount(0);
    await t(page, `q-past-${id}`).click();
    const past = t(page, `q-past-${id}`);
    await expect(past).toContainText("אושר על ידי: רונית כהן");
    await expect(past.getByTestId("q-diff-changed")).toContainText("24");
    await expect(past.getByTestId("q-diff-changed")).toContainText("20");
    await expect(past).toContainText("סיבה: חסר במדף");
    await layout(x, "an old quote");
    await shot(x, "77-old-quote");
    await page.goto(LIST);
    await t(page, "q-search").fill("77");
    await expect(t(page, "q-card-7740")).toBeVisible();
    await expect(page.getByText("לא ברשימה")).toHaveCount(0);
    await expect(btn(page, "לחפש ברווחית הצעה שמספרה בדיוק 77")).toBeVisible();
    await x.done();
  });

  for (const device of ["phone", "desktop"] as const) {
    test(`${device}: the menu entry opens the list from every quotes screen`, async ({ browser, baseURL }) => {
      const s = new QuotesState();
      const x = await open(browser, baseURL, s, "approver", device);
      for (const url of [QUOTE, EDIT, "admin/quotes/?view=approvals"]) {
        await x.page.goto(url);
        await expect(x.page.getByText(/הצעה 7741|אין תיקונים שממתינים/).first()).toBeVisible();
        if (device === "phone") await btn(x.page, "תפריט").click();
        await x.page.locator("header").getByRole("link", { name: "הצעות מחיר" }).click();
        await expect(t(x.page, "q-search")).toBeVisible();
        await expect(t(x.page, "q-card-7741")).toBeVisible();
      }
      await x.done();
    });
  }

  test("a return line and an emoji: the first goes through untouched, the second is refused before anything is saved", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.settings.writes_enabled = true;
    s.editInRivhit(7741, (d) => { d.items[3].quantity = -2; });
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await page.goto(QUOTE);
    await btn(line(page, 4), "לוקט").click();
    await expect.poll(() => s.mark(7741, 4)).toMatchObject({ state: "picked", picked_qty: 0 });
    await openEditor(page);
    await expect(t(page, "q-e-4")).toContainText(/כמות \u200e?-2/);
    await expect(qty(page, 4)).toHaveCount(0);
    await qty(page, 1).fill("20");
    await t(page, "q-comments").fill("תודה 😀");
    await t(page, "q-to-review").click();
    await expect(t(page, "q-edit-msg")).toContainText("אימוג׳י");
    expect(s.corrections).toEqual([]);
    await t(page, "q-comments").fill("\u200fתודה\u200e רבה");
    await submit(page);
    expect(s.last()).toMatchObject({ status: "submitted", comments: "תודה רבה" });
    s.rpc("approver", "quote_approve", { p_id: s.last().id, p_expected_version: s.last().version });
    await s.cron();
    expect(s.last().status).toBe("done");
    expect(s.rivhit.docs.get(7750)!.items.map((i) => i.quantity)).toEqual([20, 1, 3, -2, 12, 6]);
    await x.done();
  });
});

test.describe("someone leaves", () => {
  const team = async (browser: Browser, baseURL: string | undefined, s: QuotesState) => {
    const x = await open(browser, baseURL, s, "owner");
    await x.page.goto("admin/team/");
    const row = (name: string) => t(x.page, "team-row").filter({ hasText: name });
    await expect(row("יוסי הסופר")).toBeVisible();
    return { x, row };
  };
  test("the team screen shows who has the quotes, and takes them away", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.access.set(PEOPLE.counter.id, "approver");
    const { x, row } = await team(browser, baseURL, s);
    const { page } = x;
    // No staff level at all, and still in the list, before the customers.
    await expect(row("דנה לוי")).toContainText("הצעות מחיר: עובד");
    await expect(row("רונית כהן")).toContainText("הצעות מחיר: מאשר");
    await expect(row("לקוח רגיל").getByTestId("team-quotes")).toHaveCount(0);
    const small = await page.evaluate(() => [...document.querySelectorAll('[data-testid="team-quotes"] button')].filter((e) => e.getBoundingClientRect().height < 43.5).length);
    expect([small, await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)]).toEqual([0, 0]);
    await shot(x, "78-team", false);
    await btn(row("רונית כהן"), "הסרת הגישה להצעות").click();
    await expect(row("רונית כהן").getByTestId("team-quotes")).toHaveCount(0);
    await expect(row("רונית כהן")).toContainText("הגישה להצעות המחיר הוסרה.");
    expect(s.access.has(PEOPLE.approver.id)).toBe(false);

    // "Remove all permissions" is all of them.
    await row("יוסי הסופר").getByRole("combobox").selectOption("none");
    await btn(row("יוסי הסופר"), "שמירה").click();
    expect(x.dialogs.seen.at(-1)).toContain("ספירת מלאי בלבד, הצעות מחיר: מאשר");
    await expect(row("יוסי הסופר").getByTestId("team-quotes")).toHaveCount(0);
    expect(s.access.has(PEOPLE.counter.id)).toBe(false);
    expect(s.rpc("counter", "my_quote_access")).toMatchObject({ level: null, view: false });

    x.net.fail.quotes_access_list = { status: 503 };
    await page.reload();
    await expect(t(page, "team-quotes-error")).toContainText("לא הצלחנו לבדוק למי יש גישה להצעות המחיר");
    await x.done();
  });

  test("a manager who also has a personal level: the owner sees it in the settings and can remove it", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.access.set(PEOPLE.manager.id, "approver");
    const x = await open(browser, baseURL, s, "owner");
    await x.page.goto("admin/quotes/?view=settings");
    const m = t(x.page, `q-person-${PEOPLE.manager.id}`);
    await btn(m, "הסרת הרשאה אישית: מאשר").click();
    await expect(m.getByTestId("q-own-level")).toHaveCount(0);
    expect(s.access.has(PEOPLE.manager.id)).toBe(false);
    await layout(x, "settings with a manager");
    await x.done();
  });
});

test("the note of a worker still goes out on a quote that waits for its new lines", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  const x = await open(browser, baseURL, s, "worker");
  await x.page.goto(QUOTE);
  await expect(line(x.page, 1)).toBeVisible();
  x.net.offline = true;
  await writeNote(x.page, "להתקשר לנהג");
  s.editInRivhit(7741, (d) => { d.items[0].quantity = 6; });
  await syncList(s);
  x.net.offline = false;
  await x.page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => s.quotes.get(7741)!.note).toBe("להתקשר לנהג");
  await x.done();
});

test("a day without Rivhit: a quote is corrected from the copy, printed at once, and goes out once by itself when Rivhit is back", async ({ browser, baseURL }) => {
  const s = new QuotesState();
  s.settings.writes_enabled = true;
  await s.callEdge("approver", { action: "details", number: 7741 }); // somebody looked at it before
  s.advance(3_600_000);
  s.rivhit.down = true;
  const x = await open(browser, baseURL, s, "approver");
  await openEditor(x.page);
  await expect(t(x.page, "q-silent")).toContainText("רווחית לא עונה עכשיו");
  await qty(x.page, 1).fill("20");
  await submit(x.page);
  await expect(t(x.page, "q-done-sent")).toContainText("לבד");
  await layout(x, "done without Rivhit");
  await shot(x, "80-done-without-rivhit");
  expect(s.last()).toMatchObject({ status: "approved", new_number: null });
  await t(x.page, "q-print-now").click();
  const sheet = x.page.locator("article");
  await expect(sheet.getByRole("heading").first()).toHaveText("הצעת מחיר");
  await expect(sheet).toContainText("06/007741 מתוקנת");
  await expect(sheet.locator("[data-row]")).toHaveCount(s.last().lines.length);
  await shot(x, "81-paper-without-rivhit");
  for (let i = 0; i < 3; i++) await s.cron();
  expect(newDocs(s)).toEqual([]);
  s.rivhit.down = false;
  await s.cron();
  expect(newDocs(s)).toEqual([7750]);
  await x.page.reload();
  await expect(sheet).toContainText("06/007750");
  await x.done();
});
