// What is said, dictated or pasted, as lines of an order (lib/orderWords.ts). The sets are in tests/orderWords/. What counts most: nothing
// wrong goes in without a word about it.
import { strict as assert } from "node:assert";
import { loadTs } from "./parity/load-ts.mjs";
import { FIRST } from "./orderWords/first.mjs";
import { measure, report } from "./orderWords/measure.mjs";
import { BIG, PRODUCTS } from "./orderWords/names.mjs";

const { understand, unitsOf, wordIndex } = await loadTs("orderWords");
const index = wordIndex(PRODUCTS), id = (core) => PRODUCTS.find((p) => p.core === core).id;
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("✓", name); };

t("the first set: nothing wrong without saying so, and most of it by itself", () => {
  const s = measure(understand, index, FIRST);
  console.log("  " + report("first set", s, FIRST.length));
  assert.ok(FIRST.length >= 80);
  assert.deepEqual(s.wrong, []);
  assert.ok(s.right / (s.right + s.asked) >= 0.95);
});

// ---------------------------------------------- thousands of made-up lists: the answer is known, because we wrote them ---
let seed = Number(process.env.SEED ?? 5);
const r = (k) => (seed = (seed * 48271) % 2147483647) % k, pick = (a) => a[r(a.length)];
const ONES = ["", "אחת", "שתיים", "שלוש", "ארבע", "חמש", "שש", "שבע", "שמונה", "תשע", "עשר"], TENS = ["", "", "עשרים", "שלושים", "ארבעים", "חמישים", "שישים", "שבעים", "שמונים", "תשעים"];
function inWords(v) {
  if (v === 12) return "שתים עשרה";
  if (v <= 10) return ONES[v];
  if (v < 20) return `${ONES[v - 10]} עשרה`;
  if (v < 100) return TENS[Math.floor(v / 10)] + (v % 10 ? ` ו${ONES[v % 10]}` : "");
  const h = v < 200 ? "מאה" : v < 300 ? "מאתיים" : `${ONES[Math.floor(v / 100)]} מאות`;
  return v % 100 ? `${h} ${v % 100 < 20 || v % 10 === 0 ? "ו" : ""}${inWords(v % 100)}` : h;
}
const AMOUNTS = [2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 18, 20, 24, 30, 36, 40, 48, 60, 72, 96, 100, 120, 144, 200, 240, 288, 300, 360, 500];
/** The head of a name and some of its other words, in their order. */
function spoken(p) {
  const w = p.core.replace(/["']/g, "").split(" ");
  const keep = w.filter((_, i) => i < 2 || r(3) > 0);
  return keep.join(" ");
}
function list(many) {
  const items = [], ps = new Set();
  while (items.length < many) { const p = pick(PRODUCTS); if (ps.has(p.id)) continue; ps.add(p.id); items.push({ p, q: pick(AMOUNTS), words: spoken(p) }); }
  const before = r(3) === 0, digits = r(2) === 0, glue = pick([" ", " ", " ", "\n", ", "]);
  const text = pick(["", "", "היי אבי צריך ", "תרשום לי "]) + items.map(({ q, words }) => { const x = digits ? String(q) : inWords(q); return before ? `${x} ${words}` : `${words} ${x}`; }).join(glue) + pick(["", "", " תודה רבה"]);
  return { text, items };
}
t("3,000 lists of our own: a line that is sure is what was written", () => {
  let right = 0, all = 0;
  for (let k = 0; k < 3000; k++) {
    const { text, items } = list(1 + r(6)), got = understand(text, index);
    all += items.length;
    for (const l of got.lines) if (l.sure) { assert.ok(items.some((x) => x.p.id === l.options[0].id && x.q === l.quantity), `${JSON.stringify(text)}\n   "${l.said}" became ${PRODUCTS.find((p) => p.id === l.options[0].id).name} = ${l.quantity}`); right++; }
    assert.ok(got.lines.length + got.skipped.length >= items.length || got.lines.some((l) => !l.sure), `something is nowhere: ${JSON.stringify(text)}`);
  }
  console.log(`  ${all} lines, ${((right / all) * 100).toFixed(1)}% came in by themselves, 0 wrong`);
});
/** Lists in which something is not as it should be. A line that is sure is still exactly what was written. */
const trouble = (name, times, spoil) => t(name, () => {
  let sure = 0, all = 0;
  for (let k = 0; k < times; k++) {
    const items = [], ps = new Set(), count = 2 + r(4);
    while (items.length < count) { const p = pick(PRODUCTS); if (!ps.has(p.id)) { ps.add(p.id); items.push({ p, q: pick(AMOUNTS), words: spoken(p) }); } }
    const before = r(3) === 0, digits = r(2) === 0, glue = pick([" ", " ", "\n", ", "]);
    const { rows = PRODUCTS, skipCheck } = spoil(items) ?? {};
    const text = items.map(({ q, words }) => { const x = q === null ? "" : digits ? String(q) : inWords(q); return (before ? `${x} ${words}` : `${words} ${x}`).trim(); }).join(glue);
    const got = understand(text, rows === PRODUCTS ? index : wordIndex(rows));
    all += items.length;
    for (const l of got.lines) {
      if (!l.sure) continue;
      const p = PRODUCTS.find((q) => q.id === l.options[0].id);
      if (skipCheck?.(p)) continue;
      assert.ok(items.some((x) => x.p === p && x.q === l.quantity), `${JSON.stringify(text)}\n   "${l.said}" became ${p.name} = ${l.quantity}`);
      sure++;
    }
  }
  console.log(`  ${((sure / all) * 100).toFixed(1)}% came in by themselves, 0 wrong`);
});
trouble("1,500 lists in which one quantity was forgotten", 1500, (items) => { pick(items).q = null; });
trouble("400 lists with a product that is not in the catalogue", 400, (items) => {
  const x = pick(items);
  return { rows: PRODUCTS.filter((p) => p !== x.p), skipCheck: (p) => x.words.split(" ").every((w) => ` ${p.core.replace(/["']/g, "")} `.includes(` ${w} `)) };
});
trouble("1,500 lists with a word that is in no name", 1500, (items) => { const x = pick(items), w = x.words.split(" "); w.splice(r(w.length + 1), 0, pick(["מהמם", "הכחולים", "אקסטרה", "לילד", "במבצע"])); x.words = w.join(" "); });
trouble("1,500 lists with one letter wrong", 1500, (items) => {
  const x = pick(items), w = x.words.split(" "), i = r(w.length), c = r(w[i].length);
  if (w[i].length < 3 || /\d/.test(w[i])) return;
  w[i] = w[i].slice(0, c) + pick(["", "א", "ב", "ל", "מ", "ת", "ו", w[i][c] + "י"]) + w[i].slice(c + 1);
  x.words = w.join(" ");
  // "כלב" became "לב": that is a word too.
  return { skipCheck: (p) => w.every((v) => ` ${p.core.replace(/["']/g, "")} `.includes(` ${v} `)) };
});
t("a product that is not in the catalogue: nothing else goes in for it, unless its name has every word he said", () => {
  let asked = 0;
  for (const p of PRODUCTS) {
    const without = wordIndex(PRODUCTS.filter((q) => q !== p)), text = `${p.core} 24`, got = understand(text, without);
    for (const l of got.lines) {
      if (!l.sure) { asked++; continue; }
      const q = PRODUCTS.find((k) => k.id === l.options[0].id);
      const has = p.core.split(" ").every((w) => ` ${q.core} `.includes(` ${w} `));
      assert.ok(has, `"${text}" became ${q.core} = ${l.quantity}`);
    }
  }
  assert.ok(asked > 250);
});

t(`it follows every letter: 60 lines, ${BIG.length} products, and one more letter asks for one more word only`, () => {
  const lines = Array.from({ length: 60 }, (_, i) => `${BIG[(i * 11) % BIG.length].name.split(" ").slice(0, 3).join(" ")} - ${12 + i}`).join("\n");
  const start = performance.now(), big = wordIndex(BIG), made = performance.now();
  understand(lines, big);
  const first = performance.now(), words = big.hits.size, more = "\nנדו ענב";
  for (let i = 1; i <= more.length; i++) understand(lines + more.slice(0, i), big);
  // The clock is for whoever reads it: a busy machine must not fail the test.
  console.log(`  names read in ${(made - start).toFixed(1)} ms, the whole list at once ${(first - made).toFixed(1)} ms, one more letter ${((performance.now() - first) / more.length).toFixed(1)} ms`);
  assert.ok(big.hits.size - words <= more.length);
});
void unitsOf; void id;
console.log(`\n${n} order words tests passed`);
