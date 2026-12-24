// lib/adminLists.ts: how the manager finds a product, and when a price looks like a slip.
import { strict as assert } from "node:assert";
import { loadTs } from "./parity/load-ts.mjs";

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("✓", name); };
const { countHe, hasWords, inNameOrCode, priceAsTyped, searchPatterns, tooLow } = await loadTs("adminLists");

/** ILIKE, as Postgres does it. */
const ilike = (text, pattern) => new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".")}$`, "is").test(text);
const finds = (typed, name) => searchPatterns(typed).every((p) => ilike(name, p));
// Real names from Rivhit: two spaces in the first one, which a screen does not show.
const GUN = "אקדח גל'י  בקופסה קרטון 192 יח", BALL = "כדור גומי ברצלונה איכותי 1/12 קרטון 300";

t("a product is found by its own name, as the screen shows it and as it is written", () => {
  assert.ok(finds("אקדח גל'י בקופסה קרטון 192 יח", GUN));
  assert.ok(finds(GUN, GUN));
  assert.ok(finds(`  ${GUN} `, GUN));
});
t("the words in any order, and not side by side", () => {
  for (const typed of ["כדור ברצלונה", "ברצלונה כדור", "300 כדור 1/12", "כדור"]) assert.ok(finds(typed, BALL), typed);
  for (const typed of ["כדור מדריד", "כדורגל ברצלונה"]) assert.ok(!finds(typed, BALL), typed);
});
t("the quotation marks of a phone find those of Rivhit, and nothing else", () => {
  for (const typed of ["גל'י", "גל׳י", "גל’י", "גל`י"]) assert.ok(finds(typed, GUN), typed);
  assert.ok(finds('סט 12״', 'סט 12" גדול'));
  assert.ok(!finds("ג׳ל", "גומי כדור ל"), "one character, not any number of them");
});
t("what means something to the server is not sent: , ( ) % _ and \\", () => {
  assert.deepEqual(searchPatterns("כדור,סל (גדול) 50%"), ["%כדור%", "%סל%", "%גדול%", "%50%"]);
  assert.deepEqual(searchPatterns("לג_ a\\"), ["%לג%", "%a_%"]);
  for (const typed of ["", "   ", ",(%_)"]) assert.deepEqual(searchPatterns(typed), []);
});
t("one word as a filter: the name, the code or the barcode", () => {
  assert.equal(inNameOrCode("%69%"), "name.ilike.%69%,sku.ilike.%69%,barcode.ilike.%69%");
});
t("a list that is on the phone is searched the same way", () => {
  assert.ok(hasWords("מכוניות שלט", "שלט מכוניות") && hasWords("כדורים", "כדורימ") && hasWords(`${GUN} 6920261`, "גלי 6920261"));
  assert.ok(!hasWords("מכוניות שלט", "שלט רובוט"));
  assert.ok(hasWords("מכוניות", "") && hasWords("", ""));
});

t("the price field: a comma is a point, and nothing else is a digit", () => {
  for (const [typed, shown] of [["12,50", "12.50"], ["12٫5", "12.5"], ["12،5", "12.5"], ["١٢٫٥", "12.5"], ["₪12.90 ", "12.90"], ["12..5", "12."], ["12.5.0", "12.5"], [".5", ".5"], ["", ""], ["abc", ""], ["12a5", "125"], ["-5", "5"]]) assert.equal(priceAsTyped(typed), shown, typed);
});
t("typed key by key, a price with a comma never becomes a hundred times as much", () => {
  let field = "";
  for (const key of "12,50") field = priceAsTyped(field + key);
  assert.equal(field, "12.50");
});
t("pasted with thousands: ₪1,234.50 is not ₪1.23", () => {
  for (const [pasted, shown] of [["1,234.50", "1234.50"], ["1,250", "1250"], ["₪ 12,500", "12500"], ["₪1,234,567.89", "1234567.89"]]) assert.equal(priceAsTyped(pasted), shown, pasted);
  for (const [pasted, shown] of [["12,50.", "12.50"], ["0,500", "0.500"], ["1,2345", "1.2345"], ["1.5,000", "1.5"]]) assert.equal(priceAsTyped(pasted), shown, `${pasted}: no thousands`);
});

t("a tenth of the price, or less, is asked about: one digit is missing", () => {
  for (const [price, usual] of [[3, 30], [2, 20], [1, 10], [1.29, 12.9], [1.2, 12], [0.03, 0.3], [1.35, 13.5], [0.01, 150], [15, 150]]) assert.ok(tooLow(price, usual), `${price} of ${usual}`);
  for (const [price, usual] of [[3.01, 30], [4, 30], [1.3, 12.9], [30, 30], [300, 30], [0.04, 0.3]]) assert.ok(!tooLow(price, usual), `${price} of ${usual}`);
  // ₪0 has a question of its own, and without a usual price there is nothing to compare with.
  for (const [price, usual] of [[0, 30], [5, 0], [5, NaN], [NaN, 30]]) assert.ok(!tooLow(price, usual), `${price} of ${usual}`);
});
t("every price of the shop with its last digit missing is caught, and no ordinary price is", () => {
  for (let agorot = 10; agorot <= 30_000; agorot += 5) {
    const usual = agorot / 100, slip = Math.floor(agorot / 10) / 100;
    if (slip > 0) assert.ok(tooLow(slip, usual), `${slip} of ${usual}`);
    for (const share of [0.12, 0.5, 0.9, 1, 5]) { const p = Math.round(agorot * share) / 100; if (agorot >= 100) assert.ok(!tooLow(p, usual), `${p} of ${usual}`); }
  }
});

t("one is one", () => {
  assert.equal(countHe(1, "מוצר אחד", "מוצרים"), "מוצר אחד");
  assert.equal(countHe(0, "מוצר אחד", "מוצרים"), "0 מוצרים");
  assert.equal(countHe(1683, "מוצר אחד", "מוצרים"), "1,683 מוצרים");
});

console.log(`\n${n} adminLists tests passed`);
