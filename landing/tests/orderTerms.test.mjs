// The prices a manager sets for one order (lib/orderTerms.ts with lib/pricing.ts), and what this phone keeps of them
// (lib/orderFor.ts): the real modules, on a pretend phone.
import { strict as assert } from "node:assert";
import { loadTs } from "./parity/load-ts.mjs";

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("✓", name); };
const ME = "me", HIM = "him";
const { withTerms, typedPrice, typedPercent, cleanTerms, NO_TERMS } = await loadTs("orderTerms");
const { buildPriceMap, resolvePrice, regularPrice } = await loadTs("pricing");
const row = (product_id, price, user_id = null) => ({ product_id, user_id, price });

await t("a price set by hand is final, and what stands under it is known", () => {
  const map = withTerms(buildPriceMap([row("a", 80), row("b", 55, HIM)], HIM), { pct: 0, prices: { a: 12.34, b: 0, c: 7 } });
  assert.deepEqual(["a", "b", "c"].map((id) => resolvePrice(id, 100, map, 25)), [12.34, 0, 7]);
  assert.deepEqual(["a", "b", "c", "d"].map((id) => regularPrice(id, 100, map, 25)), [60, 55, 75, 75]);
});
await t("a percentage comes off the list price, off the price for everybody, and off his special price", () => {
  const map = withTerms(buildPriceMap([row("a", 80), row("b", 55, HIM)], HIM), { pct: 10, prices: { c: 7 } });
  assert.deepEqual(["a", "b", "c", "d"].map((id) => resolvePrice(id, 100, map, 10)), [72, 49.5, 7, 90]);
  assert.equal(regularPrice("c", 100, map, 10), 90);
});
await t("whole agorot; nothing becomes free by rounding; 100% is a gift", () => {
  const map = new Map();
  assert.equal(resolvePrice("x", 38, map, 7.77), 35.05);
  assert.equal(resolvePrice("x", 1, map, 99.5), 0.01);
  assert.equal(resolvePrice("x", 0.01, map, 99.99), 0.01);
  assert.equal(resolvePrice("x", 38, map, 100), 0);
  assert.equal(resolvePrice("x", 38, map, 101), resolvePrice("x", 38, map, 99)); // what no field lets through stays as it was
});
await t("nothing set: the same map, not a copy", () => { const map = buildPriceMap([row("a", 1)], ME); assert.equal(withTerms(map, NO_TERMS), map); });
await t("the map it is given does not change", () => { const map = buildPriceMap([row("a", 5, HIM)], HIM); withTerms(map, { pct: 5, prices: { a: 1 } }); assert.deepEqual([...map], [["a", { mine: 5 }]]); });

await t("what he types", () => {
  for (const [text, is] of [["12.5", 12.5], ["12,50", 12.5], ["1,200", 1200], ["1,200.5", 1200.5], ["₪ 38", 38], ["0", 0], [".5", 0.5], ["7.", 7], ["1.005", 1.01], ["1000000", 1_000_000],
    ["1000000.01", null], ["-5", null], ["", null], ["abc", null], ["1.2.3", null], ["1e3", null]]) assert.equal(typedPrice(text), is, text);
  for (const [text, is] of [["7,5", 7.5], ["12.5%", 12.5], ["100", 100], ["100.01", null], ["0", 0]]) assert.equal(typedPercent(text), is, text);
});
await t("what is damaged on the phone counts as nothing", () => {
  for (const x of [null, 5, "x", {}, { pct: "9" }, { pct: -1 }, { pct: 101, prices: null }, { pct: NaN, prices: { a: "3", b: -1, c: 2e6 } }]) assert.equal(cleanTerms(x), NO_TERMS, JSON.stringify(x));
  assert.deepEqual(cleanTerms({ pct: 5, prices: { a: 3, b: "x" }, at: 1 }), { pct: 5, prices: { a: 3 } });
});

// ------------------------------------------------------------------------------------------------- what is kept --

const line = (price, qty = 2) => ({ qty, name: "x", price, sku: "", picture_link: "" });
/** A page on this phone: a new copy of the module, the same storage. */
async function open(phone) {
  const id = `ktOrder${Math.random().toString(36).slice(2)}`;
  const catalog = { byId: new Map([["a", { price: 100 }], ["b", { price: 40 }]]), priceMap: buildPriceMap([row("b", 30)], ME), discount: 0 };
  globalThis[id] = { window: { localStorage: { getItem: (k) => phone.data[k] ?? null, setItem: (k, v) => { phone.data[k] = v; }, removeItem: (k) => { delete phone.data[k]; } }, addEventListener() {}, removeEventListener() {} }, phone, catalog };
  return loadTs("orderFor", {
    react: "export const useMemo = (f) => f(); export const useSyncExternalStore = (s, get) => get();",
    "./cartStore": `const { phone } = globalThis.${id}; export const getCart = () => phone.cart; export const updateCart = (f) => { phone.cart = f(phone.cart); };`,
    "./catalogStore": `const { catalog } = globalThis.${id}; export const getCatalog = () => catalog; export const useCatalog = () => catalog;`,
    "./identity": `const { phone } = globalThis.${id}; export const currentUid = () => phone.uid; export const getIdentity = () => ({ profile: { role: phone.role } }); export const subscribe = () => () => {};`,
    "./supabaseClient": `const { phone } = globalThis.${id}; export const supabase = { from: () => ({ select: () => ({ eq: async () => ({ data: phone.special, error: null }) }) }) };`,
  }, `const { window } = globalThis.${id};`);
}
const newPhone = () => ({ data: {}, uid: ME, role: "manager", cart: { a: line(100), b: line(30) }, special: [row("b", 25, HIM)] });
const prices = (phone) => Object.values(phone.cart).map((l) => l.price);
const card = { rivhit_id: 7, name: "לקוח", city: null, phone: null, discount_percent: 10, user_id: HIM, last_order_at: null };

await t("the cart follows the percentage, the price by hand and the customer, and the hand wins", async () => {
  const phone = newPhone(), m = await open(phone);
  m.setPercent(20);
  assert.deepEqual(prices(phone), [80, 24]);
  m.setPrice("a", 55.5);
  await m.chooseCustomer(card);
  assert.deepEqual(prices(phone), [55.5, 20]); // 20% off his special price of 25, and not his 10% as well
  m.setPercent(0);
  assert.deepEqual(prices(phone), [55.5, 25]);
  m.setPrice("a", null);
  assert.deepEqual(prices(phone), [90, 25]);
  m.clearCustomer();
  assert.deepEqual(prices(phone), [100, 30]);
});
await t("all of it is there after a reload; a customer who signs in on this phone has none of it", async () => {
  const phone = newPhone(), m = await open(phone);
  m.setPercent(12.5); m.setPrice("b", 0); m.addCustomer({ name: "חנות", phone: "", city: "", vat_number: "" });
  const again = await open(phone);
  assert.deepEqual(again.getTerms(), { pct: 12.5, prices: { b: 0 } });
  assert.equal(again.getOrderFor().added.name, "חנות");
  assert.equal(again.useShopCatalog().discount, 12.5);
  phone.role = "customer";
  const other = await open(phone);
  assert.deepEqual([other.getOrderFor(), other.getTerms().pct, other.useShopCatalog().discount], [null, 0, 0]);
});
await t("a new customer pays the general prices", async () => {
  const phone = newPhone(), m = await open(phone);
  await m.chooseCustomer(card);
  assert.deepEqual(prices(phone), [90, 25]);
  m.addCustomer({ name: "חנות", phone: "", city: "", vat_number: "" });
  assert.deepEqual(prices(phone), [100, 30]);
  assert.equal(await m.freshCustomer(m.getOrderFor()), m.getOrderFor());
});
await t("yesterday's percentage stays as long as its lines are in the cart, and is forgotten without them", async () => {
  const phone = newPhone();
  phone.data[`kt_order_terms:${ME}`] = JSON.stringify({ pct: 9, prices: {}, at: Date.now() - 86_400_000 });
  assert.equal((await open(phone)).getTerms().pct, 9);
  phone.cart = {};
  assert.equal((await open(phone)).getTerms().pct, 0);
});
await t("the order is in: everything ends, and what he added meanwhile keeps the price he gave it", async () => {
  const phone = newPhone(), m = await open(phone);
  m.setPercent(50); m.setPrice("a", 1); m.setPrice("b", 2); m.setPrice("c", 3); await m.chooseCustomer(card);
  delete phone.cart.a;
  m.endOrder(); // "a" was sent, "c" never got into the cart
  assert.deepEqual([m.getOrderFor(), m.getTerms()], [null, { pct: 0, prices: { b: 2 } }]);
  delete phone.cart.b;
  m.endOrder();
  assert.deepEqual([m.getTerms(), Object.keys(phone.data)], [NO_TERMS, []]);
});

console.log(`\n${n} tests passed`);
