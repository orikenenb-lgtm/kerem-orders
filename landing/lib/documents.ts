// Tax invoices and credit notes that a manager issues from the site, in Rivhit (docs/DECISIONS.md D-052): the shapes, the calls and the
// words. The database and the function check everything again; what stands here is for the person in front of the screen.

import { lineTotal, normText, parseQuantity, parseQuotePrice, round2, toCents } from "./quotes";
import { supabase } from "./supabaseClient";
import { SUPABASE_REGION } from "./supabaseUrl";

export const INVOICE = 1, CREDIT = 3, QUOTE = 6;
export type Kind = "invoice" | "credit" | "fix" | "cancel";
export const TYPE_NAME: Record<number, string> = { [INVOICE]: "חשבונית מס", [CREDIT]: "זיכוי", [QUOTE]: "הצעת מחיר" };

export type DocLine = { item_id: number; catalog_number: string; description: string; quantity: number; price_nis: number; bruto_price_nis: number; storage_id: number };
/** A document as Rivhit has it now. The sums of a credit note stand here without a minus. */
export type OpenDoc = {
  type: number; number: number; customer_id: number; customer_name: string; date: string | null; comments: string; total: number; cancelled: boolean; closed: boolean; reversal: boolean; hash: string;
  /** Rivhit did not answer: this is our copy, of that time. */ stale?: string | null; discount?: number; before_vat?: number | null;
  allocation: string | null; fixable: { ok: boolean; reason: string | null } | null; /** Why nothing can be started from it. */ other: string | null; lines: DocLine[];
};
export type Status = "approved" | "sending" | "unknown" | "created" | "needs_attention" | "failed" | "done";
export type Issued = {
  id: string; kind: Kind; status: Status; new_number: number | null; cancel_number: number | null; link: string | null; last_error: string | null; total: number; source_number: number | null; customer_id: number; customer_name: string | null;
  created_at?: string; created_name?: string | null; by_hand?: boolean;
};
export type ListRow = { type: number; number: number; date: string; customer_id: number; customer_name: string | null; amount: number; cancelled: boolean; replaced_by: number | null };
export type DocList = { rows: ListRow[]; on: boolean; waiting: Issued[] };
export type Fault = { code: string; text: string; /** The document that is like this one. */ like?: number | null };
export type Answer<T> = { ok: true; data: T } | { ok: false; fault: Fault };

const NO_ANSWER: Fault = { code: "NETWORK", text: "אין תשובה מהשרת. בדקו את החיבור ונסו שוב." };

async function edge<T>(body: Record<string, unknown>, timeout = 45_000): Promise<Answer<T>> {
  try {
    const { data, error } = await supabase.functions.invoke("documents", { body, timeout, region: SUPABASE_REGION });
    if (!error) return data && typeof data === "object" ? { ok: true, data: data as T } : { ok: false, fault: NO_ANSWER };
    const said = (await (error as { context?: Response }).context?.json?.().catch(() => null)) as { error?: string; message?: string } | null | undefined;
    if (!said?.error || !said.message) return { ok: false, fault: NO_ANSWER };
    const [code, value] = said.error.split(":");
    return { ok: false, fault: { code, text: said.message, like: Number(value) || null } };
  } catch { return { ok: false, fault: NO_ANSWER }; }
}
async function rpc<T>(name: string, args: Record<string, unknown>): Promise<Answer<T | null>> {
  const stop = new AbortController(), t = setTimeout(() => stop.abort(), 20_000);
  try {
    const { data, error } = await supabase.rpc(name, args).abortSignal(stop.signal);
    return error ? { ok: false, fault: NO_ANSWER } : { ok: true, data: data as T | null };
  } catch { return { ok: false, fault: NO_ANSWER }; } finally { clearTimeout(t); }
}

export const openDocument = (type: number, number: number) => edge<OpenDoc>({ action: "open", type, number });
/** A link to Rivhit's own paper of it (PDF). */
export const paperOf = (type: number, number: number) => edge<{ link: string }>({ action: "copy", type, number });
export type Press = { id: string; kind: Kind; customer_id: number; lines: DocLine[]; comments: string; total: number; source_number: number | null; base_hash: string | null; quote_number: number | null; sure: boolean };
/** The same id again is the same document: after a lost answer it may be pressed again. */
export const issue = (p: Press) => edge<Issued>({ action: "issue", ...p }, 150_000);
export const lookAgain = (id: string) => edge<Issued>({ action: "again", id }, 150_000);
export const closeByHand = (id: string) => edge<{ status: Status }>({ action: "close", id });
export const issuedOf = (id: string) => rpc<Issued>("document_get", { p_id: id });
export const listDocuments = async (q: string, type: number | null): Promise<Answer<DocList | null>> => {
  const r = await rpc<DocList>("documents_list", { p_q: q.trim() || null, p_type: type, p_limit: 60 });
  return r.ok && !Array.isArray(r.data?.rows) ? { ok: false, fault: NO_ANSWER } : r;
};

// ------------------------------------------------------------ the editor ---

/** A line while it is written: the numbers as they were typed. */
export type Row = {
  key: number; item_id: number; catalog_number: string; description: string; quantity: string; price: string; storage_id: number;
  /** The price before the discount of the line, kept as long as nobody writes another price. */
  full: { price: string; bruto: number } | null;
  /** So many stand in the invoice that is credited. */
  most: number | null;
  /** A discount: written without a minus, and taken off. */
  minus: boolean;
  /** products.id of what was added here: his previous prices are kept by it. */
  pid?: string;
};
const text = (n: number) => String(round2(n));
/** `none`: the quantities begin at 0, for a credit note about some of an invoice. */
export const rowsOf = (lines: readonly DocLine[], none = false): Row[] => lines.map((l, key) => ({
  key, item_id: l.item_id, catalog_number: l.catalog_number, description: l.description, quantity: none ? "0" : text(l.quantity), price: text(Math.abs(l.price_nis)), storage_id: l.storage_id,
  full: { price: text(Math.abs(l.price_nis)), bruto: l.bruto_price_nis }, most: none ? l.quantity : null, minus: l.price_nis < 0,
}));
/** A discount on a whole quote becomes a line: a document of ours has none. */
export function withDiscount(d: Pick<OpenDoc, "lines" | "total" | "type">): DocLine[] {
  const off = round2(d.lines.reduce((s, l) => s + lineTotal(l.quantity, l.price_nis), 0) - d.total);
  return Math.abs(off) < 0.01 || d.type !== QUOTE ? d.lines : [...d.lines, { item_id: 0, catalog_number: "", description: off > 0 ? "הנחה" : "תוספת", quantity: 1, price_nis: -off, bruto_price_nis: -off, storage_id: 1 }];
}
const readPrice = (r: Pick<Row, "price" | "minus">): number | null => { const p = parseQuotePrice(r.price, false); return !p.ok ? null : r.minus && p.value ? -p.value : p.value; };
export const readQuantity = (raw: string): number | null => (/^0*([.,]0*)?$/.test(raw.trim()) && raw.trim() ? 0 : ((p) => (p.ok ? p.value : null))(parseQuantity(raw)));

/** The sum of a line while it is written; what cannot be read yet counts as nothing. */
export const rowTotal = (r: Row): number => lineTotal(readQuantity(r.quantity) ?? 0, readPrice(r) ?? 0);
/** What goes out, or the first thing that is wrong. Lines with the quantity 0 are left out. */
export function readRows(rows: readonly Row[], kind: Kind): { ok: true; lines: DocLine[]; total: number } | { ok: false; key: number | null; text: string } {
  const lines: DocLine[] = [];
  let cents = 0;
  for (const r of rows) {
    const name = normText(r.description), q = readQuantity(r.quantity), p = readPrice(r);
    if (q === 0) continue;
    if (!name) return { ok: false, key: r.key, text: "יש שורה בלי תיאור." };
    if (q === null) return { ok: false, key: r.key, text: `הכמות לא תקינה: ${name}` };
    if (p === null || (p === 0 && r.item_id > 0 && kind !== "fix")) return { ok: false, key: r.key, text: `חסר מחיר: ${name}` };
    if (r.most !== null && q > r.most) return { ok: false, key: r.key, text: `אי אפשר לזכות יותר ממה שהיה בחשבונית: ${name}` };
    lines.push({ item_id: r.item_id, catalog_number: r.catalog_number, description: name, quantity: q, price_nis: p, bruto_price_nis: r.full && r.full.price === r.price ? r.full.bruto : p, storage_id: r.storage_id });
    cents += toCents(lineTotal(q, p));
  }
  if (!lines.length) return { ok: false, key: null, text: kind === "credit" ? "עוד לא נבחר על מה הזיכוי." : "אין שורות במסמך." };
  if (cents <= 0) return { ok: false, key: null, text: "הסכום חייב להיות יותר מאפס." };
  return { ok: true, lines, total: cents / 100 };
}

// ------------------------------------------------------------- the words ---

export const KIND_NAME: Record<Kind, string> = { invoice: "חשבונית מס", credit: "זיכוי", fix: "תיקון חשבונית", cancel: "ביטול חשבונית" };
const ERRORS: Record<string, string> = {
  SENDING_OFF: "ההוצאה מהאתר כבויה כרגע.", RIVHIT_UNREACHABLE: "רווחית לא עונה כרגע. זה שמור אצלנו, וייצא לבד כשהיא תחזור. אין צורך להקליד שוב.", SOURCE_CHANGED: "החשבונית השתנתה ברווחית בינתיים. פתחו אותה שוב.",
  SOURCE_CANCELLED: "החשבונית כבר בוטלה ברווחית.", SOURCE_CLOSED: "החשבונית סגורה ברווחית, כי שולמה.", CANCEL_WAIT: "מחכים לתשובה של רווחית על הביטול.", CANCEL_FAILED: "הביטול של החשבונית הישנה עוד לא אושר ברווחית.",
  COMPARE_DIFF: "המסמך יצא, אבל משהו בו שונה ממה שביקשתם.", NEW_CHANGED: "המסמך החדש השתנה ברווחית בינתיים.", NEW_TIMEOUT: "לא קיבלנו תשובה מרווחית, ולא ברור אם המסמך יצא.", DUPLICATE_REF: "רווחית אומרת שהמסמך כבר יצא, אבל עוד לא מצאנו אותו.",
  SEVERAL_FOUND: "נמצאו ברווחית כמה מסמכים כאלה.", CUSTOMER_MISMATCH: "הלקוח שונה מהלקוח בחשבונית המקורית.", SOURCE_UNFINISHED: "התיקון הקודם של החשבונית הזאת עוד לא הסתיים.",
};
/** RIVHIT_REFUSED:<its own words>, PREFLIGHT:<our own words>, or a code. */
export function errorText(e: string | null): string {
  if (!e) return "";
  const at = e.indexOf(":"), code = at < 0 ? e : e.slice(0, at), rest = at < 0 ? "" : e.slice(at + 1).trim();
  return code === "RIVHIT_REFUSED" || code === "CANCEL_REFUSED" ? `רווחית לא קיבלה את זה: ${rest || "בלי סיבה"}` : ERRORS[code] ?? (/[א-ת]/.test(rest) ? rest : `(${code})`);
}
/** What came out of a press, in one line. */
export function outcomeText(x: Issued): { tone: "ok" | "wait" | "bad"; text: string } {
  const why = errorText(x.last_error);
  if (x.status === "done" && x.by_hand) return { tone: "ok", text: "נסגר אחרי בדיקה ברווחית." };
  if (x.status === "done") return { tone: "ok", text: x.kind === "invoice" ? `חשבונית מס ${x.new_number} יצאה.` : x.kind === "credit" ? `זיכוי ${x.new_number} יצא.`
    : x.kind === "fix" ? `חשבונית מתוקנת ${x.new_number} יצאה, וחשבונית ${x.source_number} בוטלה${x.cancel_number ? ` בזיכוי ${x.cancel_number}` : ""}.` : `חשבונית ${x.source_number} בוטלה${x.cancel_number ? ` בזיכוי ${x.cancel_number}` : ""}.` };
  if (x.status === "failed") return { tone: "bad", text: `לא יצא שום מסמך. ${why}`.trim() };
  if (x.status === "needs_attention") return { tone: "bad", text: `צריך לבדוק ברווחית${x.new_number ? ` את חשבונית ${x.new_number}` : ""}. ${why}`.trim() };
  return { tone: "wait", text: `${x.new_number ? `${KIND_NAME[x.kind]} ${x.new_number} כבר יצאה, והסיום עוד בדרך.` : x.last_error ? "שמור אצלנו, וייצא לבד כשרווחית תענה. אין צורך להקליד שוב." : "בדרך לרווחית."} ${why}`.trim() };
}
/** What stands on one that was made here, also before Rivhit has it. */
export const paperOfOurs = (id: string) => rpc<Issued & { lines: DocLine[]; comments: string | null }>("document_paper", { p_id: id });
/** Our own paper of a document: when Rivhit does not hand out its own. */
export const ourPaper = (type: number, number: number) => `/admin/print/?doc=${type}-${number}`;
export const isMoving = (s: Status) => s === "approved" || s === "sending" || s === "unknown" || s === "created";
