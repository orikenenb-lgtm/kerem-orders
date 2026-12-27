// Unit tests for the backup: lib/backup.ts (reading, all or nothing) and
// lib/backupExcel.ts (the file, written and read back). Run with `npm test`.
// A fake database with the limits of the real one; no network.
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ExcelJS from "exceljs";
import ts from "../node_modules/typescript/lib/typescript.js";

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(here, "backup-")); // here, so that "exceljs" is found
let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log("✓", name); };

try {
  for (const name of ["backup", "backupExcel"]) {
    writeFileSync(join(tmp, `${name}.mjs`), ts.transpileModule(readFileSync(join(here, "..", "lib", `${name}.ts`), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText);
  }
  const { readBackup, BackupError } = await import(pathToFileURL(join(tmp, "backup.mjs")).href);
  const { buildBackupWorkbook, backupFileName } = await import(pathToFileURL(join(tmp, "backupExcel.mjs")).href);

  const id = (i) => `id-${String(i).padStart(6, "0")}`;
  const many = (count, make) => Array.from({ length: count }, (_, i) => ({ id: id(i), ...make(i) }));

  /** `odd(name, times asked, query)`: an answer of its own. `most`: rows in one answer. */
  function fakeDb(data, { odd = () => undefined, most = 1000 } = {}) {
    const asked = {};
    const run = (name, q, answer) => {
      asked[name] = (asked[name] ?? 0) + 1;
      return odd(name, asked[name], q) ?? answer();
    };
    const from = (name) => {
      const q = { filters: [], limit: Infinity, key: null, up: true };
      const b = {
        select: (cols, o) => { q.count = o?.count === "exact"; return b; },
        is: (k, v) => { q.filters.push((r) => (r[k] ?? null) === v); return b; },
        eq: (k, v) => { q.filters.push((r) => r[k] === v); return b; },
        gt: (k, v) => { q.filters.push((r) => r[k] > v); return b; },
        order: (k, o) => { q.key = k; q.up = o?.ascending !== false; return b; },
        limit: (x) => { q.limit = x; return b; },
        abortSignal: () => b,
        then: (ok, no) => Promise.resolve().then(() => run(name, q, () => {
          const rows = (data[name] ?? []).filter((r) => q.filters.every((f) => f(r))).sort((x, y) => (x[q.key] < y[q.key] ? -1 : 1) * (q.up ? 1 : -1));
          return { data: rows.slice(0, Math.min(q.limit, most)), error: null, count: q.count ? rows.length : null };
        })).then(ok, no),
      };
      return b;
    };
    const rpc = (name, args) => {
      const p = Promise.resolve().then(() => run(name, args, () => {
        if (name === "is_manager") return { data: data.manager ?? true, error: null };
        if (name === "quotes_search") return { data: data.quotes.slice(args.p_offset, args.p_offset + Math.min(args.p_limit, 100)), error: null };
        if (name === "quote_get") return { data: { lines: data.lines[args.p_number] ?? null }, error: null };
        throw new Error(name);
      }));
      p.abortSignal = () => p;
      return p;
    };
    return { from, rpc, asked };
  }
  const quote = (i, more = {}) => ({ number: 90000 - i, customer_name: `לקוח ${i}`, doc_date: "2026-12-01", amount: 100 + i, line_count: null, pick_status: "new", is_closed: false, is_cancelled: false, ...more });
  const shop = () => ({
    orders: many(3, (i) => ({ status: "new", total: 10 * i, created_at: `2026-12-2${i}T08:30:00Z`, business_name: `עסק ${i}`, contact_phone: "0501234567", rivhit_doc_id: i === 0 ? 7001 : null })),
    order_items: many(2500, (i) => ({ order_id: id(i % 3), product_name: `מוצר ${i}`, product_sku: "0729000000001", quantity: 3, unit_price: 1.1 })),
    customers: many(1000, (i) => ({ rivhit_id: 300 + i, name: `כרטיס ${i}`, phone: "04-0000000", is_active: true })),
    products: many(7574, (i) => ({ rivhit_id: i, name: `צעצוע ${i}`, sku: "0729000000001", price: 5, stock_quantity: i % 9, is_active: i % 10 === 0 })),
    price_overrides: [{ id: id(1), product_id: id(10), user_id: null, price: 4.5 }, { id: id(2), product_id: id(20), user_id: "u", price: 1 }],
    rivhit_sync_runs: [{ id: id(1), status: "done", created_at: "2026-12-26T22:30:01Z", finished_at: "2026-12-26T22:30:20Z" }, { id: id(2), status: "error", created_at: "2026-12-27T10:00:00Z", finished_at: null }],
    quotes: Array.from({ length: 3633 }, (_, i) => quote(i, i < 2 ? { line_count: 2 } : {})),
    lines: { 90000: [{ line: 1, description: "בובה", catalog_number: "0012", quantity: 2, price_nis: 3, total_line: 6 }, { line: 2, description: "כדור", quantity: 1, price_nis: 4, total_line: 4 }], 89999: [] },
  });
  const failsAt = async (db, what) => {
    await assert.rejects(readBackup(db), (e) => { assert.ok(e instanceof BackupError, String(e)); assert.equal(e.what, what); return true; });
  };

  await test("everything is read, thousands of rows in pages", async () => {
    const db = fakeDb(shop());
    const said = [];
    const b = await readBackup(db, (t) => said.push(t));
    assert.deepEqual([b.orders.length, b.orderLines.length, b.customers.length, b.products.length, b.quotes.length, b.quoteLines.length], [3, 2500, 1000, 7574, 3633, 2]);
    assert.equal(new Set(b.products.map((p) => p.id)).size, 7574);
    assert.equal(new Set(b.quotes.map((q) => q.number)).size, 3633);
    assert.deepEqual([db.asked.products, db.asked.customers, db.asked.quote_get], [8, 1, 2]);
    assert.deepEqual([...b.sitePrices], [[id(10), 4.5]], "the price of one customer is not the price of the site");
    assert.equal(b.syncedAt, "2026-12-26T22:30:20Z");
    assert.equal(said.length, 4);
  });

  await test("a server that gives fewer rows than asked for is asked again, not believed", async () => {
    const b = await readBackup(fakeDb(shop(), { most: 700 }));
    assert.equal(b.products.length, 7574);
  });

  await test("one failure is tried again; two end it, with the name of the part, and never half a backup", async () => {
    const broken = { data: null, error: { message: "upstream" } };
    const once = await readBackup(fakeDb(shop(), { odd: (name, times) => (name === "products" && times === 3 ? broken : undefined) }));
    assert.equal(once.products.length, 7574);
    for (const [name, what] of [["orders", "ההזמנות"], ["order_items", "השורות של ההזמנות"], ["customers", "הלקוחות"], ["products", "המוצרים"], ["price_overrides", "המחירים"], ["quotes_search", "הצעות המחיר"], ["quote_get", "השורות של הצעות המחיר"], ["is_manager", "ההרשאה שלכם"]]) {
      await failsAt(fakeDb(shop(), { odd: (x, times) => (x === name && times >= 2 || x === name && name !== "products" ? broken : undefined) }), what);
    }
    // No network at all: the client throws.
    await failsAt(fakeDb(shop(), { odd: (name) => { if (name === "customers") throw new TypeError("Failed to fetch"); } }), "הלקוחות");
  });

  await test("fewer rows than the database counted: no file", async () => {
    await failsAt(fakeDb(shop(), { odd: (name, times) => (name === "products" && times > 3 ? { data: [], error: null, count: null } : undefined) }), "המוצרים");
    await failsAt(fakeDb(shop(), { odd: (name) => (name === "customers" ? { data: [], error: null, count: null } : undefined) }), "הלקוחות");
  });

  await test("whoever is no manager any more gets no file", async () => {
    await failsAt(fakeDb({ ...shop(), manager: false }), "ההרשאה שלכם");
  });

  await test("quotes: a new one that arrives meanwhile is no harm, one that disappears starts the reading again", async () => {
    const data = shop();
    const grows = await readBackup(fakeDb(data, { odd: (name, times) => { if (name === "quotes_search" && times === 6) data.quotes.unshift(quote(-1)); } }));
    assert.ok(grows.quotes.length >= 3633);
    const less = shop();
    const db = fakeDb(less, { odd: (name, times) => { if (name === "quotes_search" && times === 5) less.quotes.splice(3, 1); } });
    const b = await readBackup(db);
    assert.equal(b.quotes.length, 3632);
    assert.ok(less.quotes.every((q) => b.quotes.some((x) => x.number === q.number)));
    // Every time again: said, not hidden.
    const moving = shop();
    await failsAt(fakeDb(moving, { odd: (name) => { if (name === "quotes_search") moving.quotes.splice(3, 1); } }), "הצעות המחיר");
  });

  await test("an unknown last update is no reason to have no file, and a line of a newer order waits", async () => {
    const data = shop();
    data.order_items.push({ id: id(9999), order_id: "newer", product_name: "x", quantity: 1, unit_price: 1 });
    const b = await readBackup(fakeDb(data, { odd: (name) => (name === "rivhit_sync_runs" ? { data: null, error: { message: "x" } } : undefined) }));
    assert.deepEqual([b.syncedAt, b.orderLines.length], [null, 2500]);
  });

  /** The file as Excel gets it: written, and read again. */
  async function file(backup) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await buildBackupWorkbook(backup).xlsx.writeBuffer());
    return wb;
  }
  const column = (ws, header) => { const at = ws.getRow(1).values.indexOf(header); assert.ok(at > 0, header); return (row) => ws.getRow(row).getCell(at); };

  await test("the file: a sheet for each part, right to left, the newest order first, codes as text", async () => {
    const wb = await file(await readBackup(fakeDb(shop())));
    assert.deepEqual(wb.worksheets.map((w) => w.name), ["מידע", "הזמנות", "שורות הזמנה", "לקוחות", "מוצרים", "הצעות מחיר", "שורות הצעות"]);
    assert.ok(wb.worksheets.every((w) => w.views[0].rightToLeft));
    assert.deepEqual(wb.worksheets.slice(1).map((w) => w.rowCount - 1), [3, 2500, 1000, 7574, 3633, 2]);
    const orders = wb.getWorksheet("הזמנות");
    assert.deepEqual([2, 3, 4].map((r) => column(orders, "לקוח")(r).value), ["עסק 2", "עסק 1", "עסק 0"]);
    assert.deepEqual([2, 4].map((r) => column(orders, "מסמך ברווחית")(r).value), ["עוד לא נכנסה", "7001"]);
    assert.ok(column(orders, "תאריך")(2).value instanceof Date);
    const lines = wb.getWorksheet("שורות הזמנה");
    assert.deepEqual([column(lines, "לקוח")(2).value, column(lines, "סה״כ שורה")(2).value, column(lines, 'מק"ט')(2).value], ["עסק 2", 3.3, "0729000000001"]);
    const products = wb.getWorksheet("מוצרים");
    const names = column(products, "שם");
    let row = 2;
    while (names(row).value !== "צעצוע 10") row++;
    assert.deepEqual([column(products, "מחיר ברווחית")(row).value, column(products, "מחיר באתר")(row).value, column(products, "מוצג באתר")(row).value], [5, 4.5, "כן"]);
    assert.equal(column(products, 'מק"ט')(row).numFmt, "@");
    const quotes = wb.getWorksheet("הצעות מחיר");
    assert.deepEqual([2, 4].map((r) => column(quotes, "השורות בגיבוי")(r).value), ["כן", "רק ברווחית"]);
  });

  await test("text never becomes a formula, and no character breaks the file", async () => {
    const data = shop();
    const nasty = ["=1+1", "+972", "-5", "@SUM(A1)", '=HYPERLINK("http://x","y")', "a\u0000b\u000bc", "\ud800x", "😀 בובה", "x".repeat(40_000), { formula: "1+1", result: 2 }];
    data.orders = many(nasty.length, (i) => ({ status: "new", total: 1, created_at: `2026-12-01T08:00:${59 - i}Z`, business_name: "ב", note: nasty[i] }));
    data.order_items = [];
    data.products = many(1, () => ({ name: "=cmd|x", sku: "=2", barcode: null, price: "7.50", stock_quantity: null, is_active: true }));
    const wb = await file(await readBackup(fakeDb(data)));
    const note = column(wb.getWorksheet("הזמנות"), "הערה");
    assert.deepEqual(nasty.map((_, i) => note(i + 2).value).map((v) => (v.length > 100 ? v.length : v)), ["=1+1", "+972", "-5", "@SUM(A1)", '=HYPERLINK("http://x","y")', "abc", "x", "😀 בובה", 32_000, '{"formula":"1+1","result":2}']);
    wb.eachSheet((ws) => ws.eachRow((r) => r.eachCell((c) => assert.ok(!c.formula && c.type !== ExcelJS.ValueType.Formula && c.type !== ExcelJS.ValueType.Hyperlink, `${ws.name} ${c.address}`))));
    const products = wb.getWorksheet("מוצרים");
    assert.deepEqual([column(products, "שם")(2).value, column(products, "מחיר ברווחית")(2).value, column(products, "מלאי")(2).value], ["=cmd|x", 7.5, null]);
  });

  await test("a customer without a card in Rivhit is in the file under the name in the order", async () => {
    const data = shop();
    data.orders = many(1, () => ({ status: "new", total: 1, created_at: "2026-12-01T08:00:00Z", customer_name: null, business_name: "", contact_name: "המנהל", new_customer: { name: "חנות חדשה", phone: "04-1111111" } }));
    data.order_items = [];
    const ws = (await file(await readBackup(fakeDb(data)))).getWorksheet("הזמנות");
    assert.deepEqual([column(ws, "לקוח")(2).value, column(ws, "טלפון")(2).value], ["חנות חדשה", "04-1111111"]);
  });

  await test("empty tables still make a whole file, and the name has the time", async () => {
    const wb = await file(await readBackup(fakeDb({ quotes: [], lines: {} })));
    assert.equal(wb.worksheets.length, 7);
    assert.equal(wb.getWorksheet("מידע").getRow(2).getCell(2).value, "לא ידוע");
    assert.equal(backupFileName(new Date(2026, 11, 27, 8, 5)), "גיבוי-כרם-טויס-2026-12-27-0805.xlsx");
  });

  console.log(`\n${n} backup tests passed`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
