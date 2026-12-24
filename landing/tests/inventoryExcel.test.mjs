// Unit tests for lib/inventoryExcel.ts (stock-count Excel exports) — plain node.
//
// Same trick as collectionExcel.test.mjs: the TS sources (inventoryExcel.ts and
// the lib/inventory.ts it imports) are transpiled into a temp dir INSIDE tests/
// so the bare `exceljs` import resolves against landing/node_modules. Each
// workbook is written to an .xlsx buffer and read back with exceljs, so the
// assertions are about the real file, not the in-memory object.
import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../node_modules/typescript/lib/typescript.js";
import ExcelJS from "exceljs";

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(here, "invxl-"));

let n = 0;
const at = async (name, fn) => { await fn(); n++; console.log("✓", name); };
const transpile = (file) => ts.transpileModule(readFileSync(join(here, "..", "lib", file), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;

try {
  writeFileSync(join(tmp, "inventory.mjs"), transpile("inventory.ts"));
  writeFileSync(join(tmp, "inventoryExcel.mjs"), transpile("inventoryExcel.ts").replace(/from "\.\/inventory"/g, 'from "./inventory.mjs"'));
  const x = await import(pathToFileURL(join(tmp, "inventoryExcel.mjs")).href);

  const roundTrip = async (wb) => {
    const back = new ExcelJS.Workbook();
    await back.xlsx.load(await wb.xlsx.writeBuffer());
    return back;
  };
  const rowsOf = (ws) => {
    const out = [];
    ws.eachRow({ includeEmpty: false }, (r) => out.push(r.values.slice(1)));
    return out;
  };
  const header = (ws) => ws.getRow(1).values.slice(1);

  const COUNT = {
    count: { id: "c1", status: "done", mode: "simulation", storage_name: "מחסן ראשי", note: "מדפים 1-4", created_at: "2026-11-24T09:00:00Z", approved_at: "2026-11-24T10:00:00Z", finished_at: null },
    with_price: true,
    with_cost: true,
    lines: [
      { category: "רכבים", name: "רובוט מכונית", sku: "6928810168960", barcode: "0071234567892", rivhit_id: 5001, shown_on_site: true, before_qty: 40, counted_qty: 42, diff: 2, sync_status: "done", doc_number: "SIM-1", counted_at: "2026-11-24T09:01:00Z", price: 25.9, cost: 10 },
      { category: "בובות", name: "פרוזן בדיספלאי", sku: "6928817371677", barcode: null, rivhit_id: 5002, shown_on_site: true, before_qty: 120, counted_qty: 100, diff: -20, sync_status: "done", doc_number: "SIM-2", counted_at: "2026-11-24T09:02:00Z", price: 12, cost: 4.5 },
      { category: "רכבים", name: "מסוק מכבי אש", sku: "6924050751115", barcode: null, rivhit_id: 5006, shown_on_site: true, before_qty: 10, counted_qty: 50, diff: 40, sync_status: "done", doc_number: "SIM-3", counted_at: "2026-11-24T09:03:00Z", price: 30, cost: 12 },
      { category: "ניגמרים", name: "בובת ספוג ישנה", sku: "7290000099999", barcode: null, rivhit_id: 5007, shown_on_site: false, before_qty: 3, counted_qty: 1, diff: -2, sync_status: "done", doc_number: null, counted_at: "2026-11-24T09:04:00Z", price: 9, cost: null },
    ],
  };

  await at("count export with price + cost: RTL, frozen header, auto-filter, every column", async () => {
    const wb = await roundTrip(x.buildCountWorkbook(COUNT));
    assert.deepEqual(wb.worksheets.map((w) => w.name), ["ספירה", "סיכום"]);
    const ws = wb.getWorksheet("ספירה");
    assert.equal(ws.views[0].rightToLeft, true);
    assert.equal(ws.views[0].state, "frozen");
    assert.equal(ws.views[0].ySplit, 1);
    assert.ok(ws.autoFilter, "auto-filter set");
    assert.equal(wb.getWorksheet("סיכום").views[0].rightToLeft, true);
    assert.deepEqual(header(ws), ["קטגוריה", "שם מוצר", "מק\"ט", "ברקוד", "כמות לפני", "נספר", "הפרש", "מצב", "מוצג באתר", "מחיר מכירה", "שווי נספר במכירה", "מחיר עלות", "שווי נספר בעלות", "שווי הפרש בעלות"]);
    assert.equal(ws.getRow(1).font.bold, true);
  });

  await at("count export: grouped by category with a bold header and a subtotal per group", async () => {
    const wb = await roundTrip(x.buildCountWorkbook(COUNT));
    const rows = rowsOf(wb.getWorksheet("ספירה"));
    const firsts = rows.map((r) => r[0]);
    assert.deepEqual(firsts, [
      "קטגוריה",
      "קטגוריה: בובות (פריט אחד)", "בובות", "סה״כ בובות",
      "קטגוריה: ניגמרים (פריט אחד)", "ניגמרים", "סה״כ ניגמרים",
      "קטגוריה: רכבים (2 פריטים)", "רכבים", "רכבים", "סה״כ רכבים",
      "סה״כ כולל של כל הקטגוריות (4 פריטים)",
    ]);
    // Inside a category: by name (מסוק before רובוט).
    assert.equal(rows[8][1], "מסוק מכבי אש");
    assert.equal(rows[9][1], "רובוט מכונית");
    // Subtotal of רכבים: counted 92, diff 42, cost value 40*12 + 2*10 = 500.
    const sub = rows[10];
    assert.equal(sub[5], 92);
    assert.equal(sub[6], 42);
    assert.equal(sub[10], 2587.8, "sale value 42*25.9 + 50*30");
    assert.equal(sub[12], 1020, "cost value 42*10 + 50*12");
    assert.equal(sub[13], 500);
    // The hidden product: shown on site = לא, no cost → empty cost values, sale value still counted (1*9).
    assert.equal(rows[5][8], "לא");
    assert.equal(rows[5][10], 9);
    assert.equal(rows[5][11], undefined);
    assert.equal(rows[5][12], undefined);
    assert.equal(rows[5][13], undefined);
    // One line's values: רובוט מכונית 42 × 25.9 sale, 42 × 10 cost.
    assert.equal(rows[9][10], 1087.8);
    assert.equal(rows[9][12], 420);
    // Grand total (the very last row): counted 193, diff 20, sale 3796.8, cost 1470, diff value 410.
    const total = rows[11];
    assert.equal(total[5], 193);
    assert.equal(total[6], 20);
    assert.equal(total[10], 3796.8);
    assert.equal(total[12], 1470);
    assert.equal(total[13], 410);
    assert.equal(rows[rows.length - 1][0], "סה״כ כולל של כל הקטגוריות (4 פריטים)", "the total is the last row of the sheet");
    const ws = wb.getWorksheet("ספירה");
    assert.equal(ws.getRow(2).font.bold, true, "category header row is bold");
    assert.equal(ws.getRow(4).font.bold, true, "subtotal row is bold");
    // Codes are text: leading zeros survive.
    assert.equal(rows[9][3], "0071234567892");
    assert.equal(rows[9][2], "6928810168960");
    assert.equal(rows[9][7], "הושלם");
  });

  await at("count export: the סיכום sheet has one row per category and a total", async () => {
    const wb = await roundTrip(x.buildCountWorkbook(COUNT));
    const rows = rowsOf(wb.getWorksheet("סיכום"));
    assert.deepEqual(rows[0], ["קטגוריה", "מספר פריטים", "נספר", "הפרש", "שווי נספר במכירה", "שווי נספר בעלות", "שווי הפרש בעלות"]);
    assert.deepEqual(rows[1], ["בובות", 1, 100, -20, 1200, 450, -90]);
    assert.deepEqual(rows[2], ["ניגמרים", 1, 1, -2, 9, 0, 0]);
    assert.deepEqual(rows[3], ["רכבים", 2, 92, 42, 2587.8, 1020, 500]);
    assert.deepEqual(rows[4], ["סה״כ", 4, 193, 20, 3796.8, 1470, 410]);
    assert.ok(rows.some((r) => String(r[0]).includes("מחסן ראשי")), "count info listed");
  });

  await at("count export without cost: no cost column anywhere, even if the lines carry one", async () => {
    const wb = await roundTrip(x.buildCountWorkbook({ ...COUNT, with_cost: false }));
    const ws = wb.getWorksheet("ספירה");
    assert.deepEqual(header(ws), ["קטגוריה", "שם מוצר", "מק\"ט", "ברקוד", "כמות לפני", "נספר", "הפרש", "מצב", "מוצג באתר", "מחיר מכירה", "שווי נספר במכירה"]);
    for (const r of rowsOf(ws)) assert.ok(r.length <= 11, "no value past the sale-value column");
    assert.deepEqual(rowsOf(wb.getWorksheet("סיכום"))[0], ["קטגוריה", "מספר פריטים", "נספר", "הפרש", "שווי נספר במכירה"]);
    // The cost numbers (10, 4.5, 12) must not appear in any cell.
    const cells = rowsOf(ws).flat();
    assert.ok(!cells.includes(4.5));
  });

  await at("count export without price and cost: only the base columns", async () => {
    const wb = await roundTrip(x.buildCountWorkbook({ ...COUNT, with_price: false, with_cost: false }));
    assert.deepEqual(header(wb.getWorksheet("ספירה")), ["קטגוריה", "שם מוצר", "מק\"ט", "ברקוד", "כמות לפני", "נספר", "הפרש", "מצב", "מוצג באתר"]);
    assert.ok(!rowsOf(wb.getWorksheet("ספירה")).flat().includes(25.9));
  });

  await at("count export: an item that was not checked against Rivhit has no difference, and the summary says so", async () => {
    const lines = [COUNT.lines[0], { ...COUNT.lines[2], before_qty: null, diff: null, sync_status: "pending" }];
    const wb = await roundTrip(x.buildCountWorkbook({ ...COUNT, lines }));
    const rows = rowsOf(wb.getWorksheet("ספירה"));
    const open = rows.find((r) => r[1] === "מסוק מכבי אש");
    assert.equal(open[4], undefined); assert.equal(open[5], 50); assert.equal(open[6], undefined);
    assert.equal(rows.at(-1)[6], 2, "only the difference that is known");
    assert.equal(rows.at(-1)[5], 92);
    const note = (w) => rowsOf(w.getWorksheet("סיכום")).some((r) => String(r[0]).startsWith("פריטים בלי ״כמות לפני״ לא אומתו מול רווחית"));
    assert.equal(note(wb), true);
    assert.equal(note(await roundTrip(x.buildCountWorkbook(COUNT))), false);
  });

  await at("count export with a missing category and no lines", async () => {
    const wb = await roundTrip(x.buildCountWorkbook({ ...COUNT, lines: [{ ...COUNT.lines[0], category: null }] }));
    assert.equal(rowsOf(wb.getWorksheet("ספירה"))[1][0], "קטגוריה: ללא קטגוריה (פריט אחד)");
    const empty = await roundTrip(x.buildCountWorkbook({ ...COUNT, lines: [] }));
    assert.deepEqual(rowsOf(empty.getWorksheet("ספירה")).map((r) => r[0]), ["קטגוריה", "סה״כ כולל של כל הקטגוריות (0 פריטים)"]);
  });

  const STOCK = {
    with_price: true, with_cost: true, generated_at: "2026-11-29T08:00:00Z",
    products: [
      { category: "רכבים", name: "רובוט", sku: "A1", barcode: "0012", rivhit_id: 1, shown_on_site: true, stock: 10, price: 20, cost: 7.5 },
      { category: "בובות", name: "ברבי", sku: "B1", barcode: null, rivhit_id: 2, shown_on_site: true, stock: 4, price: 30, cost: 10 },
      { category: "בובות", name: "אנה", sku: "B2", barcode: null, rivhit_id: 3, shown_on_site: false, stock: 0, price: 30, cost: null },
    ],
  };

  await at("stock export: columns by visibility, grouped, subtotals, summary", async () => {
    const wb = await roundTrip(x.buildStockWorkbook(STOCK));
    assert.deepEqual(wb.worksheets.map((w) => w.name), ["מלאי", "סיכום"]);
    const ws = wb.getWorksheet("מלאי");
    assert.equal(ws.views[0].rightToLeft, true);
    assert.deepEqual(header(ws), ["קטגוריה", "שם", "מק\"ט", "ברקוד", "מלאי", "מוצג באתר", "מחיר מכירה", "שווי מלאי במכירה", "מחיר עלות", "שווי מלאי בעלות"]);
    const rows = rowsOf(ws);
    assert.deepEqual(rows.map((r) => r[0]), ["קטגוריה", "קטגוריה: בובות (2 פריטים)", "בובות", "בובות", "סה״כ בובות", "קטגוריה: רכבים (פריט אחד)", "רכבים", "סה״כ רכבים", "סה״כ כולל של כל הקטגוריות (3 פריטים)"]);
    assert.equal(rows[2][1], "אנה");
    assert.equal(rows[2][5], "לא");
    assert.equal(rows[4][4], 4);
    assert.equal(rows[4][7], 120, "sale value 4*30 + 0*30");
    assert.equal(rows[4][9], 40);
    assert.equal(rows[6][3], "0012");
    assert.equal(rows[8][4], 14);
    assert.equal(rows[8][7], 320);
    assert.equal(rows[8][9], 115);
    assert.deepEqual(rowsOf(wb.getWorksheet("סיכום")).slice(0, 4), [
      ["קטגוריה", "מספר פריטים", "מלאי", "שווי מלאי במכירה", "שווי מלאי בעלות"],
      ["בובות", 2, 4, 120, 40],
      ["רכבים", 1, 10, 200, 75],
      ["סה״כ", 3, 14, 320, 115],
    ]);
    const noCost = await roundTrip(x.buildStockWorkbook({ ...STOCK, with_cost: false }));
    assert.deepEqual(header(noCost.getWorksheet("מלאי")), ["קטגוריה", "שם", "מק\"ט", "ברקוד", "מלאי", "מוצג באתר", "מחיר מכירה", "שווי מלאי במכירה"]);
    assert.ok(!rowsOf(noCost.getWorksheet("מלאי")).flat().includes(7.5));
    const bare = await roundTrip(x.buildStockWorkbook({ ...STOCK, with_price: false, with_cost: false }));
    assert.deepEqual(header(bare.getWorksheet("מלאי")), ["קטגוריה", "שם", "מק\"ט", "ברקוד", "מלאי", "מוצג באתר"]);
  });

  await at("file names carry the date", async () => {
    const d = new Date(2026, 10, 29);
    assert.equal(x.countFileName(d), "ספירת-מלאי-2026-11-29.xlsx");
    assert.equal(x.stockFileName(d), "מלאי-מלא-2026-11-29.xlsx");
  });

  console.log(`\n${n} inventory excel tests passed`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
