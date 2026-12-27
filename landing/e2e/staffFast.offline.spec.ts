import { test, expect, devices, type Browser, type BrowserContext, type Page, type Route } from "@playwright/test";
import { BY_SKU, callsOf, INV_PRODUCTS, mockInventory, newInvState, seedDraftCount, staffAccessFor, type InvState } from "./mockInventory";
import { PEOPLE, QuotesState, type Who } from "./mockQuotes";
import { mockSupabase, newShop, ORDER, PROFILE, seedSession, USER } from "./mockSupabase";
import { btn, drafts, EDIT, itemUrl, keys, LIST, lookAgain, open, prepared, QUOTE, qty, t } from "./quotesHarness";

// The shortcuts of the staff screens (docs/performance/ROCKET.md, section 10),
// each one with what can go wrong with it: an answer that comes late, an answer
// that never comes, another person who changes the same thing meanwhile, and
// rights that were given or taken since the last visit.
//
// "Late" = the server answered, and the answer is still on its way: what happens
// on the server meanwhile is not in it. "Held" = the request did not arrive yet.

/** An answer waits behind the door until it is opened. */
const door = () => { let open!: () => void; const shut = new Promise<void>((ok) => { open = ok; }); return { shut, open }; };

/** Requests that match wait on their way to the server. */
async function hold(page: Page, what: RegExp) {
  const d = door();
  await page.route(what, async (r) => { await d.shut; await r.fallback().catch(() => undefined); });
  return d;
}
/** The library asks for a table again three times, for 7 seconds, before it says that there is no answer. */
const GIVES_UP = { timeout: 12_000 };

/** Until the phone has written the list down for the next visit. */
const kept = (page: Page, name: string) => expect.poll(() => page.evaluate(async (n) => {
  if (!(await indexedDB.databases()).some((d) => d.name === "kt-rocket")) return false;
  return new Promise<boolean>((ok) => {
    const r = indexedDB.open("kt-rocket");
    r.onerror = () => ok(false);
    r.onsuccess = () => {
      const g = r.result.transaction("kv").objectStore("kv").getAllKeys();
      g.onsuccess = () => { r.result.close(); ok(g.result.some((k) => String(k).startsWith("last:") && String(k).endsWith(`:${n}`))); };
    };
  });
}, name), { message: `the list "${name}" is kept` }).toBe(true);

const opacity = (page: Page, id: string) => page.getByTestId(id).evaluate((e) => getComputedStyle(e).opacity);

// ================================================================= quotes ===

test.describe("quotes", () => {
  test("next visit: the last list at once and dim, and the server's answer wins", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    await x.page.goto(LIST);
    await expect(t(x.page, "q-card-7741")).toBeVisible();
    await kept(x.page, "quotes");

    // Overnight one quote came, and one was cancelled.
    s.addQuote(7801, { ...structuredClone(s.rivhit.docs.get(7739)!), document_number: "06/007801", customer_name: "לקוח מהלילה" });
    s.quotes.get(7739)!.is_cancelled = true;
    const d = door();
    x.net.late.quotes_search = d.shut;
    await x.page.goto(LIST);
    await expect(t(x.page, "q-card-7739")).toBeVisible();
    expect(await opacity(x.page, "q-list")).toBe("0.6");
    await expect(x.page.getByRole("status").filter({ hasText: "טוען…" })).toBeVisible();
    await expect(t(x.page, "q-card-7801")).toHaveCount(0);
    d.open();
    await expect(t(x.page, "q-card-7801")).toBeVisible();
    await expect(t(x.page, "q-card-7739")).toHaveCount(0);
    expect(await opacity(x.page, "q-list")).toBe("1");
    await x.done();
  });

  test("next visit, and the server does not answer: the last list stays dim, and says so", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    await x.page.goto(LIST);
    await expect(t(x.page, "q-card-7741")).toBeVisible();
    await kept(x.page, "quotes");
    x.net.offline = true;
    await x.page.goto(LIST);
    await expect(t(x.page, "q-card-7741")).toBeVisible();
    await expect(x.page.getByRole("alert").filter({ hasText: "אין חיבור לשרת" })).toBeVisible();
    expect(await opacity(x.page, "q-list")).toBe("0.6");
    x.net.offline = false;
    await btn(x.page, "נסו שוב").click();
    await expect.poll(() => opacity(x.page, "q-list")).toBe("1");
    await expect(x.page.getByRole("alert").filter({ hasText: "אין חיבור לשרת" })).toHaveCount(0);
    await x.done();
  });

  test("the list is asked for once: when the server lets him in, and at once on the next visit; a failure is said", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker", "phone", true);
    const asked = () => s.countOf("quotes_search");
    const shown = async () => { await expect.poll(() => opacity(x.page, "q-list")).toBe("1"); await expect(t(x.page, "q-card-7741")).toBeVisible(); await x.page.waitForTimeout(200); };
    const d = door();
    x.net.late.app_bootstrap = d.shut;
    await x.page.goto(LIST);
    await expect.poll(() => x.page.getByText("טוען…").count()).toBeGreaterThan(0);
    await x.page.waitForTimeout(300);
    expect(asked()).toBe(0); // nobody knows yet that he may see it
    d.open();
    await shown();
    expect(asked()).toBe(1);

    await x.page.goto(LIST);
    await shown();
    expect(asked()).toBe(2);

    let n = 0;
    await x.page.route(/\/rpc\/quotes_search/, (r) => (++n === 1 ? json(r, { code: "PGRST000", message: "?" }, 503) : r.fallback()));
    await x.page.goto(LIST);
    await expect(x.page.getByRole("alert").filter({ hasText: "השרת לא ענה" })).toBeVisible();
    expect(await opacity(x.page, "q-list")).toBe("0.6");
    expect(n).toBe(1);
    await btn(x.page, "נסו שוב").click();
    await shown();
    expect(n).toBe(2);

    // An address that opens another screen does not need the list.
    for (const url of [QUOTE, "admin/quotes/?view=mine"]) await x.page.goto(url);
    await expect(x.page.getByText("אין תיקונים שנשמרו")).toBeVisible();
    expect(n).toBe(2);
    await x.done();
  });

  test("a page of fifty quotes is drawn to its end, and the way back from one leads to the same place", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    for (let n = 7801; n < 7861; n++) s.addQuote(n, { ...structuredClone(s.rivhit.docs.get(7739)!), document_number: `06/00${n}`, customer_name: `לקוח ${n}` });
    const x = await open(browser, baseURL, s, "worker");
    const cards = t(x.page, "q-list").getByRole("listitem");
    await x.page.goto(LIST);
    await expect(cards).toHaveCount(50);
    await kept(x.page, "quotes");
    x.net.late.quotes_search = new Promise(() => undefined);
    await x.page.goto(LIST);
    await expect(cards).toHaveCount(50); // from the last visit
    x.net.late = {};
    await x.page.goto(LIST);
    await expect.poll(() => opacity(x.page, "q-list")).toBe("1");
    await expect(cards).toHaveCount(50);

    const far = cards.nth(35).getByRole("link");
    await far.scrollIntoViewIfNeeded();
    const y = await x.page.evaluate(() => window.scrollY);
    expect(y).toBeGreaterThan(1000);
    await far.click();
    await expect(x.page.getByText(/^טוען את הצעה/).or(t(x.page, "q-line-1")).first()).toBeVisible();
    await x.page.goBack();
    await expect(far).toBeVisible();
    await expect.poll(async () => Math.abs(await x.page.evaluate(() => window.scrollY) - y)).toBeLessThan(80);
    await x.done();
  });

  test("a search typed before the first answer: the late first answer does not cover it", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const d = door();
    x.net.late.quotes_search = d.shut;
    await x.page.goto(LIST);
    await expect.poll(() => s.countOf("quotes_search")).toBe(1);
    x.net.late = {};
    await t(x.page, "q-search").fill("7739");
    await expect(t(x.page, "q-card-7739")).toBeVisible();
    await expect(t(x.page, "q-card-7741")).toHaveCount(0);
    d.open();
    await x.page.waitForTimeout(300);
    await expect(t(x.page, "q-card-7741")).toHaveCount(0);
    await x.done();
  });

  /** The finger goes down on the card and stays there. */
  const press = async (page: Page, id: string) => {
    const b = (await t(page, id).boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
  };

  test("the finger goes down on a quote: one request, and the screen that opens takes its answer", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    await x.page.goto(LIST);
    await expect(t(x.page, "q-card-7741")).toBeVisible();
    const copy = door(); const live = door();
    x.net.late = { quote_get: copy.shut, "edge:details": live.shut };
    await press(x.page, "q-card-7741");
    await expect.poll(() => s.countOf("quote_get")).toBe(1);
    await x.page.mouse.up();
    await expect(x.page.getByText("טוען את הצעה 7741…")).toBeVisible();
    copy.open();
    await expect(x.page.getByRole("heading", { name: "לקוח בדיקה בע״מ" })).toBeVisible();
    expect(s.countOf("quote_get")).toBe(1);
    live.open();
    await expect(t(x.page, "q-line-1")).toBeVisible();
    await x.done();
  });

  test("the finger went down without a network: the screen asks again by itself", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    await s.callEdge("worker", { action: "details", number: 7741 }); // the lines are known
    const x = await open(browser, baseURL, s, "worker");
    await x.page.goto(LIST);
    await expect(t(x.page, "q-card-7741")).toBeVisible();
    x.net.fail.quote_get = { status: 503 };
    await press(x.page, "q-card-7741");
    await expect.poll(() => s.countOf("quote_get")).toBe(1);
    x.net.fail = {};
    await x.page.waitForTimeout(100);
    x.net.late["edge:details"] = new Promise(() => undefined);
    await x.page.mouse.up();
    await expect(t(x.page, "q-line-1")).toBeVisible();
    expect(s.countOf("quote_get")).toBe(2);
    await x.done();
  });

  test("another worker marks a line while the quote is on its way: his mark is there, and mine goes in without a conflict", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    await s.callEdge("worker", { action: "details", number: 7741 });
    const x = await open(browser, baseURL, s, "worker");
    await x.page.goto(LIST);
    await expect(t(x.page, "q-card-7741")).toBeVisible();
    const copy = door();
    x.net.late.quote_get = copy.shut;
    await press(x.page, "q-card-7741");
    await expect.poll(() => s.countOf("quote_get")).toBe(1);
    const lines = s.quotes.get(7741)!.details!.items;
    s.rpc("worker2", "quote_mark_line", { p_number: 7741, p_line: 1, p_item_id: lines[0].item_id, p_line_quantity: lines[0].quantity, p_state: "picked", p_picked_qty: lines[0].quantity, p_note: null, p_expected_version: 0 });
    await x.page.mouse.up();
    copy.open(); // it left the server before the mark
    await expect(t(x.page, "q-line-1")).toHaveAttribute("data-state", "picked");
    await expect(t(x.page, "q-line-1")).toContainText("משה פרץ");
    await btn(t(x.page, "q-line-3"), "לוקט").click();
    await expect.poll(() => s.mark(7741, 3)?.state).toBe("picked");
    expect(s.mark(7741, 1)?.marked_name).toBe("משה פרץ");
    await expect(t(x.page, "q-line-3")).toHaveAttribute("data-state", "picked");
    await x.done();
  });

  test("is sending on: asked once while going from screen to screen, again on coming back, and always before the approvals", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "approver");
    const asked = () => s.countOf("edge:status");
    await x.page.goto(LIST);
    await expect(t(x.page, "q-sending-off")).toBeVisible();
    await t(x.page, "q-card-7741").click();
    await expect(t(x.page, "q-line-1")).toBeVisible();
    await x.page.goBack();
    await btn(x.page, /^התיקונים שלי/).click();
    await expect(x.page.getByText("אין תיקונים שנשמרו")).toBeVisible();
    await btn(x.page, "הצעות").click();
    await expect(t(x.page, "q-card-7741")).toBeVisible();
    expect(asked()).toBe(1);
    // The tab comes back: two events, one question.
    await x.page.waitForTimeout(1100);
    const pending = s.countOf("quotes_pending");
    await x.page.evaluate(() => { window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange")); });
    await expect.poll(asked).toBe(2);
    await x.page.waitForTimeout(200);
    expect(asked()).toBe(2);
    expect(s.countOf("quotes_pending")).toBe(pending + 1);
    // The red button depends on it.
    await btn(x.page, /^אישורים/).click();
    await expect.poll(asked).toBe(3);
    await x.page.waitForTimeout(200);
    expect(asked()).toBe(3);
    await x.done();
  });

  test("the sending was turned on, and an older answer comes after the newer one: the screen does not go back to it", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    s.env = "on";
    const x = await open(browser, baseURL, s, "approver");
    const old = door();
    x.net.late["edge:status"] = old.shut;
    await x.page.goto(LIST);
    await expect.poll(() => s.countOf("edge:status")).toBe(1);
    x.net.late = {};
    s.settings.writes_enabled = true;
    await x.page.waitForTimeout(1100);
    await lookAgain(x.page);
    await expect.poll(() => s.countOf("edge:status")).toBe(2);
    await x.page.waitForTimeout(200);
    old.open();
    await x.page.waitForTimeout(200);
    await expect(t(x.page, "q-sending-off")).toHaveCount(0);
    await x.done();
  });

  test("the notice that the sending is off comes late, and nothing under it moves", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    const top = async () => Math.round((await t(x.page, "q-list").boundingBox())!.y);
    /** Where the list is before the answer comes, and after it. */
    const visit = async () => {
      const d = door();
      x.net.late["edge:status"] = d.shut;
      await x.page.goto(LIST);
      await expect(t(x.page, "q-card-7741")).toBeVisible();
      await expect(t(x.page, "q-sending-off")).toHaveCount(0); // it is not said before it is known
      const before = await top();
      d.open();
      await x.page.waitForTimeout(300);
      return [before, await top()];
    };
    const off = await visit();
    await expect(t(x.page, "q-sending-off")).toBeVisible();
    expect(off[1]).toBe(off[0]);
    // The owner turns it on: its place goes once, and is not kept any more.
    s.env = "on";
    s.settings.writes_enabled = true;
    const on = await visit();
    await expect(t(x.page, "q-sending-off")).toHaveCount(0);
    expect(on[0]).toBe(off[0]);
    expect(on[1]).toBeLessThan(on[0]);
    expect(await visit()).toEqual([on[1], on[1]]);
    await x.done();
  });

  for (const rocket of [true, false]) {
    test(`the rights of the last visit open the screens, and nobody asks for them twice (${rocket ? "one call" : "the old calls"})`, async ({ browser, baseURL }) => {
      const s = new QuotesState();
      const x = await open(browser, baseURL, s, "worker", "phone", rocket);
      await x.page.goto(LIST);
      await expect(t(x.page, "q-card-7741")).toBeVisible();
      const n = s.countOf("my_quote_access");
      expect(n).toBe(rocket ? 0 : 1);
      // Next visit: who he is and what he may do is still on its way.
      const d = door();
      x.net.late.app_bootstrap = d.shut;
      x.net.late.my_quote_access = d.shut;
      await x.page.goto(LIST);
      await expect(t(x.page, "q-card-7741")).toBeVisible();
      await expect.poll(() => opacity(x.page, "q-list")).toBe("1");
      expect(s.countOf("my_quote_access")).toBe(rocket ? 0 : 2);
      d.open();
      await x.done();
    });

    test(`the access was taken away since the last visit: he is sent away, and his lists go (${rocket ? "one call" : "the old calls"})`, async ({ browser, baseURL }) => {
      const s = new QuotesState();
      const x = await open(browser, baseURL, s, "worker", "phone", rocket);
      await x.page.goto(LIST);
      await expect(t(x.page, "q-card-7741")).toBeVisible();
      await kept(x.page, "quotes");
      s.access.delete(PEOPLE.worker.id);
      await x.page.goto(LIST);
      await expect(x.page).toHaveURL(/\/catalog\/?/);
      await expect.poll(() => x.page.evaluate(() => new Promise((ok) => {
        const r = indexedDB.open("kt-rocket");
        r.onsuccess = () => { const g = r.result.transaction("kv").objectStore("kv").getAllKeys(); g.onsuccess = () => { r.result.close(); ok(g.result.filter((k) => String(k).startsWith("last:")).length); }; };
      }))).toBe(0);
      await x.done();
    });

    test(`he was let in since the last visit: he comes in (${rocket ? "one call" : "the old calls"})`, async ({ browser, baseURL }) => {
      const s = new QuotesState();
      s.access.delete(PEOPLE.worker.id);
      const x = await open(browser, baseURL, s, "worker", "phone", rocket);
      await x.page.goto(LIST);
      await expect(x.page).toHaveURL(/\/catalog\/?/);
      s.access.set(PEOPLE.worker.id, "worker");
      await x.page.goto(LIST);
      await expect(t(x.page, "q-card-7741")).toBeVisible();
      await x.done();
    });
  }

  test("the rights are confirmed while he is editing: the editor stays as it is, with the same lock", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker", "phone", true);
    await x.page.goto(LIST);
    await expect(t(x.page, "q-card-7741")).toBeVisible();
    const d = door();
    x.net.late.app_bootstrap = d.shut;
    await x.page.goto(EDIT);
    await expect(t(x.page, "q-editor")).toBeVisible();
    await qty(x.page, 1).fill("20");
    const before = [s.countOf("quote_lock"), s.countOf("edge:details")];
    d.open();
    await x.page.waitForTimeout(500);
    await expect(qty(x.page, 1)).toHaveValue("20");
    expect([s.countOf("quote_lock"), s.countOf("edge:details")]).toEqual(before);
    expect(await drafts(x.page)).toHaveLength(1);
    await x.done();
  });

  test("my corrections: the last ones at once, and nothing can be changed until the server answers", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const id = await prepared(s);
    const x = await open(browser, baseURL, s, "worker");
    const mine = "admin/quotes/?view=mine";
    const box = t(x.page, `q-mine-${id}`);
    await x.page.goto(mine);
    await expect(box).toContainText("ממתין לאישור");
    expect(s.countOf("quotes_mine")).toBe(1); // the badge and the list ask together
    await kept(x.page, "quotes-mine");
    s.rpc("approver", "quote_reject", { p_id: id, p_reason: "חסר פריט", p_expected_version: 2 });
    const d = door();
    x.net.late.quotes_mine = d.shut;
    await x.page.goto(mine);
    await expect(box).toContainText("ממתין לאישור");
    await expect(box).toHaveCSS("opacity", "0.6");
    await expect(btn(box, "ביטול התיקון")).toBeDisabled();
    d.open();
    await expect(box).toContainText("חסר פריט");
    await expect(box).toHaveCSS("opacity", "1");
    await expect(btn(box, "לתקן ולשלוח שוב")).toBeEnabled();
    // And without an answer: to look at only.
    x.net.late = {};
    x.net.fail.quotes_mine = { status: 503 };
    await x.page.goto(mine);
    await expect(x.page.getByRole("alert").filter({ hasText: "השרת לא ענה" })).toBeVisible();
    await expect(btn(box, "לתקן ולשלוח שוב")).toBeDisabled();
    await x.done();
  });

  test("the code of the approvals comes after the page: only for whoever approves, and again when it did not get through", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    await prepared(s);
    for (const who of ["worker", "approver"] as Who[]) {
      const x = await open(browser, baseURL, s, who);
      await x.page.goto(LIST);
      await expect(t(x.page, "q-card-7741")).toBeVisible();
      const later: string[] = [];
      let cut = true;
      await x.page.route(/\/_next\/static\/chunks\/.*\.js/, (r) => { later.push(r.request().url()); return cut ? r.abort("connectionreset") : r.fallback(); });
      await x.page.waitForTimeout(1800);
      // The menu fetches pages ahead too: only the file with the approvals counts.
      const asked = (await Promise.all(later.map(async (u) => (await (await x.page.request.get(u)).text()).includes("q-pending-")))).filter(Boolean).length;
      if (who === "worker") { expect(asked, "a worker does not need it").toBe(0); await x.done(); continue; }
      expect(asked).toBeGreaterThan(0);
      cut = false;
      await btn(x.page, /^אישורים/).click();
      await expect(x.page.getByTestId(/^q-pending-/)).toBeVisible({ timeout: 15_000 });
      await x.done();
    }
  });

  test("an approval can be read while Rivhit is being asked; its buttons come only with the answer", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const id = await prepared(s);
    const x = await open(browser, baseURL, s, "approver");
    const h = await hold(x.page, /\/functions\/v1\/quotes.*/);
    await x.page.goto(itemUrl(id));
    await expect(x.page.getByText("הוכן על ידי: דנה לוי")).toBeVisible();
    await expect(x.page.getByText("טוען ובודק מול רווחית…")).toBeVisible();
    for (const b of ["q-approve", "q-reject-open", "q-cancel"]) await expect(t(x.page, b)).toHaveCount(0);
    h.open();
    await expect(t(x.page, "q-approve")).toBeEnabled();
    await x.done();
  });

  test("the quote changed in Rivhit while the approval was open for reading: it cannot be approved for a moment", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const id = await prepared(s);
    const x = await open(browser, baseURL, s, "approver");
    s.editInRivhit(7741, (d) => { d.items[0].quantity += 1; });
    // Every state of the page is looked at, not only the last one.
    await x.page.addInitScript(() => {
      new MutationObserver(() => { if (document.querySelector('[data-testid="q-approve"]')) (window as unknown as { seen: boolean }).seen = true; }).observe(document, { childList: true, subtree: true });
    });
    await x.page.goto(itemUrl(id));
    await expect(t(x.page, "q-source-changed")).toBeVisible();
    expect(await x.page.evaluate(() => (window as unknown as { seen?: boolean }).seen)).toBeUndefined();
    await x.done();
  });

  test("a saved correction opens with one trip less, unless somebody changed it meanwhile", async ({ browser, baseURL }) => {
    const s = new QuotesState();
    const x = await open(browser, baseURL, s, "worker");
    await s.callEdge("worker", { action: "details", number: 7741 });
    const q = s.quotes.get(7741)!;
    const id = "20000000-0000-4000-8000-000000000777";
    const save = (who: Who, quantity: number, version: number) => s.rpc(who, "quote_save_correction", {
      p_id: id, p_kind: "correction", p_source_number: 7741, p_customer_id: null, p_comments: null, p_reason: "בדיקה", p_base_hash: q.details_hash, p_expected_version: version,
      p_lines: q.details!.items.map((i) => ({ src_line: i.line, item_id: i.item_id, quantity: i.line === 1 ? quantity : i.quantity, price_nis: null })),
    });
    save("worker", 20, 0);
    const url = `${EDIT}&c=${id}`;
    await x.page.goto(url);
    await expect(qty(x.page, 1)).toHaveValue("20");
    expect(s.countOf("quote_correction_get")).toBe(1);

    // The correction was read, and before Rivhit answers an approver changes it.
    const h = await hold(x.page, /\/functions\/v1\/quotes.*/);
    await x.page.goto(url);
    await expect.poll(() => s.countOf("quote_correction_get")).toBe(2);
    s.advance(200_000); // the lock of his last visit is over
    save("approver", 17, 1);
    h.open();
    await expect(qty(x.page, 1)).toHaveValue("17");
    expect(s.countOf("quote_correction_get")).toBe(3);
    await x.done();
  });
});

// ============================================================ stock count ===

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType: _webkit, ...IPHONE_13 } = devices["iPhone 13"];
const IGNORED = [/favicon/i, /manifest/i, /font/i, /Failed to load resource/i];

async function phone(browser: Browser, baseURL: string | undefined, prepare: (c: BrowserContext) => Promise<void>) {
  const context = await browser.newContext({ ...IPHONE_13, locale: "he-IL", baseURL });
  await prepare(context);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !IGNORED.some((re) => re.test(m.text()))) errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("dialog", (d) => void d.accept());
  return { page, context, done: async () => { expect(errors).toEqual([]); await context.close(); } };
}

test.describe("stock count", () => {
  const ROBOT = BY_SKU("6928810168960"); const FROZEN = BY_SKU("6928817371677"); const HELI = BY_SKU("6924050751115");
  const count = (browser: Browser, baseURL: string | undefined, s: InvState) => phone(browser, baseURL, (c) => mockInventory(c, s));
  const scan = async (page: Page, code: string) => { await page.getByTestId("inv-scan-input").focus(); await keys(page, code); };
  const item = (page: Page) => page.getByTestId("inv-item-name");
  const counter = (page: Page) => page.getByTestId("inv-counter");
  const save = async (page: Page, q: string) => { await page.getByTestId("inv-qty").fill(q); await page.keyboard.press("Enter"); };
  const said = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });

  test("a scan shows the item with the first answer; its category follows", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, []);
    const x = await count(browser, baseURL, s);
    await x.page.goto(`admin/inventory/?count=${id}`);
    await expect(counter(x.page)).toHaveText("נספרו 0 פריטים");
    const d = door();
    s.late = { inv_products_info: d.shut };
    await scan(x.page, ROBOT.sku);
    await expect(item(x.page)).toHaveText(ROBOT.name);
    await expect(x.page.getByTestId("inv-qty")).toBeFocused();
    await expect(x.page.getByTestId("inv-category")).toHaveText("…"); // never "without a category" before it is known
    d.open();
    await expect(x.page.getByTestId("inv-category")).toHaveText("רכבים");
    // Known now: the next time nobody is asked.
    const n = callsOf(s, "inv_products_info").length;
    await btn(x.page, "ביטול").click();
    await scan(x.page, ROBOT.sku);
    await expect(x.page.getByTestId("inv-category")).toHaveText("רכבים");
    expect(callsOf(s, "inv_products_info")).toHaveLength(n);
    await x.done();
  });

  test("a saved count: the next scan waits for one answer only, and the list that is read behind wins", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, []);
    const x = await count(browser, baseURL, s);
    await x.page.goto(`admin/inventory/?count=${id}`);
    await scan(x.page, ROBOT.sku);
    await expect(item(x.page)).toHaveText(ROBOT.name);
    const read = door(); const rivhit = door();
    s.late = { inventory_counts: read.shut, inventory_count_lines: read.shut, "sync:capture_baseline": rivhit.shut };
    await save(x.page, "42");
    await expect(said(x.page, `נשמר: ${ROBOT.name} — 42 יח׳. נספר פריט אחד.`)).toBeVisible();
    await expect(counter(x.page)).toHaveText("נספר פריט אחד");
    await expect(x.page.getByTestId("inv-recent")).toContainText(ROBOT.name);
    await expect(x.page.getByTestId("inv-scan-input")).toBeFocused();
    await scan(x.page, HELI.sku);
    await expect(item(x.page)).toHaveText(HELI.name);
    // Another person counted something in the same count: it comes with the next list.
    const other = s.lines[0];
    s.lines.push({ ...other, id: "3333dddd-0000-4000-8000-00000000ffff", product_id: FROZEN.id, product_name: FROZEN.name, counted_qty: 5, rivhit_baseline_qty: 120 });
    s.late = {};
    await save(x.page, "7");
    await expect(counter(x.page)).toHaveText("נספרו 3 פריטים");
    read.open(); // the older list knows neither of the two
    rivhit.open();
    await x.page.waitForTimeout(300);
    await expect(counter(x.page)).toHaveText("נספרו 3 פריטים");
    await expect(x.page.getByTestId("inv-recent")).toContainText(HELI.name);
    await x.done();
  });

  test("a list that was read before a save and comes after it does not take the save off the screen", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, []);
    const x = await count(browser, baseURL, s);
    await x.page.goto(`admin/inventory/?count=${id}`);
    await expect(counter(x.page)).toHaveText("נספרו 0 פריטים");
    const first = door(); const second = door();
    s.late = { inventory_count_lines: first.shut };
    await scan(x.page, ROBOT.sku);
    await save(x.page, "42");
    await expect(counter(x.page)).toHaveText("נספר פריט אחד");
    s.late = { inventory_count_lines: second.shut };
    await scan(x.page, HELI.sku);
    await save(x.page, "7");
    await expect(counter(x.page)).toHaveText("נספרו 2 פריטים");
    first.open();
    await x.page.waitForTimeout(300);
    await expect(counter(x.page)).toHaveText("נספרו 2 פריטים");
    // Scanned again: the quantity that was saved, not "not counted yet".
    await scan(x.page, HELI.sku);
    await expect(x.page.getByTestId("inv-saved-qty")).toHaveText("7");
    second.open();
    await x.page.waitForTimeout(300);
    await expect(counter(x.page)).toHaveText("נספרו 2 פריטים");
    await x.done();
  });

  test("another person counts the same item before the list is read again: the server refuses, and both numbers are shown", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, []);
    const x = await count(browser, baseURL, s);
    await x.page.goto(`admin/inventory/?count=${id}`);
    await expect(counter(x.page)).toHaveText("נספרו 0 פריטים");
    s.late = { inventory_count_lines: new Promise(() => undefined), "sync:capture_baseline": new Promise(() => undefined) };
    await scan(x.page, ROBOT.sku);
    await save(x.page, "42");
    await expect(counter(x.page)).toHaveText("נספר פריט אחד");
    Object.assign(s.lines[0], { counted_qty: 50, version: 2 });
    await scan(x.page, ROBOT.sku);
    await expect(x.page.getByTestId("inv-saved-qty")).toHaveText("42");
    await btn(x.page, "החלפת הכמות").click();
    await save(x.page, "43");
    await expect(x.page.getByTestId("inv-conflict-theirs")).toHaveText("50");
    expect(s.lines[0]).toMatchObject({ counted_qty: 50, version: 2 });
    await x.done();
  });

  test("the next item is scanned while the last one is being saved: it opens by itself, and nothing is lost", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, []);
    const x = await count(browser, baseURL, s);
    await x.page.goto(`admin/inventory/?count=${id}`);
    await scan(x.page, ROBOT.sku);
    await expect(item(x.page)).toHaveText(ROBOT.name);
    const d = door();
    s.late = { inv_save_line: d.shut };
    await save(x.page, "42");
    await expect(btn(x.page, "שומר…")).toBeVisible();
    await keys(x.page, HELI.sku); // into the quantity field, where the focus is
    await expect(item(x.page)).toHaveText(ROBOT.name);
    d.open();
    await expect(item(x.page)).toHaveText(HELI.name);
    await expect(x.page.getByTestId("inv-qty")).toHaveValue("");
    await expect(said(x.page, `נשמר: ${ROBOT.name} — 42 יח׳`)).toBeVisible();
    expect(s.lines.map((l) => [l.product_id, l.counted_qty])).toEqual([[ROBOT.id, 42]]);
    await x.done();
  });

  test("the save fails after the next item was scanned: the first one stays open with its number, never the second", async ({ browser, baseURL }) => {
    const s = newInvState({ failSaves: 1 });
    const id = seedDraftCount(s, []);
    const x = await count(browser, baseURL, s);
    await x.page.goto(`admin/inventory/?count=${id}`);
    await scan(x.page, ROBOT.sku);
    await expect(item(x.page)).toHaveText(ROBOT.name);
    const h = await hold(x.page, /\/rpc\/inv_save_line$/);
    await save(x.page, "42");
    await keys(x.page, HELI.sku);
    h.open();
    await expect(x.page.getByRole("alert").filter({ hasText: "השמירה נכשלה — הערך נשמר במכשיר" })).toBeVisible();
    await expect(item(x.page)).toHaveText(ROBOT.name);
    await expect(x.page.getByTestId("inv-qty")).toHaveValue("42");
    await expect(counter(x.page)).toHaveText("נספרו 0 פריטים");
    await btn(x.page, "נסו שוב").first().click();
    await expect(counter(x.page)).toHaveText("נספר פריט אחד");
    expect(s.lines).toHaveLength(1);
    await x.done();
  });

  test("the summary right after a save: Rivhit's quantity comes into the table by itself, and then it can be approved", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, []);
    const x = await count(browser, baseURL, s);
    await x.page.goto(`admin/inventory/?count=${id}`);
    await scan(x.page, ROBOT.sku);
    const d = door();
    s.late = { "sync:capture_baseline": d.shut };
    const list = await hold(x.page, /\/rest\/v1\/inventory_count_lines/); // the read behind the save
    await save(x.page, "42");
    await expect(counter(x.page)).toHaveText("נספר פריט אחד");
    await expect.poll(() => callsOf(s, "sync:capture_baseline").length).toBe(1);
    // The server's list does not have it yet either.
    s.lines[0].rivhit_baseline_qty = null;
    list.open();
    await btn(x.page, "סיכום ואישור").click();
    const row = x.page.getByTestId("inv-review-table").locator("tbody tr").last();
    await expect(row).toHaveAttribute("data-unverified", "1");
    s.lines[0].rivhit_baseline_qty = 40;
    d.open();
    await expect(row).not.toHaveAttribute("data-unverified", "1");
    await expect(row).toContainText("+2");
    await x.page.getByTestId("inv-approve").click();
    await expect(x.page.getByTestId("inv-count-status")).toBeVisible();
    expect(callsOf(s, "sync:capture_baseline")).toHaveLength(1);
    await x.done();
  });

  test("an edit and a removal in the list show at once and stay, also when an older list comes later", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, [[ROBOT.sku, 40], [HELI.sku, 10], [FROZEN.sku, 120]]);
    const x = await count(browser, baseURL, s);
    await x.page.goto(`admin/inventory/?count=${id}&view=items`);
    await expect(btn(x.page, `שינוי הכמות של ${ROBOT.name}`)).toBeVisible();
    const old = door();
    s.late = { inventory_count_lines: old.shut };
    await btn(x.page, `שינוי הכמות של ${ROBOT.name}`).click();
    await x.page.getByLabel(/כמות חדשה/).fill("44");
    await x.page.keyboard.press("Enter");
    await expect(said(x.page, `נשמר: ${ROBOT.name} — 44 יח׳.`)).toBeVisible();
    s.late = { inventory_count_lines: new Promise(() => undefined) };
    await btn(x.page, `מחיקת ${HELI.name} מהספירה`).click();
    await expect(x.page.getByText(`״${HELI.name}״ נמחק מהספירה.`)).toBeVisible();
    await expect(counter(x.page)).toHaveText("נספרו 2 פריטים");
    old.open(); // the list of before the removal
    await x.page.waitForTimeout(300);
    await expect(counter(x.page)).toHaveText("נספרו 2 פריטים");
    await expect(btn(x.page, `מחיקת ${HELI.name} מהספירה`)).toHaveCount(0);
    await x.done();
  });

  test("Enter again and again while the answer to an edit arrives: one save, and nobody is blamed for a change", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, [[ROBOT.sku, 40]]);
    const x = await count(browser, baseURL, s);
    await x.page.goto(`admin/inventory/?count=${id}&view=items`);
    await btn(x.page, `שינוי הכמות של ${ROBOT.name}`).click();
    await x.page.getByLabel(/^כמות חדשה/).fill("50");
    const d = door();
    s.late = { inv_save_line: d.shut };
    await x.page.keyboard.press("Enter");
    await expect.poll(() => callsOf(s, "inv_save_line").length).toBe(1);
    // Between every two tasks of the page, also in the moment after the answer when the field is still there.
    const keysPressed = x.page.evaluate(async () => {
      const field = document.activeElement!;
      let n = 0;
      for (const end = performance.now() + 1500; performance.now() < end; n++) {
        field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        await new Promise((ok) => { const c = new MessageChannel(); c.port1.onmessage = ok; c.port2.postMessage(0); });
      }
      return n;
    });
    await x.page.waitForTimeout(300);
    d.open();
    expect(await keysPressed).toBeGreaterThan(100);
    await expect(said(x.page, "נשמר")).toContainText("50");
    expect(callsOf(s, "inv_save_line")).toHaveLength(1);
    await expect(x.page.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(0);
    await x.done();
  });

  /** The server refuses to write for some minutes, as during its move to another place. */
  const paused = async (page: Page) => {
    const p = { on: true };
    await page.route(/\/rpc\/inv_save_line$/, (r) => (p.on && r.request().method() === "POST"
      ? r.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, json: { code: "PT503", message: "האתר עובר לשרת מהיר יותר.", details: null, hint: null } }) : r.fallback()));
    return p;
  };
  const alert = (page: Page, text: string) => page.getByRole("alert").filter({ hasText: text });

  test("the server takes no writes for a while: the number stays on the phone, and nothing takes its place without a word", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, []);
    const x = await count(browser, baseURL, s);
    await x.page.goto(`admin/inventory/?count=${id}`);
    const pause = await paused(x.page);
    await scan(x.page, ROBOT.sku);
    await save(x.page, "42");
    await expect(alert(x.page, "השמירה נכשלה — הערך נשמר במכשיר")).toBeVisible();
    await btn(x.page.getByTestId("inv-item-card"), "ביטול").click();
    await scan(x.page, ROBOT.sku); // the same item from another shelf
    await expect(alert(x.page, `ל״${ROBOT.name}״ מחכה במכשיר הכמות 42`)).toBeVisible();
    await expect(item(x.page)).toHaveCount(0);
    await x.page.reload();
    await expect(alert(x.page, "42")).toBeVisible();
    pause.on = false;
    await btn(x.page, "נסו שוב").first().click();
    await expect(counter(x.page)).toHaveText("נספר פריט אחד");
    expect(s.lines.map((l) => [l.product_id, l.counted_qty])).toEqual([[ROBOT.id, 42]]);
    await scan(x.page, ROBOT.sku);
    await expect(x.page.getByTestId("inv-saved-qty")).toHaveText("42");
    await x.done();
  });

  test("numbers that only this phone has: the count is not approved over them", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, [[HELI.sku, 10]]);
    const x = await count(browser, baseURL, s);
    await x.page.goto(`admin/inventory/?count=${id}`);
    await expect(counter(x.page)).toHaveText("נספר פריט אחד");
    const pause = await paused(x.page);
    await scan(x.page, ROBOT.sku);
    await save(x.page, "42");
    await expect(alert(x.page, "השמירה נכשלה — הערך נשמר במכשיר")).toBeVisible();
    await btn(x.page, "סיכום ואישור").click();
    await x.page.getByTestId("inv-approve").click();
    await expect(alert(x.page, "כמות אחת שמורה רק במכשיר הזה")).toBeVisible();
    expect(s.counts[0].status).toBe("draft");
    pause.on = false;
    await btn(x.page, "ספירה").click();
    await btn(x.page, "נסו שוב").first().click();
    await expect(counter(x.page)).toHaveText("נספרו 2 פריטים");
    await btn(x.page, "סיכום ואישור").click();
    await x.page.getByTestId("inv-approve").click();
    await expect.poll(() => s.counts[0].status).not.toBe("draft");
    await x.done();
  });

  /** The answer to one call reaches the page right after the n-th key that is pressed from now on. */
  const answerAfterKey = (page: Page, name: string, n: number, status = 0) => page.evaluate(([call, nth, failed]) => {
    let pressed = 0;
    const key = new Promise<void>((ok) => document.addEventListener("keydown", () => { if (++pressed === nth) ok(); }, true));
    const real = window.fetch;
    window.fetch = async (u, i) => {
      if (!String(u).endsWith(`/rpc/${call}`)) return real(u, i);
      window.fetch = real;
      const r = failed ? new Response("{}", { status: failed }) : await real(u, i);
      await key;
      return r;
    };
  }, [name, n, status] as const);

  test("the scanner reads twice, and the item opens in the middle of the second read: its end is not taken as the quantity", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, []);
    const x = await count(browser, baseURL, s);
    await x.page.goto(`admin/inventory/?count=${id}`);
    await expect(counter(x.page)).toHaveText("נספרו 0 פריטים");
    for (const nth of [8, 10, 12]) {
      await answerAfterKey(x.page, "inv_lookup", ROBOT.sku.length + 1 + nth);
      await scan(x.page, ROBOT.sku);
      await keys(x.page, ROBOT.sku);
      await expect(item(x.page)).toHaveText(ROBOT.name);
      await expect(x.page.getByTestId("inv-qty")).toHaveValue("");
      await expect(x.page.getByTestId("inv-scan-input")).toHaveValue("");
      await btn(x.page.getByTestId("inv-item-card"), "ביטול").click();
    }
    expect(callsOf(s, "inv_save_line")).toHaveLength(0);
    await x.done();
  });

  test("the item is open, with the cursor in its quantity, in the very step in which the answer comes: no key of a second read is left behind", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, []);
    const x = await count(browser, baseURL, s);
    // Where a key would go that is the next thing to happen after the answer.
    await x.page.addInitScript(() => {
      const text = Response.prototype.text;
      Response.prototype.text = function (this: Response) {
        const answer = text.call(this);
        if (/inv_lookup/.test(this.url)) void answer.then(() => {
          const next = new MessageChannel();
          next.port1.onmessage = () => { document.documentElement.dataset.next = document.activeElement?.getAttribute("data-testid") ?? "nowhere"; };
          next.port2.postMessage(0);
        });
        return answer;
      };
    });
    await x.page.goto(`admin/inventory/?count=${id}`);
    await scan(x.page, ROBOT.sku);
    await expect(item(x.page)).toHaveText(ROBOT.name);
    await expect(x.page.locator("html")).toHaveAttribute("data-next", "inv-qty");
    await x.done();
  });

  test("the next box is scanned before the first one has opened: it is said, and the first opens. The same code twice is only a second read", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, []);
    const x = await count(browser, baseURL, s);
    await x.page.goto(`admin/inventory/?count=${id}`);
    await expect(counter(x.page)).toHaveText("נספרו 0 פריטים");
    let answer = () => {};
    s.late = { inv_lookup: new Promise<void>((ok) => { answer = ok; }) };
    const missed = x.page.getByRole("alert").filter({ hasText: "הסריקה לא נקלטה. סרקו שוב." });
    await scan(x.page, ROBOT.sku);
    await expect(x.page.getByText("מחפש…")).toBeVisible();
    await keys(x.page, ROBOT.sku);
    await keys(x.page, "12"); // a quantity, typed too early
    await expect(x.page.getByTestId("inv-scan-input")).toHaveValue("");
    await expect(missed).toHaveCount(0);
    await keys(x.page, HELI.sku);
    await expect(missed).toBeVisible();
    answer();
    s.late = {};
    await expect(item(x.page)).toHaveText(ROBOT.name);
    await expect(x.page.getByTestId("inv-qty")).toHaveValue("");
    await expect(missed).toBeVisible();
    await keys(x.page, HELI.sku);
    await expect(item(x.page)).toHaveText(HELI.name);
    await expect(missed).toHaveCount(0);
    expect(callsOf(s, "inv_save_line")).toHaveLength(0);
    await x.done();
  });

  test("the save fails in the middle of the next scan: the end of the code does not become a part of the quantity", async ({ browser, baseURL }) => {
    for (const nth of [1, 4, 8]) {
      const s = newInvState();
      const id = seedDraftCount(s, []);
      const x = await count(browser, baseURL, s);
      await x.page.goto(`admin/inventory/?count=${id}`);
      await scan(x.page, ROBOT.sku);
      await expect(item(x.page)).toHaveText(ROBOT.name);
      await answerAfterKey(x.page, "inv_save_line", 1 + nth, 503); // Enter, and so many of the next code
      await save(x.page, "42");
      await expect(btn(x.page, "שומר…")).toBeVisible();
      await keys(x.page, HELI.sku);
      await expect(btn(x.page, "שמור והמשך")).toBeEnabled();
      await expect(x.page.getByTestId("inv-qty")).toHaveValue("42");
      await expect(item(x.page)).toHaveText(ROBOT.name);
      await x.done();
    }
  });

  test("the same number is in the server already: his own request that came twice is a success, another person's shelf is a question", async ({ browser, baseURL }) => {
    for (const mine of [true, false]) {
      const s = newInvState();
      const id = seedDraftCount(s, []);
      const x = await count(browser, baseURL, s);
      await x.page.goto(`admin/inventory/?count=${id}`);
      await scan(x.page, ROBOT.sku);
      await expect(item(x.page)).toHaveText(ROBOT.name);
      // Written before his request arrives. The browser itself sends one again when the line broke before the answer.
      seedDraftCount(s, [[ROBOT.sku, 12]]);
      s.counts.pop();
      Object.assign(s.lines[0], { count_id: id, ...(mine ? {} : { counted_by: "99999999-0000-4000-8000-000000000009" }) });
      await save(x.page, "12");
      if (mine) await expect(said(x.page, `נשמר: ${ROBOT.name} — 12 יח׳`)).toBeVisible();
      else {
        await expect(x.page.getByTestId("inv-conflict-theirs")).toHaveText("12");
        await btn(x.page, "להוסיף 12 ל-12 = 24").click();
        await expect(said(x.page, `נשמר: ${ROBOT.name} — 24 יח׳`)).toBeVisible();
      }
      expect(s.lines.map((l) => l.counted_qty)).toEqual([mine ? 12 : 24]);
      await x.done();
    }
  });

  test("two people add the same number to what was counted: the second one is asked, and nothing is lost", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, [[ROBOT.sku, 12]]);
    const x = await count(browser, baseURL, s);
    await x.page.goto(`admin/inventory/?count=${id}`);
    await scan(x.page, ROBOT.sku);
    await expect(x.page.getByTestId("inv-saved-qty")).toHaveText("12");
    await btn(x.page, "הוספה לכמות").click();
    // The other one found five on his shelf as well, and was a moment faster: 12 + 5.
    Object.assign(s.lines[0], { counted_qty: 17, version: s.lines[0].version + 1, counted_by: "99999999-0000-4000-8000-000000000009" });
    await save(x.page, "5");
    await expect(x.page.getByTestId("inv-conflict-theirs")).toHaveText("17");
    await btn(x.page, "להוסיף 5 ל-17 = 22").click();
    await expect(said(x.page, `נשמר: ${ROBOT.name} — 22 יח׳`)).toBeVisible();
    expect(s.lines.map((l) => l.counted_qty)).toEqual([22]);
    await x.done();
  });

  test("an amount that was added waits on the phone, and another person saves the same total meanwhile: he is asked, and can add his", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, [[ROBOT.sku, 12]]);
    const x = await count(browser, baseURL, s);
    await x.page.goto(`admin/inventory/?count=${id}`);
    const pause = await paused(x.page);
    await scan(x.page, ROBOT.sku);
    await expect(item(x.page)).toHaveText(ROBOT.name);
    await btn(x.page, "הוספה לכמות").click();
    await save(x.page, "5");
    await expect(alert(x.page, "השמירה נכשלה — הערך נשמר במכשיר")).toBeVisible();
    await btn(x.page.getByTestId("inv-item-card"), "ביטול").click();
    pause.on = false;
    Object.assign(s.lines[0], { counted_qty: 17, version: s.lines[0].version + 1, counted_by: "99999999-0000-4000-8000-000000000009" });
    await btn(x.page, "נסו שוב").first().click();
    await btn(x.page, "להוסיף 5 ל-17 = 22").click();
    await expect(said(x.page, `נשמר: ${ROBOT.name} — 22 יח׳`)).toBeVisible();
    expect(s.lines.map((l) => l.counted_qty)).toEqual([22]);
    await x.done();
  });

  test("a quantity that was typed before the item was open does not stand before the next code", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, []);
    const x = await count(browser, baseURL, s);
    await x.page.goto(`admin/inventory/?count=${id}`);
    const d = door();
    s.late = { inv_lookup: d.shut };
    await scan(x.page, ROBOT.sku);
    await x.page.keyboard.type("12", { delay: 150 });
    d.open();
    await expect(item(x.page)).toHaveText(ROBOT.name);
    await expect(x.page.getByTestId("inv-scan-input")).toHaveValue("");
    await save(x.page, "12");
    await expect(said(x.page, `נשמר: ${ROBOT.name} — 12 יח׳`)).toBeVisible();
    await keys(x.page, HELI.sku);
    await expect(item(x.page)).toHaveText(HELI.name);
    await x.done();
  });

  test("the count was approved on another phone: a number that waits here stays, and the message names it", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, [[HELI.sku, 10]]);
    const x = await count(browser, baseURL, s);
    await x.page.goto(`admin/inventory/?count=${id}`);
    const pause = await paused(x.page);
    await scan(x.page, ROBOT.sku);
    await save(x.page, "42");
    await expect(alert(x.page, "השמירה נכשלה — הערך נשמר במכשיר")).toBeVisible();
    await btn(x.page.getByTestId("inv-item-card"), "ביטול").click();
    pause.on = false;
    s.counts[0].status = "done";
    await btn(x.page, "נסו שוב").first().click();
    await expect(alert(x.page, `לא נשמר: ${ROBOT.name} — 42 יח׳`)).toBeVisible();
    s.counts[0].status = "draft"; // opened again
    await btn(x.page, "נסו שוב").first().click();
    await expect(said(x.page, `נשמר: ${ROBOT.name} — 42 יח׳`)).toBeVisible();
    await x.done();
  });

  test("the list comes back with another person's number while the card is open: he adds to what he reads, and the server refuses", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, [[ROBOT.sku, 42]]);
    const x = await count(browser, baseURL, s);
    await x.page.goto(`admin/inventory/?count=${id}`);
    await expect(counter(x.page)).toHaveText("נספר פריט אחד");
    const list = await hold(x.page, /\/rest\/v1\/inventory_count_lines/); // the read behind the next save
    await scan(x.page, HELI.sku);
    await save(x.page, "7");
    await expect(said(x.page, `נשמר: ${HELI.name}`)).toBeVisible();
    await scan(x.page, ROBOT.sku);
    await expect(x.page.getByTestId("inv-saved-qty")).toHaveText("42");
    await btn(x.page, "הוספה לכמות").click();
    Object.assign(s.lines.find((l) => l.product_id === ROBOT.id)!, { counted_qty: 50, version: 2 });
    list.open();
    await expect(x.page.getByTestId("inv-recent")).toContainText("50");
    await expect(x.page.getByTestId("inv-saved-qty")).toHaveText("42");
    await save(x.page, "5");
    await expect(x.page.getByTestId("inv-conflict-theirs")).toHaveText("50");
    expect(s.lines.find((l) => l.product_id === ROBOT.id)).toMatchObject({ counted_qty: 50, version: 2 });
    await x.done();
  });

  test("the code of the item form does not come: the item stays open with its number, and the next tap brings the form", async ({ browser, baseURL }) => {
    const s = newInvState();
    const id = seedDraftCount(s, []);
    const x = await count(browser, baseURL, s);
    let gone = true;
    await x.page.route(/_next\/static\/chunks\//, async (r) => {
      // The page itself has started by then.
      const started = await x.page.evaluate(() => !!document.querySelector('[data-testid="inv-counter"]')).catch(() => false);
      return gone && started ? r.abort() : r.fallback();
    });
    await x.page.goto(`admin/inventory/?count=${id}`);
    await expect(counter(x.page)).toHaveText("נספרו 0 פריטים");
    await scan(x.page, ROBOT.sku);
    await x.page.getByTestId("inv-qty").fill("42");
    await btn(x.page, "עריכת פריט").click();
    await expect(alert(x.page, "הטופס לא נטען. בדקו את החיבור ונסו שוב.")).toBeVisible();
    await expect(x.page.getByTestId("inv-qty")).toHaveValue("42");
    gone = false;
    await btn(x.page, "עריכת פריט").click();
    await expect(x.page.getByRole("region", { name: "עריכת פריט" })).toBeVisible();
    await expect(alert(x.page, "הטופס לא נטען")).toHaveCount(0);
    await x.done();
  });

  test("next visit: the last counts at once; going on with one works, a new one waits for the server", async ({ browser, baseURL }) => {
    const s = newInvState();
    const done = seedDraftCount(s, [[ROBOT.sku, 40]]);
    Object.assign(s.counts[0], { status: "done", finished_at: "2026-11-24T10:00:00Z", note: "" });
    const x = await count(browser, baseURL, s);
    const start = btn(x.page, "ספירה חדשה");
    await x.page.goto("admin/inventory/");
    await expect(start).toBeEnabled();
    await kept(x.page, "inventory-counts");
    // Somebody opened a count since then.
    const open2 = seedDraftCount(s, [[HELI.sku, 10]]);
    const d = door();
    s.late = { inventory_counts: d.shut };
    await x.page.goto("admin/inventory/");
    const old = x.page.getByRole("region", { name: "ספירות קודמות" }).getByRole("button");
    await expect(old).toHaveCount(1);
    await expect(old).toHaveCSS("opacity", "0.6");
    await expect(start).toBeDisabled();
    await expect(x.page.getByRole("status").filter({ hasText: "טוען…" })).toBeVisible();
    d.open();
    await expect(btn(x.page, "המשך ספירה")).toBeVisible();
    await expect(old).toHaveCSS("opacity", "1");
    await expect(start).toHaveCount(0); // the open one goes on
    await kept(x.page, "inventory-counts");

    // From memory: the count opens at once, and its lines come from the server.
    s.late = { inventory_counts: new Promise(() => undefined) };
    await x.page.goto("admin/inventory/");
    await expect(btn(x.page, "המשך ספירה")).toBeVisible();
    s.late = {};
    await btn(x.page, "המשך ספירה").click();
    await expect(x.page).toHaveURL(new RegExp(open2));
    await expect(counter(x.page)).toHaveText("נספר פריט אחד");
    expect(done).not.toBe(open2);

    // And without a server: to look at only.
    await x.page.route(/\/rest\/v1\/inventory_counts/, (r) => r.abort("failed"));
    await x.page.goto("admin/inventory/");
    await expect(x.page.getByRole("alert").filter({ hasText: "טעינת הספירות נכשלה" })).toBeVisible(GIVES_UP);
    await expect(btn(x.page, "המשך ספירה")).toBeVisible();
    await x.done();
  });

  for (const fails of [false, true]) {
    test(`first visit on this phone: the counts are asked for while he is still unknown${fails ? ", and a failure is said" : ", and only once"}`, async ({ browser, baseURL }) => {
      const s = newInvState();
      seedDraftCount(s, [[ROBOT.sku, 40]]);
      const x = await phone(browser, baseURL, (c) => mockInventory(c, s, "manager", true));
      const who = await hold(x.page, /\/rpc\/app_bootstrap/);
      let asked = 0;
      await x.page.route(/\/rest\/v1\/inventory_counts/, (r) => (++asked === 1 && fails ? json(r, { code: "XX000", message: "?" }, 400) : r.fallback()));
      await x.page.goto("admin/inventory/");
      await expect.poll(() => asked).toBe(1);
      await expect(btn(x.page, "המשך ספירה")).toHaveCount(0);
      who.open();
      if (fails) {
        await expect(x.page.getByRole("alert").filter({ hasText: "טעינת הספירות נכשלה" })).toBeVisible();
        await btn(x.page, "נסו שוב").click();
      }
      await expect(btn(x.page, "המשך ספירה")).toBeVisible();
      await expect(btn(x.page, "ספירה חדשה")).toHaveCount(0); // one is open
      await x.page.waitForTimeout(200);
      expect(asked).toBe(fails ? 2 : 1);
      await x.done();
    });
  }

  test("the state of the update service is asked once, also after going out and in", async ({ browser, baseURL }) => {
    const s = newInvState();
    seedDraftCount(s, [[ROBOT.sku, 40]]);
    const x = await count(browser, baseURL, s);
    await x.page.goto("admin/inventory/");
    await expect(x.page.getByTestId("inv-sim-banner")).toBeVisible();
    await btn(x.page, "המשך ספירה").click();
    await expect(counter(x.page)).toHaveText("נספר פריט אחד");
    await x.page.goBack();
    await x.page.locator("#main-content").getByRole("link", { name: "ניהול" }).click();
    await btn(x.page, "קטלוג").click();
    await x.page.getByRole("link", { name: /פתיחת ספירת מלאי/ }).click();
    await expect(x.page.getByTestId("inv-sim-banner")).toBeVisible();
    await expect(btn(x.page, "המשך ספירה")).toBeVisible();
    expect(callsOf(s, "sync:status")).toHaveLength(1);
    await x.done();
  });

  test("a counter who lost his access since the last visit is sent away; one who got it comes in", async ({ browser, baseURL }) => {
    const s = newInvState({ staff: { access: staffAccessFor("count_only") } });
    seedDraftCount(s, [[ROBOT.sku, 40]]);
    const x = await phone(browser, baseURL, (c) => mockInventory(c, s, "customer"));
    await x.page.goto("admin/inventory/");
    await expect(btn(x.page, "המשך ספירה")).toBeVisible();
    s.staff = { access: staffAccessFor(null) };
    await x.page.goto("admin/inventory/");
    await expect(x.page).toHaveURL(/\/catalog\/?/);
    s.staff = { access: staffAccessFor("count_only") };
    await x.page.goto("admin/inventory/");
    await expect(btn(x.page, "המשך ספירה")).toBeVisible();
    await x.done();
  });
});

// ================================================================== admin ===

const json = (r: Route, body: unknown, status = 200) => r.fulfill({ status, json: body, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "content-range": "0-0/1" } }).catch(() => undefined);
const boss = async (c: BrowserContext, rocket = true) => {
  const profile = { ...PROFILE, role: "manager", full_name: "מנהלת בדיקה" };
  await mockSupabase(c, { rocket, shop: newShop({ profile, staff: { ...staffAccessFor("owner") } }) });
  await seedSession(c, {});
};
const order = (n: number, more: Record<string, unknown> = {}) => ({
  ...ORDER, id: `${String(n).padStart(8, "0")}-2222-3333-4444-555555555555`, business_name: `עסק ${n}`, contact_name: "איש קשר", contact_phone: "0501234567", contact_email: "", user_id: USER.id,
  rivhit_doc_id: null, rivhit_doc_link: null, rivhit_error: null, created_at: new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString(), order_items: ORDER.order_items.map((i) => ({ ...i, id: `${n}-${i.id}`, product_sku: "" })), ...more,
});

test.describe("admin", () => {
  test("orders: the last ones at once and dim; what changes an order waits for the answer", async ({ browser, baseURL }) => {
    let orders = [order(3), order(2), order(1)];
    const patched: unknown[] = [];
    let late = Promise.resolve();
    let down = false;
    const x = await phone(browser, baseURL, async (c) => {
      await boss(c);
      await c.route(/\/rest\/v1\/orders/, async (r) => {
        if (r.request().method() === "PATCH") { patched.push(r.request().postDataJSON()); return json(r, []); }
        if (down) return r.abort("failed");
        const now = structuredClone(orders);
        await late;
        return json(r, now);
      });
    });
    const status = (n: number) => x.page.getByLabel(`סטטוס הזמנה ${String(n).padStart(8, "0")}`);
    await x.page.goto("admin/");
    await expect(x.page.getByText("3 הזמנות · 3 התקבלו")).toBeVisible();
    await expect(status(3)).toBeEnabled();
    await kept(x.page, "admin-orders");

    orders = [order(4), order(3, { status: "done" }), order(2), order(1)];
    const d = door();
    late = d.shut;
    await x.page.goto("admin/");
    await expect(x.page.getByText("עסק 3")).toBeVisible();
    await expect(x.page.getByText("טוען הזמנות…")).toBeVisible();
    await expect(status(3)).toBeDisabled();
    await expect(btn(x.page, "שליחה עכשיו").first()).toBeDisabled();
    await expect(x.page.getByText("עסק 4")).toHaveCount(0);
    d.open();
    await expect(x.page.getByText("4 הזמנות · 3 התקבלו")).toBeVisible();
    await expect(x.page.getByText("עסק 4")).toBeVisible();
    await expect(status(3)).toHaveValue("done");
    await status(3).selectOption("processing");
    await expect.poll(() => patched).toEqual([{ status: "processing" }]);

    // The server does not answer: the last ones stay, and cannot be changed.
    late = Promise.resolve();
    down = true;
    await x.page.goto("admin/");
    await expect(x.page.getByText("טעינת ההזמנות נכשלה.")).toBeVisible(GIVES_UP);
    await expect(status(4)).toBeDisabled();
    down = false;
    await btn(x.page, "רענון").click();
    await expect(status(4)).toBeEnabled();
    await x.done();
  });

  test("orders, first visit on this phone: asked for while she is still unknown, once, and shown to a manager only", async ({ browser, baseURL }) => {
    for (const role of ["manager", "customer"] as const) {
      const got: string[] = [];
      const x = await phone(browser, baseURL, async (c) => {
        await mockSupabase(c, { rocket: true, shop: newShop({ profile: { ...PROFILE, role } }) });
        await seedSession(c, {});
        await c.route(/\/rest\/v1\/orders/, (r) => { got.push(r.request().url()); return json(r, [order(1)]); });
      });
      const who = await hold(x.page, /\/rpc\/app_bootstrap/);
      await x.page.goto("admin/");
      await expect.poll(() => got.length).toBe(1);
      await expect(x.page.getByText("עסק 1")).toHaveCount(0);
      who.open();
      if (role === "manager") await expect(x.page.getByText("עסק 1")).toBeVisible();
      else await expect(x.page).toHaveURL(/\/catalog\/?/);
      await x.page.waitForTimeout(200);
      expect(got).toHaveLength(1);
      await x.done();
    }
  });

  test("orders with hundreds of lines: as many as fit are kept for the next visit", async ({ browser, baseURL }) => {
    const big = (n: number) => order(n, { order_items: Array.from({ length: 300 }, (_, i) => ({ ...ORDER.order_items[0], id: `${n}-${i}`, product_name: `מוצר עם שם ארוך כמו בקטלוג ${i}`, product_sku: "" })) });
    const orders = [big(20), ...Array.from({ length: 19 }, (_, i) => big(19 - i))];
    let late = Promise.resolve();
    const x = await phone(browser, baseURL, async (c) => {
      await boss(c);
      await c.route(/\/rest\/v1\/orders/, async (r) => { await late; return json(r, orders); });
    });
    await x.page.goto("admin/");
    await expect(x.page.getByText("20 הזמנות · 20 התקבלו")).toBeVisible();
    await kept(x.page, "admin-orders");
    late = new Promise(() => undefined);
    await x.page.goto("admin/");
    await expect(x.page.getByText("עסק 20")).toBeVisible();
    const seen = await x.page.getByLabel(/^סטטוס הזמנה/).count();
    expect(seen).toBeGreaterThan(1);
    expect(seen).toBeLessThan(20);
    await x.done();
  });

  test("orders: a long list is drawn to the end, and a refresh keeps it on the screen", async ({ browser, baseURL }) => {
    const orders = Array.from({ length: 45 }, (_, i) => order(45 - i));
    let late = Promise.resolve();
    const x = await phone(browser, baseURL, async (c) => {
      await boss(c);
      await c.route(/\/rest\/v1\/orders/, async (r) => { await late; return json(r, orders); });
    });
    await x.page.goto("admin/");
    await expect(x.page.getByLabel(/^סטטוס הזמנה/)).toHaveCount(45);
    const d = door();
    late = d.shut;
    await btn(x.page, "רענון").click();
    await expect(x.page.getByText("טוען הזמנות…")).toBeVisible();
    await expect(x.page.getByLabel(/^סטטוס הזמנה/)).toHaveCount(45);
    await expect(x.page.getByLabel("סטטוס הזמנה 00000045")).toBeDisabled();
    d.open();
    await expect(x.page.getByLabel("סטטוס הזמנה 00000045")).toBeEnabled();
    await x.done();
  });

  test("the notice about quotes that wait comes late, and the orders under it do not move", async ({ browser, baseURL }) => {
    let late = Promise.resolve();
    let corrections: unknown[] = [{ id: "c1", status: "submitted" }];
    const x = await phone(browser, baseURL, async (c) => {
      await boss(c);
      await c.route(/\/rest\/v1\/orders/, (r) => json(r, [order(1)]));
      await c.route(/\/rpc\/quotes_pending/, async (r) => { const now = { corrections, alerts: [] }; await late; return json(r, now); });
    });
    const notice = x.page.getByTestId("admin-quotes-waiting");
    const top = async () => Math.round((await x.page.getByText("עסק 1").boundingBox())!.y);
    await x.page.goto("admin/");
    await expect(notice).toBeVisible();
    const y = await top();
    const d = door();
    late = d.shut;
    corrections = [];
    await x.page.goto("admin/");
    await expect(x.page.getByText("עסק 1")).toBeVisible();
    await expect(notice).toHaveCount(0); // nothing is said before it is known
    expect(await top()).toBe(y);
    d.open(); // nothing waits any more
    await expect.poll(top).toBeLessThan(y);
    await expect(notice).toHaveCount(0);
    await x.done();
  });

  test("the tabs are on the screen before the page can answer a tap: until then they are off", async ({ browser, baseURL }) => {
    const x = await phone(browser, baseURL, (c) => boss(c));
    const code = await hold(x.page, /\/_next\/static\/chunks\/.*\.js/);
    await x.page.goto("admin/", { waitUntil: "commit" });
    const tab = btn(x.page, "קטלוג");
    await expect(tab).toBeVisible();
    await expect(tab).toBeDisabled();
    code.open();
    await tab.click();
    await expect(x.page.getByRole("link", { name: /פתיחת ספירת מלאי/ })).toBeVisible();
    await x.done();
  });

  test("catalogue tab: the answer to the first letters comes after the last one, and does not replace it", async ({ browser, baseURL }) => {
    const row = (name: string) => ({ id: name, name, price: 10, sku: "1", picture_link: "", stock_quantity: 1, rotation_override: 0, display_qty: 1, display_name: "", carton_qty: null, min_order_qty: 1, order_step: 1, sell_by: "unit" });
    const slow = door();
    const asked: string[] = [];
    const x = await phone(browser, baseURL, async (c) => {
      await boss(c);
      await c.route(/\/rest\/v1\/products/, async (r) => {
        const or = new URL(r.request().url()).searchParams.get("or") ?? "";
        if (!or) return json(r, [row("מוצר ראשון")]);
        asked.push(or);
        if (or.includes("%כד%")) { await slow.shut; return json(r, [row("כד חרס")]); }
        return json(r, [row("כדור גומי")]);
      });
    });
    await x.page.goto("admin/");
    await btn(x.page, "קטלוג").click();
    const field = x.page.getByLabel("חיפוש מוצר לפי שם או קוד");
    await expect(x.page.getByText("מוצר ראשון")).toBeVisible();
    await field.fill("כד");
    await expect.poll(() => asked.length).toBe(1);
    await expect(x.page.getByText("מוצר ראשון")).toBeVisible(); // the list does not disappear while he types
    await field.fill("כדור");
    await expect(x.page.getByText("כדור גומי")).toBeVisible();
    slow.open();
    await x.page.waitForTimeout(300);
    await expect(x.page.getByText("כדור גומי")).toBeVisible();
    await expect(x.page.getByText("כד חרס")).toHaveCount(0);
    await x.done();
  });

  test("customers: the list does not wait for the orders, and says nothing about them before they are here", async ({ browser, baseURL }) => {
    const d = door();
    let fail = false;
    const person = { ...PROFILE, id: "p-1", business_name: "חנות הבדיקה", created_at: "2026-01-01T00:00:00Z" };
    const x = await phone(browser, baseURL, async (c) => {
      await boss(c);
      await c.route(/\/rest\/v1\/profiles/, (r) => json(r, [person]));
      await c.route(/\/rest\/v1\/customers/, (r) => json(r, []));
      await c.route(/\/rest\/v1\/orders/, async (r) => { await d.shut; return fail ? json(r, { message: "x" }, 500) : json(r, []); });
    });
    await x.page.goto("admin/customers/");
    await expect(x.page.getByText("חנות הבדיקה")).toBeVisible();
    await expect(x.page.getByText("עוד לא הזמין")).toHaveCount(0);
    d.open();
    await expect(x.page.getByText("עוד לא הזמין")).toBeVisible();
    fail = true;
    await x.page.goto("admin/customers/");
    await expect(x.page.getByText("היסטוריית ההזמנות לא נטענה")).toBeVisible(GIVES_UP);
    await expect(x.page.getByText("עוד לא הזמין")).toHaveCount(0);
    await x.done();
  });

  test("a customer's catalogue: products and prices are read side by side, and a late list does not undo what was done", async ({ browser, baseURL }) => {
    const product = (n: number) => ({ id: `p${n}`, name: `מוצר מספר ${n}`, sku: String(n), price: 10, category: "כדורים", picture_link: "", rotation_override: 0, barcode: null, is_active: true, group_id: 1 });
    const members = new Map([[1, 9]]) as Map<number, number | null>;
    let late = Promise.resolve();
    const x = await phone(browser, baseURL, async (c) => {
      await boss(c);
      await c.route(/\/rest\/v1\/collections/, (r) => json(r, [{ id: "c1", slug: "s", name: "רשת הבדיקה", show_prices: true, discount_percent: 0, is_active: true, created_at: "2026-01-01T00:00:00Z", collection_products: [{ count: members.size }] }]));
      await c.route(/\/rest\/v1\/products/, (r) => json(r, [product(1), product(2)]));
      await c.route(/\/rest\/v1\/price_overrides/, (r) => json(r, [{ product_id: "p2", price: 8 }]));
      await c.route(/\/rest\/v1\/collection_products/, async (r) => {
        const m = r.request().method();
        const n = Number((new URL(r.request().url()).searchParams.get("product_id") ?? "").slice(4));
        if (m === "POST") { members.set(Number(r.request().postDataJSON().product_id.slice(1)), null); return json(r, null, 201); }
        if (m === "PATCH") { members.set(n, r.request().postDataJSON().price_override); return json(r, [{ product_id: `p${n}` }]); }
        if (m === "DELETE") { members.delete(n); return json(r, []); }
        const now = [...members].map(([k, v], i) => ({ sort_order: i, price_override: v, added_at: null, products: product(k) }));
        await late;
        return json(r, now);
      });
    });
    await x.page.goto("admin/collections/");
    await x.page.locator("#col-toggle-c1").click();
    const list = x.page.getByText(/^בקטלוג \(/);
    await expect(list).toHaveText("בקטלוג (1)");
    await btn(x.page, "הצגת הרשימה").click();
    const d = door();
    late = d.shut;
    await btn(x.page, "+ הוספה לקטלוג").click();
    await expect(list).toHaveText("בקטלוג (2)");
    // While the list is on its way: a price for the first one, and the second one goes out again.
    await x.page.getByLabel("שינוי מחיר למוצר מספר 1 בקטלוג").click();
    await x.page.locator('input[value="9"]').fill("7");
    await x.page.keyboard.press("Enter");
    await expect(x.page.getByText("נקבע מחיר ₪7.00 ל״מוצר מספר 1״", { exact: false })).toBeVisible();
    await x.page.getByLabel("הסרת מוצר מספר 2 מהקטלוג").first().click();
    await expect(list).toHaveText("בקטלוג (1)");
    d.open(); // the list of before both
    await x.page.waitForTimeout(400);
    await expect(list).toHaveText("בקטלוג (1)");
    await expect(x.page.locator(`#col-editor-c1`)).toContainText("7");
    await expect(x.page.locator(`#col-editor-c1`)).not.toContainText("₪9");
    await x.done();
  });
});

// ============================================================== the frame ===

test.describe("with every call to the server held back", () => {
  const PAGES: [url: string, title: string | RegExp][] = [
    ["admin/", "ניהול"], ["admin/quotes/", "הצעות מחיר"], ["admin/inventory/", "ספירת מלאי"], ["admin/customers/", "לקוחות"], ["admin/collections/", "קטלוגים מותאמים ללקוחות"],
    ["admin/prices/", "שינוי מחירים"], ["admin/hidden/", "הסתרה מהאתר"], ["admin/finished/", "מוצרים שנגמרו"], ["admin/agents/", "סוכנים"], ["admin/team/", "ניהול הרשאות"], ["admin/images-review/", "יישור תמונות"], ["admin/fix-images/", "תיקון תמונות"],
    ["admin/collect/", "גבייה"], ["admin/customer/", "כרטיס לקוח"], ["admin/reports/", "דוחות"],
  ];
  for (const known of [false, true]) {
    test(`every admin page shows its title and the menu, ${known ? "on a repeat visit" : "on the first visit"}`, async ({ browser, baseURL }) => {
      test.slow();
      const x = await phone(browser, baseURL, async (c) => { await boss(c); await c.route(/\/rest\/v1\/orders/, (r) => json(r, [order(1)])); });
      if (known) {
        await x.page.goto("admin/");
        await expect(x.page.getByText("עסק 1")).toBeVisible();
        await kept(x.page, "admin-orders");
      }
      await x.page.route(/\/(rest|functions|auth)\/v1\//, () => new Promise(() => undefined));
      for (const [url, title] of PAGES) {
        await x.page.goto(url);
        await expect(x.page.getByRole("heading", { level: 1, name: title }), url).toBeVisible();
        await expect(x.page.locator("header").first(), url).toBeVisible();
        await expect(x.page.getByText(/טוען|בודק/).first(), url).toBeVisible();
      }
      if (known) { await x.page.goto("admin/"); await expect(x.page.getByText("עסק 1")).toBeVisible(); }
      await x.done();
    });
  }
});

test("every product of the stock count mock has a category, so \"…\" can only mean that it is on its way", () => {
  expect(INV_PRODUCTS.every((p) => !!p.category)).toBe(true);
});
