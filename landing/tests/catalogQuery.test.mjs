// Browsing and searching on the phone (lib/catalogQuery.ts) gives what the server
// gives. The lists in tests/parity/golden.json came out of a real Postgres with
// the live functions; every rank is compared to the last bit.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadTs } from "./parity/load-ts.mjs";
import { PRODUCTS } from "./parity/names.mjs";

const { ranked, runQuery, shownFor } = await loadTs("catalogQuery");
const golden = JSON.parse(readFileSync(new URL("./parity/golden.json", import.meta.url), "utf8"));
const rows = golden.order.map((i) => PRODUCTS[i]);
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("✓", name); };

const bytes = new DataView(new ArrayBuffer(4));
const bits = (x) => { bytes.setFloat32(0, x); return bytes.getUint32(0).toString(16).padStart(8, "0"); };
const fingerprint = (list) => createHash("md5").update(list.map(([r, rank]) => r.id + bits(rank)).join(",")).digest("hex").slice(0, 8);
for (const [what, member] of [["search_products", true], ["catalog_public", false], ["catalog_public in a category", false]]) {
  t(`${what}: ${golden[what].length} searches, as Postgres answered them (${golden.made})`, () => {
    assert.ok(golden[what].length >= 300);
    for (const [s, c, count, f] of golden[what]) {
      const mine = ranked(c === "all" ? rows : rows.filter((r) => r.category === c), s, member);
      assert.equal(mine.length, count, `"${s}" in ${c}`);
      assert.equal(fingerprint(mine), f, `"${s}" in ${c}`);
    }
  });
}

const mk = (id, name, price, category = "כדורים", more = {}) => ({ id, name, price, category, sku: null, barcode: null, ...more });
const shop = [
  mk("1", "אוטו", 5, "בנים", { sku: "A-77" }), mk("2", "בובה LED", 10, "בנות"), mk("3", "כדור", 5), mk("4", "כדור ים", null), mk("5", "כדורים 1/12", 20), mk("6", "סליים", 4.99, "", { barcode: "7290" }),
];
const ask = (q, rules = "member") => runQuery({ rows: shop }, { text: "", category: "all", sort: "name", ...q }, rules);
const ids = (f) => f.rows.map((r) => r.id).join("");

t("no filter: the catalogue itself, not a copy", () => {
  assert.equal(ask({}).rows, shop);
  assert.deepEqual([ask({}).search, ask({}).fuzzy], [false, false]);
});

t("category, price range (from 5, up to and not including 10), order", () => {
  assert.equal(ids(ask({ category: "כדורים" })), "345");
  assert.equal(ids(ask({ category: "אין כזאת" })), "");
  assert.equal(ids(ask({ lo: 5, hi: 10 })), "13");
  assert.equal(ids(ask({ hi: 5 })), "6");
  assert.equal(ids(ask({ lo: 20 })), "5");
  assert.equal(ids(ask({ lo: 5, sort: "price_desc" })), "5213");
  assert.equal(ids(ask({ lo: 5, sort: "price_asc" })), "1325", "equal prices stay in the order of names");
  assert.deepEqual(shop.map((r) => r.id).join(""), "123456", "sorting never touches the catalogue");
});

t("ranges and order by price go by what he pays, not by the list", () => {
  // 12% off, and a special price for the most expensive one.
  const pays = (r) => (r.id === "5" ? 1 : r.price === null ? null : Math.round(r.price * 88) / 100);
  const his = (q) => ids(runQuery({ rows: shop }, { text: "", category: "all", sort: "name", ...q }, "member", pays));
  assert.equal(his({ hi: 5 }), "1356", "4.40, 4.40, 1.00 and 4.39");
  assert.equal(his({ lo: 5, hi: 10 }), "2", "8.80");
  assert.equal(his({ lo: 20 }), "");
  assert.equal(his({ sort: "price_asc" }), "456132", "without a price first, as in the list");
  assert.equal(his({ sort: "price_desc" }), "213654");
  assert.equal(his({ lo: 1, sort: "price_asc" }), "56132");
  assert.equal(his({ text: "כדור", hi: 1, sort: "price_desc" }), "345", "a search is not cut and not sorted by price");
  assert.equal(shop.map((r) => r.id).join(""), "123456");
});

t("one letter filters a customer's list by name and codes, and only orders a guest's", () => {
  assert.equal(ids(ask({ text: "ס" })), "6");
  assert.equal(ids(ask({ text: "9" })), "6", "a digit of the barcode");
  assert.equal(ids(ask({ text: "l", category: "בנות" })), "2");
  const guest = ask({ text: "ס" }, "public");
  assert.equal(ids(guest), "612345");
  assert.equal(guest.fuzzy, false);
});

t("a search: a customer in the whole shop, a guest in his category; the price range does not count", () => {
  assert.equal(ids(ask({ text: "כדור", category: "בנים", hi: 1, sort: "price_desc" })), "345");
  assert.equal(ids(ask({ text: "כדור", category: "בנים" }, "public")), "");
  assert.equal(ids(ask({ text: "כדור", category: "כדורים" }, "public")), "345");
});

t("codes are found only by whoever sees them", () => {
  assert.equal(ids(ask({ text: "a-77" })), "1");
  assert.equal(ids(ask({ text: "7290" })), "6");
  assert.equal(ids(runQuery({ rows: shop.map((r) => ({ ...r, sku: null, barcode: null })) }, { text: "7290", category: "all", sort: "name" }, "public")), "");
});

t("similar results are called similar", () => {
  assert.equal(ask({ text: "סליים" }).fuzzy, false);
  const near = ask({ text: "סלאים" });
  assert.equal(ids(near), "6");
  assert.equal(near.fuzzy, true);
  assert.deepEqual([ask({ text: "xyzzy" }).rows.length, ask({ text: "xyzzy" }).fuzzy], [0, false]);
});

t("signs of LIKE and PostgREST in the text are just text", () => {
  for (const text of ["%", "_", "(", "%%", "כדור%", "כדור_ים", "כדור,ים"]) assert.doesNotThrow(() => ask({ text }));
  assert.equal(ids(ask({ text: "%" })), "123456", "nothing is left of it: no search");
  assert.equal(ids(ask({ text: "כדור%" })), "345");
});

t("a search in a category stays there, says how much there is elsewhere, and never ends with nothing when the others have it", () => {
  const see = (q, everywhere = false) => { const x = shownFor({ rows: shop2 }, { text: "", category: "all", sort: "name", ...q }, everywhere); return [ids(x), x.only, x.notHere, x.more]; };
  const shop2 = [mk("1", "בובת ענק", 5, "מבצעים"), mk("2", "כדור גומי", 5, "מבצעים"), mk("3", "כדור קטן", 5, "כדורים"), mk("4", "כדור רגל", 5, "כדורים"), mk("5", "כדוריות", 5, "בנות")];
  assert.deepEqual(see({ text: "כדור", category: "מבצעים" }), ["2", true, false, 3]);
  assert.deepEqual(see({ text: "כדור", category: "מבצעים" }, true), ["2345", false, false, 0]);
  assert.deepEqual(see({ text: "כדור" }), ["2345", false, false, 0]);
  assert.deepEqual(see({ text: "בובת", category: "כדורים" }), ["1", false, true, 0]);
  assert.deepEqual(see({ text: "מטוס", category: "כדורים" }), ["", false, false, 0]);
  assert.deepEqual(see({ category: "כדורים" }), ["34", false, false, 0], "no search");
});

t("names that hold the text come first inside every page of 48, not across pages", () => {
  // All of them have rank 1 by their code; two also by their name.
  const many = Array.from({ length: 60 }, (_, i) => mk(`${i}`, i === 20 || i === 55 ? `אוטו 77 ${i}` : `אוטו ${i + 100}`, 1, "ב", { sku: `x77-${i}` }));
  const got = runQuery({ rows: many }, { text: "77", category: "all", sort: "name" }, "member").rows.map((r) => Number(r.id));
  assert.deepEqual([got.length, got[0], got[1], got[48], got[49]], [60, 20, 0, 55, 48]);
});

t("fast: 689 products, a search takes a few milliseconds at most", () => {
  runQuery({ rows }, { text: "כדור", category: "all", sort: "name" }, "member");
  const from = process.cpuUsage(); // work, not time: a busy machine makes everything slow
  for (const [s] of golden.search_products.slice(0, 200)) runQuery({ rows }, { text: s, category: "all", sort: "name" }, "member");
  const { user, system } = process.cpuUsage(from), each = (user + system) / 1000 / 200;
  assert.ok(each < 10, `${each} ms`);
});

console.log(`\n${n} catalogQuery tests passed`);
