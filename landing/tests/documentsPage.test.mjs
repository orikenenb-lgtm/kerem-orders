// lib/documents.ts: what a manager writes on an invoice or a credit note, and the words around what came out of it.
import { strict as assert } from "node:assert";
import { loadTs } from "./parity/load-ts.mjs";

const D = await loadTs("documents", { "./supabaseClient": "export const supabase = {};" });
const line = (x = {}) => ({ item_id: 501, catalog_number: "C1", description: "כדור", quantity: 24, price_nis: 12.5, bruto_price_nis: 15, storage_id: 1, ...x });

// An invoice that is corrected keeps the price before the discount, until somebody writes another price.
let rows = D.rowsOf([line(), line({ item_id: 0, description: "הנחה", quantity: 1, price_nis: -30, bruto_price_nis: -30 })]);
assert.deepEqual([rows[1].price, rows[1].minus], ["30", true], "a discount is written without a minus");
let r = D.readRows(rows, "fix");
assert.deepEqual([r.ok, r.total, r.lines[0].bruto_price_nis, r.lines[1].price_nis], [true, 270, 15, -30]);
rows[0].price = "13";
r = D.readRows(rows, "fix");
assert.deepEqual([r.total, r.lines[0].bruto_price_nis], [282, 13]);

// A credit note about some of an invoice: begins at nothing, never more than was bought.
rows = D.rowsOf([line(), line({ item_id: 502, description: "פאזל", quantity: 3 })], true);
assert.equal(D.readRows(rows, "credit").text, "עוד לא נבחר על מה הזיכוי.");
rows[1].quantity = "2";
r = D.readRows(rows, "credit");
assert.deepEqual([r.lines.length, r.total], [1, 25]);
rows[1].quantity = "4";
assert.match(D.readRows(rows, "credit").text, /יותר ממה שהיה/);

// What is missing is said, with the line.
const free = (x) => ({ key: 7, item_id: 0, catalog_number: "", description: "חזרות", quantity: "1", price: "", storage_id: 1, full: null, most: null, minus: false, ...x });
assert.deepEqual([D.readRows([free()], "credit").key, D.readRows([free()], "credit").text], [7, "חסר מחיר: חזרות"]);
assert.match(D.readRows([free({ description: " ", price: "5" })], "credit").text, /בלי תיאור/);
assert.match(D.readRows([free({ quantity: "x", price: "5" })], "credit").text, /הכמות לא תקינה/);
assert.match(D.readRows([free({ price: "5", minus: true })], "invoice").text, /יותר מאפס/);
assert.match(D.readRows([free({ item_id: 9, price: "0" })], "invoice").text, /חסר מחיר/);
assert.equal(D.rowTotal(free({ price: "1,5", quantity: "3" })), 4.5);
for (const [raw, n] of [["0", 0], ["0.0", 0], ["", null], ["2.5", 2.5], ["-1", null]]) assert.equal(D.readQuantity(raw), n, raw);

// A discount on the whole quote becomes a line, so the invoice has the sum of the quote.
const q = D.withDiscount({ type: 6, total: 285, lines: [line()] });
assert.deepEqual([q.length, q[1].price_nis, q[1].description], [2, -15, "הנחה"]);
assert.equal(D.withDiscount({ type: 6, total: 300, lines: [line()] }).length, 1);

const x = { id: "a", kind: "fix", status: "done", new_number: 4582, cancel_number: 1503, link: null, last_error: null, total: 5, source_number: 4581, customer_id: 1, customer_name: "x" };
assert.equal(D.outcomeText(x).text, "חשבונית מתוקנת 4582 יצאה, וחשבונית 4581 בוטלה בזיכוי 1503.");
assert.equal(D.outcomeText({ ...x, status: "failed", last_error: "RIVHIT_REFUSED:אין הרשאה" }).text, "לא יצא שום מסמך. רווחית לא קיבלה את זה: אין הרשאה");
assert.equal(D.outcomeText({ ...x, status: "created", last_error: "CANCEL_WAIT" }).tone, "wait");
assert.match(D.errorText("PREFLIGHT:אין שורות"), /אין שורות/);
assert.match(D.errorText("STRANGE"), /STRANGE/);
console.log("✓ documents page: what is written, what is refused, and what is said");
