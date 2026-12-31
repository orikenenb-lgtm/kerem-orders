// Tests for supabase/functions/documents/engine.ts: a tax invoice, a credit note, the correction and the cancelling of an invoice.
// Plain node, no network. A small fake Rivhit behind the real adapter, and a table in memory that keeps the rules of documents_claim
// and documents_engine_update. How the engine survives every kind of lost answer is tested in quotesEngine.test.mjs: it is the same one.
import { strict as assert } from "node:assert";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../node_modules/typescript/lib/typescript.js";

const fns = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "supabase", "functions");
const tmp = mkdtempSync(join(tmpdir(), "documents-"));
for (const f of ["quotes/engine", "quotes/rivhit", "documents/engine"]) {
  mkdirSync(join(tmp, dirname(f)), { recursive: true });
  const js = ts.transpileModule(readFileSync(join(fns, `${f}.ts`), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  writeFileSync(join(tmp, `${f}.mjs`), js.replace(/(from ['"]\.[^'"]+)\.ts(['"])/g, "$1.mjs$2"));
}
const load = (f) => import(pathToFileURL(join(tmp, `${f}.mjs`)).href);
const Q = await load("quotes/engine"), R = await load("quotes/rivhit"), D = await load("documents/engine");

const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const CUSTOMER = 367;
let clockMs = 0;
const START = Date.parse("2026-12-31T10:00:00Z");
const now = () => new Date(clockMs);

function world() {
  clockMs = START;
  const docs = new Map(), calls = [], refs = new Set();
  const next = { 1: 4582, 3: 1503 };
  const w = { docs, calls, bodies: [], lose: null, corrupt: null, on: true, rows: new Map() };
  const put = (type, number, d) => docs.set(`${type}/${number}`, d);
  const line = (n, i) => ({ line: n, item_id: i.item_id, catalog_number: i.catalog_number ?? "", description: i.description, quantity: i.quantity, price_nis: i.price_nis, bruto_price_nis: i.bruto_price_nis,
    discount: 0, total_line: Math.round(i.quantity * i.price_nis * 100) / 100, storage_id: i.storage_id ?? 1, price_mtc: 0, is_closed: false });
  const doc = (type, number, items, x = {}) => ({ items, document_number: `${String(type).padStart(2, "0")}/${String(number).padStart(6, "0")}`, customer_id: CUSTOMER, customer_name: "צעצועי בדיקה בע״מ", customer_address: "רחוב 1",
    customer_city: "חיפה", customer_phone: "", agent_id: 97, sort_code: 100, comments: "", order: "", reference: 0, project_id: null, currency_id: 1, price_include_vat: true, discount_amount: 0, discount_percent: 0,
    document_total: Math.round(items.reduce((s, i) => s + i.total_line, 0) * 100) / 100, is_cancelled: false, is_closed: false, created: clockMs, ...x });
  w.invoice = (number, x) => put(1, number, doc(1, number, [
    line(1, { item_id: 501, catalog_number: "C501", description: "כדור", quantity: 24, price_nis: 12.5, bruto_price_nis: 15 }), line(2, { item_id: 0, description: "הובלה", quantity: 1, price_nis: 50, bruto_price_nis: 50 })], x));
  const ok = (data) => ({ status: 200, text: async () => JSON.stringify({ error_code: 0, client_message: "", data }) });
  const no = (code, message) => ({ status: 200, text: async () => JSON.stringify({ error_code: code, client_message: message, data: null }) });
  function perform(method, b) {
    if (method === "New") {
      if (b.check_only) return ok({});
      if (refs.has(b.request_reference)) return no(-107, "כבר בוצע");
      refs.add(b.request_reference);
      const number = next[b.document_type]++;
      const d = doc(b.document_type, number, b.items.map((i, n) => line(n + 1, i)), { agent_id: b.agent_id, sort_code: b.sort_code, comments: b.comments, order: b.order, ...(b.last_name ? { customer_name: `${b.last_name} ${b.first_name}` } : {}) });
      w.corrupt?.(d);
      put(b.document_type, number, d);
      return ok({ document_type: b.document_type, document_number: number, document_link: "https://x.rivhit.co.il/a" });
    }
    const d = docs.get(`${b.document_type}/${b.document_number}`);
    if (method === "Details") return d ? ok(clone(d)) : no(-30, "אין מסמך");
    if (method === "Cancel") {
      // As it is done there: a cancelled invoice stands beside a closed credit note, and a second Cancel makes a second one.
      const n = next[3]++;
      put(3, n, doc(3, n, d.items.map((i) => line(i.line, { ...i, price_nis: -i.price_nis, bruto_price_nis: -i.bruto_price_nis })), { comments: `ביטול חשבונית מס ${b.document_number}; ${b.comments}`, is_closed: true }));
      Object.assign(d, { is_cancelled: true, is_closed: true });
      return ok({ status: 1, cancel_document_type: 3, cancel_document_number: n });
    }
    const list = [...docs].filter(([k]) => k.startsWith(`${b.from_document_type}/`)).map(([k, x]) => ({ document_type: Number(k.split("/")[0]), document_number: Number(k.split("/")[1]), order: x.order, comments: x.comments, is_cancelled: x.is_cancelled, is_closed: x.is_closed }));
    return ok({ document_list: list });
  }
  w.fetch = async (url, init) => {
    const b = JSON.parse(init.body), m = url.split("/").pop().replace("Document.", "");
    const name = m === "New" && b.check_only ? "Check" : m;
    calls.push(name); w.bodies.push([name, b]);
    const answer = perform(m, b);
    if (w.lose === name) { w.lose = null; throw Object.assign(new Error("x"), { name: "AbortError" }); }
    return answer;
  };
  const live = (r) => r.claim_token && clockMs - Date.parse(r.claimed_at) < 600_000;
  const asRow = (r) => clone({ ...r, doc_kind: r.kind, kind: r.kind === "fix" ? "correction" : "new" });
  w.db = {
    getSettings: async () => ({ writes_enabled: w.on, allowed_customer_ids: null }), customerAgentId: async () => 97, madeBy: async () => null, replacedBy: async () => null,
    storeDetails: async () => ({ dropped_marks: [] }), raiseAlert: async () => {},
    async claim(id, token) {
      const r = w.rows.get(id);
      if (!r || live(r) || !["approved", "unknown", "created", "sending"].includes(r.status)) return null;
      Object.assign(r, { claim_token: token, claimed_at: now().toISOString(), status: "sending" });
      return asRow(r);
    },
    async engineUpdate(id, token, patch) {
      const r = w.rows.get(id);
      if (!token || r.claim_token !== token) return false;
      if (r.new_number && "new_number" in patch && patch.new_number !== r.new_number) throw new Error("number lost");
      Object.assign(r, clone(patch));
      assert.ok(r.status !== "failed" || (!r.new_number && !r.new_started_at), "failed although something may have been made");
      return true;
    },
    async finishCorrection({ id, token }) {
      const r = w.rows.get(id);
      if (r.claim_token !== token) return false;
      Object.assign(r, { status: "done", claim_token: null, last_error: null });
      return true;
    },
  };
  /** What index.ts does before the first send. */
  w.issue = async (kind, { lines = [], comments = "", source = null } = {}) => {
    const id = `id-${w.rows.size + 1}`, base = source ? clone(docs.get(`1/${source}`)) : null;
    const said = D.commentsOf(kind, comments, source);
    const total = kind === "cancel" ? -base.document_total : D.buildDocument(kind, { customer_id: CUSTOMER, comments: said, lines }, kind === "fix" ? base : null, "KT-AAAAAAAA", 0, "").expected.document_total;
    w.rows.set(id, { id, kind, customer_id: CUSTOMER, customer_name: "צעצועי בדיקה", source_number: source, lines, comments: said, total_nis: total, base_snapshot: kind === "credit" ? null : base, base_hash: base ? await Q.hashDetails(base) : null,
      status: "approved", request_ref: null, order_marker: null, new_payload: null, expected: null, new_started_at: null, new_number: null, cancel_ref: null, cancel_started_at: null, claim_token: null, claimed_at: null, attempts: 0, last_error: null,
      created_at: now().toISOString(), version: 1 });
    return id;
  };
  w.send = (id) => {
    const kind = w.rows.get(id).kind;
    const rivhit = R.liveRivhit({ token: "T", fetchImpl: w.fetch, minIntervalMs: 0, docType: D.typeOf(kind) });
    return D.sendDocument({ db: w.db, rivhit, envOff: false, now, paper: kind === "cancel" ? undefined : D.paperOf(kind, () => "31/12/2026") }, id, kind);
  };
  w.count = (type) => [...docs.keys()].filter((k) => k.startsWith(`${type}/`)).length;
  w.body = (name) => w.bodies.findLast(([m]) => m === name)?.[1];
  return w;
}

let passed = 0;
const test = async (name, fn) => { try { await fn(world()); passed++; } catch (e) { console.error(`FAIL: ${name}`); throw e; } };
const ball = { item_id: 501, catalog_number: "C501", description: "כדור", quantity: 24, price_nis: 12.5, bruto_price_nis: 15 };
const refuses = (kind, lines, text, comments = "") => assert.throws(() => D.buildDocument(kind, { customer_id: CUSTOMER, comments, lines }, null, "KT-A", 97, "31/12/2026"), (e) => e instanceof Q.BuildError && e.reason.includes(text), text);

await test("an invoice: type 1, with VAT, and the stock moves", async (w) => {
  const id = await w.issue("invoice", { lines: [ball, { item_id: 0, description: "הובלה", quantity: 1, price_nis: 50 }] });
  const r = await w.send(id);
  assert.deepEqual([r.status, r.new_number, w.count(1)], ["done", 4582, 1]);
  const b = w.body("New");
  assert.deepEqual([b.document_type, b.sort_code, b.agent_id, b.price_include_vat, b.no_update_inventory, b.due_date, b.send_mail, b.create_customer, b.create_items], [1, 100, 97, true, false, "31/12/2026", false, false, false]);
  assert.equal(w.docs.get("1/4582").document_total, 350);
  assert.ok(!("last_name" in b), "the name comes from the customer's card");
  assert.deepEqual(w.calls, ["Check", "New", "Details"]);
});
await test("a credit note: type 3 with a minus, and it says for which invoice", async (w) => {
  w.invoice(4581);
  const id = await w.issue("credit", { source: 4581, lines: [{ ...ball, quantity: 2 }], comments: "חזר שבור" });
  const r = await w.send(id);
  assert.deepEqual([r.status, r.new_number], ["done", 1503]);
  const d = w.docs.get("3/1503");
  assert.deepEqual([d.document_total, d.items[0].price_nis, d.items[0].bruto_price_nis, d.items[0].quantity, d.comments], [-25, -12.5, -15, 2, "זיכוי בגין חשבונית מס 4581\nחזר שבור"]);
  assert.equal(w.docs.get("1/4581").is_cancelled, false, "the invoice stays");
  assert.equal(w.body("New").no_update_inventory, false);
});
await test("a credit note without an invoice, one free line, as the office does", async (w) => {
  const id = await w.issue("credit", { lines: [{ item_id: 0, description: "הנחת מזומן", quantity: 1, price_nis: 815.2 }] });
  assert.equal((await w.send(id)).status, "done");
  assert.deepEqual([w.docs.get("3/1503").document_total, w.docs.get("3/1503").comments], [-815.2, ""]);
});
await test("a correction: the new one first, read back, and then the old one is cancelled", async (w) => {
  w.invoice(4581, { agent_id: 12 });
  const id = await w.issue("fix", { source: 4581, lines: [{ ...ball, quantity: 20 }] });
  const r = await w.send(id);
  assert.deepEqual([r.status, r.new_number], ["done", 4582]);
  assert.deepEqual(w.calls.filter((c) => c === "New" || c === "Cancel"), ["New", "Cancel"]);
  assert.deepEqual([w.docs.get("1/4582").document_total, w.docs.get("1/4582").customer_name, w.docs.get("1/4582").agent_id], [250, "צעצועי בדיקה בע״מ", 12]);
  assert.equal(w.docs.get("1/4581").is_cancelled, true);
  assert.deepEqual([w.count(3), w.docs.get("3/1503").document_total, w.body("Cancel").document_type, w.body("Cancel").comments], [1, -350, 1, "הוחלפה בחשבונית מס 4582"]);
});
await test("a correction of an invoice that changed since: nothing is made", async (w) => {
  w.invoice(4581);
  const id = await w.issue("fix", { source: 4581, lines: [ball] });
  w.docs.get("1/4581").comments = "שונה במשרד";
  assert.deepEqual([(await w.send(id)).status, w.rows.get(id).last_error, w.count(1), w.count(3)], ["failed", "SOURCE_CHANGED", 1, 0]);
});
await test("the new invoice is not what was meant: the old one stays and a person is called", async (w) => {
  w.invoice(4581);
  const id = await w.issue("fix", { source: 4581, lines: [ball] });
  w.corrupt = (d) => { d.items[0].price_nis = 1; };
  assert.deepEqual([(await w.send(id)).status, w.docs.get("1/4581").is_cancelled, w.calls.includes("Cancel")], ["needs_attention", false, false]);
});
await test("the answer of New is lost: found by its mark, never made twice", async (w) => {
  w.lose = "New";
  const id = await w.issue("credit", { lines: [ball] });
  const first = await w.send(id);
  if (first.status !== "done") { clockMs += 11 * 60_000; await w.send(id); }
  assert.deepEqual([w.rows.get(id).status, w.rows.get(id).new_number, w.count(3)], ["done", 1503, 1]);
});
await test("cancelling: one credit note, also when the answer is lost", async (w) => {
  w.invoice(4581);
  const id = await w.issue("cancel", { source: 4581, comments: "טעות בלקוח" });
  w.lose = "Cancel";
  assert.equal((await w.send(id)).status, "done", "the invoice itself says that it is cancelled");
  assert.deepEqual([w.count(3), w.docs.get("3/1503").comments], [1, "ביטול חשבונית מס 4581; טעות בלקוח"]);
  assert.equal((await w.send(id)).stopped, "not_claimed");
  assert.equal(w.count(3), 1);
});
await test("cancelling, and nothing can be read after it: two minutes of waiting, and no second Cancel", async (w) => {
  w.invoice(4581);
  const id = await w.issue("cancel", { source: 4581 });
  const real = w.fetch; let down = false;
  w.fetch = async (u, i) => { if (down) throw new Error("down"); const a = await real(u, i); if (u.endsWith("Document.Cancel")) { down = true; throw new Error("down"); } return a; };
  assert.equal((await w.send(id)).status, "created");
  down = false;
  assert.equal((await w.send(id)).status, "done");
  assert.equal(w.count(3), 1);
});
await test("Cancel did not arrive: not again before two minutes, then once", async (w) => {
  w.invoice(4581);
  const id = await w.issue("cancel", { source: 4581 });
  const real = w.fetch; let first = true;
  w.fetch = async (u, i) => { if (first && u.endsWith("Document.Cancel")) { first = false; throw new Error("down"); } return await real(u, i); };
  assert.deepEqual([(await w.send(id)).status, w.count(3)], ["created", 0]);
  assert.deepEqual([(await w.send(id)).error, w.count(3)], ["CANCEL_WAIT", 0]);
  clockMs += 3 * 60_000;
  assert.deepEqual([(await w.send(id)).status, w.count(3)], ["done", 1]);
});
await test("a paid invoice, or one that is cancelled already, is not cancelled", async (w) => {
  w.invoice(4581); w.invoice(4580);
  const a = await w.issue("cancel", { source: 4581 }), b = await w.issue("cancel", { source: 4580 });
  w.docs.get("1/4581").is_closed = true; w.docs.get("1/4580").is_cancelled = true;
  assert.deepEqual([(await w.send(a)).error, (await w.send(b)).error, w.count(3)], ["SOURCE_CLOSED", "SOURCE_CANCELLED", 0]);
});
await test("switched off: nothing leaves", async (w) => {
  w.invoice(4581); w.on = false;
  for (const id of [await w.issue("invoice", { lines: [ball] }), await w.issue("cancel", { source: 4581 })]) assert.equal((await w.send(id)).error, "SENDING_OFF");
  assert.deepEqual(w.calls, []);
});
await test("what is refused before anything is sent", async () => {
  refuses("invoice", [], "אין שורות");
  refuses("invoice", [{ ...ball, quantity: 0 }], "חסרה כמות");
  refuses("invoice", [{ ...ball, price_nis: "" }], "חסר מחיר");
  refuses("invoice", [{ ...ball, price_nis: -5 }], "במינוס");
  refuses("invoice", [{ ...ball, description: " " }], "בלי תיאור");
  refuses("credit", [{ item_id: 0, description: "x", quantity: 1, price_nis: 0 }], "יותר מאפס");
  refuses("invoice", [ball, { item_id: 0, description: "הנחה", quantity: 1, price_nis: -300 }], "יותר מאפס");
  refuses("invoice", [ball], "סמיילי", "תודה 😀");
  refuses("invoice", [ball], "ביטול חשבונית", "ביטול חשבונית מס 5");
  refuses("fix", [ball], "חסר העתק");
  assert.equal(D.buildDocument("invoice", { customer_id: 1, comments: "", lines: [ball, { item_id: 0, description: "הנחה", quantity: 1, price_nis: -30 }] }, null, "KT-A", 97, "").expected.document_total, 270);
  assert.equal(D.inWords("ההצעה מבוטלת ברווחית"), "החשבונית מבוטלת ברווחית");
});
console.log(`documents: ${passed} tests passed`);
