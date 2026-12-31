import { test, expect, type Page } from "@playwright/test";
import { item, PEOPLE, PRODUCTS, QuotesState, raiseAlert, ROCKET, type Who } from "./mockQuotes";
import { btn, DEVICES, drafts, EDIT, itemUrl, keys, layout, LIST, lookAgain, newDocs, open, openEditor, pieceByPiece, prepared, qty, QUOTE, read, scan, shot, still, submit, t, toReview, writeNote } from "./quotesHarness";

// Price quotes for workers (הצעות מחיר), proved OFFLINE in a real browser, on a
// phone and on a desktop. The database is a port of the migration, the edge
// function is the real one, Rivhit is fake: see e2e/mockQuotes.ts.

// =========================================================================

test.describe("who may come in", () => {
  test("a guest goes to /login", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, null);
    await x.page.goto(QUOTE);
    await expect(x.page).toHaveURL(/\/login\/?/);
    expect(s.calls).toEqual([]);
    await x.done();
  });

  for (const who of ["customer", "counter"] as const) {
    test(`${who}: sent away, no quote data was asked for, no menu entry`, async ({ browser, baseURL }) => {
      const s = new QuotesState();
      const x = await open(browser, baseURL, s, who, "desktop");
      for (const url of [LIST, QUOTE, EDIT, "admin/quotes/?view=approvals", "admin/quotes/?view=settings"]) {
        await x.page.goto(url);
        await expect(x.page).toHaveURL(/\/catalog\/?/);
      }
      // Nothing but the question whether he may come in.
      expect(s.calls.map((c) => c.name).filter((n) => n !== "my_quote_access")).toEqual([]);
      await expect(x.page.locator("header").getByRole("link", { name: "הצעות מחיר" })).toHaveCount(0);
      await x.done();
    });
  }

  test("worker, approver, manager and owner each see their own screens", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const tabs: [Who, string[]][] = [
      ["worker", ["הצעות", "הצעה חדשה", "התיקונים שלי"]],
      ["approver", ["הצעות", "הצעה חדשה", "התיקונים שלי", "אישורים"]],
      ["manager", ["הצעות", "הצעה חדשה", "התיקונים שלי", "אישורים"]],
      ["owner", ["הצעות", "הצעה חדשה", "התיקונים שלי", "אישורים", "הגדרות"]],
    ];
    for (const [who, want] of tabs) {
      const x = await open(browser, baseURL, s, who);
      await x.page.goto(LIST);
      await expect(t(x.page, "q-card-7741")).toBeVisible();
      expect(await x.page.getByRole("navigation", { name: "מסכי הצעות המחיר" }).getByRole("button").allTextContents()).toEqual(want);
      await layout(x, `list of ${who}`);
      if (who === "worker") {
        // A link to a screen he may not see opens the list, and asks for nothing.
        for (const v of ["approvals", "settings"]) { await x.page.goto(`${LIST}?view=${v}`); await expect(t(x.page, "q-search")).toBeVisible(); }
        expect(s.countOf("quotes_pending") + s.countOf("quotes_set_settings")).toBe(0);
        await x.page.getByRole("button", { name: "תפריט" }).click();
        await expect(x.page.locator("header").getByRole("link", { name: "הצעות מחיר" })).toBeVisible();
      }
      await x.done();
    }
  });

  test("the menu entry: a worker sees it from any page; a customer never", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const link = (p: Page) => p.locator("header").getByRole("link", { name: "הצעות מחיר" });
    const w = await open(browser, baseURL, s, "worker", "desktop");
    await w.page.goto("accessibility/");
    await expect(link(w.page)).toBeVisible();
    await w.done();
    // Everything about him comes in one answer; on a database without that function the old question is asked beside
    // the others. Once per page either way, whatever the page is.
    const c = await open(browser, baseURL, s, "customer", "desktop");
    for (const url of ["accessibility/", "prices/"]) {
      const before = s.countOf("my_quote_access");
      await c.page.goto(url);
      await c.page.waitForTimeout(1500);
      expect(s.countOf("my_quote_access") - before, url).toBeLessThanOrEqual(ROCKET ? 0 : 1);
      await expect(link(c.page)).toHaveCount(0);
    }
    await c.done();
  });

  test("the update button never floats over the quotes screens", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    for (const url of [LIST, QUOTE, EDIT]) {
      await x.page.goto(url);
      await expect(t(x.page, "update-software")).toHaveCSS("position", "static");
    }
    await x.done();
  });

  test("an access answer that is a clear no closes the way without the server too", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    await x.page.goto(LIST);
    await expect(t(x.page, "q-card-7741")).toBeVisible();
    s.access.delete(PEOPLE.worker.id);
    await x.page.goto(LIST);
    await expect(x.page).toHaveURL(/\/catalog\/?/);
    x.net.offline = true;
    await x.page.goto(LIST);
    await expect(x.page.getByRole("alert").filter({ hasText: "אין חיבור לשרת" })).toBeVisible();
    await x.done();
  });

  test("the way in from ניהול, and an access check that fails once", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "manager", "desktop", false);
    // It fails from the start: when the sign-in already knows the answer, this screen does not ask again.
    x.net.fail.my_quote_access = { status: 503 };
    await x.page.goto("admin/");
    await btn(x.page, "קטלוג").click();
    await x.page.getByRole("link", { name: "פתיחת הצעות המחיר" }).click();
    await expect(x.page.getByRole("alert").filter({ hasText: "השרת לא ענה" })).toBeVisible();
    x.net.fail = {};
    await btn(x.page, "נסו שוב").click();
    await expect(t(x.page, "q-card-7741")).toBeVisible();
    await x.done();
  });

  test("access taken away in the middle: the mark is refused and listed, not lost in silence", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    await x.page.goto(QUOTE);
    await expect(t(x.page, "q-line-1")).toBeVisible();
    s.access.delete(PEOPLE.worker.id);
    await btn(t(x.page, "q-line-1"), "לוקט").click();
    await expect(t(x.page, "q-failed-marks")).toContainText("אין לכם הרשאה");
    await expect(t(x.page, "q-line-1")).toHaveAttribute("data-state", "none");
    await x.done();
  });
});

for (const device of DEVICES) {
  test.describe(`${device}`, () => {
    // ----------------------------------------------------------------- list --

    test("list: search, filters, dates, pages, an old quote straight from Rivhit, refresh", async ({ browser, baseURL }) => {
      const s = new QuotesState();
      for (let i = 0; i < 120; i++) {
        s.addQuote(7000 + i, { ...structuredClone(s.rivhit.docs.get(7739)!), document_number: `06/00${7000 + i}`, customer_name: `חנות מספר ${i}`, comments: "", document_date: `${String(1 + (i % 28)).padStart(2, "0")}/11/2026` });
      }
      const x = await open(browser, baseURL, s, "worker", device);
      const { page } = x;
      const cards = page.locator('[data-testid^="q-card-"]');
      await page.goto(LIST);
      await expect(cards).toHaveCount(50);
      await expect(cards.first()).toContainText("לקוח בדיקה בע״מ");
      await expect(cards.first()).toContainText("20.12.2026");
      await expect(t(page, "q-sending-off")).toBeVisible();
      await layout(x, "list");
      await shot(x, "01-list", false);

      await btn(page, "עוד הצעות").click();
      await expect(cards).toHaveCount(100);
      await btn(page, "עוד הצעות").click();
      await expect(cards).toHaveCount(123);
      await expect(btn(page, "עוד הצעות")).toHaveCount(0);
      const ids = await cards.evaluateAll((es) => es.map((e) => e.getAttribute("data-testid")));
      expect(new Set(ids).size).toBe(123);

      const search = async (q: string, want: number[]) => {
        await t(page, "q-search").fill(q);
        await expect(cards).toHaveCount(want.length);
        for (const n of want) await expect(t(page, `q-card-${n}`)).toBeVisible();
      };
      await search("7741", [7741]);
      await search("הצפון", [7739]);
      await search("0541234567", [7741, 7740]);
      await search("054-1234567", [7741, 7740]);
      await search("דחוף", [7739]);
      await search("אין כזה לקוח", []);
      await expect(page.getByText("לא נמצאו הצעות.")).toBeVisible();
      await search("%", []);

      // "back" from a quote returns to the same search.
      await search("7741", [7741]);
      await t(page, "q-card-7741").click();
      await expect(t(page, "q-line-1")).toBeVisible();
      await page.goBack();
      await expect(t(page, "q-search")).toHaveValue("7741");
      await expect(cards).toHaveCount(1);

      s.quotes.get(7739)!.is_cancelled = true;
      s.quotes.get(7740)!.pick_status = "picking";
      await t(page, "q-search").fill("");
      await btn(page, "בוטלו").click();
      await expect(cards).toHaveCount(1);
      await expect(t(page, "q-card-7739")).toContainText("בוטלה");
      await btn(page, "בליקוט").click();
      await expect(cards).toHaveCount(1);
      await expect(t(page, "q-card-7740")).toContainText("בליקוט");
      await btn(page, "לוקטו").click();
      await expect(cards).toHaveCount(0);
      await btn(page, "הכול").click();
      await expect(cards).toHaveCount(50);

      await btn(page, "לפי תאריך").click();
      await page.getByLabel("מתאריך").fill("2026-12-19");
      await page.getByLabel("עד תאריך").fill("2026-12-19");
      await expect(cards).toHaveCount(1);
      await expect(t(page, "q-card-7740")).toBeVisible();
      await layout(x, "list with dates");
      await btn(page, "ביטול תאריכים").click();
      await expect(cards).toHaveCount(50);

      // Rivhit has 3999 (from 2024) and does not have 3998.
      await search("3998", []);
      await btn(page, "לחפש ברווחית").click();
      await expect(page.getByText("אין ברווחית הצעה 3998.")).toBeVisible();
      await shot(x, "02-list-not-found", false);
      await search("3999", []);
      await btn(page, "לחפש ברווחית").click();
      await expect(page).toHaveURL(/q=3999/);
      await expect(t(page, "q-line-1")).toContainText(PRODUCTS[4].name);

      // Written in Rivhit a moment ago.
      await page.goto(LIST);
      s.rivhit.docs.set(7742, { ...structuredClone(s.rivhit.docs.get(7739)!), document_number: "06/007742", customer_name: "לקוח מהבוקר", is_cancelled: false, document_date: "20/12/2026" });
      await expect(t(page, "q-card-7741")).toBeVisible();
      await expect(t(page, "q-card-7742")).toHaveCount(0);
      s.advance(60_000);
      await btn(page, "רענון מרווחית").click();
      await expect(page.getByText("הרשימה עודכנה מרווחית.")).toBeVisible();
      await expect(t(page, "q-card-7742")).toContainText("לקוח מהבוקר");
      s.rivhit.down = true;
      s.advance(60_000);
      await btn(page, "רענון מרווחית").click();
      await expect(page.getByRole("alert").filter({ hasText: "רווחית לא ענתה" })).toBeVisible();
      await x.done();
    });

    // ----------------------------------------------------------------- pick --

    test("a quote: picking by tap, partial, missing, clearing, notes and statuses", async ({ browser, baseURL }) => {
      const s = new QuotesState();
      const x = await open(browser, baseURL, s, "worker", device);
      const { page } = x;
      await page.goto(QUOTE);
      const line = (n: number) => t(page, `q-line-${n}`);
      await expect(line(1)).toBeVisible();
      await expect(page.getByRole("heading", { name: "לקוח בדיקה בע״מ" })).toBeVisible();
      await expect(page.getByText("להוציא עד יום חמישי")).toBeVisible();
      await expect(t(page, "q-progress")).toHaveText("0/5"); // the free-text line does not count
      await expect(page.getByText("*** מבצע חורף ***")).toBeVisible();
      expect(await page.content()).not.toMatch(/512345678|רחוב סודי/);
      await expect(btn(page, "תיקון ההצעה")).toBeEnabled();
      await layout(x, "quote");
      await shot(x, "03-quote");

      await btn(line(1), "לוקט").click();
      await expect(line(1)).toHaveAttribute("data-state", "picked");
      await expect(t(page, "q-progress")).toHaveText("1/5");
      await expect(page.getByLabel("מצב ההצעה").getByRole("button", { name: "בליקוט" })).toHaveAttribute("aria-pressed", "true");
      await btn(line(3), "חסר").click();
      await expect(page.getByText("מוצר אחד חסר")).toBeVisible();
      await expect(btn(line(4), "חלקי")).toBeDisabled(); // one unit is never partial

      await btn(line(5), "חלקי").click();
      const panel = line(5).getByTestId("q-panel");
      await still(page); // on a low screen the card moves up, until its field can be seen
      await t(page, "q-qty").fill("13");
      await btn(panel, "שמירה").click();
      await expect(panel.getByRole("alert")).toContainText("בהצעה יש רק 12");
      await t(page, "q-qty").fill("0");
      await btn(panel, "שמירה").click();
      await expect(panel.getByRole("alert")).toContainText('לא נכנס כלום? לוחצים למעלה על "חסר".');
      await t(page, "q-qty").fill("7");
      await btn(panel, "שמירה").click();
      await expect(line(5)).toContainText("לוקטו 7 מתוך 12");
      await panel.getByRole("button", { name: "+1" }).click();
      await expect(line(5)).toContainText("לוקטו 8 מתוך 12");
      await btn(panel, "הוספת הערה").click();
      await page.getByLabel("הערה לשורה").fill("השאר במחסן ב'");
      await btn(panel, "שמירת ההערה").click();
      await expect(line(5)).toContainText("השאר במחסן ב'");
      await layout(x, "quote with an open line");
      await shot(x, "04-quote-picking");
      await expect.poll(() => s.mark(7741, 5)).toMatchObject({ state: "partial", picked_qty: 8, note: "השאר במחסן ב'", marked_name: "דנה לוי" });

      // A tap by mistake: the mark can be cleared, and made again.
      await still(page); // the whole page was photographed: what was dealt with was off the screen meanwhile, and went down
      await btn(line(4), "חסר").click();
      await expect(line(4)).toHaveAttribute("data-state", "missing");
      await line(4).getByRole("button", { name: /כמות 1/ }).click();
      await still(page);
      await btn(line(4), "ניקוי הסימון").click();
      await expect(line(4)).toHaveAttribute("data-state", "none");
      await expect.poll(() => s.mark(7741, 4)).toBeUndefined();
      await btn(line(4), "לוקט").click();
      await expect.poll(() => s.mark(7741, 4)?.state).toBe("picked");
      await expect(t(page, "q-waiting")).toHaveCount(0);

      // What was dealt with goes down by itself; the other order is the one of the paper.
      const place = () => page.locator('[data-testid^="q-line-"]').evaluateAll((es) => es.map((e) => Number(e.getAttribute("data-line")))); // without line 2, a text
      await page.reload();
      await expect(line(1)).toHaveAttribute("data-state", "picked");
      expect(await place()).toEqual([6, 3, 5, 1, 4]);
      await expect(t(page, "q-left")).toHaveText("נשאר מוצר אחד");
      await expect(t(page, "q-missing").getByRole("listitem")).toHaveCount(1);
      await expect(t(page, "q-fewer").getByRole("listitem")).toHaveCount(1);
      await expect(t(page, "q-picked").getByRole("listitem")).toHaveCount(2);
      await layout(x, "what is left first");
      await shot(x, "05-left-first");
      await btn(page, "לפי הסדר בהצעה").click();
      expect(await place()).toEqual([1, 3, 4, 5, 6]);
      await still(page);
      await btn(page, "לפי הסדר בהצעה").click();
      await still(page);

      await writeNote(page, "לארוז בשני קרטונים");
      await expect.poll(() => s.quotes.get(7741)!.note).toBe("לארוז בשני קרטונים");

      // One line is not marked, and goods are missing: it says so first, and offers the correction once everything is marked.
      const states = page.getByLabel("מצב ההצעה");
      const ask = t(page, "q-status-ask");
      await btn(states, "לוקטה").click();
      await expect(ask.getByRole("heading")).toHaveText("רגע, נשאר מוצר אחד שלא סומן");
      await expect(t(page, "q-left-5")).toContainText("לוקטו 8 מתוך 12");
      await expect(ask).toContainText("מוצר אחד סומן כחסר");
      await layout(x, "picked with missing goods");
      await shot(x, "05-status-question", false);
      await read(page);
      await btn(ask, "להמשיך ללקט").click();
      await expect(ask).toHaveCount(0);
      await expect(line(6)).toBeInViewport();
      expect(s.quotes.get(7741)!.pick_status).toBe("picking");
      await still(page);
      await btn(line(6), "לוקט").click();
      for (const [label, value, how] of [["לוקטה", "picked", "לסיים את ההזמנה בלי לתקן"], ["נארזה", "packed", 'לסמן "נארזה" בלי לתקן'], ["נמסרה", "delivered", 'לסמן "נמסרה" בלי לתקן']] as const) {
        await still(page);
        await btn(states, label).click();
        await expect(ask.getByRole("heading")).toHaveText("לא הכול נכנס להזמנה");
        await expect(btn(ask, "לתקן את ההצעה עכשיו")).toBeVisible();
        await read(page);
        await btn(ask, how).click();
        await expect(btn(states, label)).toHaveAttribute("aria-pressed", "true");
        expect(s.quotes.get(7741)!.pick_status).toBe(value);
      }

      await page.reload();
      await expect(line(5)).toContainText("לוקטו 8 מתוך 12");
      await expect(page.getByText("לארוז בשני קרטונים")).toBeVisible();
      await page.getByText("היסטוריה").click();
      await expect(page.getByText(/שינוי מצב \(נמסרה\) · דנה לוי/)).toBeVisible();
      await layout(x, "quote, picked");
      await shot(x, "05-quote-picked");
      await x.done();
    });

    test("scan piece by piece: one unit, many units, full, not in the quote, zero rule, several lines", async ({ browser, baseURL }) => {
      const s = new QuotesState();
      const x = await open(browser, baseURL, s, "worker", device);
      await pieceByPiece(x);
      const { page } = x;
      await page.goto(QUOTE);
      const line = (n: number) => t(page, `q-line-${n}`);
      const said = t(page, "q-scan-msg");
      await expect(line(1)).toBeVisible();

      await scan(page, "6900260202012");
      await expect(line(4)).toHaveAttribute("data-state", "picked");
      await expect(said).toContainText("1 מתוך 1");
      await scan(page, "6900260202012");
      await expect(said).toContainText("לא לשים שוב");

      // 24 units: a scan is one unit.
      await scan(page, "6928810168960");
      await expect(line(1)).toHaveAttribute("data-state", "partial");
      await expect(line(1).getByTestId("q-panel")).toContainText("לוקטו 1 מתוך 24");
      for (let i = 0; i < 4; i++) await scan(page, "6928810168960");
      await expect(said).toContainText("5 מתוך 24");
      await layout(x, "scan");
      await shot(x, "06-scan", false);
      await still(page);
      await line(1).getByRole("button", { name: "כל הכמות (24)" }).click();
      await expect(line(1)).toHaveAttribute("data-state", "picked");

      // Stored as 0012345678905; this scanner drops the leading zero.
      for (let i = 0; i < 3; i++) await scan(page, "012345678905");
      await expect(line(3)).toHaveAttribute("data-state", "picked");

      await scan(page, "7290000099999");
      await expect(said).toContainText("הפריט לא בהצעה");
      await shot(x, "07-scan-not-in-quote", false);

      // The same item on two lines: it asks once, and scans made meanwhile count.
      await scan(page, "6943484452030");
      const chooser = t(page, "q-chooser");
      await expect(chooser.getByRole("button", { name: /שורה/ })).toHaveCount(2);
      await shot(x, "08-scan-chooser", false);
      await still(page);
      await btn(chooser, "לא לסמן").click();
      await expect(chooser).toHaveCount(0);
      await scan(page, "6943484452030");
      await still(page);
      await chooser.getByRole("button", { name: /שורה 6/ }).click();
      await expect(line(6)).toContainText("לוקטו 1 מתוך 6");
      for (let i = 0; i < 5; i++) await scan(page, "6943484452030"); // the open line goes on
      await expect(line(6)).toHaveAttribute("data-state", "picked");

      // A barcode that lands in the number field is a scan, not 6,943,484,452,030 units.
      await still(page);
      await btn(line(5), "חלקי").click();
      await t(page, "q-qty").focus();
      await keys(page, "6943484452030");
      await expect(line(5)).toContainText("לוקטו 1 מתוך 12");
      await expect(t(page, "q-qty")).toHaveValue("");

      // Nothing is focused at all: the scan is still caught.
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await keys(page, "6943484452030");
      await expect(line(5)).toContainText("לוקטו 2 מתוך 12");

      await expect.poll(() => s.marks.map((m) => [m.line, m.state, m.picked_qty]).sort()).toEqual([[1, "picked", 24], [3, "picked", 3], [4, "picked", 1], [5, "partial", 2], [6, "picked", 6]]);
      await expect(t(page, "q-progress")).toHaveText("4/5");
      await x.done();
    });

    // -------------------------------------------------------------- correct --

    test("correct → before/after → submit → approve and send → the new quote has the picking work", async ({ browser, baseURL }) => {
      test.slow(); // the longest way through the quotes: 8 s on GitHub's machine, over 30 on a very busy one
      const s = new QuotesState();
      s.settings.writes_enabled = true;
      const w = await open(browser, baseURL, s, "worker", device);
      const { page } = w;
      await page.goto(QUOTE);
      await btn(t(page, "q-line-5"), "חלקי").click();
      await t(page, "q-qty").fill("7");
      await btn(t(page, "q-panel"), "שמירה").click();
      await btn(t(page, "q-line-3"), "חסר").click();
      await btn(t(page, "q-line-1"), "לוקט").click();
      await btn(t(page, "q-line-4"), "לוקט").click();
      await expect.poll(() => s.marks.length).toBe(4);

      await t(page, "q-edit").click();
      await expect(t(page, "q-editor")).toBeVisible();
      await layout(w, "edit");
      await shot(w, "09-edit");
      await t(page, "q-apply-picking").click();
      await expect(t(page, "q-apply-msg")).toContainText("עודכנה כמות אחת, הוסרה שורה חסרה אחת");
      await expect(qty(page, 5)).toHaveValue("7");
      await expect(t(page, "q-e-3")).toHaveAttribute("data-removed", "true");
      await qty(page, 1).fill("20");
      for (const name of [/^הסרת/, /^להחזיר את השורה: /, /^הסרת/]) { await still(page); await btn(t(page, "q-e-4"), name).click(); }

      // Added: by scan (twice = 2), and by name. Workers get no price field anywhere.
      await scan(page, "6929420705910");
      await expect(t(page, "q-e-added-201")).toBeVisible();
      await scan(page, "6929420705910");
      await expect(t(page, "q-e-added-201").getByTestId("q-e-qty")).toHaveValue("2");
      await t(page, "q-product-search").fill("ספוג ישנה");
      await still(page);
      await t(page, "q-product-203").click();
      await expect(t(page, "q-e-added-203")).toContainText("לא מוצג באתר");
      await expect(btn(page, "שינוי מחיר")).toHaveCount(0);
      await expect(t(page, "q-e-price")).toHaveCount(0);
      // In the quote already: it goes to its line by itself, and still offers a new one.
      await scan(page, "6928810168960");
      await expect(t(page, "q-add-msg")).toContainText("כבר בהצעה, בשורה 1. תקנו שם את הכמות.");
      await expect(btn(t(page, "q-already"), "להוסיף שורה חדשה")).toBeInViewport();
      await expect(qty(page, 1)).toBeInViewport();
      await t(page, "q-reason").fill("חסר במדף");
      await t(page, "q-comments").fill("להוציא עד יום ראשון");
      await layout(w, "edited");
      await shot(w, "10-edited");

      await toReview(page);
      const diff = t(page, "q-diff");
      await expect(diff.getByTestId("q-diff-removed")).toHaveCount(2);
      await expect(diff.getByTestId("q-diff-changed")).toHaveCount(2);
      await expect(diff.getByTestId("q-diff-added")).toHaveCount(2);
      await expect(diff).toContainText("שורה אחת בלי שינוי");
      await expect(diff.getByTestId("q-diff-added").first()).toContainText("מחיר מחירון כללי");
      // 300+0+27+38+72+33 = 470 → 20×12.5 + 7×6 + 33 + 2×60 + 15 = 460
      await expect(t(page, "q-diff-total")).toContainText("470");
      await expect(t(page, "q-diff-total")).toContainText("460");
      await expect(t(page, "q-customer-terms")).toContainText("הנחה של 5% ומחירון משלו");
      await layout(w, "review");
      await shot(w, "11-review");
      expect(s.last().status).toBe("draft");
      // More is marked as picked than what the quote will hold. What is really in the box only he knows.
      const taken = t(page, "q-taken");
      await expect(taken).toContainText("סומן שנכנס לקופסה יותר ממה שכתוב כאן");
      await expect(taken.getByRole("listitem")).toHaveText([`${PRODUCTS[0].name}: סומנו 24, כאן 20`, `${PRODUCTS[2].name}: סומנו 1, וכאן השורה הוסרה`]);
      await expect(t(page, "q-submit")).toBeDisabled();
      await still(page);
      await btn(taken, "הכול, וצריך להחזיר למדף").click();
      await expect(taken).toContainText("בהצעה החדשה ייכתב מה להחזיר למדף");
      await still(page);
      await t(page, "q-submit").click();
      await expect(t(page, "q-done")).toContainText("נשלח לאישור");
      await shot(w, "12-done", false);
      expect(await drafts(page)).toEqual([]);
      expect(s.quotes.get(7741)!.lock_until).toBeNull();
      const c = s.last();
      expect(c).toMatchObject({ status: "submitted", total_nis: 460, reason: "חסר במדף", comments: "להוציא עד יום ראשון", created_name: "דנה לוי" });
      await btn(page, "לתיקונים שלי").click();
      await expect(t(page, `q-mine-${c.id}`)).toContainText("ממתין לאישור");
      await layout(w, "mine");

      const m = await open(browser, baseURL, s, "approver", device);
      await m.page.goto("admin/quotes/?view=approvals");
      await expect(t(m.page, "q-group-waiting")).toContainText("דנה לוי");
      await layout(m, "approvals");
      await shot(m, "13-approvals");
      await t(m.page, `q-pending-${c.id}`).click();
      await expect(t(m.page, "q-approve")).toHaveText("אישור ושליחה לרווחית");
      await expect(t(m.page, "q-approve")).toBeEnabled();
      await expect(m.page.getByText("חסר במדף")).toBeVisible();
      await expect(m.page.getByLabel("הערות ההצעה")).toContainText("להוציא עד יום ראשון");
      await layout(m, "approval item");
      await shot(m, "14-approval-item");

      // Rivhit is slow: both see that it is on its way.
      s.rivhit.delay = 2000; // longer than the reload below, also on a busy machine
      await t(m.page, "q-approve").click();
      await expect(m.page.getByText("שולח לרווחית… זה יכול לקחת")).toBeVisible();
      await shot(m, "15-sending", false);
      await page.reload();
      await expect(t(page, `q-mine-${c.id}`)).toContainText("נשלח עכשיו");
      s.rivhit.delay = 0;
      await expect(t(m.page, "q-item-msg")).toContainText("הושלם. ההצעה החדשה ברווחית: 7750. הישנה בוטלה.");
      await layout(m, "sent");
      await shot(m, "16-sent");
      expect(s.last().status).toBe("done");

      const made = s.rivhit.docs.get(7750)!;
      expect(newDocs(s)).toEqual([7750]);
      expect(s.rivhit.docs.get(7741)!.is_cancelled).toBe(true);
      expect(made.items.map((i) => [i.item_id, i.quantity, i.price_nis])).toEqual([[101, 20, 12.5], [0, 1, 0], [104, 7, 6], [104, 6, 5.5], [201, 2, 60], [203, 1, 15]]);
      expect(made).toMatchObject({ document_total: 460, comments: "להוציא עד יום ראשון", customer_id: 367, agent_id: 12 });

      // The old number leads to the new quote, and nobody picks twice.
      await page.goto(QUOTE);
      await expect(page).toHaveURL(/q=7750/);
      await expect(t(page, "q-moved")).toContainText("הצעה 7741 הוחלפה בהצעה 7750");
      await expect(t(page, "q-line-1")).toHaveAttribute("data-state", "picked");
      await expect(t(page, "q-line-1")).toContainText("להחזיר למדף: 4");
      await expect(t(page, "q-line-3")).toHaveAttribute("data-state", "picked");
      await expect(page.getByText(`להחזיר למדף: ${PRODUCTS[2].name} × 1`)).toBeVisible();
      await layout(w, "the new quote");
      await shot(w, "17-new-quote-after-correction");
      await page.goto(LIST);
      await expect(t(page, "q-card-7750")).toBeVisible();
      await expect(t(page, "q-card-7741")).toHaveCount(0);
      await w.done();
      await m.done();
    });

    test("rejected with a reason → fixed → submitted again; an approver sets a price", async ({ browser, baseURL }) => {
      const s = new QuotesState();
      const id = await prepared(s);
      const m = await open(browser, baseURL, s, "approver", device);
      await m.page.goto(itemUrl(id));
      await t(m.page, "q-reject-open").click();
      await expect(t(m.page, "q-reject-send")).toBeDisabled();
      await t(m.page, "q-reject-reason").fill("צריך 22 ולא 20");
      await layout(m, "reject");
      await shot(m, "18-reject");
      await t(m.page, "q-reject-send").click();
      await expect(t(m.page, "q-item-msg")).toContainText("הוחזר לעובד");

      const w = await open(browser, baseURL, s, "worker", device);
      await w.page.goto(LIST);
      await expect(t(w.page, "q-mine-badge")).toHaveText("1");
      await w.page.getByRole("button", { name: /התיקונים שלי/ }).click();
      await expect(t(w.page, `q-mine-${id}`)).toContainText("צריך 22 ולא 20");
      await layout(w, "mine, rejected");
      await shot(w, "19-mine-rejected");
      await btn(w.page, "לתקן ולשלוח שוב").click();
      await expect(qty(w.page, 1)).toHaveValue("20");
      await qty(w.page, 1).fill("22");
      await submit(w.page);
      expect(s.last()).toMatchObject({ id, status: "submitted" });
      expect(s.last().lines[0].quantity).toBe(22);

      await m.page.goto(itemUrl(id));
      await btn(m.page, "תיקון לפני האישור").click();
      await btn(t(m.page, "q-e-1"), "שינוי מחיר").click();
      await t(m.page, "q-e-price").fill("11.5");
      await layout(m, "price");
      await shot(m, "20-price");
      await toReview(m.page);
      await expect(t(m.page, "q-diff")).toContainText("מחיר שנקבע ידנית");
      await t(m.page, "q-submit").click();
      await expect(t(m.page, "q-done")).toBeVisible();
      expect(s.last()).toMatchObject({ status: "submitted" });
      expect(s.last().lines[0]).toMatchObject({ price_nis: 11.5, price_source: "manual" });
      await w.done();
      await m.done();
    });

    // ------------------------------------------------------------------ new --

    test("a new quote: customer, products, no price, price changed, duplicate, sent", async ({ browser, baseURL }) => {
      const s = new QuotesState();
      s.settings.writes_enabled = true;
      const x = await open(browser, baseURL, s, "worker", device);
      const { page } = x;
      await page.goto("admin/quotes/?view=new");
      await t(page, "q-to-review").click();
      await expect(t(page, "q-edit-msg")).toContainText("בחרו לקוח");
      await t(page, "q-customer-search").fill("סגורה");
      await expect(page.getByText("לא נמצא לקוח פעיל.")).toBeVisible();
      await t(page, "q-customer-search").fill("בדיקה חולון");
      await expect(t(page, "q-customer-367")).toContainText("הנחה 5%");
      await shot(x, "21-new-customer");
      await t(page, "q-customer-367").click();
      await t(page, "q-to-review").click();
      await expect(t(page, "q-edit-msg")).toContainText("הוסיפו לפחות פריט אחד");
      await scan(page, "6928810168960");
      await expect(t(page, "q-e-added-101")).toBeVisible();
      await t(page, "q-e-added-101").getByTestId("q-e-qty").fill("6");
      await scan(page, "1234567890128");
      await expect(t(page, "q-add-msg")).toContainText("1234567890128");
      await scan(page, "7290000088888"); // has no price
      await expect(t(page, "q-e-added-204")).toContainText("אין מחיר");
      await layout(x, "new");
      await shot(x, "22-new");
      await toReview(page);
      await expect(t(page, "q-missing-price")).toContainText("אפשר לשלוח למנהל, והוא יקבע מחיר לפני האישור.");
      await expect(t(page, "q-submit")).toHaveText("שליחה למנהל, שיקבע מחיר");
      await expect(t(page, "q-submit")).toBeEnabled();
      await layout(x, "review without a price");
      await shot(x, "23-new-missing-price");
      await t(page, "q-back-to-edit").click();
      await t(page, "q-e-added-204").getByRole("button", { name: /^הסרת/ }).click();
      // An added product leaves no line behind, so it can be taken back from here.
      await expect(t(page, "q-gone")).toContainText(PRODUCTS[8].name);
      await expect(t(page, "q-gone")).toBeInViewport();

      // The draft survives a refresh.
      await page.reload();
      await expect(t(page, "q-customer")).toContainText("לקוח בדיקה");
      await expect(t(page, "q-e-added-101").getByTestId("q-e-qty")).toHaveValue("6");
      await toReview(page);
      s.products.find((p) => p.rivhit_id === 101)!.price = 13.5;
      await t(page, "q-submit").click();
      await expect(t(page, "q-edit-msg")).toContainText("המחירים עודכנו");
      await expect(t(page, "q-diff-total")).toContainText("81");
      expect(s.last().status).toBe("draft");
      await t(page, "q-submit").click();
      await expect(t(page, "q-done")).toBeVisible();
      const first = s.last().id;

      await btn(page, "הצעה חדשה נוספת").click();
      await t(page, "q-customer-search").fill("367");
      await t(page, "q-customer-367").click();
      await scan(page, "6928810168960");
      await t(page, "q-e-added-101").getByTestId("q-e-qty").fill("6");
      await toReview(page);
      await expect(t(page, "q-duplicate")).toBeVisible();
      await shot(x, "24-new-duplicate");
      await t(page, "q-back-to-edit").click();
      await t(page, "q-cancel-draft").click();
      await expect.poll(() => s.last().status).toBe("cancelled");

      const m = await open(browser, baseURL, s, "manager", device);
      await m.page.goto(itemUrl(first));
      await expect(t(m.page, "q-approve")).toBeEnabled();
      await expect(t(m.page, "q-duplicate")).toHaveCount(0);
      await shot(m, "25-new-approval");
      await t(m.page, "q-approve").click();
      await expect(t(m.page, "q-item-msg")).toContainText("ההצעה נוצרה ברווחית. המספר: 7750");
      expect(s.rivhit.docs.get(7750)).toMatchObject({ document_total: 81, sort_code: 993, agent_id: 12, customer_id: 367 });
      expect(s.rivhit.calls.filter((c) => c.method === "Document.Cancel")).toHaveLength(0);
      await page.goto("admin/quotes/?view=mine");
      await expect(t(page, `q-mine-${first}`)).toContainText("7750");
      await x.done();
      await m.done();
    });

    // ------------------------------------------------------------- settings --

    test("settings: sending, approval, customers, who may come in; and the stop button", async ({ browser, baseURL }) => {
      const s = new QuotesState();
      const id = await prepared(s);
      s.rpc("approver", "quote_approve", { p_id: id, p_expected_version: 2 });
      const x = await open(browser, baseURL, s, "owner", device);
      const { page } = x;
      await page.goto("admin/quotes/?view=settings");
      await expect(t(page, "q-allowed-367")).toContainText("לקוח בדיקה");
      await layout(x, "settings");
      await shot(x, "26-settings");
      // Turning it on says what goes out, and does nothing until the answer.
      await t(page, "q-writes-on").click();
      await expect(t(page, "q-settings-confirm")).toContainText("תיקון אחד שמחכה יישלח");
      await expect(t(page, "q-settings-confirm")).toContainText("תיקון להצעה 7741");
      await expect(t(page, "q-settings-yes")).toBeInViewport();
      await layout(x, "settings question");
      await shot(x, "27-settings-question", false);
      await btn(page, "לא לשנות").click();
      expect(s.settings.writes_enabled).toBe(false);
      await t(page, "q-writes-on").click();
      await t(page, "q-settings-yes").click();
      await expect(t(page, "q-settings-msg")).toContainText("נשמר");
      expect(s.settings.writes_enabled).toBe(true);
      await expect(t(page, "q-sending-off")).toHaveCount(0);

      await btn(page, "הסרת לקוח 367").click();
      await expect(page.getByText("הרשימה ריקה, ולכן לא נשלח כלום.")).toBeVisible();
      expect(s.settings.allowed_customer_ids).toEqual([]);
      await t(page, "q-customer-search").fill("הצפון");
      await t(page, "q-customer-400").click();
      await t(page, "q-settings-yes").click();
      await expect(t(page, "q-allowed-400")).toBeVisible();
      expect(s.settings.allowed_customer_ids).toEqual([400]);
      await t(page, "q-allow-all").click();
      await expect(t(page, "q-settings-confirm")).toContainText("תיקון להצעה 7741");
      await btn(page, "לא לשנות").click();
      expect(s.settings.allowed_customer_ids).toEqual([400]);
      await t(page, "q-approval-off").click();
      await expect(t(page, "q-approval-off")).toHaveAttribute("aria-pressed", "true");
      expect(s.settings.approval_required).toBe(false);
      await t(page, "q-approval-on").click();
      await expect.poll(() => s.settings.approval_required).toBe(true);

      const counter = t(page, `q-person-${PEOPLE.counter.id}`);
      await expect(t(page, `q-person-${PEOPLE.customer.id}`)).toHaveCount(0);
      await t(page, "q-access-search").fill("יוסי");
      await btn(counter, "מאשר").click();
      await expect(btn(counter, "מאשר")).toHaveAttribute("aria-pressed", "true");
      expect(s.access.get(PEOPLE.counter.id)).toBe("approver");
      await btn(counter, "ללא גישה").click();
      await expect.poll(() => s.access.has(PEOPLE.counter.id)).toBe(false);
      await layout(x, "settings, people");
      await shot(x, "28-settings-people");

      const m = await open(browser, baseURL, s, "approver", device);
      await m.page.goto("admin/quotes/?view=approvals");
      await t(m.page, "q-stop-all").click();
      expect(s.settings.writes_enabled).toBe(true);
      await layout(m, "stop");
      await shot(m, "29-stop");
      await t(m.page, "q-stop-confirm").click();
      await expect(t(m.page, "q-sending-off")).toBeVisible();
      expect(s.settings.writes_enabled).toBe(false);
      await expect(t(m.page, "q-stop-all")).toHaveCount(0);
      expect(newDocs(s)).toEqual([]);
      await x.done();
      await m.done();
    });

    // -------------------------------------------------------------- 163 lines --

    test("163 lines: picked, corrected and sent", async ({ browser, baseURL }) => {
      test.setTimeout(90_000);
      const s = new QuotesState();
      s.settings.writes_enabled = true;
      const x = await open(browser, baseURL, s, "worker", device);
      const { page } = x;
      await page.goto("admin/quotes/?q=7740");
      await expect(t(page, "q-progress")).toHaveText("0/162");
      await layout(x, "163 lines");
      await shot(x, "30-big-quote", false);
      await scan(page, "7290001000163");
      await expect(t(page, "q-line-163")).toHaveAttribute("data-state", "picked");
      await expect(t(page, "q-line-163")).toBeInViewport();
      await shot(x, "31-big-quote-scan", false);
      // Faster than anyone scans, from end to end of the quote.
      for (let i = 1; i <= 61; i += 3) if (i !== 5) await scan(page, `729000${1000000 + i}`);
      await expect(t(page, "q-progress")).toHaveText("22/162");
      await expect.poll(() => s.marks.filter((m) => m.state === "picked").length).toBe(22);

      await still(page);
      await t(page, "q-edit").click();
      await expect(t(page, "q-editor")).toBeVisible();
      await t(page, "q-find-line").fill("דגם 150 ");
      await expect(page.locator('[data-testid^="q-e-"][data-testid$="0"]')).toHaveCount(1);
      await qty(page, 150).fill("20");
      await t(page, "q-find-line").fill("");
      await still(page);
      await t(page, "q-e-2").getByRole("button", { name: /^הסרת/ }).click();
      await toReview(page);
      await expect(t(page, "q-diff")).toContainText("160 שורות בלי שינוי");
      await layout(x, "review of 163 lines");
      await t(page, "q-submit").click();
      await expect(t(page, "q-done")).toBeVisible();
      const m = await open(browser, baseURL, s, "approver", device);
      await m.page.goto(itemUrl(s.last().id));
      await t(m.page, "q-approve").click();
      await expect(t(m.page, "q-item-msg")).toContainText("7750");
      const made = s.rivhit.docs.get(7750)!;
      expect(made.items).toHaveLength(162);
      expect(made.items.find((i) => i.item_id === 1150)!.quantity).toBe(20);
      expect(made.document_total).toBe(s.last().total_nis);
      expect(s.marks.filter((k) => k.quote_number === 7750 && k.state === "picked")).toHaveLength(22);
      await x.done();
      await m.done();
    });

    // ------------------------------------------------------------- problems --

    test("needs attention: two open quotes, what differs, wrong and right resolve, retry", async ({ browser, baseURL }) => {
      const s = new QuotesState();
      s.settings.writes_enabled = true;
      const x = await open(browser, baseURL, s, "approver", device);
      const { page } = x;
      s.rivhit.corrupt = (d) => { d.items[0].price_nis = 13.5; };
      const first = await prepared(s);
      await page.goto(itemUrl(first));
      await t(page, "q-approve").click();
      await expect(t(page, "q-two-open")).toContainText("7741 ו-7750");
      expect(s.rivhit.docs.get(7741)!.is_cancelled).toBe(false); // never without a matching new one
      await t(page, "q-last-error").getByText("מה שונה").click();
      await expect(t(page, "q-last-error")).toContainText("שורה 1, מחיר: אושר ₪12.50, ברווחית ₪13.50");
      await t(page, "q-resolve-open").click();
      await expect(t(page, "q-resolve-send")).toBeDisabled();
      await layout(x, "needs attention");
      await shot(x, "32-needs-attention");
      await page.getByRole("radio", { name: /ההצעה החדשה \(7750\) נשארת/ }).check();
      await t(page, "q-resolve-note").fill("בדקתי");
      await t(page, "q-resolve-send").click();
      await expect(t(page, "q-item-msg")).toContainText("יש לבטל ברווחית את הצעה 7741");
      expect(s.last().status).toBe("needs_attention");
      await shot(x, "33-resolve-mismatch");
      await page.goto("admin/quotes/?view=approvals");
      await expect(t(page, "q-group-problems")).toContainText("שתי הצעות פתוחות: 7741 ו-7750");
      await layout(x, "problems");
      await shot(x, "34-problems");
      const w = await open(browser, baseURL, s, "worker", device);
      await w.page.goto("admin/quotes/?view=mine");
      await expect(t(w.page, `q-mine-${first}`)).toContainText("שתי הצעות פתוחות");
      await w.page.goto(EDIT);
      await expect(t(w.page, "q-stop")).toContainText("דורש טיפול");

      await t(page, `q-pending-${first}`).click();
      expect(s.cancelInRivhit(7750)).toBe(7751); // with our marker on it, like the quote it cancels
      await t(page, "q-resolve-open").click();
      await page.getByRole("radio", { name: /ההצעה הישנה \(7741\) נשארת/ }).check();
      await t(page, "q-resolve-note").fill("ביטלתי את החדשה");
      await t(page, "q-resolve-send").click();
      await expect(t(page, "q-item-msg")).toContainText("ההצעה הישנה היא התקפה");
      expect(s.last()).toMatchObject({ status: "cancelled", resolve_note: "ביטלתי את החדשה" });

      // The person repairs the new document in Rivhit, and "try again" finishes it.
      const second = await prepared(s, 19);
      await page.goto(itemUrl(second));
      await t(page, "q-approve").click();
      await expect(t(page, "q-two-open")).toBeVisible();
      s.rivhit.corrupt = null;
      s.editInRivhit(7752, (d) => { d.items[0].price_nis = 12.5; });
      await t(page, "q-retry").click();
      await expect(t(page, "q-item-msg")).toContainText("הושלם. ההצעה החדשה ברווחית: 7752");
      expect(newDocs(s)).toEqual([7750, 7752]);
      await x.done();
      await w.done();
    });
  });
}

// ======================================================= when things go wrong

test.describe("picking without a network, and with other people", () => {
  test("offline: marks, scans and a note wait on the phone, survive a refresh, and go out once", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    await pieceByPiece(x);
    const { page } = x;
    await page.goto(QUOTE);
    await expect(t(page, "q-line-1")).toBeVisible();
    x.net.offline = true;
    await btn(t(page, "q-line-4"), "לוקט").click();
    await btn(t(page, "q-line-3"), "חסר").click();
    for (let i = 0; i < 3; i++) await scan(page, "6928810168960");
    await writeNote(page, "כתבתי בלי רשת");
    await expect(t(page, "q-waiting")).toContainText("4 סימונים ממתינים לשליחה");
    await expect(t(page, "q-line-4")).toContainText("ממתין לשליחה");
    await layout(x, "offline");
    await shot(x, "35-offline-marks", false);
    expect(s.marks).toEqual([]);

    // Left, and opened again in another view with the network back.
    await page.goto("catalog/");
    x.net.offline = false;
    await page.goto(LIST);
    await expect.poll(() => s.marks.map((m) => [m.line, m.state, m.picked_qty]).sort()).toEqual([[1, "partial", 3], [3, "missing", 0], [4, "picked", 1]]);
    await expect.poll(() => s.quotes.get(7741)!.note).toBe("כתבתי בלי רשת");
    expect(s.marks.every((m) => m.version === 1)).toBe(true);
    await expect(t(page, "q-waiting-quotes")).toHaveCount(0);
    await x.done();
  });

  test("the answer is lost after the mark was saved: no conflict, nothing twice", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    await x.page.goto(QUOTE);
    await expect(t(x.page, "q-line-1")).toBeVisible();
    x.net.loseAnswer = ["quote_mark_line"];
    await btn(t(x.page, "q-line-1"), "לוקט").click();
    await expect(t(x.page, "q-waiting")).toBeVisible();
    await expect(t(x.page, "q-waiting")).toHaveCount(0, { timeout: 10_000 });
    expect(s.mark(7741, 1)).toMatchObject({ state: "picked", version: 1 });
    await expect(t(x.page, "q-conflict")).toHaveCount(0);
    expect(s.events.filter((e) => e.kind === "line_marked")).toHaveLength(1);
    await x.done();
  });

  test("two workers mark the same line: both values are shown and one is chosen", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await page.goto(QUOTE);
    await expect(t(page, "q-line-1")).toBeVisible();
    x.net.offline = true;
    await btn(t(page, "q-line-1"), "לוקט").click();
    await btn(t(page, "q-line-3"), "לוקט").click();
    const other = { p_number: 7741, p_note: null, p_expected_version: 0 };
    s.rpc("worker2", "quote_mark_line", { ...other, p_line: 1, p_item_id: 101, p_line_quantity: 24, p_state: "partial", p_picked_qty: 10 });
    s.rpc("worker2", "quote_mark_line", { ...other, p_line: 3, p_item_id: 102, p_line_quantity: 3, p_state: "missing", p_picked_qty: 0 });
    x.net.offline = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(t(page, "q-conflict")).toHaveCount(2);
    const one = t(page, "q-line-1");
    await expect(one).toContainText("בינתיים יש לשורה הזאת גם סימון של משה פרץ. מה נכון?");
    await expect(one).toContainText("הסימון שלכם: לוקט");
    await expect(one).toContainText("הסימון של משה פרץ: 10 מתוך 24");
    await expect(page.locator("#main-content")).not.toContainText("שרת");
    await layout(x, "conflict");
    await shot(x, "36-mark-conflict");
    expect(s.mark(7741, 1)!.picked_qty).toBe(10); // nothing was overwritten yet
    await still(page);
    await btn(one, "הסימון שלי נכון").click();
    await still(page); // the question goes, and the next card comes up under his finger
    await btn(t(page, "q-line-3"), "הסימון של משה פרץ נכון").click();
    await expect.poll(() => s.mark(7741, 1)).toMatchObject({ state: "picked", picked_qty: 24, version: 2 });
    await expect(t(page, "q-line-3")).toHaveAttribute("data-state", "missing");
    expect(s.mark(7741, 3)!.marked_name).toBe("משה פרץ");
    await x.done();
  });

  test("what another worker marks shows up by itself", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const a = await open(browser, baseURL, s, "worker");
    const b = await open(browser, baseURL, s, "worker2");
    await a.page.goto(QUOTE);
    await b.page.goto(QUOTE);
    await btn(t(b.page, "q-line-5"), "לוקט").click();
    await expect.poll(() => s.mark(7741, 5)?.state).toBe("picked");
    await lookAgain(a.page);
    await expect(t(a.page, "q-line-5")).toContainText("משה פרץ");
    await a.done();
    await b.done();
  });

  test("the quote was replaced while marks waited: they are listed, never put on the new one", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.settings.writes_enabled = true;
    const x = await open(browser, baseURL, s, "worker2");
    const { page } = x;
    await page.goto(QUOTE);
    await expect(t(page, "q-line-1")).toBeVisible();
    x.net.offline = true;
    await btn(t(page, "q-line-1"), "לוקט").click();
    const id = await prepared(s);
    s.rpc("approver", "quote_approve", { p_id: id, p_expected_version: 2 });
    await s.callEdge("approver", { action: "send", correction_id: id });
    expect(s.quotes.get(7741)!.replaced_by).toBe(7750);
    x.net.offline = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page).toHaveURL(/q=7750/);
    await expect(t(page, "q-moved")).toBeVisible();
    await expect(t(page, "q-failed-marks")).toContainText(PRODUCTS[0].name);
    await expect(t(page, "q-line-1")).toHaveAttribute("data-state", "none");
    await layout(x, "replaced");
    await shot(x, "37-replaced", false);
    expect(s.marks).toEqual([]);
    await x.done();
  });

  test("the quote changed or was cancelled in Rivhit: dropped marks are listed, picking closes", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await page.goto(QUOTE);
    await btn(t(page, "q-line-1"), "לוקט").click();
    await btn(t(page, "q-line-5"), "לוקט").click();
    await expect.poll(() => s.marks.length).toBe(2);
    // A line is put first (so 5 becomes 6), and the first one's quantity changes.
    s.editInRivhit(7741, (d) => { d.items[0].quantity = 30; d.items.unshift(item(0, 105, PRODUCTS[4].name, 2, 12)); d.items.forEach((i, n) => { i.line = n + 1; }); });
    await page.reload();
    await expect(t(page, "q-dropped-marks")).toContainText("שורה 1");
    await expect(t(page, "q-line-6")).toHaveAttribute("data-state", "picked");
    await expect(t(page, "q-line-2")).toHaveAttribute("data-state", "none");
    await layout(x, "dropped marks");
    await shot(x, "38-dropped-marks", false);

    s.cancelInRivhit(7741);
    await page.reload();
    await expect(page.getByText("בוטלה", { exact: true })).toBeVisible();
    await expect(t(page, "q-cancelled")).toBeVisible();
    await expect(t(page, "inv-scan-input")).toBeHidden(); // it still listens, to say that a scan does not count
    await expect(btn(t(page, "q-line-2"), "לוקט")).toHaveCount(0);
    await expect(t(page, "q-edit")).toHaveCount(0);
    await page.goto(EDIT);
    await expect(t(page, "q-stop")).toContainText("בוטלה ברווחית");
    await x.done();
  });

  test("Rivhit is down: the saved copy can still be picked", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    await s.callEdge("worker", { action: "details", number: 7741 });
    s.forgetCopy(7741);
    s.rivhit.down = true;
    const x = await open(browser, baseURL, s, "worker");
    await x.page.goto(QUOTE);
    await expect(x.page.getByText("לא הצלחנו לבדוק מול רווחית")).toBeVisible();
    await btn(t(x.page, "q-line-4"), "לוקט").click();
    await expect.poll(() => s.mark(7741, 4)?.state).toBe("picked");
    await shot(x, "39-rivhit-down", false);
    // A quote whose lines were never loaded says so, and recovers.
    await x.page.goto("admin/quotes/?q=7739");
    await expect(x.page.getByText("שורות ההצעה עוד לא נטענו מרווחית.")).toBeVisible();
    s.rivhit.down = false;
    await btn(x.page, "נסו שוב").first().click();
    await expect(t(x.page, "q-line-1")).toBeVisible();
    await x.done();
  });
});

test.describe("editing: the lock and the draft", () => {
  test("own lock is renewed and released; a foreign one blocks; an expired one does not; an approver may release", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const a = await open(browser, baseURL, s, "worker");
    await a.page.clock.install();
    await openEditor(a.page);
    expect(s.quotes.get(7741)).toMatchObject({ lock_user: PEOPLE.worker.id, lock_name: "דנה לוי" });
    const before = s.countOf("quote_lock", "worker");
    await a.page.clock.fastForward(61_000);
    await expect.poll(() => s.countOf("quote_lock", "worker")).toBeGreaterThan(before);

    const b = await open(browser, baseURL, s, "worker2");
    await b.page.goto(LIST);
    await expect(t(b.page, "q-card-7741")).toContainText("בעריכה אצל דנה לוי");
    await b.page.goto(EDIT);
    await expect(t(b.page, "q-stop")).toContainText("ההצעה בעריכה אצל דנה לוי");
    await expect(btn(b.page, "שחרור הנעילה")).toHaveCount(0);
    await layout(b, "locked");
    await shot(b, "40-locked", false);
    // Picking is not editing: it goes on.
    await b.page.goto(QUOTE);
    await btn(t(b.page, "q-line-4"), "לוקט").click();
    await expect.poll(() => s.mark(7741, 4)?.state).toBe("picked");

    // Dana's phone died. After three minutes the next one gets in.
    s.advance(181_000);
    await openEditor(b.page);
    expect(s.quotes.get(7741)!.lock_name).toBe("משה פרץ");
    // Dana comes back: her screen says so, and does not let her save.
    await a.page.clock.fastForward(61_000);
    await expect(t(a.page, "q-lock-lost")).toContainText("משה פרץ");
    await expect(t(a.page, "q-to-review")).toBeDisabled();
    await shot(a, "41-lock-lost", false);

    const m = await open(browser, baseURL, s, "approver");
    await m.page.goto(EDIT);
    await btn(m.page, "שחרור הנעילה").click();
    await expect(t(m.page, "q-editor")).toBeVisible();
    expect(m.dialogs.seen.at(-1)).toContain("לא יוכל לשמור");
    await btn(m.page, "חזרה להצעה 7741").click();
    await expect.poll(() => s.quotes.get(7741)!.lock_until).toBeNull();
    await a.done();
    await b.done();
    await m.done();
  });

  test("the draft survives a refresh, an outage and a lost answer; the server gets it once", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    await qty(page, 1).fill("20");
    await page.reload();
    await expect(qty(page, 1)).toHaveValue("20");

    x.net.offline = true;
    await qty(page, 3).fill("2");
    await t(page, "q-to-review").click();
    await expect(t(page, "q-edit-msg")).toContainText("השינויים שמורים במכשיר");
    await btn(page, "חזרה להצעה 7741").click();
    await t(page, "q-edit").click();
    await expect(t(page, "q-offline")).toBeVisible();
    await expect(qty(page, 1)).toHaveValue("20");
    await expect(qty(page, 3)).toHaveValue("2");
    await layout(x, "offline edit");
    await shot(x, "42-offline-edit", false);
    expect(s.corrections).toEqual([]);

    x.net.offline = false;
    x.net.loseAnswer = ["quote_save_correction", "quote_submit"];
    await t(page, "q-to-review").click();
    await expect(t(page, "q-edit-msg")).toContainText("אין חיבור");
    expect(s.corrections).toHaveLength(1);
    await toReview(page);
    expect(s.last()).toMatchObject({ version: 1, status: "draft" });
    await t(page, "q-submit").click();
    await expect(t(page, "q-edit-msg")).toContainText("אין חיבור");
    expect(await drafts(page)).toHaveLength(1); // kept until the submit is confirmed
    await t(page, "q-submit").click();
    await expect(t(page, "q-done")).toBeVisible();
    expect(await drafts(page)).toEqual([]);
    expect(s.corrections).toHaveLength(1);
    expect(s.last()).toMatchObject({ version: 2, status: "submitted" });
    expect(s.last().lines.map((l) => l.quantity)).toEqual([20, 1, 2, 1, 12, 6]);
    expect(s.events.filter((e) => e.kind === "submitted")).toHaveLength(1);
    await x.done();
  });

  test("two devices on one draft; a correction someone else has open; cancelling", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const one = await open(browser, baseURL, s, "worker");
    const two = await open(browser, baseURL, s, "worker");
    await openEditor(one.page);
    await qty(one.page, 1).fill("19");
    await t(one.page, "q-save-draft").click();
    await expect(t(one.page, "q-edit-msg")).toContainText("נשמר");
    await openEditor(two.page);
    await expect(qty(two.page, 1)).toHaveValue("19");
    await qty(two.page, 1).fill("18");
    await t(two.page, "q-save-draft").click();
    await expect(t(two.page, "q-edit-msg")).toContainText("נשמר");
    await qty(one.page, 1).fill("17");
    await t(one.page, "q-to-review").click();
    await expect(t(one.page, "q-draft-conflict")).toBeVisible();
    await layout(one, "draft conflict");
    await shot(one, "43-draft-conflict");
    await t(one.page, "q-keep-mine").click();
    await toReview(one.page);
    expect(s.last().lines[0].quantity).toBe(17);

    s.advance(181_000);
    const b = await open(browser, baseURL, s, "worker2");
    await b.page.goto(EDIT);
    await expect(t(b.page, "q-stop")).toContainText("כבר יש תיקון פתוח של דנה לוי להצעה הזאת. המצב: טיוטה");
    await t(one.page, "q-back-to-edit").click();
    await t(one.page, "q-cancel-draft").click();
    await expect.poll(() => s.last().status).toBe("cancelled");
    await expect.poll(() => drafts(one.page)).toEqual([]);
    await openEditor(b.page);
    await one.done();
    await two.done();
    await b.done();
  });

  test("bad values are marked and cannot be sent; nothing changed; a quote that cannot be copied", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    await t(page, "q-to-review").click();
    await expect(t(page, "q-edit-msg")).toContainText("לא שיניתם כלום");
    for (const v of ["0", "-1", "1.234", "abc", ""]) {
      await qty(page, 1).fill(v);
      await expect(qty(page, 1)).toHaveAttribute("aria-invalid", "true");
    }
    await t(page, "q-to-review").click();
    await expect(t(page, "q-edit-msg")).toContainText("לא תקינים");
    await shot(x, "44-bad-quantity", false);
    // A scan that lands in the quantity is a scan.
    await qty(page, 1).fill("20");
    await qty(page, 5).focus();
    await keys(page, "6987544151517");
    await expect(t(page, "q-e-added-202")).toBeVisible();
    await expect(qty(page, 5)).toHaveValue("12");
    expect(s.corrections).toEqual([]);

    s.editInRivhit(7739, (d) => { d.discount_percent = 5; });
    await page.goto("admin/quotes/?q=7739");
    await expect(page.getByText("אי אפשר לתקן כאן: יש בהצעה הנחה כללית")).toBeVisible();
    await expect(t(page, "q-edit")).toBeDisabled();
    await page.goto("admin/quotes/?q=7739&view=edit");
    await expect(t(page, "q-stop")).toContainText("יש בהצעה הנחה כללית");
    await x.done();
  });

  test("the source changed: before the save, after the save, and at the approval", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.settings.writes_enabled = true;
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    await qty(page, 1).fill("20");
    await qty(page, 5).fill("9");
    s.editInRivhit(7741, (d) => { d.items[4].quantity = 10; });
    await t(page, "q-to-review").click();
    await expect(t(page, "q-rebase")).toBeVisible();
    await expect(t(page, "q-unmatched")).toContainText("השורה הזאת השתנתה ברווחית. בדקו אותה ותקנו ידנית אם צריך.");
    await expect(t(page, "q-unmatched")).toContainText("ביקשתם כמות 9 במקום 12");
    await layout(x, "rebase");
    await shot(x, "45-rebase");
    expect(s.corrections).toEqual([]);
    await t(page, "q-rebase-accept").click();
    await expect(qty(page, 1)).toHaveValue("20");
    await expect(qty(page, 5)).toHaveValue("10");
    await toReview(page);

    s.editInRivhit(7741, (d) => { d.items[3].quantity = 2; });
    await t(page, "q-back-to-edit").click();
    await t(page, "q-to-review").click();
    await t(page, "q-rebase-accept").click();
    await submit(page);
    expect(s.last().base_snapshot!.items[3].quantity).toBe(2);

    s.editInRivhit(7741, (d) => { d.comments = "הלקוח ביקש דחוף"; });
    const m = await open(browser, baseURL, s, "approver");
    await m.page.goto(itemUrl(s.last().id));
    await expect(t(m.page, "q-source-changed")).toContainText("ההצעה השתנתה ברווחית");
    await expect(t(m.page, "q-approve")).toHaveCount(0);
    await layout(m, "source changed");
    await shot(m, "46-source-changed");
    await btn(m.page, "עדכון התיקון לפי ההצעה המעודכנת").click();
    await t(m.page, "q-rebase-accept").click();
    await submit(m.page);
    await expect(t(m.page, "q-done-sent")).toContainText("המספר החדש ברווחית: 7750");
    expect(s.rivhit.docs.get(7750)!.comments).toBe("הלקוח ביקש דחוף");
    await x.done();
    await m.done();
  });

  test("the source took over the change, and only a comment typed after the save is left", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    await qty(page, 1).fill("20");
    await t(page, "q-save-draft").click();
    await expect(t(page, "q-edit-msg")).toContainText("נשמר");
    await t(page, "q-comments").fill("להתקשר לפני המשלוח");
    s.editInRivhit(7741, (d) => { d.items[0].quantity = 20; });
    await t(page, "q-to-review").click();
    await t(page, "q-rebase-accept").click();
    await submit(page);
    expect(s.last()).toMatchObject({ status: "submitted", comments: "להתקשר לפני המשלוח" });
    await x.done();
  });
});

test.describe("odd data, small screens and impatient fingers", () => {
  test("320 px, texts without a space, part of a unit, no such quote, no camera", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.editInRivhit(7741, (d) => {
      d.customer_name = "חברה".repeat(30);
      d.comments = "x".repeat(300);
      d.items[0].description = "א".repeat(140);
      d.items[1].description = "=".repeat(120);
      d.items[2].quantity = 2.5;
      d.items[3].quantity = 100_000;
    });
    const x = await open(browser, baseURL, s, "owner");
    await pieceByPiece(x);
    const { page } = x;
    await page.setViewportSize({ width: 320, height: 568 });
    for (const [url, ready] of [[LIST, "q-card-7741"], [EDIT, "q-e-1"], ["admin/quotes/?view=new", "q-editor"], ["admin/quotes/?view=approvals", "q-group-waiting"], ["admin/quotes/?view=settings", "q-allowed-367"], [QUOTE, "q-line-1"]]) {
      await page.goto(url);
      await expect(t(page, ready)).toBeVisible();
      await layout(x, `320 px: ${url}`);
    }
    // 2.5 units take three scans, and not a fourth.
    for (const want of ["1 מתוך 2.5", "2 מתוך 2.5", "2.5 מתוך 2.5", "כבר לוקטו כל ה־2.5, לא לשים שוב"]) {
      await scan(page, "012345678905");
      await expect(t(page, "q-scan-msg")).toContainText(want);
    }
    await expect.poll(() => s.mark(7741, 3)).toMatchObject({ state: "picked", picked_qty: 2.5 });
    await still(page);
    await btn(page, "סריקה במצלמה").click();
    await expect(page.getByText(/אפשר להמשיך עם סורק ברקודים/)).toBeVisible();
    await page.goto("admin/quotes/?q=999999");
    await expect(page.getByRole("alert").filter({ hasText: "הצעה 999999 לא נמצאה ברווחית." })).toBeVisible();
    await x.done();
  });

  test("double taps send once; a refresh without the server loses nothing", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.settings.writes_enabled = true;
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    await qty(page, 1).fill("20");
    x.net.offline = true;
    await page.reload();
    // Let in before on this device: the saved draft opens without the server too.
    await expect(qty(page, 1)).toHaveValue("20");
    await expect(t(page, "q-offline")).toBeVisible();
    x.net.offline = false;
    await page.reload();
    await expect(qty(page, 1)).toHaveValue("20");
    await t(page, "q-to-review").dblclick();
    await expect(t(page, "q-review")).toBeVisible();
    await t(page, "q-submit").dblclick();
    await expect(t(page, "q-done")).toBeVisible();
    expect(s.last()).toMatchObject({ status: "submitted", version: 2 });
    const m = await open(browser, baseURL, s, "approver");
    await m.page.goto(itemUrl(s.last().id));
    await t(m.page, "q-approve").dblclick();
    await expect(t(m.page, "q-item-msg")).toContainText("הושלם");
    expect(newDocs(s)).toEqual([7750]);
    await x.done();
    await m.done();
  });

  test("the answer to an approval is on the screen, also in a long correction", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    await s.callEdge("worker", { action: "details", number: 7740 });
    const q = s.quotes.get(7740)!;
    const id = "30000000-0000-4000-8000-000000000001";
    s.rpc("worker", "quote_save_correction", {
      p_id: id, p_kind: "correction", p_source_number: 7740, p_customer_id: null, p_comments: null, p_reason: null, p_base_hash: q.details_hash, p_expected_version: 0,
      p_lines: q.details!.items.map((i) => ({ src_line: i.line, item_id: i.item_id, quantity: i.item_id && i.line < 15 ? 30 : i.quantity, price_nis: null })),
    });
    s.rpc("worker", "quote_submit", { p_id: id, p_expected_version: 1 });
    const x = await open(browser, baseURL, s, "approver");
    await x.page.goto(itemUrl(id));
    x.net.fail.quote_approve = { status: 503 };
    await t(x.page, "q-approve").click();
    await expect(t(x.page, "q-item-msg")).toContainText("השרת לא ענה");
    await expect(t(x.page, "q-item-msg")).toBeInViewport({ timeout: 2_000 });
    // The same for the good answer. While sending is off the reason is said once.
    x.net.fail = {};
    await t(x.page, "q-approve").click();
    await expect(t(x.page, "q-item-msg")).toContainText("האישור שמור. השליחה לרווחית כבויה");
    await expect(t(x.page, "q-item-msg")).toBeInViewport({ timeout: 2_000 });
    await expect(t(x.page, "q-last-error")).toHaveCount(0);
    await x.done();
  });
});

test.describe("sending", () => {
  test("whoever approves changes a quote that went out with one press, his own and one that a worker sent him", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.settings.writes_enabled = true;
    const x = await open(browser, baseURL, s, "approver"), { page } = x;
    await openEditor(page);
    await qty(page, 1).fill("20");
    await toReview(page);
    await expect(t(page, "q-submit")).toHaveText("שליחה לרווחית");
    await t(page, "q-submit").dblclick();
    await expect(t(page, "q-done-sent")).toContainText("ההצעה שונתה. המספר החדש ברווחית: 7750. הצעה 7741 הישנה בוטלה.");
    expect(newDocs(s)).toEqual([7750]);
    expect(s.last()).toMatchObject({ status: "done", approved_by: PEOPLE.approver.id });
    await btn(page, "להצעה 7750").click();
    await expect(page).toHaveURL(/q=7750/);

    // The approval has no answer: nothing is lost, it waits for him in the approvals.
    await openEditor(page, EDIT.replace("7741", "7740"));
    await qty(page, 1).fill("7");
    await toReview(page);
    x.net.fail.quote_approve = { status: 503 };
    await t(page, "q-submit").click();
    await expect(t(page, "q-done")).toContainText("נשלח לאישור");
    expect(s.last().status).toBe("submitted");
    x.net.fail = {};
    await btn(page, "לאישור עכשיו").click();
    await t(page, "q-approve").click();
    await expect(t(page, "q-item-msg")).toContainText("הושלם");
    expect(newDocs(s)).toHaveLength(2);
    await x.done();
  });

  test("sending is off: approved and waiting, withdrawn, approved again, then the server sends by itself", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const id = await prepared(s);
    const x = await open(browser, baseURL, s, "approver");
    const { page } = x;
    await page.goto(itemUrl(id));
    await expect(t(page, "q-approve")).toHaveText("אישור (יישלח כשהשליחה תודלק)");
    await t(page, "q-approve").click();
    await expect(t(page, "q-item-msg").or(t(page, "q-last-error")).first()).toContainText("השליחה לרווחית כבויה");
    await shot(x, "47-approved-off");
    expect(s.last()).toMatchObject({ status: "approved", attempts: 0, approved_name: "רונית כהן" });
    await t(page, "q-withdraw").click();
    await expect(t(page, "q-item-msg")).toContainText("האישור בוטל");
    expect(s.last().status).toBe("submitted");
    await t(page, "q-approve").click();
    await expect.poll(() => s.last().status).toBe("approved");
    await expect(t(page, "q-withdraw")).toBeEnabled();
    await s.cron();
    expect(s.rivhit.calls.filter((c) => c.method.startsWith("Document.New"))).toEqual([]);

    s.settings.writes_enabled = true;
    s.env = "off"; // the server's own switch wins
    await s.cron();
    expect(newDocs(s)).toEqual([]);
    s.env = "";
    await s.cron();
    expect(s.last().status).toBe("done");
    await page.reload();
    await expect(page.getByText("הושלם")).toBeVisible();
    await x.done();
  });

  test("no answer from Rivhit: the made document is found; an unmade one is sent again; never two", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.settings.writes_enabled = true;
    const x = await open(browser, baseURL, s, "approver");
    const { page } = x;
    // It was made, only the answer was lost.
    await page.goto(itemUrl(await prepared(s)));
    s.rivhit.faults = { "Document.New": "lost_after" };
    await t(page, "q-approve").click();
    await expect(t(page, "q-item-msg")).toContainText("הושלם. ההצעה החדשה ברווחית: 7750");
    expect(newDocs(s)).toEqual([7750]);

    // It was not made.
    s.addQuote(7741, { ...s.rivhit.docs.get(7741)!, is_cancelled: false, is_closed: false });
    s.quotes.get(7741)!.replaced_by = null;
    s.forgetCopy(7741);
    await page.goto(itemUrl(await prepared(s)));
    s.rivhit.faults = { "Document.New": "lost_before" };
    await t(page, "q-approve").click();
    await expect(t(page, "q-last-error")).toContainText("לא ברור אם ההצעה החדשה נוצרה. ניסיון 1 מתוך 5");
    await layout(x, "unknown");
    await shot(x, "48-unknown");
    expect(s.last().status).toBe("unknown");
    s.rivhit.faults = {};
    await t(page, "q-send-now").click();
    await expect(t(page, "q-item-msg")).toContainText("הושלם. ההצעה החדשה ברווחית: 7752");
    expect(newDocs(s)).toEqual([7750, 7752]);
    await x.done();
  });

  test("refused by Rivhit: no document, try again, or open it for editing", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.settings.writes_enabled = true;
    s.rivhit.faults = { "Document.New:check": "refuse" };
    const id = await prepared(s);
    const x = await open(browser, baseURL, s, "approver");
    const { page } = x;
    await page.goto(itemUrl(id));
    await t(page, "q-approve").click();
    await expect(t(page, "q-item-msg")).toContainText("הפריט חסום למכירה");
    await layout(x, "failed");
    await shot(x, "49-failed");
    expect(newDocs(s)).toEqual([]);
    await t(page, "q-retry").click();
    await expect.poll(() => s.rivhit.calls.filter((c) => c.method === "Document.New:check").length).toBe(2);
    await expect.poll(() => s.last().status).toBe("failed");
    await t(page, "q-reopen-failed").click();
    await expect(t(page, "q-editor")).toBeVisible();
    await qty(page, 1).fill("21");
    // Refused again, now with the same press that approved it: he reads it, and finds it in the approvals.
    await submit(page);
    await expect(t(page, "q-done-sent")).toContainText("זה לא עבר לרווחית כמו שצריך");
    expect(newDocs(s)).toEqual([]);
    s.rivhit.faults = {};
    await btn(page, "למעקב").click();
    await t(page, "q-retry").click();
    await expect(t(page, "q-item-msg")).toContainText("הושלם");
    expect(s.rivhit.docs.get(7750)!.items[0].quantity).toBe(21);
    await x.done();
  });

  test("the old quote would not cancel: two open quotes until it does", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.settings.writes_enabled = true;
    s.rivhit.faults = { "Document.Cancel": "ignore" };
    const id = await prepared(s);
    const x = await open(browser, baseURL, s, "manager");
    await x.page.goto(itemUrl(id));
    await t(x.page, "q-approve").click();
    await expect(t(x.page, "q-two-open")).toContainText("7741 ו-7750");
    expect(s.last()).toMatchObject({ status: "created", new_number: 7750 });
    // "keep the new one" by hand: cancelled in Rivhit, and only then marked here.
    s.cancelInRivhit(7741);
    await t(x.page, "q-resolve-open").click();
    await x.page.getByRole("radio", { name: /החדשה \(7750\) נשארת/ }).check();
    await t(x.page, "q-resolve-note").fill("ביטלתי את 7741");
    await t(x.page, "q-resolve-send").click();
    await expect(t(x.page, "q-item-msg")).toContainText("ההצעה החדשה היא התקפה");
    expect(s.last()).toMatchObject({ status: "done", resolve_note: "ביטלתי את 7741" });
    expect(s.quotes.get(7741)!.replaced_by).toBe(7750);
    expect(newDocs(s)).toEqual([7750]);
    await x.done();
  });

  test("no answer to the cancel: asking again and again never cancels twice, and nothing is closed too early", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.settings.writes_enabled = true;
    s.rivhit.faults = { "Document.Cancel": "late" };
    const first = await prepared(s);
    const x = await open(browser, baseURL, s, "approver");
    const { page } = x;
    const cancels = () => s.rivhit.calls.filter((c) => c.method === "Document.Cancel").length;
    await page.goto(itemUrl(first));
    await t(page, "q-approve").click();
    await expect(t(page, "q-two-open")).toContainText("7741 ו-7750");
    await expect(t(page, "q-last-error")).toContainText("רווחית לא אישרה שההצעה הישנה בוטלה. ניסיון 1 מתוך 5. ננסה שוב לבד. בינתיים לא לבטל אותה ביד.");
    for (let i = 0; i < 2; i++) {
      await t(page, "q-send-now").click();
      await expect(t(page, "q-item").getByText(/מחכים 2 דקות ובודקים שוב/)).toBeVisible();
      await expect(t(page, "q-send-now")).toBeEnabled();
      await s.cron();
    }
    await layout(x, "waiting for the cancel");
    await shot(x, "51-cancel-wait");
    expect(s.last()).toMatchObject({ status: "created", attempts: 1, last_error: "CANCEL_WAIT" });
    s.advance(110_000); // it has arrived
    await t(page, "q-send-now").click();
    await expect(t(page, "q-item-msg")).toContainText("הושלם. ההצעה החדשה ברווחית: 7750");
    expect([cancels(), s.reversalsOf(7741)]).toEqual([1, 1]);

    // The new quote is corrected as well, and this time someone cancels it by hand while our cancel is on its way.
    const second = await prepared(s, 18, 7750);
    await page.goto(itemUrl(second));
    await t(page, "q-approve").click();
    await expect(t(page, "q-two-open")).toContainText("7750 ו-7752");
    s.cancelInRivhit(7752);
    await t(page, "q-resolve-open").click();
    await t(page, "q-resolve-note").fill("ביטלתי את החדשה");
    const choose = async (name: RegExp, answer: string) => {
      await page.getByRole("radio", { name }).check();
      await t(page, "q-resolve-send").click();
      await expect(t(page, "q-item-msg")).toContainText(answer);
    };
    await choose(/ההצעה הישנה \(7750\) נשארת/, "יש לחכות 2 דקות ולנסות שוב");
    s.advance(130_000);
    await choose(/ההצעה הישנה \(7750\) נשארת/, "שתי ההצעות מבוטלות ברווחית");
    await layout(x, "both cancelled");
    await shot(x, "52-both-cancelled");
    await choose(/אף אחת לא נשארת/, "✓ נסגר. שתי ההצעות מבוטלות.");
    expect(s.last()).toMatchObject({ status: "cancelled", new_number: 7752 });
    expect([cancels(), s.reversalsOf(7750), newDocs(s)]).toEqual([2, 1, [7750, 7752]]);
    await x.done();
  });

  for (const device of ["phone", "desktop"] as const) {
    test(`${device}: the document a cancel leaves in Rivhit is never offered; by its number it opens as what it is`, async ({ browser, baseURL }) => {
      const s = new QuotesState();
      s.settings.writes_enabled = true;
      const id = await prepared(s);
      s.rpc("approver", "quote_approve", { p_id: id, p_expected_version: 2 });
      await s.cron();
      expect(s.last()).toMatchObject({ status: "done", new_number: 7750 });
      expect(s.rivhit.docs.get(7750)!.customer_name).toBe("לקוח בדיקה בע״מ"); // not doubled
      s.advance(60_000);
      const x = await open(browser, baseURL, s, "worker", device);
      const { page } = x;
      await page.goto(LIST);
      await btn(page, "רענון מרווחית").click();
      await expect(page.getByText("הרשימה עודכנה מרווחית.")).toBeVisible();
      expect(s.quotes.get(7751)).toMatchObject({ is_closed: true, is_cancelled: false });
      for (const filter of ["פתוחות", "הכול", "בוטלו"]) {
        await btn(page, filter).click();
        await expect(page.getByRole("status").filter({ hasText: /הצעות|הצעה אחת/ })).toBeVisible();
        await expect(t(page, "q-card-7751")).toHaveCount(0);
      }
      await t(page, "q-search").fill("7751");
      await btn(page, "לחפש ברווחית").click();
      await expect(page).toHaveURL(/q=7751/);
      await expect(t(page, "q-reversal")).toContainText("זו לא הצעת מחיר");
      await expect(t(page, "q-line-1")).toBeVisible();
      await expect(page.getByRole("status").filter({ hasText: "בודק מול רווחית" })).toHaveCount(0);
      for (const what of [t(page, "inv-scan-input"), t(page, "q-edit"), t(page, "q-progress"), btn(page, "לוקט"), page.getByRole("region", { name: "הערה להצעה" }), page.getByRole("region", { name: "מצב ההצעה" })]) await expect(what).toHaveCount(0);
      await layout(x, "a reversal");
      await shot(x, "53-reversal");
      await page.goto("admin/quotes/?q=7751&view=edit");
      await expect(t(page, "q-stop")).toContainText("מסמך ביטול");
      await x.done();
    });
  }

  test("without approval a worker's correction goes out by itself; the night check raises an alert", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    Object.assign(s.settings, { writes_enabled: true, approval_required: false });
    const w = await open(browser, baseURL, s, "worker");
    await openEditor(w.page);
    await qty(w.page, 1).fill("20");
    await toReview(w.page);
    await expect(t(w.page, "q-submit")).toHaveText("שליחה לרווחית");
    await t(w.page, "q-submit").click();
    await expect(t(w.page, "q-done")).toContainText("יעבור לרווחית בדקות הקרובות");
    expect(s.last()).toMatchObject({ status: "approved", approved_name: "ללא אישור" });
    await s.cron();
    expect(s.last().status).toBe("done");

    s.editInRivhit(7750, (d) => { d.comments = "מישהו שינה"; });
    await s.cron("audit");
    raiseAlert(s, null, 7739, "missing", "הצעה 7739 לא נמצאה ברווחית");
    const x = await open(browser, baseURL, s, "approver");
    await x.page.goto("admin/quotes/?view=approvals");
    const alerts = x.page.locator('[data-testid^="q-alert-"]');
    await expect(alerts).toHaveCount(2);
    const changed = alerts.filter({ hasText: "7750" });
    await changed.getByText("מה שונה").click();
    await expect(changed).toContainText("ברווחית מישהו שינה");
    await layout(x, "alerts");
    await shot(x, "50-alerts");
    await changed.getByRole("textbox").fill("בסדר, אני שיניתי");
    await btn(changed, "טופל").click();
    await expect(alerts).toHaveCount(1);
    await s.cron("audit"); // the same difference is not raised again
    await x.page.reload();
    await expect(alerts).toHaveCount(1);
    expect(s.alerts[0]).toMatchObject({ resolve_note: "בסדר, אני שיניתי" });
    await w.done();
    await x.done();
  });
});
