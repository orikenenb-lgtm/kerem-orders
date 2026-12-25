import { expect, devices, type Browser, type CDPSession, type Locator, type Page } from "@playwright/test";
import { mockQuotes, newNet, QuotesState, ROCKET, type Net, type Who } from "./mockQuotes";

// What the price-quote specs share: a signed-in phone or desktop, taps, scans, and a prepared correction.

const SHOTS = process.env.QUOTES_SHOTS_DIR ?? "test-results/quotes-shots";

// iPhone 13 metrics on the project's Chromium (the descriptor's webkit default is dropped).
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType: _webkit, ...IPHONE_13 } = devices["iPhone 13"];
export type Device = "phone" | "desktop";
export const DEVICES: Device[] = ["phone", "desktop"];
const IGNORED = [/favicon/i, /manifest/i, /font/i, /Failed to load resource/i];

export type Session = { page: Page; net: Net; dialogs: { answer: boolean; seen: string[] }; device: Device; done: () => Promise<void> };
export async function open(browser: Browser, baseURL: string | undefined, s: QuotesState, who: Who | null, device: Device = "phone", rocket = ROCKET): Promise<Session> {
  const context = await browser.newContext({ ...(device === "phone" ? IPHONE_13 : { viewport: { width: 1280, height: 900 } }), locale: "he-IL", baseURL });
  const net = newNet();
  await mockQuotes(context, s, who, net, rocket);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !IGNORED.some((re) => re.test(m.text()))) errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  const dialogs = { answer: true, seen: [] as string[] };
  page.on("dialog", (d) => { dialogs.seen.push(d.message()); void (dialogs.answer ? d.accept() : d.dismiss()); });
  return { page, net, dialogs, device, done: async () => { expect(errors).toEqual([]); await context.close(); } };
}

/** For whoever scans piece by piece. Without it one scan marks the whole line. Before the first page of the test. */
export const pieceByPiece = (x: Session) => x.page.addInitScript(() => localStorage.setItem("kt-pick-one-by-one", "1"));

export const t = (p: Page, id: string) => p.getByTestId(id);
export const btn = (p: Page | Locator, name: string | RegExp) => p.getByRole("button", { name, exact: typeof name === "string" });
export const qty = (p: Page, line: number) => t(p, `q-e-${line}`).getByTestId("q-e-qty");
export const shot = (x: Session, name: string, fullPage = true) => x.page.screenshot({ path: `${SHOTS}/${name}-${x.device === "phone" ? 390 : 1280}.png`, fullPage });

/** Nothing sticks out sideways; on a phone every control is big enough for a thumb. */
export async function layout(x: Session, where: string) {
  const r = await x.page.evaluate((phone) => {
    const box = (e: Element) => e.getBoundingClientRect();
    const name = (e: Element) => `${e.tagName} ${(e.textContent || e.getAttribute("aria-label") || e.id).slice(0, 40)} ${Math.round(box(e).width)}x${Math.round(box(e).height)}`;
    const all = [...document.querySelectorAll("#main-content *")].filter((e) => box(e).width > 0);
    return {
      over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      outside: all.filter((e) => box(e).left < -1 || box(e).right > innerWidth + 1).slice(0, 5).map(name),
      small: phone ? all.filter((e) => e.matches("button, a, summary, textarea, input:not([type=radio], [type=checkbox])") && (box(e).height < 43.5 || box(e).width < 43.5)).map(name) : [],
    };
  }, x.device === "phone");
  expect.soft(r, where).toEqual({ over: 0, outside: [], small: [] });
}

const scanners = new WeakMap<Page, { wire: CDPSession; at: number }>();
/**
 * A wedge scanner: fast keys, then Enter. Where the focus is, there it lands. The keys carry their own times, 5 ms apart:
 * a busy machine must not turn the scanner into a person. "|" in the code = a hole of 300 ms, "¦" = one of 90. `ahead` = it is pressed
 * so many ms from now, and the next call goes on right behind it.
 */
export async function keys(page: Page, code: string, { ahead = 0, enter = true } = {}) {
  const w = scanners.get(page) ?? { wire: await page.context().newCDPSession(page), at: 0 };
  scanners.set(page, w);
  w.at = Math.max(w.at, Date.now() + ahead);
  const press = (key: string, text: string, windowsVirtualKeyCode: number) => {
    const e = { key, windowsVirtualKeyCode, timestamp: (w.at += 5) / 1000 };
    return [w.wire.send("Input.dispatchKeyEvent", { ...e, type: "keyDown", text, unmodifiedText: text }), w.wire.send("Input.dispatchKeyEvent", { ...e, type: "keyUp" })];
  };
  const sent = [...code].flatMap((c) => { if (c !== "|" && c !== "¦") return press(c, c, c.toUpperCase().charCodeAt(0)); w.at += c === "|" ? 300 : 90; return []; });
  await Promise.all([...sent, ...(enter ? press("Enter", "\r", 13) : [])]);
}
export async function scan(page: Page, code: string) {
  await t(page, "inv-scan-input").focus();
  await keys(page, code);
}
/** After the screen moved by itself, a tap counts only 400 ms later (components/tapGuard.ts). Nobody's finger is faster. */
export const still = (page: Page) => page.waitForTimeout(480);
/** The window that says what is not in the order takes no answer in its first 700 ms: nobody has read it by then. */
export const read = async (page: Page) => { await expect(t(page, "q-status-ask")).toBeVisible(); await page.waitForTimeout(780); };
export const LIST = "admin/quotes/";
export const QUOTE = "admin/quotes/?q=7741";
export const EDIT = "admin/quotes/?q=7741&view=edit";
export const line = (page: Page, n: number) => t(page, `q-line-${n}`);
export const marksOf = (s: QuotesState) => s.marks.map((m) => [m.line, m.state, m.picked_qty]).sort();
/** On the screen, and nothing lies on top of it. */
export const reachable = (where: Locator) => expect.poll(() => where.evaluate((e) => {
  const r = e.getBoundingClientRect();
  return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
})).toBe(true);
/** The five-minute job. */
export async function syncList(s: QuotesState) { s.advance(61_000); await s.cron("sync_list"); }
export const lookAgain = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));
export const drafts = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("kt_quote_draft")));

export async function writeNote(page: Page, text: string) {
  await still(page);
  const box = page.getByRole("region", { name: "הערה להצעה" });
  await btn(box, "הוספת הערה").click();
  await t(page, "q-note").fill(text);
  await btn(box, "שמירה").click();
}
export async function openEditor(page: Page, url = EDIT) {
  await page.goto(url);
  await expect(t(page, "q-editor")).toBeVisible();
}
export async function toReview(page: Page) {
  await still(page);
  await t(page, "q-to-review").click();
  await expect(t(page, "q-review")).toBeVisible();
}
export async function submit(page: Page) {
  await toReview(page);
  await t(page, "q-submit").click();
  await expect(t(page, "q-done")).toBeVisible();
}
/** A submitted correction by the worker, made without a browser. */
export async function prepared(s: QuotesState, quantity = 20, number = 7741, comments: string | null = null): Promise<string> {
  await s.callEdge("worker", { action: "details", number });
  const q = s.quotes.get(number)!;
  const id = `20000000-0000-4000-8000-${String(s.nextId()).padStart(12, "0")}`;
  s.rpc("worker", "quote_save_correction", {
    p_id: id, p_kind: "correction", p_source_number: number, p_customer_id: null, p_comments: comments, p_reason: "חסר במדף", p_base_hash: q.details_hash, p_expected_version: 0,
    p_lines: q.details!.items.map((i) => ({ src_line: i.line, item_id: i.item_id, quantity: i.line === 1 ? quantity : i.quantity, price_nis: null })),
  });
  s.rpc("worker", "quote_submit", { p_id: id, p_expected_version: 1 });
  return id;
}
export const itemUrl = (id: string) => `admin/quotes/?view=approvals&c=${id}`;
/** The quotes we made. A cancel leaves one more document behind, and that one is not a quote. */
export const newDocs = (s: QuotesState) => [...s.rivhit.docs].filter(([n, d]) => n >= 7750 && !d.comments.startsWith("ביטול הצעת מחיר ")).map(([n]) => n);
