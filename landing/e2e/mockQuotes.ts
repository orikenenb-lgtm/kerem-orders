import type { BrowserContext, Route } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { bootstrapAnswer, KNOWN_REFS, mockSupabase, newShop, PROFILE, projectRef, SESSION, USER } from "./mockSupabase";

// Offline stand-in for the price-quote backend (docs/quotes/CONTRACT.md).
//
//  * The database is a line-by-line port of supabase/2026-12-quotes.sql: same
//    checks in the same order, same codes, versions, events and permissions.
//  * The edge function is the REAL one: supabase/functions/quotes/*.ts is
//    transpiled and runs here against that database and a fake Rivhit, so a
//    change in the engine shows up in these specs without touching the mock.
//
// State lives in this Node process: a spec can read it, change it "behind the
// user's back" (another worker, someone in Rivhit) and move the server's clock.
// Nothing reaches a real Supabase or Rivhit. The fake Rivhit does what the real
// one did on 2026-12-23 (CONTRACT.md, L1-L3).

type J = Record<string, unknown>;

// ----------------------------------------------------------------- people ---

export type Who = "owner" | "manager" | "approver" | "worker" | "worker2" | "counter" | "customer";
type Person = { id: string; full_name: string; role: string; staff: string | null; email: string };
const person = (n: number, full_name: string, role: string, staff: string | null, email: string): Person =>
  ({ id: `00000000-0000-4000-8000-00000000000${n}`, full_name, role, staff, email });
export const PEOPLE: Record<Who, Person> = {
  owner: person(1, "אבי הבעלים", "manager", "owner", "owner@test.invalid"),
  manager: person(2, "מיכל המנהלת", "manager", "manager", "manager@test.invalid"),
  approver: person(3, "רונית כהן", "customer", null, "approver@test.invalid"),
  worker: person(4, "דנה לוי", "customer", null, "worker@test.invalid"),
  worker2: person(5, "משה פרץ", "customer", null, "worker2@test.invalid"),
  /** Counts stock, and has no access to quotes. */
  counter: person(6, "יוסי הסופר", "customer", "count_only", "counter@test.invalid"),
  customer: person(7, "לקוח רגיל", "customer", null, "customer@test.invalid"),
};
const byId = (id: string | null) => Object.values(PEOPLE).find((p) => p.id === id);

// ------------------------------------------------------------------- rows ---

export type Item = {
  line: number; item_id: number; catalog_number: string; description: string; quantity: number; bruto_price_nis: number; price_nis: number;
  discount: number; total_line: number; storage_id: number; mtc_code: number; price_mtc: number; is_closed: boolean;
};
export type Details = {
  items: Item[]; document_number: string; customer_id: number; customer_name: string; agent_id: number; sort_code: number;
  comments: string; order: string; document_total: number; is_cancelled: boolean; is_closed: boolean; document_date: string;
  discount_percent: number; [k: string]: unknown;
};
export type QuoteDbRow = {
  number: number; customer_id: number | null; customer_name: string | null; phone: string | null; doc_date: string | null; doc_time: string | null;
  amount: number | null; agent_id: number | null; sort_code: number | null; comments: string | null; order_ref: string | null;
  is_closed: boolean; is_cancelled: boolean; list_synced_at: string | null; details: Details | null; details_hash: string | null;
  details_at: string | null; line_count: number | null; pick_status: string; note: string | null;
  lock_user: string | null; lock_name: string | null; lock_until: string | null; replaced_by: number | null; replaces: number | null; version: number;
};
export type MarkRow = {
  quote_number: number; line: number; item_id: number; state: string; picked_qty: number; note: string | null;
  marked_by: string | null; marked_name: string | null; marked_at: string; version: number;
};
export type StoredLine = {
  src_line: number | null; item_id: number; quantity: number; price_nis: number | null;
  price_source: string; description: string; catalog_number: string;
};
export type CorrectionRow = {
  id: string; kind: "correction" | "new"; source_number: number | null; customer_id: number; customer_name: string | null;
  base_hash: string | null; base_snapshot: Details | null; lines: StoredLine[]; total_nis: number; comments: string | null;
  reason: string | null; reject_reason: string | null; resolve_note: string | null; status: string; request_ref: string | null;
  order_marker: string | null; new_payload: J | null; new_started_at: string | null; new_number: number | null; cancel_ref: string | null;
  cancel_started_at: string | null; claim_token: string | null; claimed_at: string | null; attempts: number; last_error: string | null;
  expected: J | null; new_snapshot: Details | null; audited_at: string | null; created_by: string; created_name: string | null;
  created_at: string; updated_at: string; submitted_at: string | null; approved_by: string | null; approved_name: string | null;
  approved_at: string | null; finished_at: string | null; version: number;
};
type EventRow = { id: number; at: string; actor: string | null; actor_name: string; quote_number: number | null; correction_id: string | null; kind: string; detail: J };
type AlertRow = {
  id: number; at: string; quote_number: number | null; correction_id: string | null; kind: string; message: string; detail: J;
  resolved_at: string | null; resolved_by: string | null; resolve_note: string | null;
};
export type ProductRow = {
  id: string; rivhit_id: number; name: string; sku: string; barcode: string; price: number | null; stock_quantity: number;
  picture_link: string; rotation_override: number | null; is_active: boolean;
};
type CustomerRow = {
  rivhit_id: number; name: string; city: string; phone: string; discount_percent: number; price_list_id: number | null;
  agent_id: number; is_active: boolean;
};
type SettingsRow = {
  id: 1; writes_enabled: boolean; approval_required: boolean; allowed_customer_ids: number[] | null;
  updated_at: string; updated_by: string | null;
};

// --------------------------------------------------------------- fixtures ---

export const TEST_CUSTOMER = 367;
const product = (rivhit_id: number, name: string, sku: string, barcode: string, price: number | null, is_active = true): ProductRow => ({
  id: `product-${rivhit_id}`, rivhit_id, name, sku, barcode, price, stock_quantity: 40,
  picture_link: `https://api.rivhit.co.il/pic/q${rivhit_id}`, rotation_override: null, is_active,
});
/** The first five are in quote 7741. */
export const PRODUCTS: readonly ProductRow[] = [
  product(101, "רובוט מכונית צהוב בקופסה 72 יח", "6928810168960", "", 12.9),
  // Stored as EAN-13 with a leading zero; many scanners send the 12 digits without it.
  product(102, "בובת פרוזן מדברת 1/12 קרטון", "D-102", "0012345678905", 9),
  product(103, "מכונית שלט מרוצים", "6900260202012", "", 38),
  product(104, "כדור גומי סטיץ' איכותי", "6943484452030", "", 6),
  product(105, "סביבון לחצן אורות וצלילים", "6024070687866", "", 12),
  product(201, "לגו לוחמים ענק 1/4 קרטון", "6929420705910", "", 60),
  product(202, "ווקי טוקי לוחמים חדש", "6987544151517", "", 30),
  product(203, "בובת ספוג ישנה", "7290000099999", "", 15, false),
  product(204, "צעצוע חדש בלי מחיר", "7290000088888", "", null),
];
const BIG_PRODUCTS: readonly ProductRow[] = Array.from({ length: 163 }, (_, i) =>
  product(1001 + i, `משחק הרכבה מעץ לילדים דגם ${i + 1} בקופסה 1/12 קרטון`, `729000${String(1000001 + i)}`, "", 12.5));
const CUSTOMERS: readonly CustomerRow[] = [
  { rivhit_id: 367, name: "לקוח בדיקה בע״מ", city: "חולון", phone: "054-1234567", discount_percent: 5, price_list_id: 2, agent_id: 12, is_active: true },
  { rivhit_id: 400, name: "צעצועי הצפון", city: "חיפה", phone: "04-8111111", discount_percent: 0, price_list_id: null, agent_id: 3, is_active: true },
  { rivhit_id: 401, name: "חנות סגורה", city: "חיפה", phone: "04-8222222", discount_percent: 0, price_list_id: null, agent_id: 3, is_active: false },
];

/** Rivhit's customer cards: it joins the two parts, and fills a part that a new document leaves out. */
const CARDS: Record<number, { last_name: string; first_name: string; phone: string }> = {
  367: { last_name: "לקוח בדיקה", first_name: "בע״מ", phone: "054-1234567" }, 400: { last_name: "צעצועי", first_name: "הצפון", phone: "04-8111111" },
};

const clone = <T>(x: T): T => (x === undefined ? x : JSON.parse(JSON.stringify(x)) as T);
/** Hundredths, half away from zero, from the decimal text (as Postgres numeric does it). */
function cents(n: number): number {
  const s = String(Math.abs(n));
  const c = s.includes("e") ? Math.round(Math.abs(n) * 100) : Math.round(Number(`${s}e2`));
  return n < 0 ? -c : c;
}
const round2 = (n: number) => cents(n) / 100;
const isTwoDecimals = (n: number) => /^-?\d+(\.\d{1,2})?$/.test(String(n));
/** round(quantity * price, 2) of numeric: exact, half away from zero. */
function timesPrice(quantity: number, price: number): number {
  const p = BigInt(cents(quantity)) * BigInt(cents(price));
  const neg = p < BigInt(0);
  const r = Number(((neg ? -p : p) + BigInt(50)) / BigInt(100)) / 100;
  return neg ? -r : r;
}
export function item(line: number, item_id: number, description: string, quantity: number, price: number, bruto = price, catalog = ""): Item {
  return {
    line, item_id, catalog_number: catalog, description, quantity, bruto_price_nis: bruto, price_nis: price,
    discount: bruto ? round2((1 - price / bruto) * 100) : 0, total_line: timesPrice(quantity, price), storage_id: 1, mtc_code: 0, price_mtc: 0, is_closed: false,
  };
}
const totalOf = (items: readonly Item[]) => items.reduce((t, i) => t + cents(i.total_line), 0) / 100;
function document(number: number, items: Item[], more: Partial<Details> = {}): Details {
  return {
    items, document_number: `06/${String(number).padStart(6, "0")}`, document_type: "הצעת מחיר", customer_id: TEST_CUSTOMER, customer_name: "לקוח בדיקה בע״מ",
    customer_address: "רחוב סודי 1", customer_city: "חולון", customer_phone: "054-1234567", customer_id_number: "512345678", agent_id: 12, sort_code: 993,
    comments: "להוציא עד יום חמישי\r\nלהתקשר לפני", order: "", reference: 0, document_date: "20/12/2026", document_due_date: "20/12/2026", documnet_time: "10:15:00",
    document_total: totalOf(items), total_without_vat: 0, total_vat: 0, discount_amount: 0, discount_percent: 0, price_include_vat: true, currency_id: 1,
    vat_percent: 18, project_id: 0, language: "he", is_cancelled: false, is_closed: false, ...more,
  };
}
/** Six lines: one unit, many units, a free-text line, one item twice, a fraction. */
const smallItems = (): Item[] => [
  item(1, 101, PRODUCTS[0].name, 24, 12.5, 15, "6928810168960"),
  item(2, 0, "*** מבצע חורף ***", 1, 0),
  item(3, 102, PRODUCTS[1].name, 3, 9, 9, "D-102"),
  item(4, 103, PRODUCTS[2].name, 1, 38, 38, "6900260202012"),
  item(5, 104, PRODUCTS[3].name, 12, 6, 6, "6943484452030"),
  item(6, 104, PRODUCTS[3].name, 6, 5.5, 5, "6943484452030"),
];
/** The size of the largest real quote. */
const bigItems = (): Item[] => BIG_PRODUCTS.map((p, i) =>
  i === 4 ? item(5, 0, "לתאם הגעה עם המחסן", 1, 0) : item(i + 1, p.rivhit_id, p.name, i % 3 === 0 ? 1 : 24, 12.5, 12.5, p.sku));

// ----------------------------------------------------------------- Rivhit ---

export type RivhitMethod = "Document.New:check" | "Document.New" | "Document.Cancel" | "Document.Details" | "Document.List";
/** lost_after: it was done, but the answer never came. late: no answer, and it is done 100 seconds after it was sent. ignore: "OK", and nothing was done. */
export type Fault = "refuse" | "lost_before" | "lost_after" | "late" | "ignore";
export type FakeRivhit = {
  docs: Map<number, Details>; refs: Set<string>; next: number; calls: { method: RivhitMethod; body: J }[];
  faults: Partial<Record<RivhitMethod, Fault>>;
  /** Rivhit answers nothing at all. */
  down: boolean;
  /** Changes a new document as it is stored, as a price rule in Rivhit would. */
  corrupt: ((d: Details) => void) | null;
  /** Milliseconds per call. */
  delay: number;
  /** Requests with the fault `late` that are still on their way. */
  inFlight: { at: number; run: () => void }[];
};

const ddmmyyyy = (at: number) => new Date(at).toLocaleDateString("en-GB", { timeZone: "Asia/Jerusalem" });
const dayOf = (s: string) => s.split("/").reverse().join("-");

/**
 * What Rivhit does when a quote is cancelled: one more document with the next number, the same customer, order and lines, and negative
 * prices. It is closed and not cancelled. Nothing stops a second cancel of the same quote: that makes one more.
 */
function reverse(s: QuotesState, number: number, comments: string): number {
  const d = s.rivhit.docs.get(number)!;
  const n = s.rivhit.next++;
  const minus = (v: number) => (v ? -v : 0);
  s.rivhit.docs.set(n, {
    ...clone(d), document_number: `06/${String(n).padStart(6, "0")}`, document_date: ddmmyyyy(s.now()), document_total: minus(d.document_total), comments, is_closed: true, is_cancelled: false,
    items: d.items.map((i) => ({ ...i, price_nis: minus(i.price_nis), bruto_price_nis: minus(i.bruto_price_nis), total_line: minus(i.total_line) })),
  });
  Object.assign(d, { is_cancelled: true, is_closed: true });
  return n;
}
/** What was on its way and has arrived by now. */
function land(s: QuotesState): void {
  const due = s.rivhit.inFlight.filter((x) => x.at <= s.now());
  s.rivhit.inFlight = s.rivhit.inFlight.filter((x) => !due.includes(x));
  for (const x of due) x.run();
}

function rivhitFetch(s: QuotesState): typeof fetch {
  const r = s.rivhit;
  return (async (url: string, init: { body: string }) => {
    const b = JSON.parse(init.body) as J;
    const method = (url.split("/").pop() + (b.check_only ? ":check" : "")) as RivhitMethod;
    land(s);
    r.calls.push({ method, body: b });
    if (r.delay) await new Promise((ok) => setTimeout(ok, r.delay));
    const answer = (error_code: number, data: unknown, client_message = "") => ({ status: 200, text: async () => JSON.stringify({ error_code, client_message, data }) });
    const fault = r.faults[method];
    if (r.down || fault === "lost_before") throw new TypeError("fetch failed");
    if (fault === "refuse") return answer(-50, null, "הפריט חסום למכירה");
    const run = () => {
      if (method === "Document.New:check") return answer(0, {});
      if (method === "Document.New") {
        const ref = String(b.request_reference);
        if (r.refs.has(ref)) return answer(-107, null, "הבקשה כבר בוצעה");
        r.refs.add(ref);
        const number = r.next++;
        const items = (b.items as Item[]).map((i, n) => item(n + 1, i.item_id, i.description, i.quantity, i.price_nis, i.bruto_price_nis, i.catalog_number));
        const card = CARDS[Number(b.customer_id)];
        const d = document(number, items, {
          customer_id: Number(b.customer_id), customer_name: `${b.last_name || card.last_name} ${b.first_name || card.first_name}`, customer_phone: card.phone, agent_id: Number(b.agent_id), sort_code: Number(b.sort_code),
          comments: String(b.comments), order: String(b.order), document_date: ddmmyyyy(s.now()),
        });
        r.corrupt?.(d);
        r.docs.set(number, d);
        return answer(0, { document_type: 6, document_number: number });
      }
      if (method === "Document.List") {
        const rows = [...r.docs].filter(([n, d]) => {
          const day = dayOf(d.document_date);
          return day >= dayOf(String(b.from_date)) && day <= dayOf(String(b.to_date))
            && (!b.from_customer_id || d.customer_id === b.from_customer_id) && (!b.from_document_number || n === b.from_document_number);
        });
        return answer(0, { document_list: rows.map(([n, d]) => listRow(n, d)) });
      }
      const d = r.docs.get(Number(b.document_number));
      if (!d) return answer(-30, null, "המסמך לא קיים");
      if (method === "Document.Details") return answer(0, d);
      const n = fault === "ignore" ? null : reverse(s, Number(b.document_number), `ביטול הצעת מחיר מספר ${b.document_number}\n${b.comments}`);
      return answer(0, { status: 1, cancel_document_type: 6, cancel_document_number: n });
    };
    if (fault === "late") { r.inFlight.push({ at: s.now() + 100_000, run }); throw new TypeError("fetch failed"); }
    const res = run();
    if (fault === "lost_after") throw new TypeError("socket closed");
    return res;
  }) as unknown as typeof fetch;
}
const listRow = (n: number, d: Details): J => ({
  document_type: 6, document_number: n, document_date: d.document_date, document_time: d.documnet_time, amount: d.document_total, customer_id: d.customer_id,
  agent_id: d.agent_id, is_cancelled: d.is_cancelled, is_closed: d.is_closed, customer_name: d.customer_name, order: d.order, sort_code: d.sort_code,
  phone: d.customer_phone, comments: d.comments,
});

// ------------------------------------------------------------------ state ---

export class QuotesState {
  settings: SettingsRow = { id: 1, writes_enabled: false, approval_required: true, allowed_customer_ids: [TEST_CUSTOMER], updated_at: new Date().toISOString(), updated_by: null };
  access = new Map<string, "worker" | "approver">([[PEOPLE.approver.id, "approver"], [PEOPLE.worker.id, "worker"], [PEOPLE.worker2.id, "worker"]]);
  /** Staff levels (staff_access). */
  staff = new Map<string, string | null>(Object.values(PEOPLE).map((p) => [p.id, p.staff]));
  quotes = new Map<number, QuoteDbRow>();
  marks: MarkRow[] = [];
  corrections: CorrectionRow[] = [];
  events: EventRow[] = [];
  alerts: AlertRow[] = [];
  products: ProductRow[] = clone([...PRODUCTS, ...BIG_PRODUCTS]);
  customers: CustomerRow[] = clone([...CUSTOMERS]);
  liveCalls = new Map<string, number>();
  rivhit: FakeRivhit = { docs: new Map(), refs: new Set(), next: 7750, calls: [], faults: {}, down: false, corrupt: null, delay: 0, inFlight: [] };
  /** env QUOTES_RIVHIT_WRITES */
  env = "";
  /** Every call from every browser, in order. */
  calls: { who: Who; name: string; args: J }[] = [];
  /** Sees every database call with its answer: to replay a run on a real Postgres. */
  trace: ((e: { uid: string | null; service: boolean; name: string; args: J; data?: unknown; error?: string }) => void) | null = null;
  private skew = 0;
  private seq = 0;
  private edge = loadEdge(this);

  constructor() {
    this.addQuote(7741, document(7741, smallItems()));
    this.addQuote(7740, document(7740, bigItems(), { document_date: "19/12/2026", comments: "" }));
    this.addQuote(7739, document(7739, [item(1, 105, PRODUCTS[4].name, 10, 12)], { customer_id: 400, customer_name: "צעצועי הצפון", customer_phone: "04-8111111", document_date: "18/12/2026", comments: "משלוח דחוף" }));
    // Written before 2025: Rivhit has it, the list does not.
    this.rivhit.docs.set(3999, document(3999, [item(1, 105, PRODUCTS[4].name, 5, 11)], { document_date: "02/03/2024" }));
  }

  now = (): number => Date.now() + this.skew;
  iso = (plusMs = 0): string => new Date(this.now() + plusMs).toISOString();
  /** Move the server's clock: locks, claims and the "fresh copy" rule expire. */
  advance(ms: number): void { this.skew += ms; }
  nextId(): number { return ++this.seq; }

  /** A quote that is in Rivhit and in our list. Its lines are not loaded yet. */
  addQuote(number: number, d: Details): void {
    this.rivhit.docs.set(number, d);
    upsertList(this, [listRow(number, d)]);
  }
  /** Someone edits the document in Rivhit itself. */
  editInRivhit(number: number, change: (d: Details) => void): void {
    const d = this.rivhit.docs.get(number)!;
    change(d);
    for (const i of d.items) i.total_line = timesPrice(i.quantity, i.price_nis);
    d.document_total = totalOf(d.items);
    this.forgetCopy(number);
  }
  /** Someone cancels the quote on Rivhit's own screen. Returns the number of the reversal. */
  cancelInRivhit(number: number): number {
    const n = reverse(this, number, `ביטול הצעת מחיר ${String(number).padStart(6, "0")}; `);
    this.forgetCopy(number);
    return n;
  }
  /** How many times the quote was cancelled in Rivhit. */
  reversalsOf(number: number): number {
    land(this);
    return [...this.rivhit.docs.values()].filter((d) => new RegExp(`^ביטול הצעת מחיר (מספר )?0*${number}\\b`).test(d.comments)).length;
  }
  /** The cached copy is old: the next look goes to Rivhit. */
  forgetCopy(number: number): void {
    const q = this.quotes.get(number);
    if (q?.details_at) q.details_at = new Date(this.now() - 3_600_000).toISOString();
  }
  mark(number: number, line: number): MarkRow | undefined { return this.marks.find((m) => m.quote_number === number && m.line === line); }
  /** The newest correction. */
  last(): CorrectionRow { return this.corrections[this.corrections.length - 1]; }
  countOf(name: string, who?: Who): number { return this.calls.filter((c) => c.name === name && (!who || c.who === who)).length; }

  /** An RPC as that person, without a browser. */
  rpc(who: Who, name: string, args: J = {}): unknown { return callRpc(this, PEOPLE[who].id, name, args); }
  /** The edge function as that person. */
  async callEdge(who: Who, body: J): Promise<{ status: number; body: J }> { return this.edge({ authorization: `Bearer ${PEOPLE[who].id}` }, body); }
  /** What pg_cron does every two minutes. */
  async cron(action: "run_due" | "sync_list" | "audit" = "run_due"): Promise<J> { return (await this.edge({ authorization: "Bearer anon", "x-inventory-cron": CRON_SECRET }, { action })).body; }
}
const CRON_SECRET = "cron-secret-for-the-offline-mock-0123456789";

// --------------------------------------------- the database: small helpers --

/** `raise exception '<code>'` */
export class PgError extends Error {}
const raise = (code: string): never => { throw new PgError(code); };
const FINAL = ["done", "rejected", "cancelled", "failed"];
const isOpen = (c: CorrectionRow) => !FINAL.includes(c.status);
/** _quote_text */
const text = (v: unknown): string => String(v ?? "").replace(/\r\n/g, "\n").trim();
/** _quote_clean_comments: without the invisible marks a phone adds. */
const cleaned = (v: unknown): string => text(String(v ?? "").replace(/\t/g, " ").replace(/[\u2028\u2029]/g, "\n").replace(/[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, ""));
const emoji = (v: unknown): boolean => /[\u20E3\u2300-\u23FF\u2600-\u27BF\u2B00-\u2BFF\uFE00-\uFE0F\u{10000}-\u{10FFFF}]/u.test(String(v ?? ""));
const orNull = (v: string): string | null => v || null;
const isoDate = (s: unknown): string | null => {
  const m = String(s ?? "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : null;
};
const nameOf = (id: string | null) => (id === null ? "מערכת" : byId(id)?.full_name || "צוות");
const linesJson = (d: Details | null) => d && d.items.map((i) => ({
  line: i.line, item_id: i.item_id, catalog_number: i.catalog_number, description: i.description, quantity: i.quantity,
  price_nis: i.price_nis, bruto_price_nis: i.bruto_price_nis, total_line: i.total_line,
}));
function strip(v: unknown, keys: readonly string[]): unknown {
  if (Array.isArray(v)) return v.map((x) => strip(x, keys));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k]) => !keys.includes(k)).map(([k, x]) => [k, strip(x, keys)]));
  return v;
}
const PRIVATE = ["customer_id_number", "customer_address"];
const NOT_IN_EVENTS = [...PRIVATE, "base_snapshot", "new_snapshot", "new_payload", "details", "api_token", "claim_token"];

function log(s: QuotesState, uid: string | null, quote: number | null, correction: string | null, kind: string, detail: J): void {
  const by = String(detail.by ?? detail.triggered_by ?? "");
  const actor = uid ?? (/^[0-9a-f-]{36}$/i.test(by) ? by : null);
  s.events.push({ id: s.nextId(), at: s.iso(), actor, actor_name: nameOf(actor), quote_number: quote, correction_id: correction, kind, detail: clone(strip(detail, NOT_IN_EVENTS)) as J });
}

export function levelOf(s: QuotesState, uid: string | null): string | null {
  const staff = uid && s.staff.get(uid);
  if (staff === "owner") return "owner";
  if (staff === "manager_full" || staff === "manager") return "manager";
  return (uid && s.access.get(uid)) || null;
}
function can(s: QuotesState, uid: string | null, action: unknown): boolean {
  const l = levelOf(s, uid);
  if (l === null) return false;
  if (action === "view" || action === "pick" || action === "correct") return true;
  if (action === "approve" || action === "prices" || action === "stop") return l !== "worker";
  return action === "settings" && l === "owner";
}

/** _quote_match_lines: old line → new line, only when the content appears equally often. */
function matchLines(a: Details | null, b: Details | null): Map<number, number> {
  const group = (d: Details | null) => {
    const m = new Map<string, number[]>();
    for (const i of d?.items ?? []) { const k = JSON.stringify([i.item_id, text(i.description), cents(i.quantity)]); m.set(k, [...(m.get(k) ?? []), i.line]); }
    return m;
  };
  const out = new Map<number, number>();
  const news = group(b);
  for (const [k, olds] of group(a)) { const n = news.get(k); if (n?.length === olds.length) olds.forEach((line, i) => out.set(line, n[i])); }
  return out;
}

// ------------------------------------------------ the database: the answers --

/** _quote_is_reversal; in the database it is a computed column of `quotes`. */
const isReversal = (comments: unknown, closed: boolean) => closed && text(comments).startsWith("ביטול הצעת מחיר ");
const live = (s: QuotesState, until: string | null) => !!until && Date.parse(until) > s.now();
const claimLive = (s: QuotesState, c: CorrectionRow) => !!c.claim_token && !!c.claimed_at && Date.parse(c.claimed_at) > s.now() - 600_000;
/** _quote_made_by: the unfinished correction that made this document. */
function madeBy(s: QuotesState, number: number, order: unknown): CorrectionRow | undefined {
  return s.corrections.filter((c) => (c.new_number === number || (c.order_marker !== null && c.order_marker === text(order)))
    && !["done", "cancelled"].includes(c.status) && c.source_number !== number).sort((x, y) => y.created_at.localeCompare(x.created_at))[0];
}
/** The document an open correction of this quote already made: by its number, or by our marker in the list. */
const madeFrom = (s: QuotesState, q: QuoteDbRow, c: CorrectionRow): number | null => c.new_number ?? [...s.quotes.values()]
  .filter((d) => c.order_marker !== null && d.order_ref === c.order_marker && d.number !== q.number && !isReversal(d.comments, d.is_closed) && !d.is_cancelled).map((d) => d.number).sort((x, y) => x - y)[0] ?? null;
function rowJson(s: QuotesState, q: QuoteDbRow): J {
  const open = s.corrections.find((c) => c.source_number === q.number && isOpen(c));
  const locked = live(s, q.lock_until);
  const maker = madeBy(s, q.number, q.order_ref);
  const source = maker?.source_number == null ? undefined : s.quotes.get(maker.source_number);
  const marks = s.marks.filter((m) => m.quote_number === q.number);
  return {
    number: q.number, customer_id: q.customer_id, customer_name: q.customer_name, phone: q.phone, doc_date: q.doc_date, doc_time: q.doc_time, amount: q.amount,
    is_closed: q.is_closed, is_cancelled: q.is_cancelled, is_reversal: isReversal(q.comments, q.is_closed), line_count: q.line_count, pick_status: q.pick_status, note: q.note,
    lock_name: locked ? q.lock_name : null, lock_until: locked ? q.lock_until : null, replaced_by: q.replaced_by, replaces: q.replaces, version: q.version,
    list_synced_at: q.list_synced_at, details_at: q.details_at,
    open_correction: open ? { id: open.id, status: open.status, created_name: open.created_name, new_number: madeFrom(s, q, open) } : null,
    made_by: maker ? { id: maker.id, status: maker.status, kind: maker.kind, source_number: maker.source_number, source_open: !!source && !source.is_cancelled } : null,
    marked_count: marks.length, missing_count: marks.filter((m) => m.state === "missing").length, partial_count: marks.filter((m) => m.state === "partial").length,
  };
}
const correctionJson = (s: QuotesState) => (c: CorrectionRow): J => ({
  id: c.id, kind: c.kind, source_number: c.source_number, customer_id: c.customer_id, customer_name: c.customer_name, status: c.status, lines: c.lines,
  total_nis: c.total_nis, comments: c.comments, reason: c.reason, reject_reason: c.reject_reason, resolve_note: c.resolve_note, last_error: c.last_error,
  attempts: c.attempts, new_number: c.new_number,
  two_open: c.kind === "correction" && c.new_number !== null && !["done", "cancelled"].includes(c.status) && !s.quotes.get(c.source_number!)?.is_cancelled,
  customer_allowed: s.settings.allowed_customer_ids === null || s.settings.allowed_customer_ids.includes(c.customer_id), created_by: c.created_by,
  created_name: c.created_name, created_at: c.created_at, submitted_at: c.submitted_at, approved_name: c.approved_name, approved_at: c.approved_at,
  finished_at: c.finished_at, version: c.version,
});
const markJson = (m: MarkRow): J => ({ line: m.line, item_id: m.item_id, state: m.state, picked_qty: m.picked_qty, note: m.note, marked_name: m.marked_name, marked_at: m.marked_at, version: m.version });
const alertJson = (a: AlertRow): J => ({ id: a.id, at: a.at, quote_number: a.quote_number, correction_id: a.correction_id, kind: a.kind, message: a.message, detail: a.detail, resolved_at: a.resolved_at, resolve_note: a.resolve_note });
const productJson = (p: ProductRow): J => ({ id: p.id, rivhit_id: p.rivhit_id, name: p.name, sku: p.sku, barcode: p.barcode, price: p.price, stock_quantity: p.stock_quantity, picture_link: p.picture_link, rotation_override: p.rotation_override, is_active: p.is_active });
const productsMap = (s: QuotesState, ids: readonly number[]): J => Object.fromEntries(s.products.filter((p) => ids.includes(p.rivhit_id)).map((p) => [String(p.rivhit_id), productJson(p)]));
function customerJson(s: QuotesState, id: number | null): J | null {
  const k = s.customers.find((c) => c.rivhit_id === id);
  return k ? { discount_percent: k.discount_percent, price_list_id: k.price_list_id } : null;
}
const result = (c: CorrectionRow): J => ({ id: c.id, status: c.status, version: c.version });
const settingsJson = (s: QuotesState): J => ({ writes_enabled: s.settings.writes_enabled, approval_required: s.settings.approval_required, allowed_customer_ids: s.settings.allowed_customer_ids, updated_at: s.settings.updated_at });

// --------------------------------------------- the database: correction lines --

type ClientLine = { src_line: number | null; item_id: number; quantity: number; price_nis: number | null };
const srcFirst = <T extends { src_line: number | null }>(xs: readonly T[]): T[] =>
  xs.map((x, i) => ({ x, i })).sort((a, b) => (a.x.src_line ?? Infinity) - (b.x.src_line ?? Infinity) || a.i - b.i).map((e) => e.x);

function parseLines(raw: unknown): ClientLine[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 300) return raise("QUOTE_BAD_INPUT:lines");
  const isInt = (n: number, max: number) => Number.isInteger(n) && Math.abs(n) <= max;
  return srcFirst(raw.map((x: J): ClientLine => {
    if (!x || typeof x !== "object" || Array.isArray(x)) raise("QUOTE_BAD_INPUT:lines");
    const src = x.src_line ?? null;
    if (src !== null && (typeof src !== "number" || !isInt(src, 1_000_000))) raise("QUOTE_BAD_INPUT:src_line");
    if (typeof x.item_id !== "number" || !isInt(x.item_id, 2_147_483_647) || x.item_id < 0 || (src === null && x.item_id === 0)) raise("QUOTE_BAD_INPUT:item_id");
    if (typeof x.quantity !== "number") raise("QUOTE_BAD_INPUT:quantity");
    const price = x.price_nis ?? null;
    if (price !== null && typeof price !== "number") raise("QUOTE_BAD_INPUT:price");
    return { src_line: src as number | null, item_id: x.item_id as number, quantity: x.quantity as number, price_nis: price as number | null };
  }));
}
function sameLines(request: readonly ClientLine[], stored: readonly StoredLine[]): boolean {
  const b = srcFirst(stored);
  return request.length === b.length && request.every((a, i) => a.src_line === b[i].src_line && a.item_id === b[i].item_id && a.quantity === b[i].quantity
    && (a.price_nis === null ? b[i].price_source !== "manual" : a.price_nis === b[i].price_nis));
}
/** S7: prices and texts are the server's. */
function fillLines(s: QuotesState, lines: readonly ClientLine[], snapshot: Details | null, canPrice: boolean): StoredLine[] {
  const seen = new Set<number>();
  const order = new Map((snapshot?.items ?? []).map((i, n) => [i.line, n]));
  const sorted = lines.map((l, i) => ({ l, i })).sort((a, b) =>
    (a.l.src_line === null ? Infinity : order.get(a.l.src_line) ?? Infinity) - (b.l.src_line === null ? Infinity : order.get(b.l.src_line) ?? Infinity) || a.i - b.i);
  return sorted.map(({ l }): StoredLine => {
    const b = l.src_line === null ? undefined : snapshot?.items.find((i) => i.line === l.src_line);
    const p = l.src_line === null ? s.products.filter((x) => x.rivhit_id === l.item_id).sort((x, y) => Number(y.is_active) - Number(x.is_active))[0] : undefined;
    let server: number | null;
    let source: string;
    if (l.src_line !== null) {
      if (!b || seen.has(l.src_line)) return raise("QUOTE_BAD_INPUT:src_line");
      seen.add(l.src_line);
      if (b.item_id !== l.item_id) raise("QUOTE_BAD_INPUT:item_id");
      server = b.price_nis;
      source = "quote";
    } else {
      if (!p) return raise("QUOTE_BAD_INPUT:item_id");
      server = p.price !== null && round2(p.price) > 0 ? round2(p.price) : null;
      source = server === null ? "missing" : "catalog";
    }
    // A quantity nobody touched stays, also a return line (-2) or 0.
    if (!(b && l.quantity === b.quantity) && (l.item_id === 0 || !(l.quantity > 0) || l.quantity > 1_000_000 || !isTwoDecimals(l.quantity))) raise("QUOTE_BAD_INPUT:quantity");
    let price = server;
    if (l.price_nis !== null && l.price_nis !== server) {
      if (!canPrice) raise(`QUOTE_PRICE_FORBIDDEN:${l.item_id}`);
      if (l.item_id === 0 || l.price_nis < 0 || l.price_nis > 1_000_000 || !isTwoDecimals(l.price_nis) || (l.src_line === null && l.price_nis === 0)) raise("QUOTE_BAD_INPUT:price");
      price = l.price_nis;
      source = "manual";
    }
    return {
      src_line: l.src_line, item_id: l.item_id, quantity: l.quantity, price_nis: price, price_source: source,
      description: b ? b.description : p!.name, catalog_number: b ? b.catalog_number : p!.sku ?? "",
    };
  });
}
function linesTotal(lines: readonly { quantity: number; price_nis: number | null }[]): number {
  const t = lines.reduce((sum, l) => sum + cents(timesPrice(l.quantity, l.price_nis ?? 0)), 0) / 100;
  if (Math.abs(t) > 9_999_999_999.99) raise("QUOTE_BAD_INPUT:total");
  return t;
}
/** null = keep the source's comments; '' = cleared on purpose. */
function ownComments(comments: unknown, snapshot: Details | null): string | null {
  if (comments === null || comments === undefined) return null;
  if (!snapshot) return orNull(cleaned(comments));
  return cleaned(comments) === cleaned(snapshot.comments) ? null : cleaned(comments);
}
function guardComments(comments: string | null, snapshot: Details | null): void {
  if (emoji(comments) && !emoji(snapshot?.comments)) raise("QUOTE_BAD_INPUT:comments_emoji");
}
const noChange = (lines: readonly StoredLine[], comments: string | null, snapshot: Details) => comments === null && lines.length === snapshot.items.length
  && lines.every((l) => { const b = snapshot.items.find((i) => i.line === l.src_line); return !!b && b.quantity === l.quantity && b.price_nis === l.price_nis; });
const baseAsLines = (d: Details | null) => (d?.items ?? []).map((b) => ({ src_line: b.line as number | null, item_id: b.item_id, quantity: b.quantity, price_nis: b.price_nis as number | null }));
function linesDiff(a: readonly ClientLine[], b: readonly ClientLine[]): J[] {
  const keyed = (xs: readonly ClientLine[]) => {
    const n = new Map<number, number>();
    return new Map(xs.map((x) => { if (x.src_line !== null) return [`s${x.src_line}`, x]; const k = (n.get(x.item_id) ?? 0) + 1; n.set(x.item_id, k); return [`a${x.item_id}#${k}`, x]; }));
  };
  const o = keyed(a);
  const w = keyed(b);
  const row = (x: ClientLine | undefined, y: ClientLine | undefined): J => ({
    src_line: (x ?? y)!.src_line, item_id: (x ?? y)!.item_id, quantity_from: x?.quantity ?? null, quantity_to: y?.quantity ?? null,
    price_from: x?.price_nis ?? null, price_to: y?.price_nis ?? null,
  });
  return [
    ...[...o].filter(([k]) => !w.has(k)).sort(([x], [y]) => (x < y ? -1 : 1)).map(([, x]) => row(x, undefined)),
    ...[...w].filter(([k, y]) => { const x = o.get(k); return !x || x.quantity !== y.quantity || x.price_nis !== y.price_nis; }).map(([k, y]) => row(o.get(k), y)),
  ];
}
const itemsKey = (lines: readonly { item_id: number; quantity: number }[]) => lines.map((l) => `${l.item_id}x${l.quantity}`).sort().join(",");

// ---------------------------------------------------- the database: guards ---

const lockRow = (s: QuotesState, n: unknown): QuoteDbRow => s.quotes.get(Number(n)) ?? raise("QUOTE_NOT_FOUND");
function guard(q: QuoteDbRow, closed: boolean): void {
  if (isReversal(q.comments, q.is_closed)) raise("QUOTE_REVERSAL");
  if (q.replaced_by !== null) raise(`QUOTE_REPLACED:${q.replaced_by}`);
  if (q.is_cancelled) raise("QUOTE_CANCELLED");
  if (closed && q.is_closed) raise("QUOTE_CLOSED");
}
/** Work on a quote whose own correction is not finished ends with two live quotes at one customer. */
function guardUnfinished(s: QuotesState, number: number): void {
  const q = s.quotes.get(number);
  const c = q && madeBy(s, number, q.order_ref);
  if (c) raise(`QUOTE_UNFINISHED:${c.source_number ?? ""}`);
}
function guardLock(s: QuotesState, uid: string, q: QuoteDbRow): void { if (live(s, q.lock_until) && q.lock_user !== uid) raise(`QUOTE_LOCKED:${q.lock_name ?? ""}`); }
const lockCorrection = (s: QuotesState, id: unknown): CorrectionRow => s.corrections.find((c) => c.id === id) ?? raise("QUOTE_NOT_FOUND");
function guardOwner(s: QuotesState, uid: string, c: CorrectionRow): void { if (c.created_by !== uid && !can(s, uid, "approve")) raise("QUOTE_NOT_YOURS"); }
function sourceChanged(s: QuotesState, c: CorrectionRow): boolean {
  if (c.kind !== "correction") return false;
  const q = s.quotes.get(c.source_number!);
  return !(q && q.details_hash === c.base_hash && !q.is_cancelled && !q.is_closed && q.replaced_by === null);
}
function guardOneOpen(s: QuotesState, c: CorrectionRow): void {
  const o = s.corrections.find((x) => c.source_number !== null && x.source_number === c.source_number && x.id !== c.id && isOpen(x));
  if (o) raise(`QUOTE_OPEN_CORRECTION:${o.id}`);
}
function guardMissing(lines: readonly StoredLine[]): void {
  const l = lines.find((x) => x.price_source === "missing" || x.price_nis === null);
  if (l) raise(`QUOTE_PRICE_MISSING:${l.item_id}`);
}
/** The CHECK constraints of quote_corrections, on every write. */
function write(s: QuotesState, c: CorrectionRow, patch: Partial<CorrectionRow>, bump = true): CorrectionRow {
  const n = { ...c, ...clone(patch), updated_at: s.iso(), version: c.version + (bump ? 1 : 0) };
  if (["draft", "submitted", "approved", "rejected", "failed"].includes(n.status) && (n.new_started_at !== null || n.new_number !== null)) raise("check: no_document");
  if (["unknown", "created", "needs_attention"].includes(n.status) && n.new_started_at === null) raise("check: started");
  if (["created", "done"].includes(n.status) && n.new_number === null) raise("check: number");
  return Object.assign(c, n);
}
const NO_REFS = { request_ref: null, order_marker: null, new_payload: null, expected: null, cancel_ref: null, cancel_started_at: null, claim_token: null, claimed_at: null } as const;
const NO_APPROVAL = { approved_by: null, approved_name: null, approved_at: null } as const;

// ------------------------------------------------------ the database: RPCs ---

/** [arguments, which of them have a default, permission, body]. */
type Rpc = { args: string[]; optional?: boolean; can?: string; run: (s: QuotesState, uid: string, a: J) => unknown };
const ilike = (v: string | null, q: string) => (v ?? "").toLowerCase().includes(q.toLowerCase());
const digits = (v: string | null) => (v ?? "").replace(/\D/g, "");
const cleanQuery = (v: unknown) => String(v ?? "").replace(/[,()%_\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 64);

const RPCS: Record<string, Rpc> = {
  my_quote_access: {
    args: [], run: (s, uid) => ({
      level: levelOf(s, uid), ...Object.fromEntries(["view", "pick", "correct", "approve", "prices", "stop", "settings"].map((a) => [a, can(s, uid, a)])),
    }),
  },
  quotes_can: { args: ["p_action"], run: (s, uid, a) => can(s, uid, a.p_action) },

  quotes_search: {
    args: ["p_q", "p_from", "p_to", "p_filter", "p_limit", "p_offset"], optional: true, can: "view",
    run: (s, _uid, a) => {
      const filter = String(a.p_filter ?? "open");
      if (!["open", "all", "picking", "picked", "cancelled"].includes(filter)) raise("QUOTE_BAD_INPUT:filter");
      const q = String(a.p_q ?? "").replace(/\s+/g, " ").trim().slice(0, 64);
      const d = digits(q);
      const from = a.p_from as string | null;
      const to = a.p_to as string | null;
      const exact = /^\d{1,9}$/.test(q) ? Number(q) : null;
      const rows = [...s.quotes.values()].filter((x) => !isReversal(x.comments, x.is_closed) && (x.number === exact || ((!from || (x.doc_date ?? "") >= from) && (!to || (x.doc_date !== null && x.doc_date <= to))
        && (filter === "all" || (filter === "cancelled" ? x.is_cancelled : !x.is_cancelled && x.replaced_by === null && (filter === "open" || x.pick_status === filter)))
        && (!q || (exact !== null && String(x.number).startsWith(q)) || ilike(x.customer_name, q) || ilike(x.phone, q) || ilike(x.comments, q)
          || (/^[\d\s()+-]+$/.test(q) && d.length >= 5 && digits(x.phone).includes(d))))));
      rows.sort((x, y) => Number(y.number === exact) - Number(x.number === exact) || (y.doc_date ?? "").localeCompare(x.doc_date ?? "") || y.number - x.number);
      const limit = Math.min(Math.max(Number(a.p_limit ?? 50), 1), 100);
      const offset = Math.max(Number(a.p_offset ?? 0), 0);
      return rows.slice(offset, offset + limit).map((x) => rowJson(s, x));
    },
  },

  quote_get: {
    args: ["p_number"], can: "view",
    run: (s, _uid, a) => {
      const q = lockRow(s, a.p_number);
      const c = s.corrections.find((x) => x.source_number === q.number && isOpen(x));
      const related = s.corrections.filter((x) => x.source_number === q.number || x.new_number === q.number);
      const ids = new Set(related.map((x) => x.id));
      const isMark = (e: EventRow) => e.kind === "line_marked" || e.kind === "line_cleared";
      const newest = s.events.filter((e) => e.quote_number === q.number || (e.correction_id && ids.has(e.correction_id))).sort((x, y) => y.id - x.id);
      const events = [...newest.filter((e) => !isMark(e) && !["locked", "unlocked"].includes(e.kind)).slice(0, 50), ...newest.filter((e) => isMark(e) && e.quote_number === q.number).slice(0, 30)];
      return {
        quote: { ...rowJson(s, q), details_hash: q.details_hash, comments: q.comments, order_ref: q.order_ref, agent_id: q.agent_id },
        lines: linesJson(q.details), details: strip(q.details, PRIVATE),
        marks: s.marks.filter((m) => m.quote_number === q.number).sort((x, y) => x.line - y.line).map(markJson),
        products: productsMap(s, [...(q.details?.items ?? []), ...(c?.lines ?? [])].map((l) => l.item_id)),
        customer: customerJson(s, q.customer_id),
        correction: c ? correctionJson(s)(c) : null,
        corrections_history: related.filter((x) => x.id !== c?.id).sort((x, y) => y.created_at.localeCompare(x.created_at)).slice(0, 20).map(correctionJson(s)),
        alerts: s.alerts.filter((x) => !x.resolved_at && (x.quote_number === q.number || (x.correction_id && ids.has(x.correction_id)))).sort((x, y) => y.id - x.id).map(alertJson),
        events: events.sort((x, y) => y.id - x.id).map((e) => ({ id: e.id, at: e.at, actor_name: e.actor_name, quote_number: e.quote_number, correction_id: e.correction_id, kind: e.kind, detail: e.detail })),
        settings: { writes_enabled: s.settings.writes_enabled, approval_required: s.settings.approval_required },
      };
    },
  },

  quote_correction_get: {
    args: ["p_id"], can: "view",
    run: (s, _uid, a) => {
      const c = lockCorrection(s, a.p_id);
      const twin = c.kind === "new" ? s.corrections.filter((x) => x.kind === "new" && x.id !== c.id && x.customer_id === c.customer_id && !["rejected", "cancelled"].includes(x.status)
        && Date.parse(x.created_at) > s.now() - 86_400_000 && itemsKey(x.lines) === itemsKey(c.lines)).sort((x, y) => y.created_at.localeCompare(x.created_at))[0] : undefined;
      return {
        correction: correctionJson(s)(c), base_hash: c.base_hash, base_lines: linesJson(c.base_snapshot) ?? [], source_changed: sourceChanged(s, c),
        products: productsMap(s, [...(c.base_snapshot?.items ?? []), ...c.lines].map((l) => l.item_id)), customer: customerJson(s, c.customer_id), duplicate_of: twin?.id ?? null,
      };
    },
  },

  quotes_pending: {
    args: [], can: "view",
    run: (s) => ({
      corrections: s.corrections.filter((c) => ["submitted", "approved", "sending", "unknown", "created", "needs_attention", "failed"].includes(c.status))
        .sort((x, y) => (x.submitted_at ?? x.created_at).localeCompare(y.submitted_at ?? y.created_at) || x.id.localeCompare(y.id)).map(correctionJson(s)),
      alerts: s.alerts.filter((x) => !x.resolved_at).sort((x, y) => y.id - x.id).map(alertJson),
    }),
  },

  quotes_mine: {
    args: ["p_limit"], optional: true, can: "correct",
    run: (s, uid, a) => s.corrections.filter((c) => c.created_by === uid && Date.parse(c.updated_at) > s.now() - 30 * 86_400_000)
      .sort((x, y) => y.created_at.localeCompare(x.created_at) || x.id.localeCompare(y.id)).slice(0, Math.min(Math.max(Number(a.p_limit ?? 50), 1), 100)).map(correctionJson(s)),
  },

  quotes_customers: {
    args: ["p_q"], can: "correct",
    run: (s, _uid, a) => {
      const q = cleanQuery(a.p_q);
      if (!q) return [];
      const d = digits(q);
      return s.customers.filter((k) => k.is_active && (String(k.rivhit_id) === q || q.split(" ").every((w) => ilike(`${k.name} ${k.city}`, w))
        || (/^[\d\s+-]+$/.test(q) && d.length >= 5 && digits(k.phone).includes(d))))
        .sort((x, y) => Number(String(y.rivhit_id) === q) - Number(String(x.rivhit_id) === q) || x.name.localeCompare(y.name)).slice(0, 20)
        .map((k) => ({ rivhit_id: k.rivhit_id, name: k.name, city: k.city, phone: k.phone, discount_percent: k.discount_percent, price_list_id: k.price_list_id }));
    },
  },

  quotes_products: {
    args: ["p_q"], can: "correct",
    run: (s, _uid, a) => {
      const q = cleanQuery(a.p_q);
      if (!q) return [];
      const codes = [q, ...(/^\d{12}$/.test(q) ? [`0${q}`] : /^0\d{12}$/.test(q) ? [q.slice(1)] : [])];
      const exact = (p: ProductRow) => codes.includes(p.sku) || codes.includes(p.barcode);
      return s.products.filter((p) => exact(p) || ilike(p.sku, q) || ilike(p.barcode, q) || q.split(" ").every((w) => ilike(p.name, w)))
        .sort((x, y) => Number(exact(y)) - Number(exact(x)) || Number(y.is_active) - Number(x.is_active) || x.name.localeCompare(y.name)).slice(0, 20).map(productJson);
    },
  },

  quote_mark_line: {
    args: ["p_number", "p_line", "p_item_id", "p_line_quantity", "p_state", "p_picked_qty", "p_note", "p_expected_version"], can: "pick",
    run: (s, uid, a) => {
      const state = a.p_state as string | null;
      const note = orNull(text(a.p_note));
      if (a.p_line === null) raise("QUOTE_BAD_INPUT:line");
      if (!(Number(a.p_item_id) > 0)) raise("QUOTE_BAD_INPUT:item_id");
      if (state !== null && !["picked", "partial", "missing"].includes(state)) raise("QUOTE_BAD_INPUT:state");
      if ((note?.length ?? 0) > 500) raise("QUOTE_BAD_INPUT:note");
      const q = lockRow(s, a.p_number);
      guard(q, false);
      guardUnfinished(s, q.number);
      if (!q.details) return raise("QUOTE_NO_DETAILS");
      // The list saw a change in Rivhit, and the new lines are not here yet.
      if (q.details_at === null) return raise("QUOTE_STALE");
      const l = q.details.items.find((i) => i.line === a.p_line);
      if (!l || l.item_id !== a.p_item_id || l.quantity !== a.p_line_quantity) return raise("QUOTE_LINE_CHANGED");
      const asked = a.p_picked_qty as number | null;
      if (state === "partial" && (asked === null || !(asked > 0 && asked < l.quantity) || !isTwoDecimals(asked))) raise("QUOTE_BAD_INPUT:picked_qty");
      const qty = state === "picked" ? Math.max(l.quantity, 0) : state === "missing" ? 0 : asked ?? 0;
      const m = s.mark(q.number, l.line);
      const answer = (version: number) => ({ version, pick_status: q.pick_status, quote_version: q.version });
      if (!m && state === null) return answer(0);
      if (m && m.item_id === l.item_id && m.state === state && m.picked_qty === qty && m.note === note) return { ...answer(m.version), already: { name: m.marked_name, mine: m.marked_by === uid } };
      const before = m ? { state: m.state, picked_qty: m.picked_qty, note: m.note } : null;
      const was = m?.version ?? 0;
      if (a.p_expected_version !== was) raise(`QUOTE_CONFLICT:${was}`);
      let version = 0;
      if (state === null) s.marks = s.marks.filter((x) => x !== m);
      else {
        // A cleared line goes on counting, so an old phone cannot pass the check.
        version = m ? was + 1 : 1 + Math.max(0, ...s.events.filter((e) => e.quote_number === q.number && ["line_marked", "line_cleared"].includes(e.kind) && e.detail.line === l.line)
          .map((e) => Math.max(Number(e.detail.version), Number(e.detail.version_before))));
        const next: MarkRow = { quote_number: q.number, line: l.line, item_id: l.item_id, state, picked_qty: qty, note, marked_by: uid, marked_name: nameOf(uid), marked_at: s.iso(), version };
        if (m) Object.assign(m, next); else s.marks.push(next);
      }
      log(s, uid, q.number, null, state === null ? "line_cleared" : "line_marked", {
        line: l.line, item_id: l.item_id, from: before, to: state === null ? null : { state, picked_qty: qty, note }, version_before: was, version,
      });
      if (state !== null && q.pick_status === "new") {
        q.pick_status = "picking";
        q.version++;
        log(s, uid, q.number, null, "pick_status", { from: "new", to: "picking" });
      }
      return answer(version);
    },
  },

  quote_set_pick_status: {
    args: ["p_number", "p_status", "p_expected_version"], can: "pick",
    run: (s, uid, a) => {
      const status = String(a.p_status);
      if (!["new", "picking", "picked", "packed", "delivered"].includes(status)) raise("QUOTE_BAD_INPUT:status");
      const q = lockRow(s, a.p_number);
      guard(q, false);
      guardUnfinished(s, q.number);
      if (q.pick_status === status) return { version: q.version };
      if (a.p_expected_version !== q.version) raise(`QUOTE_CONFLICT:${q.version}`);
      log(s, uid, q.number, null, "pick_status", { from: q.pick_status, to: status });
      q.pick_status = status;
      return { version: ++q.version };
    },
  },

  quote_set_note: {
    args: ["p_number", "p_note", "p_expected_version"], can: "pick",
    run: (s, uid, a) => {
      const note = orNull(text(a.p_note));
      if ((note?.length ?? 0) > 10_000) raise("QUOTE_BAD_INPUT:note");
      const q = lockRow(s, a.p_number);
      guard(q, false);
      if (text(q.note) === (note ?? "")) return { version: q.version };
      if (a.p_expected_version !== q.version) raise(`QUOTE_CONFLICT:${q.version}`);
      log(s, uid, q.number, null, "note", { from: q.note, to: note });
      q.note = note;
      return { version: ++q.version };
    },
  },

  quote_lock: {
    args: ["p_number"], can: "correct",
    run: (s, uid, a) => {
      const q = lockRow(s, a.p_number);
      guard(q, false);
      guardUnfinished(s, q.number);
      const held = live(s, q.lock_until);
      if (held && q.lock_user !== uid) return { ok: false, lock_name: q.lock_name, lock_until: q.lock_until };
      Object.assign(q, { lock_user: uid, lock_name: nameOf(uid), lock_until: s.iso(180_000) });
      if (!held) log(s, uid, q.number, null, "locked", {});
      return { ok: true, lock_name: q.lock_name, lock_until: q.lock_until };
    },
  },
  quote_unlock: {
    args: ["p_number"], can: "correct",
    run: (s, uid, a) => {
      const q = lockRow(s, a.p_number);
      const held = live(s, q.lock_until);
      if (q.lock_user !== uid && held && !can(s, uid, "approve")) return { ok: false, lock_name: q.lock_name, lock_until: q.lock_until };
      if (held) log(s, uid, q.number, null, "unlocked", { lock_name: q.lock_name });
      Object.assign(q, { lock_user: null, lock_name: null, lock_until: null });
      return { ok: true, lock_name: null, lock_until: null };
    },
  },

  quote_save_correction: {
    args: ["p_id", "p_kind", "p_source_number", "p_customer_id", "p_lines", "p_comments", "p_reason", "p_base_hash", "p_expected_version"], can: "correct",
    run: (s, uid, a) => {
      const kind = a.p_kind as CorrectionRow["kind"];
      const source = a.p_source_number as number | null;
      const hash = a.p_base_hash as string | null;
      const wanted = a.p_customer_id as number | null;
      const version = a.p_expected_version as number;
      const reason = orNull(text(a.p_reason));
      if (!a.p_id) raise("QUOTE_BAD_INPUT:id");
      if (kind !== "correction" && kind !== "new") raise("QUOTE_BAD_INPUT:kind");
      if (version === null || version < 0) raise("QUOTE_BAD_INPUT:version");
      if ((kind === "correction") !== (source !== null)) raise("QUOTE_BAD_INPUT:source_number");
      if ((kind === "correction") !== (hash !== null)) raise("QUOTE_BAD_INPUT:base_hash");
      if (kind === "new" && wanted === null) raise("QUOTE_BAD_INPUT:customer");
      if (cleaned(a.p_comments).length > 500) raise("QUOTE_BAD_INPUT:comments");
      if ((reason?.length ?? 0) > 500) raise("QUOTE_BAD_INPUT:reason");
      const request = parseLines(a.p_lines);
      const c = s.corrections.find((x) => x.id === a.p_id);
      if (c) {
        guardOwner(s, uid, c);
        if (c.kind !== kind) raise("QUOTE_BAD_INPUT:kind");
        if (c.source_number !== source) raise("QUOTE_BAD_INPUT:source_number");
        if (wanted !== null && c.customer_id !== wanted) raise("QUOTE_BAD_INPUT:customer");
        if (c.status === "sending") raise("QUOTE_SENDING");
        if (version !== c.version) {
          // the answer to this very save was lost: say yes again
          if (sameLines(request, c.lines) && c.comments === ownComments(a.p_comments, c.base_snapshot) && c.reason === reason && c.base_hash === hash) return result(c);
          raise(`QUOTE_CONFLICT:${c.version}`);
        }
        if (c.status !== "draft" && !(c.status === "submitted" && can(s, uid, "approve"))) raise(`QUOTE_BAD_STATUS:${c.status}`);
      } else if (version !== 0) raise("QUOTE_NOT_FOUND");

      let snapshot: Details | null = null;
      let customer: number;
      let name: string;
      if (kind === "correction") {
        const q = lockRow(s, source);
        guard(q, true);
        guardUnfinished(s, q.number);
        if (!q.details || !q.details_hash) return raise("QUOTE_NO_DETAILS");
        guardLock(s, uid, q);
        if (hash !== (c ? c.base_hash : q.details_hash)) raise("QUOTE_SOURCE_CHANGED");
        snapshot = c ? c.base_snapshot! : q.details;
        customer = snapshot.customer_id;
        name = snapshot.customer_name;
        if (wanted !== null && wanted !== customer) raise("QUOTE_BAD_INPUT:customer");
        const open = c ? undefined : s.corrections.find((x) => x.source_number === source && isOpen(x));
        if (open) raise(`QUOTE_OPEN_CORRECTION:${open.id}`);
      } else {
        const k = s.customers.find((x) => x.rivhit_id === wanted && x.is_active);
        if (!k) return raise("QUOTE_BAD_INPUT:customer");
        customer = k.rivhit_id;
        name = k.name;
      }
      const comments = ownComments(a.p_comments, snapshot);
      guardComments(comments, snapshot);
      const lines = fillLines(s, request, snapshot, can(s, uid, "prices"));
      const total = linesTotal(lines);
      if (snapshot && noChange(lines, comments, snapshot)) raise("QUOTE_NO_CHANGE");
      if (c) {
        if (JSON.stringify(c.lines) === JSON.stringify(lines) && c.comments === comments && c.reason === reason) return result(c);
        log(s, uid, source, c.id, "saved", { version: c.version + 1, status: c.status, lines: linesDiff(c.lines, lines), total_from: c.total_nis, total_to: total, comments_from: c.comments, comments_to: comments, reason });
        return result(write(s, c, { lines, total_nis: total, comments, reason, customer_name: name }));
      }
      const n: CorrectionRow = {
        id: String(a.p_id), kind, source_number: source, customer_id: customer, customer_name: name, base_hash: hash, base_snapshot: clone(snapshot), lines, total_nis: total,
        comments, reason, reject_reason: null, resolve_note: null, status: "draft", ...NO_REFS, new_started_at: null, new_number: null, attempts: 0, last_error: null,
        new_snapshot: null, audited_at: null, created_by: uid, created_name: nameOf(uid), created_at: s.iso(), updated_at: s.iso(), submitted_at: null, ...NO_APPROVAL,
        finished_at: null, version: 1,
      };
      s.corrections.push(n);
      log(s, uid, source, n.id, "created", { version: 1, kind, customer_id: customer, lines: linesDiff(baseAsLines(snapshot), lines), total_from: linesTotal(baseAsLines(snapshot)), total_to: total, reason });
      return result(n);
    },
  },

  quote_submit: {
    args: ["p_id", "p_expected_version"], can: "correct",
    run: (s, uid, a) => {
      const c = lockCorrection(s, a.p_id);
      guardOwner(s, uid, c);
      if (c.status === "sending") raise("QUOTE_SENDING");
      if (c.status === "submitted" || (c.status === "approved" && c.approved_by === null)) return result(c);
      if (c.version !== a.p_expected_version) raise(`QUOTE_CONFLICT:${c.version}`);
      if (c.status !== "draft") raise(`QUOTE_BAD_STATUS:${c.status}`);
      if (c.kind === "correction") {
        guard(lockRow(s, c.source_number), true);
        guardUnfinished(s, c.source_number!);
        if (sourceChanged(s, c)) raise("QUOTE_SOURCE_CHANGED");
      }
      const manual = c.lines.find((l) => l.price_source === "manual");
      if (manual && !can(s, uid, "prices")) raise(`QUOTE_PRICE_FORBIDDEN:${manual.item_id}`);
      if (c.lines.some((l) => l.price_source === "catalog" && !s.products.some((p) => p.rivhit_id === l.item_id && p.price !== null && round2(p.price) === l.price_nis))) raise("QUOTE_PRICES_CHANGED");
      // An item without a price always goes to a person.
      const auto = s.settings.approval_required === false && !c.lines.some((l) => l.price_source === "missing" || l.price_nis === null);
      write(s, c, { status: auto ? "approved" : "submitted", submitted_at: s.iso(), reject_reason: null, approved_by: null, approved_name: auto ? "ללא אישור" : null, approved_at: auto ? s.iso() : null });
      log(s, uid, c.source_number, c.id, "submitted", { from: "draft", to: c.status, version: c.version, total: c.total_nis });
      return result(c);
    },
  },

  quote_approve: {
    args: ["p_id", "p_expected_version"], can: "approve",
    run: (s, uid, a) => {
      const c = lockCorrection(s, a.p_id);
      if (c.status === "sending") raise("QUOTE_SENDING");
      if (c.status === "approved") return result(c);
      if (c.version !== a.p_expected_version) raise(`QUOTE_CONFLICT:${c.version}`);
      if (c.status !== "submitted") raise(`QUOTE_BAD_STATUS:${c.status}`);
      if (c.kind === "correction") guardUnfinished(s, c.source_number!);
      if (sourceChanged(s, c)) raise("QUOTE_SOURCE_CHANGED");
      guardMissing(c.lines);
      write(s, c, { status: "approved", approved_by: uid, approved_name: nameOf(uid), approved_at: s.iso(), attempts: 0, last_error: null });
      log(s, uid, c.source_number, c.id, "approved", { from: "submitted", to: "approved", version: c.version, approved_version: a.p_expected_version, total: c.total_nis });
      return result(c);
    },
  },

  quote_reject: {
    args: ["p_id", "p_reason", "p_expected_version"], can: "approve",
    run: (s, uid, a) => {
      const reason = text(a.p_reason);
      if (!reason || reason.length > 500) raise("QUOTE_BAD_INPUT:reason");
      const c = lockCorrection(s, a.p_id);
      if (c.status === "sending") raise("QUOTE_SENDING");
      if (c.status === "rejected" && c.reject_reason === reason) return result(c);
      if (c.version !== a.p_expected_version) raise(`QUOTE_CONFLICT:${c.version}`);
      if (c.status !== "submitted") raise(`QUOTE_BAD_STATUS:${c.status}`);
      write(s, c, { status: "rejected", reject_reason: reason });
      log(s, uid, c.source_number, c.id, "rejected", { from: "submitted", to: "rejected", version: c.version, reason });
      return result(c);
    },
  },

  quote_reopen: {
    args: ["p_id", "p_expected_version"], can: "correct",
    run: (s, uid, a) => {
      const c = lockCorrection(s, a.p_id);
      guardOwner(s, uid, c);
      if (c.status === "sending") raise("QUOTE_SENDING");
      if (c.status === "draft") return result(c);
      // A repeated "withdraw approval" must not fall through to submitted → draft.
      if (c.status === "submitted" && s.events.some((e) => e.correction_id === c.id && e.kind === "approval_withdrawn" && e.actor === uid
        && e.detail.version === c.version && e.detail.expected_version === a.p_expected_version)) return result(c);
      if (c.version !== a.p_expected_version) raise(`QUOTE_CONFLICT:${c.version}`);
      if (!["submitted", "rejected", "failed", "approved"].includes(c.status)) raise(`QUOTE_BAD_STATUS:${c.status}`);
      if (c.status === "approved") {
        if (!can(s, uid, "approve")) raise("QUOTE_FORBIDDEN");
        if (claimLive(s, c)) raise("QUOTE_SENDING");
      }
      if (c.kind === "correction") guardOneOpen(s, c);
      const from = c.status;
      const to = from === "approved" ? "submitted" : "draft";
      write(s, c, { status: to, submitted_at: to === "submitted" ? c.submitted_at : null, ...NO_APPROVAL, last_error: null, attempts: 0, ...NO_REFS });
      log(s, uid, c.source_number, c.id, from === "approved" ? "approval_withdrawn" : "reopened", { from, to, expected_version: a.p_expected_version, version: c.version });
      return result(c);
    },
  },

  quote_rebase: {
    args: ["p_id", "p_lines", "p_base_hash", "p_expected_version", "p_comments"], can: "correct",
    run: (s, uid, a) => {
      if (a.p_base_hash === null) raise("QUOTE_BAD_INPUT:base_hash");
      if (cleaned(a.p_comments).length > 500) raise("QUOTE_BAD_INPUT:comments");
      const request = parseLines(a.p_lines);
      const c = lockCorrection(s, a.p_id);
      guardOwner(s, uid, c);
      if (c.status === "sending") raise("QUOTE_SENDING");
      if (c.kind !== "correction") raise("QUOTE_BAD_INPUT:kind");
      if (c.version !== a.p_expected_version) {
        if (c.status === "draft" && c.base_hash === a.p_base_hash && sameLines(request, c.lines)
          && ((a.p_comments ?? null) === null || c.comments === ownComments(a.p_comments, c.base_snapshot))) return result(c);
        raise(`QUOTE_CONFLICT:${c.version}`);
      }
      if (!["draft", "submitted", "rejected", "failed"].includes(c.status)) raise(`QUOTE_BAD_STATUS:${c.status}`);
      const q = lockRow(s, c.source_number);
      guard(q, true);
      guardUnfinished(s, q.number);
      if (!q.details || !q.details_hash) return raise("QUOTE_NO_DETAILS");
      guardLock(s, uid, q);
      if (q.details_hash !== a.p_base_hash) raise("QUOTE_SOURCE_CHANGED");
      guardOneOpen(s, c);
      if (q.details.customer_id !== c.customer_id) raise("QUOTE_BAD_INPUT:customer");
      const comments = ownComments(a.p_comments ?? c.comments, q.details);
      guardComments(comments, q.details);
      const lines = fillLines(s, request, q.details, can(s, uid, "prices"));
      const total = linesTotal(lines);
      if (noChange(lines, comments, q.details)) raise("QUOTE_NO_CHANGE");
      const detail = {
        from: c.status, to: "draft", base_hash_from: c.base_hash, base_hash_to: a.p_base_hash, total_from: c.total_nis, total_to: total, version: c.version + 1,
        lines: linesDiff(baseAsLines(q.details), lines), comments_from: c.comments, comments_to: comments,
      };
      write(s, c, {
        base_snapshot: q.details, base_hash: q.details_hash, customer_name: q.details.customer_name, lines, total_nis: total, comments, status: "draft",
        submitted_at: null, ...NO_APPROVAL, last_error: null, attempts: 0, ...NO_REFS,
      });
      log(s, uid, c.source_number, c.id, "rebased", detail);
      return result(c);
    },
  },

  quote_cancel_correction: {
    args: ["p_id", "p_expected_version"], can: "correct",
    run: (s, uid, a) => {
      const c = lockCorrection(s, a.p_id);
      guardOwner(s, uid, c);
      if (c.status === "sending") raise("QUOTE_SENDING");
      if (c.status === "cancelled") return result(c);
      if (c.version !== a.p_expected_version) raise(`QUOTE_CONFLICT:${c.version}`);
      if (!["draft", "submitted", "rejected", "failed", "approved"].includes(c.status)) raise(`QUOTE_BAD_STATUS:${c.status}`);
      if (c.status === "approved") {
        if (!can(s, uid, "approve")) raise("QUOTE_FORBIDDEN");
        if (claimLive(s, c)) raise("QUOTE_SENDING");
      }
      const from = c.status;
      write(s, c, { status: "cancelled", finished_at: s.iso(), claim_token: null, claimed_at: null });
      log(s, uid, c.source_number, c.id, "cancelled", { from, to: "cancelled", version: c.version });
      return result(c);
    },
  },

  quote_retry: {
    args: ["p_id", "p_expected_version"], can: "approve",
    run: (s, uid, a) => {
      const c = lockCorrection(s, a.p_id);
      if (c.status === "sending" || claimLive(s, c)) raise("QUOTE_SENDING");
      if (c.version !== a.p_expected_version) raise(`QUOTE_CONFLICT:${c.version}`);
      const from = c.status;
      if (from === "failed") {
        if (c.kind === "correction") guardUnfinished(s, c.source_number!);
        if (sourceChanged(s, c)) raise("QUOTE_SOURCE_CHANGED");
        if (c.kind === "correction") guardOneOpen(s, c);
        guardMissing(c.lines);
        write(s, c, { status: "approved", attempts: 0, last_error: null, ...NO_REFS });
      } else if (from === "needs_attention") {
        write(s, c, { status: c.new_number !== null ? "created" : "unknown", attempts: 0, claim_token: null, claimed_at: null });
      } else raise(`QUOTE_BAD_STATUS:${from}`);
      log(s, uid, c.source_number, c.id, "retried", { from, to: c.status, version: c.version });
      return result(c);
    },
  },

  quote_resolve_alert: {
    args: ["p_id", "p_note"], can: "approve",
    run: (s, uid, a) => {
      const note = orNull(text(a.p_note));
      if ((note?.length ?? 0) > 500) raise("QUOTE_BAD_INPUT:note");
      const x = s.alerts.find((e) => e.id === a.p_id) ?? raise("QUOTE_NOT_FOUND");
      if (!x.resolved_at) {
        Object.assign(x, { resolved_at: s.iso(), resolved_by: uid, resolve_note: note });
        log(s, uid, x.quote_number, x.correction_id, "alert_resolved", { alert_id: x.id, alert_kind: x.kind, note });
      }
      return alertJson(x);
    },
  },

  quotes_stop: {
    args: ["p_reason"], can: "stop",
    run: (s, uid, a) => {
      log(s, uid, null, null, "sending_stopped", { from: s.settings.writes_enabled, to: false, reason: text(a.p_reason).slice(0, 500) });
      Object.assign(s.settings, { writes_enabled: false, updated_at: s.iso(), updated_by: uid });
      return settingsJson(s);
    },
  },

  quotes_set_settings: {
    args: ["p_writes_enabled", "p_approval_required", "p_allowed_customer_ids", "p_allow_all"], optional: true, can: "settings",
    run: (s, uid, a) => {
      const ids = (a.p_allowed_customer_ids ?? null) as (number | null)[] | null;
      if (ids && (a.p_allow_all === true || ids.some((i) => i === null || i <= 0))) raise("QUOTE_BAD_INPUT:allowed_customer_ids");
      const pick = () => ({ writes_enabled: s.settings.writes_enabled, approval_required: s.settings.approval_required, allowed_customer_ids: s.settings.allowed_customer_ids });
      const from = pick();
      const next = {
        writes_enabled: (a.p_writes_enabled ?? from.writes_enabled) as boolean, approval_required: (a.p_approval_required ?? from.approval_required) as boolean,
        allowed_customer_ids: a.p_allow_all === true ? null : ids ? [...new Set(ids as number[])].sort((x, y) => x - y) : from.allowed_customer_ids,
      };
      if (JSON.stringify(from) !== JSON.stringify(next)) {
        Object.assign(s.settings, next, { updated_at: s.iso(), updated_by: uid });
        log(s, uid, null, null, "settings_changed", { from, to: pick() });
      }
      return settingsJson(s);
    },
  },
  quotes_set_access: {
    args: ["p_user_id", "p_level"], can: "settings",
    run: (s, uid, a) => {
      const id = String(a.p_user_id);
      const level = String(a.p_level);
      if (!["worker", "approver", "none"].includes(level)) raise("QUOTE_BAD_INPUT:level");
      if (!byId(id)) raise("QUOTE_NOT_FOUND");
      const old = s.access.get(id) ?? "none";
      if (old === level) return level;
      if (level === "none") s.access.delete(id); else s.access.set(id, level as "worker" | "approver");
      log(s, uid, null, null, "access_changed", { user_id: id, from: old, to: level });
      return level;
    },
  },
  quotes_access_list: { args: [], can: "settings", run: (s) => [...s.access].map(([user_id, level]) => ({ user_id, level, name: byId(user_id)!.full_name })) },
  team_list: {
    args: [],
    run: (s, uid) => {
      if (s.staff.get(uid) !== "owner") raise("לבעלים בלבד");
      return Object.values(PEOPLE).map((p) => ({ user_id: p.id, full_name: p.full_name, business_name: "", email: p.email, role: p.role, level: s.staff.get(p.id) ?? null }))
        .sort((x, y) => Number(x.level === null) - Number(y.level === null) || x.full_name.localeCompare(y.full_name));
    },
  },
  /** supabase/2026-11-staff-access.sql, with the two triggers of the quotes on top of it. */
  set_staff_level: {
    args: ["p_user_id", "p_level"],
    run: (s, uid, a) => {
      if (s.staff.get(uid) !== "owner") raise("לבעלים בלבד");
      const id = String(a.p_user_id);
      const was = s.staff.get(id) ?? null;
      const now = a.p_level === "none" ? null : String(a.p_level);
      const boss = (l: string | null) => l === "owner" || l === "manager_full" || l === "manager";
      s.staff.set(id, now);
      const old = s.access.get(id);
      if (old && ((was !== null && now === null) || (boss(was) && !boss(now)))) {
        s.access.delete(id);
        log(s, uid, null, null, "access_changed", { user_id: id, from: old, to: "none", because: "staff_level" });
      }
      return now;
    },
  },
};

function callRpc(s: QuotesState, uid: string | null, name: string, args: J): unknown {
  return traced(s, uid, false, name, args, () => runRpc(s, uid, name, args));
}
function traced(s: QuotesState, uid: string | null, service: boolean, name: string, args: J, run: () => unknown): unknown {
  if (!s.trace) return run();
  const e = { uid, service, name, args: clone(args) };
  try {
    const data = run();
    s.trace({ ...e, data: clone(data) ?? null });
    return data;
  } catch (x) {
    s.trace({ ...e, error: (x as Error).message });
    throw x;
  }
}
function runRpc(s: QuotesState, uid: string | null, name: string, args: J): unknown {
  const f = RPCS[name];
  const keys = Object.keys(args);
  if (!f || keys.some((k) => !f.args.includes(k)) || (!f.optional && f.args.some((k) => !keys.includes(k)))) throw Object.assign(new PgError(`Could not find the function public.${name}(${keys.join(", ")}) in the schema cache`), { code: "PGRST202" });
  if (f.can && !can(s, uid, f.can)) raise("QUOTE_FORBIDDEN");
  // What is answered is a copy: nobody outside holds a live row.
  return clone(f.run(s, uid!, args)) ?? null;
}

// ------------------------------------ the database: the service functions ---

function upsertList(s: QuotesState, rows: readonly J[]): number {
  for (const r of rows) {
    const number = Number(r.document_number);
    const old = s.quotes.get(number);
    const amount = round2(Number(r.amount));
    const list = {
      customer_id: Number(r.customer_id), customer_name: (r.customer_name as string) ?? old?.customer_name ?? null, phone: (r.phone as string) ?? old?.phone ?? null,
      doc_date: isoDate(r.document_date) ?? old?.doc_date ?? null, doc_time: (r.document_time as string) ?? old?.doc_time ?? null, amount, agent_id: Number(r.agent_id),
      sort_code: Number(r.sort_code), comments: (r.comments as string) ?? null, order_ref: (r.order as string) ?? null, is_closed: r.is_closed === true, is_cancelled: r.is_cancelled === true, list_synced_at: s.iso(),
    };
    if (old) Object.assign(old, list, amount !== old.amount || list.customer_id !== old.customer_id || text(list.comments) !== text(old.comments) ? { details_at: null } : {});
    else {
      s.quotes.set(number, {
        number, ...list, details: null, details_hash: null, details_at: null, line_count: null, pick_status: "new", note: null, lock_user: null, lock_name: null,
        lock_until: null, replaced_by: null, replaces: null, version: 1,
      });
    }
  }
  // The last safety net: an open document of a correction that was closed without it, or of an earlier try that Rivhit refused.
  for (const r of rows) {
    const q = s.quotes.get(Number(r.document_number))!;
    if (isReversal(q.comments, q.is_closed) || q.is_cancelled) continue;
    const marker = text(q.order_ref);
    for (const c of s.corrections) {
      const closed = c.order_marker !== null && c.order_marker === marker && Date.parse(c.updated_at) < s.now() - 600_000
        && (["cancelled", "failed"].includes(c.status) || (c.status === "done" && c.new_number !== q.number));
      const earlier = c.order_marker !== marker && s.events.some((e) => e.kind === "new_started" && e.correction_id === c.id && e.detail.order_marker === marker);
      if (!closed && !earlier) continue;
      const from = earlier ? `ניסיון קודם לשלוח את ${c.source_number === null ? "ההצעה החדשה" : `התיקון של הצעה ${c.source_number}`}, אחרי שרווחית ענתה שלא יצרה אותה`
        : `תיקון${c.source_number === null ? "" : ` של הצעה ${c.source_number}`} שכבר נסגר בלי הצעה כזאת`;
      raiseAlert(s, c.id, q.number, "orphan", `נמצאה ברווחית הצעה פתוחה ${q.number}, מ${from}. ייתכן שללקוח יש שתי הצעות. בדקו ברווחית ובטלו את המיותרת.`, { hash: `orphan:${q.number}` });
    }
  }
  return rows.length;
}

function storeDetails(s: QuotesState, number: number, details: Details, hash: string): { dropped_marks: J[] } {
  if (!s.quotes.has(number)) {
    s.quotes.set(number, {
      number, customer_id: null, customer_name: null, phone: null, doc_date: null, doc_time: null, amount: null, agent_id: null, sort_code: null, comments: null, order_ref: null,
      is_closed: false, is_cancelled: false, list_synced_at: null, details: null, details_hash: null, details_at: null, line_count: null, pick_status: "new", note: null,
      lock_user: null, lock_name: null, lock_until: null, replaced_by: null, replaces: null, version: 1,
    });
  }
  const q = s.quotes.get(number)!;
  const map = matchLines(q.details, details);
  const mine = s.marks.filter((m) => m.quote_number === number).sort((a, b) => a.line - b.line);
  const dropped = mine.filter((m) => !map.has(m.line)).map((m) => ({ ...markJson(m), description: q.details?.items.find((i) => i.line === m.line)?.description ?? null }));
  s.marks = s.marks.filter((m) => m.quote_number !== number || map.has(m.line));
  for (const m of mine) m.line = map.get(m.line) ?? m.line;
  if (dropped.length) log(s, null, number, null, "marks_dropped", { marks: dropped, hash_from: q.details_hash, hash_to: hash });
  Object.assign(q, {
    details: clone(details), details_hash: hash, details_at: s.iso(), line_count: details.items.filter((i) => i.item_id > 0).length, customer_id: details.customer_id,
    customer_name: details.customer_name, phone: (details.customer_phone as string) || q.phone, doc_date: isoDate(details.document_date) ?? q.doc_date, doc_time: (details.documnet_time as string) ?? q.doc_time,
    amount: round2(details.document_total), agent_id: details.agent_id, sort_code: details.sort_code, comments: details.comments, order_ref: details.order,
    is_closed: details.is_closed === true, is_cancelled: details.is_cancelled === true,
  });
  return { dropped_marks: dropped };
}

const PATCHABLE = ["status", "request_ref", "order_marker", "new_payload", "expected", "new_started_at", "new_number", "cancel_ref", "cancel_started_at", "attempts",
  "last_error", "new_snapshot", "resolve_note", "finished_at", "claim_token"];
function engineUpdate(s: QuotesState, id: string, token: string | null, patch: J, event: string | null, detail: J | null): boolean {
  const c = s.corrections.find((x) => x.id === id);
  if (token === null && Object.keys(patch).join() === "audited_at") {
    if (c?.status !== "done") return false;
    c.audited_at = patch.audited_at as string;
    return true;
  }
  const bad = Object.keys(patch).find((k) => !PATCHABLE.includes(k));
  if (bad) raise(`QUOTE_BAD_INPUT:patch.${bad}`);
  if (patch.claim_token) raise("QUOTE_BAD_INPUT:patch.claim_token");
  if (!c || token === null || c.claim_token !== token || !["sending", "unknown", "created", "needs_attention"].includes(c.status)) return false;
  const n = { ...c, ...patch } as CorrectionRow;
  if (!["sending", "approved", "unknown", "created", "needs_attention", "failed", "cancelled"].includes(n.status) || (n.status === "cancelled" && c.status === "sending")) raise("QUOTE_BAD_INPUT:patch.status");
  // S6: the proof of a started New is never dropped or swapped.
  if (c.new_started_at !== null) {
    if (n.new_started_at === null && n.status !== "failed") raise("QUOTE_BAD_INPUT:patch.new_started_at");
    for (const k of ["request_ref", "order_marker", "new_payload"] as const) if (JSON.stringify(n[k]) !== JSON.stringify(c[k])) raise(`QUOTE_BAD_INPUT:patch.${k}`);
  } else if (n.new_started_at !== null && !(n.request_ref && n.order_marker && n.new_payload && n.expected)) raise("QUOTE_BAD_INPUT:patch.new_started_at");
  if (c.new_number !== null && n.new_number !== c.new_number) raise("QUOTE_BAD_INPUT:patch.new_number");
  const was = { status: c.status, new_number: c.new_number };
  const release = "claim_token" in patch;
  write(s, c, {
    ...(patch as Partial<CorrectionRow>), claim_token: release ? null : token, claimed_at: release ? null : s.iso(),
    ...(n.status === "cancelled" && !n.finished_at ? { finished_at: s.iso() } : {}),
  });
  if (event !== null || c.status !== was.status) {
    log(s, null, c.source_number ?? c.new_number, id, event ?? "status_changed", {
      ...(detail ?? {}), ...(c.status !== was.status ? { from: was.status, to: c.status } : {}), ...(c.new_number !== was.new_number ? { new_number: c.new_number } : {}), version: c.version,
    });
  }
  return true;
}

function finish(s: QuotesState, a: J): boolean {
  const c = s.corrections.find((x) => x.id === a.p_id);
  if (!c || !a.p_token || c.claim_token !== a.p_token || !["sending", "unknown", "created", "needs_attention"].includes(c.status)) return false;
  const fresh = a.p_new_details as Details | null;
  const source = a.p_source_details as Details | null;
  if (c.new_number === null) return raise("QUOTE_BAD_INPUT:new_number");
  if (!fresh || fresh.is_cancelled || isReversal(fresh.comments, fresh.is_closed)) return raise("QUOTE_BAD_INPUT:new_details");
  if (c.kind === "correction" && source?.is_cancelled !== true) raise("QUOTE_BAD_INPUT:source_details");
  const number = c.new_number;
  storeDetails(s, number, fresh, String(a.p_new_hash));
  if (c.kind === "correction") {
    storeDetails(s, c.source_number!, source!, String(a.p_source_hash));
    movePicking(s, c, number, fresh, source!);
  }
  log(s, null, c.source_number ?? number, c.id, "done", { from: c.status, to: "done", new_number: number, version: c.version + 1, note: a.p_note, ...(a.p_by ? { triggered_by: a.p_by } : {}) });
  write(s, c, {
    status: "done", new_snapshot: fresh, expected: (a.p_expected as J | null) ?? c.expected, resolve_note: (a.p_note as string | null) || c.resolve_note, last_error: null,
    claim_token: null, claimed_at: null, finished_at: s.iso(),
  });
  return true;
}
function movePicking(s: QuotesState, c: CorrectionRow, number: number, fresh: Details, source: Details): void {
  const q = s.quotes.get(c.source_number!)!;
  const n = s.quotes.get(number)!;
  const toBase = matchLines(source, c.base_snapshot);
  const shelf: string[] = [];
  const dropped: J[] = [];
  const raised = c.lines.some((l, i) => { const b = c.base_snapshot!.items.find((x) => x.line === l.src_line); return !b || (fresh.items[i]?.quantity ?? 0) > b.quantity; });
  for (const m of s.marks.filter((x) => x.quote_number === q.number).sort((x, y) => x.line - y.line)) {
    const base = c.base_snapshot!.items.find((b) => b.line === toBase.get(m.line));
    const description = base?.description ?? source.items.find((i) => i.line === m.line)?.description ?? "";
    const pos = base ? c.lines.findIndex((l) => l.src_line === base.line) : -1;
    if (base && pos < 0) {
      if (m.picked_qty > 0) {
        shelf.push(`להחזיר למדף: ${description} × ${m.picked_qty}`);
        log(s, null, number, c.id, "return_to_shelf", { from_quote: q.number, line: m.line, item_id: m.item_id, description, units: m.picked_qty });
      }
      continue;
    }
    const at = fresh.items[pos];
    if (pos < 0 || at?.item_id !== c.lines[pos].item_id || m.item_id !== at.item_id) { dropped.push({ line: m.line, item_id: m.item_id, state: m.state, picked_qty: m.picked_qty, note: m.note, marked_name: m.marked_name, marked_at: m.marked_at, description }); continue; }
    let state = "missing";
    let units = 0;
    let note = m.note;
    if (m.state !== "missing") {
      const need = Math.max(at.quantity, 0); // a return line has nothing to pick
      units = Math.min(m.picked_qty, need);
      if (m.picked_qty > need) note = [m.note, `להחזיר למדף: ${round2(m.picked_qty - need)}`].filter(Boolean).join(" · ");
      if (m.picked_qty < need && !units) continue;
      state = m.picked_qty >= need ? "picked" : "partial";
    }
    if (!s.mark(number, at.line)) s.marks.push({ ...m, quote_number: number, line: at.line, state, picked_qty: units, note, version: 1 });
  }
  if (dropped.length) log(s, null, number, c.id, "marks_dropped", { from_quote: q.number, marks: dropped });
  const status = n.pick_status !== "new" ? n.pick_status : ["picked", "packed"].includes(q.pick_status) && raised ? "picking" : q.pick_status;
  const note = orNull([q.note, n.note, ...shelf].filter(Boolean).join("\n"));
  if (status !== n.pick_status || note !== n.note) n.version++;
  Object.assign(n, { replaces: q.number, pick_status: status, note });
  Object.assign(q, { replaced_by: number, lock_user: null, lock_name: null, lock_until: null });
}

/** Granted to service_role only: the browser gets "permission denied". */
const SERVICE: Record<string, (s: QuotesState, a: J) => unknown> = {
  _get_rivhit_token: () => "MOCK-TOKEN",
  _get_inventory_cron_secret: () => CRON_SECRET,
  quote_can_for: (s, a) => can(s, a.p_uid as string | null, a.p_action),
  quotes_upsert_list: (s, a) => upsertList(s, a.p_rows as J[]),
  quotes_store_details: (s, a) => storeDetails(s, a.p_number as number, a.p_details as Details, a.p_hash as string),
  quotes_live_slot: (s, a) => {
    const k = `${a.p_uid}:${Math.floor(s.now() / 60_000)}`;
    s.liveCalls.set(k, (s.liveCalls.get(k) ?? 0) + 1);
    return s.liveCalls.get(k)! <= 30;
  },
  quotes_made_by: (s, a) => { const c = madeBy(s, a.p_number as number, a.p_order); return c ? { id: c.id, source_number: c.source_number, status: c.status } : null; },
  quotes_due: (s) => {
    const allowed = s.settings.allowed_customer_ids;
    return s.corrections.filter((c) => !claimLive(s, c) && (c.status === "sending" || (["approved", "unknown", "created"].includes(c.status) && s.settings.writes_enabled && (allowed === null || allowed.includes(c.customer_id)))))
      .sort((x, y) => (x.approved_at ?? x.created_at).localeCompare(y.approved_at ?? y.created_at)).map((c) => c.id);
  },
  quotes_claim: (s, a) => {
    const c = s.corrections.find((x) => x.id === a.p_id);
    const send = a.p_for === "send";
    if (!c || claimLive(s, c) || !(send ? ["approved", "unknown", "created", "sending"] : ["unknown", "created", "needs_attention"]).includes(c.status)) return null;
    const from = c.status;
    write(s, c, { claim_token: a.p_token as string, claimed_at: s.iso(), ...(send ? { status: "sending" } : {}) }, send && from !== "sending");
    if (send) log(s, null, c.source_number ?? c.new_number, c.id, "sending", { from, to: "sending", version: c.version, ...(a.p_by ? { triggered_by: a.p_by } : {}) });
    return c;
  },
  quotes_engine_update: (s, a) => engineUpdate(s, a.p_id as string, a.p_token as string | null, a.p_patch as J, a.p_event as string | null, a.p_detail as J | null),
  quotes_finish_correction: finish,
  quotes_raise_alert: (s, a) => raiseAlert(s, a.p_correction_id as string | null, a.p_quote_number as number, a.p_kind as string, a.p_message as string, a.p_detail as J),
};
export function raiseAlert(s: QuotesState, correction: string | null, number: number, kind: string, message: string, detail: J = {}): number | null {
  const same = s.alerts.filter((x) => x.kind === kind && x.correction_id === correction && (correction !== null || x.quote_number === number));
  if (same.some((x) => x.resolved_at && detail.hash !== undefined && x.detail.hash === detail.hash)) return null;
  const open = same.find((x) => !x.resolved_at);
  if (open) { Object.assign(open, { message, detail: clone(detail) }); return open.id; }
  const x: AlertRow = { id: s.nextId(), at: s.iso(), quote_number: number, correction_id: correction, kind, message, detail: clone(detail), resolved_at: null, resolved_by: null, resolve_note: null };
  s.alerts.push(x);
  log(s, null, number, correction, "alert_raised", { alert_id: x.id, alert_kind: kind });
  return x.id;
}

// ------------------------------------------------ the real edge function ----

type EdgeCall = (headers: Record<string, string>, body: J) => Promise<{ status: number; body: J }>;
type Answer = { data: unknown; error: { message: string; code: string } | null };

/** Only the calls db.ts and index.ts make. */
function fakeClient(s: QuotesState, role: "service_role" | "authenticated", uid: string | null) {
  const tables: Record<string, () => object[]> = {
    quote_settings: () => [s.settings], customers: () => s.customers, quote_corrections: () => s.corrections, quotes: () => [...s.quotes.values()],
  };
  return {
    rpc: async (name: string, args: J = {}): Promise<Answer> => {
      try {
        const f = role === "service_role" ? SERVICE[name] : undefined;
        if (role === "service_role" && !f) throw new PgError(`service_role may not call ${name}`);
        return { data: clone(f ? traced(s, null, true, name, args, () => f(s, clone(args))) : callRpc(s, uid, name, args)) ?? null, error: null };
      } catch (e) {
        if (!(e instanceof PgError)) throw e;
        return { data: null, error: { message: e.message, code: "P0001" } };
      }
    },
    from: (table: string) => {
      let rows = tables[table]() as J[];
      let one = false;
      const keep = (f: (r: J) => boolean) => { rows = rows.filter(f); return q; };
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => keep((r) => r[c] === v),
        gte: (c: string, v: string) => keep((r) => String(r[c] ?? "") >= v),
        in: (c: string, v: unknown[]) => keep((r) => v.includes(r[c])),
        not: (c: string) => keep((r) => r[c] !== null),
        order: (c: string, o?: { ascending?: boolean }) => { rows = [...rows].sort((a, b) => String(a[c] ?? "").localeCompare(String(b[c] ?? "")) * (o?.ascending === false ? -1 : 1)); return q; },
        limit: (n: number) => { rows = rows.slice(0, n); return q; },
        maybeSingle: () => { one = true; return q; },
        then: (ok: (a: Answer) => unknown) => Promise.resolve({ data: clone(one ? rows[0] ?? null : rows), error: null }).then(ok),
      };
      return q;
    },
    auth: { getUser: async (jwt: string) => ({ data: { user: byId(jwt) ? { id: jwt } : null } }) },
  };
}

const FN_DIR = join(__dirname, "..", "..", "supabase", "functions", "quotes");
let compiled: Map<string, string> | null = null;
function sources(): Map<string, string> {
  compiled ??= new Map(["engine", "rivhit", "access", "db", "index"].map((n) => [`./${n}.ts`, ts.transpileModule(readFileSync(join(FN_DIR, `${n}.ts`), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText]));
  return compiled;
}
function loadEdge(s: QuotesState): EdgeCall {
  let handler: ((r: Request) => Promise<Response>) | null = null;
  const loaded = new Map<string, object>();
  const deno = {
    env: { get: (k: string) => ({ SUPABASE_URL: "https://mock", SUPABASE_SERVICE_ROLE_KEY: "SERVICE", SUPABASE_ANON_KEY: "ANON", QUOTES_RIVHIT_WRITES: s.env } as Record<string, string>)[k] },
    serve: (h: typeof handler) => { handler = h; },
  };
  const createClient = (_url: string, key: string, o?: { global?: { headers?: { Authorization?: string } } }) =>
    fakeClient(s, key === "SERVICE" ? "service_role" : "authenticated", o?.global?.headers?.Authorization?.replace("Bearer ", "") ?? null);
  // The space between two Rivhit calls protects a real server. Timeouts stay as they are.
  const timer = (fn: () => void, ms: number) => setTimeout(fn, ms < 1000 ? 0 : ms);
  class ServerDate extends Date {
    constructor(...a: ConstructorParameters<typeof Date> | []) { if (a.length) super(...(a as ConstructorParameters<typeof Date>)); else super(s.now()); }
    static now() { return s.now(); }
  }
  const require = (name: string): object => {
    if (name.startsWith("jsr:")) return { createClient };
    const have = loaded.get(name);
    if (have) return have;
    const exports = {};
    loaded.set(name, exports);
    new Function("exports", "require", "Deno", "fetch", "console", "setTimeout", "Date", sources().get(name)!)(exports, require, deno, rivhitFetch(s), { log: () => undefined }, timer, ServerDate);
    return exports;
  };
  return async (headers, body) => {
    if (!handler) require("./index.ts");
    const res = await handler!(new Request("https://mock/", { method: "POST", headers, body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() as J };
  };
}

// --------------------------------------------------------------- the browser --

/** One phone's connection. */
export type Net = {
  offline: boolean;
  /** Names of calls that reach the server, whose answer is lost (once each). */
  loseAnswer: string[];
  /** A call that fails with this answer until it is removed. */
  fail: Record<string, { status: number; body?: J }>;
  delay: number;
  /** A call whose answer is on its way this long: the server has answered, and what happens there meanwhile is not in it. */
  late: Record<string, Promise<void> | undefined>;
};
export const newNet = (): Net => ({ offline: false, loseAnswer: [], fail: {}, delay: 0, late: {} });
/** The one call for everything about the user (app_bootstrap) is installed. Every suite must pass with it and
 *  without it: E2E_ROCKET=1 runs them with it. */
export const ROCKET = process.env.E2E_ROCKET === "1";

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };

/** Sign this browser in as `who` (null = a guest) and answer everything offline. */
export async function mockQuotes(context: BrowserContext, s: QuotesState, who: Who | null, net: Net = newNet(), rocket = ROCKET): Promise<void> {
  await mockSupabase(context);
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body, headers: CORS });
  if (who) {
    const p = PEOPLE[who];
    const user = { ...USER, id: p.id, email: p.email };
    const session = { ...SESSION, access_token: p.id, user };
    await context.addInitScript(([refs, value]) => {
      for (const ref of refs as string[]) localStorage.setItem(`sb-${ref}-auth-token`, JSON.stringify(value));
    }, [[...new Set([projectRef(), ...KNOWN_REFS])], session] as const);
    await context.route(/\/auth\/v1\//, (r) => json(r, r.request().url().includes("/user") ? user : session));
    await context.route(/\/rest\/v1\/profiles/, (r) => {
      const row = { ...PROFILE, id: p.id, email: p.email, full_name: p.full_name, role: p.role };
      return json(r, r.request().headers().accept?.includes("object") ? row : [row]);
    });
    const l = p.staff;
    const boss = l === "owner" || l === "manager";
    const staff = { level: l, view: !!l, count: !!l, approve: boss, report: boss, manage: boss, cost: l === "owner", owner: l === "owner" };
    await context.route(/\/rest\/v1\/rpc\/my_staff_access$/, (r) => json(r, staff));
    if (rocket) {
      await context.route(/\/rest\/v1\/rpc\/app_bootstrap$/, async (r) => {
        if (net.offline) return r.abort("internetdisconnected");
        const profile = { ...PROFILE, id: p.id, email: p.email, full_name: p.full_name, role: p.role };
        const body = bootstrapAnswer(newShop({ profile, staff, quotes: s.rpc(who, "my_quote_access", {}) }), r.request().postDataJSON()?.p_have, p.id);
        await net.late.app_bootstrap;
        return json(r, body).catch(() => undefined);
      });
    }
  }
  await context.route(/\/rest\/v1\/rpc\/(my_quote|_?quotes?_|team_list|set_staff_level)|\/rest\/v1\/quotes?(_|\?|$)|\/functions\/v1\/quotes/, async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return json(route, {});
    const path = new URL(req.url()).pathname;
    const args = (req.postDataJSON() ?? {}) as J;
    const isEdge = path.includes("/functions/");
    const isTable = !isEdge && !path.includes("/rpc/");
    const name = isEdge ? `edge:${args.action}` : path.split("/").pop()!;
    if (net.offline) return route.abort("internetdisconnected");
    if (who) s.calls.push({ who, name, args: clone(args) });
    if (net.delay) await new Promise((ok) => setTimeout(ok, net.delay));
    // It may have gone offline while the request was on its way.
    if (net.offline) return route.abort("internetdisconnected").catch(() => undefined);
    const f = net.fail[name];
    if (f) return json(route, f.body ?? { message: "" }, f.status);
    const denied = (what: string) => json(route, { code: "42501", message: `permission denied for ${what}`, details: null, hint: null }, 403);
    if (isTable || !who || name in SERVICE) return denied(name);
    // Far from the database every call takes seconds (SUPABASE_REGION in lib/supabaseUrl.ts).
    if (isEdge && new URL(req.url()).searchParams.get("forceFunctionRegion") !== "eu-central-1") return json(route, { error: "INTERNAL", message: "no region" }, 500);
    let answer: { status: number; body: unknown };
    if (isEdge) answer = await s.callEdge(who, args);
    else {
      try { answer = { status: 200, body: s.rpc(who, name, args) }; } catch (e) {
        if (!(e instanceof PgError)) throw e;
        const code = (e as { code?: string }).code ?? "P0001";
        answer = { status: code === "PGRST202" ? 404 : 400, body: { code, message: e.message, details: null, hint: null } };
      }
    }
    await net.late[name];
    const at = net.loseAnswer.indexOf(name);
    if (at >= 0) { net.loseAnswer.splice(at, 1); return route.abort("connectionreset"); }
    // The page may be gone by now (a send takes a while); that is not an error.
    return json(route, answer.body, answer.status).catch(() => undefined);
  });
}
