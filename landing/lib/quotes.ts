// Price quotes for workers (הצעות מחיר): types and PURE helpers for /admin/quotes.
//
// Names, shapes and rules come from docs/quotes/CONTRACT.md. Nothing here
// touches React, the DOM or the network: storage, sending and timers are passed
// in, so tests/quotes.test.mjs runs the real code, slow network included.

import { codeMatchesProduct, isMissingBackend, isNetworkError, normalizeCode } from "./inventory";
import { QUEUE_PREFIX, type DeviceDraft } from "./quotesDevice";

// ---------------------------------------------------------------- shapes ---

export type QuoteAccess = {
  level: "owner" | "manager" | "approver" | "worker" | null;
  view: boolean; pick: boolean; correct: boolean; approve: boolean; prices: boolean; stop: boolean; settings: boolean;
};
export type PickStatus = "new" | "picking" | "picked" | "packed" | "delivered";
export type MarkState = "picked" | "partial" | "missing";
export type CorrectionStatus =
  | "draft" | "submitted" | "rejected" | "approved" | "sending" | "unknown" | "created" | "needs_attention" | "failed" | "done" | "cancelled";
export type QuoteFilter = "open" | "all" | "picking" | "picked" | "cancelled";

export type QuoteRow = {
  number: number; customer_id: number; customer_name: string | null; phone: string | null;
  doc_date: string | null; doc_time: string | null; amount: number | null;
  is_closed: boolean; is_cancelled: boolean;
  /** Not a quote: the document Rivhit makes when a quote is cancelled. Lists never show it. */
  is_reversal: boolean;
  line_count: number | null;
  pick_status: PickStatus; note: string | null; lock_name: string | null; lock_until: string | null;
  replaced_by: number | null; replaces: number | null; version: number;
  list_synced_at: string | null; details_at: string | null;
  /** `new_number` set = this quote and that one are both open. */
  open_correction: { id: string; status: CorrectionStatus; created_name: string | null; new_number: number | null } | null;
  /** The correction that made this quote is not finished: no picking and no correcting here yet.
   *  `source_open` = the quote it replaces is open too. */
  made_by: { id: string; status: CorrectionStatus; kind: "correction" | "new"; source_number: number | null; source_open: boolean } | null;
  marked_count: number; missing_count: number; partial_count: number;
};
export type QuoteLine = {
  line: number; item_id: number; catalog_number: string; description: string;
  quantity: number; price_nis: number; bruto_price_nis: number; total_line: number;
};
export type Mark = {
  line: number; item_id: number; state: MarkState; picked_qty: number; note: string | null;
  marked_name: string | null; marked_at: string | null; version: number;
};
export type ProductInfo = {
  /** products.id. A server of before 25.12.2026 does not send it (supabase/2026-12-finished-products.sql). */
  id?: string;
  rivhit_id: number; name: string; sku: string | null; barcode: string | null; price: number | null;
  stock_quantity: number | null; picture_link: string | null; rotation_override: number | null; is_active: boolean;
};
export type Products = Record<string, ProductInfo>;
export type PriceSource = "quote" | "catalog" | "manual" | "missing";

/** A correction line on this device. `price_nis: null` = "the server's price":
 *  the quote's price for a source line, the catalogue price for an added one. */
export type EditLine = {
  src_line: number | null; item_id: number; quantity: number; price_nis: number | null;
  description: string; catalog_number: string;
};
/** A line as the server keeps it: the price is always filled (null = missing). */
export type StoredLine = EditLine & { price_source: PriceSource };
/** What quote_save_correction / quote_rebase accept. */
export type ClientLine = { src_line: number | null; item_id: number; quantity: number; price_nis: number | null };

export type Correction = {
  id: string; kind: "correction" | "new"; source_number: number | null; customer_id: number; customer_name: string | null;
  status: CorrectionStatus; lines: StoredLine[]; total_nis: number | null; comments: string | null;
  reason: string | null; reject_reason: string | null; resolve_note: string | null; last_error: string | null;
  attempts: number; new_number: number | null; two_open: boolean;
  /** Sending is allowed for this customer (settings). */
  customer_allowed: boolean;
  created_by: string | null; created_name: string | null; created_at: string; submitted_at: string | null;
  approved_name: string | null; approved_at: string | null; finished_at: string | null; version: number;
};
export type QuoteAlert = {
  id: number; at: string; quote_number: number | null; correction_id: string | null; kind: string; message: string;
  detail: Record<string, unknown> | null; resolved_at?: string | null; resolve_note?: string | null;
};
export type QuoteEvent = {
  id: number; at: string; actor?: string | null; actor_name: string | null; quote_number: number | null;
  correction_id: string | null; kind: string; detail: Record<string, unknown> | null;
};
export type CustomerTerms = { discount_percent: number | null; price_list_id: number | null };
export type QuoteGet = {
  quote: QuoteRow & { details_hash: string | null; comments: string | null; order_ref: string | null; agent_id: number | null };
  lines: QuoteLine[] | null;
  details: Record<string, unknown> | null;
  marks: Mark[];
  products: Products;
  customer: CustomerTerms | null;
  correction: Correction | null;
  corrections_history: Correction[];
  alerts: QuoteAlert[];
  events: QuoteEvent[];
  settings: { writes_enabled: boolean; approval_required: boolean };
};
export type CorrectionGet = {
  correction: Correction; base_hash: string | null; base_lines: QuoteLine[] | null; source_changed: boolean;
  products: Products; customer: CustomerTerms | null; duplicate_of: string | null;
};
export type QuoteCustomer = {
  rivhit_id: number; name: string; city: string | null; phone: string | null;
  discount_percent: number | null; price_list_id: number | null;
};
export type QuoteSettings = {
  writes_enabled: boolean; approval_required: boolean; allowed_customer_ids: number[] | null;
};

/** What an RPC that changes a correction returns. */
export type CorrectionAck = { id: string; status: CorrectionStatus; version: number };
export type MarkAck = {
  version: number; pick_status: PickStatus; quote_version: number;
  /** Exactly this mark was there before this call. `mine` = the same account made it. A server of before does not say it. */
  already?: { name: string | null; mine: boolean };
};

export const NO_QUOTE_ACCESS: QuoteAccess = {
  level: null, view: false, pick: false, correct: false, approve: false, prices: false, stop: false, settings: false,
};

/** my_quote_access() → access. Only a real `true` opens an action. */
export function parseQuoteAccess(raw: unknown): QuoteAccess {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const level = ["owner", "manager", "approver", "worker"].includes(String(r.level)) ? (r.level as QuoteAccess["level"]) : null;
  return {
    level, view: r.view === true, pick: r.pick === true, correct: r.correct === true, approve: r.approve === true,
    prices: r.prices === true, stop: r.stop === true, settings: r.settings === true,
  };
}

// ---------------------------------------------------------------- errors ---

export const QUOTE_ERROR_CODES = [
  "QUOTE_FORBIDDEN", "QUOTE_NOT_YOURS", "QUOTE_NOT_FOUND", "QUOTE_BAD_INPUT", "QUOTE_CONFLICT", "QUOTE_BAD_STATUS",
  "QUOTE_SENDING", "QUOTE_LOCKED", "QUOTE_NO_DETAILS", "QUOTE_STALE", "QUOTE_LINE_CHANGED", "QUOTE_REPLACED", "QUOTE_UNFINISHED", "QUOTE_CANCELLED",
  "QUOTE_CLOSED", "QUOTE_REVERSAL", "QUOTE_OPEN_CORRECTION", "QUOTE_SOURCE_CHANGED", "QUOTE_PRICE_FORBIDDEN", "QUOTE_PRICE_MISSING",
  "QUOTE_PRICES_CHANGED", "QUOTE_NO_CHANGE", "QUOTE_RESOLVE_MISMATCH", "QUOTE_TOO_MANY_CALLS", "QUOTE_RIVHIT_ERROR",
] as const;
export type QuoteErrorCode = (typeof QUOTE_ERROR_CODES)[number] | "NETWORK" | "MISSING_BACKEND" | "SERVER" | "OTHER";

export type QuoteError = {
  code: QuoteErrorCode;
  /** What follows the colon: a version, a name, a number, an id… */
  value: string | null;
  /** The raw message; Hebrew when it came from the edge function. */
  message: string;
  /** The same request may succeed later without anyone changing anything. */
  retryable: boolean;
  /** The rest of an edge error body (resolve: `source`, `new`). */
  detail?: Record<string, unknown>;
};
export type QuoteResult<T> = { ok: true; data: T } | { ok: false; err: QuoteError };

type RawError = { message?: string | null; code?: string | null; status?: number | null } | null | undefined;

export const networkError = (): QuoteError => ({ code: "NETWORK", value: null, message: "", retryable: true });

/** A PostgREST error, or an edge body turned into {message: `${error}`}, → QuoteError. */
export function parseQuoteError(err: RawError): QuoteError {
  const message = String(err?.message ?? "");
  const m = message.match(/QUOTE_[A-Z_]+/);
  const known = m && (QUOTE_ERROR_CODES as readonly string[]).includes(m[0]) ? (m[0] as QuoteErrorCode) : null;
  if (m && known) {
    const rest = message.slice((m.index ?? 0) + m[0].length);
    const value = rest.startsWith(":") ? rest.slice(1).split("\n")[0].trim() || null : null;
    return { code: known, value, message, retryable: known === "QUOTE_TOO_MANY_CALLS" || known === "QUOTE_STALE" };
  }
  if (isNetworkError(err)) return { ...networkError(), message };
  if (isMissingBackend(err)) return { code: "MISSING_BACKEND", value: null, message, retryable: false };
  const status = Number(err?.status ?? 0);
  const code = String(err?.code ?? "");
  // An expired sign-in renews itself; a timeout, a lock or a 5xx passes.
  const passing = status >= 500 || [401, 408, 429].includes(status) || /^PGRST(00|30)/.test(code) || /^(40001|40P01|55P03|57014|53300)$/.test(code);
  return { code: passing ? "SERVER" : "OTHER", value: null, message, retryable: passing };
}

const FIELD_HE: Record<string, string> = {
  customer: "הלקוח לא תקין או לא פעיל.", quantity: "כמות לא תקינה: מספר גדול מ-0, עד 2 ספרות אחרי הנקודה.",
  price: "מחיר לא תקין: עד 2 ספרות אחרי הנקודה.", lines: "רשימת הפריטים לא תקינה (1 עד 300 שורות).",
  comments: "ההערות ארוכות מדי (עד 500 תווים).", reason: "צריך לכתוב סיבה.", note: "ההערה לא תקינה או ארוכה מדי.",
  comments_emoji: "אי אפשר להשתמש באימוג׳י בהערות. מחקו אותו ונסו שוב.",
};

/** One short Hebrew sentence for the user. */
export function quoteErrorText(e: QuoteError): string {
  switch (e.code) {
    case "NETWORK": return "אין חיבור לשרת. בדקו את האינטרנט ונסו שוב.";
    case "MISSING_BACKEND": return "הצעות המחיר עדיין לא הופעלו בשרת.";
    case "SERVER": return "השרת לא ענה כמו שצריך. נסו שוב בעוד רגע.";
    case "QUOTE_FORBIDDEN": return "אין לכם הרשאה לפעולה הזאת.";
    case "QUOTE_NOT_YOURS": return "התיקון שייך לעובד אחר. רק הוא או מנהל יכולים לשנות אותו.";
    case "QUOTE_NOT_FOUND": return "לא נמצא.";
    case "QUOTE_BAD_INPUT": return FIELD_HE[e.value ?? ""] ?? "ערך לא תקין.";
    case "QUOTE_CONFLICT": return "מישהו עדכן את זה בינתיים. רעננו ובדקו שוב.";
    case "QUOTE_BAD_STATUS": return e.value ? `אי אפשר לעשות את זה עכשיו. המצב: ${correctionStatusLabel(e.value)}.` : "אי אפשר לעשות את זה במצב הנוכחי.";
    case "QUOTE_SENDING": return "התיקון נשלח עכשיו לרווחית. נסו שוב בעוד רגע.";
    case "QUOTE_LOCKED": return e.value ? `ההצעה בעריכה אצל ${e.value}.` : "ההצעה בעריכה אצל עובד אחר.";
    case "QUOTE_NO_DETAILS": return "פרטי ההצעה עוד לא נטענו מרווחית. רעננו את ההצעה ונסו שוב.";
    case "QUOTE_STALE": return "ההצעה השתנתה ברווחית, והשורות החדשות עוד לא הגיעו.";
    case "QUOTE_LINE_CHANGED": return "השורה השתנתה ברווחית.";
    case "QUOTE_UNFINISHED": return e.value
      ? `ההצעה הזאת נוצרה מתיקון של הצעה ${e.value} שעוד לא הסתיים. עד שהוא יסתיים לא מלקטים ולא מתקנים אותה.`
      : "ההצעה הזאת עוד בבדיקה מול רווחית. עד שהבדיקה תסתיים לא מלקטים ולא מתקנים אותה.";
    case "QUOTE_REPLACED": return e.value ? `ההצעה הוחלפה בהצעה ${e.value}.` : "ההצעה הוחלפה בהצעה אחרת.";
    case "QUOTE_CANCELLED": return "ההצעה בוטלה ברווחית.";
    case "QUOTE_CLOSED": return "ההצעה סגורה ברווחית ואי אפשר לתקן אותה.";
    case "QUOTE_REVERSAL": return "זה מסמך ביטול של רווחית, לא הצעת מחיר. אי אפשר ללקט או לתקן אותו.";
    case "QUOTE_OPEN_CORRECTION": return "כבר יש תיקון פתוח להצעה הזאת.";
    case "QUOTE_SOURCE_CHANGED": return "ההצעה השתנתה ברווחית מאז שפתחתם אותה.";
    case "QUOTE_PRICE_FORBIDDEN": return "אין לכם הרשאה לשנות מחיר.";
    case "QUOTE_PRICE_MISSING": return "לאחד הפריטים שנוספו אין מחיר במחירון. מנהל צריך לקבוע מחיר.";
    case "QUOTE_PRICES_CHANGED": return "מחיר במחירון השתנה מאז השמירה. בדקו שוב לפני השליחה.";
    case "QUOTE_NO_CHANGE": return "לא שיניתם כלום.";
    case "QUOTE_TOO_MANY_CALLS": return "יותר מדי בקשות. חכו דקה ונסו שוב.";
    case "QUOTE_RIVHIT_ERROR": return hebrew(e.message) ?? "רווחית לא ענתה. נסו שוב בעוד רגע.";
    case "QUOTE_RESOLVE_MISMATCH": return hebrew(e.message) ?? "המצב ברווחית לא מתאים לבחירה הזאת.";
    default: return hebrew(e.message) ?? "הפעולה נכשלה. נסו שוב.";
  }
}
/** Only a Hebrew message is fit for the user; the code in front is cut off. */
function hebrew(message: string): string | null {
  if (!/[א-ת]/.test(message)) return null;
  return message.replace(/^[A-Z_]+(:\s*)?/, "").trim() || null;
}

// ---------------------------------------------------------------- labels ---

export const PICK_STATUSES: readonly PickStatus[] = ["new", "picking", "picked", "packed", "delivered"];
export const PICK_LABEL: Record<PickStatus, string> = { new: "חדשה", picking: "בליקוט", picked: "לוקטה", packed: "נארזה", delivered: "נמסרה" };
export const MARK_LABEL: Record<MarkState, string> = { picked: "לוקט", partial: "חלקי", missing: "חסר" };
const CORRECTION_LABEL: Record<CorrectionStatus, string> = {
  draft: "טיוטה", submitted: "ממתין לאישור", rejected: "הוחזר לתיקון", approved: "אושר, ממתין לשליחה", sending: "נשלח עכשיו",
  unknown: "נבדק מול רווחית", created: "ההצעה החדשה נוצרה, הישנה עוד פתוחה", needs_attention: "דורש טיפול", failed: "נכשל, לא נוצר מסמך",
  done: "הושלם", cancelled: "בוטל",
};
export function correctionStatusLabel(s: string | null | undefined): string {
  return CORRECTION_LABEL[s as CorrectionStatus] ?? "לא ידוע";
}
export type Tone = "neutral" | "info" | "ok" | "warn" | "bad";
export function correctionTone(s: CorrectionStatus): Tone {
  if (s === "done") return "ok";
  if (s === "rejected" || s === "unknown") return "warn";
  if (s === "failed" || s === "needs_attention" || s === "created") return "bad";
  if (s === "submitted" || s === "approved" || s === "sending") return "info";
  return "neutral";
}
/** What quotes_pending holds for whoever approves. `urgent` = something went wrong; `pairs` = two quotes of one customer are open. */
export function pendingCount(p: { corrections: readonly Correction[]; alerts: readonly unknown[] } | null): { all: number; urgent: number; pairs: Correction[] } {
  const cs = p?.corrections ?? [];
  const urgent = cs.filter((c) => c.two_open || c.status === "needs_attention" || c.status === "created" || c.status === "failed").length + (p?.alerts.length ?? 0);
  return { all: urgent + cs.filter((c) => c.status === "submitted").length, urgent, pairs: cs.filter((c) => c.two_open) };
}
export const isOpenCorrection = (s: CorrectionStatus): boolean => !["done", "rejected", "cancelled", "failed"].includes(s);

/** Red words for a quote that is one of two open ones, or a copy nobody has
 *  confirmed yet. Null = an ordinary quote. */
export function openPairText(q: Pick<QuoteRow, "number" | "is_cancelled" | "made_by" | "open_correction">): string | null {
  if (q.is_cancelled) return null;
  const m = q.made_by;
  if (m && m.source_number !== null && m.source_open) return `שתי הצעות פתוחות לאותו לקוח: ${m.source_number} ו-${q.number}. לא ללקט ולא לספק את ${q.number} עד שהתיקון יסתיים או שמנהל יטפל.`;
  if (m) return `ההצעה הזאת חדשה${m.source_number === null ? "" : ` (במקום ${m.source_number})`}, והבדיקה שלה מול רווחית עוד לא הסתיימה. עדיין לא ללקט אותה.`;
  if (q.open_correction?.new_number) return `שתי הצעות פתוחות לאותו לקוח: ${q.number} ו-${q.open_correction.new_number}. לא לספק את שתיהן. מנהל צריך לטפל.`;
  return null;
}

/** "שורה אחת" but "3 שורות". */
export const countHe = (n: number, one: string, many: string): string => (n === 1 ? one : `${n} ${many}`);
/** "2 שורות חסרות ושורה אחת חלקית": the hyphen after the ו stands only before a digit ("ו-3 שורות"). */
export const andHe = (parts: readonly (string | false)[]): string => parts.filter(Boolean).join(" ו-").replace(/ ו-(?=[א-ת])/g, " ו");

export const SENDING_OFF_TEXT = "השליחה לרווחית כבויה — תיקונים נשמרים וממתינים";

// ----------------------------------------------------------------- money ---

/** Hundredths as an integer, half away from zero (like Postgres numeric). */
export function toCents(n: number | string | null | undefined): number {
  const x = Number(n ?? 0);
  if (!Number.isFinite(x)) return 0;
  const a = Math.abs(x);
  const s = String(a);
  // "1.005e2" is exact where 1.005 * 100 is 100.49999999999999.
  const c = s.includes("e") ? Math.round(a * 100) : Math.round(Number(`${s}e2`));
  return x < 0 && c !== 0 ? -c : c;
}
export const round2 = (n: number): number => toCents(n) / 100;

/** quantity × price in ₪, in integers, rounded half away from zero. */
export function lineTotal(quantity: number, price: number | null | undefined): number {
  const raw = BigInt(toCents(quantity)) * BigInt(toCents(price)); // up to 10^16: too big for a double
  const neg = raw < BigInt(0);
  const agorot = ((neg ? -raw : raw) + BigInt(50)) / BigInt(100);
  const v = Number(agorot) / 100;
  return neg && v !== 0 ? -v : v;
}
const sum = (xs: readonly number[]): number => xs.reduce((s, x) => s + toCents(x), 0) / 100;

export type ParsedNumber = { ok: true; value: number } | { ok: false; error: string };
function parse2(raw: string): number | null {
  const s = raw.trim();
  if (!/^\d{1,7}([.,]\d{1,2})?$/.test(s)) return null; // "1,000" is refused, never read as 1
  return Number(s.replace(",", "."));
}
/** A quantity: above 0, at most 1,000,000, up to 2 decimals. */
export function parseQuantity(raw: string): ParsedNumber {
  const v = parse2(raw);
  if (v === null || v <= 0 || v > 1_000_000) return { ok: false, error: "כמות: מספר גדול מ-0, עד 2 ספרות אחרי הנקודה." };
  return { ok: true, value: v };
}
/** A price: 0 or more (an added line: above 0), up to 2 decimals. */
export function parseQuotePrice(raw: string, added: boolean): ParsedNumber {
  const v = parse2(raw);
  if (v === null || v > 1_000_000 || (added && v <= 0)) return { ok: false, error: added ? "מחיר: מספר גדול מ-0, עד 2 ספרות אחרי הנקודה." : "מחיר: מספר, עד 2 ספרות אחרי הנקודה." };
  return { ok: true, value: v };
}
export const formatQty = (n: number): string => Number(n).toLocaleString("he-IL", { maximumFractionDigits: 2 });

/** `YYYY-MM-DD` → `DD.MM.YYYY` as formatWhen writes it, without time zones. */
export function formatQuoteDate(d: string | null | undefined): string {
  const m = String(d ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : "";
}

/** The contract's text rule: CRLF = LF, trimmed, null = ''. */
export const normText = (s: string | null | undefined): string => String(s ?? "").replace(/\r\n/g, "\n").trim();

/** Comments as the server keeps them (_quote_clean_comments): without the
 *  invisible marks a phone adds, which Rivhit may not give back. */
export const cleanComments = (s: string | null | undefined): string => normText(String(s ?? "").replace(/\t/g, " ").replace(/[\u2028\u2029]/g, "\n")
  .replace(/[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, ""));
/** _quote_has_emoji: nobody has seen yet whether Rivhit keeps these. */
export const hasEmoji = (s: string | null | undefined): boolean => /[\u20E3\u2300-\u23FF\u2600-\u27BF\u2B00-\u2BFF\uFE00-\uFE0F\u{10000}-\u{10FFFF}]/u.test(String(s ?? ""));

export function newUuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16)); // plain http has no randomUUID
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// ------------------------------------------------------------------ scan ---

export const isItemLine = (l: { item_id: number }): boolean => l.item_id > 0;

/** A whole barcode (EAN-8, UPC-A, EAN-13, GTIN-14): its last digit fits the others. Nearly all of our codes are like that, and one in
 *  ten of the pieces that a pause cuts off. A 0 before 13 digits is no part of a code: somebody typed "20", and scanned. */
export function isWholeBarcode(text: string): boolean {
  if (!/^(\d{8}|\d{12,13}|[1-9]\d{13})$/.test(text)) return false;
  return [...text].reverse().reduce((sum, d, i) => sum + Number(d) * (i % 2 ? 3 : 1), 0) % 10 === 0;
}

/** Every item line the code belongs to, in document order. */
export function matchScan(code: string, lines: readonly QuoteLine[], products: Products): QuoteLine[] {
  const n = normalizeCode(code);
  if (!n.ok) return [];
  return lines.filter((l) => {
    if (!isItemLine(l)) return false;
    const p = products[String(l.item_id)];
    return codeMatchesProduct(n.code, l.catalog_number, null) || (!!p && codeMatchesProduct(n.code, p.sku, p.barcode));
  });
}

// ------------------------------------------------------ correction lines ---

export const baseToEdit = (base: readonly QuoteLine[]): EditLine[] => base.map((l) => ({
  src_line: l.line, item_id: l.item_id, quantity: l.quantity, price_nis: null, description: l.description, catalog_number: l.catalog_number,
}));
/** Server lines → editable lines: only a price a person set stays a number. */
export const storedToEdit = (lines: readonly StoredLine[]): EditLine[] => lines.map((l) => ({
  src_line: l.src_line, item_id: l.item_id, quantity: l.quantity, price_nis: l.price_source === "manual" ? l.price_nis : null,
  description: l.description, catalog_number: l.catalog_number,
}));
/** A product → an added line at the catalogue price. */
export const productToEdit = (p: ProductInfo, quantity: number): EditLine => ({
  src_line: null, item_id: p.rivhit_id, quantity, price_nis: null, description: p.name, catalog_number: p.sku ?? "",
});

/** The price the server uses when the client sends null. Null = missing. */
export function serverPrice(l: { src_line: number | null; item_id: number }, base: readonly QuoteLine[], products: Products): number | null {
  if (l.src_line !== null) return base.find((b) => b.line === l.src_line)?.price_nis ?? null;
  const p = products[String(l.item_id)]?.price;
  return p === null || p === undefined || toCents(p) <= 0 ? null : round2(Number(p));
}

/** What is sent. A price equal to the server's own is sent as null (S7). */
export function toClientLines(lines: readonly EditLine[], base: readonly QuoteLine[], products: Products): ClientLine[] {
  return lines.map((l) => {
    const sp = serverPrice(l, base, products);
    const own = l.price_nis !== null && (sp === null || toCents(l.price_nis) !== toCents(sp));
    return { src_line: l.src_line, item_id: l.item_id, quantity: l.quantity, price_nis: own ? l.price_nis : null };
  });
}

/** Partial lines get the picked quantity, missing ones go; the rest stays. */
export function applyPicking<T extends EditLine>(lines: readonly T[], marks: readonly Pick<Mark, "line" | "item_id" | "state" | "picked_qty">[]): T[] {
  const by = new Map(marks.map((m) => [m.line, m]));
  const out: T[] = [];
  for (const l of lines) {
    const m = l.src_line === null ? undefined : by.get(l.src_line);
    if (!m || m.item_id !== l.item_id || !isItemLine(l)) { out.push(l); continue; }
    if (m.state === "missing") continue;
    out.push(m.state === "partial" && m.picked_qty > 0 ? { ...l, quantity: m.picked_qty } : l);
  }
  return out;
}

export type LineChange = {
  kind: "added" | "removed" | "changed";
  src_line: number | null; item_id: number; description: string; catalog_number: string;
  old_quantity: number | null; new_quantity: number | null;
  old_price: number | null; new_price: number | null;
  old_total: number; new_total: number;
  /** A person set this price (not the quote's and not the catalogue's). */
  manual_price: boolean;
  /** An added product with no usable price: the correction cannot be sent. */
  missing_price: boolean;
};
/** `same_count`: items only. A line of text is not counted here either, like in the list and in the bar. */
export type LinesDiff = { changes: LineChange[]; old_total: number; new_total: number; same_count: number };

/** Only what changed, in document order, added lines last. */
export function diffLines(base: readonly QuoteLine[], lines: readonly (EditLine | StoredLine)[], products: Products = {}): LinesDiff {
  const bySrc = new Map(lines.filter((l) => l.src_line !== null).map((l) => [l.src_line as number, l]));
  const priceOf = (l: EditLine | StoredLine) => {
    const sp = serverPrice(l, base, products);
    const price = l.price_nis ?? ("price_source" in l && l.price_source === "missing" ? null : sp);
    const manual = "price_source" in l ? l.price_source === "manual" : l.price_nis !== null && (sp === null || toCents(l.price_nis) !== toCents(sp));
    return { price, manual };
  };
  const changes: LineChange[] = [];
  const totals: number[] = [];
  let same = 0;
  for (const b of base) {
    const l = bySrc.get(b.line);
    const common = { src_line: b.line, item_id: b.item_id, description: b.description, catalog_number: b.catalog_number, old_quantity: b.quantity, old_price: b.price_nis, old_total: b.total_line };
    if (!l) { changes.push({ ...common, kind: "removed", new_quantity: null, new_price: null, new_total: 0, manual_price: false, missing_price: false }); continue; }
    const { price, manual } = priceOf(l);
    if (toCents(l.quantity) === toCents(b.quantity) && toCents(price) === toCents(b.price_nis)) { if (isItemLine(b)) same++; totals.push(b.total_line); continue; }
    const total = lineTotal(l.quantity, price);
    totals.push(total);
    changes.push({ ...common, kind: "changed", new_quantity: l.quantity, new_price: price, new_total: total, manual_price: manual, missing_price: false });
  }
  for (const l of lines) {
    if (l.src_line !== null) continue;
    const { price, manual } = priceOf(l);
    const total = lineTotal(l.quantity, price);
    totals.push(total);
    changes.push({
      kind: "added", src_line: null, item_id: l.item_id, description: l.description, catalog_number: l.catalog_number,
      old_quantity: null, old_price: null, old_total: 0, new_quantity: l.quantity, new_price: price, new_total: total, manual_price: manual, missing_price: price === null,
    });
  }
  return { changes, old_total: sum(base.map((b) => b.total_line)), new_total: sum(totals), same_count: same };
}

/** Prices the same item already has in the quote, when they differ from `price`. */
export function otherPricesInQuote(itemId: number, price: number | null, base: readonly QuoteLine[]): number[] {
  const out = new Map<number, number>();
  for (const b of base) if (b.item_id === itemId && (price === null || toCents(b.price_nis) !== toCents(price))) out.set(toCents(b.price_nis), b.price_nis);
  return [...out.values()];
}

export type UnmatchedEdit = {
  action: "removed" | "changed"; src_line: number; item_id: number; description: string; catalog_number: string;
  old_quantity: number; new_quantity: number | null; new_price: number | null;
};

const contentKey = (l: QuoteLine) => JSON.stringify([l.item_id, normText(l.description), toCents(l.quantity)]);

/**
 * Move a worker's edits to the changed quote. A line is recognised by its
 * content (item, description, quantity), and only when that content appears the
 * same number of times before and after, exactly like quotes_store_details.
 * Edits whose line cannot be recognised are returned, never guessed.
 */
export function rebaseLines(oldBase: readonly QuoteLine[], newBase: readonly QuoteLine[], lines: readonly EditLine[]): { lines: EditLine[]; unmatched: UnmatchedEdit[] } {
  const group = (ls: readonly QuoteLine[]) => {
    const m = new Map<string, QuoteLine[]>();
    for (const l of ls) { const k = contentKey(l); const g = m.get(k); if (g) g.push(l); else m.set(k, [l]); }
    return m;
  };
  const olds = group(oldBase);
  const oldOf = new Map<number, QuoteLine>(); // new line → the old line it was
  for (const [k, news] of group(newBase)) {
    const o = olds.get(k);
    if (o && o.length === news.length) news.forEach((n, i) => oldOf.set(n.line, o[i]));
  }
  const edits = new Map(lines.filter((l) => l.src_line !== null).map((l) => [l.src_line as number, l]));
  const moved = new Set([...oldOf.values()].map((o) => o.line));
  const out: EditLine[] = [];
  for (const n of newBase) {
    const [plain] = baseToEdit([n]);
    const o = oldOf.get(n.line);
    if (!o) { out.push(plain); continue; }
    const e = edits.get(o.line);
    if (!e) continue; // the worker removed it
    const price = e.price_nis !== null && toCents(e.price_nis) !== toCents(o.price_nis) && toCents(e.price_nis) !== toCents(n.price_nis) ? e.price_nis : null;
    out.push({ ...plain, quantity: e.quantity, price_nis: price });
  }
  const unmatched: UnmatchedEdit[] = [];
  for (const o of oldBase) {
    if (moved.has(o.line)) continue;
    const e = edits.get(o.line);
    const common = { src_line: o.line, item_id: o.item_id, description: o.description, catalog_number: o.catalog_number, old_quantity: o.quantity };
    if (!e) { unmatched.push({ ...common, action: "removed", new_quantity: null, new_price: null }); continue; }
    const price = e.price_nis !== null && toCents(e.price_nis) !== toCents(o.price_nis) ? e.price_nis : null;
    if (price !== null || toCents(e.quantity) !== toCents(o.quantity)) unmatched.push({ ...common, action: "changed", new_quantity: e.quantity, new_price: price });
  }
  for (const l of lines) if (l.src_line === null) out.push({ ...l });
  return { lines: out, unmatched };
}

// ------------------------------------------------- the queue of marks -----
//
// Every mark is written to localStorage before it is sent and leaves only when
// the server confirmed it. One waiting entry per line: the last value wins.

/** The quote's own note waits in the same queue, under a line number no quote has. */
export const NOTE_LINE = -1;

export type MarkValue = { state: MarkState | null; picked_qty: number; note: string };
export type QueueEntry = {
  line: number; item_id: number; line_quantity: number; description: string;
  want: MarkValue;
  /** What the user saw when he made the change. */
  base: MarkValue;
  expected_version: number;
  /** Values sent whose answer never came: the server may already hold one. */
  sent: MarkValue[];
  seq: number;
  /** How often the server refused the very version it reported (stops a loop). */
  settles: number;
  conflict: { theirs: MarkValue; name: string | null; version: number } | null;
};
export type FailedMark = { line: number; description: string; want: MarkValue; line_quantity: number; code: QuoteErrorCode; value: string | null };
export type QueueState = { v: 1; seq: number; entries: QueueEntry[]; failed: FailedMark[] };
export const emptyQueue = (): QueueState => ({ v: 1, seq: 0, entries: [], failed: [] });

export function sameMark(line: number, a: MarkValue, b: MarkValue): boolean {
  if (line === NOTE_LINE) return normText(a.note) === normText(b.note);
  if (a.state !== b.state) return false;
  return a.state === null || (toCents(a.picked_qty) === toCents(b.picked_qty) && normText(a.note) === normText(b.note));
}

export type QueueAction =
  | { type: "put"; line: number; item_id: number; line_quantity: number; description: string; want: MarkValue; base: MarkValue; expected_version: number }
  | { type: "sending"; line: number; seq: number }
  | { type: "ack"; line: number; seq: number; sent: MarkValue; version: number }
  /** The server refused the version; `theirs` is what it holds now. */
  | { type: "settle"; line: number; theirs: MarkValue; name: string | null; version: number }
  | { type: "resolve"; line: number; choice: "mine" | "theirs" }
  | { type: "fail"; line: number | "all"; code: QuoteErrorCode; value: string | null }
  | { type: "dismiss_failed" };

export function queueReducer(q: QueueState, a: QueueAction): QueueState {
  const edit = (line: number, fn: (e: QueueEntry) => QueueEntry | null): QueueState => {
    if (!q.entries.some((e) => e.line === line)) return q;
    return { ...q, entries: q.entries.flatMap((e) => { const r = e.line === line ? fn(e) : e; return r ? [r] : []; }) };
  };
  switch (a.type) {
    case "put": {
      const stale = q.entries.find((e) => e.line === a.line && (e.item_id !== a.item_id || toCents(e.line_quantity) !== toCents(a.line_quantity)));
      // The document changed under a waiting mark: it belonged to another line.
      if (stale) return queueReducer(queueReducer(q, { type: "fail", line: a.line, code: "QUOTE_LINE_CHANGED", value: null }), a);
      const seq = q.seq + 1;
      if (q.entries.some((e) => e.line === a.line)) {
        const next = edit(a.line, (e) =>
          // Changed back before anything was sent: nothing to send.
          e.sent.length === 0 && !e.conflict && sameMark(a.line, a.want, e.base) ? null
            // The version, the base and the line identity stay those of the first change.
            : { ...e, want: a.want, seq });
        return { ...next, seq };
      }
      if (sameMark(a.line, a.want, a.base)) return q;
      const e: QueueEntry = {
        line: a.line, item_id: a.item_id, line_quantity: a.line_quantity, description: a.description,
        want: a.want, base: a.base, expected_version: a.expected_version, sent: [], seq, settles: 0, conflict: null,
      };
      return { ...q, seq, entries: [...q.entries, e] };
    }
    case "sending":
      return edit(a.line, (e) => (e.seq !== a.seq || e.sent.some((s) => sameMark(a.line, s, e.want)) ? e : { ...e, sent: [...e.sent, e.want].slice(-10) }));
    case "ack":
      return edit(a.line, (e) => (e.seq === a.seq || sameMark(a.line, e.want, a.sent) ? null
        : { ...e, base: a.sent, expected_version: a.version, sent: [], settles: 0 }));
    case "settle":
      return edit(a.line, (e) => {
        if (sameMark(a.line, a.theirs, e.want)) return null; // it was saved, only the answer was lost
        const ours = e.sent.some((s) => sameMark(a.line, s, a.theirs)) || sameMark(a.line, a.theirs, e.base);
        if (ours && e.settles < 3) return { ...e, base: a.theirs, expected_version: a.version, settles: a.version === e.expected_version ? e.settles + 1 : 0, conflict: null };
        return { ...e, conflict: { theirs: a.theirs, name: a.name, version: a.version } };
      });
    case "resolve":
      return edit(a.line, (e) => {
        if (!e.conflict) return e;
        if (a.choice === "theirs") return null;
        return { ...e, base: e.conflict.theirs, expected_version: e.conflict.version, sent: [], settles: 0, conflict: null };
      });
    case "fail": {
      const out = q.entries.filter((e) => a.line === "all" || e.line === a.line);
      if (!out.length) return q;
      const failed = out.map((e): FailedMark => ({ line: e.line, description: e.description, want: e.want, line_quantity: e.line_quantity, code: a.code, value: a.value }));
      return { ...q, entries: q.entries.filter((e) => !out.includes(e)), failed: [...q.failed, ...failed].slice(-300) };
    }
    case "dismiss_failed":
      return q.failed.length ? { ...q, failed: [] } : q;
  }
}

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export const queueKey = (userId: string, number: number): string => `${QUEUE_PREFIX}:${userId}:${number}`;

export function parseQueue(raw: string | null | undefined): QueueState {
  if (!raw) return emptyQueue();
  try {
    const q = JSON.parse(raw) as QueueState;
    if (!q || q.v !== 1 || !Array.isArray(q.entries) || !Array.isArray(q.failed)) return emptyQueue();
    const okVal = (v: unknown) => !!v && typeof v === "object" && Number.isFinite((v as MarkValue).picked_qty) && typeof (v as MarkValue).note === "string";
    return { v: 1, seq: Number(q.seq) || 0, failed: q.failed.filter((f) => f && okVal(f.want)), entries: q.entries.filter((e) => e && Number.isInteger(e.line) && Number.isInteger(e.seq) && okVal(e.want) && okVal(e.base) && Array.isArray(e.sent)) };
  } catch {
    return emptyQueue();
  }
}

/** The quotes this user still has marks waiting for (or lost) on this device. */
export function listQueues(storage: (StorageLike & Pick<Storage, "key" | "length">) | null, userId: string): { number: number; waiting: number; conflicts: number; failed: number }[] {
  const out: { number: number; waiting: number; conflicts: number; failed: number }[] = [];
  if (!storage) return out;
  try {
    const prefix = `${QUEUE_PREFIX}:${userId}:`;
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      const n = k?.startsWith(prefix) ? Number(k.slice(prefix.length)) : NaN;
      if (!k || !Number.isInteger(n)) continue;
      const q = parseQueue(storage.getItem(k));
      if (q.entries.length || q.failed.length) out.push({ number: n, waiting: q.entries.length, conflicts: q.entries.filter((e) => e.conflict).length, failed: q.failed.length });
    }
  } catch { /* storage blocked */ }
  return out.sort((a, b) => b.number - a.number);
}

// ----------------------------------------------- corrections not sent yet --

export type Unsent = { id: string; kind: "correction" | "new"; number: number | null; customer: string | null };
/**
 * What this user started and did not send: his drafts on this phone, and his
 * drafts on the server. `mine` = quotes_mine, null = not known (no network).
 */
export function unsentDrafts(device: readonly DeviceDraft[], mine: readonly Correction[] | null): Unsent[] {
  const server = new Map((mine ?? []).map((c) => [c.id, c]));
  const here = device.filter((d) => {
    if (d.dirty) return true;
    const c = server.get(d.id);
    // Saved, and sent or cancelled from another device: nothing of it waits here.
    return c ? c.status === "draft" : mine === null || d.version === 0;
  });
  const seen = new Set(here.map((d) => d.id));
  return [
    ...here.map((d): Unsent => ({ id: d.id, kind: d.kind, number: d.number, customer: d.customer ?? server.get(d.id)?.customer_name ?? null })),
    ...(mine ?? []).filter((c) => c.status === "draft" && !seen.has(c.id)).map((c): Unsent => ({ id: c.id, kind: c.kind, number: c.source_number, customer: c.customer_name })),
  ];
}

// ------------------------------------------------------- the pick store ----

export type LineView = MarkValue & {
  marked_name: string | null;
  /** Not confirmed by the server yet. */
  pending: boolean;
  conflict: QueueEntry["conflict"];
};
export const UNMARKED: LineView = { state: null, picked_qty: 0, note: "", marked_name: null, pending: false, conflict: null };

export type ScanChoice = { code: string; lines: number[]; count: number };
/** Marked here, and at the same moment (or while this phone had no network) on another device: it may lie in the box twice. */
export type Twice = { line: number; description: string; state: MarkState; picked_qty: number; line_quantity: number; name: string | null };
export type ScanOutcome =
  | { kind: "invalid"; error: string }
  | { kind: "blocked" }
  | { kind: "none"; code: string }
  | { kind: "full"; code: string; line: QuoteLine }
  /** Only with one scan for the whole line: he wrote how many he took of it. The scan does not say how many it is now. */
  | { kind: "begun"; code: string; line: QuoteLine; picked: number }
  /** Two marks that differ stand on this line, and he has to say which one is right. */
  | { kind: "differs"; code: string; line: QuoteLine }
  | { kind: "choose"; code: string; count: number }
  /** `extra` = scans that had no room left on any line of the item. `more` = the units of another line of the item that is still open. */
  | { kind: "counted"; line: QuoteLine; picked: number; done: boolean; extra: number; more?: number };

export type PickSnapshot = {
  data: QuoteGet | null;
  views: ReadonlyMap<number, LineView>;
  note: { text: string; pending: boolean; conflict: QueueEntry["conflict"] };
  /** Item lines, and how many of them were dealt with: in, or reported missing. With one scan for a line also those of which he wrote how many he took. */
  total: number; handled: number;
  /** The lines with which nothing more is to be done. Two marks that differ are something. */
  settled: ReadonlySet<number>;
  missing: number; partial: number;
  /** The quote changed in Rivhit and these are still the old lines: nothing is marked on them. */
  stale: boolean;
  /** Marks the server dropped because the quote changed in Rivhit. */
  dropped: readonly Mark[];
  twice: readonly Twice[];
  waiting: number; conflicts: number; failed: FailedMark[];
  /** The last attempt did not reach the server; it is tried again by itself. */
  stuck: boolean;
  /** This browser refuses to store: closing the page would lose waiting marks. */
  unsaved: boolean;
  /** The line whose panel is open. */
  active: number | null;
  choices: readonly ScanChoice[];
};

export type PickStoreDeps = {
  key: string;
  userName: string | null;
  storage: StorageLike | null;
  sendMark: (e: QueueEntry) => Promise<QuoteResult<MarkAck>>;
  sendNote: (note: string, expectedVersion: number) => Promise<QuoteResult<{ version: number }>>;
  fetchQuote: () => Promise<QuoteResult<QuoteGet>>;
  /** The live quote from Rivhit, into the server's copy. */
  fetchLive?: () => Promise<QuoteResult<LiveQuote>>;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
};

export type LiveQuote = { quote: QuoteGet; correctable: { ok: boolean; reason: string | null }; dropped_marks: Mark[]; /** Rivhit did not answer: this is our copy. */ stale?: boolean };

/** From the finger on the list to the quote on the screen. */
const LOOK_AGAIN_MS = 3_000;

const toValue = (m: Mark | undefined): MarkValue => (m ? { state: m.state, picked_qty: m.picked_qty, note: m.note ?? "" } : { state: null, picked_qty: 0, note: "" });
const sameJson = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * One quote being picked: the server's copy, the waiting marks on top of it and
 * the sender. It lives outside React on purpose: a scanner is faster than a
 * render, so each scan must count from the latest value and not from the value
 * the screen last drew.
 */
export class PickStore {
  private queue: QueueState;
  private memOnly = false;
  private data: QuoteGet | null = null;
  private marks = new Map<number, Mark>();
  /** Counts confirmations, so an older answer cannot undo a newer mark. */
  private tick = 0;
  private ackTick = new Map<number, number>();
  private running = false;
  private sending: Promise<void> | null = null;
  private stopped = false;
  private failures = 0;
  private timer: unknown = null;
  private stuck = false;
  private canPick = false;
  private whole = false;
  private dropped: Mark[] = [];
  private twice: Twice[] = [];
  private asking: Promise<QuoteResult<LiveQuote>> | null = null;
  private looked: { answer: Promise<QuoteResult<QuoteGet>>; until: number } | null = null;
  private active: number | null = null;
  private choices: ScanChoice[] = [];
  private listeners = new Set<() => void>();
  private viewCache = new Map<number, { m: Mark | undefined; e: QueueEntry | undefined; v: LineView }>();
  private snap: PickSnapshot;

  constructor(private deps: PickStoreDeps) {
    this.queue = this.load();
    this.snap = this.build();
  }

  // -- reading

  subscribe = (fn: () => void): (() => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getSnapshot = (): PickSnapshot => this.snap;
  valueOf(line: number): MarkValue {
    const e = this.entryFor(line);
    return e ? e.want : toValue(this.marks.get(line));
  }

  // -- the server's copy

  /** Call before a fetch and hand the result to setServer. */
  beginFetch(): number { return this.tick; }

  setServer(next: QuoteGet, since: number): void {
    const prev = this.data;
    // The server never forgets the lines. An answer without them, or with an older copy, was overtaken on its way
    // by the one on the screen; taking it would empty the screen until the next refresh.
    const readAt = (g: QuoteGet) => Date.parse(g.quote.details_at ?? "");
    if (prev?.lines && (!next.lines || readAt(next) < readAt(prev))) return;
    const quote = { ...next.quote };
    if (prev && prev.quote.version > quote.version) {
      // An answer that left the server before our last change.
      quote.version = prev.quote.version; quote.pick_status = prev.quote.pick_status; quote.note = prev.quote.note;
    }
    const marks = new Map<number, Mark>();
    for (const m of next.marks) {
      const old = this.marks.get(m.line);
      marks.set(m.line, old && sameJson(old, m) ? old : m);
    }
    for (const [line, at] of this.ackTick) {
      if (at <= since) { this.ackTick.delete(line); continue; }
      const mine = this.marks.get(line);
      if (mine) marks.set(line, mine); else marks.delete(line);
    }
    this.marks = marks;
    const prevLines = new Map((prev?.lines ?? []).map((l) => [l.line, l]));
    const lines = next.lines?.map((l) => { const o = prevLines.get(l.line); return o && sameJson(o, l) ? o : l; }) ?? null;
    this.data = {
      ...next, quote,
      lines: lines && prev?.lines && lines.length === prev.lines.length && lines.every((l, i) => l === prev.lines![i]) ? prev.lines : lines,
      products: prev && sameJson(prev.products, next.products) ? prev.products : next.products,
    };
    if (this.active !== null && !this.lineOf(this.active)) this.active = null;
    this.choices = this.choices.filter((c) => c.lines.every((l) => this.lineOf(l)));
    this.emit();
  }

  /** Rivhit's own copy, through the server. Whoever asked: the screen, or a mark that was refused as too old. */
  refreshLive(): Promise<QuoteResult<LiveQuote>> {
    // One question to Rivhit at a time, however many ask.
    this.asking ??= this.askLive().finally(() => { this.asking = null; });
    return this.asking;
  }
  private async askLive(): Promise<QuoteResult<LiveQuote>> {
    if (!this.deps.fetchLive) return { ok: false, err: networkError() };
    const since = this.beginFetch();
    const r = await this.deps.fetchLive().catch((): QuoteResult<LiveQuote> => ({ ok: false, err: networkError() }));
    if (r.ok) {
      if (r.data.dropped_marks?.length) this.dropped = [...this.dropped, ...r.data.dropped_marks];
      this.setServer(r.data.quote, since);
      this.emit();
      this.kick();
    }
    return r;
  }
  dismissDropped(): void { this.dropped = []; this.emit(); }
  dismissTwice(): void { this.twice = []; this.emit(); }

  /** After a pick status change of our own. */
  patchQuote(p: { pick_status?: PickStatus; version: number }): void {
    if (!this.data || p.version < this.data.quote.version) return;
    this.data = { ...this.data, quote: { ...this.data.quote, ...p } };
    this.emit();
  }

  setCanPick(v: boolean): void { this.canPick = v; }
  /** True: one scan marks the line with all its units. False: every scan is one unit. */
  setWhole(v: boolean): void { if (this.whole !== v) { this.whole = v; this.emit(); } }
  private get stale(): boolean { return !!this.data?.lines && this.data.quote.details_at === null; }
  private get open(): boolean {
    const q = this.data?.quote;
    return this.canPick && !!q && !q.is_cancelled && !q.is_reversal && !q.replaced_by && !q.made_by && !this.stale;
  }

  // -- marking

  /** Mark one line. False = nothing was marked (no access, no such line). */
  mark(line: number, state: MarkState | null, qty = 0, note?: string): boolean {
    const l = this.lineOf(line);
    if (!this.open || !l || !isItemLine(l)) return false;
    let st = state;
    if (st === "partial") st = toCents(qty) >= toCents(l.quantity) ? "picked" : toCents(qty) <= 0 ? null : "partial";
    const want: MarkValue = st === null ? { state: null, picked_qty: 0, note: "" } : {
      // A return line (-2) that was dealt with: nothing came off the shelf.
      state: st, picked_qty: st === "picked" ? Math.max(0, l.quantity) : st === "missing" ? 0 : round2(qty),
      note: normText(note ?? this.valueOf(line).note).slice(0, 500),
    };
    const m = this.marks.get(line);
    this.dispatch({
      type: "put", line, item_id: l.item_id, line_quantity: l.quantity, description: l.description,
      want, base: toValue(m), expected_version: m?.version ?? 0,
    });
    this.kick();
    return true;
  }

  setNote(text: string): boolean {
    const q = this.data?.quote;
    if (!this.open || !q) return false;
    this.dispatch({
      type: "put", line: NOTE_LINE, item_id: 0, line_quantity: 0, description: "הערה להצעה",
      want: { state: null, picked_qty: 0, note: normText(text).slice(0, 10_000) },
      base: { state: null, picked_qty: 0, note: q.note ?? "" }, expected_version: q.version,
    });
    this.kick();
    return true;
  }

  /** Add picked units, up to the line's quantity. Returns what did not fit. */
  addUnits(line: number, n: number): number {
    const l = this.lineOf(line);
    if (!this.open || !l || !isItemLine(l) || n <= 0) return n;
    const before = this.valueOf(line).picked_qty;
    // 2.5 units = 3 scans; a line of 0 units is done by one.
    const room = this.isFull(l) ? 0 : Math.max(1, Math.ceil((toCents(l.quantity) - toCents(before)) / 100));
    const take = Math.min(n, room);
    if (take > 0) this.mark(line, "partial", Math.min(round2(before + take), l.quantity));
    return n - take;
  }

  private isFull(l: QuoteLine): boolean {
    const v = this.valueOf(l.line);
    return v.state === "picked" || (v.state === "partial" && toCents(v.picked_qty) >= toCents(l.quantity));
  }

  scan(raw: string): ScanOutcome {
    const n = normalizeCode(raw);
    if (!n.ok) return { kind: "invalid", error: n.error };
    if (!this.open || !this.data?.lines) return { kind: "blocked" };
    const matches = matchScan(n.code, this.data.lines, this.data.products);
    if (!matches.length) return { kind: "none", code: n.code };
    // The same barcode again while its question is open: count it, ask once.
    const asked = this.choices.find((c) => c.code === n.code);
    if (asked) {
      this.choices = this.choices.map((c) => (c === asked ? { ...c, count: c.count + 1 } : c));
      this.emit();
      return { kind: "choose", code: n.code, count: asked.count + 1 };
    }
    if (matches.length === 1 && this.entryFor(matches[0].line)?.conflict) return this.count(matches[0], 1, n.code);
    const free = matches.filter((l) => !this.isFull(l));
    if (!free.length) { this.setActive(matches[0].line); return { kind: "full", code: n.code, line: matches[0] }; }
    // With one scan for the whole line, a line of which he wrote how many he took waits for no more scans: the next one is for the other line.
    const written = (l: QuoteLine) => this.whole && free.length > 1 && this.valueOf(l.line).state === "partial";
    const target = matches.length === 1 ? matches[0] : free.find((l) => l.line === this.active && !written(l));
    if (!target) return this.ask(n.code, matches, 1);
    return this.count(target, 1, n.code);
  }

  /** A barcode that landed in the number field, perhaps behind a digit or two
   *  that were typed there: it is a scan, never a quantity. */
  scanFromField(raw: string): ScanOutcome {
    const text = raw.trim();
    for (let i = 0; i <= 4 && text.length - i >= 6; i++) {
      const code = text.slice(i);
      if (matchScan(code, this.data?.lines ?? [], this.data?.products ?? {}).length) return this.scan(code);
    }
    return this.scan(text);
  }

  /** The user chose a line for a barcode that is on several lines. */
  choose(code: string, line: number): ScanOutcome {
    const c = this.choices.find((x) => x.code === code);
    const l = this.lineOf(line);
    if (!c || !l) return { kind: "none", code };
    if (!this.open) return { kind: "blocked" }; // the question stays until the new lines are here
    this.choices = this.choices.filter((x) => x !== c);
    if (this.isFull(l)) { this.setActive(line); return { kind: "full", code, line: l }; }
    return this.count(l, c.count, code, c.lines);
  }
  cancelChoice(code: string): void { this.choices = this.choices.filter((c) => c.code !== code); this.emit(); }

  private ask(code: string, matches: QuoteLine[], count: number): ScanOutcome {
    const lines = [...matches.filter((l) => !this.isFull(l)), ...matches.filter((l) => this.isFull(l))].map((l) => l.line);
    this.choices = [...this.choices, { code, lines, count }];
    this.emit();
    return { kind: "choose", code, count };
  }

  private count(l: QuoteLine, n: number, code: string, siblings: number[] = []): ScanOutcome {
    if (this.entryFor(l.line)?.conflict) { this.setActive(l.line); return { kind: "differs", code, line: l }; }
    if (this.whole) {
      const { state, picked_qty } = this.valueOf(l.line);
      this.setActive(l.line);
      if (state === "partial") return { kind: "begun", code, line: l, picked: picked_qty };
      if (!this.mark(l.line, "picked")) return { kind: "blocked" };
      const more = this.data?.lines?.find((x) => x.item_id === l.item_id && isItemLine(x) && this.valueOf(x.line).state === null)?.quantity ?? 0;
      return { kind: "counted", line: l, picked: this.valueOf(l.line).picked_qty, done: true, extra: 0, more };
    }
    const left = this.addUnits(l.line, n);
    this.setActive(l.line);
    if (left > 0) {
      const more = siblings.map((s) => this.lineOf(s)).filter((x): x is QuoteLine => !!x);
      if (more.some((x) => !this.isFull(x))) return this.ask(code, more, left);
    }
    const v = this.valueOf(l.line);
    return { kind: "counted", line: l, picked: v.picked_qty, done: v.state === "picked", extra: left };
  }

  setActive(line: number | null): void {
    if (this.active === line) return;
    this.active = line;
    this.emit();
  }

  // -- conflicts and lost marks

  resolve(line: number, choice: "mine" | "theirs"): void { this.dispatch({ type: "resolve", line, choice }); this.kick(); }
  dismissFailed(): void { this.dispatch({ type: "dismiss_failed" }); }

  // -- sending

  /** Try now: a new mark, the network is back, the tab is visible again. */
  kick(): void { void this.send(); }
  private send(): Promise<void> {
    if (this.sending) return this.sending;
    const round = this.run();
    if (this.running) this.sending = round; // with nothing to send it is over already
    return round;
  }
  /** Before the order is called finished: everything that waits here is on the server. False = it did not get there. What waits for his decision does not count. */
  async flush(): Promise<boolean> {
    const waits = () => this.queue.entries.some((e) => !e.conflict);
    // One round may have begun before the last mark, or be the one that is just failing.
    for (let i = 0; i < 2 && waits(); i++) await this.send();
    return !waits();
  }
  stop(): void { this.stopped = true; this.clear(); }

  /** Another tab changed the stored queue. */
  syncFromStorage(): void {
    const before = this.queue.entries.length;
    this.queue = this.load();
    this.emit();
    if (this.queue.entries.length) this.kick();
    if (this.queue.entries.length < before) void this.refresh(); // that tab saved them: show the result
  }

  async refresh(): Promise<QuoteResult<QuoteGet>> {
    const since = this.beginFetch();
    const r = await this.deps.fetchQuote().catch((): QuoteResult<QuoteGet> => ({ ok: false, err: networkError() }));
    if (r.ok) this.setServer(r.data, since);
    return r;
  }

  /**
   * For a screen that opens: the read that began when the finger went down on this quote, if it is on its way or
   * came seconds ago. Whoever must know what happened since (a conflict, another tab) calls refresh().
   */
  look(): Promise<QuoteResult<QuoteGet>> {
    if (this.looked && performance.now() < this.looked.until) return this.looked.answer;
    const mine = { answer: this.refresh(), until: Infinity };
    this.looked = mine;
    void mine.answer.then((r) => { mine.until = r.ok ? performance.now() + LOOK_AGAIN_MS : 0; });
    return mine.answer;
  }

  private async run(): Promise<void> {
    if (this.stopped) return;
    this.running = true;
    this.clear();
    let reloads = 0;
    try {
      while (!this.stopped) {
        const e = this.queue.entries.find((x) => !x.conflict);
        if (!e) { this.stuck = false; this.failures = 0; break; }
        const sent = e.want;
        const again = !!this.load().entries.find((x) => x.line === e.line)?.sent.some((s) => sameMark(e.line, s, sent)); // from here or from another tab
        // Recorded first: if the answer is lost, we still know this value was ours.
        this.dispatch({ type: "sending", line: e.line, seq: e.seq });
        const r = e.line === NOTE_LINE
          ? await this.deps.sendNote(sent.note, e.expected_version).catch(lost)
          : await this.deps.sendMark(e).catch(lost);
        if (r.ok) {
          this.stuck = false; this.failures = 0;
          this.confirmed(e, sent, r.data, again);
          continue;
        }
        if (r.err.code === "QUOTE_CONFLICT") {
          const f = await this.refresh();
          if (!f.ok) { this.later(); break; }
          const m = this.marks.get(e.line);
          const q = f.data.quote;
          this.dispatch(e.line === NOTE_LINE
            ? { type: "settle", line: e.line, theirs: { state: null, picked_qty: 0, note: q.note ?? "" }, name: null, version: q.version }
            : { type: "settle", line: e.line, theirs: toValue(m), name: m?.marked_name ?? null, version: m?.version ?? 0 });
          continue;
        }
        // The lines changed in Rivhit: get the new ones, then the mark is judged again.
        if (r.err.code === "QUOTE_STALE" && this.deps.fetchLive && reloads++ < 2 && (await this.refreshLive()).ok) continue;
        if (r.err.retryable) { this.later(); break; }
        const all = ["QUOTE_REPLACED", "QUOTE_CANCELLED", "QUOTE_REVERSAL", "QUOTE_UNFINISHED"].includes(r.err.code);
        this.dispatch({ type: "fail", line: all ? "all" : e.line, code: r.err.code, value: r.err.value });
        void this.refresh();
      }
    } finally {
      this.running = false;
      this.sending = null;
      this.emit();
    }
  }

  /** `again` = it was sent before, and no answer came: then the mark that the server had already may be that one. */
  private confirmed(e: QueueEntry, sent: MarkValue, ack: Pick<MarkAck, "version"> & Partial<MarkAck>, again: boolean): void {
    this.tick++;
    const q = this.data?.quote;
    if (e.line === NOTE_LINE) {
      if (this.data && q && ack.version >= q.version) this.data = { ...this.data, quote: { ...q, note: sent.note, version: ack.version } };
    } else {
      this.ackTick.set(e.line, this.tick);
      const had = ack.already;
      if (had && (!had.mine || !again) && (sent.state === "picked" || sent.state === "partial")) {
        this.twice = [...this.twice.filter((x) => x.line !== e.line), { line: e.line, description: e.description, state: sent.state, picked_qty: sent.picked_qty, line_quantity: e.line_quantity, name: had.name }];
      }
      if (sent.state === null) this.marks.delete(e.line);
      else this.marks.set(e.line, { line: e.line, item_id: e.item_id, state: sent.state, picked_qty: sent.picked_qty, note: sent.note || null, marked_name: had ? had.name : this.deps.userName, marked_at: null, version: ack.version });
      if (this.data && q && ack.pick_status && (ack.quote_version ?? 0) >= q.version) {
        this.data = { ...this.data, quote: { ...q, pick_status: ack.pick_status, version: ack.quote_version! } };
      }
    }
    this.dispatch({ type: "ack", line: e.line, seq: e.seq, sent, version: ack.version });
  }

  private later(): void {
    this.stuck = true;
    this.failures++;
    if (this.stopped) return;
    const ms = Math.min(30_000, 2_000 * 2 ** Math.min(this.failures - 1, 4));
    this.timer = (this.deps.setTimer ?? ((fn, t) => setTimeout(fn, t)))(() => { this.timer = null; this.kick(); }, ms);
  }
  private clear(): void {
    if (this.timer !== null) (this.deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)))(this.timer);
    this.timer = null;
  }

  // -- storage and snapshot

  private load(): QueueState {
    if (this.memOnly || !this.deps.storage) return this.queue ?? emptyQueue();
    try { return parseQueue(this.deps.storage.getItem(this.deps.key)); } catch { return this.queue ?? emptyQueue(); }
  }
  private dispatch(a: QueueAction): void {
    // Read again before every change: another tab writes the same queue.
    this.queue = queueReducer(this.load(), a);
    if (this.deps.storage) {
      try {
        // `who`: the next user of this phone is told whose marks wait here.
        if (this.queue.entries.length || this.queue.failed.length) this.deps.storage.setItem(this.deps.key, JSON.stringify({ ...this.queue, who: this.deps.userName }));
        else this.deps.storage.removeItem(this.deps.key);
        this.memOnly = false;
      } catch { this.memOnly = true; }
    }
    this.emit();
  }

  private lineOf(line: number): QuoteLine | undefined { return this.data?.lines?.find((l) => l.line === line); }
  /** The waiting entry, only while the line is still the one that was marked. */
  private entryFor(line: number): QueueEntry | undefined {
    const e = this.queue.entries.find((x) => x.line === line);
    if (!e || line === NOTE_LINE) return e;
    const l = this.lineOf(line);
    return l && l.item_id === e.item_id && toCents(l.quantity) === toCents(e.line_quantity) ? e : undefined;
  }
  private emit(): void {
    this.snap = this.build();
    for (const fn of this.listeners) fn();
  }
  private build(): PickSnapshot {
    const views = new Map<number, LineView>(), settled = new Set<number>();
    let total = 0;
    let handled = 0;
    let missing = 0;
    let partial = 0;
    const waitingBy = new Map(this.queue.entries.map((e) => [e.line, e]));
    for (const l of this.data?.lines ?? []) {
      if (!isItemLine(l)) continue;
      total++;
      const m = this.marks.get(l.line);
      const e = waitingBy.has(l.line) ? this.entryFor(l.line) : undefined;
      let c = this.viewCache.get(l.line);
      if (!c || c.m !== m || c.e !== e) {
        const v: LineView = !m && !e ? UNMARKED
          : { ...(e ? e.want : toValue(m)), marked_name: e ? this.deps.userName : m?.marked_name ?? null, pending: !!e, conflict: e?.conflict ?? null };
        c = { m, e, v: c && sameJson(c.v, v) ? c.v : v };
        this.viewCache.set(l.line, c);
      }
      if (c.v.state === "picked" || c.v.state === "missing" || (this.whole && c.v.state === "partial")) {
        handled++;
        if (!c.v.conflict) settled.add(l.line);
      }
      if (c.v.state === "missing") missing++;
      if (c.v.state === "partial") partial++;
      views.set(l.line, c.v);
    }
    const ne = waitingBy.get(NOTE_LINE);
    return {
      data: this.data, views, total, handled, settled, missing, partial, stale: this.stale, dropped: this.dropped, twice: this.twice,
      note: { text: ne ? ne.want.note : this.data?.quote.note ?? "", pending: !!ne, conflict: ne?.conflict ?? null },
      waiting: this.queue.entries.length, conflicts: this.queue.entries.filter((e) => e.conflict).length, failed: this.queue.failed,
      stuck: this.stuck, unsaved: (this.memOnly || !this.deps.storage) && this.queue.entries.length > 0,
      active: this.active, choices: this.choices,
    };
  }
}
const lost = (): { ok: false; err: QuoteError } => ({ ok: false, err: networkError() });
