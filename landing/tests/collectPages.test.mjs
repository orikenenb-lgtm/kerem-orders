// Tests for lib/collect.ts: phones out of a card, the words above the numbers, the reminder, the days of a report.
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../node_modules/typescript/lib/typescript.js";

const lib = join(dirname(fileURLToPath(import.meta.url)), "..", "lib");
const tmp = mkdtempSync(join(tmpdir(), "collect-pages-"));
const done = new Set();
(function take(f) {
  if (done.has(f)) return;
  done.add(f);
  const js = ts.transpileModule(readFileSync(join(lib, `${f}.ts`), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  writeFileSync(join(tmp, `${f}.mjs`), js.replace(/(from ['"]\.\/(\w+))(['"])/g, (_, from, name, q) => { take(name); return `${from}.mjs${q}`; }));
})("collect");
const C = await import(pathToFileURL(join(tmp, "collect.mjs")).href);

for (const [field, phone, mobile] of [
  ["050-0000123", "0500000123", "0500000123"], ["+972 50-000-0123", "0500000123", "0500000123"], ["972500000123", "0500000123", "0500000123"],
  ["04-0000123", "040000123", null], ["04-0000123 / 050-0000456", "040000123", "0500000456"], ["04-0000123, משה 052 0000456", "040000123", "0520000456"],
  ["077-0000123", "0770000123", null], ["", null, null], [null, null, null], ["אין", null, null], ["12345", null, null], ["050-00001", null, null],
]) assert.deepEqual([C.phoneOf(field), C.mobileOf(field)], [phone, mobile], String(field));

assert.equal(C.whatsapp("0500000123", "א ב"), "https://wa.me/972500000123?text=%D7%90%20%D7%91");
assert.equal(C.bookDay("2026-02-03"), "3.2.2026");
assert.equal(C.bookDay(null), "");
assert.deepEqual([61, 84, 119, 120, 400].map(C.lateHe), ["פתוח כבר 61 ימים", "פתוח כבר 84 ימים", "פתוח כבר 119 ימים", "פתוח כבר 4 חודשים", "פתוח כבר 13 חודשים"]);
assert.equal(C.monthName("2026-12-01"), "דצמבר 2026");

const text = C.reminder({ debt: 1234.5, card_balance: 1234.5 }, "2026-12-26T23:30:00Z");
assert.ok(text.includes("₪1,234.50") && text.includes("27.12.2026") && text.includes("אם כבר שילמתם"), text);
assert.ok(!C.reminder({ debt: 1234.5, card_balance: 20 }, null).includes("₪"), "two sums in Rivhit: none in the message");
assert.ok(C.reminder({ debt: 5, card_balance: null }, null).includes("₪5.00"));

const now = new Date("2026-12-27T12:00:00Z");
const part = (more = {}) => ({ ok_at: "2026-12-27T10:05:00Z", tried_at: "2026-12-27T11:00:00Z", error: null, held: null, ...more });
const state = (debts, docs, more = {}) => ({ enabled: true, checked: true, running: false, months: 24, months_read: 24, lines_left: 0, parts: { debts, docs }, ...more });
const said = (s, p = "debts") => C.notes(s, p, now).map((n) => n.text).join(" | ");
assert.equal(said(state(part())), "המספרים הם של רווחית, נכון ל: היום, 12:05. תשלום שעוד לא נרשם שם מופיע כאן עדיין כחוב.");
assert.ok(said(state(part({ ok_at: null }))).startsWith("עוד אין כאן נתונים מרווחית"));
assert.ok(said(state(part({ ok_at: null, error: "HTTP:504" }), null, { enabled: false })).includes("עוד לא הופעלה") );
assert.ok(said(state(part({ error: "HTTP:504" }))).includes("רווחית לא ענתה בניסיון האחרון (היום, 13:00). מוצגים המספרים האחרונים"));
assert.ok(said(state(part({ error: "SHAPE:Customer.List.balance" }))).includes("לא נקלטה"));
assert.ok(said(state(part(), null, { checked: false })).includes("לא להסתמך עליהם"));
assert.ok(said(state(null, part(), { months_read: 5, lines_left: 7 }), "docs").includes("5 מתוך 24 חודשים. | 7 חשבוניות עוד בלי פירוט"));

assert.deepEqual(C.periodDays("12", "2026-12-27"), { p_from: "2026-01-01", p_to: "2026-12-27" });
assert.deepEqual(C.periodDays("12", "2027-02-03"), { p_from: "2026-03-01", p_to: "2027-02-03" });
assert.deepEqual(C.periodDays("month", "2027-02-03"), { p_from: "2027-02-01", p_to: "2027-02-03" });
assert.deepEqual(C.periodDays("year", "2027-02-03"), { p_from: "2027-01-01", p_to: "2027-02-03" });
assert.deepEqual(C.periodDays("last", "2027-02-03"), { p_from: "2026-01-01", p_to: "2026-12-31" });
assert.equal(C.todayIL(new Date("2026-12-31T22:30:00Z")), "2027-01-01");
console.log("collectPages: all tests passed");
