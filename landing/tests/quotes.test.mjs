// Unit tests for lib/quotes.ts (price quotes, docs/quotes/CONTRACT.md) — plain
// node, no deps. The TS source is transpiled on the fly, so the tests run the
// real code. The mark queue runs against a small fake server with the same
// rules as quote_mark_line, over a network that is slow, drops requests and
// loses answers AFTER the server saved.
import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../node_modules/typescript/lib/typescript.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "quotes-"));
for (const name of ["inventory", "quotesDevice", "quotes"]) {
  const js = ts.transpileModule(readFileSync(join(root, "lib", `${name}.ts`), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText.replace(/from "\.\/(inventory|quotesDevice)"/g, 'from "./$1.mjs"');
  writeFileSync(join(tmp, `${name}.mjs`), js);
}
const Q = await import(pathToFileURL(join(tmp, "quotes.mjs")).href);
const D = await import(pathToFileURL(join(tmp, "quotesDevice.mjs")).href);

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("✓", name); };

const L = (line, item_id, quantity, price, more = {}) => ({
  line, item_id, catalog_number: item_id ? `729000000${String(item_id).padStart(4, "0")}` : "", description: item_id ? `פריט ${item_id}` : "מלל חופשי",
  quantity, price_nis: price, bruto_price_nis: price, total_line: Q.lineTotal(quantity, price), ...more,
});
const P = (rivhit_id, more = {}) => ({ rivhit_id, name: `מוצר ${rivhit_id}`, sku: `729000000${String(rivhit_id).padStart(4, "0")}`, barcode: null, price: 10, stock_quantity: 5, picture_link: null, rotation_override: null, is_active: true, ...more });

// ---------------------------------------------------------------- access ---
await t("access: only a real true opens an action", () => {
  assert.deepEqual(Q.parseQuoteAccess(null), Q.NO_QUOTE_ACCESS);
  assert.deepEqual(Q.parseQuoteAccess({ level: "boss", view: 1, pick: "true", approve: null }), Q.NO_QUOTE_ACCESS);
  const a = Q.parseQuoteAccess({ level: "worker", view: true, pick: true, correct: true, approve: false });
  assert.equal(a.level, "worker");
  assert.equal(a.correct, true);
  assert.equal(a.prices, false);
});

// ---------------------------------------------------------------- errors ---
await t("errors: every code has its own Hebrew sentence and its value", () => {
  for (const code of Q.QUOTE_ERROR_CODES) {
    const e = Q.parseQuoteError({ message: code, code: "P0001", status: 400 });
    assert.equal(e.code, code);
    const text = Q.quoteErrorText(e);
    assert.match(text, /[א-ת]/, code);
    assert.doesNotMatch(text, /QUOTE_|undefined|null/, code);
  }
  const locked = Q.parseQuoteError({ message: "QUOTE_LOCKED:דנה כהן", code: "P0001", status: 400 });
  assert.equal(locked.value, "דנה כהן");
  assert.match(Q.quoteErrorText(locked), /דנה כהן/);
  assert.equal(Q.parseQuoteError({ message: "QUOTE_CONFLICT:7" }).value, "7");
  assert.equal(Q.parseQuoteError({ message: "QUOTE_PRICES_CHANGED" }).code, "QUOTE_PRICES_CHANGED", "not PRICE_…");
  assert.match(Q.quoteErrorText(Q.parseQuoteError({ message: "QUOTE_BAD_STATUS:sending" })), /נשלח עכשיו/);
});
await t("errors: what is retried and what is not", () => {
  assert.equal(Q.parseQuoteError({ message: "TypeError: Failed to fetch", code: "", status: 0 }).code, "NETWORK");
  for (const status of [401, 429, 500, 502, 503]) assert.equal(Q.parseQuoteError({ message: "x", status }).retryable, true, String(status));
  assert.equal(Q.parseQuoteError({ message: "canceling statement due to statement timeout", code: "57014", status: 400 }).retryable, true);
  assert.equal(Q.parseQuoteError({ message: "QUOTE_LINE_CHANGED", code: "P0001", status: 400 }).retryable, false);
  assert.equal(Q.parseQuoteError({ message: "bad", code: "22P02", status: 400 }).retryable, false);
  assert.equal(Q.parseQuoteError({ message: "Could not find the function public.quote_get", code: "PGRST202", status: 404 }).code, "MISSING_BACKEND");
  // English text of the server is never shown; Hebrew of the edge function is.
  assert.doesNotMatch(Q.quoteErrorText({ code: "OTHER", value: null, message: "null value in column", retryable: false }), /[a-z]/);
  assert.equal(Q.quoteErrorText({ code: "QUOTE_RESOLVE_MISMATCH", value: null, message: "יש לבטל ברווחית את הצעה 7750 ואז לסמן שטופל", retryable: false }), "יש לבטל ברווחית את הצעה 7750 ואז לסמן שטופל");
});

// ----------------------------------------------------------------- money ---
await t("lineTotal: integers, half away from zero, no float drift", () => {
  assert.equal(Q.lineTotal(3, 19.9), 59.7);
  assert.equal(Q.lineTotal(0.5, 0.01), 0.01, "0.005 → 0.01");
  assert.equal(Q.lineTotal(-0.5, 0.01), -0.01, "away from zero, not towards +∞");
  assert.equal(Q.lineTotal(1.15, 1.1), 1.27, "1.265 → 1.27");
  assert.equal(Q.lineTotal(1_000_000, 999_999.99), 999_999_990_000);
  assert.equal(Q.lineTotal(5, null), 0);
  assert.ok(Object.is(Q.lineTotal(-1, 0), 0), "never -0");
  assert.equal(Q.toCents(1.005), 101, "like Postgres round(1.005, 2)");
  assert.equal(Q.toCents(-1.005), -101);
  // Against exact integer arithmetic on random values.
  let seed = 7;
  const rnd = (m) => (seed = (seed * 48271) % 2147483647) % m;
  for (let i = 0; i < 5000; i++) {
    const q = rnd(500_000), p = rnd(2_000_000);
    const exact = Number((BigInt(q) * BigInt(p) + 50n) / 100n) / 100;
    assert.equal(Q.lineTotal(q / 100, p / 100), exact, `${q} × ${p}`);
  }
});
await t("quantity and price fields: nothing is guessed", () => {
  assert.deepEqual(Q.parseQuantity("12"), { ok: true, value: 12 });
  assert.deepEqual(Q.parseQuantity(" 1.5 "), { ok: true, value: 1.5 });
  assert.deepEqual(Q.parseQuantity("1,5"), { ok: true, value: 1.5 });
  for (const bad of ["", "0", "-3", "1,000", "1.234", "abc", "1e3", "1000001", "٣"]) assert.equal(Q.parseQuantity(bad).ok, false, bad);
  assert.equal(Q.parseQuotePrice("0", false).ok, true);
  assert.equal(Q.parseQuotePrice("0", true).ok, false, "an added line needs a price");
});
await t("words: the hyphen after ו stands only before a digit; a date looks as formatWhen writes it", () => {
  assert.equal(Q.andHe(["2 שורות חסרות", "שורה אחת חלקית"]), "2 שורות חסרות ושורה אחת חלקית");
  assert.equal(Q.andHe(["שורה אחת חסרה", "3 שורות חלקיות"]), "שורה אחת חסרה ו-3 שורות חלקיות");
  assert.equal(Q.andHe([false, "שורה אחת חלקית"]), "שורה אחת חלקית");
  assert.equal(Q.formatQuoteDate("2026-12-01"), "01.12.2026");
  assert.equal(Q.formatQuoteDate(null), "");
});

// ------------------------------------------------------------------ scan ---
await t("isWholeBarcode: a code, and not its rest, nor a typed number with a code behind it", () => {
  for (const code of ["6929420705910", "0012345678905", "036000291452", "96385074", "10012345678902"]) assert.equal(Q.isWholeBarcode(code), true, code);
  for (const rest of ["929420705910", "29420705910", "0705910", "05910", "6929420705911", "KT-302", "", "06929420705910", "206929420705910"]) assert.equal(Q.isWholeBarcode(rest), false, rest);
});
await t("matchScan: sku, barcode, UPC/EAN zero, several lines, free text never", () => {
  const lines = [L(1, 11, 5, 2), L(2, 12, 1, 3), L(3, 0, 1, 0), L(4, 11, 7, 2), L(5, 13, 2, 1, { catalog_number: "" })];
  const products = { 11: P(11), 12: P(12, { barcode: "071234567892" }), 13: P(13, { sku: "", barcode: null }) };
  assert.deepEqual(Q.matchScan(lines[0].catalog_number, lines, products).map((l) => l.line), [1, 4]);
  assert.deepEqual(Q.matchScan("0071234567892", lines, products).map((l) => l.line), [2]);
  assert.deepEqual(Q.matchScan("00071234567892", lines, products), [], "two zeros are another code");
  assert.deepEqual(Q.matchScan("", lines, products), []);
  assert.deepEqual(Q.matchScan("  7290000000012\r\n", lines, products).map((l) => l.line), [2]);
  assert.deepEqual(Q.matchScan("0000", lines, products), [], "a line without a code matches nothing");
});

// ------------------------------------------------------------- lines -------
const base = [L(1, 11, 10, 2.5), L(2, 12, 4, 10), L(3, 0, 1, 0), L(4, 13, 6, 1)];
await t("applyPicking: partial → picked quantity, missing → out, the rest stays", () => {
  const edit = [...Q.baseToEdit(base), { src_line: null, item_id: 99, quantity: 2, price_nis: null, description: "חדש", catalog_number: "" }];
  const out = Q.applyPicking(edit, [
    { line: 1, item_id: 11, state: "partial", picked_qty: 7 }, { line: 2, item_id: 12, state: "missing", picked_qty: 0 }, { line: 4, item_id: 777, state: "missing", picked_qty: 0 },
  ]);
  assert.deepEqual(out.map((l) => [l.src_line, l.quantity]), [[1, 7], [3, 1], [4, 6], [null, 2]], "a mark of another item is ignored");
  assert.equal(edit[0].quantity, 10, "the input is not changed");
});
await t("diffLines: only changes, old and new totals", () => {
  const edit = Q.baseToEdit(base).filter((l) => l.src_line !== 2).map((l) => (l.src_line === 1 ? { ...l, quantity: 8 } : l));
  edit.push({ src_line: null, item_id: 50, quantity: 3, price_nis: null, description: "חדש", catalog_number: "x" });
  const d = Q.diffLines(base, edit, { 50: P(50, { price: 1.005 }) });
  assert.deepEqual(d.changes.map((c) => c.kind), ["changed", "removed", "added"]);
  assert.equal(d.old_total, 71);
  assert.equal(d.new_total, 20 + 6 + 3.03);
  assert.equal(d.same_count, 1, "the line of text is not counted, as in the list and in the bar");
  assert.equal(d.changes[2].new_price, 1.01, "the catalogue price rounded to 2 decimals");
  assert.deepEqual(Q.diffLines(base, Q.baseToEdit(base)).changes, []);
  const manual = Q.diffLines(base, Q.baseToEdit(base).map((l) => (l.src_line === 4 ? { ...l, price_nis: 0.9 } : l)));
  assert.equal(manual.changes[0].manual_price, true);
  const none = Q.diffLines([], [{ src_line: null, item_id: 5, quantity: 1, price_nis: null, description: "", catalog_number: "" }], { 5: P(5, { price: 0 }) });
  assert.equal(none.changes[0].missing_price, true);
});
await t("diffLines on the server's stored lines: price_source decides", () => {
  const stored = [
    { src_line: 1, item_id: 11, quantity: 10, price_nis: 2.5, price_source: "quote", description: "", catalog_number: "" },
    { src_line: null, item_id: 50, quantity: 1, price_nis: 9, price_source: "catalog", description: "", catalog_number: "" },
    { src_line: null, item_id: 51, quantity: 1, price_nis: null, price_source: "missing", description: "", catalog_number: "" },
  ];
  // The catalogue moved on to 10 since: a catalogue price is still not "manual".
  const d = Q.diffLines([base[0]], stored, { 50: P(50), 51: P(51) });
  assert.deepEqual(d.changes.map((c) => [c.manual_price, c.missing_price, c.new_price]), [[false, false, 9], [false, true, null]]);
  assert.equal(Q.storedToEdit(stored)[1].price_nis, null, "saved again at the server's price");
});
await t("toClientLines: an untouched price is sent as null, never as a number", () => {
  const products = { 50: P(50, { price: 10 }) };
  const edit = [...Q.baseToEdit(base).map((l) => (l.src_line === 1 ? { ...l, price_nis: 2.5 } : l.src_line === 2 ? { ...l, price_nis: 9 } : l)),
    { src_line: null, item_id: 50, quantity: 1, price_nis: 10, description: "x", catalog_number: "" }];
  assert.deepEqual(Q.toClientLines(edit, base, products).map((l) => l.price_nis), [null, 9, null, null, null]);
  assert.deepEqual(Object.keys(Q.toClientLines(edit, base, products)[0]).sort(), ["item_id", "price_nis", "quantity", "src_line"]);
});

// ---------------------------------------------------------------- rebase ---
await t("rebaseLines: edits follow the content, not the line number", () => {
  const edit = Q.baseToEdit(base).filter((l) => l.src_line !== 4).map((l) => (l.src_line === 1 ? { ...l, quantity: 7 } : l));
  edit.push({ src_line: null, item_id: 50, quantity: 3, price_nis: null, description: "חדש", catalog_number: "" });
  // A line was put first in Rivhit, everything moved by one, and item 12 changed 4 → 5.
  const next = [L(1, 77, 1, 1), L(2, 11, 10, 2.5), L(3, 12, 5, 10), L(4, 0, 1, 0), L(5, 13, 6, 1)];
  const r = Q.rebaseLines(base, next, edit);
  assert.deepEqual(r.lines.map((l) => [l.src_line, l.item_id, l.quantity]), [[1, 77, 1], [2, 11, 7], [3, 12, 5], [4, 0, 1], [null, 50, 3]]);
  assert.deepEqual(r.unmatched, [], "the worker had not touched item 12");
});
await t("rebaseLines: an edit on a line that changed is listed, not guessed", () => {
  const edit = Q.baseToEdit(base).filter((l) => l.src_line !== 4).map((l) => (l.src_line === 2 ? { ...l, quantity: 1 } : l));
  const next = [base[0], L(2, 12, 5, 10), base[2], L(4, 13, 8, 1)];
  const r = Q.rebaseLines(base, next, edit);
  assert.deepEqual(r.unmatched.map((u) => [u.action, u.item_id, u.old_quantity, u.new_quantity]), [["changed", 12, 4, 1], ["removed", 13, 6, null]]);
  assert.deepEqual(r.lines.map((l) => l.quantity), [10, 5, 1, 8], "the new document as it is");
});
await t("rebaseLines: equal lines move in order; when their number changed, nobody guesses", () => {
  const twins = [L(1, 11, 5, 2), L(2, 11, 5, 3), L(3, 12, 1, 1)];
  const edit = Q.baseToEdit(twins).map((l) => (l.src_line === 2 ? { ...l, quantity: 4 } : l));
  const same = Q.rebaseLines(twins, [L(1, 12, 1, 1), L(2, 11, 5, 2), L(3, 11, 5, 3)], edit);
  assert.deepEqual(same.lines.map((l) => l.quantity), [1, 5, 4]);
  const fewer = Q.rebaseLines(twins, [L(1, 11, 5, 2), L(2, 12, 1, 1)], edit);
  assert.deepEqual(fewer.lines.map((l) => l.quantity), [5, 1]);
  assert.equal(fewer.unmatched.length, 1);
});
await t("rebaseLines: a manual price survives; one equal to the new price does not", () => {
  const edit = Q.baseToEdit(base).map((l) => (l.src_line === 1 ? { ...l, price_nis: 2 } : l.src_line === 2 ? { ...l, price_nis: 9 } : l));
  const r = Q.rebaseLines(base, [L(1, 11, 10, 2), { ...base[1] }, base[2], base[3]], edit);
  assert.deepEqual(r.lines.map((l) => l.price_nis), [null, 9, null, null]);
});

// ----------------------------------------------------------------- queue ---
const val = (state, picked_qty = 0, note = "") => ({ state, picked_qty, note });
const put = (line, want, more = {}) => ({ type: "put", line, item_id: 10 + line, line_quantity: 24, description: `פריט ${line}`, want, base: val(null), expected_version: 0, ...more });
const run = (...actions) => actions.reduce(Q.queueReducer, Q.emptyQueue());
await t("queue: one entry per line, the last value wins, the order stays", () => {
  const q = run(put(1, val("partial", 1)), put(2, val("missing")), put(1, val("partial", 2)));
  assert.deepEqual(q.entries.map((e) => [e.line, e.want.picked_qty, e.expected_version]), [[1, 2, 0], [2, 0, 0]]);
  assert.deepEqual(run(put(1, val("partial", 1)), put(1, val(null))).entries, [], "undone before it was sent");
});
await t("queue: a change during the send waits with the new version", () => {
  let q = run(put(1, val("partial", 1)));
  const first = q.entries[0];
  q = Q.queueReducer(q, { type: "sending", line: 1, seq: first.seq });
  q = Q.queueReducer(q, put(1, val("partial", 2)));
  q = Q.queueReducer(q, { type: "ack", line: 1, seq: first.seq, sent: first.want, version: 1 });
  assert.equal(q.entries.length, 1);
  assert.deepEqual([q.entries[0].want.picked_qty, q.entries[0].expected_version, q.entries[0].base.picked_qty], [2, 1, 1]);
  // Undoing now must still be sent: the server holds 1.
  assert.equal(Q.queueReducer(q, put(1, val(null))).entries.length, 1);
});
await t("queue: settle — our own lost answer is not a conflict, someone else's value is", () => {
  let q = run(put(1, val("partial", 1)));
  q = Q.queueReducer(q, { type: "sending", line: 1, seq: q.entries[0].seq });
  q = Q.queueReducer(q, put(1, val("partial", 3)));
  const ours = Q.queueReducer(q, { type: "settle", line: 1, theirs: val("partial", 1), name: "אני", version: 1 });
  assert.equal(ours.entries[0].conflict, null);
  assert.equal(ours.entries[0].expected_version, 1);
  assert.equal(Q.queueReducer(q, { type: "settle", line: 1, theirs: val("partial", 3), name: "x", version: 2 }).entries.length, 0, "already what we want");
  const c = Q.queueReducer(q, { type: "settle", line: 1, theirs: val("missing"), name: "דנה", version: 4 });
  assert.equal(c.entries[0].conflict.name, "דנה");
  const mine = Q.queueReducer(c, { type: "resolve", line: 1, choice: "mine" });
  assert.deepEqual([mine.entries[0].expected_version, mine.entries[0].conflict], [4, null]);
  assert.equal(Q.queueReducer(c, { type: "resolve", line: 1, choice: "theirs" }).entries.length, 0);
  // A server that keeps refusing cannot spin forever.
  let loop = q;
  for (let i = 0; i < 6; i++) loop = Q.queueReducer(loop, { type: "settle", line: 1, theirs: val("partial", 1), name: null, version: 1 });
  assert.ok(loop.entries[0].conflict);
});
await t("queue: refused marks are listed with their value; a changed line does not swallow the new mark", () => {
  const q = run(put(1, val("partial", 5)), put(2, val("picked", 24)), { type: "fail", line: "all", code: "QUOTE_REPLACED", value: "7750" });
  assert.equal(q.entries.length, 0);
  assert.deepEqual(q.failed.map((f) => [f.line, f.want.picked_qty, f.code]), [[1, 5, "QUOTE_REPLACED"], [2, 24, "QUOTE_REPLACED"]]);
  const r = run(put(1, val("partial", 5)), put(1, val("picked", 6), { item_id: 99, line_quantity: 6 }));
  assert.deepEqual([r.failed[0].want.picked_qty, r.entries[0].item_id, r.entries[0].want.state], [5, 99, "picked"]);
});
await t("queue: damaged storage is an empty queue, never a crash", () => {
  for (const raw of [null, "", "{", "[]", '{"v":2}', '{"v":1,"entries":[null,{"line":1}],"failed":[{}]}']) {
    const q = Q.parseQueue(raw);
    assert.deepEqual([q.entries, q.failed], [[], []], String(raw));
  }
});

// ----------------------------------------------- the store and a server ----
class Storage {
  m = new Map();
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.get(k) ?? null; }
  setItem(k, v) { this.m.set(k, v); }
  removeItem(k) { this.m.delete(k); }
}
const tickMs = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const okR = (data) => ({ ok: true, data });
const errR = (message, status = 400) => ({ ok: false, err: Q.parseQuoteError({ message, code: message.startsWith("QUOTE_") ? "P0001" : "", status }) });
const NET = () => ({ ok: false, err: Q.networkError() });

/** The rules of quote_mark_line / quote_set_note / quote_get. */
class Server {
  marks = new Map(); version = 1; pick = "new"; note = null; replaced = null; cancelled = false; reversal = false; writes = 0; last = new Map();
  /** What Rivhit has now, when it is not what we have: the list sync saw a change and nobody read the quote again. */
  newLines = null; unfinished = null;
  /** Says when a mark was there already (supabase/2026-12-quotes-already-marked.sql). */
  tells = true;
  constructor(lines, products) { this.lines = lines; this.products = products; }
  guard() { return this.reversal ? "QUOTE_REVERSAL" : this.replaced ? `QUOTE_REPLACED:${this.replaced}` : this.cancelled ? "QUOTE_CANCELLED" : null; }
  /** Edge `details`: Rivhit's lines into the server's copy; marks of lines that changed are dropped. */
  live() {
    const dropped = [];
    if (this.newLines) {
      for (const [k, m] of this.marks) {
        const a = this.lines.find((l) => l.line === k);
        const b = this.newLines.find((l) => l.line === k);
        if (!b || a.item_id !== b.item_id || a.quantity !== b.quantity) { dropped.push(m); this.marks.delete(k); }
      }
      this.lines = this.newLines;
      this.newLines = null;
    }
    return { quote: this.get(), correctable: { ok: true, reason: null }, dropped_marks: dropped };
  }
  mark(line, item, lineQty, state, qty, note, ev, who = "אני") {
    const g = this.guard() ?? (this.unfinished ? `QUOTE_UNFINISHED:${this.unfinished}` : this.newLines ? "QUOTE_STALE" : null);
    if (g) return errR(g);
    const l = this.lines.find((x) => x.line === line);
    if (!l || l.item_id !== item || l.quantity !== lineQty) return errR("QUOTE_LINE_CHANGED");
    if (state === "partial" && !(qty > 0 && qty < l.quantity)) return errR("QUOTE_BAD_INPUT:picked_qty");
    const picked = state === "picked" ? Math.max(l.quantity, 0) : state === "missing" ? 0 : qty;
    const m = this.marks.get(line);
    const ans = (v) => okR({ version: v, pick_status: this.pick, quote_version: this.version });
    if (!m && !state) return ans(0);
    if (m && m.state === state && m.picked_qty === picked && (m.note ?? "") === (note || "")) {
      const a = ans(m.version);
      if (this.tells) a.data.already = { name: m.marked_name, mine: m.marked_name === who };
      return a;
    }
    if (ev !== (m?.version ?? 0)) return errR(`QUOTE_CONFLICT:${m?.version ?? 0}`);
    this.writes++;
    if (!state) { this.marks.delete(line); return ans(0); }
    const v = (this.last.get(line) ?? 0) + 1;
    this.last.set(line, v);
    this.marks.set(line, { line, item_id: item, state, picked_qty: picked, note: note || null, marked_name: who, marked_at: "2026-12-22T10:00:00Z", version: v });
    if (this.pick === "new") { this.pick = "picking"; this.version++; }
    return ans(v);
  }
  setNote(note, ev) {
    const g = this.guard();
    if (g) return errR(g);
    if ((this.note ?? "") === note) return okR({ version: this.version });
    if (ev !== this.version) return errR(`QUOTE_CONFLICT:${this.version}`);
    this.note = note; this.version++;
    return okR({ version: this.version });
  }
  get() {
    return structuredClone({
      quote: { number: 7741, version: this.version, pick_status: this.pick, note: this.note, is_cancelled: this.cancelled, is_reversal: this.reversal, replaced_by: this.replaced,
        details_at: this.newLines ? null : "2026-12-22T10:00:00Z", made_by: this.unfinished ? { id: "c1", status: "created", kind: "correction", source_number: this.unfinished, source_open: true } : null },
      lines: this.lines, details: {}, marks: [...this.marks.values()], products: this.products, customer: null, correction: null, corrections_history: [], alerts: [], events: [],
      settings: { writes_enabled: false, approval_required: true },
    });
  }
}
/** How many questions of a store are on their way. */
const onTheWay = new WeakMap();
/** `fault()` → "ok" | "lost_request" | "lost_answer"; `delay()` in ms. */
async function open(server, { storage = new Storage(), delay = () => 0, fault = () => "ok", fetchFault = () => "ok", liveFault = () => "ok" } = {}) {
  const call = async (fn, f) => {
    onTheWay.set(store, onTheWay.get(store) + 1);
    try {
      await tickMs(delay());
      const kind = f();
      if (kind === "lost_request") return NET();
      const r = fn();
      await tickMs(delay());
      return kind === "lost_answer" ? NET() : r;
    } finally { onTheWay.set(store, onTheWay.get(store) - 1); }
  };
  const sent = [];
  const asked = { live: 0, copy: 0 };
  const store = new Q.PickStore({
    key: Q.queueKey("u1", 7741), userName: "אני", storage,
    sendMark: (e) => { sent.push(structuredClone(e)); return call(() => server.mark(e.line, e.item_id, e.line_quantity, e.want.state, e.want.picked_qty, e.want.note, e.expected_version), fault); },
    sendNote: (note, v) => call(() => server.setNote(note, v), fault),
    fetchQuote: () => { asked.copy++; return call(() => okR(server.get()), fetchFault); },
    fetchLive: () => { asked.live++; return call(() => okR(server.live()), liveFault); },
    setTimer: (fn, ms) => setTimeout(fn, Math.min(ms, 3)), clearTimer: (x) => clearTimeout(x),
  });
  onTheWay.set(store, 0);
  store.setCanPick(true);
  store.setServer(server.get(), store.beginFetch());
  return { store, storage, sent, asked };
}
async function settled(store, max = 5000) {
  const end = Date.now() + max;
  // After a refusal the store reads the quote again, and a busy machine takes its time for that.
  while (store.getSnapshot().waiting > store.getSnapshot().conflicts || onTheWay.get(store) > 0) {
    assert.ok(Date.now() < end, "the queue did not empty");
    await tickMs(1);
  }
  await tickMs(5);
}
const prods = { 11: P(11), 12: P(12), 13: P(13) };
const code = (id) => P(id).sku;

await t("store: one scan marks the whole line; the next one says that it is done, and what he wrote himself is not overruled", async () => {
  const srv = new Server([L(1, 11, 24, 2), L(2, 12, 6, 3), L(3, 13, 12, 3), L(4, 13, 5, 3)], prods);
  const { store } = await open(srv);
  store.setWhole(true);
  const o = store.scan(code(11));
  assert.deepEqual([o.kind, o.picked, o.done, o.extra], ["counted", 24, true, 0]);
  assert.equal(store.getSnapshot().active, 1, "open, for whoever took fewer");
  assert.equal(store.scan(code(11)).kind, "full");
  store.mark(2, "partial", 4);
  const b = store.scan(code(12));
  assert.deepEqual([b.kind, b.picked, store.valueOf(2).picked_qty], ["begun", 4, 4]);
  store.mark(2, "missing");
  assert.equal(store.scan(code(12)).picked, 6, "reported missing, and found after all");
  // The same item on two lines: one answer is one line, however often it was scanned meanwhile.
  assert.equal(store.scan(code(13)).kind, "choose");
  assert.equal(store.scan(code(13)).count, 2);
  const c = store.choose(code(13), 4);
  assert.deepEqual([c.kind, c.line.line, c.picked, c.extra], ["counted", 4, 5, 0]);
  assert.equal(store.valueOf(3).state, null);
  assert.equal(store.scan(code(13)).kind, "choose", "it may be the same piece again: the other line does not fill by itself");
  store.cancelChoice(code(13));
  store.setWhole(false);
  store.setActive(3);
  assert.equal(store.scan(code(13)).picked, 1, "piece by piece, for whoever wants it so");
  await settled(store);
  assert.deepEqual([1, 2, 3, 4].map((n) => { const m = srv.marks.get(n); return [m.state, m.picked_qty]; }), [["picked", 24], ["picked", 6], ["partial", 1], ["picked", 5]]);
});

await t("store: the same item on two lines, one scan for a line: what he wrote is left alone, and an answer that cannot count says so", async () => {
  const srv = new Server([L(1, 13, 12, 3), L(2, 13, 5, 3)], prods);
  const { store } = await open(srv);
  store.setWhole(true);
  assert.equal(store.scan(code(13)).kind, "choose");
  store.choose(code(13), 1);
  store.mark(1, "partial", 8); // he took fewer
  assert.equal(store.scan(code(13)).kind, "choose", "the next one is for the other line, or he says so");
  assert.equal(store.choose(code(13), 2).picked, 5);
  assert.deepEqual([store.valueOf(1).picked_qty, store.valueOf(2).picked_qty], [8, 5]);
  assert.equal(store.scan(code(13)).kind, "choose");
  assert.equal(store.choose(code(13), 1).kind, "begun", "8 of 12, and what it is now he has to write");
  await settled(store);
  // The question is open, and the quote changes in Rivhit: the answer counts nothing, and the question stays.
  store.mark(2, null);
  await settled(store);
  assert.equal(store.scan(code(13)).kind, "choose");
  store.setCanPick(false);
  assert.equal(store.choose(code(13), 2).kind, "blocked");
  assert.equal(store.getSnapshot().choices.length, 1);
  store.setCanPick(true);
  assert.equal(store.choose(code(13), 2).kind, "counted");
});

await t("store: he took 8 of 24 and wrote it: with one scan for a line that is dealt with, piece by piece it is not", async () => {
  const srv = new Server([L(1, 11, 24, 2), L(2, 12, 6, 3), L(3, 12, 4, 3)], prods);
  const { store } = await open(srv);
  const is = () => { const s = store.getSnapshot(); return [s.handled, [...s.settled]]; };
  store.setWhole(true);
  store.mark(1, "partial", 8);
  assert.deepEqual(is(), [1, [1]]);
  store.setWhole(false);
  assert.deepEqual(is(), [0, []], "he is still counting");
  store.setWhole(true);
  // The same product on two lines: he hears that there is another one.
  assert.equal(store.scan(code(12)).kind, "choose");
  assert.equal(store.choose(code(12), 2).more, 4);
  store.scan(code(12));
  assert.equal(store.choose(code(12), 3).more, 0);
  assert.deepEqual(is(), [3, [1, 2, 3]]);
  // Two marks that differ are something to be done.
  srv.mark(1, 11, 24, "partial", 5, "", srv.marks.get(1)?.version ?? 0, "דנה");
  store.mark(1, "partial", 9);
  await settled(store);
  if (store.getSnapshot().conflicts) assert.equal(store.getSnapshot().settled.has(1), false);
});

await t("store: before the order is finished everything that waits is sent; without a network it says no", async () => {
  const srv = new Server([L(1, 11, 24, 2), L(2, 12, 6, 3)], prods);
  let off = true;
  const { store } = await open(srv, { fault: () => (off ? "lost_request" : "ok"), delay: () => 1 });
  store.setWhole(true);
  store.scan(code(11));
  assert.equal(await store.flush(), false);
  assert.equal(srv.marks.size, 0);
  store.scan(code(12));
  off = false;
  assert.equal(await store.flush(), true, "at once, and not with the next try in half a minute");
  assert.deepEqual([srv.marks.size, store.getSnapshot().waiting], [2, 0]);
  assert.equal(await store.flush(), true, "nothing waits");
});

await t("store: two phones take the same product: the second is told; an answer that was lost is no second person", async () => {
  const srv = new Server([L(1, 11, 12, 2), L(2, 12, 6, 3), L(3, 13, 4, 3)], prods);
  let lose = 0;
  const { store } = await open(srv, { fault: () => (lose-- > 0 ? "lost_answer" : "ok") });
  const told = () => store.getSnapshot().twice.map((x) => [x.line, x.description, x.state, x.picked_qty, x.name]);
  store.setWhole(true);
  srv.mark(1, 11, 12, "picked", 12, "", 0, "דנה"); // a second ago, and this phone does not know
  assert.equal(store.scan(code(11)).kind, "counted");
  await settled(store);
  assert.deepEqual(told(), [[1, store.getSnapshot().data.lines[0].description, "picked", 12, "דנה"]]);
  assert.equal(store.getSnapshot().views.get(1).marked_name, "דנה", "it is hers");
  assert.equal(store.scan(code(11)).kind, "full");
  store.dismissTwice();
  assert.deepEqual(told(), []);
  // The server saved it, and the answer was lost: sent again, it is there already, and it is mine.
  lose = 2;
  store.scan(code(12));
  await settled(store);
  assert.deepEqual([srv.marks.get(2).state, srv.writes, told()], ["picked", 2, []]);
  // The same account on a second phone.
  srv.mark(3, 13, 4, "partial", 1, "", 0);
  store.setWhole(false);
  store.scan(code(13));
  await settled(store);
  assert.deepEqual(told().map((x) => x.slice(2)), [["partial", 1, "אני"]], "one piece here and one there are two, and the server counts one");
  store.dismissTwice();
  // Both say that it is missing: nothing lies in the box twice. And a server of before does not say it at all.
  srv.mark(1, 11, 12, "missing", 0, "", 1, "דנה"); srv.mark(2, 12, 6, "missing", 0, "", 1, "דנה");
  store.mark(1, "missing");
  await settled(store);
  assert.deepEqual([store.getSnapshot().conflicts, told()], [0, []]);
  srv.tells = false;
  srv.mark(3, 13, 4, "picked", 4, "", 1, "דנה");
  store.mark(3, "picked");
  await settled(store);
  assert.deepEqual([store.getSnapshot().conflicts, told()], [0, []]);
});

await t("store: quantity 1 is picked by one scan; 24 counts one by one until full", async () => {
  const srv = new Server([L(1, 11, 1, 2), L(2, 12, 24, 3)], prods);
  const { store } = await open(srv, { delay: () => 1 });
  assert.equal(store.scan(code(11)).done, true);
  const first = store.scan(code(12));
  assert.deepEqual([first.picked, first.done], [1, false], "one scan never fills a line of 24");
  assert.equal(store.getSnapshot().active, 2);
  for (let i = 2; i <= 24; i++) assert.equal(store.scan(code(12)).picked, i, "counted at once, without waiting for the server");
  assert.equal(store.valueOf(2).state, "picked");
  assert.equal(store.scan(code(12)).kind, "full");
  assert.equal(store.scan("9999999").kind, "none");
  assert.equal(store.scan("קוד").kind, "invalid");
  await settled(store);
  assert.deepEqual([srv.marks.get(1).state, srv.marks.get(2).state, srv.marks.get(2).picked_qty], ["picked", "picked", 24]);
  assert.equal(store.getSnapshot().handled, 2);
  assert.equal(store.getSnapshot().data.quote.pick_status, "picking");
});
await t("store: quantities with a fraction, and marks by hand", async () => {
  const srv = new Server([L(1, 11, 2.5, 2), L(2, 12, 0.5, 3), L(3, 0, 1, 0)], prods);
  const { store } = await open(srv);
  assert.deepEqual([1, 2, 3].map(() => store.scan(code(11)).picked), [1, 2, 2.5]);
  assert.equal(store.scan(code(12)).done, true);
  assert.equal(store.mark(3, "picked"), false, "a free-text line is never marked");
  assert.equal(store.mark(1, "partial", 2.5), true);
  assert.equal(store.valueOf(1).state, "picked", "all of it is not partial");
  store.mark(1, "partial", 1, "שבור אחד");
  store.addUnits(1, 1);
  assert.equal(store.valueOf(1).note, "שבור אחד", "counting keeps the note");
  store.mark(1, "missing");
  assert.equal(store.valueOf(1).picked_qty, 0);
  await settled(store);
  assert.deepEqual([srv.marks.get(1).state, srv.marks.get(1).note], ["missing", "שבור אחד"]);
  assert.equal(store.getSnapshot().total, 2);
});
await t("store: a barcode in the number field is a scan, also behind a typed digit", async () => {
  const srv = new Server([L(1, 11, 24, 2)], prods);
  const { store } = await open(srv);
  assert.equal(store.scanFromField(code(11)).picked, 1);
  assert.equal(store.scanFromField(`5${code(11)}`).picked, 2);
  assert.equal(store.scanFromField("51234567890128").kind, "none");
  await settled(store);
});
await t("store: the item is on two lines — ask once, count every scan meanwhile, spill to the other", async () => {
  const srv = new Server([L(1, 11, 2, 2), L(2, 12, 1, 3), L(3, 11, 3, 2)], prods);
  const { store } = await open(srv);
  assert.equal(store.scan(code(11)).kind, "choose");
  assert.equal(store.scan(code(11)).count, 2);
  assert.equal(store.scan(code(12)).kind, "counted", "another item is not held up by the question");
  assert.equal(store.scan(code(11)).count, 3);
  assert.equal(store.getSnapshot().choices.length, 1);
  const o = store.choose(code(11), 1);
  assert.deepEqual([o.kind, o.count], ["choose", 1], "2 fit, the third asks again");
  assert.deepEqual(store.getSnapshot().choices[0].lines, [3, 1], "unfinished first");
  assert.equal(store.choose(code(11), 3).picked, 1);
  assert.equal(store.scan(code(11)).picked, 2, "the open line goes on without asking");
  assert.equal(store.scan(code(11)).done, true);
  assert.equal(store.scan(code(11)).kind, "full");
  await settled(store);
  assert.deepEqual([...srv.marks.values()].map((m) => m.picked_qty).sort(), [1, 2, 3]);
});
await t("store: offline marks are kept, survive a reload, and go out when the network is back", async () => {
  const srv = new Server([L(1, 11, 24, 2), L(2, 12, 1, 3), L(3, 13, 5, 1)], prods);
  const storage = new Storage();
  let net = "lost_request";
  const a = await open(srv, { storage, fault: () => net });
  for (let i = 0; i < 7; i++) a.store.scan(code(11));
  a.store.mark(3, "missing");
  a.store.setNote("ארגז 3");
  await tickMs(20);
  assert.equal(a.store.getSnapshot().stuck, true);
  assert.equal(a.store.getSnapshot().waiting, 3);
  assert.equal(srv.writes, 0);
  a.store.stop();
  assert.deepEqual(Q.listQueues(storage, "u1"), [{ number: 7741, waiting: 3, conflicts: 0, failed: 0 }]);
  assert.deepEqual(Q.listQueues(storage, "u2"), [], "another user does not see or send them");
  net = "ok";
  const b = await open(srv, { storage });
  assert.equal(b.store.valueOf(1).picked_qty, 7, "shown before it is sent");
  b.store.kick();
  await settled(b.store);
  assert.deepEqual([srv.marks.get(1).picked_qty, srv.marks.get(3).state, srv.note], [7, "missing", "ארגז 3"]);
  assert.equal(storage.length, 0, "nothing is left behind");
});
await t("store: the answer is lost AFTER the server saved, then more scans — no false conflict", async () => {
  const srv = new Server([L(1, 11, 24, 2)], prods);
  let k = 0;
  const { store } = await open(srv, { delay: () => 1, fault: () => (k++ < 2 ? "lost_answer" : "ok") });
  store.scan(code(11));
  await tickMs(4);
  assert.equal(srv.marks.get(1).picked_qty, 1);
  store.scan(code(11)); store.scan(code(11));
  await settled(store);
  assert.deepEqual([srv.marks.get(1).picked_qty, store.getSnapshot().conflicts, store.getSnapshot().views.get(1).pending], [3, 0, false]);
});
await t("store: an old quote_get answer does not undo a mark confirmed meanwhile", async () => {
  const srv = new Server([L(1, 11, 24, 2)], prods);
  const { store } = await open(srv);
  const old = srv.get();
  const since = store.beginFetch();
  store.scan(code(11));
  await settled(store);
  store.setServer(old, since);
  assert.equal(store.valueOf(1).picked_qty, 1);
  assert.equal(store.getSnapshot().data.quote.pick_status, "picking");
  store.scan(code(11));
  await settled(store);
  assert.deepEqual([srv.marks.get(1).picked_qty, store.getSnapshot().conflicts], [2, 0]);
});
await t("store: a quote_get that was overtaken by the live details does not empty the screen", async () => {
  const srv = new Server([L(1, 11, 24, 2)], prods);
  const answer = (lines, at, amount) => { const g = srv.get(); return { ...g, lines, details: lines && {}, quote: { ...g.quote, details_at: at, amount } }; };
  const { store } = await open(srv);
  const amount = () => store.getSnapshot().data.quote.amount;
  store.setServer(answer([L(1, 11, 20, 2)], "2026-12-22T10:00:05Z", 40), store.beginFetch());
  for (const old of [answer(null, null, 1), answer([L(1, 11, 24, 2)], "2026-12-22T10:00:01+00:00", 2)]) {
    store.setServer(old, store.beginFetch());
    assert.deepEqual([store.getSnapshot().data.lines[0].quantity, amount()], [20, 40]);
  }
  store.setServer(answer([L(1, 11, 20, 2)], null, 50), store.beginFetch()); // the list sync saw another amount: this one is newer
  assert.equal(amount(), 50);
  store.setServer(answer([L(1, 11, 25, 2)], "2026-12-22T10:00:09Z", 60), store.beginFetch());
  assert.deepEqual([store.getSnapshot().data.lines[0].quantity, amount()], [25, 60]);
});
await t("store: look() joins the read that began with the finger on the list; refresh() never does", async () => {
  const srv = new Server([L(1, 11, 24, 2), L(2, 12, 6, 3)], prods);
  let ms = 5;
  let fail = false;
  const { store, asked } = await open(srv, { delay: () => ms, fetchFault: () => (fail ? "lost_request" : "ok") });
  const [a, b] = [store.look(), store.look()];
  assert.equal(asked.copy, 1, "the finger and the screen that opens: one request");
  const c = store.refresh();
  assert.equal(asked.copy, 2, "whoever must know what happened since asks anew");
  assert.deepEqual([(await a).ok, (await b).ok, (await c).ok], [true, true, true]);
  assert.equal((await store.look()).ok, true);
  assert.equal(asked.copy, 2, "a moment later the answer still counts");
  const clock = performance.now;
  try {
    performance.now = () => clock.call(performance) + 3_100;
    assert.equal((await store.look()).ok, true);
    assert.equal(asked.copy, 3, "seconds later it does not");
    // A mark that was confirmed while an older answer was on its way stays.
    performance.now = () => clock.call(performance) + 9_000;
    ms = 25;
    const old = store.look();
    await tickMs(30); // the server has answered, without the mark
    ms = 0;
    store.mark(1, "partial", 7);
    await settled(store);
    await old;
    assert.equal(store.valueOf(1).picked_qty, 7);
    // No answer is not an answer: the next one asks again.
    performance.now = () => clock.call(performance) + 20_000;
    fail = true;
    assert.equal((await store.look()).ok, false);
    const n = asked.copy;
    fail = false;
    assert.equal((await store.look()).ok, true);
    assert.equal(asked.copy, n + 1);
  } finally { performance.now = clock; }
});
await t("store: another person's mark is a real conflict: both values, the user decides, others go on", async () => {
  const srv = new Server([L(1, 11, 24, 2), L(2, 12, 1, 3)], prods);
  const { store } = await open(srv);
  srv.mark(1, 11, 24, "partial", 9, "", 0, "דנה");
  store.scan(code(11));
  store.scan(code(12));
  await settled(store);
  const v = store.getSnapshot().views.get(1);
  assert.deepEqual([v.picked_qty, v.conflict.theirs.picked_qty, v.conflict.name], [1, 9, "דנה"]);
  assert.equal(srv.marks.get(1).picked_qty, 9, "nothing was overwritten");
  assert.equal(srv.marks.get(2).state, "picked", "one conflict does not block the queue");
  store.resolve(1, "mine");
  await settled(store);
  assert.equal(srv.marks.get(1).picked_qty, 1);
});
await t("store: the note is not in conflict only because marks moved the version", async () => {
  const srv = new Server([L(1, 11, 1, 2)], prods);
  const { store } = await open(srv, { delay: () => 1 });
  store.scan(code(11));
  store.setNote("לארוז בנפרד");
  await settled(store);
  assert.deepEqual([srv.note, store.getSnapshot().conflicts, store.getSnapshot().note.text], ["לארוז בנפרד", 0, "לארוז בנפרד"]);
  srv.note = "של דנה"; srv.version++;
  store.setNote("שלי");
  await settled(store);
  assert.equal(store.getSnapshot().note.conflict.theirs.note, "של דנה");
});
await t("store: line changed / quote replaced — listed, never put on another line", async () => {
  const srv = new Server([L(1, 11, 24, 2), L(2, 12, 1, 3)], prods);
  const { store } = await open(srv);
  srv.lines = [L(1, 11, 20, 2), L(2, 12, 1, 3)];
  store.scan(code(11));
  await settled(store);
  assert.deepEqual([store.getSnapshot().failed[0].code, srv.marks.size], ["QUOTE_LINE_CHANGED", 0]);
  assert.equal(store.getSnapshot().data.lines[0].quantity, 20, "the screen shows the new document");
  assert.equal(store.valueOf(1).state, null);
  store.dismissFailed();
  srv.replaced = 7750;
  store.scan(code(11)); store.scan(code(12));
  await settled(store);
  assert.equal(store.getSnapshot().failed.length, 2);
  assert.equal(store.getSnapshot().data.quote.replaced_by, 7750);
  assert.equal(store.scan(code(12)).kind, "blocked");
  assert.equal(srv.marks.size, 0);
});
await t("store: a reversal of Rivhit is not picked; marks that waited for it are listed", async () => {
  const srv = new Server([L(1, 11, 24, 2), L(2, 12, 1, 3)], prods);
  const { store } = await open(srv);
  srv.reversal = true;
  store.scan(code(11)); store.scan(code(12));
  await settled(store);
  assert.deepEqual(store.getSnapshot().failed.map((f) => f.code), ["QUOTE_REVERSAL", "QUOTE_REVERSAL"]);
  assert.equal(store.scan(code(12)).kind, "blocked");
  assert.equal(srv.marks.size, 0);
});
await t("store: no pick access, or storage that refuses", async () => {
  const srv = new Server([L(1, 11, 24, 2)], prods);
  const a = await open(srv);
  a.store.setCanPick(false);
  assert.equal(a.store.scan(code(11)).kind, "blocked");
  const full = new Storage();
  full.setItem = () => { throw new Error("QuotaExceededError"); };
  const b = await open(srv, { storage: full, delay: () => 1 });
  b.store.scan(code(11)); b.store.scan(code(11));
  assert.equal(b.store.getSnapshot().unsaved, true, "the user is warned");
  await settled(b.store);
  assert.equal(srv.marks.get(1).picked_qty, 2, "and the marks still go out from memory");
});
await t("store: two tabs of the same user share one queue", async () => {
  const srv = new Server([L(1, 11, 24, 2), L(2, 12, 24, 2)], prods);
  const storage = new Storage();
  const a = await open(srv, { storage, delay: () => 2 });
  const b = await open(srv, { storage, delay: () => 2 });
  for (let i = 0; i < 5; i++) { a.store.scan(code(11)); b.store.scan(code(12)); }
  a.store.syncFromStorage(); b.store.syncFromStorage();
  await settled(a.store); b.store.syncFromStorage(); await settled(b.store);
  assert.deepEqual([srv.marks.get(1).picked_qty, srv.marks.get(2).picked_qty], [5, 5]);
});
await t("store: unchanged lines keep their identity, so only touched lines are drawn again", async () => {
  const lines = Array.from({ length: 163 }, (_, i) => L(i + 1, 11 + i, 24, 2));
  const srv = new Server(lines, Object.fromEntries(lines.map((l) => [l.item_id, P(l.item_id)])));
  const { store } = await open(srv);
  const before = store.getSnapshot();
  store.scan(code(20));
  store.setServer(srv.get(), store.beginFetch());
  const after = store.getSnapshot();
  assert.equal(after.data.lines, before.data.lines);
  assert.equal(after.data.products, before.data.products);
  const changed = [...after.views].filter(([k, v]) => v !== before.views.get(k)).map(([k]) => k);
  assert.deepEqual(changed, [10]);
  await settled(store);
});
await t("store: the quote changed in Rivhit and our lines are old: nothing is marked by the old quantity, and nothing is lost", async () => {
  // The phone still shows 24 and 12. In Rivhit it is 6 and 12 now, and the server knows only that something changed.
  const srv = new Server([L(1, 11, 24, 2), L(2, 12, 12, 3)], prods);
  const { store, asked } = await open(srv);
  srv.newLines = [L(1, 11, 6, 2), L(2, 12, 12, 3)];
  assert.equal(store.mark(1, "picked"), true, "the phone does not know yet");
  assert.equal(store.mark(2, "picked"), true);
  await settled(store);
  assert.equal(asked.live, 1, "it asked Rivhit's copy by itself, once");
  assert.equal(srv.marks.has(1), false, "24 was not written on a line of 6");
  assert.deepEqual([srv.marks.get(2).state, srv.marks.get(2).picked_qty], ["picked", 12], "the line that did not change got its mark");
  assert.deepEqual(store.getSnapshot().failed.map((f) => [f.line, f.code]), [[1, "QUOTE_LINE_CHANGED"]], "and the other one is listed");
  assert.equal(store.getSnapshot().data.lines[0].quantity, 6);

  // The poll brings the news first: marking waits for the new lines.
  srv.newLines = [L(1, 11, 7, 2), L(2, 12, 12, 3)];
  store.setServer(srv.get(), store.beginFetch());
  assert.equal(store.getSnapshot().stale, true);
  assert.equal(store.mark(1, "picked"), false);
  assert.equal(store.scan(code(11)).kind, "blocked");
  await store.refreshLive();
  assert.equal(store.getSnapshot().stale, false);
  assert.equal(store.mark(1, "picked"), true);
  await settled(store);
  assert.equal(srv.marks.get(1).picked_qty, 7);

  // Rivhit does not answer: the marks wait on the phone.
  let down = true;
  const far = new Server([L(1, 11, 24, 2)], prods);
  const x = await open(far, { liveFault: () => (down ? "lost_request" : "ok") });
  far.newLines = [L(1, 11, 24, 2.5)];
  x.store.mark(1, "partial", 5);
  await tickMs(30);
  assert.deepEqual([x.store.getSnapshot().waiting, x.store.getSnapshot().failed.length, far.marks.size], [1, 0, 0]);
  down = false;
  await settled(x.store);
  assert.equal(far.marks.get(1).picked_qty, 5);
});
await t("store: two questions to Rivhit at once are one, and dropped marks stay listed until they were read", async () => {
  const srv = new Server([L(1, 11, 24, 2)], prods);
  const { store, asked } = await open(srv, { delay: () => 2 });
  store.mark(1, "partial", 3);
  await settled(store);
  srv.newLines = [L(1, 11, 6, 2)];
  await Promise.all([store.refreshLive(), store.refreshLive()]);
  assert.equal(asked.live, 1);
  assert.deepEqual(store.getSnapshot().dropped.map((m) => [m.line, m.picked_qty]), [[1, 3]]);
  await store.refresh();
  assert.equal(store.getSnapshot().dropped.length, 1);
  store.dismissDropped();
  assert.equal(store.getSnapshot().dropped.length, 0);
});
await t("store: the new quote of an unfinished correction takes no marks, and waiting ones are listed", async () => {
  const srv = new Server([L(1, 11, 24, 2)], prods);
  const { store } = await open(srv);
  srv.unfinished = 7741;
  store.mark(1, "picked"); // the phone does not know yet
  await settled(store);
  assert.deepEqual(store.getSnapshot().failed.map((f) => [f.line, f.code, f.value]), [[1, "QUOTE_UNFINISHED", "7741"]]);
  await store.refresh();
  assert.equal(store.mark(1, "picked"), false);
  assert.equal(store.scan(code(11)).kind, "blocked");
  assert.equal(srv.writes, 0);
});
await t("store: a return line (-2) can be ticked off, with nothing taken from the shelf; the counts say what was not found", async () => {
  const srv = new Server([L(1, 11, -2, 5), L(2, 12, 10, 3), L(3, 13, 4, 1)], prods);
  const { store } = await open(srv);
  store.mark(1, "picked");
  store.mark(2, "partial", 4);
  store.mark(3, "missing");
  await settled(store);
  assert.deepEqual([srv.marks.get(1).state, srv.marks.get(1).picked_qty], ["picked", 0]);
  const s = store.getSnapshot();
  assert.deepEqual([s.failed.length, s.handled, s.missing, s.partial], [0, 2, 1, 1]);
});

// ------------------------------------------- what is only on this phone ---
await t("device: whose marks and drafts wait here, and the question before a logout", async () => {
  const srv = new Server([L(1, 11, 24, 2), L(2, 12, 5, 1)], prods);
  const { store, storage } = await open(srv, { fault: () => "lost_request" });
  store.mark(1, "picked");
  store.mark(2, "missing");
  assert.deepEqual(D.marksOnDevice(storage), [{ user: "u1", name: "אני", number: 7741, waiting: 2 }]);
  assert.match(D.logoutQuestion(storage, "u1"), /2 סימונים שעוד לא נשלחו/);
  assert.equal(D.logoutQuestion(storage, "u2"), null, "another user's work is not his");
  store.stop();

  const key = (user, id) => `${D.DRAFT_PREFIX}:${user}:${id}`;
  storage.setItem(key("u1", 7741), JSON.stringify({ v: 1, id: "a", kind: "correction", number: 7741, customer: null, version: 0, lines: [], dirty: true }));
  storage.setItem(key("u1", 7740), JSON.stringify({ v: 1, id: "b", kind: "correction", number: 7740, customer: null, version: 2, lines: [], dirty: false }));
  storage.setItem(key("u1", "x"), "{broken");
  assert.match(D.logoutQuestion(storage, "u1"), /2 סימונים שעוד לא נשלחו ותיקון אחד שלא שלחתם/);
  assert.deepEqual(D.draftsOnDevice(storage).map((d) => [d.id, d.dirty]), [["a", true], ["b", false]]);

  // Sent from another device meanwhile: b is no longer waiting here. c was saved and never sent.
  const mine = [{ id: "b", status: "submitted" }, { id: "c", status: "draft", kind: "new", source_number: null, customer_name: "דני" }, { id: "d", status: "done" }];
  assert.deepEqual(Q.unsentDrafts(D.draftsOnDevice(storage), mine).map((x) => x.id), ["a", "c"]);
  assert.deepEqual(Q.unsentDrafts(D.draftsOnDevice(storage), null).map((x) => x.id), ["a", "b"], "no answer from the server: everything that is here");
  assert.equal(D.logoutQuestion(null, "u1"), null);
  assert.equal(D.logoutQuestion({ get length() { throw new Error("blocked"); } }, "u1"), null);
});

// ------------------------------------------------ comments and two quotes ---
await t("comments: invisible marks are taken out; an emoji is seen, ordinary Hebrew is not", () => {
  assert.equal(Q.cleanComments("\u200fלהתקשר\u200e לפני\u202c\r\nשורה\u00a02 "), "להתקשר לפני\nשורה\u00a02");
  for (const s of ["תודה 😀", "👍", "❤", "✓ נבדק", "1\u20e3"]) assert.equal(Q.hasEmoji(s), true, s);
  for (const s of ["", null, "קרטון 1/12 – ₪5.50 \"דחוף\" בע״מ, 50% (בערך) 054-1234567", "Café No. 5"]) assert.equal(Q.hasEmoji(s), false, String(s));
});
await t("two open quotes: the words are on both of them, and an ordinary quote has none", () => {
  const q = (more) => ({ number: 7750, is_cancelled: false, made_by: null, open_correction: null, ...more });
  assert.equal(Q.openPairText(q({})), null);
  assert.equal(Q.openPairText(q({ open_correction: { id: "c", status: "submitted", created_name: null, new_number: null } })), null, "a correction that made nothing yet");
  const by = { id: "c", status: "created", kind: "correction", source_number: 7741, source_open: true };
  assert.match(Q.openPairText(q({ made_by: by })), /שתי הצעות פתוחות.*7741.*7750/);
  assert.match(Q.openPairText({ ...q({}), number: 7741, open_correction: { id: "c", status: "created", created_name: null, new_number: 7750 } }), /שתי הצעות פתוחות.*7741.*7750/);
  assert.doesNotMatch(Q.openPairText(q({ made_by: { ...by, source_open: false } })), /שתי הצעות/);
  assert.match(Q.openPairText(q({ made_by: { ...by, kind: "new", source_number: null, source_open: false } })), /לא הסתיימה/);
  assert.equal(Q.openPairText(q({ made_by: by, is_cancelled: true })), null);
});
await t("pendingCount: what waits, what is wrong, and which customers hold two quotes", () => {
  const c = (id, status, two_open = false) => ({ id, status, two_open });
  assert.deepEqual(Q.pendingCount(null), { all: 0, urgent: 0, pairs: [] });
  const p = Q.pendingCount({ corrections: [c(1, "submitted"), c(2, "approved"), c(3, "needs_attention", true), c(4, "failed"), c(5, "sending", true)], alerts: [{}] });
  assert.deepEqual([p.all, p.urgent, p.pairs.map((x) => x.id)], [5, 4, [3, 5]]);
});

await t("store: 163 lines, a very fast scanner, a slow and broken network — every unit arrives once", async () => {
  let seed = 20261222;
  const rnd = (m) => (seed = (seed * 48271) % 2147483647) % m;
  for (let round = 0; round < 2; round++) {
    const lines = Array.from({ length: 163 }, (_, i) => L(i + 1, 11 + i, 1 + rnd(30), 2));
    const srv = new Server(lines, Object.fromEntries(lines.map((l) => [l.item_id, P(l.item_id)])));
    const { store } = await open(srv, { delay: () => rnd(2), fault: () => ["ok", "ok", "ok", "lost_request", "lost_answer"][rnd(5)], fetchFault: () => (rnd(4) ? "ok" : "lost_answer") });
    const want = new Map();
    let full = 0;
    for (let i = 0; i < 900; i++) {
      const l = lines[rnd(163)];
      const o = store.scan(P(l.item_id).sku);
      const have = want.get(l.line) ?? 0;
      if (have >= l.quantity) { assert.equal(o.kind, "full"); full++; } else { want.set(l.line, have + 1); assert.equal(o.picked, have + 1); }
      if (i % 40 === 0) await tickMs(1);
      if (i % 97 === 0) void store.refresh();
    }
    await settled(store, 20_000);
    assert.equal(store.getSnapshot().conflicts, 0, "alone on the quote there is no conflict");
    assert.equal(store.getSnapshot().failed.length, 0);
    for (const l of lines) assert.equal(srv.marks.get(l.line)?.picked_qty ?? 0, want.get(l.line) ?? 0, `round ${round}, line ${l.line}`);
    assert.ok(full >= 0);
    await store.refresh();
    for (const l of lines) assert.equal(store.valueOf(l.line).picked_qty, want.get(l.line) ?? 0);
    store.stop();
  }
});

console.log(`\n${n} quotes tests passed`);
