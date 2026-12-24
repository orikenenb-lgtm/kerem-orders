// Unit tests for lib/quantity.ts — run with `npm test` (plain node, no deps).
// The TS source is transpiled on the fly via a tiny strip (the file uses only
// erasable type syntax), so tests always run against the real implementation.
import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../node_modules/typescript/lib/typescript.js";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "..", "lib", "quantity.ts"), "utf8");
const js = ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const tmp = mkdtempSync(join(tmpdir(), "qty-"));
const mod = join(tmp, "quantity.mjs");
writeFileSync(mod, js);
const { resolveQuantity, describeQuantity, stepOf, pluralPack, roundedNote, typedQuantity, cartonInName, MAX_UNITS } = await import(pathToFileURL(mod).href);

const tray12 = { price: 12, display_qty: 12, display_name: "מגש", carton_qty: 144, min_order_qty: 1, order_step: 1, sell_by: "display" };
const unit = { price: 5, display_qty: 1, carton_qty: null, min_order_qty: 1, order_step: 1, sell_by: "unit" };

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("✓", name); };

t("0 clears the line", () => {
  const r = resolveQuantity(tray12, 0);
  assert.equal(r.units, 0);
  assert.equal(r.wasAdjusted, false);
  assert.equal(r.priceTotal, 0);
});

t("1 unit of a 12-tray rounds UP to one tray", () => {
  const r = resolveQuantity(tray12, 1);
  assert.equal(r.units, 12);
  assert.equal(r.displays, 1);
  assert.equal(r.wasAdjusted, true);
  assert.equal(r.priceTotal, 144);
});

t("7 units → 12 (below one step)", () => {
  assert.equal(resolveQuantity(tray12, 7).units, 12);
});

t("exactly on the boundary is untouched", () => {
  const r = resolveQuantity(tray12, 24);
  assert.equal(r.units, 24);
  assert.equal(r.displays, 2);
  assert.equal(r.wasAdjusted, false);
  assert.equal(r.priceTotal, 288);
});

t("13 → 24 (one over the boundary rounds up)", () => {
  assert.equal(resolveQuantity(tray12, 13).units, 24);
});

t("huge number is capped and still a step multiple", () => {
  const r = resolveQuantity(tray12, 10_000_000);
  assert.ok(r.units <= 999000 + 12);
  assert.equal(r.units % 12, 0);
});

t("negative clears", () => {
  assert.equal(resolveQuantity(tray12, -5).units, 0);
});

t("non-numeric clears", () => {
  assert.equal(resolveQuantity(tray12, "abc").units, 0);
  assert.equal(resolveQuantity(tray12, NaN).units, 0);
  assert.equal(resolveQuantity(tray12, undefined).units, 0);
});

t("fractional rounds down to int first, then up to step", () => {
  assert.equal(resolveQuantity(tray12, 12.9).units, 12);
});

t("min_order_qty is honored and step-aligned", () => {
  const p = { ...tray12, min_order_qty: 20 };
  const r = resolveQuantity(p, 1);
  assert.equal(r.units, 24); // max(1,20)→20, ceil to step 12 → 24
});

t("plain unit product is a no-op passthrough", () => {
  const r = resolveQuantity(unit, 7);
  assert.equal(r.units, 7);
  assert.equal(r.wasAdjusted, false);
  assert.equal(r.displays, 0);
  assert.equal(r.priceTotal, 35);
});

t("unit product with order_step 6 steps by 6", () => {
  const p = { ...unit, order_step: 6 };
  assert.equal(stepOf(p), 6);
  assert.equal(resolveQuantity(p, 7).units, 12);
});

t("cartons computed when carton_qty known", () => {
  const r = resolveQuantity(tray12, 144);
  assert.equal(r.cartons, 1);
});

t("garbage product fields fall back safely", () => {
  const p = { price: "8", display_qty: "x", order_step: null, sell_by: "display" };
  const r = resolveQuantity(p, 3);
  assert.equal(r.units, 3); // display_qty invalid → step 1
  assert.equal(r.priceTotal, 24);
});

t("describeQuantity dual display", () => {
  assert.equal(describeQuantity(tray12, 24), "2 מגשים (24 יח׳)");
  assert.equal(describeQuantity(tray12, 12), "1 מגש (12 יח׳)");
  assert.equal(describeQuantity(unit, 7), "7 יח׳");
});

t("agorot rounding is exact", () => {
  const p = { ...unit, price: 3.33 };
  assert.equal(resolveQuantity(p, 3).priceTotal, 9.99);
});

// --- carton-sold products step by the display size (sell_by:"carton") ---
t("carton-sold product steps by its display size", () => {
  // stepOf's "carton" disjunct was never exercised before.
  assert.equal(stepOf({ sell_by: "carton", display_qty: 6, order_step: 1 }), 6);
  const carton = { price: 1, sell_by: "carton", display_qty: 6, carton_qty: 24, min_order_qty: 1, order_step: 1 };
  const r = resolveQuantity(carton, 7);
  assert.equal(r.units, 12);   // 7 rounds up to the next multiple of 6
  assert.equal(r.cartons, 0);  // carton_qty known, below one carton → 0 (not null)
});

// --- describeQuantity default pack label & non-multiple branch ---
t("describeQuantity default label 'מארז' when unnamed", () => {
  assert.equal(describeQuantity({ display_qty: 12 }, 24), "2 מארזים (24 יח׳)");
  assert.equal(describeQuantity({ display_qty: 12 }, 12), "1 מארז (12 יח׳)");
  // whitespace-only name still falls back to מארז (pins the .trim()||"מארז" guard)
  assert.equal(describeQuantity({ display_qty: 12, display_name: "   " }, 12), "1 מארז (12 יח׳)");
});

t("describeQuantity non-multiple units drops pack phrasing", () => {
  assert.equal(describeQuantity({ display_qty: 12 }, 13), "13 יח׳");
});

// --- Hebrew pluralization of the admin pack presets ---
t("pluralPack uses correct Hebrew plurals for presets", () => {
  assert.equal(pluralPack("מארז", 1), "מארז");
  assert.equal(pluralPack("מארז", 2), "מארזים");
  assert.equal(pluralPack("מגש", 3), "מגשים");
  assert.equal(pluralPack("קרטונית", 2), "קרטוניות"); // NOT קרטוניתים
  assert.equal(pluralPack("דיספליי", 2), "דיספליי");  // loanword: no mangled suffix
  assert.equal(pluralPack("שקית", 2), "שקית");        // unknown free-text: keep as-is, no "ים"
});

t("the note says once what the number became, and why", () => {
  assert.equal(roundedNote(tray12, 24), "עיגלנו ל־24 יחידות — המוצר נמכר במגשים שלמים.");
  assert.equal(roundedNote({ display_qty: 36 }, 2880), "עיגלנו ל־2,880 יחידות — המוצר נמכר במארזים שלמים.");
});

t("a quantity field: digits only, empty stays empty, and there is a most", () => {
  for (const [typed, is] of [["", ""], ["5", "5"], ["50", "50"], ["050", "50"], ["0", "0"], ["00", "0"], ["1,200", "1200"], ["50 יח", "50"], ["-3", "3"], ["abc", ""], [" ", ""]]) assert.equal(typedQuantity(typed), is, `"${typed}"`);
  assert.equal(typedQuantity("123456"), "99999");
  assert.equal(typedQuantity("6920260008339"), "99999", "a barcode in the field of the quantity");
  assert.equal(MAX_UNITS, 99_999);
  assert.equal(resolveQuantity({ price: 2 }, 4 * 2880).units, 11_520, "four cartons of 2,880 fit");
});

// Names of real products. What the button "קרטון (N)" puts into the cart when the database has no carton for them.
t("the carton in the name, in every way it is written", () => {
  for (const [name, carton] of [
    // "קרטון N", also without a space, with two, and before a word
    ["לגו מיינקראפט ענק 1/4 קרטון72 יח", 72], ["קלפים ריאל 1/36 קרטון  2880", 2880], ["כדור גומי מדריד איכותי 1/12 קרטון 300 חח", 300], ["סט תעופה בקופסה קרטון48 יח", 48],
    ["טלפון קיטי מיוחד בדיספלאי1/12 קרטון 432", 432], ["פנס לד לאופניים קרטון 300 יח", 300], ["סליים זואי 1/72  קרטון 864", 864], ["מנעול בנוני לאופניים 65 ס\"מ קרטון 200", 200],
    // "ק N"
    ["פרוזן בדיספלאי 1/12 ק 288", 288], ["קלפי דרדסים 1/36 ק 2880", 2880], ["נגו המבורגר גדול 1/6 ק 36 יח", 36], ["חוברת צביעה ומדבקות דרדסים 112 ק 504", 504], ["חוברת צביעה ומדבקות לול 1/12 ק 502", 502], ["כלב מפרץ אורות ק 140", 140],
    // "N יח"
    ["זוג מחבטים בתיק 30 יח", 30], ["עגלה ותיק ירוק ג'ינס גדולה בקופסה 12יח", 12], ["3 בובות לוחמים בטמן גדול בבליסטר 72 יח", 72], ["30 חצים בלוח 320 יח", 320], ["רשת ל 25 בשקית 200 יח", 200],
    ["לגו עכביש 1/16 480 יח", 480], ["קלפים זהב 1/15 פוקימון  900 יח", 900], ["פרווה ברווז  27  ס\"מ 1/6 200 יח", 200], ["קוביה קרח גוצ'י חדש בדיספלאי 1/12  96 יח", 96], ["רובה ג'לי ברזל מיוחד 36 יח נטו", 36],
  ]) assert.equal(cartonInName(name), carton, name);
});

t("a number of pieces is not a carton", () => {
  for (const [name, carton] of [
    // What is inside comes first. The button put 2,000 units into the cart, for ₪20,000.
    ["כדורי ג'לי 2000 יח ענק 40 יח", 40], ["כדורי ג'לי 700 יח 1/12 בדיספלאי 144 יח 7-8", 144], ["כדורי ג'לי 10000 ח 50 יח", 50],
    // The carton is said in words.
    ["קלפים שחור 1/25 פוקימון 20 יח קרטון 400", 400], ["קלפי פוקימון 1/30 דיספלאי 20 יח קרטון 840", 840], ["חישוק 45 ס\"מ 1/ 10 יח  קרטון 100", 100], ["חישוק צבעוני 55 ס\"מ 10 יח קרטון 100", 100],
    ["מכוניות לבובו 5 יחי בקופסא ק 192", 192], ["מכוניות סטיצ 5 יחידות בקופסא ק 192", 192],
    // Only the pieces in the box, or in the pack.
    ["מכוניות מיינקראפט 5 יח בקופסא", null], ["סקייטבורד אצבעות 4 יח בקופסה", null],
    ["קלפי פוקימון 1/25 שחור אלוגרמה 20 יח", null], ["קלפי פוקימון 1/25 כסף אלוגרמה 20 יח בקופסה", null], ["קלפי פוקימון  1/10 שחור אלוגרמה 15 יח", null],
    // So many packs, not units.
    ["קלפי ברצלונה 2025 1/36 ק 80 חבילות", null], ["קלפי מיינקראפט 1/36 ק 80 ח", null],
  ]) assert.equal(cartonInName(name), carton, name);
});

t("no carton in the name", () => {
  for (const name of ["", null, undefined, "מוצר A02", "חוברת צביעה ומדבקות סטיצ 1/12", "קוביה 2 על 2 מיוחדת", "כבל 2 מטר טייפ סי לאייפון", "מנעול ומחזיק לאופניים 1.2 ס\"מ", "כדור פוציוולי שחור כתום", "1 יח", "קרטון 1", "קרטון 20000"]) assert.equal(cartonInName(name), null, String(name));
});

console.log(`\n${n} tests passed`);
