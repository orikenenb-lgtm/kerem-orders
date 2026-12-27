// "הורדת גיבוי לאקסל", the file: one sheet for each kind of data, and a first
// sheet that says from when it is and how many rows each one has.
//
// Import this module dynamically (`await import(...)`): it pulls exceljs (~1 MB).

import ExcelJS from "exceljs";
import type { Backup, Row } from "./backup";

type Col = { header: string; width: number; value: (r: Row) => unknown; kind?: "money" | "number" | "date" | "day" };
const FORMAT = { money: "#,##0.00", number: "#,##0.##", date: "dd/mm/yyyy hh:mm", day: "dd/mm/yyyy" };

const HEAD: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD1C4E9" } };
const STATUS: Record<string, string> = { new: "התקבלה", processing: "בטיפול", done: "הושלמה", cancelled: "בוטלה" };
const PICK: Record<string, string> = { new: "", picking: "בליקוט", picked: "לוקט", packed: "נארז", delivered: "נמסר" };
const yesNo = (v: unknown) => (v ? "כן" : "לא");

/** Always a string, never an object: exceljs makes a formula only out of an object, so "=1+1" in a name stays the text that it is. */
function text(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  // Characters that an .xlsx may not hold (one of them and Excel calls the whole file broken), and the longest cell.
  return s.slice(0, 32_000).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|\p{Cs}/gu, "");
}
function number(v: unknown): number | null {
  const n = v === null || v === undefined || v === "" ? NaN : Number(v);
  return Number.isFinite(n) ? n : null;
}
/** Excel has no time zones: the clock on this phone is what the cell shows. */
function local(v: unknown): Date | null {
  const d = v ? new Date(v as string) : null;
  if (!d || Number.isNaN(d.getTime())) return null;
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()));
}
const day = (v: unknown): Date | null => (/^\d{4}-\d{2}-\d{2}/.test(String(v ?? "")) ? new Date(`${String(v).slice(0, 10)}T00:00:00Z`) : null);

function addSheet(wb: ExcelJS.Workbook, name: string, cols: Col[], rows: Row[]) {
  const ws = wb.addWorksheet(name, {
    views: [{ rightToLeft: true, state: "frozen", ySplit: 1 }],
    pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  // Text is marked as text ("@"): a long barcode keeps its digits and its leading zero, also after somebody edits the cell.
  ws.columns = cols.map((c) => ({ width: c.width, style: { numFmt: c.kind ? FORMAT[c.kind] : "@" } }));
  const head = ws.addRow(cols.map((c) => c.header));
  head.font = { bold: true };
  head.eachCell((c) => { c.fill = HEAD; });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  for (const r of rows) {
    ws.addRow(cols.map((c) => {
      const v = c.value(r);
      return c.kind === "money" || c.kind === "number" ? number(v) : c.kind === "date" ? local(v) : c.kind === "day" ? day(v) : text(v);
    }));
  }
}

const newest = (key: string) => (a: Row, b: Row) => String(b[key] ?? "").localeCompare(String(a[key] ?? ""));
const byName = (a: Row, b: Row) => String(a.name ?? "").localeCompare(String(b.name ?? ""), "he");
/** A customer without a card in Rivhit yet stands in the order itself. */
const fresh = (o: Row) => (o.new_customer ?? {}) as Row;
const customerOf = (o: Row) => o.customer_name || fresh(o).name || o.business_name || o.contact_name;

export function buildBackupWorkbook(b: Backup): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = "כרם טויס";
  wb.title = "גיבוי";
  wb.created = b.at;

  const orders = [...b.orders].sort(newest("created_at"));
  const place = new Map(orders.map((o, i) => [o.id, i]));
  const orderOf = new Map(orders.map((o) => [o.id, o]));
  const orderLines = [...b.orderLines].sort((x, y) => (place.get(x.order_id) ?? 0) - (place.get(y.order_id) ?? 0) || String(x.created_at ?? "").localeCompare(String(y.created_at ?? "")));
  const order = (l: Row) => orderOf.get(l.order_id) ?? {};

  const parts: [string, Col[], Row[]][] = [
    ["הזמנות", [
      { header: "תאריך", width: 17, value: (o) => o.created_at, kind: "date" },
      { header: "לקוח", width: 32, value: customerOf },
      { header: "מספר לקוח ברווחית", width: 18, value: (o) => o.rivhit_customer_id },
      { header: "איש קשר", width: 22, value: (o) => o.contact_name },
      { header: "טלפון", width: 15, value: (o) => o.contact_phone || fresh(o).phone },
      { header: "אימייל", width: 26, value: (o) => o.contact_email },
      { header: "סכום", width: 12, value: (o) => o.total, kind: "money" },
      { header: "מצב", width: 11, value: (o) => STATUS[String(o.status)] ?? o.status },
      { header: "מסמך ברווחית", width: 15, value: (o) => o.rivhit_doc_id || "עוד לא נכנסה" },
      { header: "הערה", width: 40, value: (o) => o.note },
      { header: "מזהה הזמנה", width: 38, value: (o) => o.id },
    ], orders],
    ["שורות הזמנה", [
      { header: "תאריך", width: 17, value: (l) => order(l).created_at, kind: "date" },
      { header: "לקוח", width: 32, value: (l) => customerOf(order(l)) },
      { header: "מוצר", width: 44, value: (l) => l.product_name },
      { header: "מק\"ט", width: 17, value: (l) => l.product_sku },
      { header: "כמות", width: 9, value: (l) => l.quantity, kind: "number" },
      { header: "מחיר ליחידה", width: 13, value: (l) => l.unit_price, kind: "money" },
      { header: "סה״כ שורה", width: 13, value: (l) => Math.round((Number(l.quantity) || 0) * (Number(l.unit_price) || 0) * 100) / 100, kind: "money" },
      { header: "מזהה הזמנה", width: 38, value: (l) => l.order_id },
    ], orderLines],
    ["לקוחות", [
      { header: "מספר ברווחית", width: 14, value: (c) => c.rivhit_id },
      { header: "שם", width: 36, value: (c) => c.name },
      { header: "עיר", width: 16, value: (c) => c.city },
      { header: "טלפון", width: 16, value: (c) => c.phone },
      { header: "אימייל", width: 28, value: (c) => c.email },
      { header: "ח״פ / עוסק", width: 14, value: (c) => c.vat_number },
      { header: "הנחה %", width: 10, value: (c) => c.discount_percent, kind: "number" },
      { header: "פעיל", width: 8, value: (c) => yesNo(c.is_active) },
    ], [...b.customers].sort(byName)],
    ["מוצרים", [
      { header: "מספר ברווחית", width: 14, value: (p) => p.rivhit_id },
      { header: "שם", width: 46, value: (p) => p.name },
      { header: "מק\"ט", width: 17, value: (p) => p.sku },
      { header: "ברקוד", width: 17, value: (p) => p.barcode },
      { header: "קטגוריה", width: 20, value: (p) => p.category },
      { header: "מחיר ברווחית", width: 13, value: (p) => p.price, kind: "money" },
      { header: "מחיר באתר", width: 13, value: (p) => b.sitePrices.get(String(p.id)) ?? p.price, kind: "money" },
      { header: "מלאי", width: 9, value: (p) => p.stock_quantity, kind: "number" },
      { header: "מוצג באתר", width: 11, value: (p) => yesNo(p.is_active) },
      { header: "כמות בקרטון", width: 12, value: (p) => p.carton_qty, kind: "number" },
      { header: "מינימום להזמנה", width: 15, value: (p) => p.min_order_qty, kind: "number" },
      { header: "קפיצות", width: 9, value: (p) => p.order_step, kind: "number" },
      // What is sold first. 6,800 old products of Rivhit stand after it.
    ], [...b.products].sort((x, y) => Number(!!y.is_active) - Number(!!x.is_active) || byName(x, y))],
    ["הצעות מחיר", [
      { header: "מספר", width: 10, value: (q) => q.number },
      { header: "תאריך", width: 12, value: (q) => q.doc_date, kind: "day" },
      { header: "לקוח", width: 36, value: (q) => q.customer_name },
      { header: "מספר לקוח ברווחית", width: 18, value: (q) => q.customer_id },
      { header: "טלפון", width: 16, value: (q) => q.phone },
      { header: "סכום", width: 12, value: (q) => q.amount, kind: "money" },
      { header: "מצב", width: 16, value: (q) => (q.replaced_by ? `הוחלפה ב-${q.replaced_by}` : q.is_cancelled ? "מבוטלת" : q.is_closed ? "סגורה" : "פתוחה") },
      { header: "ליקוט", width: 10, value: (q) => PICK[String(q.pick_status)] ?? q.pick_status },
      { header: "הערה", width: 36, value: (q) => q.note },
      { header: "השורות בגיבוי", width: 14, value: (q) => (q.line_count === null || q.line_count === undefined ? "רק ברווחית" : "כן") },
    ], b.quotes],
    ["שורות הצעות", [
      { header: "מספר הצעה", width: 12, value: (l) => l.number },
      { header: "לקוח", width: 32, value: (l) => l.customer_name },
      { header: "שורה", width: 8, value: (l) => l.line, kind: "number" },
      { header: "מוצר", width: 44, value: (l) => l.description },
      { header: "מק\"ט", width: 17, value: (l) => l.catalog_number },
      { header: "כמות", width: 9, value: (l) => l.quantity, kind: "number" },
      { header: "מחיר ליחידה", width: 13, value: (l) => l.price_nis, kind: "money" },
      { header: "סה״כ שורה", width: 13, value: (l) => l.total_line, kind: "money" },
    ], b.quoteLines],
  ];

  const about = wb.addWorksheet("מידע", { views: [{ rightToLeft: true }] });
  about.columns = [{ width: 34 }, { width: 22 }];
  const line = (label: string, value: string | number | Date | null) => {
    const row = about.addRow([label, value]);
    row.getCell(2).alignment = { horizontal: "right" };
    if (value instanceof Date) row.getCell(2).numFmt = FORMAT.date;
    return row;
  };
  line("גיבוי של כרם טויס מ-", local(b.at)).font = { bold: true, size: 13 };
  line("מחירים, מלאי ולקוחות מרווחית, נכון ל-", local(b.syncedAt) ?? "לא ידוע");
  about.addRow([]);
  for (const [name, , rows] of parts) line(name, rows.length);
  about.addRow([]);
  about.addRow(["השורות של הצעה נמצאות כאן רק אם פתחו אותה פעם באתר. של האחרות הן רק ברווחית."]);
  about.addRow(["בקובץ יש שמות, טלפונים ומחירים. לשמור במקום פרטי ולא להעביר הלאה."]);

  for (const [name, cols, rows] of parts) addSheet(wb, name, cols, rows);
  return wb;
}

/** With the time: two backups of one day stand side by side. */
export function backupFileName(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `גיבוי-כרם-טויס-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.xlsx`;
}
