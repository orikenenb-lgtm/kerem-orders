// lib/trgm.ts against the real thing: values read on production, and hundreds of
// lists a real Postgres made (tests/parity/golden.json; how: tests/parity/prove.mjs).
import { strict as assert } from "node:assert";
import { loadTs } from "./parity/load-ts.mjs";

const { trigrams, wordSimilarity } = await loadTs("trgm");
const sim = (q, t) => wordSimilarity(trigrams(q), trigrams(t));
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("✓", name); };

t("the five values read on production", () => {
  const f = Math.fround;
  assert.equal(sim("כדור", "כדורים צבעוניים 1/12"), f(0.8));
  assert.equal(sim("בובת", "בובה כלב ומצלמה מיוחדת  24 יח"), f(0.6));
  assert.equal(sim("spiderman", "ספיידרמן spider man 1/24"), f(8 / 13)); // shown as 0.615385
  assert.equal(sim("סליים", "סליים בוב ספוג 1/72 קרטון 864"), 1);
  assert.equal(sim("6820262603689", "סיכות לכדורים"), 0);
});

t("nothing to compare is no similarity, not an error", () => {
  for (const [q, x] of [["", ""], ["כדור", ""], ["", "כדור"], ["-", "כדור"], ["😀", "😀"], ["״", "כדור ״"]]) assert.equal(sim(q, x), 0, `${q}|${x}`);
});

t("capitals and signs do not count, points in letters do", () => {
  assert.equal(sim("SPIDER", "spider-man"), 1);
  assert.equal(sim("led", "בובת LED-ים"), 1);
  assert.ok(sim("כובע", "כּוֹבַע שמש") < 1);
});

console.log(`\n${n} trgm tests passed`);
