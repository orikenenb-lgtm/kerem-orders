// Tests for supabase/functions/quotes/{engine,rivhit,access}.ts: sending a
// price-quote correction to Rivhit. Plain node, no network. The engine talks to
// a fake Rivhit SERVER through the real adapter (injected fetch), so HTTP
// answers, timeouts and -107 take the same path as in production. The server
// behaves as the real one did on 2026-12-23 (CONTRACT.md, L1-L3): how it joins
// names, and what Cancel leaves behind.
//
// checkInvariants() runs after every scenario and does its own arithmetic: it
// uses nothing from the engine.
import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../node_modules/typescript/lib/typescript.js";

const here = dirname(fileURLToPath(import.meta.url));
const fnDir = join(here, "..", "..", "supabase", "functions", "quotes");
const tmp = mkdtempSync(join(tmpdir(), "quotes-"));
for (const name of ["engine", "rivhit", "access"]) {
  const js = ts.transpileModule(readFileSync(join(fnDir, `${name}.ts`), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText.replace(/from ['"]\.\/engine\.ts['"]/g, "from './engine.mjs'");
  writeFileSync(join(tmp, `${name}.mjs`), js);
}
const load = (n) => import(pathToFileURL(join(tmp, `${n}.mjs`)).href);
const E = await load("engine");
const R = await load("rivhit");
const A = await load("access");

let realFetchCalls = 0;
globalThis.fetch = async () => { realFetchCalls++; throw new Error("network forbidden in tests"); };

const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
/** What Postgres jsonb does to an object: key order is lost. */
const jsonb = (x) => {
  if (Array.isArray(x)) return x.map(jsonb);
  if (x && typeof x === "object") {
    return Object.fromEntries(Object.keys(x).sort((a, b) => a.length - b.length || (a < b ? -1 : 1)).map((k) => [k, jsonb(x[k])]));
  }
  return x;
};
const sortedJson = (x) => JSON.stringify(x, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v));

const MIN = 60_000;
const TOKEN = "SECRET-TOKEN-123";
const CUSTOMER = 367;
const SOURCE = 7741;
/** The names on Rivhit's customer cards. */
const CARDS = { [CUSTOMER]: { last_name: 'גן "הכרם"', first_name: "בע״מ" } };
const cardName = (id) => `${CARDS[id].last_name} ${CARDS[id].first_name}`;
const oneSpace = (s) => String(s ?? "").trim().split(/\s+/).join(" ");
class Crash extends Error {}
/** Safety rules broken by a call to Rivhit (thrown inside fetch, where the engine would swallow them). */
const broken = [];

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------
const ag = (n) => Math.round(Number(n) * 100);
/** Independent arithmetic: string digits -> BigInt, half away from zero. */
function oracleLine(quantity, price) {
  const cents = (n) => BigInt(Number(n).toFixed(2).replace(".", ""));
  const p = cents(quantity) * cents(price);
  const sign = p < 0n ? -1n : 1n;
  const a = p * sign;
  return Number(sign * (a / 100n + (a % 100n >= 50n ? 1n : 0n)));
}
function item(line, item_id, description, quantity, price_nis, bruto = price_nis, extra = {}) {
  return {
    line, item_id, catalog_number: item_id ? `C${item_id}` : "", description, quantity, bruto_price_nis: bruto, price_nis,
    discount: bruto ? Math.round((1 - price_nis / bruto) * 10000) / 100 : 0,
    total_line: oracleLine(quantity, price_nis) / 100, storage_id: 1, mtc_code: 0, price_mtc: 0, is_closed: false, ...extra,
  };
}
function details(number, items, extra = {}) {
  return {
    items, agent_id: 12, comments: "שורה ראשונה\r\nשורה שנייה", order: "", reference: 0, sort_code: 993, customer_id: CUSTOMER,
    customer_name: 'גן "הכרם" בע״מ', customer_address: "רחוב 1", customer_city: "חיפה", customer_phone: "04-0000000", customer_id_number: "999999999",
    document_date: "20/12/2026", document_due_date: "20/12/2026", documnet_time: "10:00", document_number: `06/${String(number).padStart(6, "0")}`,
    document_type: "הצעת מחיר", document_total: items.reduce((s, i) => s + ag(i.total_line), 0) / 100, total_without_vat: 0, total_vat: 0,
    discount_amount: 0, discount_percent: 0, price_include_vat: true, currency_id: 1, vat_percent: 18, is_cancelled: false, is_closed: false,
    project_id: 0, language: "he", ...extra,
  };
}
const smallItems = () => [
  item(1, 501, "כדור פרווה", 24, 12.5, 15),
  item(2, 0, "*** מבצע חורף ***", 0, 0),
  item(3, 502, "פאזל 100 חלקים", 1.25, 0.33),
  item(4, 501, "כדור פרווה", 3, 13.9, 12.5), // same item again, negative discount
];
/** 163 lines like the largest real quote: repeated items, free text, negative discounts, fractions. */
function bigItems() {
  const out = [];
  for (let i = 1; i <= 163; i++) {
    if (i % 20 === 0) { out.push(item(i, 0, `--- קבוצה ${i / 20}: צעצועי עץ ---`, i % 40 === 0 ? 1 : 0, 0)); continue; }
    const id = i % 17 === 0 ? 1003 : 1000 + i; // 1003 comes back 9 times
    const price = Math.round((0.35 + ((i * 7919) % 25000) / 100) * 100) / 100;
    const bruto = i % 9 === 0 ? Math.round(price * 90) / 100 : i % 3 === 0 ? Math.round(price * 125) / 100 : price;
    out.push(item(i, id, `משחק הרכבה מעץ לילדים דגם ${i} "מיוחד" 30/40 ס״מ`, i % 13 === 0 ? 2.75 : 1 + ((i * 31) % 144), price, bruto));
  }
  return out;
}

const unchanged = (d) => d.items.map((i) => ({
  src_line: i.line, item_id: i.item_id, quantity: i.quantity, price_nis: i.price_nis, price_source: "quote", description: i.description, catalog_number: i.catalog_number,
}));
/** Quantity of the first line changed, line 3 removed, one product added. */
function editedLines(d) {
  const l = unchanged(d).filter((x) => x.src_line !== 3);
  l[0].quantity += 1;
  l.push({ src_line: null, item_id: 777, quantity: 2, price_nis: 9.95, price_source: "catalog", description: "רכבת חשמלית", catalog_number: "C777" });
  return l;
}

// ---------------------------------------------------------------------------
// The fake Rivhit server
// ---------------------------------------------------------------------------
// faults: function (method, nth call overall, body) -> undefined or one of
//   timeout_before | timeout_after | late | network_before | network_after | http429 | http500_after | bad_json_after | refuse | refuse_after | crash_before | crash_after
// refuse_after: an error answer although it was done. Nobody has seen Rivhit do this, and nobody has checked that it never does.
// late: no answer, and the request lands srv.lateMs after it was sent (under 2 minutes, as the contract assumes).
function makeRivhit(clock) {
  const docs = new Map();
  const refs = new Set();
  const inFlight = [];
  const srv = { docs, refs, calls: [], newBodies: [], fault: null, hook: null, hookAfter: null, onCall: null, corrupt: null, cancelMode: null, listMode: null, next: 7742, lateMs: 100_000, cards: clone(CARDS) };
  const answer = (error_code, data, client_message = "") => ({ status: 200, text: async () => JSON.stringify({ error_code, client_message, data }) });
  const newMethod = (b) => (b.check_only ? "Check" : "New");
  /** L1: the card fills what is missing or empty. */
  const nameOf = (b) => { const card = srv.cards[b.customer_id]; return `${b.last_name || card.last_name} ${b.first_name || card.first_name}`; };
  /** L2 and L3: every cancel makes one more document, also of a cancelled quote or of a reversal. */
  function reverse(number, comments, byApi) {
    const x = docs.get(number);
    const minus = (v) => (v ? -v : 0);
    const n = srv.next++;
    docs.set(n, {
      d: {
        ...clone(x.d), document_number: `06/${String(n).padStart(6, "0")}`, comments, is_cancelled: false, is_closed: true, document_total: minus(x.d.document_total),
        items: x.d.items.map((i) => ({ ...clone(i), price_nis: minus(i.price_nis), bruto_price_nis: minus(i.bruto_price_nis), total_line: minus(i.total_line) })),
      },
      created: clock.now(), reversalOf: number, byApi,
    });
    Object.assign(x.d, { is_cancelled: true, is_closed: true });
    return n;
  }
  /** Someone cancels a quote on Rivhit's own screen. */
  srv.cancelByHand = (number) => reverse(number, `ביטול הצעת מחיר ${String(number).padStart(6, "0")}; `, false);
  srv.reversalsOf = (number, byApi) => [...docs.values()].filter((x) => x.reversalOf === number && (byApi === undefined || x.byApi === byApi)).length;
  /** What was still on its way and has arrived by now. */
  srv.land = () => {
    inFlight.sort((a, b) => a.at - b.at);
    while (inFlight.length > 0 && inFlight[0].at <= clock.now()) inFlight.shift().run();
  };

  function perform(method, b) {
    if (b.api_token !== TOKEN) return answer(-1, null, "מפתח שגוי");
    if (method === "Check" || method === "New") {
      if (b.prevent_duplicates && refs.has(b.request_reference)) return answer(-107, null, "כבר בוצעה בקשה עם אותו מזהה בקשה");
      for (const i of b.items) if (!(i.item_id >= 0)) return answer(-24, null, "הפריט אינו קיים");
      if (b.check_only) return answer(0, {});
      const number = srv.next++;
      if (b.request_reference) refs.add(b.request_reference);
      let items = b.items.map((i, n) => item(n + 1, i.item_id, i.description, i.quantity, i.price_nis, i.bruto_price_nis, { catalog_number: i.catalog_number, storage_id: i.storage_id }));
      const d = details(number, items, {
        agent_id: b.agent_id, sort_code: b.sort_code, comments: b.comments, order: b.order, customer_id: b.customer_id, customer_name: nameOf(b),
        price_include_vat: b.price_include_vat,
        // like the name: what is not sent comes from the card (the defaults of details())
        ...(b.address ? { customer_address: b.address } : {}), ...(b.city ? { customer_city: b.city } : {}), ...(b.phone ? { customer_phone: b.phone.replace(/\D/g, "") } : {}),
      });
      if (srv.corrupt) srv.corrupt(d);
      docs.set(number, { d, order: b.order, created: clock.now(), viaApi: true });
      return answer(0, { document_type: 6, document_number: number });
    }
    if (method === "Cancel") {
      const x = docs.get(b.document_number);
      if (!x) return answer(-30, null, "המסמך לא קיים");
      if (srv.cancelMode === "refuse") return answer(-31, null, "אין הרשאה לבטל מסמך");
      if (srv.cancelMode === "ignore") return answer(0, { status: 0 });
      // No refusal for a cancelled document, and request_reference means nothing here (L3).
      const n = reverse(b.document_number, `ביטול הצעת מחיר מספר ${b.document_number}\n${b.comments}`, true);
      x.cancelledByApi = true;
      return answer(0, { status: 1, cancel_document_type: 6, cancel_document_number: n });
    }
    if (method === "Details") {
      const x = docs.get(b.document_number);
      return x ? answer(0, clone(x.d)) : answer(-30, null, "המסמך לא קיים");
    }
    if (method === "List") {
      const day = (s) => { const [dd, mm, yy] = s.split("/").map(Number); return Date.UTC(yy, mm - 1, dd); };
      const rows = [];
      for (const [number, x] of docs) {
        const at = day(E.israelDate(new Date(x.created)));
        if (at < day(b.from_date) || at > day(b.to_date)) continue;
        if (b.from_customer_id && (x.d.customer_id < b.from_customer_id || x.d.customer_id > b.to_customer_id)) continue;
        if (b.from_document_number && (number < b.from_document_number || number > b.to_document_number)) continue;
        rows.push({
          document_type: 6, document_number: number, customer_id: x.d.customer_id, customer_name: x.d.customer_name, order: x.d.order, comments: x.d.comments,
          is_cancelled: x.d.is_cancelled, is_closed: x.d.is_closed, amount: x.d.document_total,
        });
      }
      return answer(0, { document_list: srv.listMode === "empty" ? [] : rows });
    }
    throw new Error(`unknown method ${method}`);
  }

  srv.fetch = async (url, init) => {
    const b = JSON.parse(init.body);
    let method = url.split("/").pop().replace("Document.", "");
    if (method === "New") method = newMethod(b);
    const nth = srv.calls.length;
    const sentAt = clock.now();
    const timeout = () => Object.assign(new Error("aborted"), { name: "AbortError" });
    srv.land();
    srv.calls.push(method);
    // The adapter turns whatever is thrown here into "no answer", so a broken rule is also kept for the test.
    try { srv.onCall?.(method, b); } catch (e) { broken.push(e); throw e; }
    if (method === "New") srv.newBodies.push({ ref: b.request_reference, order: b.order, text: init.body });
    if (srv.hook) await srv.hook(method, nth, b);
    // A Cancel lands within 2 minutes or never: the adapter gives up after 20 seconds.
    if (method === "Cancel" && clock.now() - sentAt >= 2 * MIN) throw timeout();
    srv.land();
    const f = srv.fault?.(method, nth, b);
    if (f === "timeout_before") { clock.advance(20_000); throw timeout(); }
    if (f === "late") { inFlight.push({ at: sentAt + srv.lateMs, run: () => perform(method, b) }); clock.advance(20_000); throw timeout(); }
    if (f === "network_before") throw new TypeError(`fetch failed ${init.body}`);
    if (f === "http429") return { status: 429, text: async () => "slow down" };
    if (f === "sick") return answer(500, null, "שגיאת התחברות");
    if (f === "refuse") return answer(-50, null, `נדחה ${b.api_token}`);
    if (f === "crash_before") throw (srv.crashed = new Crash("before"));
    const res = perform(method, b);
    clock.advance(300);
    if (f === "refuse_after") return answer(500, null, "שגיאה כללית");
    if (srv.hookAfter) await srv.hookAfter(method, nth, b);
    if (f === "timeout_after") { clock.advance(20_000); throw timeout(); }
    if (f === "network_after") throw new TypeError("socket closed");
    if (f === "http500_after") return { status: 502, text: async () => "<html>bad gateway</html>" };
    if (f === "bad_json_after") return { status: 200, text: async () => "{\"error_code\":0,\"da" };
    if (f === "crash_after") throw (srv.crashed = new Crash("after"));
    return res;
  };
  return srv;
}

// ---------------------------------------------------------------------------
// The fake database: the contract's tables and service functions, with the
// CHECK constraints enforced on every write.
// ---------------------------------------------------------------------------
function makeDb(clock, corrections, settings = {}) {
  const rows = new Map(corrections.map((c) => [c.id, c]));
  const db = {
    rows, events: [], alerts: [], cache: new Map(), lists: [], agents: new Map([[CUSTOMER, 12]]), audited: [], replaced: new Map(),
    settings: { writes_enabled: true, allowed_customer_ids: [CUSTOMER], ...settings },
    settingsReads: 0, onSettings: null, crash: null, ops: 0,
  };
  const at = async (name, fn) => {
    const n = db.ops++;
    const k = db.crash?.(name, n);
    await null;
    if (k === "before") throw new Crash(`db ${name}`);
    const out = fn();
    if (k === "after") throw new Crash(`db ${name}`);
    return clone(out);
  };
  const live = (c) => c.claim_token && clock.now() - Date.parse(c.claimed_at) < 10 * MIN;
  function checkRow(c) {
    if (["draft", "submitted", "approved", "rejected", "failed"].includes(c.status)) {
      assert.ok(!c.new_started_at && !c.new_number, `CHECK: ${c.status} with a started document`);
    }
    if (["unknown", "created", "needs_attention"].includes(c.status)) assert.ok(c.new_started_at, `CHECK: ${c.status} without new_started_at`);
    if (c.status === "created") assert.ok(c.new_number, "CHECK: created without number");
  }
  const COLUMNS = ["status", "request_ref", "order_marker", "new_payload", "expected", "new_started_at", "new_number", "cancel_ref", "cancel_started_at",
    "attempts", "last_error", "resolve_note", "finished_at", "claim_token"];
  Object.assign(db, {
    getSettings: () => at("getSettings", () => { db.settingsReads++; db.onSettings?.(db.settingsReads); if (db.settings === "error") throw new Error("db"); return db.settings; }),
    customerAgentId: (id) => at("customerAgentId", () => db.agents.get(id) ?? 0),
    getCorrection: (id) => at("getCorrection", () => rows.get(id) ?? null),
    madeBy: (number, order) => at("madeBy", () => {
      const m = [...rows.values()].find((c) => (c.new_number === number || (order && c.order_marker === order)) && !["done", "cancelled"].includes(c.status) && c.source_number !== number);
      return m ? { id: m.id, source_number: m.source_number } : null;
    }),
    replacedBy: (number) => at("replacedBy", () => db.replaced.get(number) ?? null),
    claim: (id, token, purpose) => at("claim", () => {
      const c = rows.get(id);
      if (!c || live(c)) return null;
      const from = purpose === "send" ? ["approved", "unknown", "created", "sending"] : ["unknown", "created", "needs_attention"];
      if (!from.includes(c.status)) return null;
      Object.assign(c, { claim_token: token, claimed_at: new Date(clock.now()).toISOString() });
      if (purpose === "send") c.status = "sending";
      return c;
    }),
    engineUpdate: (id, token, patch, event, detail) => at(`engineUpdate:${event}`, () => {
      const c = rows.get(id);
      if (!c || c.claim_token !== token) return false;
      for (const k of Object.keys(patch)) assert.ok(COLUMNS.includes(k), `column ${k} is not whitelisted`);
      assert.ok(typeof event === "string" && event, "every state change has an event");
      const next = { ...c, ...jsonb(clone(patch)), claimed_at: new Date(clock.now()).toISOString(), version: c.version + 1 };
      checkRow(next);
      Object.assign(c, next);
      db.events.push({ id, kind: event, detail: clone(detail) });
      return true;
    }),
    finishCorrection: (a) => at("finish", () => {
      const c = rows.get(a.id);
      if (!c || c.claim_token !== a.token) return false;
      assert.ok(c.new_number, "finish without a number");
      assert.equal(a.sourceDetails === null, c.kind === "new");
      Object.assign(c, { status: "done", claim_token: null, new_snapshot: clone(a.newDetails), finished_at: new Date(clock.now()).toISOString(), version: c.version + 1 });
      if (a.expected) c.expected = jsonb(clone(a.expected));
      if (a.note) c.resolve_note = a.note;
      db.cache.set(c.new_number, a.newHash);
      if (c.source_number) { db.cache.set(c.source_number, a.sourceHash); db.replaced.set(c.source_number, c.new_number); }
      db.events.push({ id: a.id, kind: "done", detail: {} });
      return true;
    }),
    storeDetails: (number, d, hash) => at("storeDetails", () => { db.cache.set(number, hash); return { dropped_marks: [] }; }),
    upsertList: (r) => at("upsertList", () => { db.lists.push(clone(r)); }),
    due: () => at("due", () => [...rows.values()].filter((c) => !live(c) && (c.status === "sending"
      || (["approved", "unknown", "created"].includes(c.status) && db.settings.writes_enabled
        && (db.settings.allowed_customer_ids === null || db.settings.allowed_customer_ids.includes(c.customer_id))))).map((c) => c.id)),
    auditRows: () => at("auditRows", () => [...rows.values()].filter((c) => c.status === "done").map((c) => ({
      id: c.id, kind: c.kind, source_number: c.source_number, new_number: c.new_number, expected: c.expected, new_replaced: db.replaced.has(c.new_number),
    }))),
    markAudited: (id, iso) => at("markAudited", () => { db.audited.push(id); rows.get(id).audited_at = iso; }),
    // One open alert per correction and kind, as the unique index has it.
    raiseAlert: (id, n, kind, message, detail) => at("raiseAlert", () => {
      const open = db.alerts.find((a) => a.id === id && a.kind === kind);
      if (open) Object.assign(open, { n, message, detail: clone(detail) }); else db.alerts.push({ id, n, kind, message, detail: clone(detail) });
    }),
  });
  return db;
}

// ---------------------------------------------------------------------------
// One world = clock + server + db + deps
// ---------------------------------------------------------------------------
let idSeq = 0;
/** `after`: a finished world. The new correction corrects the quote that one made, in the same Rivhit. */
async function world(o = {}) {
  const clock = o.after?.clock ?? { t: Date.parse("2026-12-22T10:00:00Z"), now: () => clock.t, advance: (ms) => { clock.t += Math.floor(ms); } };
  const srv = o.after?.srv ?? makeRivhit(clock);
  const source = o.after?.c.new_number ?? SOURCE;
  const src = o.kind === "new" ? null : clone(o.after ? srv.docs.get(source).d : o.source ?? details(SOURCE, smallItems()));
  if (src && !o.after) srv.docs.set(SOURCE, { d: clone(src), created: clock.now() - 60 * 86_400_000 });
  const lines = o.lines ?? (src ? editedLines(src) : [{ src_line: null, item_id: 777, quantity: 2, price_nis: 9.95, price_source: "catalog", description: "רכבת", catalog_number: "C777" }]);
  const c = {
    id: `00000000-0000-4000-8000-${String(++idSeq).padStart(12, "0")}`, kind: o.kind ?? "correction", source_number: src ? source : null, customer_id: CUSTOMER,
    customer_name: "גן הכרם", base_hash: src ? await E.hashDetails(src) : null, base_snapshot: src ? jsonb(clone(src)) : null, lines,
    total_nis: lines.reduce((s, l) => s + oracleLine(l.quantity, l.price_nis), 0) / 100, comments: null, status: "approved", request_ref: null, order_marker: null,
    new_payload: null, expected: null, new_started_at: null, new_number: null, cancel_ref: null, cancel_started_at: null, claim_token: null, claimed_at: null,
    attempts: 0, last_error: null, created_at: "2026-12-21T08:00:00Z", version: 3, ...o.row,
  };
  const db = makeDb(clock, [c], o.settings);
  const w = { clock, srv, db, c, id: c.id, src, source, cancelsSent: [] };
  let n = 0;
  w.deps = () => ({
    db, envOff: w.envOff ?? false, now: () => new Date(clock.now()), uuid: () => `uuid-${c.id.slice(-4)}-${++n}`,
    rivhit: withCrash(R.liveRivhit({ token: TOKEN, fetchImpl: srv.fetch, minIntervalMs: 0, nowMs: clock.now, sleep: async () => {} }), w),
  });
  srv.onCall = (method, b) => {
    if (method === "New") {
      w.newCalls = (w.newCalls ?? 0) + 1;
      const row = db.rows.get(c.id);
      // S6: the proof is on disk before the call, and what is sent is what is stored.
      assert.equal(row.request_ref, b.request_reference, "New without a stored request_ref");
      assert.equal(row.order_marker, b.order);
      assert.ok(row.new_started_at && row.expected, "New without stored proof");
      const { api_token, ...sent } = b;
      assert.equal(api_token, TOKEN);
      assert.equal(sortedJson(sent), sortedJson(row.new_payload), "sent payload is not the stored one");
      for (const [k, v] of Object.entries({ send_mail: false, create_customer: false, create_items: false, no_update_inventory: true, prevent_duplicates: true })) assert.equal(b[k], v, k);
      assert.ok(!("due_date" in b) && !("check_only" in b));
    }
    if (method === "Check") assert.ok(b.check_only === true && !("request_reference" in b) && !("prevent_duplicates" in b));
    if (method === "New" || method === "Cancel") {
      assert.ok(!w.envOff && db.settings?.writes_enabled === true, `${method} while sending is off`);
    }
    // The moment a Cancel leaves is where S4 and L3 must hold, so they are judged here and not only at the end.
    if (method === "Cancel") {
      assert.equal(b.document_number, source, "only the source may be cancelled");
      const good = [...srv.docs.values()].filter((x) => x.order === c.order_marker && !x.d.is_cancelled && matches(w, x.d));
      // (touchedInFlight: someone spoiled it in the second between our last look and this call. No look can prevent that.)
      if (!w.touchedInFlight) assert.equal(good.length, 1, "source cancelled without exactly one correct new quote");
      if (!w.touchedInFlight) assert.equal(srv.docs.get(source).d.is_cancelled, false, "L3: Cancel of a quote that is already cancelled");
      const last = w.cancelsSent.at(-1);
      assert.ok(last === undefined || clock.now() - last >= 2 * MIN, "L3: a second Cancel less than 2 minutes after the first");
      assert.equal(clock.now(), Date.parse(db.rows.get(c.id).cancel_started_at), "Cancel without a fresh cancel_started_at");
      w.cancelsSent.push(clock.now());
    }
  };
  w.send = async () => {
    try {
      const r = await E.sendCorrection(w.deps(), c.id);
      if (r.status) w.died = false;
      return r;
    } catch (e) { w.died = true; throw e; }
  };
  /** Like the cron: every 2 minutes, what quotes_due() returns. Crashes are swallowed as a dead worker would be. */
  w.cron = async (ticks = 30) => {
    for (let i = 0; i < ticks; i++) {
      clock.advance(2 * MIN);
      const { results: [r] } = await E.runDue(w.deps(), { deadline: clock.now() + 110_000 });
      if (r?.status) w.died = false;
      if (r?.error === "INTERNAL") w.died = true;
      if (!["approved", "sending", "unknown", "created"].includes(c.status)) break;
    }
    return c;
  };
  return w;
}
/** A Crash is the worker dying: it must escape the adapter, which would otherwise turn it into `unsure`. */
function withCrash(rivhit, w) {
  return Object.fromEntries(Object.entries(rivhit).map(([k, f]) => [k, async (...a) => {
    const r = await f(...a);
    if (w.srv.crashed) { const e = w.srv.crashed; w.srv.crashed = null; throw e; }
    return r;
  }]));
}

/** Independent statement of what the new quote must be. */
function matches(w, d) {
  const src = w.src;
  const want = [];
  for (const s of src?.items ?? []) {
    const l = w.c.lines.find((x) => x.src_line === s.line);
    if (l) want.push([s.item_id, ag(l.quantity), ag(l.price_nis), ag(l.price_nis) === ag(s.price_nis) ? ag(s.bruto_price_nis) : ag(l.price_nis), s.description.trim(), 1]);
  }
  for (const l of w.c.lines) if (l.src_line === null) want.push([l.item_id, ag(l.quantity), ag(l.price_nis), ag(l.price_nis), l.description.trim(), 1]);
  const got = d.items.map((i) => [i.item_id, ag(i.quantity), ag(i.price_nis), ag(i.bruto_price_nis), i.description.trim(), i.storage_id]);
  const total = want.reduce((s, x) => s + oracleLine(x[1] / 100, x[2] / 100), 0);
  return JSON.stringify(want) === JSON.stringify(got) && d.customer_id === CUSTOMER && d.order === w.c.order_marker
    && oneSpace(d.customer_name) === oneSpace(src ? src.customer_name : cardName(CUSTOMER))
    && ag(d.document_total) === total && total === ag(w.c.total_nis) && d.items.every((i) => ag(i.total_line) === oracleLine(i.quantity, i.price_nis));
}

let scenarios = 0;
function checkInvariants(w, label) {
  scenarios++;
  const { c, srv, db } = w;
  try {
    if (broken.length > 0) throw broken.splice(0)[0];
    srv.land();
    const made = [...srv.docs.entries()].filter(([, x]) => x.viaApi && x.order === c.order_marker);
    const liveDocs = made.filter(([, x]) => !x.d.is_cancelled);
    assert.ok(made.length <= 1, `one correction made ${made.length} documents`);
    assert.ok(liveDocs.length <= 1);
    if (c.status === "failed") assert.equal(made.length, 0, "failed although a document exists");
    const source = srv.docs.get(w.source);
    assert.ok(srv.reversalsOf(w.source, true) <= 1, "L3: one correction made two reversals");
    if (c.new_number) assert.ok(!srv.docs.get(c.new_number)?.reversalOf, "a reversal was taken for the new quote");
    if (source?.cancelledByApi) {
      assert.ok(c.new_number && srv.docs.get(c.new_number), "source cancelled, new number unknown");
      if (!w.newTouchedByHand) assert.ok(matches(w, srv.docs.get(c.new_number).d) && !srv.docs.get(c.new_number).d.is_cancelled, "source cancelled but the new quote is not right");
    }
    if (c.status === "done" && !w.resolvedByHand) {
      assert.ok(matches(w, srv.docs.get(c.new_number).d));
      if (c.kind === "correction") assert.ok(source.d.is_cancelled);
      assert.equal(ag(srv.docs.get(c.new_number).d.document_total), ag(c.total_nis), "total to the agora");
    }
    // A run that died keeps its claim until it expires; one that ended must have let go.
    if (!w.died) assert.equal(c.claim_token, null, "claim not released");
    // The same reference always carries the same bytes.
    const byRef = new Map();
    for (const b of srv.newBodies.filter((x) => x.order === c.order_marker)) { if (byRef.has(b.ref)) assert.equal(byRef.get(b.ref), b.text, "resend is not byte for byte"); byRef.set(b.ref, b.text); }
    assert.ok(byRef.size <= 1, "two request references for one approval");
    const stored = JSON.stringify([db.events, db.alerts, c.last_error]);
    for (const secret of [TOKEN, "999999999", "רחוב 1"]) assert.ok(!stored.includes(secret), "secret or personal data in events");
  } catch (e) {
    e.message = `[${label}] ${e.message}\n  status=${c.status} err=${c.last_error} calls=${srv.calls.join(",")}`;
    throw e;
  }
}

const badPrice = (d) => { d.items[0].price_nis = 1; };
let passed = 0;
async function test(name, fn) {
  try { await fn(); if (broken.length > 0) throw broken.splice(0)[0]; passed++; } catch (e) { console.error(`✗ ${name}\n${e.message}`); throw e; }
}

// ===========================================================================
// Pure functions
// ===========================================================================
await test("money: exact agorot, half away from zero, past 2^53", () => {
  assert.equal(E.lineTotalAgorot(125, 33), 41); // 1.25 x 0.33 = 0.4125
  assert.equal(E.lineTotalAgorot(50, 1), 1); // 0.5 agora up
  assert.equal(E.lineTotalAgorot(50, -1), -1);
  assert.equal(E.lineTotalAgorot(49, 1), 0);
  assert.ok(Object.is(E.lineTotalAgorot(49, -1), 0));
  assert.equal(E.lineTotalAgorot(99_999_999, 99_999_999), 99_999_998_000_000);
  assert.equal(E.hundredths(1.005), null);
  assert.equal(E.hundredths(8.29), 829);
  assert.equal(E.hundredths("12.50"), 1250);
  for (const bad of [null, "", undefined, NaN, "x", true, Infinity]) assert.equal(E.hundredths(bad), null);
  for (let i = 0; i < 20000; i++) assert.equal(E.hundredths(i / 100), i);
  for (let i = 0; i < 3000; i++) {
    const q = ((i * 7919) % 100000) / 100, p = ((i * 104729) % 200000) / 100;
    assert.equal(E.lineTotalAgorot(ag(q), ag(p)), oracleLine(q, p));
  }
});

await test("document numbers and Israeli dates", () => {
  assert.equal(E.parseDocNumber("06/007741"), 7741);
  assert.equal(E.parseDocNumber(7741), 7741);
  for (const bad of [null, "", 0, "0", "abc", "06/", 1.5, -4]) assert.equal(E.parseDocNumber(bad), null, String(bad));
  assert.equal(E.israelDate(new Date("2026-12-31T22:30:00Z")), "01/01/2027");
  assert.equal(E.israelDate(new Date("2026-12-31T22:30:00Z"), -1), "31/12/2026");
  assert.equal(E.israelDate(new Date("2026-10-24T21:30:00Z"), 1), "26/10/2026"); // 25-hour day
});

await test("hash: every S5 field counts; status, dates and address do not", async () => {
  const base = details(SOURCE, smallItems());
  const h = await E.hashDetails(base);
  assert.match(h, /^[0-9a-f]{64}$/);
  const same = [{ is_cancelled: true }, { is_closed: true }, { document_date: "1/1/2020" }, { customer_address: "x" }, { customer_phone: "1" },
    { comments: "שורה ראשונה\nשורה שנייה  " }, { order: null }, { project_id: null }, { customer_name: ' גן  "הכרם" בע״מ ' }];
  for (const p of same) assert.equal(await E.hashDetails({ ...base, ...p }), h, JSON.stringify(p));
  assert.equal(await E.hashDetails(jsonb(base)), h);
  const other = [{ customer_id: 1 }, { customer_name: "אחר" }, { agent_id: 1 }, { sort_code: 1 }, { comments: "x" }, { order: "x" }, { price_include_vat: false }, { discount_amount: 1 },
    { discount_percent: 1 }, { currency_id: 2 }, { project_id: 4 }, { document_total: 1 }, { items: base.items.slice(1) }, { items: [...base.items].reverse() }];
  for (const p of other) assert.notEqual(await E.hashDetails({ ...base, ...p }), h, JSON.stringify(p));
  for (const [f, v] of [["item_id", 9], ["quantity", 24.001], ["price_nis", 12.51], ["bruto_price_nis", 15.01], ["description", "x"], ["storage_id", 2], ["total_line", 1]]) {
    const items = clone(base.items); items[0][f] = v;
    assert.notEqual(await E.hashDetails({ ...base, items }), h, f);
  }
});

await test("preflight: accepts real quotes, refuses what cannot be copied", () => {
  assert.deepEqual(E.preflight(details(SOURCE, smallItems())), { ok: true, reason: null });
  assert.deepEqual(E.preflight(details(SOURCE, bigItems())), { ok: true, reason: null });
  assert.equal(E.preflight(details(SOURCE, smallItems(), { order: "PO-55" })).ok, true);
  assert.equal(E.preflight(details(SOURCE, smallItems(), { order: "KT-ABCDEFGH" })).ok, true);
  const bad = [{ is_cancelled: true }, { is_closed: true }, { is_cancelled: undefined }, { price_include_vat: false }, { currency_id: 2 }, { currency_id: null }, { discount_percent: 5 },
    { discount_amount: 5 }, { project_id: 3 }, { document_total: 1 }, { items: [] }, { items: null }, { comments: "x".repeat(501) }, { comments: "x".repeat(495), order: "PO-55" }];
  for (const p of bad) {
    const r = E.preflight(details(SOURCE, smallItems(), p));
    assert.equal(r.ok, false, JSON.stringify(p).slice(0, 60));
    assert.match(r.reason, /[א-ת]/);
  }
  for (const [f, v] of [["quantity", 1.255], ["price_nis", 1.005], ["bruto_price_nis", 1.005], ["price_mtc", 3], ["total_line", 5], ["line", 2]]) {
    const items = smallItems(); items[0][f] = v;
    assert.equal(E.preflight(details(SOURCE, items)).ok, false, f);
  }
  assert.equal(E.preflight(null).ok, false);
  // L2: a reversal is refused as what it is, and only a reversal is. A real quote can be negative (6867 is).
  const api = { is_closed: true, comments: "ביטול הצעת מחיר מספר 7741\nהוחלפה בהצעה 7742" };
  for (const p of [api, { is_closed: true, comments: "ביטול הצעת מחיר 007741; " }, { ...api, is_cancelled: true }]) {
    assert.match(E.preflight(details(SOURCE, smallItems(), p)).reason, /מסמך ביטול/);
    assert.equal(E.isReversal(p), true);
  }
  for (const p of [{ is_closed: true, comments: "ביטול" }, { is_closed: false, comments: api.comments }, { comments: api.comments }, { is_closed: true, comments: null }, { is_closed: true, comments: `ראו ${api.comments}` }]) {
    assert.equal(E.isReversal(p), false, JSON.stringify(p));
  }
  assert.match(E.preflight(details(SOURCE, smallItems(), { is_closed: true })).reason, /סגורה/);
  assert.equal(E.preflight(details(SOURCE, [item(1, 501, "זיכוי", 1, -799)])).ok, true);
});

await test("names: the last word is the first name; one word sends nothing (L1)", () => {
  const split = (s) => { const n = E.splitName(s); return [n.last_name, n.first_name]; };
  assert.deepEqual(split("גן ילדים קובי"), ["גן ילדים", "קובי"]);
  assert.deepEqual(split("  גן  ילדים \u00a0 קובי "), ["גן  ילדים", "קובי"]);
  for (const one of ["קובי", " קובי ", "", "  ", null, undefined]) assert.deepEqual(E.splitName(one), {}, String(one));
  assert.equal(E.normName(" גן \t ילדים\u00a0קובי "), "גן ילדים קובי");
});

await test("buildNewDoc: order of lines, bruto, order note, forbidden shapes", () => {
  const src = details(SOURCE, smallItems(), { order: "PO-55" });
  const lines = unchanged(src).reverse(); // the client's order does not matter
  lines.unshift({ src_line: null, item_id: 9, quantity: 1, price_nis: 5, description: "חדש", catalog_number: "C9" });
  lines.find((l) => l.src_line === 4).price_nis = 10;
  const c = { kind: "correction", customer_id: CUSTOMER, customer_name: "x", lines, comments: null };
  const { payload, expected } = E.buildNewDoc(c, src, "KT-AAAAAAAA");
  assert.deepEqual(payload.items.map((i) => i.item_id), [501, 0, 502, 501, 9]);
  assert.deepEqual(payload.items.map((i) => i.bruto_price_nis), [15, 0, 0.33, 10, 5]);
  assert.equal(payload.comments, "שורה ראשונה\r\nשורה שנייה\nהזמנה: PO-55");
  assert.equal(payload.order, "KT-AAAAAAAA");
  assert.deepEqual([payload.last_name, payload.first_name, expected.customer_name], ['גן "הכרם"', "בע״מ", src.customer_name]);
  assert.equal(ag(expected.document_total), 30000 + 0 + 41 + 3000 + 500);
  assert.equal(E.buildNewDoc({ ...c, comments: "" }, src, "KT-A").payload.comments, "הזמנה: PO-55");
  assert.equal(E.buildNewDoc(c, { ...src, order: "KT-OLDOLDOL" }, "KT-A").payload.comments, src.comments);
  const throws = (patch, snap = src) => assert.throws(() => E.buildNewDoc({ ...c, ...patch }, snap, "KT-A"), (e) => e instanceof E.BuildError && /[א-ת]/.test(e.reason));
  const l = unchanged(src);
  throws({ lines: [] });
  throws({ lines: [l[0], l[0]] });
  throws({ lines: [{ ...l[0], src_line: 99 }] });
  throws({ lines: [{ ...l[0], item_id: 9 }] });
  throws({ lines: [{ ...l[0], price_nis: null }] });
  throws({ lines: [{ src_line: null, item_id: 0, quantity: 1, price_nis: 1 }] });
  throws({ lines: [{ src_line: null, item_id: 9, quantity: 1, price_nis: 0 }] });
  throws({ lines: [{ src_line: null, item_id: 9, quantity: 0, price_nis: 1 }] });
  throws({ customer_id: 1 });
  throws({ comments: " ביטול הצעת מחיר מספר 5" }); // cancelled later, it would look like a reversal
  throws({}, { ...src, customer_name: " " });
  throws({}, null);
  const n = E.buildNewDoc({ kind: "new", customer_id: 5, customer_name: "לקוח חדש", lines: [lines[0]], comments: null }, null, "KT-B", 31);
  assert.deepEqual([n.payload.agent_id, n.payload.sort_code, n.payload.price_include_vat, n.payload.items[0].storage_id], [31, 993, true, 1]);
  assert.ok(![n.payload, n.expected].some((x) => "last_name" in x || "first_name" in x || "customer_name" in x), "a new quote takes the name from the card");
});

await test("S1: every doubt is a no", () => {
  const on = { writes_enabled: true, allowed_customer_ids: [CUSTOMER] };
  assert.equal(E.sendingAllowed(false, on, CUSTOMER), true);
  assert.equal(E.sendingAllowed(false, { ...on, allowed_customer_ids: null }, 5), true);
  for (const [env, s, cust] of [[true, on, CUSTOMER], [undefined, on, CUSTOMER], [false, null, CUSTOMER], [false, { ...on, writes_enabled: false }, CUSTOMER],
    [false, { ...on, writes_enabled: "true" }, CUSTOMER], [false, { ...on, allowed_customer_ids: [] }, CUSTOMER], [false, on, 5],
    [false, { writes_enabled: true }, CUSTOMER], [false, on, NaN]]) assert.equal(E.sendingAllowed(env, s, cust), false);
});

await test("adapter: classification, token, spacing, list shapes", async () => {
  const k = (s, t) => { const r = R.classify(s, typeof t === "string" ? t : JSON.stringify(t)); return r.kind === "unsure" ? r.why : r.kind; };
  assert.equal(k(200, { error_code: 0, data: 1 }), "ok");
  assert.equal(k(200, { error_code: -24, client_message: "x" }), "refused");
  assert.equal(k(200, { error_code: -107 }), "duplicate");
  assert.equal(k(500, { error_code: -107 }), "duplicate");
  for (const s of [201, 400, 413, 500, 502]) assert.equal(k(s, { error_code: 5 }), "http");
  assert.equal(k(500, { error_code: 0 }), "http");
  assert.equal(k(429, { error_code: 5 }), "rate_limited");
  assert.equal(k(200, { error_code: 5, debug_message: "RATE_LIMIT" }), "rate_limited");
  for (const t of ["", "null", "[]", "{}", "<html>", '{"error_code":"abc"}', '{"error_code":null}', '{"error_code":false}']) assert.equal(k(200, t), "bad_json", t);

  const sent = [];
  let t = 0;
  const sleeps = [];
  const mk = (over = {}) => R.liveRivhit({
    token: TOKEN, nowMs: () => t, sleep: async (ms) => { sleeps.push(ms); },
    fetchImpl: async (u, i) => { sent.push([u, JSON.parse(i.body)]); return { status: 200, text: async () => JSON.stringify({ error_code: 0, data: { document_list: [{ document_number: 1 }] } }) }; }, ...over,
  });
  const live = mk();
  const l = await live.documentList({ number: 5, customerId: 7, fromDate: "01/01/2026", toDate: "02/01/2026" });
  assert.deepEqual(l, { kind: "ok", data: [{ document_number: 1 }] });
  assert.equal(sent[0][0], `${R.RIVHIT_BASE}/Document.List`);
  assert.deepEqual(sent[0][1], { api_token: TOKEN, from_document_type: 6, to_document_type: 6, from_date: "01/01/2026", to_date: "02/01/2026",
    from_customer_id: 7, to_customer_id: 7, from_document_number: 5, to_document_number: 5 });
  await Promise.all([live.documentDetails(1), live.documentDetails(2), live.documentDetails(3)]);
  assert.deepEqual(sleeps, [320, 640, 960]); // parallel calls are spread too
  for (const data of [null, {}, { document_list: null }, "x"]) {
    const r = await mk({ fetchImpl: async () => ({ status: 200, text: async () => JSON.stringify({ error_code: 0, data }) }) }).documentList({ fromDate: "", toDate: "" });
    assert.equal(r.kind, "unsure", "an unknown shape must not mean 'found nothing'");
  }
  const leak = await mk({ fetchImpl: async () => { throw new Error(`boom ${TOKEN}`); } }).documentDetails(1);
  const echo = await mk({ fetchImpl: async () => ({ status: 200, text: async () => JSON.stringify({ error_code: 9, client_message: `bad ${TOKEN}` }) }) }).documentDetails(1);
  assert.ok(!JSON.stringify([leak, echo]).includes(TOKEN));
  // Anywhere in a long message, also across the place where it is cut, and in any letter case.
  for (const at of [0, 150, 285, 290, 299, 300]) for (const t of [TOKEN, TOKEN.toLowerCase()]) {
    const r = await mk({ fetchImpl: async () => ({ status: 200, text: async () => JSON.stringify({ error_code: 9, client_message: `${"x".repeat(at)}${t}${"y".repeat(400)}` }) }) }).documentDetails(1);
    assert.ok(r.kind === "refused" && r.message.length <= 300 && !/secret|token/i.test(r.message), `${at}: ${r.message.slice(-20)}`);
  }
  assert.equal((await mk({ token: "" }).documentDetails(1)).why, "not_sent");
  const slow = await mk({ timeoutMs: 5, fetchImpl: (u, i) => new Promise((_, no) => i.signal.addEventListener("abort", () => no(new Error("x")))) }).documentDetails(1);
  assert.equal(slow.why, "timeout");
  assert.equal(await R.fetchRivhitToken({ rpc: async () => ({ data: "t", error: null }) }), "t");
  assert.equal(await R.fetchRivhitToken({ rpc: async () => ({ data: "t", error: {} }) }), "");
});

await test("access map", () => {
  for (const a of ["status", "details", "refresh_list"]) assert.equal(A.requiredPermission(a), "view");
  for (const a of ["send", "resolve"]) assert.equal(A.requiredPermission(a), "approve");
  for (const a of ["sync_list", "run_due", "audit", "", null, undefined, "toString", "__proto__", 5]) assert.equal(A.requiredPermission(a), null);
  for (const a of ["sync_list", "run_due", "audit"]) assert.equal(A.cronMayRun(a), true);
  for (const a of ["send", "resolve", "details", "status", null, ["audit"]]) assert.equal(A.cronMayRun(a), false);
  assert.equal(A.granted({ data: true, error: null }), true);
  for (const r of [null, undefined, {}, { data: "true" }, { data: 1 }, { data: null }, { data: false }, { data: true, error: {} }]) assert.equal(A.granted(r), false);
});

// ===========================================================================
// Sending: the straight road
// ===========================================================================
// The new quote is read twice: before the Cancel, and once more when the old one is gone.
const ROAD = ["Check", "Details", "New", "Details", "Details", "Cancel", "Details", "Details"];

await test("happy path: small, 163 lines, and a new quote", async () => {
  const w = await world();
  const r = await w.send();
  assert.deepEqual([r.status, r.new_number, r.error], ["done", 7742, null]);
  assert.deepEqual(w.srv.calls, ROAD);
  assert.deepEqual(w.db.events.map((e) => e.kind), ["new_started", "new_created", "cancel_started", "done"]);
  assert.equal(w.db.settingsReads, 3);
  checkInvariants(w, "small");
  assert.equal((await w.send()).stopped, "not_claimed"); // again: nothing
  assert.equal(w.srv.calls.length, ROAD.length);

  const big = await world({ source: details(SOURCE, bigItems(), { order: "PO-99" }) });
  assert.equal((await big.send()).status, "done");
  const made = big.srv.docs.get(7742).d;
  assert.equal(made.items.length, 163); // one removed, one added
  assert.ok(made.items.filter((i) => i.item_id === 1003).length >= 8);
  assert.ok(made.items.some((i) => i.discount < 0) && made.items.some((i) => i.item_id === 0 && i.quantity === 0));
  assert.ok(made.comments.endsWith("הזמנה: PO-99"));
  assert.ok(E.byteLength(E.canonicalJson(big.c.new_payload)) < E.MAX_PAYLOAD_BYTES);
  checkInvariants(big, "big");

  const n = await world({ kind: "new" });
  assert.equal((await n.send()).status, "done");
  assert.deepEqual(n.srv.calls, ["Check", "New", "Details"]);
  assert.equal(n.srv.docs.get(7742).d.agent_id, 12);
  checkInvariants(n, "new");
});

await test("the customer's name on the new quote is the name on the old one (L1)", async () => {
  const sendAs = async (customer_name, card, kind) => {
    const w = await world({ kind, source: details(SOURCE, smallItems(), { customer_name }) });
    w.srv.cards[CUSTOMER] = card;
    await w.send();
    return { w, body: JSON.parse(w.srv.newBodies[0].text), made: w.srv.docs.get(7742).d.customer_name };
  };
  const card = { last_name: "שם שונה", first_name: "בכרטיס" };
  for (const [name, last, first] of [["גן ילדים קובי", "גן ילדים", "קובי"], [" גן  ילדים   השקמה קובי ", "גן  ילדים   השקמה", "קובי"], ["גן קובי", "גן", "קובי"]]) {
    const { w, body, made } = await sendAs(name, card);
    assert.deepEqual([w.c.status, body.last_name, body.first_name, oneSpace(made)], ["done", last, first, oneSpace(name)]);
    assert.deepEqual(w.srv.cards[CUSTOMER], card);
    checkInvariants(w, `name ${name}`);
  }
  // One word: neither field, and the card has the same single name.
  const one = await sendAs("קובי", { last_name: "קובי", first_name: "" });
  assert.deepEqual([one.w.c.status, "last_name" in one.body, "first_name" in one.body], ["done", false, false]);
  checkInvariants(one.w, "one word");
  // The card got a first name since then: Rivhit adds it, so the copy is not the same and nothing is cancelled.
  const grown = await sendAs("קובי", { last_name: "קובי", first_name: "כהן" });
  assert.deepEqual([grown.w.c.status, grown.w.c.last_error], ["needs_attention", "COMPARE_DIFF"]);
  assert.deepEqual(grown.w.db.events.at(-1).detail.diffs, [{ field: "customer_name", expected: "קובי", actual: "קובי כהן" }]);
  assert.equal(grown.w.cancelsSent.length, 0);
  // A new quote: the card's own name, whatever our customer list says.
  const fresh = await sendAs(undefined, card, "new");
  assert.deepEqual([fresh.w.c.status, "last_name" in fresh.body, "first_name" in fresh.body, fresh.made], ["done", false, false, "שם שונה בכרטיס"]);
});

await test("a correction of an already corrected quote, and of that one again (L2)", async () => {
  const first = await world({ source: details(SOURCE, smallItems(), { order: "PO-7" }) });
  await first.send();
  let last = first;
  const all = [first];
  for (const fault of ["timeout_after", "late", "crash_after"]) { // New and Cancel both lose their answers
    const lines = unchanged(last.srv.docs.get(last.c.new_number).d);
    lines[0].quantity += 5;
    const w = await world({ after: last, lines });
    let faults = 2;
    w.srv.fault = (m) => ((m === "New" || m === "Cancel") && faults-- > 0 ? fault : undefined);
    await w.send().catch((e) => assert.ok(e instanceof Crash));
    await w.cron();
    assert.equal(w.c.status, "done", `${fault}: ${w.c.last_error}`);
    checkInvariants(w, `chain ${fault}`);
    // The reversal of the source carries the marker of the correction before, and nobody takes it for a quote.
    const reversal = [...w.srv.docs.values()].find((x) => x.reversalOf === w.source);
    assert.equal(reversal.d.order, last.c.order_marker);
    assert.equal((w.srv.docs.get(w.c.new_number).d.comments.match(/הזמנה/g) ?? []).length, 1, "the customer's order number stays, once");
    assert.equal(w.srv.reversalsOf(w.source), 1);
    all.push(w);
    last = w;
  }
  const openOnes = [...last.srv.docs.values()].filter((x) => !x.d.is_cancelled && !x.d.is_closed);
  assert.equal(openOnes.length, 1, "one open quote is left of the whole chain");
  // The night check: only the end of the chain is compared, and it is right.
  for (const w of all) {
    if (w !== last) w.db.replaced.set(w.c.new_number, 1);
    await E.audit(w.deps(), { deadline: Infinity });
    assert.deepEqual(w.db.alerts, []);
  }
});

await test("a real quote with a negative total is corrected like any other", async () => {
  const w = await world({ source: details(SOURCE, [item(1, 501, "זיכוי על החזרה", 1, -799), item(2, 502, "פאזל", 1, 10)]), lines: undefined });
  assert.equal((await w.send()).status, "done");
  assert.ok(w.srv.docs.get(7742).d.document_total < 0);
  checkInvariants(w, "negative");
});

await test("step 3 refusals make no call at all", async () => {
  const cases = [
    [{ row: { total_nis: 1 } }, "TOTAL_MISMATCH"],
    [{ row: { total_nis: null } }, "TOTAL_MISMATCH"],
    [{ source: details(SOURCE, smallItems(), { discount_percent: 3 }) }, "PREFLIGHT"],
    [{ source: details(SOURCE, smallItems(), { customer_id: 5 }) }, "CUSTOMER_MISMATCH"],
    [{ source: details(SOURCE, smallItems().map((i) => ({ ...i, description: i.description + "א".repeat(12000) }))) }, "TOO_LARGE"],
  ];
  for (const [o, code] of cases) {
    const w = await world(o);
    const r = await w.send();
    assert.equal(r.status, "failed");
    assert.equal(r.error.split(":")[0], code);
    assert.deepEqual(w.srv.calls, []);
    checkInvariants(w, code);
  }
});

await test("source changed, closed or cancelled before sending", async () => {
  for (const [touch, code] of [[(d) => { d.items[0].quantity = 5; }, "SOURCE_CHANGED"], [(d) => { d.customer_name = "שם אחר"; }, "SOURCE_CHANGED"],
    [(d) => { d.is_closed = true; }, "SOURCE_CLOSED"], [(_, w) => { w.srv.cancelByHand(SOURCE); }, "SOURCE_CANCELLED"]]) {
    const w = await world();
    touch(w.srv.docs.get(SOURCE).d, w);
    const r = await w.send();
    assert.deepEqual([r.status, r.error], ["failed", code]);
    assert.ok(!w.srv.calls.includes("New"));
    assert.equal(w.db.cache.get(SOURCE), await E.hashDetails(w.srv.docs.get(SOURCE).d), "fresh copy cached for the rebase");
    checkInvariants(w, code);
  }
});

// ===========================================================================
// Faults at every call
// ===========================================================================
const SOFT = ["sick", "timeout_before", "timeout_after", "late", "network_before", "network_after", "http429", "http500_after", "bad_json_after"];

await test("one fault at every call, every kind: the cron finishes the job", async () => {
  let crashes = 0;
  for (const kind of ["correction", "new"]) {
    const road = kind === "new" ? 3 : ROAD.length;
    for (let k = 0; k < road; k++) {
      for (const f of [...SOFT, "crash_before", "crash_after"]) {
        const w = await world({ kind });
        w.srv.fault = (_, n) => (n === k ? f : undefined);
        await w.send().catch((e) => { assert.ok(e instanceof Crash); crashes++; });
        checkInvariants(w, `${kind} ${k} ${f} (after the first run)`);
        await w.cron();
        assert.equal(w.c.status, "done", `${kind} call ${k} ${f} -> ${w.c.status} ${w.c.last_error}`);
        checkInvariants(w, `${kind} ${k} ${f}`);
      }
    }
  }
  assert.equal(crashes, 2 * (ROAD.length + 3), "every injected crash really killed the run");
});

await test("two faults anywhere: always done", async () => {
  const kinds = ["timeout_before", "timeout_after", "late", "http429", "crash_before", "crash_after"];
  for (let a = 0; a < 9; a++) for (let b = a + 1; b < 14; b++) for (const f1 of kinds) for (const f2 of kinds) {
    const w = await world();
    w.srv.fault = (_, n) => (n === a ? f1 : n === b ? f2 : undefined);
    await w.send().catch((e) => assert.ok(e instanceof Crash));
    await w.cron();
    assert.equal(w.c.status, "done", `${a}:${f1} ${b}:${f2} -> ${w.c.status} ${w.c.last_error}`);
    checkInvariants(w, `${a}:${f1} ${b}:${f2}`);
  }
});

await test("crash before and after every database step, then resume", async () => {
  const probe = await world();
  await probe.send();
  const steps = probe.db.ops;
  assert.ok(steps >= 8);
  for (let k = 0; k < steps; k++) for (const when of ["before", "after"]) {
    const w = await world();
    w.db.crash = (_, n) => (n === k ? when : undefined);
    const r = await w.send().catch((e) => { assert.ok(e instanceof Crash); return null; });
    // A settings read that fails is a refusal to send, not a crash.
    if (r) assert.equal(r.error, "SENDING_OFF");
    checkInvariants(w, `db ${k} ${when} first`);
    w.db.crash = null;
    await w.cron();
    assert.equal(w.c.status, "done", `db step ${k} ${when} -> ${w.c.status} ${w.c.last_error}`);
    checkInvariants(w, `db ${k} ${when}`);
  }
});

await test("a call that keeps failing ends where a person sees it", async () => {
  const always = (m, f, skip = 0) => (() => { let n = 0; return (method) => (method === m && n++ >= skip ? f : undefined); })();
  let w = await world();
  w.srv.fault = always("Check", "timeout_before");
  await w.send(); await w.cron();
  assert.deepEqual([w.c.status, w.c.last_error, w.c.attempts], ["failed", "RIVHIT_UNREACHABLE", 5]);
  checkInvariants(w, "check down");

  w = await world(); // every New times out without landing; every resend has the same reference
  w.srv.fault = always("New", "timeout_before");
  await w.send();
  assert.deepEqual([w.c.status, w.c.last_error, w.c.attempts], ["unknown", "NEW_TIMEOUT", 1]);
  await w.cron();
  assert.deepEqual([w.c.status, w.c.attempts], ["needs_attention", 5]);
  assert.equal(w.srv.newBodies.length, 5);
  checkInvariants(w, "New down");

  w = await world(); // New lands, and the list is down for good
  w.srv.fault = (m) => (m === "New" ? "timeout_after" : m === "List" ? "network_before" : undefined);
  await w.send(); await w.cron();
  assert.deepEqual([w.c.status, w.c.attempts], ["unknown", 0], "it cannot be looked for: it waits, and that costs nothing");
  assert.equal(w.srv.newBodies.length, 1, "never resent while the search does not work");
  checkInvariants(w, "list down");
  w.srv.fault = null;
  await w.cron();
  assert.deepEqual([w.c.status, w.srv.newBodies.length], ["done", 1]);
  checkInvariants(w, "list back");

  w = await world(); // the new document cannot be read back
  w.srv.fault = always("Details", "http429", 1);
  await w.send(); await w.cron();
  assert.deepEqual([w.c.status, w.c.new_number], ["needs_attention", 7742]);
  assert.ok(!w.srv.calls.includes("Cancel"));
  checkInvariants(w, "read back down");
});

await test("Rivhit is away for three days, from any moment on: everything waits, and then goes out once", async () => {
  // The three ways it was away in 12.2026: no answer at all, a page of the gateway, and "error 500" to every question.
  for (const how of ["timeout_before", "http500_after", "sick"]) {
    for (const kind of ["correction", "new"]) {
      for (let from = 0; from <= (kind === "new" ? 3 : 8); from++) {
        const w = await world({ kind });
        const say = `${how} ${kind} from call ${from}`;
        // http500_after: what was asked first still arrives there, although the answer does not come back.
        w.srv.fault = (m, nth) => (nth < from ? undefined : how === "http500_after" && nth > from ? "network_before" : how);
        await w.send();
        const events = w.db.events.length, sent = w.srv.newBodies.length;
        const tried = w.c.attempts;
        for (let i = 0; i < 3 * 24 * 30; i++) { w.clock.advance(2 * MIN); if ((await E.runDue(w.deps(), { deadline: w.clock.now() + 110_000 })).results.length) assert.equal(w.c.status, "done", say); }
        if (w.c.status !== "done") {
          assert.ok(["approved", "unknown", "created"].includes(w.c.status), `${say}: ${w.c.status}`);
          assert.deepEqual([w.db.events.length, w.srv.newBodies.length, w.c.attempts], [events, sent, tried], `${say}: nothing is written or sent meanwhile`);
        }
        w.srv.fault = null;
        await w.cron();
        assert.equal(w.c.status, "done", `${say}: ${w.c.status} ${w.c.last_error}`);
        checkInvariants(w, say);
      }
    }
  }
});

await test("a general error 500 about this document only: asked five times, and then it is a no", async () => {
  const w = await world();
  w.srv.fault = (m) => (m === "Check" ? "sick" : undefined);
  assert.deepEqual([(await w.send()).status, w.c.attempts], ["approved", 1]);
  await w.cron();
  assert.deepEqual([w.c.status, w.c.last_error, w.c.attempts], ["failed", "RIVHIT_REFUSED:שגיאת התחברות", 5]);
  checkInvariants(w, "sick check");
});

await test("one that Rivhit does not answer about stops the round, and the next ones are not touched", async () => {
  const w = await world();
  let asked = 0;
  w.srv.fault = (m) => (m === "List" ? (asked++ === 0 ? undefined : "timeout_before") : "timeout_before");
  const r = await E.runDue({ ...w.deps(), db: { ...w.db, due: async () => [w.id, "b", "c"] } }, { deadline: w.clock.now() + 110_000 });
  assert.deepEqual([r.down, r.left, r.results.length, w.c.status, w.c.attempts], [true, 3, 1, "approved", 0]);
});

await test("a definite refusal of New: failed, no document; on a resend: a person decides", async () => {
  let w = await world();
  w.srv.fault = (m) => (m === "Check" ? "refuse" : undefined);
  assert.equal((await w.send()).status, "failed");
  assert.match(w.c.last_error, /^RIVHIT_REFUSED:נדחה \*\*\*$/);
  assert.deepEqual(w.srv.calls, ["Check"]);
  checkInvariants(w, "check refused");
  w = await world();
  w.srv.fault = (m) => (m === "New" ? "refuse" : undefined);
  assert.equal((await w.send()).status, "failed");
  assert.equal(w.c.new_started_at, null);
  checkInvariants(w, "new refused");
  w = await world();
  let n = 0;
  w.srv.fault = (m) => (m === "New" ? (n++ === 0 ? "timeout_before" : "refuse") : undefined);
  await w.send(); await w.cron();
  assert.equal(w.c.status, "needs_attention");
  checkInvariants(w, "resend refused");
});

await test("-107: found by the marker, or never sent again", async () => {
  let w = await world(); // landed late: the first search and the resend's search miss it, then -107
  w.srv.fault = (m) => (m === "New" && w.newCalls === 1 ? "timeout_after" : undefined);
  w.srv.listMode = "empty";
  await w.send();
  assert.equal(w.c.status, "unknown");
  w.clock.advance(2 * MIN);
  await w.send();
  assert.deepEqual([w.c.status, w.c.last_error], ["unknown", "DUPLICATE_REF"]);
  assert.equal(w.srv.newBodies.length, 2);
  w.clock.advance(2 * MIN);
  await w.send();
  assert.equal(w.srv.newBodies.length, 2, "no resend after -107");
  // A read failure must not make it forget that.
  w.srv.fault = (m) => (m === "List" ? "http429" : undefined);
  await w.send();
  assert.equal(w.c.last_error, "DUPLICATE_REF");
  w.srv.fault = null;
  w.srv.listMode = null;
  await w.cron();
  assert.equal(w.c.status, "done");
  checkInvariants(w, "-107 then found");

  w = await world();
  w.srv.fault = (m) => (m === "New" && w.newCalls === 1 ? "timeout_after" : undefined);
  w.srv.listMode = "empty";
  await w.send(); await w.cron();
  assert.deepEqual([w.c.status, w.c.last_error], ["needs_attention", "DUPLICATE_REF"]);
  checkInvariants(w, "-107 never found");
});

await test("a resend days later: the first document is still found, and 'not found' waits for the last send", async () => {
  let w = await world();
  w.srv.fault = (m) => (m === "New" ? (w.newCalls === 1 ? "timeout_after" : "timeout_before") : undefined);
  w.srv.listMode = "empty";
  await w.send();
  w.clock.advance(5 * 24 * 60 * MIN);
  await w.send();
  assert.equal(w.srv.newBodies.length, 2);
  w.srv.listMode = null;
  w.srv.fault = null;
  w.clock.advance(2 * MIN);
  assert.equal((await w.send()).status, "done");
  assert.equal(w.srv.newBodies.length, 2);
  checkInvariants(w, "found after 5 days");

  w = await world();
  w.srv.fault = (m) => (m === "New" ? "timeout_before" : undefined);
  await w.send();
  w.clock.advance(60 * MIN);
  await w.send(); // sent again just now: this one may still land
  const ask = () => E.resolveCorrection(w.deps(), { id: w.id, outcome: "keep_old", note: "x", expectedVersion: w.c.version, actor: { id: "u", name: null } });
  assert.match((await ask()).message, /10 דקות/);
  w.clock.advance(11 * MIN);
  assert.equal((await ask()).ok, true);
  checkInvariants(w, "kept old");
});

await test("several documents with our marker: a person decides", async () => {
  const w = await world();
  w.srv.fault = (m) => {
    if (m === "New") {
      for (const n of [9001, 9002]) w.srv.docs.set(n, { d: details(n, smallItems(), { order: w.c.order_marker }), created: w.clock.now() });
      return "timeout_before";
    }
  };
  await w.send();
  assert.deepEqual([w.c.status, w.c.last_error, w.c.new_number], ["needs_attention", "SEVERAL_FOUND", null]);
  assert.ok(!w.srv.docs.get(SOURCE).d.is_cancelled);
  checkInvariants(w, "several");
});

// ===========================================================================
// Bad copies
// ===========================================================================
await test("any difference in the copy keeps the source", async () => {
  const bad = {
    price: (d) => { d.items[0].price_nis = 12.51; },
    bruto: (d) => { d.items[0].bruto_price_nis = 12.5; },
    "dropped free text": (d) => { d.items = d.items.filter((i) => i.item_id !== 0); },
    "swapped lines": (d) => { [d.items[0], d.items[2]] = [d.items[2], d.items[0]]; },
    quantity: (d) => { d.items[0].quantity = 24; },
    description: (d) => { d.items[1].description = "אחר"; },
    storage: (d) => { d.items[0].storage_id = 2; },
    "line total": (d) => { d.items[0].total_line += 0.01; },
    "document total": (d) => { d.document_total += 0.01; },
    comments: (d) => { d.comments = d.comments.replace(/\r?\n/g, " "); },
    marker: (d) => { d.order = ""; },
    agent: (d) => { d.agent_id = 1; },
    "sort code": (d) => { d.sort_code = 1; },
    customer: (d) => { d.customer_id = 5; },
    vat: (d) => { d.price_include_vat = false; },
    cancelled: (d) => { d.is_cancelled = true; },
    closed: (d) => { d.is_closed = true; },
    "extra line": (d) => { d.items.push(clone(d.items[0])); },
  };
  for (const [name, corrupt] of Object.entries(bad)) {
    for (const source of [undefined, details(SOURCE, bigItems())]) {
      const w = await world({ source });
      w.srv.corrupt = corrupt;
      const r = await w.send();
      assert.deepEqual([r.status, r.error, r.new_number], ["needs_attention", "COMPARE_DIFF", 7742], name);
      assert.ok(!w.srv.calls.includes("Cancel"), name);
      const ev = w.db.events.at(-1);
      assert.ok(ev.kind === "compare_diff" && ev.detail.count >= 1 && ev.detail.diffs.length <= 20);
      // Retry by a person (needs_attention -> created) compares again and stops again.
      Object.assign(w.c, { status: "created", attempts: 0 });
      assert.equal((await w.send()).status, "needs_attention");
      checkInvariants(w, `bad copy: ${name}`);
    }
  }
  const w = await world(); // line breaks may come back as LF
  w.srv.corrupt = (d) => { d.comments = `${d.comments.replace(/\r\n/g, "\n")} `; };
  assert.equal((await w.send()).status, "done");
  checkInvariants(w, "LF");
});

await test("an unreadable flag or a foreign document is never taken as 'fine'", async () => {
  for (const spoil of [(d) => { delete d.is_cancelled; }, (d) => { delete d.is_closed; }, (d) => { d.document_number = "06/001111"; }, (d) => { d.items = null; }]) {
    const w = await world();
    w.srv.corrupt = spoil;
    assert.equal((await w.send()).status, "created");
    await w.cron();
    assert.equal(w.c.status, "needs_attention");
    assert.ok(!w.srv.calls.includes("Cancel"));
  }
});

// ===========================================================================
// Cancel
// ===========================================================================
await test("cancel refused or ignored: two open quotes, visible, same cancel reference", async () => {
  for (const mode of ["refuse", "ignore"]) {
    const w = await world();
    const refs = new Set();
    w.srv.hook = async (m, _, b) => { if (m === "Cancel") refs.add(b.request_reference); };
    w.srv.cancelMode = mode;
    const r = await w.send();
    assert.deepEqual([r.status, r.new_number, w.c.attempts], ["created", 7742, 1]);
    assert.equal(r.error.split(":")[0], mode === "refuse" ? "CANCEL_REFUSED" : "CANCEL_FAILED");
    await w.cron();
    assert.deepEqual([w.c.status, w.c.attempts, refs.size], ["needs_attention", 5, 1]);
    checkInvariants(w, `cancel ${mode}`);
    // Rivhit fixed, a person retries. The last Cancel is too fresh, so the next run does it.
    w.srv.cancelMode = null;
    Object.assign(w.c, { status: "created", attempts: 0 });
    assert.deepEqual([(await w.send()).error, w.c.status, w.c.attempts], ["CANCEL_WAIT", "created", 0]);
    await w.cron();
    assert.equal(w.c.status, "done");
    checkInvariants(w, `cancel ${mode} then retried`);
  }
});

await test("a Cancel without an answer that lands late: never a second one, whoever asks (L3)", async () => {
  for (const lateMs of [1000, 21_000, 60_000, 110_000, 119_900]) {
    for (const everyMs of [3000, 17_000, 50_000]) { // the button, again and again, and two at once
      const w = await world();
      w.srv.lateMs = lateMs;
      w.srv.fault = (m) => (m === "Cancel" ? "late" : undefined);
      assert.equal((await w.send()).status, lateMs < 20_000 ? "done" : "created");
      for (let i = 0; i < 100 && w.c.status !== "done"; i++) {
        w.clock.advance(everyMs);
        const rs = await Promise.all([w.send(), w.send()]);
        for (const r of rs) if (r.status === "created") assert.deepEqual([r.error, w.c.attempts], ["CANCEL_WAIT", 1]);
        checkInvariants(w, `late ${lateMs} every ${everyMs} #${i}`);
      }
      assert.deepEqual([w.c.status, w.cancelsSent.length, w.srv.reversalsOf(SOURCE)], ["done", 1, 1]);
    }
  }
  // It never landed: the next one leaves only when the source was read as live after 2 minutes.
  const w = await world();
  w.srv.fault = (m) => (m === "Cancel" && w.cancelsSent.length === 1 ? "timeout_before" : undefined);
  assert.deepEqual([(await w.send()).status, w.c.last_error, w.c.attempts], ["created", "CANCEL_FAILED", 1]);
  const first = Date.parse(w.c.cancel_started_at);
  w.clock.t = first + 2 * MIN - 301; // Details of the new document takes 300 ms
  assert.equal((await w.send()).error, "CANCEL_WAIT");
  assert.equal(Date.parse(w.c.cancel_started_at), first, "waiting does not start the wait again");
  w.clock.t = first + 2 * MIN - 300;
  assert.equal((await w.send()).status, "done");
  assert.deepEqual([w.cancelsSent.length, w.srv.reversalsOf(SOURCE)], [2, 1]);
  checkInvariants(w, "second cancel after 2 minutes");
});

await test("a slow database between the proof and the Cancel: nothing leaves, because the wait would be too short", async () => {
  const w = await world();
  w.db.crash = (name) => { if (name === "engineUpdate:cancel_started" && w.c.attempts === 0) w.clock.advance(16_000); };
  assert.deepEqual([(await w.send()).status, w.c.last_error, w.cancelsSent.length], ["created", "CANCEL_FAILED", 0]);
  await w.cron();
  assert.deepEqual([w.c.status, w.cancelsSent.length], ["done", 1]);
  checkInvariants(w, "slow database");
});

await test("source touched between New and Cancel: nothing is cancelled", async () => {
  const touches = { SOURCE_CHANGED: (d) => { d.items[0].quantity = 99; }, SOURCE_CLOSED: (d) => { d.is_closed = true; }, SOURCE_CANCELLED: (_, w) => { w.srv.cancelByHand(SOURCE); } };
  for (const [code, touch] of Object.entries(touches)) {
    for (const late of [2, 3, 4]) { // during New, during read back, just before the source is read
      const w = await world();
      w.srv.hook = async (_, n) => { if (n === late) touch(w.srv.docs.get(SOURCE).d, w); };
      const r = await w.send();
      assert.deepEqual([r.status, r.error], ["needs_attention", code]);
      assert.ok(!w.srv.calls.includes("Cancel"));
      checkInvariants(w, `${code} at ${late}`);
    }
    // The same, while New has no known answer.
    const w = await world();
    w.srv.fault = (m, n) => (m === "New" && n === 2 ? "timeout_before" : undefined);
    await w.send();
    touch(w.srv.docs.get(SOURCE).d, w);
    await w.cron();
    assert.deepEqual([w.c.status, w.c.last_error], ["needs_attention", code]);
    assert.equal(w.srv.newBodies.length, 1);
    checkInvariants(w, `${code} before a resend`);
  }
});

// ===========================================================================
// The world moves while a run is on its way
// ===========================================================================
await test("the new quote is cancelled or changed while we cancel the old one: never `done`", async () => {
  const touches = {
    cancelled: (w) => w.srv.cancelByHand(7742),
    changed: (w) => { w.srv.docs.get(7742).d.items[0].quantity = 1; },
    closed: (w) => { w.srv.docs.get(7742).d.is_closed = true; },
  };
  for (const [name, touch] of Object.entries(touches)) for (const when of ["during the source read", "during the Cancel", "a later run"]) {
    const w = await world();
    const at = when === "during the source read" ? 4 : 5;
    let answered = false;
    w.srv.hook = async (m, n) => { if (when !== "a later run" && n === at) { w.newTouchedByHand = w.touchedInFlight = true; touch(w); } };
    if (when === "a later run") {
      w.srv.fault = (m) => (m === "Cancel" ? "late" : undefined);
      await w.send();
      assert.equal(w.c.status, "created");
      w.srv.fault = null;
      w.clock.advance(3 * MIN);
      const before = w.srv.calls.length;
      w.srv.hook = async (_, n) => { if (n === before + 1 && !answered) { answered = true; w.newTouchedByHand = true; touch(w); } }; // between its two reads
    }
    const r = await w.send();
    assert.deepEqual([r.status, r.error, w.c.new_number], ["needs_attention", "NEW_CHANGED", 7742], `${name} ${when}`);
    assert.equal(w.srv.docs.get(SOURCE).d.is_cancelled, true);
    const ev = w.db.events.at(-1);
    assert.ok(ev.kind === "compare_diff" && ev.detail.diffs.length > 0, "the screen can say what is different");
    checkInvariants(w, `${name} ${when}`);
    // A person closes it with what is true now.
    const outcome = name === "cancelled" ? "none" : "keep_new";
    const done = await E.resolveCorrection(w.deps(), { id: w.id, outcome, note: "x", expectedVersion: w.c.version, actor: { id: "u", name: null } });
    assert.equal(done.ok, true, JSON.stringify(done));
  }
  // It cannot be read at that moment: not `done` either. The next run looks again and finishes.
  const w = await world();
  w.srv.fault = (_, n) => (n === ROAD.length - 1 ? "http429" : undefined);
  assert.deepEqual([(await w.send()).status, w.c.last_error, w.c.attempts], ["created", "RIVHIT_UNREACHABLE", 1]);
  await w.cron();
  assert.deepEqual([w.c.status, w.cancelsSent.length], ["done", 1]);
  checkInvariants(w, "unreadable at the end");
});

await test("someone in Rivhit cancels or edits one of the two at every moment of a run: `done` is always true, and no edit is lost in silence", async () => {
  const acts = {
    "cancels the new": (w) => { if (w.srv.docs.has(7742) && !w.srv.docs.get(7742).d.is_cancelled) { w.srv.cancelByHand(7742); return "new"; } },
    "edits the new": (w) => { const x = w.srv.docs.get(7742); if (x && !x.d.is_cancelled) { x.d.items[0].quantity = 1; return "new"; } },
    "cancels the old": (w) => { if (!w.srv.docs.get(SOURCE).d.is_cancelled) { w.srv.cancelByHand(SOURCE); return "old"; } },
    "edits the old": (w) => { const d = w.srv.docs.get(SOURCE).d; if (!d.is_cancelled) { d.items[0].quantity = 77; return "edit"; } },
  };
  let seen = 0;
  for (const [name, act] of Object.entries(acts)) for (const hook of ["hook", "hookAfter"]) for (let k = 0; k < ROAD.length; k++) for (const cancel of [undefined, "late", "timeout_after"]) {
    const w = await world();
    let did;
    w.srv.fault = (m) => (m === "Cancel" && w.cancelsSent.length === 1 ? cancel : undefined);
    w.srv[hook] = async (_, n) => { if (n === k) { did = act(w); if (did) { w.touchedInFlight = w.newTouchedByHand = w.resolvedByHand = true; } } };
    await w.send();
    await w.cron();
    const label = `${name} at ${hook} ${k}, cancel ${cancel}: ${w.c.status} ${w.c.last_error}`;
    if (!did) continue;
    seen++;
    w.srv.land();
    const open = (n) => w.srv.docs.has(n) && !w.srv.docs.get(n).d.is_cancelled;
    const lastLook = hook === "hookAfter" && k === ROAD.length - 1;
    if (w.c.status === "done") {
      assert.ok(!open(SOURCE), `${label}: the old one is open`);
      if (did === "new") assert.ok(lastLook || (cancel && k >= ROAD.length - 1), `${label}: finished on an old copy`);
      if (did === "edit") assert.deepEqual(w.db.alerts.map((a) => a.kind), ["source_changed_late"], `${label}: the edit is lost`);
    } else assert.ok(["failed", "needs_attention"].includes(w.c.status), label);
    assert.ok(w.srv.reversalsOf(SOURCE, true) <= 1, label);
  }
  assert.ok(seen > 80, `${seen} moments`);
});

await test("the old quote is changed while our Cancel is on its way: done, and a person is told what was lost", async () => {
  const w = await world();
  w.srv.lateMs = 60_000;
  w.srv.fault = (m) => (m === "Cancel" ? "late" : undefined);
  await w.send();
  assert.equal(w.c.status, "created");
  const s = w.srv.docs.get(SOURCE).d;
  s.items[0].quantity = 99;
  s.comments = "דחוף";
  await w.cron();
  assert.equal(w.c.status, "done");
  assert.deepEqual(w.db.alerts.map((a) => [a.kind, a.n]), [["source_changed_late", SOURCE]]);
  const { message, detail } = w.db.alerts[0];
  assert.match(message, /7741 שונתה.*7742/);
  assert.deepEqual(detail.diffs.map((d) => [d.field, d.expected, d.actual]), [["comments", "שורה ראשונה\nשורה שנייה", "דחוף"], ["quantity", "24", "99"]]);
  checkInvariants(w, "late edit");
  // Nobody touched it: nothing to tell. A cancel by hand is not a change either.
  const calm = await world();
  calm.srv.fault = (m) => (m === "Cancel" ? "late" : undefined);
  await calm.send(); await calm.cron();
  assert.deepEqual([calm.c.status, calm.db.alerts], ["done", []]);
  // The same when a person finishes it.
  const h = await stuck({ corrupt: badPrice });
  h.srv.docs.get(SOURCE).d.items[0].quantity = 99;
  h.srv.cancelByHand(SOURCE);
  assert.equal((await h.ask("keep_new")).ok, true);
  assert.deepEqual(h.db.alerts.map((a) => a.kind), ["source_changed_late"]);
});

await test("a quote with its own address, city and phone keeps them; what still does not arrive is told to a person, without the address itself", async () => {
  const own = { customer_address: "סניף סודי 5", customer_city: "אילת", customer_phone: "08-6300000", reference: 4455 };
  const w = await world({ source: details(SOURCE, smallItems(), own) });
  assert.equal((await w.send()).status, "done");
  const made = w.srv.docs.get(7742).d;
  assert.deepEqual([made.customer_address, made.customer_city, made.customer_phone], ["סניף סודי 5", "אילת", "086300000"]);
  assert.deepEqual(w.db.alerts.map((a) => [a.kind, a.n]), [["not_copied", 7742]]);
  assert.match(w.db.alerts[0].message, /מה ששונה: האסמכתא\./);
  checkInvariants(w, "own address");
  // Rivhit takes the document but not these fields.
  const x = await world({ source: details(SOURCE, smallItems(), own) });
  x.srv.corrupt = (d) => Object.assign(d, { customer_address: "רחוב 1", customer_city: "חיפה", customer_phone: "" });
  assert.equal((await x.send()).status, "done");
  assert.match(x.db.alerts[0].message, /הכתובת, העיר, הטלפון, האסמכתא/);
  // Without the id: a random one holds "4455" now and then.
  for (const { db } of [w, x]) assert.ok(!/סניף|אילת|6300000|4455/.test(JSON.stringify(db.alerts.map((a) => ({ ...a, id: "" })))));
  // Nothing of its own: the fields are not sent at all, so that an empty text cannot wipe what the card has.
  const y = await world({ source: details(SOURCE, smallItems(), { customer_address: " ", customer_city: null, customer_phone: "" }) });
  assert.equal((await y.send()).status, "done");
  assert.ok(["address", "city", "phone"].every((k) => !(k in y.srv.newBodies.at(-1))));
  const base = details(SOURCE, smallItems());
  assert.deepEqual(E.notCopied(base, { ...base, customer_phone: "04 0000000", customer_address: " רחוב  1" }), [], "written differently, but the same");
  assert.deepEqual(E.notCopied({ ...base, customer_address: "", reference: "0" }, base), [], "the old quote had none of its own");
  // A line that Rivhit already closed would be open again in the copy.
  const items = smallItems();
  items[2].is_closed = true;
  assert.match(E.preflight(details(SOURCE, items)).reason, /סגורות/);
});

await test("an error answer to New although the quote was made: found, never made twice", async () => {
  for (const listDown of [false, true]) {
    const w = await world();
    w.srv.fault = (m) => (m === "New" && w.newCalls === 1 ? "refuse_after" : m === "List" && listDown && w.c.status === "sending" && !w.resumed ? "http429" : undefined);
    const r = await w.send();
    if (listDown) assert.deepEqual([r.status, r.error, w.c.new_started_at !== null], ["unknown", "RIVHIT_REFUSED:שגיאה כללית", true], "no search, no proof that nothing was made");
    w.resumed = true;
    await w.cron();
    assert.deepEqual([w.c.status, w.srv.newBodies.length], ["done", 1]);
    checkInvariants(w, `refused but made, list down ${listDown}`);
  }
});

await test("Rivhit says the new quote exists: it is looked for at every customer, and a person must search before it is given up", async () => {
  const lose = async (touch) => {
    const w = await world();
    w.srv.fault = (m) => (m === "New" && w.newCalls === 1 ? "timeout_after" : undefined);
    w.srv.hookAfter = async (m) => { if (m === "New" && w.newCalls === 1) touch(w.srv.docs.get(7742).d); };
    await w.send();
    assert.equal(w.c.status, "unknown");
    await w.cron();
    w.newTouchedByHand = w.resolvedByHand = true;
    w.ask = (outcome, over) => E.resolveCorrection(w.deps(), { id: w.id, outcome, note: "x", expectedVersion: w.c.version, actor: { id: "u", name: null }, ...over });
    return w;
  };
  let w = await lose((d) => { d.customer_id = 400; });
  assert.deepEqual([w.c.status, w.c.last_error, w.c.new_number], ["needs_attention", "COMPARE_DIFF", 7742], "found although it was moved");
  assert.match((await w.ask("keep_old")).message, /לבטל ברווחית את הצעה 7742/);

  w = await lose((d) => { d.order = ""; }); // nothing says any more that it is ours
  assert.deepEqual([w.c.status, w.c.last_error, w.c.new_number], ["needs_attention", "DUPLICATE_REF", null]);
  w.clock.advance(11 * MIN);
  const r = await w.ask("keep_old");
  assert.deepEqual([r.error, r.confirm, w.c.status], ["QUOTE_RESOLVE_MISMATCH", "searched", "needs_attention"]);
  assert.match(r.message, /22\/12\/2026 בסכום \d/);
  assert.equal((await w.ask("keep_old", { searched: true })).ok, true);
});

await test("a stop pressed while the database is slow: the New does not leave", async () => {
  for (const stopped of [true, false]) {
    const w = await world();
    w.db.crash = (name) => {
      if (name !== "engineUpdate:new_started" || w.slow) return undefined;
      w.slow = true;
      w.clock.advance(60_000);
      if (stopped) w.db.settings = { ...w.db.settings, writes_enabled: false };
    };
    const r = await w.send();
    if (stopped) {
      assert.deepEqual([r.status, r.error, w.srv.newBodies.length], ["unknown", "SENDING_OFF", 0]);
      w.db.settings = { ...w.db.settings, writes_enabled: true };
      await w.cron();
    }
    assert.deepEqual([w.c.status, w.srv.newBodies.length], ["done", 1]);
    checkInvariants(w, `slow save, stopped ${stopped}`);
  }
  // Even the answer about the settings comes too late, again and again: nothing leaves on an old yes.
  const w = await world();
  w.db.onSettings = (n) => { if (n >= 2) w.clock.advance(20_000); };
  assert.deepEqual([(await w.send()).status, w.srv.newBodies.length], ["unknown", 0]);
});

await test("the source is itself the new quote of an unfinished correction: nothing is made", async () => {
  for (const known of [true, false]) {
    const a = await world();
    a.srv.cancelMode = "refuse";
    await a.send();
    assert.deepEqual([a.c.status, a.c.new_number], ["created", 7742]);
    const lines = unchanged(a.srv.docs.get(7742).d);
    lines[0].quantity = 10;
    const b = await world({ after: a, lines });
    if (!known) Object.assign(a.c, { status: "unknown", new_number: null }); // only our marker says it
    b.db.rows.set(a.id, a.c);
    const r = await b.send();
    assert.deepEqual([r.status, r.error], ["failed", "SOURCE_UNFINISHED"]);
    assert.equal(b.srv.newBodies.filter((x) => x.order === b.c.order_marker).length, 0);
    checkInvariants(b, `chain on an open end, number known ${known}`);
  }
});

await test("lines nobody touched pass as they are, also a return line and a quantity of 0", async () => {
  const source = details(SOURCE, [item(1, 501, "כדור", 10, 12.5), item(2, 502, "הוחזר", -2, 9), item(3, 503, "לא נלקח", 0, 20)]);
  assert.deepEqual(E.preflight(source), { ok: true, reason: null });
  const lines = unchanged(source);
  lines[0].quantity = 8;
  const w = await world({ source, lines });
  assert.equal((await w.send()).status, "done");
  assert.deepEqual(w.srv.docs.get(7742).d.items.map((i) => i.quantity), [8, -2, 0]);
  checkInvariants(w, "return line");
});

// ===========================================================================
// S1 between the steps
// ===========================================================================
await test("sending switched off before each settings read, by every switch", async () => {
  const off = {
    flag: (w) => { w.db.settings = { ...w.db.settings, writes_enabled: false }; },
    list: (w) => { w.db.settings = { ...w.db.settings, allowed_customer_ids: [] }; },
    missing: (w) => { w.db.settings = null; },
  };
  for (const [name, turnOff] of Object.entries(off)) for (const [nth, status] of [[1, "approved"], [2, "approved"], [3, "created"]]) {
    const w = await world();
    w.db.onSettings = (n) => { if (n === nth) turnOff(w); };
    const r = await w.send();
    assert.deepEqual([r.status, r.error, w.c.attempts], [status, "SENDING_OFF", 0], `${name} ${nth}`);
    assert.equal(w.srv.calls.includes("New"), nth === 3);
    assert.ok(!w.srv.calls.includes("Cancel"));
    checkInvariants(w, `off ${name} ${nth}`);
    w.db.onSettings = null;
    w.db.settings = { writes_enabled: true, allowed_customer_ids: [CUSTOMER] };
    await w.cron();
    assert.equal(w.c.status, "done");
    checkInvariants(w, `off ${name} ${nth} then on`);
  }
  let w = await world(); // env switch
  w.envOff = true;
  assert.equal((await w.send()).error, "SENDING_OFF");
  assert.deepEqual(w.srv.calls, []);
  w = await world(); // unknown: released to unknown, no resend, and a crashed run is released too
  w.srv.fault = (m, n) => (m === "New" && n === 2 ? "timeout_before" : undefined);
  await w.send();
  w.envOff = true;
  const r = await w.send();
  assert.deepEqual([r.status, r.error, w.c.attempts], ["unknown", "SENDING_OFF", 1]);
  assert.equal(w.srv.newBodies.length, 1);
  w = await world();
  w.srv.fault = (m) => (m === "New" ? "crash_after" : undefined);
  await w.send().catch(() => {});
  assert.equal(w.c.status, "sending");
  w.db.settings = { writes_enabled: false, allowed_customer_ids: [CUSTOMER] };
  w.srv.fault = null;
  w.clock.advance(11 * MIN);
  await E.runDue(w.deps(), { deadline: w.clock.now() + 110_000 });
  w.died = false;
  assert.deepEqual([w.c.status, w.c.new_number, w.c.last_error], ["created", 7742, "SENDING_OFF"]);
  checkInvariants(w, "crashed run released while off");
});

// ===========================================================================
// Two runners
// ===========================================================================
await test("two runners at once: one works, the other stops", async () => {
  const w = await world();
  const rs = await Promise.all([w.send(), w.send(), w.send()]);
  assert.equal(rs.filter((r) => r.status === "done").length, 1);
  assert.equal(rs.filter((r) => r.stopped === "not_claimed").length, 2);
  assert.deepEqual(w.srv.calls, ROAD);
  checkInvariants(w, "parallel");
});

await test("a runner frozen at any call wakes up after another took over", async () => {
  for (const hook of ["hook", "hookAfter"]) for (let k = 0; k < ROAD.length; k++) { // before Rivhit did it, and after
    const w = await world();
    let wake;
    let reached;
    const at = new Promise((r) => { reached = r; });
    w.srv[hook] = async (_, n) => { if (n === k) { reached(); await new Promise((r) => { wake = r; }); } };
    const first = w.send();
    await at;
    w.clock.advance(11 * MIN);
    await w.cron(12);
    assert.equal(w.c.status, "done", `frozen at ${k}: ${w.c.status} ${w.c.last_error}`);
    const calls = w.srv.calls.length;
    wake();
    const r = await first;
    assert.ok(r.stopped === "claim_lost", `frozen at ${k}: ${JSON.stringify(r)}`);
    assert.equal(w.srv.calls.slice(calls).filter((m) => m === "New" || m === "Cancel").length, 0);
    checkInvariants(w, `frozen at ${k} (${hook})`);
  }
});

await test("a lost claim stops before the next write", async () => {
  for (const event of ["new_started", "new_created", "cancel_started"]) {
    const w = await world();
    w.db.crash = (name) => { if (name === `engineUpdate:${event}`) { w.c.claim_token = "someone-else"; w.c.claimed_at = new Date(w.clock.now()).toISOString(); } };
    const r = await w.send();
    assert.equal(r.stopped, "claim_lost", event);
    assert.equal(w.srv.calls.at(-1), { new_started: "Details", new_created: "New", cancel_started: "Details" }[event]);
    assert.ok(!w.srv.calls.includes("Cancel"));
  }
});

// ===========================================================================
// Random storms
// ===========================================================================
/** A person can always close what the engine left: whatever is open in Rivhit, one answer fits. */
async function wayOut(w) {
  w.clock.advance(11 * MIN);
  w.srv.land();
  const mine = [...w.srv.docs].find(([, x]) => x.viaApi)?.[0];
  const isOpen = (n) => !!n && !w.srv.docs.get(n).d.is_cancelled;
  if (w.src && isOpen(SOURCE) && isOpen(mine)) w.srv.cancelByHand(mine);
  const outcome = isOpen(mine) ? "keep_new" : w.src && isOpen(SOURCE) ? "keep_old" : "none";
  const r = await E.resolveCorrection(w.deps(), { id: w.id, outcome, note: "טופל", expectedVersion: w.c.version, actor: { id: "u1", name: null } });
  assert.deepEqual([r.ok, w.c.status], [true, outcome === "keep_new" ? "done" : "cancelled"], `no way out: ${outcome} ${JSON.stringify(r)}`);
  w.resolvedByHand = w.newTouchedByHand = true;
}
// QUOTES_STORMS=40000 for a long run after a change in the engine.
const STORMS = Number(process.env.QUOTES_STORMS) || 1500;
await test("random storms: faults, crashes, switches, edits, parallel runners", async () => {
  const outcomes = {};
  for (let seed = 1; seed <= STORMS; seed++) {
    let s = seed * 2654435761 % 4294967296;
    const rnd = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
    const pick = (a) => a[Math.floor(rnd() * a.length)];
    const w = await world({ kind: rnd() < 0.15 ? "new" : "correction" });
    const level = rnd() * 0.5;
    w.srv.fault = () => (rnd() < level ? pick([...SOFT, "crash_before", "crash_after"]) : undefined);
    w.db.crash = () => (rnd() < level / 8 ? pick(["before", "after"]) : undefined);
    w.srv.hook = async () => { for (let i = Math.floor(rnd() * 4); i > 0; i--) await new Promise((r) => setImmediate(r)); };
    if (rnd() < 0.2) w.srv.cancelMode = pick(["refuse", "ignore"]);
    let edited = false;
    for (let i = 0; i < 14; i++) {
      if (rnd() < 0.1) w.db.settings = { ...w.db.settings, writes_enabled: !w.db.settings.writes_enabled };
      if (rnd() < 0.03 && w.src && !w.srv.docs.get(SOURCE).d.is_cancelled) { edited = true; w.srv.docs.get(SOURCE).d.items[0].quantity = 77; }
      // Someone in Rivhit cancels one of the two, also while our own Cancel is still on its way.
      const isOpen = (n) => n && !w.srv.docs.get(n).d.is_cancelled;
      if (rnd() < 0.04 && isOpen(w.c.new_number)) { w.newTouchedByHand = true; w.srv.cancelByHand(w.c.new_number); }
      if (rnd() < 0.03 && w.src && isOpen(SOURCE)) w.srv.cancelByHand(SOURCE);
      if (rnd() < 0.2) w.srv.cancelMode = null;
      if (rnd() < 0.2 && w.c.status === "needs_attention") Object.assign(w.c, { status: w.c.new_number ? "created" : "unknown", attempts: 0 });
      const go = () => w.send().catch((e) => { if (!(e instanceof Crash)) throw e; });
      await Promise.all(rnd() < 0.3 ? [go(), go()] : [go()]);
      checkInvariants(w, `storm ${seed} step ${i}`);
      w.clock.advance(rnd() < 0.5 ? rnd() * 100_000 : rnd() * 12 * MIN);
    }
    // Calm weather: everything ends somewhere final or in front of a person.
    w.srv.fault = null; w.db.crash = null; w.srv.cancelMode = null;
    w.db.settings = { writes_enabled: true, allowed_customer_ids: [CUSTOMER] };
    await w.cron();
    checkInvariants(w, `storm ${seed} end`);
    assert.ok(["done", "failed", "needs_attention"].includes(w.c.status), `storm ${seed}: ${w.c.status}`);
    if (edited && w.c.status === "done") assert.ok(w.srv.docs.get(SOURCE).d.is_cancelled);
    outcomes[w.c.status] = (outcomes[w.c.status] ?? 0) + 1;
    if (w.c.status === "needs_attention") { await wayOut(w); checkInvariants(w, `storm ${seed} way out`); }
  }
  assert.ok(outcomes.done > STORMS / 4 && outcomes.failed > STORMS / 80 && outcomes.needs_attention > STORMS / 80, JSON.stringify(outcomes));
});

// ===========================================================================
// runDue, resolve, audit, list, details
// ===========================================================================
await test("runDue: one bad correction does not stop the next; respects the deadline", async () => {
  const w = await world();
  const other = { ...clone(w.c), id: "other", base_snapshot: "garbage", lines: 5 };
  w.db.rows.set("other", other);
  const order = await E.runDue({ ...w.deps(), db: { ...w.db, due: async () => ["other", w.id] } }, { deadline: w.clock.now() + 110_000 });
  assert.equal(order.results.length, 2);
  assert.equal(w.c.status, "done");
  assert.deepEqual(await E.runDue({ ...w.deps(), db: { ...w.db, due: async () => ["a", "b"] } }, { deadline: w.clock.now() + 1000 }), { results: [], left: 2 });
});

/** Leaves a correction where a person must decide. */
async function stuck(how) {
  const w = await world({ kind: how.kind });
  w.srv.fault = how.fault ? (m) => how.fault[m] : null;
  w.srv.corrupt = how.corrupt ?? null;
  w.srv.cancelMode = how.cancel ?? null;
  if (how.lost) w.srv.listMode = "empty";
  await w.send();
  await w.cron();
  w.srv.fault = null; w.srv.listMode = null;
  assert.equal(w.c.status, "needs_attention");
  w.ask = (outcome, over = {}) => E.resolveCorrection(w.deps(), { id: w.id, outcome, note: "טופל ידנית", expectedVersion: w.c.version, actor: { id: "u1", name: "מנהלת" }, ...over });
  w.writesBefore = w.srv.calls.filter((m) => ["New", "Cancel", "Check"].includes(m)).length;
  w.noWrites = () => assert.equal(w.srv.calls.filter((m) => ["New", "Cancel", "Check"].includes(m)).length, w.writesBefore, "resolve wrote to Rivhit");
  w.resolvedByHand = true;
  w.newTouchedByHand = true;
  return w;
}

await test("resolve keep_new: only after the source was cancelled by hand", async () => {
  const w = await stuck({ corrupt: badPrice });
  let r = await w.ask("keep_new");
  assert.equal(r.error, "QUOTE_RESOLVE_MISMATCH");
  assert.deepEqual([r.source, r.new], [{ number: SOURCE, live: true }, { number: 7742, live: true }]);
  assert.equal(r.message, `יש לבטל ברווחית את הצעה ${SOURCE} ואז לסמן שטופל`);
  assert.deepEqual([w.c.status, w.c.claim_token], ["needs_attention", null]);
  w.srv.cancelByHand(SOURCE);
  r = await w.ask("keep_new");
  assert.deepEqual([r.ok, r.status, w.c.status, w.c.resolve_note], [true, "done", "done", "טופל ידנית"]);
  assert.equal(w.c.expected.lines[0].price_nis, 1, "expected is what is really there");
  assert.ok(w.db.events.some((e) => e.kind === "resolved" && e.detail.by === "u1"));
  w.noWrites();
  checkInvariants(w, "keep_new");
  await E.audit(w.deps(), { deadline: Infinity });
  assert.deepEqual(w.db.alerts, []);
});

await test("resolve keep_old and none", async () => {
  let w = await stuck({ corrupt: badPrice });
  let r = await w.ask("keep_old");
  assert.equal(r.message, "יש לבטל ברווחית את הצעה 7742 ואז לסמן שטופל");
  w.srv.cancelByHand(7742);
  r = await w.ask("keep_new");
  assert.equal(r.error, "QUOTE_RESOLVE_MISMATCH");
  r = await w.ask("keep_old");
  assert.deepEqual([r.ok, w.c.status], [true, "cancelled"]);
  w.noWrites();
  checkInvariants(w, "keep_old");

  w = await stuck({ corrupt: badPrice }); // both cancelled: only "none" is true
  w.srv.cancelByHand(7742);
  w.srv.cancelByHand(SOURCE);
  assert.equal((await w.ask("keep_old")).error, "QUOTE_RESOLVE_MISMATCH");
  assert.equal((await w.ask("keep_new")).error, "QUOTE_RESOLVE_MISMATCH");
  assert.deepEqual([(await w.ask("none")).ok, w.c.status], [true, "cancelled"]);

  w = await stuck({ fault: { New: "timeout_before" } }); // no document: only 10 minutes after the LAST send
  r = await w.ask("keep_old");
  assert.deepEqual([r.error, r.new], ["QUOTE_RESOLVE_MISMATCH", null]);
  assert.match(r.message, /10 דקות/);
  w.clock.advance(11 * MIN);
  assert.equal((await w.ask("keep_new")).error, "QUOTE_RESOLVE_MISMATCH");
  assert.equal((await w.ask("keep_old")).ok, true);
  checkInvariants(w, "keep_old, no document");

  w = await stuck({ kind: "new", corrupt: badPrice });
  assert.equal((await w.ask("keep_old")).error, "QUOTE_BAD_INPUT:outcome");
  assert.equal((await w.ask("none")).error, "QUOTE_RESOLVE_MISMATCH");
  w.srv.cancelByHand(7742);
  assert.equal((await w.ask("none")).ok, true);
  w.noWrites();
  w = await stuck({ kind: "new", corrupt: badPrice });
  assert.equal((await w.ask("keep_new")).status, "done");
});

await test("the new quote cancelled by hand in Rivhit: its reversal is never taken for it (L2)", async () => {
  for (const kind of ["correction", "new"]) for (const known of [true, false]) for (const by of ["resolve", "cron"]) {
    const w = known ? await stuck({ kind, corrupt: badPrice }) : await stuck({ kind, fault: { New: "timeout_after" }, lost: true });
    assert.equal(w.c.new_number, known ? 7742 : null);
    w.srv.corrupt = null;
    w.srv.cancelByHand(7742);
    assert.deepEqual([w.srv.docs.get(7743).d.order, w.srv.docs.get(7743).d.is_cancelled], [w.c.order_marker, false]);
    if (by === "cron") { // someone taps "try again"
      Object.assign(w.c, { status: known ? "created" : "unknown", attempts: 0 });
      w.clock.advance(2 * MIN);
      await w.send();
      assert.deepEqual([w.c.status, w.c.last_error, w.c.new_number], ["needs_attention", "COMPARE_DIFF", 7742], `${kind} ${known}`);
    }
    if (kind === "correction") assert.equal((await w.ask("none")).message, `יש לבטל ברווחית את הצעה ${SOURCE} ואז לסמן שטופל`);
    assert.match((await w.ask("keep_new")).message, /7742 מבוטלת/);
    const r = await w.ask(kind === "new" ? "none" : "keep_old");
    assert.deepEqual([r.ok, w.c.status, w.c.new_number], [true, "cancelled", 7742]);
    if (kind === "correction") assert.equal(w.srv.docs.get(SOURCE).d.is_cancelled, false);
    checkInvariants(w, `${kind} cancelled by hand, ${known} ${by}`);
  }
});

await test("resolve while our own Cancel may still land: wait, then say what is true (L3)", async () => {
  const w = await world();
  w.srv.lateMs = 110_000;
  w.srv.fault = (m) => (m === "Cancel" ? "late" : undefined);
  await w.send();
  assert.equal(w.c.status, "created");
  // Two open quotes on the screen: someone cancels the new one, a moment before our Cancel of the old one lands.
  w.srv.cancelByHand(7742);
  w.newTouchedByHand = true;
  const ask = (outcome) => E.resolveCorrection(w.deps(), { id: w.id, outcome, note: "x", expectedVersion: w.c.version, actor: { id: "u", name: null } });
  for (const outcome of ["keep_old", "keep_new", "none"]) {
    const r = await ask(outcome);
    assert.deepEqual([r.error, r.source.live], ["QUOTE_RESOLVE_MISMATCH", true], outcome);
    assert.match(r.message, /לחכות 2 דקות/);
  }
  w.clock.advance(2 * MIN);
  for (const outcome of ["keep_old", "keep_new"]) assert.match((await ask(outcome)).message, /שתי ההצעות מבוטלות/);
  assert.deepEqual([(await ask("none")).ok, w.c.status], [true, "cancelled"]);
  w.resolvedByHand = true;
  assert.equal(w.srv.reversalsOf(SOURCE), 1);
  checkInvariants(w, "both cancelled");
});

await test("resolve tells a person to cancel one of the quotes: the cron does not cancel the other one meanwhile", async () => {
  for (const [outcome, by] of [["keep_old", 7742], ["keep_new", SOURCE]]) {
    const w = await world();
    w.srv.cancelMode = "ignore";
    await w.send();
    assert.equal(w.c.status, "created");
    w.srv.cancelMode = null;
    w.clock.advance(3 * MIN);
    const ask = (o) => E.resolveCorrection(w.deps(), { id: w.id, outcome: o, note: "x", expectedVersion: w.c.version, actor: { id: "u", name: null } });
    const r = await ask(outcome);
    assert.equal(r.message, `יש לבטל ברווחית את הצעה ${by} ואז לסמן שטופל. עד אז המערכת לא ממשיכה לבד`);
    assert.equal(w.c.status, "needs_attention");
    const sent = w.cancelsSent.length;
    for (let i = 0; i < 5; i++) { w.clock.advance(2 * MIN); await E.runDue(w.deps(), { deadline: w.clock.now() + 110_000 }); }
    assert.equal(w.cancelsSent.length, sent, "the cron went on");
    w.srv.cancelByHand(by);
    w.newTouchedByHand = w.resolvedByHand = true;
    assert.equal((await ask(outcome)).ok, true);
    assert.equal([...w.srv.docs.values()].filter((x) => !x.d.is_cancelled && !x.d.is_closed).length, 1, "one open quote is left");
    checkInvariants(w, `paused for ${outcome}`);
  }
});

await test("resolve: the new quote was already replaced by a later one, so the old one cannot stay", async () => {
  const w = await stuck({ corrupt: badPrice });
  const n = 9100;
  w.srv.docs.set(n, { d: details(n, smallItems(), { order: "KT-LATERONE" }), created: w.clock.now() });
  w.srv.cancelByHand(7742);
  w.db.replaced.set(7742, n);
  const r = await w.ask("keep_old");
  assert.equal(r.error, "QUOTE_RESOLVE_MISMATCH");
  assert.match(r.message, /7742 כבר הוחלפה בהצעה 9100.*לבטל ברווחית את הצעה 7741/);
  w.srv.fault = (m, _, b) => (m === "Details" && b.document_number === n ? "http429" : undefined);
  assert.equal((await w.ask("keep_old")).error, "QUOTE_RIVHIT_ERROR");
  w.srv.fault = null;
  w.srv.cancelByHand(SOURCE);
  assert.equal((await w.ask("none")).ok, true);
  // The later one is cancelled as well: then the old one may stay.
  const v = await stuck({ corrupt: badPrice });
  v.srv.docs.set(n, { d: details(n, smallItems(), { is_cancelled: true, is_closed: true }), created: v.clock.now() });
  v.srv.cancelByHand(7742);
  v.db.replaced.set(7742, n);
  assert.equal((await v.ask("keep_old")).ok, true);
});

await test("resolve finds a lost number first, and handles several documents", async () => {
  let w = await stuck({ fault: { New: "timeout_after" }, lost: true });
  assert.equal(w.c.new_number, null);
  let r = await w.ask("keep_old");
  assert.deepEqual([r.error, r.new, w.c.new_number, w.c.status], ["QUOTE_RESOLVE_MISMATCH", { number: 7742, live: true }, 7742, "needs_attention"]);
  w = await stuck({ fault: { New: "timeout_after" }, lost: true });
  w.srv.docs.set(9001, { d: details(9001, smallItems(), { order: w.c.order_marker }), created: w.clock.now() });
  r = await w.ask("keep_new");
  assert.match(r.message, /7742, 9001/);
  assert.equal(w.c.new_number, null);
  w.srv.cancelByHand(7742);
  w.srv.cancelByHand(SOURCE);
  r = await w.ask("keep_new");
  assert.deepEqual([r.ok, r.new_number], [true, 9001]);
  w.noWrites();
});

await test("resolve: bad input, conflicts, errors and running sends", async () => {
  const w = await stuck({ corrupt: badPrice });
  assert.equal((await w.ask("keep_new", { note: "  " })).error, "QUOTE_BAD_INPUT:note");
  assert.equal((await w.ask("other")).error, "QUOTE_BAD_INPUT:outcome");
  assert.equal((await w.ask("keep_new", { id: "nope" })).error, "QUOTE_NOT_FOUND");
  assert.equal((await w.ask("keep_new", { expectedVersion: 1 })).error, `QUOTE_CONFLICT:${w.c.version}`);
  w.srv.fault = () => "http429";
  assert.equal((await w.ask("keep_new")).error, "QUOTE_RIVHIT_ERROR");
  assert.equal(w.c.claim_token, null);
  w.srv.fault = null;
  Object.assign(w.c, { claim_token: "x", claimed_at: new Date(w.clock.now()).toISOString() });
  assert.equal((await w.ask("keep_new")).error, "QUOTE_SENDING");
  Object.assign(w.c, { claim_token: null, status: "sending" });
  assert.equal((await w.ask("keep_new")).error, "QUOTE_SENDING");
  w.c.status = "done";
  assert.equal((await w.ask("keep_new")).error, "QUOTE_BAD_STATUS:done");
  w.noWrites();
});

await test("audit: quiet when all is well, one alert per real problem", async () => {
  const mk = async (touch) => {
    const w = await world();
    await w.send();
    touch?.(w);
    const r = await E.audit(w.deps(), { deadline: w.clock.now() + 110_000 });
    return { w, r, kinds: w.db.alerts.map((a) => `${a.kind}:${a.n}`) };
  };
  const ok = await mk();
  assert.deepEqual([ok.kinds, ok.r, ok.w.db.audited], [[], { checked: 1, alerts: 0, unread: 0, left: 0 }, [ok.w.id]]);
  assert.deepEqual((await mk((w) => { w.srv.docs.get(7742).d.items[0].quantity = 1; })).kinds, ["changed_in_rivhit:7742"]);
  assert.deepEqual((await mk((w) => { w.srv.cancelByHand(7742); })).kinds, ["changed_in_rivhit:7742"]);
  assert.deepEqual((await mk((w) => { w.srv.docs.get(SOURCE).d.is_cancelled = false; })).kinds, [`source_not_cancelled:${SOURCE}`]);
  assert.deepEqual((await mk((w) => { w.srv.docs.delete(7742); })).kinds, ["missing:7742"]);
  assert.deepEqual((await mk((w) => { w.srv.cancelByHand(7742); w.db.replaced.set(7742, 7743); })).kinds, []);
  const down = await mk((w) => { w.srv.fault = () => "network_before"; });
  assert.deepEqual([down.kinds, down.r.unread, down.w.db.audited], [[], 1, []]);
  const token = await mk((w) => { w.srv.fault = () => "refuse"; }); // a bad token must not read as "missing"
  assert.deepEqual([token.kinds, token.w.db.audited], [[], []]);
  const w = await world();
  await w.send();
  assert.equal((await E.audit(w.deps(), { deadline: 0 })).left, 1);
});

await test("list windows and sync", async () => {
  const now = new Date("2026-12-22T10:00:00Z");
  assert.deepEqual(E.listWindows(now, false), [{ fromDate: "08/12/2026", toDate: "23/12/2026" }]);
  const full = E.listWindows(now, true);
  assert.equal(full.length, 24);
  assert.deepEqual([full[0], full[1], full[23]], [{ fromDate: "01/01/2025", toDate: "31/01/2025" }, { fromDate: "01/02/2025", toDate: "28/02/2025" }, { fromDate: "01/12/2026", toDate: "31/12/2026" }]);
  assert.equal(E.listWindows(new Date("2026-12-31T10:00:00Z"), true).length, 25);
  const w = await world();
  assert.deepEqual(await E.syncList(w.deps(), { full: true }), { ok: true, windows: 24, failed: 0, rows: 1 });
  assert.equal(w.db.lists.flat()[0].document_number, SOURCE);
  let n = 0;
  w.srv.fault = () => (n++ === 0 ? "http429" : undefined);
  assert.deepEqual(await E.syncList(w.deps(), { full: true }), { ok: false, windows: 24, failed: 1, rows: 1 });
});

await test("fetchDetails: cached, not found, and errors apart", async () => {
  const w = await world();
  const r = await E.fetchDetails(w.deps(), SOURCE);
  assert.equal(r.ok, true);
  assert.equal(w.db.cache.get(SOURCE), r.hash);
  assert.equal((await E.fetchDetails(w.deps(), 5)).error, "QUOTE_NOT_FOUND");
  const reversal = await E.fetchDetails(w.deps(), w.srv.cancelByHand(SOURCE)); // found by number, never correctable
  assert.deepEqual([reversal.ok, E.preflight(reversal.details).ok], [true, false]);
  w.srv.fault = () => "refuse";
  assert.equal((await E.fetchDetails(w.deps(), 5)).error, "QUOTE_RIVHIT_ERROR");
  w.srv.fault = () => "timeout_before";
  assert.equal((await E.fetchDetails(w.deps(), SOURCE)).error, "QUOTE_RIVHIT_ERROR");
});

assert.equal(realFetchCalls, 0, "something touched the real network");
console.log(`quotesEngine: ${passed} tests, ${scenarios} scenario checks passed`);
