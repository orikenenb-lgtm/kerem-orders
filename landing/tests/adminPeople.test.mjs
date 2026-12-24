// app/admin/components/people.ts: how the management screens find a person, read a percent and word an answer.
// A wrong card or a slip in a discount is what a customer pays, so this is held to the letter.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import ts from "../node_modules/typescript/lib/typescript.js";
import { loadTs } from "./parity/load-ts.mjs";

const file = new URL("../app/admin/components/people.ts", import.meta.url);
const code = ts.transpileModule(readFileSync(file, "utf8").replaceAll("../../../lib/", "./"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { finder, cardsFor, percentOf, howMany, inHebrew, sureOfDiscount } = await loadTs("people", {}, "", code);

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("✓", name); };

// ------------------------------------------------------------- a person ---
t("a phone is found however it is saved and however it is typed", () => {
  for (const saved of ["052-1234567", "0521234567", "052 123 4567", "052-123-4567", "+972 52-123-4567", "972521234567"]) {
    for (const typed of ["0521234567", "052-1234567", "052-123-4567", "052 1234567", "+972521234567", "+972 52-123-4567", "972-52-1234567", "(052) 1234567", " 0521234567 ",
      "\u202a+972 52-123-4567\u202c", "\u200e052-1234567"]) {
      assert.equal(finder(typed)(["עולם הילד", "משה כהן"], [saved, null]), true, `${saved} ← ${JSON.stringify(typed)}`);
    }
    for (const part of ["1234567", "4567", "521234567"]) assert.equal(finder(part)(["עולם הילד"], [saved]), true, `${saved} ← ${part}`);
    for (const other of ["0529999999", "+972529999999", "0521234568", "9999"]) assert.equal(finder(other)(["עולם הילד"], [saved]), false, `${saved} ← ${other}`);
  }
});
t("a field with two phones is found by each of them, and a phone at home is not the mobile that ends the same way", () => {
  const two = "052-1234567 / 04-8123456";
  for (const typed of ["0521234567", "+972521234567", "048123456", "04-812-3456", "+972 4 8123456"]) {
    assert.equal(finder(typed)(["עולם הילד"], [two]), true, typed);
    assert.equal(cardsFor([{ name: "עולם הילד", phone: two }], typed).length, 1, typed);
  }
  for (const typed of ["048123456", "04-8123456", "+97248123456"]) {
    assert.equal(finder(typed)(["עולם הילד"], ["054-8123456"]), false, typed);
    assert.equal(cardsFor([{ name: "עולם הילד", phone: "054-8123456" }], typed).length, 0, typed);
  }
});
t("a ח״פ with and without its dashes", () => {
  for (const saved of ["512345678", "51-234567-8"]) for (const typed of ["512345678", "51-234567-8", "51 234567 8"]) assert.equal(finder(typed)([], ["04-0000001", saved]), true, `${saved} ← ${typed}`);
});
t("words: every one of them, in any order, from any field; quotation marks and final letters do not matter", () => {
  const fits = (typed) => finder(typed)(["כל בו הגליל בע\"מ", "אבי לוי", "Avi@Shop.co.il", "תל אביב", 305], ["04-000-0016"]);
  for (const yes of ["הגליל", "הגליל כל בו", "בע״מ", "אבי תל אביב", "avi@shop.co.il", "SHOP", "305", "אבי 0016", "אבי 040000016"]) assert.equal(fits(yes), true, yes);
  for (const no of ["חיפה", "אבי חיפה", "אבי 0017"]) assert.equal(fits(no), false, no);
});
t("nothing typed looks for nobody", () => {
  for (const x of ["", "   ", "\"", "-", "\u200e"]) assert.equal(finder(x), null, JSON.stringify(x));
});
t("a person without a phone, or without anything, is no reason to stop", () => {
  assert.equal(finder("0521234567")([null, undefined, ""], [null, undefined, ""]), false);
});

// ------------------------------------------------------------- his card ---
const CARDS = [
  { rivhit_id: 1, name: 'כל בו הגליל בע"מ', phone: "04-000-0016" }, { rivhit_id: 2, name: "עולם הילד", phone: "04-000-0011" }, { rivhit_id: 3, name: "טוי סנטר סניף 2", phone: "0521234567" },
  { rivhit_id: 4, name: "טוי סנטר סניף 3", phone: "" }, { rivhit_id: 5, name: "בזאר השרון", phone: null },
];
const ids = (typed) => cardsFor(CARDS, typed).map((c) => c.rivhit_id);
t("a digit in a name offers no stranger whose phone has that digit", () => {
  assert.deepEqual(ids("סניף 0"), []);
  assert.deepEqual(ids("חנות חדשה 1"), []);
  assert.deepEqual(ids("סניף 2"), [3]);
  assert.deepEqual(ids("סניף"), [3, 4]);
});
t("a name is found by its words, whatever the quotation marks", () => {
  for (const typed of ["כל בו הגליל בע״מ", "הגליל כל בו", "כל בו", "הגליל בעמ"]) assert.deepEqual(ids(typed), [1], typed);
});
t("a phone, or a part of it, finds its card; one that nobody has finds none", () => {
  for (const typed of ["052-1234567", "0521234567", "+972 52-123-4567", "1234567", "\u202a+972 52-123-4567\u202c"]) assert.deepEqual(ids(typed), [3], typed);
  assert.deepEqual(ids("04-000"), [1, 2]);
  assert.deepEqual(ids("0501112222"), []);
  assert.deepEqual(ids("+"), []);
  assert.deepEqual(ids(""), []);
});

// ------------------------------------------------------------- a percent ---
t("a discount is taken as it was typed, and what is none is not made into one", () => {
  for (const [typed, is] of [["0", 0], ["5", 5], ["15", 15], ["015", 15], ["99", 99], ["7.5", 7.5], ["7,5", 7.5], [",5", 0.5], ["12.", 12], [" 15 ", 15], ["15%", 15], ["15 % ", 15], ["%15", 15], ["\u200e15", 15]]) assert.equal(percentOf(typed, 99), is, typed);
  for (const no of ["", " ", "%", ".", ",", "-", "-5", "−5", "15-", "+5", "7..5", "7,5,", "1.2.3", "1,5.2", "1 5", "1 %5", "7, 5", "99.9", "100", "150", "015000", "1e1", "0x10", "Infinity", "NaN", "חמש", "15 אחוז", "٥"]) assert.equal(percentOf(no, 99), null, JSON.stringify(no));
});
t("the ceiling of an agent goes up to 100", () => {
  assert.equal(percentOf("100", 100), 100);
  assert.equal(percentOf("0", 100), 0);
  for (const no of ["100.5", "500", "-5", ""]) assert.equal(percentOf(no, 100), null, no);
});
t("half the price and more is asked about, with the number and the name in the question", () => {
  const asked = [];
  let answer = false;
  globalThis.window = { confirm: (q) => { asked.push(q); return answer; } };
  for (const small of [0, 5, 15, 49.9]) assert.equal(sureOfDiscount(small, "עולם הילד"), true);
  assert.deepEqual(asked, []);
  assert.equal(sureOfDiscount(50, "עולם הילד"), false);
  answer = true;
  assert.equal(sureOfDiscount(99, "עולם הילד"), true);
  assert.deepEqual(asked, ["לתת ל״עולם הילד״ 50% הנחה על כל המחירים?", "לתת ל״עולם הילד״ 99% הנחה על כל המחירים?"]);
});

// ------------------------------------------------------------- the words ---
t("one is a word, and thousands have their comma", () => {
  assert.equal(howMany(1, "הזמנה אחת", "הזמנות"), "הזמנה אחת");
  assert.equal(howMany(0, "הזמנה אחת", "הזמנות"), "0 הזמנות");
  assert.equal(howMany(2, "הזמנה אחת", "הזמנות"), "2 הזמנות");
  assert.equal(howMany(8950, "פריט אחד", "פריטים"), "8,950 פריטים");
});
t("what a server said: the Hebrew sentence without the code around it, and never code or English", () => {
  const other = "רווחית לא ענתה.";
  for (const code of ["", null, undefined, "no Rivhit token", "Edge Function returned a non-2xx status code", "Item.List: HTTP 502: <html><head><title>502 Bad Gateway</title>", "permission denied for table profiles",
    'Document.New HTTP 500: {"error_code":-1,"client_message":"internal error"}', "TypeError: Failed to fetch"]) assert.equal(inHebrew(code, other), other, String(code));
  assert.equal(inHebrew("no Rivhit token"), "");
  for (const whole of ["ההנחה המקסימלית שלך היא 15 אחוז", "מספר הסוכן 12 כבר משויך למשתמש אחר", "״עולם הילד״ לא נמצא", "15 דקות עברו", "הכרטיס לא נמצא (HTTP 404)"]) assert.equal(inHebrew(whole, other), whole);
  assert.equal(inHebrew("Document.New error_code -24: הפריט אינו קיים", other), "הפריט אינו קיים");
  assert.equal(inHebrew('Document.New HTTP 200: {"error_code":-24,"client_message":"הלקוח "כהן בע"מ" חסום","debug_message":"blocked"}', other), 'הלקוח "כהן בע"מ" חסום');
  assert.equal(inHebrew("Item.Groups error_code 5: המערכת בתחזוקה — nothing written, will retry next run", other), "המערכת בתחזוקה");
});
console.log(`\n${n} tests of the people helpers passed`);
