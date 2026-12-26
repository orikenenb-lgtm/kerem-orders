import { test, expect, type Locator, type Page } from "@playwright/test";
import { PEOPLE, PRODUCTS, QuotesState } from "./mockQuotes";
import {
  btn, itemUrl, keys, layout, line, LIST, lookAgain, marksOf, open, openEditor, pieceByPiece, prepared, qty, QUOTE, reachable, scan, still, submit, syncList, t, toReview,
} from "./quotesHarness";

// What a walk over every screen of the quotes found (24.12.2026): numbers and scans that went astray, words that were
// not true, and things that nobody could see. Same offline world as quotes.offline.spec.ts.

/** A real phone or warehouse terminal has no mouse; the test browser says that it has one. */
const noMouse = (page: Page) => page.addInitScript(() => {
  const mm = window.matchMedia.bind(window);
  window.matchMedia = (q: string) => (q === "(pointer: fine)" ? mm("(max-width: 0px)") : mm(q));
});
const nothingFocused = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
/** Typed on the glass: the keys of a phone's own keyboard have no name. */
async function onGlass(page: Page, text: string) {
  await page.evaluate(() => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Unidentified", bubbles: true })));
  await page.keyboard.insertText(text);
}
/** A terminal that hands the code over as a text: no name either, and the field changes at once. */
async function asText(page: Page, code: string) { await onGlass(page, code); await page.keyboard.press("Enter"); }
const topOf = (where: Locator) => where.evaluate((e) => Math.round(e.getBoundingClientRect().top));
/** An answer that is on its way until `go()`. */
const onItsWay = () => { let go = () => {}; const wait = new Promise<void>((ok) => { go = ok; }); return { wait, go }; };
const words = async (where: Locator) => (await where.innerText()).replace(/\s+/g, " ");
/** 60 more quotes: a second page. */
const many = (s: QuotesState, n = 60, from = 7000) => {
  for (let i = 0; i < n; i++) s.addQuote(from + i, { ...structuredClone(s.rivhit.docs.get(7739)!), document_number: `06/00${from + i}`, customer_name: `חנות מספר ${from + i}`, comments: "", document_date: "01/12/2026" });
};
/** A new quote made by the worker, without a browser. */
function newQuote(s: QuotesState, items: [number, number][], customer = 367): string {
  const id = `30000000-0000-4000-8000-${String(s.nextId()).padStart(12, "0")}`;
  s.rpc("worker", "quote_save_correction", {
    p_id: id, p_kind: "new", p_source_number: null, p_customer_id: customer, p_comments: null, p_reason: null, p_base_hash: null, p_expected_version: 0,
    p_lines: items.map(([item_id, quantity]) => ({ src_line: null, item_id, quantity, price_nis: null })),
  });
  s.rpc("worker", "quote_submit", { p_id: id, p_expected_version: 1 });
  return id;
}

test.describe("money and quantities: what is on the screen is what is sent", () => {
  test("a price is typed digit by digit for a product that has none", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "approver");
    const { page } = x;
    await openEditor(page);
    await scan(page, "7290000088888");
    const added = t(page, "q-e-added-204");
    await expect(added).toContainText("אין מחיר");
    await added.getByTestId("q-e-price").click();
    await page.keyboard.type("45.90", { delay: 60 });
    await expect(added.getByTestId("q-e-price")).toHaveValue("45.90");
    await expect(added).toContainText("₪45.90 ליח׳");
    // There is no price in the catalogue to go back to.
    await expect(btn(added, "מחיר המחירון")).toHaveCount(0);
    await submit(page);
    expect(s.last().lines.at(-1)).toMatchObject({ item_id: 204, price_nis: 45.9, price_source: "manual" });
    await x.done();
  });

  test("an illegal quantity never leaves the screen, whatever is searched or filtered", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    await qty(page, 1).click();
    await page.keyboard.type("0");
    await t(page, "q-find-line").fill("פרוזן");
    await expect(t(page, "q-e-4")).toHaveCount(0); // the others are filtered
    await expect(qty(page, 1)).toHaveValue("0");
    await qty(page, 3).fill("2");
    await btn(page, "רק מה ששיניתי").click();
    await expect(qty(page, 1)).toHaveValue("0");
    await still(page);
    await t(page, "q-to-review").click();
    await expect(t(page, "q-edit-msg")).toContainText("תקנו את השדות המסומנים באדום.");
    await expect(qty(page, 1)).toBeInViewport();
    await qty(page, 1).fill("20");
    await toReview(page);
    await expect(t(page, "q-diff")).toContainText("20");
    await x.done();
  });

  test("on the smallest phone too he is brought to the red field, and not behind the bar", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await page.setViewportSize({ width: 320, height: 568 });
    await openEditor(page);
    await scan(page, "7290000088888"); // it has no price, and the bar says that too
    await expect(t(page, "q-e-added-204")).toBeVisible();
    for (const [n, was] of [[1, "24"], [6, "6"]] as const) {
      await qty(page, n).fill("0");
      await page.evaluate(() => window.scrollTo({ top: 0 }));
      await still(page);
      await t(page, "q-to-review").click();
      await expect(t(page, "q-edit-msg")).toContainText("תקנו את השדות המסומנים באדום.");
      await reachable(qty(page, n));
      await qty(page, n).fill(was);
    }
    await x.done();
  });

  test("the field shows the line also after a button or a scan has changed it", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.rpc("worker", "quote_get", { p_number: 7741 });
    await s.callEdge("worker", { action: "details", number: 7741 });
    s.rpc("worker", "quote_mark_line", { p_number: 7741, p_line: 5, p_item_id: 104, p_line_quantity: 12, p_state: "partial", p_picked_qty: 7, p_note: null, p_expected_version: 0 });
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    // Something illegal is typed, and then the picked quantities are taken.
    await qty(page, 5).fill("0");
    await qty(page, 1).fill("0");
    await t(page, "q-apply-picking").click();
    await reachable(t(page, "q-apply-msg")); // and not behind the bar at the bottom
    await expect(qty(page, 5)).toHaveValue("7");
    // Nobody picked line 1: its field stays red, and as long as it is, nothing goes on.
    await expect(qty(page, 1)).toHaveValue("0");
    await expect(page.locator("[data-bad]")).toHaveCount(1);
    await still(page);
    await t(page, "q-to-review").click();
    await expect(t(page, "q-edit-msg")).toContainText("תקנו את השדות המסומנים באדום.");
    await btn(t(page, "q-apply-msg"), "ביטול").click();
    await expect(qty(page, 5)).toHaveValue("12");
    await qty(page, 1).fill("24");
    await expect(page.locator("[data-bad]")).toHaveCount(0);

    // The cursor is in the quantity of an added product, and it is scanned once more.
    await scan(page, "6929420705910");
    const added = t(page, "q-e-added-201").getByTestId("q-e-qty");
    await added.click();
    await page.keyboard.type("12", { delay: 40 });
    await page.waitForTimeout(500); // from the keys to the scanner
    await keys(page, "6929420705910");
    await expect(added).toHaveValue("13");
    // The same with something illegal in it.
    await added.fill("");
    await nothingFocused(page);
    await keys(page, "6929420705910");
    await expect(added).toHaveValue("14");
    await submit(page);
    expect(s.last().lines.map((l) => [l.src_line, l.quantity])).toEqual([[1, 24], [2, 1], [3, 3], [4, 1], [5, 12], [6, 6], [null, 14]]);
    await x.done();
  });

  test("a barcode that is scanned into a price or a quantity leaves no trace there", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "approver");
    const { page } = x;
    await openEditor(page);
    await btn(t(page, "q-e-1"), "שינוי מחיר").click();
    const price = t(page, "q-e-1").getByTestId("q-e-price");
    await price.fill("11.5");
    await t(page, "q-reason").click();
    // The field is selected as a whole when the finger comes back, and the scan writes over it.
    await price.click();
    await keys(page, "6929420705910");
    await expect(t(page, "q-e-added-201")).toBeVisible();
    await expect(price).toHaveValue("11.5");
    await expect(t(page, "q-e-1")).toContainText("₪11.50 ליח׳");
    // One scan right after the other, both into the field: two pieces.
    await price.click();
    await keys(page, "6987544151517");
    await keys(page, "6987544151517");
    await expect(t(page, "q-e-added-202").getByTestId("q-e-qty")).toHaveValue("2");
    await expect(price).toHaveValue("11.5");
    await still(page);
    await qty(page, 1).click();
    await page.keyboard.type("20", { delay: 40 });
    await page.waitForTimeout(500);
    await qty(page, 1).selectText();
    await keys(page, "6929420705910");
    await expect(t(page, "q-e-added-201").getByTestId("q-e-qty")).toHaveValue("2");
    await expect(qty(page, 1)).toHaveValue("20");
    // With a hole in it: neither 692,881 nor 206 pieces are a quantity, and the rest of the code is no product.
    for (const code of ["692881|0168960", "6|928810168960"]) {
      if (code.startsWith("692")) await qty(page, 1).selectText();
      await keys(page, code);
      await expect(t(page, "q-add-msg")).toContainText("הסריקה לא נקלטה. סרקו שוב.");
      await expect(qty(page, 1)).toHaveValue("20");
      // The next code goes in, and the message about this one is over.
      await keys(page, "6900260202012");
      await expect(t(page, "q-add-msg")).toContainText("כבר בהצעה, בשורה 4");
      await expect(qty(page, 1)).toHaveValue("20");
    }
    // As a text, all at once, after a button has changed the number.
    await still(page);
    await btn(t(page, "q-e-1"), /^עוד: /).click();
    await qty(page, 1).click();
    await asText(page, "6929420705910");
    await expect(t(page, "q-e-added-201").getByTestId("q-e-qty")).toHaveValue("3");
    await expect(qty(page, 1)).toHaveValue("21");
    // By hand, with a rest: still a barcode and not a quantity.
    await qty(page, 1).selectText();
    await page.keyboard.type("6943484", { delay: 130 });
    await page.waitForTimeout(1_100);
    await page.keyboard.type("452030", { delay: 130 });
    await page.keyboard.press("Enter");
    await expect(t(page, "q-add-msg")).toContainText("כבר בהצעה, בשורות 5, 6");
    await expect(qty(page, 1)).toHaveValue("21");
    await still(page);
    await submit(page);
    expect(s.last().lines[0]).toMatchObject({ quantity: 21, price_nis: 11.5 });
    await x.done();
  });

  test("a number that was typed right before the scan is his, and the scan counts", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.products.push({ ...PRODUCTS[5], id: "product-302", rivhit_id: 302, name: "מארז לוחמים", sku: "KT-302", barcode: "" });
    const x = await open(browser, baseURL, s, "approver");
    const { page } = x;
    await openEditor(page);
    const added = t(page, "q-e-added-201").getByTestId("q-e-qty");
    // One hand on the keys, the other one on the trigger: 0.3 seconds between them.
    await qty(page, 1).click();
    await keys(page, "2|0|6929420705910");
    await expect(added).toHaveValue("1");
    await expect(qty(page, 1)).toHaveValue("20");
    await still(page);
    await btn(t(page, "q-e-3"), "שינוי מחיר").click();
    const price = t(page, "q-e-3").getByTestId("q-e-price");
    await price.click();
    await keys(page, "1|0|6929420705910");
    await expect(added).toHaveValue("2");
    await expect(price).toHaveValue("10");
    // Typed on the glass of a terminal, and scanned in the same moment.
    await qty(page, 5).click();
    await onGlass(page, "1");
    await page.waitForTimeout(130);
    await onGlass(page, "5");
    await keys(page, "6929420705910");
    await expect(added).toHaveValue("3");
    await expect(qty(page, 5)).toHaveValue("15");
    // A short code could as well be the rest of a longer one, and a digit that came in the same moment (0.09 seconds) a part of
    // the code: then nothing is taken, the number is the old one (and not 2 of the "20"), and he hears it.
    for (const together of ["7|KT-302", "2|0¦6929420705910"]) {
      await still(page);
      await qty(page, 4).click();
      await qty(page, 4).selectText();
      await keys(page, together);
      await expect(t(page, "q-add-msg")).toContainText("הסריקה לא נקלטה. סרקו שוב.");
      await expect(qty(page, 4)).toHaveValue("1");
      await btn(t(page, "q-e-4"), /^עוד: /).click(); // the message is over, and he does it again
      await btn(t(page, "q-e-4"), /^פחות: /).click();
      await expect(t(page, "q-add-msg")).toHaveCount(0);
    }
    await expect(t(page, "q-e-added-302")).toHaveCount(0);
    await still(page);
    await submit(page);
    expect(s.last().lines.map((l) => [l.src_line, l.quantity, l.price_nis])).toEqual([[1, 20, 12.5], [2, 1, 0], [3, 3, 10], [4, 1, 38], [5, 15, 6], [6, 6, 5.5], [null, 3, 60]]);
    await x.done();
  });

  test("in 'only what I changed' a line stays while its number is typed, and a second tap on + is its own", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    await qty(page, 1).fill("23");
    await qty(page, 5).fill("20");
    await still(page);
    await btn(page, "רק מה ששיניתי").click();
    await expect(t(page, "q-e-4")).toHaveCount(0);
    await still(page);
    await qty(page, 5).click();
    await page.keyboard.type("120", { delay: 40 }); // on the way it is 12, as in the quote
    await expect(qty(page, 5)).toHaveValue("120");
    // 23, then 24 as in the quote, then 25. The line under it does not come up to the finger.
    const b = (await btn(t(page, "q-e-1"), /^עוד: /).boundingBox())!;
    for (let i = 0; i < 2; i++) await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await expect(qty(page, 1)).toHaveValue("25");
    await expect(qty(page, 5)).toHaveValue("120");
    // As in the quote again: it goes when he goes on to another line.
    await qty(page, 1).fill("24");
    await expect(t(page, "q-e-1")).toBeVisible();
    await qty(page, 5).fill("12.5");
    await expect(t(page, "q-e-1")).toHaveCount(0);
    await submit(page);
    expect(s.last().lines.map((l) => [l.src_line, l.quantity])).toEqual([[1, 24], [2, 1], [3, 3], [4, 1], [5, 12.5], [6, 6]]);
    await x.done();
  });

  test("the answer to one scan does not fall into the middle of the next: every piece is counted", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.products.push({ ...PRODUCTS[5], id: "product-302", rivhit_id: 302, name: "מארז לוחמים", sku: "KT-302", barcode: "7290000300021" });
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    await scan(page, "7290000300021");
    const added = t(page, "q-e-added-302").getByTestId("q-e-qty");
    await added.click();
    await page.keyboard.type("12", { delay: 40 });
    await page.waitForTimeout(500);
    // The other code of the same product: the server has to be asked, and it answers while the next one is being scanned.
    const find = onItsWay();
    x.net.late.quotes_products = find.wait;
    await keys(page, "KT-302");
    await expect(added).toHaveValue("12");
    const answer = page.waitForResponse(/quotes_products/);
    await keys(page, "7290", { ahead: 1_200, enter: false });
    find.go();
    await answer;
    await page.waitForTimeout(150);
    await expect(added).toHaveValue("127290");
    await keys(page, "000300021");
    await expect(added).toHaveValue("14");
    await expect(t(page, "q-add-msg")).toContainText("✓ מארז לוחמים: כמות 14");
    await submit(page);
    expect(s.last().lines.at(-1)).toMatchObject({ item_id: 302, quantity: 14 });
    await x.done();
  });

  test("what is changed or scanned while the review is being prepared is in the review, and in what is sent", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    await qty(page, 1).fill("20");
    await still(page);
    // The answer to the save is slow, and he goes on.
    const save = onItsWay();
    x.net.late.quote_save_correction = save.wait;
    await t(page, "q-to-review").click();
    await expect.poll(() => s.corrections.length).toBe(1);
    await qty(page, 5).fill("5");
    x.net.late.quote_save_correction = undefined;
    save.go();
    await expect(t(page, "q-review")).toBeVisible();
    await expect(t(page, "q-diff").getByTestId("q-diff-changed")).toHaveCount(2);
    await t(page, "q-back-to-edit").click();

    // A product is scanned, and the server has not found it yet.
    const find = onItsWay();
    x.net.late.quotes_products = find.wait;
    await scan(page, "6929420705910");
    await still(page);
    await t(page, "q-to-review").click();
    await expect(t(page, "q-edit-msg")).toContainText("עוד מחפשים מוצר שסרקתם. חכו רגע ולחצו שוב.");
    find.go();
    await expect(t(page, "q-e-added-201")).toBeVisible();
    // Something illegal in the same moment: no review before it is put right.
    const again = onItsWay();
    x.net.late.quote_save_correction = again.wait;
    await still(page);
    await t(page, "q-to-review").click();
    await expect.poll(() => s.last().lines.length).toBe(7);
    await qty(page, 3).fill("0");
    x.net.late.quote_save_correction = undefined;
    again.go();
    await expect(t(page, "q-edit-msg")).toContainText("תקנו את השדות המסומנים באדום.");
    await expect(t(page, "q-review")).toHaveCount(0);
    await qty(page, 3).fill("2");
    await submit(page);
    expect(s.last().lines.map((l) => [l.src_line, l.quantity])).toEqual([[1, 20], [2, 1], [3, 2], [4, 1], [5, 5], [6, 6], [null, 1]]);
    await x.done();
  });

  test("a picked quantity that was typed and not saved: the next scan waits and says so; a note is saved", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await noMouse(page);
    await page.goto(QUOTE);
    await btn(line(page, 5), "חלקי").click();
    await t(page, "q-qty").click();
    await page.keyboard.type("7");
    await page.waitForTimeout(200);
    for (const inField of [true, false]) {
      if (!inField) { await nothingFocused(page); await page.evaluate(() => window.scrollTo({ top: 0 })); }
      await keys(page, "6900260202012");
      await expect(t(page, "q-scan-msg")).toContainText("בשורה 5 יש כמות שלא נשמרה (7). שמרו או מחקו אותה, ואז סרקו שוב.");
      await expect(t(page, "q-qty")).toHaveValue("7");
      await expect(t(page, "q-qty")).toBeInViewport();
    }
    await still(page);
    expect(s.marks).toEqual([]);
    await btn(t(page, "q-panel"), "שמירה").click();
    await btn(t(page, "q-panel"), "הוספת הערה").click();
    await page.getByLabel("הערה לשורה").pressSequentially("קופסה פתוחה", { delay: 20 });
    await page.waitForTimeout(200);
    await keys(page, "6900260202012");
    await expect(line(page, 4)).toHaveAttribute("data-state", "picked");
    await expect.poll(() => s.mark(7741, 5)).toMatchObject({ state: "partial", picked_qty: 7, note: "קופסה פתוחה" });
    await x.done();
  });
});

test.describe("scans", () => {
  test("a code with a hole in it, into the number field of a line: whole it counts, in part it marks nothing, and the bar says which", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    await pieceByPiece(x);
    const { page } = x;
    await page.goto(QUOTE);
    await btn(line(page, 5), "חלקי").click();
    const said = t(page, "q-scan-msg"), later = () => page.waitForTimeout(1_100);
    // A piece is lost on the way: neither its beginning is a quantity, nor its end another product. What stood there stays.
    for (const held of ["", "7"]) {
      await t(page, "q-qty").click();
      if (held) { await page.keyboard.type(held); await later(); }
      for (const code of ["69026|0202012", "69|0026020201"]) {
        await keys(page, code);
        await expect(said).toHaveText("הסריקה לא נקלטה. בדקו את הכמות וסרקו שוב.");
        await expect(t(page, "q-qty")).toHaveValue(held);
        await later();
      }
    }
    expect(s.marks).toEqual([]);
    // Nothing is lost, there is only a pause in it: it counts, wherever the pause is, and the bar says that instead.
    await t(page, "q-qty").fill("");
    let n = 0;
    for (const code of ["69434|84452030", "6943484452|030"]) {
      await t(page, "q-qty").click();
      await later();
      await keys(page, code);
      await expect(said).toContainText(`${++n} מתוך 12`);
      await expect(t(page, "q-qty")).toHaveValue("");
    }
    // 14 digits, as some scanners make them of 13: the 0 is not a number that he typed.
    await later();
    await t(page, "q-qty").click();
    await keys(page, "06943484452030");
    await expect(said).toContainText("3 מתוך 12");
    await expect(t(page, "q-qty")).toHaveValue("");
    await expect.poll(() => marksOf(s)).toEqual([[5, "partial", 3]]);
    await x.done();
  });

  for (const [width, height] of [[390, 664], [360, 640], [320, 568]] as const) {
    test(`${width}×${height}: typing or scanning into the bar leaves the list where it is`, async ({ browser, baseURL }) => {
      const s = new QuotesState();
      const x = await open(browser, baseURL, s, "worker");
      const { page } = x;
      await noMouse(page);
      await page.setViewportSize({ width, height });
      await page.goto("admin/quotes/?q=7740");
      await expect(line(page, 1)).toBeVisible();
      await line(page, 40).evaluate((e) => e.scrollIntoView({ block: "center" }));
      await still(page);
      await t(page, "inv-scan-input").tap();
      const before = await topOf(line(page, 40));
      await page.keyboard.type("1234567890128", { delay: 25 });
      expect(await topOf(line(page, 40))).toBe(before);
      await page.keyboard.press("Enter");
      await expect(t(page, "q-scan-msg")).toContainText("הפריט לא בהצעה");
      // The answer makes the bar one or two lines taller, no more than that.
      expect(Math.abs((await topOf(line(page, 40))) - before)).toBeLessThan(90);
      // The site header has gone with the page, and nothing of it is left under the bar.
      expect(await page.evaluate(() => document.querySelector("header")!.getBoundingClientRect().bottom)).toBeLessThanOrEqual(0);
      await reachable(t(page, "q-progress"));
      await layout(x, `the bar at ${width}`);
      await x.done();
    });
  }

  test("a phone on its side: no movement sideways, and a scan does not put the line under the site header", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await noMouse(page);
    await page.setViewportSize({ width: 640, height: 360 });
    await page.goto("admin/quotes/?q=7740");
    await expect(line(page, 1)).toBeVisible();
    await page.evaluate(() => window.scrollTo({ top: 900 }));
    await still(page);
    await layout(x, "on its side");
    await keys(page, "7290001000030");
    await expect(line(page, 30)).toContainText("לוקט");
    await reachable(line(page, 30).getByRole("button", { name: /^משחק הרכבה/ }));
    await x.done();
  });

  test("a new answer takes away the buttons of the scan before it", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    for (const [code, answer] of [["7777777777777", "לא נמצא מוצר עם הקוד 7777777777777"], ["KT 777777", "הברקוד מכיל תווים לא חוקיים"], ["692942|0705910", "הסריקה לא נקלטה"]]) {
      await scan(page, "6928810168960");
      await expect(btn(t(page, "q-already"), "להוסיף שורה חדשה")).toBeVisible();
      await nothingFocused(page);
      await keys(page, code);
      await expect(t(page, "q-add-msg")).toContainText(answer);
      await expect(t(page, "q-already")).toHaveCount(0);
    }
    await expect(page.locator('[data-testid^="q-e-added-"]')).toHaveCount(0);
    await x.done();
  });

  test("the scanner while the camera is open: the scan counts, and the camera closes", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    // A camera that is being opened for ever: its window stays.
    await page.addInitScript(() => Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: () => new Promise(() => undefined) } }));
    const camera = page.getByRole("dialog", { name: "סריקת ברקוד במצלמה" });
    const openCamera = async () => { await still(page); await btn(page, "סריקה במצלמה").click(); await expect(camera).toBeVisible(); };
    await page.goto(QUOTE);
    await openCamera();
    await keys(page, "6900260202012");
    await expect(camera).toHaveCount(0);
    await expect(line(page, 4)).toHaveAttribute("data-state", "picked");
    // One that cannot be used: he sees that it was not.
    await openCamera();
    await keys(page, "692942|0705910");
    await expect(camera).toHaveCount(0);
    await expect(t(page, "q-scan-msg")).toContainText("הסריקה לא נקלטה. סרקו שוב.");
    await still(page); // the step of the camera is on its way out of the history
    await openEditor(page);
    await openCamera();
    await keys(page, "6929420705910");
    await expect(camera).toHaveCount(0);
    await expect(t(page, "q-e-added-201")).toBeVisible();
    await x.done();
  });

  test("a scan is a scan wherever the cursor stands; a person's words and his Enter stay", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    const comments = t(page, "q-comments"), reason = t(page, "q-reason");
    await comments.fill("");
    await comments.pressSequentially("לארוז טוב", { delay: 20 });
    await page.keyboard.press("Enter");
    await page.keyboard.type("קרטון 1234");
    await page.keyboard.press("Enter");
    await expect(comments).toHaveValue("לארוז טוב\nקרטון 1234\n");
    await page.waitForTimeout(200);
    await keys(page, "6929420705910");
    await expect(t(page, "q-e-added-201")).toBeVisible();
    await expect(comments).toHaveValue("לארוז טוב\nקרטון 1234\n");
    // In the middle of the text.
    await comments.evaluate((e: HTMLTextAreaElement) => e.setSelectionRange(5, 5));
    await keys(page, "6987544151517");
    await expect(t(page, "q-e-added-202")).toBeVisible();
    await expect(comments).toHaveValue("לארוז טוב\nקרטון 1234\n");
    await reason.fill("חסר במדף");
    await keys(page, "6929420705910");
    await expect(t(page, "q-e-added-201").getByTestId("q-e-qty")).toHaveValue("2");
    await expect(reason).toHaveValue("חסר במדף");
    await t(page, "q-product-search").fill("ספוג");
    await keys(page, "6929420705910");
    await expect(t(page, "q-e-added-201").getByTestId("q-e-qty")).toHaveValue("3");
    await expect(t(page, "q-product-search")).toHaveValue("ספוג");
    await submit(page);
    expect(s.last()).toMatchObject({ comments: "לארוז טוב\nקרטון 1234", reason: "חסר במדף" });

    await page.goto(QUOTE);
    const box = page.getByRole("region", { name: "הערה להצעה" });
    await btn(box, "הוספת הערה").click();
    await t(page, "q-note").pressSequentially("להתקשר לנהג", { delay: 20 });
    await page.waitForTimeout(200);
    await keys(page, "6900260202012");
    await expect(line(page, 4)).toHaveAttribute("data-state", "picked");
    await expect(t(page, "q-note")).toHaveValue("להתקשר לנהג");
    await still(page);
    await btn(box, "שמירה").click();
    await expect.poll(() => s.quotes.get(7741)!.note).toBe("להתקשר לנהג");
    await x.done();
  });

  test("one barcode on several products: it asks every time and counts every piece, and the server is asked once", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.products.push({ ...PRODUCTS[0], id: "product-301", rivhit_id: 301, name: "רובוט מכונית כחול בקופסה 72 יח" });
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    const several = t(page, "q-several");
    for (let i = 0; i < 2; i++) {
      await scan(page, "6928810168960");
      await expect(t(page, "q-add-msg")).toContainText("כמה מוצרים עם אותו קוד. בחרו אחד.");
      await expect(several.locator('[data-testid^="q-product-"]')).toHaveCount(2);
      await still(page);
      if (i === 0) await several.getByTestId("q-product-301").click(); else await btn(several, "ביטול").click();
      await expect(several).toHaveCount(0);
    }
    const blue = t(page, "q-e-added-301").getByTestId("q-e-qty");
    await expect(blue).toHaveValue("1");
    // Two more pieces before he looks up: both of them are counted once he says which one it is.
    for (let i = 0; i < 2; i++) await scan(page, "6928810168960");
    await expect(several).toContainText("(נסרק 2 פעמים)");
    await still(page);
    await several.getByTestId("q-product-301").click();
    await expect(blue).toHaveValue("3");
    expect(s.countOf("quotes_products")).toBe(1);

    // Without the server a product of the quote is found as before, and a line that hangs holds nobody up for long.
    x.net.offline = true;
    await scan(page, "6943484452030");
    await expect(t(page, "q-add-msg")).toContainText("כבר בהצעה, בשורות 5, 6");
    x.net.offline = false;
    x.net.delay = 15_000;
    await scan(page, "6900260202012");
    await expect(t(page, "q-add-msg")).toContainText("כבר בהצעה, בשורה 4", { timeout: 4_000 });
    const at = Date.now();
    for (const code of ["6900260202012", "6900260202012", "6900260202012"]) await scan(page, code);
    await expect(t(page, "q-e-4")).toBeInViewport();
    expect(Date.now() - at).toBeLessThan(2_500);
    x.net.delay = 0;

    // The server knows this code only from another product: that one is not taken for the one of the quote.
    const i = s.products.findIndex((p) => p.rivhit_id === 102);
    s.products[i] = { ...s.products[i], id: "product-303", rivhit_id: 303, name: "בובה אחרת" };
    await scan(page, "0012345678905");
    await expect(several.locator('[data-testid^="q-product-"]')).toHaveCount(2);
    await expect(t(page, "q-e-added-303")).toHaveCount(0);
    await x.done();
  });
});

test.describe("scans that wait", () => {
  test("'which product' is answered before he goes on, and two such codes wait one behind the other", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.products.push({ ...PRODUCTS[5], id: "product-301", rivhit_id: 301, name: "לגו לוחמים כחול" }, { ...PRODUCTS[6], id: "product-302", rivhit_id: 302, name: "ווקי טוקי אדום" });
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    const several = t(page, "q-several");
    for (const code of ["6929420705910", "6987544151517", "6929420705910"]) await scan(page, code);
    await expect(several).toContainText("לקוד 6929420705910 יש כמה מוצרים (נסרק 2 פעמים)");
    // One more product: the bar speaks of that one now, and the question is off the screen.
    await scan(page, "6900260202012");
    await expect(t(page, "q-add-msg")).toContainText("כבר בהצעה, בשורה 4");
    await expect(several).not.toBeInViewport();
    await still(page);
    await t(page, "q-to-review").click();
    await expect(t(page, "q-edit-msg")).toContainText("המוצר שסרקתם עוד לא נוסף, כי הקוד שייך לכמה מוצרים.");
    await expect(several).toBeInViewport();
    await layout(x, "which product");
    await still(page);
    await several.getByTestId("q-product-301").click();
    await expect(t(page, "q-e-added-301").getByTestId("q-e-qty")).toHaveValue("2");
    await expect(several).toContainText("לקוד 6987544151517 יש כמה מוצרים:");
    await still(page);
    await btn(several, "ביטול").click();
    await expect(several).toHaveCount(0);
    await submit(page);
    expect(s.corrections.length).toBe(1);
    expect(s.last().lines.slice(-2)).toMatchObject([{ src_line: 6 }, { src_line: null, item_id: 301, quantity: 2 }]);
    await x.done();
  });

  test("on a slow line the scans wait together, and come in their order", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    const find = onItsWay();
    x.net.late.quotes_products = find.wait;
    for (const code of ["6929420705910", "6987544151517", "7290000099999"]) await scan(page, code);
    await expect.poll(() => s.countOf("quotes_products")).toBe(3); // and none of them has been answered yet
    find.go();
    await expect(t(page, "q-e-added-203")).toBeVisible();
    await submit(page);
    expect(s.last().lines.slice(-3).map((l) => l.item_id)).toEqual([201, 202, 203]);
    await x.done();
  });
});

test.describe("what the worker has to see", () => {
  test("cancelled in Rivhit in the middle of the picking: the bar says it, and a scan is answered aloud", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await noMouse(page);
    await page.goto("admin/quotes/?q=7740");
    await btn(line(page, 1), "לוקט").click();
    await expect.poll(() => s.marks.length).toBe(1);
    await line(page, 60).evaluate((e) => e.scrollIntoView({ block: "center" }));
    const q = s.quotes.get(7740)!, at = q.details_at;
    s.cancelInRivhit(7740);
    q.details_at = at; // seen in the list; our copy of the lines is no older than it was
    await syncList(s);
    // The phone does not know yet: the mark is refused, and the way to it is in the bar.
    await still(page);
    await btn(line(page, 60), "חסר").click();
    await expect(t(page, "q-cancelled")).toContainText("ההצעה בוטלה ברווחית. לא ללקט אותה.");
    await reachable(t(page, "q-cancelled"));
    await expect(page.getByRole("group", { name: /^סימון/ })).toHaveCount(0);
    await expect(t(page, "inv-scan-input")).toBeHidden();
    await keys(page, "7290001000100");
    await expect(t(page, "q-scan-msg")).toContainText("הסריקה לא נספרה");
    await expect(t(page, "q-scan-msg")).toBeInViewport();
    await layout(x, "cancelled while picking");
    await still(page);
    await btn(page, /^סימון אחד לא נשמר/).click();
    await expect(t(page, "q-failed-marks")).toBeInViewport();
    await expect(t(page, "q-failed-marks")).toContainText("ההצעה בוטלה ברווחית.");
    expect(marksOf(s)).toEqual([[1, "picked", 1]]);
    await x.done();
  });

  test("the lines are being loaded again: a scan in that moment is not lost in silence", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await noMouse(page);
    await page.goto(QUOTE);
    await expect(line(page, 1)).toBeVisible();
    s.editInRivhit(7741, (d) => { d.items[0].quantity = 8; });
    await syncList(s);
    s.rivhit.down = true;
    await lookAgain(page);
    await expect(t(page, "q-stale")).toBeVisible();
    await keys(page, "6900260202012");
    await expect(t(page, "q-scan-msg")).toContainText("הסריקה לא נספרה. סרקו שוב.");
    s.rivhit.down = false;
    await lookAgain(page);
    await expect(t(page, "q-stale")).toHaveCount(0);
    await keys(page, "6900260202012");
    await expect.poll(() => marksOf(s)).toEqual([[4, "picked", 1]]);
    await x.done();
  });

  test("a note that two people changed is one tap away", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await page.goto(QUOTE);
    await expect(line(page, 1)).toBeVisible();
    x.net.offline = true;
    const box = page.getByRole("region", { name: "הערה להצעה" });
    await btn(box, "הוספת הערה").click();
    await t(page, "q-note").fill("לארוז בקרטון");
    await btn(box, "שמירה").click();
    await expect(box).toContainText("ממתינה לשליחה");
    s.rpc("worker2", "quote_set_note", { p_number: 7741, p_note: "לשלוח מחר", p_expected_version: 1 });
    await page.evaluate(() => window.scrollTo({ top: 0 }));
    x.net.offline = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(t(page, "q-waiting")).toContainText("ההערה להצעה מחכה להחלטה שלכם");
    await expect(t(page, "q-waiting")).not.toContainText("סימון");
    await still(page);
    await btn(t(page, "q-waiting"), "להצגת ההערה").click();
    await expect(box).toContainText("ההערה שלכם: לארוז בקרטון");
    await expect(btn(box, "לשמור את ההערה שלי")).toBeInViewport();
    await layout(x, "two notes");
    await x.done();
  });

  test("the first look while Rivhit is down: one message and one button", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.rivhit.down = true;
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await page.goto(QUOTE);
    await expect(page.getByRole("alert").filter({ hasText: "שורות ההצעה עוד לא נטענו מרווחית. רווחית לא ענתה." })).toBeVisible();
    await expect(btn(page, "נסו שוב")).toHaveCount(1);
    await expect(page.getByText("מוצג העותק")).toHaveCount(0);
    await expect(t(page, "q-progress")).toHaveCount(0);
    s.rivhit.down = false;
    await btn(page, "נסו שוב").click();
    await expect(t(page, "q-progress")).toHaveText("0/5");
    await x.done();
  });

  test("the question 'which line' has the focus, and Escape answers it", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker", "desktop");
    const { page } = x;
    await pieceByPiece(x); // otherwise two scans are one answer, and nobody counts them
    await page.goto(QUOTE);
    await expect(line(page, 1)).toBeVisible();
    await scan(page, "6943484452030");
    const chooser = t(page, "q-chooser");
    await expect(chooser).toBeFocused();
    // The Enter of a second scan chooses nothing: it is counted, and the question stays.
    await keys(page, "6943484452030");
    await expect(chooser).toContainText("נסרק 2 פעמים");
    await page.keyboard.press("Escape");
    await expect(chooser).toHaveCount(0);
    await expect(t(page, "inv-scan-input")).toBeFocused();
    expect(s.marks).toEqual([]);
    await x.done();
  });

  test("my own edit lock is no news to me; another worker sees it", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.rpc("worker", "quote_lock", { p_number: 7741 });
    for (const [who, there] of [["worker", 0], ["worker2", 1]] as const) {
      const x = await open(browser, baseURL, s, who);
      await x.page.goto(LIST);
      await expect(t(x.page, "q-card-7741")).toBeVisible();
      await expect(t(x.page, "q-card-7741").getByText("בעריכה אצל דנה לוי")).toHaveCount(there);
      await x.page.goto(QUOTE);
      await expect(line(x.page, 1)).toBeVisible();
      await expect(x.page.getByText("בעריכה אצל דנה לוי")).toHaveCount(there);
      await x.done();
    }
  });

  test("the frame of a line and of a field goes back to what it was", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    const frame = (where: Locator) => where.evaluate((e) => { const c = getComputedStyle(e); return `${c.borderTopWidth} ${c.borderTopColor}`; });
    const [row, input] = [await frame(t(page, "q-e-4")), await frame(qty(page, 4))];
    await scan(page, "6900260202012");
    await expect.poll(() => frame(t(page, "q-e-4"))).not.toBe(row);
    await scan(page, "6928810168960");
    await expect.poll(() => frame(t(page, "q-e-4"))).toBe(row);
    await qty(page, 4).fill("");
    expect(await frame(qty(page, 4))).toMatch(/^2px/);
    await qty(page, 4).fill("1");
    await nothingFocused(page);
    expect(await frame(qty(page, 4))).toBe(input);
    await x.done();
  });

  test("the review says why its button is grey when somebody else took the quote", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await openEditor(page);
    await qty(page, 1).fill("20");
    await toReview(page);
    s.rpc("approver", "quote_unlock", { p_number: 7741 });
    s.rpc("approver", "quote_lock", { p_number: 7741 });
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(t(page, "q-lock-lost")).toContainText("ההצעה בעריכה עכשיו אצל רונית כהן. אפשר יהיה לשלוח אחרי שיסיימו.");
    await expect(t(page, "q-submit")).toBeDisabled();
    await x.done();
  });

  test("what was just sent, or cancelled, is not called unsent while the server is still being asked", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    await prepared(s);
    const draftAgain = () => s.rpc("worker", "quote_reopen", { p_id: s.last().id, p_expected_version: s.last().version });
    draftAgain();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    const unsent = t(page, "q-unsent");
    for (const last of ["sent", "cancelled"] as const) {
      // The second time without loading the page anew: it was opened again meanwhile, and is a draft like any other.
      if (last === "sent") await page.goto(LIST); else await page.locator("#main-content").getByRole("link", { name: "הצעות מחיר" }).click();
      await expect(unsent).toContainText("התחלתם לתקן את הצעה 7741, ועוד לא שלחתם את התיקון.");
      await btn(unsent, "המשך").click();
      await expect(qty(page, 1)).toHaveValue("20");
      const slow = onItsWay();
      const names = ["quotes_mine", "quote_get", "edge:details"];
      if (last === "sent") {
        await submit(page);
        for (const n of names) x.net.late[n] = slow.wait;
        await btn(page, "לרשימת ההצעות").click();
        await expect(t(page, "q-card-7741")).toBeVisible();
        await expect(unsent).toHaveCount(0);
        await t(page, "q-card-7741").click();
      } else {
        for (const n of names) x.net.late[n] = slow.wait;
        await still(page);
        await t(page, "q-cancel-draft").click();
        await expect.poll(() => s.last().status).toBe("cancelled");
      }
      await expect(line(page, 1)).toBeVisible();
      await expect(unsent).toHaveCount(0);
      slow.go();
      for (const n of names) x.net.late[n] = undefined;
      if (last === "sent") {
        await expect(page.getByText("ממתין לאישור")).toBeVisible();
        draftAgain();
      }
    }
    await x.done();
  });

  test("cancelled in 'mine': the number on the tab and the list know it", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const sentBack = await prepared(s, 5, 7739);
    s.rpc("approver", "quote_reject", { p_id: sentBack, p_reason: "לא נכון", p_expected_version: 2 });
    const draft = await prepared(s);
    s.rpc("worker", "quote_reopen", { p_id: draft, p_expected_version: 2 });
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await page.goto(`${LIST}?view=mine`);
    await expect(t(page, "q-mine-badge")).toHaveText("1");
    await btn(t(page, `q-mine-${sentBack}`), "ביטול התיקון").click();
    await expect(t(page, `q-mine-${sentBack}`)).toContainText("בוטל");
    await expect(t(page, "q-mine-badge")).toHaveCount(0);
    // And while the server is still being asked.
    const slow = onItsWay();
    x.net.late.quotes_mine = slow.wait;
    await btn(t(page, `q-mine-${draft}`), "ביטול התיקון").click();
    await expect.poll(() => s.last().status).toBe("cancelled");
    await btn(page, "הצעות").click();
    await expect(t(page, "q-card-7741")).toBeVisible();
    await expect(t(page, "q-unsent")).toHaveCount(0);
    slow.go();
    await page.waitForTimeout(300);
    await expect(t(page, "q-unsent")).toHaveCount(0);
    await x.done();
  });

  test("a note is not lost when it is saved while the lines are being loaded again", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await page.goto(QUOTE);
    await expect(line(page, 1)).toBeVisible();
    const box = page.getByRole("region", { name: "הערה להצעה" });
    await btn(box, "הוספת הערה").click();
    await t(page, "q-note").fill("להתקשר לנהג");
    s.editInRivhit(7741, (d) => { d.items[0].quantity = 8; });
    await syncList(s);
    s.rivhit.down = true;
    await lookAgain(page);
    await expect(t(page, "q-stale")).toBeVisible();
    await expect(btn(box, "שמירה")).toBeDisabled();
    await expect(t(page, "q-note")).toHaveValue("להתקשר לנהג");
    s.rivhit.down = false;
    await lookAgain(page);
    await expect(t(page, "q-stale")).toHaveCount(0);
    await still(page);
    await btn(box, "שמירה").click();
    await expect.poll(() => s.quotes.get(7741)!.note).toBe("להתקשר לנהג");
    await x.done();
  });

  test("one line, one mark, a line of text, a price list without a discount: the words fit", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.customers.find((c) => c.rivhit_id === 367)!.discount_percent = 0;
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    await page.goto(QUOTE);
    await btn(line(page, 3), "חסר").click();
    await btn(line(page, 4), "חסר").click();
    await expect(page.locator(".kt-q-sticky")).toContainText("2 מוצרים חסרים");
    await btn(line(page, 5), "חלקי").click();
    await t(page, "q-qty").fill("7");
    await still(page);
    await btn(t(page, "q-panel"), "שמירה").click();
    await btn(page.getByLabel("מצב ההצעה"), "לוקטה").click();
    await expect(t(page, "q-status-ask")).toContainText("רגע, נשארו 2 מוצרים שלא סומנו");
    await expect(t(page, "q-status-ask")).toContainText("2 מוצרים סומנו כחסרים");
    await expect(t(page, "q-left-5")).toContainText("לוקטו 7 מתוך 12");
    s.rpc("worker2", "quote_get", { p_number: 7739 });
    await s.callEdge("worker2", { action: "details", number: 7739 });
    s.rpc("worker2", "quote_mark_line", { p_number: 7739, p_line: 1, p_item_id: 105, p_line_quantity: 10, p_state: "picked", p_picked_qty: 10, p_note: null, p_expected_version: 0 });
    await page.goto(LIST);
    await expect(t(page, "q-card-7739")).toContainText("הצעה 7739 · 18.12.2026 · שורה אחת · סומנה אחת");
    await expect(t(page, "q-card-7741")).toContainText("20.12.2026 · 5 שורות · סומנו 3");
    await openEditor(page);
    await expect(t(page, "q-editor")).toContainText("20.12.2026 · 5 שורות");
    await scan(page, "6929420705910");
    await expect(t(page, "q-e-added-201")).toBeVisible();
    await toReview(page);
    expect(await words(t(page, "q-customer-terms"))).toBe("ללקוח יש מחירון משלו. הפריטים שנוספו הם במחיר המחירון הכללי.");
    await expect(t(page, "q-diff")).toContainText("5 שורות בלי שינוי.");
    await x.done();
  });
});

test.describe("the list", () => {
  test("a filter that fails: the quotes of the one before are not shown under it", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    many(s);
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    const cards = page.locator('[data-testid^="q-card-"]');
    await page.goto(LIST);
    await expect(cards).toHaveCount(50);
    x.net.fail.quotes_search = { status: 503 };
    await btn(page, "בוטלו").click();
    await expect(page.getByRole("alert").filter({ hasText: "השרת לא ענה" })).toBeVisible();
    await expect(cards).toHaveCount(0);
    await expect(btn(page, "עוד הצעות")).toHaveCount(0);
    delete x.net.fail.quotes_search;
    await btn(page, "נסו שוב").click();
    await expect(page.getByText("לא נמצאו הצעות.")).toBeVisible();
    await btn(page, "פתוחות").click();
    await expect(cards).toHaveCount(50);
    // The same list, asked for again without success, stays.
    s.advance(60_000);
    x.net.fail.quotes_search = { status: 503 };
    await btn(page, "רענון מרווחית").click();
    await expect(page.getByRole("alert").filter({ hasText: "השרת לא ענה" })).toBeVisible();
    await expect(cards).toHaveCount(50);
    await x.done();
  });

  test("back from a quote on the second page: the same list, the same place, and what happened meanwhile", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    many(s, 130);
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    const cards = page.locator('[data-testid^="q-card-"]');
    const numbers = () => cards.evaluateAll((es) => es.map((e) => Number(e.getAttribute("data-testid")!.slice(7))));
    await page.goto(LIST);
    await expect(cards).toHaveCount(50);
    const all = [7741, 7740, 7739, ...Array.from({ length: 130 }, (_, i) => 7129 - i)];
    for (const [pages, open_] of [[2, all[80]], [3, all[120]]] as const) {
      await btn(page, "עוד הצעות").click();
      const have = Math.min(pages * 50, all.length);
      await expect(cards).toHaveCount(have);
      await t(page, `q-card-${open_}`).scrollIntoViewIfNeeded();
      const at = await topOf(t(page, `q-card-${open_}`));
      await t(page, `q-card-${open_}`).click();
      await btn(line(page, 1), "לוקט").click();
      await expect.poll(() => s.mark(open_, 1)?.state).toBe("picked");
      await page.goBack();
      await expect(t(page, "q-search")).toBeVisible();
      await expect(cards).toHaveCount(have);
      await expect.poll(async () => Math.abs((await topOf(t(page, `q-card-${open_}`))) - at)).toBeLessThan(120);
      expect(await numbers()).toEqual(all.slice(0, have));
      if (pages === 2) await expect(t(page, `q-card-${open_}`)).toContainText("בליקוט"); // and not as it was before
      await expect(btn(page, "עוד הצעות")).toHaveCount(have < all.length ? 1 : 0);
    }
    // Two quotes came in meanwhile: no hole and nothing twice where the answer meets what was there.
    await t(page, "q-card-7050").click();
    await expect(line(page, 1)).toBeVisible();
    for (const n of [7742, 7743]) s.addQuote(n, { ...structuredClone(s.rivhit.docs.get(7739)!), document_number: `06/00${n}`, customer_name: `לקוח חדש ${n}`, document_date: "24/12/2026" });
    await page.goBack();
    await expect(cards).toHaveCount(135);
    expect(await numbers()).toEqual([7743, 7742, ...all]);
    await x.done();
  });

  test("the title and the buttons under it stay where they are, when the page opens and from one button to the other", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const { page } = x;
    // The page as it comes, before a line of it has run. The files are held back: if they failed, it would load itself again.
    const js = /\/_next\/static\/chunks\/.*\.js/;
    await page.route(js, () => undefined);
    await page.goto(LIST, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")].every((l) => l.sheet));
    const title = page.getByRole("heading", { name: "הצעות מחיר", level: 1 });
    const first = await topOf(title);
    await page.unroute(js);
    await page.goto(LIST);
    await expect(t(page, "q-card-7741")).toBeVisible();
    expect(await topOf(title)).toBe(first);
    const tabs = page.getByRole("navigation", { name: "מסכי הצעות המחיר" });
    const at = await topOf(tabs);
    for (const name of ["התיקונים שלי", "הצעה חדשה", "הצעות"]) {
      await btn(tabs, name).click();
      await expect(btn(tabs, name)).toHaveAttribute("aria-current", "page");
      expect(await topOf(tabs), name).toBe(at);
    }
    await x.done();
  });

  test("the number of a new quote in 'mine' is big enough for a thumb", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.settings.writes_enabled = true;
    const id = await prepared(s);
    s.rpc("approver", "quote_approve", { p_id: id, p_expected_version: 2 });
    await s.cron();
    const x = await open(browser, baseURL, s, "worker");
    await x.page.goto(`${LIST}?view=mine`);
    await expect(t(x.page, `q-mine-${id}`)).toContainText("7750");
    await layout(x, "mine, with a new number");
    await x.done();
  });
});

test.describe("for whoever approves", () => {
  test("the new quote is there and the old one still open: nobody is told to take care of it by hand", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.settings.writes_enabled = true;
    s.rivhit.faults = { "Document.Cancel": "ignore" };
    const id = await prepared(s);
    const x = await open(browser, baseURL, s, "approver");
    const { page } = x;
    await page.goto(itemUrl(id));
    await t(page, "q-approve").click();
    await expect(t(page, "q-item-msg")).toContainText("ההצעה החדשה קיימת, והישנה עוד פתוחה.");
    expect(s.last().status).toBe("created");
    await expect(page.getByText("דורשת טיפול")).toHaveCount(0);
    await expect(t(page, "q-last-error")).toContainText("ננסה שוב לבד. בינתיים לא לבטל אותה ביד.");
    s.rivhit.faults = {};
    s.advance(130_000);
    await s.cron();
    expect(s.last().status).toBe("done");
    expect(s.reversalsOf(7741)).toBe(1);
    await x.done();
  });

  test("a finished correction speaks of what has happened", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.settings.writes_enabled = true;
    const id = await prepared(s, 20, 7741, "לשלוח עד הבית");
    s.rpc("approver", "quote_approve", { p_id: id, p_expected_version: s.last().version });
    await s.cron();
    await s.cron();
    expect(s.last()).toMatchObject({ status: "done", new_number: 7750 });
    const x = await open(browser, baseURL, s, "worker");
    await x.page.goto("admin/quotes/?q=7750");
    const past = t(x.page, `q-past-${id}`);
    await past.locator("summary").click();
    await expect(past).toContainText("ההערות של ההצעה השתנו");
    await expect(past).toContainText("אחרי התיקון: לשלוח עד הבית");
    await expect(past).toContainText("אושר על ידי: רונית כהן");
    await x.done();
  });

  test("approved while the sending is off: one true reason, and the number on the tab drops without another question", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const id = await prepared(s);
    const other = await prepared(s, 5, 7739);
    const x = await open(browser, baseURL, s, "approver");
    const { page } = x;
    await page.goto(itemUrl(id));
    await expect(t(page, "q-approvals-badge")).toHaveText("2");
    await expect(t(page, "q-approve")).toBeEnabled();
    const asked = s.countOf("quotes_pending");
    await t(page, "q-approve").click();
    await expect(t(page, "q-item-msg")).toHaveText("האישור שמור. השליחה לרווחית כבויה — תיקונים נשמרים וממתינים.");
    await expect(t(page, "q-last-error")).toHaveCount(0);
    await expect(t(page, "q-approvals-badge")).toHaveText("1");
    await page.goto(itemUrl(other));
    await expect(t(page, "q-approvals-badge")).toHaveText("1");
    const again = s.countOf("quotes_pending");
    await t(page, "q-reject-open").click();
    await t(page, "q-reject-reason").fill("לא נכון");
    await t(page, "q-reject-send").click();
    await expect(t(page, "q-item-msg")).toContainText("הוחזר לעובד");
    await expect(t(page, "q-approvals-badge")).toHaveCount(0);
    expect([asked, s.countOf("quotes_pending")]).toEqual([1, again]);
    await layout(x, "approved and waiting");
    await x.done();
  });

  test("a new quote is a quote, not a correction, from the worker to the end", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const w = await open(browser, baseURL, s, "worker");
    await w.page.goto("admin/quotes/?view=new");
    await t(w.page, "q-customer-search").fill("367");
    await t(w.page, "q-customer-367").click();
    await scan(w.page, "6928810168960");
    await expect(t(w.page, "q-e-added-101")).toBeVisible();
    await submit(w.page);
    expect(await words(t(w.page, "q-done").getByRole("note").first())).toBe("✓ ההצעה החדשה נשלחה לאישור. אחרי שמנהל יאשר, היא תעבור לרווחית.");
    const { id } = s.last();
    await w.page.goto(`${LIST}?view=new&c=${id}`);
    await expect(t(w.page, "q-stop")).toHaveText("ההצעה החדשה נשלחה וממתינה לאישור.");
    await w.page.goto(`${LIST}?view=mine`);
    w.dialogs.answer = false;
    await btn(t(w.page, `q-mine-${id}`), "ביטול ההצעה").click();
    expect(w.dialogs.seen.at(-1)).toBe("לבטל את ההצעה החדשה?");

    const m = await open(browser, baseURL, s, "approver");
    await m.page.goto(itemUrl(id));
    await expect(m.page.getByText("אחרי האישור ההצעה תמתין עד שידליקו אותה.")).toBeVisible();
    await expect(m.page.getByText("הוכן על ידי: דנה לוי")).toBeVisible();
    await t(m.page, "q-approve").click();
    await expect(t(m.page, "q-item-msg")).toContainText("האישור שמור.");
    await t(m.page, "q-withdraw").click();
    expect(m.dialogs.seen.at(-1)).toBe("לבטל את האישור? ההצעה תחזור להמתין לאישור.");
    await expect(t(m.page, "q-item-msg")).toHaveText("האישור בוטל. ההצעה שוב ממתינה לאישור.");
    await layout(m, "a new quote to approve");

    // Another worker who has the link.
    const o = await open(browser, baseURL, s, "worker2");
    await o.page.goto(`${LIST}?view=new&c=${id}`);
    await expect(t(o.page, "q-stop")).toHaveText("ההצעה החדשה הזאת שייכת לעובד אחר: דנה לוי.");
    await w.done(); await m.done(); await o.done();
  });

  test("a customer who is not on the list yet: the words fit a new quote too", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    Object.assign(s.settings, { writes_enabled: true, approval_required: false });
    const id = newQuote(s, [[101, 3]], 400);
    expect(s.last().status).toBe("approved");
    const x = await open(browser, baseURL, s, "approver");
    const why = "הלקוח עוד לא ברשימת הלקוחות שמותר לשלוח אליהם, ולכן ההצעה ממתינה.";
    await x.page.goto(`${LIST}?view=approvals`);
    await expect(t(x.page, `q-pending-${id}`)).toContainText(why);
    await t(x.page, `q-pending-${id}`).click();
    await expect(t(x.page, "q-last-error")).toContainText(why);
    await expect(x.page.getByText("בלי אישור מנהל")).toBeVisible();
    await x.done();
  });

  test("a product without a price: a manager is not told to send it to a manager", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "manager");
    const { page } = x;
    await openEditor(page);
    await scan(page, "7290000088888");
    await expect(t(page, "q-e-added-204")).toBeVisible();
    await toReview(page);
    await expect(t(page, "q-submit")).toHaveText("שליחה לאישור");
    await expect(t(page, "q-submit")).toBeDisabled();
    await expect(t(page, "q-diff-added")).toContainText("כמות 1 · אין מחיר");
    await expect(t(page, "q-diff-added")).not.toContainText("₪0.00");
    await x.done();
  });

  test("what differs in Rivhit is written as money", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.settings.writes_enabled = true;
    s.rivhit.corrupt = (d) => { d.items[0].price_nis = 13.5; };
    const id = await prepared(s);
    s.rpc("approver", "quote_approve", { p_id: id, p_expected_version: 2 });
    await s.cron();
    expect(s.last().status).toBe("needs_attention");
    const x = await open(browser, baseURL, s, "approver");
    await x.page.goto(itemUrl(id));
    await x.page.getByText(/^מה שונה/).click();
    await expect(t(x.page, "q-last-error")).toContainText("שורה 1, מחיר: אושר ₪12.50, ברווחית ₪13.50");
    await x.done();
  });

  test("access of the last person in a long list: the answer comes to the eyes", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "owner");
    const { page } = x;
    await page.setViewportSize({ width: 390, height: 560 });
    await page.goto(`${LIST}?view=settings`);
    const last = t(page, `q-person-${PEOPLE.approver.id}`);
    await btn(last, "עובד").click();
    expect(x.dialogs.seen.at(-1)).toContain("הגישה מראה את הצעות המחיר של כל הלקוחות");
    await expect(page.getByText("רונית כהן: עובד.")).toBeInViewport();
    x.net.fail.quotes_set_access = { status: 503 };
    await btn(last, "מאשר").click();
    await expect(page.getByRole("alert").filter({ hasText: "לא נשמר." })).toBeInViewport();
    await layout(x, "settings");
    await x.done();
  });

  test("somebody who signs in with his phone and has no name: the address that the site made up is not shown", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "owner");
    const { page } = x;
    const team = s.rpc("owner", "team_list", {}) as { user_id: string }[];
    await page.route(/\/rpc\/team_list/, (r) => (r.request().method() === "OPTIONS" ? r.fallback() : r.fulfill({
      headers: { "access-control-allow-origin": "*" }, json: team.map((p) => (p.user_id === PEOPLE.approver.id ? { ...p, full_name: "", email: "t501234567@phone.kerem-toys.invalid" } : p)),
    })));
    await page.goto(`${LIST}?view=settings`);
    const person = t(page, `q-person-${PEOPLE.approver.id}`);
    await t(page, "q-access-search").fill("0501234567");
    await expect(person).toContainText("0501234567");
    await btn(person, "עובד").click();
    await expect(page.getByText("0501234567: עובד.")).toBeVisible();
    expect(x.dialogs.seen.at(-1)).toContain("לתת ל-0501234567 גישת עובד?");
    await expect(page.locator("#main-content")).not.toContainText("phone.kerem-toys");
    await x.done();
  });

  test("words that break in two lines, a number that falls: not at any width", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const id = await prepared(s);
    s.rpc("approver", "quote_reject", { p_id: id, p_reason: "לא נכון", p_expected_version: 2 });
    for (const width of [390, 360, 320]) {
      const w = await open(browser, baseURL, s, "worker");
      await w.page.setViewportSize({ width, height: 640 });
      await w.page.goto(LIST);
      await expect(t(w.page, "q-mine-badge")).toHaveText("1");
      const heights = await w.page.getByRole("navigation", { name: "מסכי הצעות המחיר" }).getByRole("button").evaluateAll((es) => es.map((e) => Math.round(e.getBoundingClientRect().height)));
      expect(new Set(heights).size, `${width}: ${heights}`).toBe(1);
      expect(heights[0]).toBeLessThan(width === 320 ? 60 : 50);
      await layout(w, `tabs at ${width}`);
      await w.done();
    }
    const o = await open(browser, baseURL, s, "owner");
    await o.page.setViewportSize({ width: 320, height: 640 });
    await o.page.goto(`${LIST}?view=settings`);
    const person = t(o.page, `q-person-${PEOPLE.worker.id}`);
    await btn(person, "ללא גישה").click();
    await expect(o.page.getByText("הגישה של דנה לוי הוסרה.")).toBeVisible();
    await t(o.page, "q-access-search").fill("דנה");
    await expect(btn(person, "ללא גישה")).toHaveAttribute("aria-pressed", "true");
    const lines = (b: Locator) => b.evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map((c) => Math.round(c.top))).size; });
    expect(await lines(btn(person, "ללא גישה"))).toBe(1);
    await o.done();
  });
});
