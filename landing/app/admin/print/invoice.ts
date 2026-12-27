// Tax invoices of the site, for the time that Rivhit is down (supabase/2026-12-papers.sql). The server gives the number and keeps
// what stands on the paper; this file only asks and says it in Hebrew.
import { supabase } from "../../../lib/supabaseClient";
import type { PaperDoc } from "./Paper";

export type InvoiceRow = {
  id: string; number: string; order_id: string | null; quote_number: number | null; customer_name: string; total: number; issued_at: string; issued_name: string | null;
  printed_at: string | null; cancelled_at: string | null; cancel_reason: string | null; booked_at: string | null; allocation: string | null;
};
type Kept = {
  name: string; address: string; city: string; phone: string; vat: string; agent: string; total: number; discount: number; discount_percent: number; before_vat: number; vat_sum: number; vat_percent: number;
  allocation: string | null; maker: string | null; lines: { key: string | number; code: string; name: string; quantity: number; gross: number; net: number; total: number }[];
};
export type Invoice = InvoiceRow & { doc: Kept };
export type Buyer = { name: string; address: string; city: string; phone: string; vat: string };
/** Above this sum before VAT the buyer needs an allocation number (since 1.6.2026). */
export const ALLOCATION_FROM = 5000;

const SAY: Record<string, string> = {
  PAPER_FORBIDDEN: "רק מנהל יכול להוציא חשבונית.",
  PAPER_NOT_OPEN: "עוד לא נקבע מאיזה מספר מתחילות החשבוניות.",
  PAPER_ALREADY_OPEN: "כבר יצאה חשבונית מהאתר, ואי אפשר לשנות את המספר הראשון.",
  PAPER_NO_CUSTOMER: "צריך לכתוב את שם הלקוח.",
  PAPER_BAD_ALLOCATION: "מספר ההקצאה לא תקין: רק ספרות.",
  PAPER_NOT_FOUND: "ההזמנה לא נמצאה.",
  PAPER_CANCELLED_QUOTE: "ההצעה בוטלה, ואי אפשר להוציא עליה חשבונית.",
  PAPER_NO_LINES: "המוצרים של ההצעה הזאת לא נמצאים באתר, ולכן אי אפשר להוציא חשבונית.",
  PAPER_NO_SUM: "הסכום הוא אפס, ואי אפשר להוציא חשבונית.",
  PAPER_CHANGED: "הסכום השתנה מאז שהדף נפתח. רעננו את הדף ובדקו שוב. לא יצאה חשבונית.",
  PAPER_ALLOCATION: "מעל 5,000 ₪ לפני מע״מ צריך מספר הקצאה.",
  PAPER_BAD_INPUT: "משהו שנכתב לא תקין. בדקו ונסו שוב.",
};
export type Answer<T> = { ok: true; data: T } | { ok: false; say: string; code: string };
async function ask<T>(name: string, args: Record<string, unknown>): Promise<Answer<T>> {
  const { data, error } = await supabase.rpc(name, args);
  if (!error) return { ok: true, data: data as T };
  const code = /PAPER_[A-Z_]+/.exec(error.message)?.[0] ?? "";
  return { ok: false, code, say: SAY[code] ?? "אין תשובה מהשרת. בדקו את החיבור ונסו שוב. אם החשבונית כבר יצאה, היא תופיע כאן ולא תצא פעם שנייה." };
}
export const invoiceOf = (order: string | null, quote: number | null) => ask<Invoice | null>("paper_of", { p_order: order, p_quote: quote });
export const issue = (order: string | null, quote: number | null, total: number, buyer: Buyer, allocation: string, without: boolean) =>
  ask<Invoice>("paper_issue", { p_order: order, p_quote: quote, p_total: total, p_customer: buyer, p_allocation: allocation.trim() || null, p_without: without });
export const openSeries = (start: number, prefix: string) => ask<unknown>("paper_open", { p_start: start, p_prefix: prefix });
export const markInvoice = (id: string, what: "printed" | "booked" | "unbooked" | "cancel", reason?: string) => ask<InvoiceRow>("paper_mark", { p_id: id, p_what: what, p_reason: reason ?? null });
export const allInvoices = () => ask<InvoiceRow[]>("papers_list", {});

const day = (at: string) => new Date(at).toLocaleDateString("en-GB", { timeZone: "Asia/Jerusalem", day: "2-digit", month: "2-digit", year: "numeric" });
const c = (n: number) => Math.round(Number(n) * 100);
/** The first print is the original, every later one a copy. */
export function invoicePaper(x: Invoice): PaperDoc {
  const d = x.doc;
  return {
    title: "חשבונית מס", number: x.number, stamp: x.cancelled_at ? "מבוטלת" : x.printed_at ? "העתק" : "מקור", name: d.name, address: d.address, city: d.city, agent: d.agent, phone: d.phone, vatId: d.vat, ref: "",
    day: day(x.issued_at), time: new Date(x.issued_at).toLocaleTimeString("he-IL", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit" }), balance: "", payDay: day(x.issued_at), note: "", maker: d.maker ?? "", allocation: d.allocation ?? "",
    lines: d.lines.map((l) => ({ key: String(l.key), code: l.code, name: l.name, quantity: Number(l.quantity), gross: Number(l.gross), discount: Number(l.gross) ? (1 - l.net / l.gross) * 100 : 0, net: Number(l.net), total: c(l.total) })),
    sum: c(d.total) + c(d.discount), discountPercent: Number(d.discount_percent), discount: c(d.discount), pay: c(d.total), beforeVat: c(d.before_vat), vat: c(d.vat_sum), vatPercent: Number(d.vat_percent),
  };
}
