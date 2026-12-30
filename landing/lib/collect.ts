// What customers owe and bought (supabase/2026-12-collect.sql): the shapes, and the words around the numbers.
// The numbers are Rivhit's, read some time ago. So every screen says from when, and what was never read is "unknown" and
// never 0. No network and no React here: tests/collectPages.test.mjs runs this file.

import { whenHe } from "./finished";
import { ils, num } from "./ui";

type Part = { ok_at: string | null; tried_at: string | null; error: string | null; held: { count: number; sum: number; before_count: number; before_sum: number; at: string } | null };
export type CollectState = {
  enabled: boolean;
  /** Five customers were compared with Rivhit's own screen. */
  checked: boolean;
  running: boolean; months: number; months_read: number; lines_left: number;
  parts: Record<"types" | "debts" | "balances" | "docs" | "receipts" | "lines" | "pnl", Part>;
};
export type Debtor = { customer_id: number; name: string; city: string; phone: string; debt: number; docs: number; late: number; late_since: string | null; late_days: number | null; card_balance: number | null; /** null = not all his invoices were read. */ bought?: number | null; paid?: number | null };
export type Debts = { state: CollectState; today: string; total: number | null; late: number | null; in_credit: { count: number; sum: number } | null; customers: Debtor[] | null; /** Of those who owe. debt = before + bought − paid. */ bought?: number | null; paid?: number | null; before?: number | null; /** Cards marked as not active in Rivhit: not in the total. */ old?: { count: number; sum: number } | null };
export type OpenDoc = { type: number; type_name: string | null; number: number | null; issued: string | null; due: string | null; total: number; paid: number; balance: number; late_days: number | null };
export type Purchase = { type: number; type_name: string; number: number; date: string; amount: number; cancelled: boolean; lines: number | null; /** What is left to pay of it: 0 = paid, null = not known, or nothing to pay (a credit, a cancelled one). */ left?: number | null };
export type Bought = { item: number; name: string; sku: string; price: number; quantity: number; date: string; units: number; times: number; picture_link: string | null; rotation_override: number | null; on_site: boolean };
export type CustomerSheet = {
  state: CollectState; today: string; card: { id: number; name: string; city: string; phone: string; active: boolean };
  debt: number | null; /** Since January 2025, less his credits. null = not all of it was read. */ bought?: number | null; paid?: number | null; /** Open from before that. */ before?: number | null; /** false: Rivhit does not know which invoices he paid. */ exact?: boolean | null; card_balance: number | null; open: OpenDoc[] | null;
  purchases: Purchase[]; purchases_total: number; year: number; products: Bought[];
  receipts: { number: number; date: string; amount: number }[]; quotes: { number: number | null; date: string | null; amount: number }[];
};
export type DocLine = { line: number; item: number; name: string; sku: string; quantity: number; price: number; total: number };
export type Reports = {
  state: CollectState; today: string; months: { month: string; amount: number | null; docs: number | null }[]; total: number | null; missing_lines: number;
  customers: { id: number; name: string; amount: number; docs: number }[];
  products: { item: number; name: string; units: number; amount: number; customers: number; picture_link: string | null; rotation_override: number | null }[];
  pnl: { year: number; groups: { code: number; name: string; balance: number }[] }[] | null;
};

export type Settled = "paid" | "part" | "open";
/** null = nothing is said beside it. */
export const settled = (p: Pick<Purchase, "amount" | "left">): Settled | null => (p.left === null || p.left === undefined ? null : p.left <= 0 ? "paid" : p.left < p.amount ? "part" : "open");

export type QuoteRow = { number: number | null; date: string | null; amount: number; /** Quotes of the same day with the same sum. */ twins: number[] };
/** Rivhit holds some quotes twice, seconds apart. They stand in one row, with both numbers. */
export function withTwins(rows: CustomerSheet["quotes"]): QuoteRow[] {
  const out: QuoteRow[] = [], first = new Map<string, QuoteRow>();
  for (const r of rows) {
    const key = `${r.date}/${r.amount}`, same = r.number === null || !(Number(r.amount) > 0) ? undefined : first.get(key);
    if (same) { same.twins.push(r.number!); continue; }
    const row = { ...r, twins: [] };
    out.push(row);
    if (r.number !== null) first.set(key, row);
  }
  return out;
}

/** "2026-12-03" to "3.12.2026". Not through Date: this is a day in a book, and no moment. */
export const bookDay = (iso: string | null): string => { const [y, m, d] = (iso ?? "").split("-").map(Number); return d ? `${d}.${m}.${y}` : ""; };
const MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];
export const monthName = (iso: string): string => { const [y, m] = iso.split("-").map(Number); return `${MONTHS[m - 1]} ${y}`; };
/** From 60 days on (_collect_old_days in the database). Rivhit has no due dates here: each is the day of the invoice.
 *  "פתוח כבר 84 ימים", and from four months on in months. */
export const lateHe = (days: number): string => `פתוח כבר ${days < 120 ? `${num(days)} ימים` : `${num(Math.floor(days / 30))} חודשים`}`;
/** A quantity: 12, and 2.5 where Rivhit has a half. */
export const qty = (n: number): string => (Number.isInteger(Number(n)) ? num(Math.abs(Number(n))) : Math.abs(Number(n)).toLocaleString("he-IL"));

/** The first number in the field that can be called. Some cards hold two of them, or a word beside it. */
export function phoneOf(field: string | null): string | null {
  for (const m of (field ?? "").replace(/[\u200e\u200f\u202a-\u202e]/g, "").matchAll(/(?:\+?972|0)[\d\s\-–()]{7,14}/g)) {
    const local = m[0].replace(/\D/g, "").replace(/^9720?/, "0"), all = /^05\d{8}|^07\d{8}|^0[23489]\d{7}/.exec(local);
    if (all) return all[0];
  }
  return null;
}
/** Only a mobile phone has WhatsApp. Of two numbers, the mobile one. */
export function mobileOf(field: string | null): string | null {
  const parts = (field ?? "").split(/[/,;|\n]| ו/);
  return [field ?? "", ...parts].map(phoneOf).find((p) => p?.startsWith("05")) ?? null;
}

/** Rivhit's own balance of the card says something else than the open invoices: a payment that is on no invoice, mostly. */
export const differs = (debt: number, card: number | null): boolean => card !== null && Math.abs(Number(card) - Number(debt)) > 1;

/** The reminder. A person reads it and sends it himself. Without the sum when Rivhit has two of them. */
export function reminder(d: { debt: number; card_balance: number | null }, asOf: string | null): string {
  const day = asOf ? new Date(asOf).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric", year: "numeric" }) : "";
  const sum = differs(d.debt, d.card_balance) ? "יש עדיין יתרה פתוחה לתשלום" : `נשארו לתשלום ${ils(d.debt)}`;
  return `שלום, כאן כרם טויס.\nלפי הרישום אצלנו ${sum}${day ? ` (נכון ל־${day})` : ""}.\nאם כבר שילמתם, אפשר להתעלם מההודעה. תודה רבה ויום נעים!`;
}
export const whatsapp = (mobile: string, text: string): string => `https://wa.me/972${mobile.slice(1)}?text=${encodeURIComponent(text)}`;

export type Note = { tone: "plain" | "warn" | "bad"; text: string };
/** What stands above the numbers. `part`: whose time counts on this screen. */
export function notes(s: CollectState, part: "debts" | "docs", now: Date = new Date()): Note[] {
  const p = s.parts[part], out: Note[] = [];
  const failed = p.error && p.error !== "HELD"
    ? /^(HTTP|TIMEOUT|NETWORK|BAD_JSON|RATE_LIMITED)/.test(p.error) ? `רווחית לא ענתה בניסיון האחרון (${whenHe(p.tried_at, now)}).` : `הקריאה האחרונה מרווחית לא נקלטה (${whenHe(p.tried_at, now)}), וצריך לבדוק אותה.` : "";
  if (!p.ok_at) {
    out.push({ tone: "warn", text: `עוד אין כאן נתונים מרווחית, ולכן לא ידוע ${part === "debts" ? "כמה חייבים" : "מה נקנה"}. ${s.enabled ? "הם יופיעו אחרי הקריאה הראשונה." : "הקריאה מרווחית עוד לא הופעלה."}${failed ? ` ${failed}` : ""}` });
    return out;
  }
  out.push({ tone: "plain", text: `${part === "debts" ? "המספרים הם של רווחית" : "לפי חשבוניות ברווחית"}, נכון ל: ${whenHe(p.ok_at, now)}.${part === "debts" ? " תשלום שעוד לא נרשם שם מופיע כאן עדיין כחוב." : ""}` });
  if (failed) out.push({ tone: "warn", text: `${failed} מוצגים המספרים האחרונים שנקראו.` });
  if (!s.checked) out.push({ tone: "warn", text: "המספרים עוד לא הושוו למסך של רווחית. לא להסתמך עליהם עדיין." });
  if (part === "docs" && s.months_read < s.months) out.push({ tone: "warn", text: `הקניות הישנות עוד נקראות: ${num(s.months_read)} מתוך ${num(s.months)} חודשים.` });
  if (part === "docs" && s.lines_left > 0) out.push({ tone: "plain", text: `${s.lines_left === 1 ? "חשבונית אחת עוד בלי" : `${num(s.lines_left)} חשבוניות עוד בלי`} פירוט המוצרים. זה מתמלא לבד.` });
  return out;
}

/** The days of a report. `today`: "2026-12-27". */
export type Period = "12" | "month" | "year" | "last";
export const PERIODS: [Period, string][] = [["12", "12 חודשים"], ["month", "החודש"], ["year", "השנה"], ["last", "שנה שעברה"]];
export function periodDays(p: Period, today: string): { p_from: string; p_to: string } {
  const [y, m] = today.split("-").map(Number);
  if (p === "last") return { p_from: `${y - 1}-01-01`, p_to: `${y - 1}-12-31` };
  if (p === "year") return { p_from: `${y}-01-01`, p_to: today };
  if (p === "month") return { p_from: `${today.slice(0, 7)}-01`, p_to: today };
  return { p_from: m === 12 ? `${y}-01-01` : `${y - 1}-${String(m + 1).padStart(2, "0")}-01`, p_to: today };
}
export const todayIL = (now: Date = new Date()): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
