// lib/ui.ts writes prices, counts and dates by itself, because the browser's own
// formatter is slow to start. Here it is held to the very same characters (but for the minus).
import { strict as assert } from "node:assert";
import { loadTs } from "./parity/load-ts.mjs";

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("✓", name); };
const { ils, num, day, countHe, countLabel } = await loadTs("ui");
const shekels = new Intl.NumberFormat("he-IL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** What a browser writes, but the minus of a return stands in front of the ₪, and nothing is "minus zero". */
const wanted = (x) => { const plain = `₪${shekels.format(Math.abs(Number(x || 0)))}`; return Number(x) < 0 && plain !== "₪0.00" ? `\u200E-\u2060${plain}` : plain; };
const same = (x) => assert.equal(ils(x), wanted(x), String(x));

t("every price up to ₪1,000", () => { for (let agorot = 0; agorot <= 100_000; agorot++) same(agorot / 100); });
t("halves of an agora, sums that are not exact, and what is not a price", () => {
  for (const x of [1.005, 0.285, 1.115, 8.345, 2.675, 1.0049999, 0.1 + 0.2, 7.77 * 3, 1e-7, 0.004, 0.005, 999.995, 999_999.995, 1234567.5, 12345678.9, 1e9, 1e12, 1e21, -1.5, -1.005, -999.995, -1e12, -0.001, -0, NaN, Infinity, "12.5", "", null, undefined]) same(x);
});
t("a return: minus, ₪, number, from left to right and in one line", () => {
  assert.deepEqual([-44, -1234.5, -0.01, -0.004, -1e-17].map(ils), ["\u200E-\u2060₪44.00", "\u200E-\u2060₪1,234.50", "\u200E-\u2060₪0.01", "₪0.00", "₪0.00"]);
});
t("900,000 made-up amounts up to a billion", () => {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let i = 0; i < 300_000; i++) {
    const x = random() * 10 ** (random() * 9);
    same(x);
    same(Math.round(x * 1000) / 1000); // one in ten ends in half an agora
    same((Math.round(x * 100) / 100) * Math.round(random() * 500)); // a line of the cart
  }
});
t("whole numbers, and others", () => {
  for (const x of [0, 1, 12, 999, 1000, 3500, 12345, 999_999, 1_000_000, 123456789012, 1e15, 1e21, 3500.5, 0.25, -5, -12345, NaN]) assert.equal(num(x), x.toLocaleString("he-IL"), String(x));
});
t("one of a thing is said with a word, and a thousand has its comma", () => {
  assert.deepEqual([0, 1, 2, 11, 101, 1234].map(countLabel), ["0 מוצרים", "מוצר אחד", "2 מוצרים", "11 מוצרים", "101 מוצרים", "1,234 מוצרים"]);
  assert.deepEqual([1, 3, 2500].map((x) => countHe(x, "שורה אחת", "שורות")), ["שורה אחת", "3 שורות", "2,500 שורות"]);
});
t("days, in the time zone of the phone", () => {
  for (let at = Date.UTC(2023, 11, 30, 22, 30); at < Date.UTC(2028, 2, 2); at += 7 * 3_600_000) { const iso = new Date(at).toISOString(); assert.equal(day(iso), new Date(iso).toLocaleDateString("he-IL"), iso); }
  assert.equal(day("nothing"), new Date("nothing").toLocaleDateString("he-IL"));
});
console.log(`\n${n} ui tests passed`);
