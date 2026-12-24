// Excel exports of the stock-count screen — manager only.
//
//   * one count  (inv_export_count): every counted line, grouped by category
//   * the whole stock (inv_export_stock): every product, grouped by category
//
// Each workbook: a right-to-left data sheet (header frozen, auto-filter),
// a bold header row before every category and a subtotal row after it, a
// grand total, and a "סיכום" sheet with one row per category.
//
// Prices are added ONLY when the RPC answered with_price = true, and cost
// columns ONLY when it answered with_cost = true — the server already nulls
// what the caller may not see; this module never adds a cost column on its own.
//
// Import this module dynamically (`await import(...)`): it pulls exceljs.

import ExcelJS from "exceljs";
import { categoryLabel, groupByCategory, itemsHe, lineStatusLabel, ymd } from "./inventory";

export type CountExportLine = {
  category: string | null;
  name: string;
  sku: string | null;
  barcode: string | null;
  rivhit_id: number | null;
  shown_on_site: boolean;
  before_qty: number | null;
  counted_qty: number;
  diff: number | null;
  sync_status: string | null;
  doc_number: string | null;
  counted_at: string | null;
  price: number | null;
  cost: number | null;
};

export type CountExport = {
  count: {
    id: string; status: string; mode: string | null; storage_name: string | null; note: string | null;
    created_at: string | null; approved_at: string | null; finished_at: string | null;
  };
  with_price: boolean;
  with_cost: boolean;
  lines: CountExportLine[];
};

export type StockExportProduct = {
  category: string | null;
  name: string;
  sku: string | null;
  barcode: string | null;
  rivhit_id: number | null;
  shown_on_site: boolean;
  stock: number | null;
  price: number | null;
  cost: number | null;
};

export type StockExport = {
  with_price: boolean;
  with_cost: boolean;
  generated_at: string | null;
  products: StockExportProduct[];
};

/** One column of a data sheet. `sum` columns get a subtotal per category. */
type Col<T> = {
  header: string;
  width: number;
  value: (r: T) => string | number | null;
  text?: boolean;
  numFmt?: string;
  sum?: boolean;
};

const MONEY = "#,##0.00";
const INT = "#,##0";
const SIGNED = "+#,##0;-#,##0;0";

const num = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const round2 = (v: number) => Math.round(v * 100) / 100;
const yesNo = (b: boolean) => (b ? "כן" : "לא");

const CAT_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEDE7F6" } };
const SUB_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF5F5F5" } };
const TOTAL_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF3C4" } };
const HEAD_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD1C4E9" } };

function sheet(wb: ExcelJS.Workbook, name: string, widths: number[]): ExcelJS.Worksheet {
  const ws = wb.addWorksheet(name, {
    views: [{ rightToLeft: true, state: "frozen", ySplit: 1 }],
    pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  ws.columns = widths.map((w) => ({ width: w }));
  return ws;
}

function headerRow(ws: ExcelJS.Worksheet, headers: string[]) {
  const r = ws.addRow(headers);
  r.font = { bold: true, size: 12 };
  r.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  r.height = 24;
  r.eachCell((c) => { c.fill = HEAD_FILL; });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headers.length } };
}

/** Writes the grouped data sheet and returns the per-category sums (by column index). */
function writeGrouped<T>(
  ws: ExcelJS.Worksheet,
  cols: Col<T>[],
  rows: readonly T[],
  category: (r: T) => string | null | undefined,
  name: (r: T) => string | null | undefined,
): { category: string; items: number; sums: (number | null)[] }[] {
  headerRow(ws, cols.map((c) => c.header));
  const out: { category: string; items: number; sums: (number | null)[] }[] = [];
  const grand: (number | null)[] = cols.map((c) => (c.sum ? 0 : null));
  const styleCells = (row: ExcelJS.Row) => {
    cols.forEach((c, i) => {
      const cell = row.getCell(i + 1);
      if (c.text) cell.numFmt = "@";
      else if (c.numFmt) cell.numFmt = c.numFmt;
    });
  };

  for (const g of groupByCategory(rows, category, name)) {
    const head = ws.addRow([`קטגוריה: ${g.category} (${itemsHe(g.items.length)})`]);
    head.font = { bold: true, size: 12 };
    for (let i = 1; i <= cols.length; i++) head.getCell(i).fill = CAT_FILL;

    const sums: (number | null)[] = cols.map((c) => (c.sum ? 0 : null));
    for (const r of g.items) {
      const values = cols.map((c) => {
        const v = c.value(r);
        // Codes as TEXT: Excel would turn a long barcode into 7.29e+12 and drop leading zeros.
        return c.text ? (v === null || v === undefined ? "" : String(v)) : v;
      });
      const row = ws.addRow(values);
      styleCells(row);
      cols.forEach((c, i) => {
        const v = num(values[i]);
        if (c.sum && v !== null) sums[i] = round2((sums[i] ?? 0) + v);
      });
    }
    const sub = ws.addRow(cols.map((c, i) => (i === 0 ? `סה״כ ${g.category}` : c.sum ? sums[i] : null)));
    styleCells(sub);
    sub.getCell(1).numFmt = "General";
    sub.font = { bold: true };
    for (let i = 1; i <= cols.length; i++) sub.getCell(i).fill = SUB_FILL;
    sums.forEach((v, i) => { if (v !== null) grand[i] = round2((grand[i] ?? 0) + v); });
    out.push({ category: g.category, items: g.items.length, sums });
  }

  ws.addRow([]);
  const itemCount = out.reduce((n, g) => n + g.items, 0);
  const total = ws.addRow(cols.map((c, i) => (i === 0 ? `סה״כ כולל של כל הקטגוריות (${itemsHe(itemCount)})` : c.sum ? grand[i] : null)));
  styleCells(total);
  total.getCell(1).numFmt = "General";
  total.font = { bold: true, size: 13 };
  total.height = 26;
  total.eachCell({ includeEmpty: true }, (c) => {
    c.fill = TOTAL_FILL;
    c.border = { top: { style: "double" }, bottom: { style: "double" } };
  });
  return out;
}

/** The "סיכום" sheet: one row per category + a total row. */
function writeSummary<T>(
  wb: ExcelJS.Workbook,
  cols: Col<T>[],
  groups: { category: string; items: number; sums: (number | null)[] }[],
  info: string[],
) {
  const sumCols = cols.map((c, i) => ({ c, i })).filter((x) => x.c.sum);
  const ws = sheet(wb, "סיכום", [30, 12, ...sumCols.map(() => 18)]);
  headerRow(ws, ["קטגוריה", "מספר פריטים", ...sumCols.map((x) => x.c.header)]);
  const total = sumCols.map(() => 0);
  let items = 0;
  for (const g of groups) {
    items += g.items;
    const row = ws.addRow([g.category, g.items, ...sumCols.map((x, k) => {
      const v = g.sums[x.i] ?? 0;
      total[k] = round2(total[k] + v);
      return v;
    })]);
    row.getCell(2).numFmt = INT;
    sumCols.forEach((x, k) => { row.getCell(3 + k).numFmt = x.c.numFmt ?? INT; });
  }
  const t = ws.addRow(["סה״כ", items, ...total]);
  t.font = { bold: true };
  t.getCell(2).numFmt = INT;
  sumCols.forEach((x, k) => { t.getCell(3 + k).numFmt = x.c.numFmt ?? INT; });
  if (info.length) {
    ws.addRow([]);
    for (const line of info) ws.addRow([line]).font = { color: { argb: "FF555555" } };
  }
}

const when = (iso: string | null | undefined): string => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" });
};

/** The columns of a count export, for the given visibility. */
export function countColumns(data: Pick<CountExport, "with_price" | "with_cost" | "count">): Col<CountExportLine>[] {
  const cols: Col<CountExportLine>[] = [
    { header: "קטגוריה", width: 20, value: (l) => categoryLabel(l.category) },
    { header: "שם מוצר", width: 44, value: (l) => l.name },
    { header: "מק\"ט", width: 16, value: (l) => l.sku, text: true },
    { header: "ברקוד", width: 17, value: (l) => l.barcode, text: true },
    { header: "כמות לפני", width: 11, value: (l) => num(l.before_qty), numFmt: INT },
    { header: "נספר", width: 10, value: (l) => num(l.counted_qty), numFmt: INT, sum: true },
    { header: "הפרש", width: 10, value: (l) => num(l.diff), numFmt: SIGNED, sum: true },
    { header: "מצב", width: 16, value: (l) => lineStatusLabel(l.sync_status, data.count.status) },
    { header: "מוצג באתר", width: 11, value: (l) => yesNo(!!l.shown_on_site) },
  ];
  if (data.with_price === true) {
    cols.push({ header: "מחיר מכירה", width: 12, value: (l) => num(l.price), numFmt: MONEY });
    cols.push({
      header: "שווי נספר במכירה", width: 16, numFmt: MONEY, sum: true,
      value: (l) => { const q = num(l.counted_qty); const pr = num(l.price); return q === null || pr === null ? null : round2(q * pr); },
    });
  }
  if (data.with_cost === true) {
    cols.push({ header: "מחיר עלות", width: 12, value: (l) => num(l.cost), numFmt: MONEY });
    cols.push({
      header: "שווי נספר בעלות", width: 16, numFmt: MONEY, sum: true,
      value: (l) => { const q = num(l.counted_qty); const c = num(l.cost); return q === null || c === null ? null : round2(q * c); },
    });
    cols.push({
      header: "שווי הפרש בעלות", width: 16, numFmt: MONEY, sum: true,
      value: (l) => { const d = num(l.diff); const c = num(l.cost); return d === null || c === null ? null : round2(d * c); },
    });
  }
  return cols;
}

/** The columns of a full-stock export, for the given visibility. */
export function stockColumns(data: Pick<StockExport, "with_price" | "with_cost">): Col<StockExportProduct>[] {
  const cols: Col<StockExportProduct>[] = [
    { header: "קטגוריה", width: 20, value: (p) => categoryLabel(p.category) },
    { header: "שם", width: 44, value: (p) => p.name },
    { header: "מק\"ט", width: 16, value: (p) => p.sku, text: true },
    { header: "ברקוד", width: 17, value: (p) => p.barcode, text: true },
    { header: "מלאי", width: 10, value: (p) => num(p.stock), numFmt: INT, sum: true },
    { header: "מוצג באתר", width: 11, value: (p) => yesNo(!!p.shown_on_site) },
  ];
  if (data.with_price === true) {
    cols.push({ header: "מחיר מכירה", width: 12, value: (p) => num(p.price), numFmt: MONEY });
    cols.push({
      header: "שווי מלאי במכירה", width: 16, numFmt: MONEY, sum: true,
      value: (p) => { const q = num(p.stock); const pr = num(p.price); return q === null || pr === null ? null : round2(q * pr); },
    });
  }
  if (data.with_cost === true) {
    cols.push({ header: "מחיר עלות", width: 12, value: (p) => num(p.cost), numFmt: MONEY });
    cols.push({
      header: "שווי מלאי בעלות", width: 16, numFmt: MONEY, sum: true,
      value: (p) => { const s = num(p.stock); const c = num(p.cost); return s === null || c === null ? null : round2(s * c); },
    });
  }
  return cols;
}

export function buildCountWorkbook(data: CountExport): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = "כרם טויס";
  wb.title = "ספירת מלאי";
  const cols = countColumns(data);
  const ws = sheet(wb, "ספירה", cols.map((c) => c.width));
  const groups = writeGrouped(ws, cols, data.lines ?? [], (l) => l.category, (l) => l.name);
  const c = data.count;
  writeSummary(wb, cols, groups, [
    `ספירה מ-${when(c.created_at)}${c.storage_name ? ` · ${c.storage_name}` : ""}${c.mode === "simulation" ? " · סימולציה" : ""}`,
    ...(c.approved_at ? [`אושרה ${when(c.approved_at)}`] : []),
    ...(c.note ? [`הערה: ${c.note}`] : []),
    ...((data.lines ?? []).some((l) => l.before_qty === null || l.before_qty === undefined) ? ["פריטים בלי ״כמות לפני״ לא אומתו מול רווחית, וההפרש שלהם לא נכלל בסיכום."] : []),
  ]);
  return wb;
}

export function buildStockWorkbook(data: StockExport): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = "כרם טויס";
  wb.title = "מלאי מלא";
  const cols = stockColumns(data);
  const ws = sheet(wb, "מלאי", cols.map((c) => c.width));
  const groups = writeGrouped(ws, cols, data.products ?? [], (p) => p.category, (p) => p.name);
  writeSummary(wb, cols, groups, data.generated_at ? [`נכון ל-${when(data.generated_at)}`] : []);
  return wb;
}

export const countFileName = (d: Date = new Date()) => `ספירת-מלאי-${ymd(d)}.xlsx`;
export const stockFileName = (d: Date = new Date()) => `מלאי-מלא-${ymd(d)}.xlsx`;

/** Hand a workbook to the browser as a download. */
export async function downloadWorkbook(wb: ExcelJS.Workbook, fileName: string): Promise<void> {
  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
