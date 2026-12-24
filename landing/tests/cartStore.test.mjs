// The cart (lib/cartStore.ts): two screens and two tabs that write, two people on
// one phone, damaged and blocked storage. The real module, on pretend tabs that
// share one localStorage.
import { strict as assert } from "node:assert";
import { loadTs } from "./parity/load-ts.mjs";

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("✓", name); };
const KEY = "kt_cart_v2", OWNER = "kt_cart_owner";
const line = (qty, more = {}) => ({ qty, name: "כדור", price: 5, sku: "1", picture_link: "x", ...more });
const row = (id, more = {}) => ({ id, name: `מוצר ${id}`, category: "כדורים", picture_link: `pic-${id}`, rotation_override: null, price: 10, sku: `s${id}`, barcode: "", unit_name: null, display_qty: 1, display_name: null, carton_qty: null, min_order_qty: 1, order_step: 1, sell_by: "unit", ...more });

/** One phone. `open()` = a tab with its own copy of the module. */
function newPhone(data = {}) {
  const phone = { data: { ...data }, blocked: false, full: false, room: Infinity, tabs: [] };
  phone.size = (d = phone.data) => Object.entries(d).reduce((sum, [k, v]) => sum + k.length + v.length, 0);
  const storage = (tab) => {
    const check = () => { if (phone.blocked) throw new Error("SecurityError"); };
    const tell = (key) => { for (const other of phone.tabs) if (other !== tab) other.news.push(key); };
    return {
      getItem: (k) => { check(); return phone.data[k] ?? null; },
      setItem: (k, v) => { check(); if (phone.full || phone.size({ ...phone.data, [k]: v }) > phone.room) throw new Error("QuotaExceededError"); phone.data[k] = v; tell(k); },
      removeItem: (k) => { check(); if (k in phone.data) { delete phone.data[k]; tell(k); } },
    };
  };
  /** `uid` null = nobody is signed in. */
  phone.open = async (uid = "dana", { flags = {} } = {}) => {
    const events = {}, bells = new Set();
    const tab = { uid, news: [], drawn: 0 };
    const on = (type, f) => { (events[type] ??= []).push(f); };
    const id = `ktCart${Math.random().toString(36).slice(2)}`;
    globalThis[id] = { window: { get localStorage() { if (phone.blocked) throw new Error("SecurityError"); return tab.storage; }, addEventListener: on }, document: { visibilityState: "visible", addEventListener: on }, uid: () => tab.uid, bells };
    tab.storage = storage(tab);
    const { featureFlags } = await loadTs("featureFlags");
    const m = await loadTs("cartStore", {
      "./identity": `const me = globalThis.${id}; export const currentUid = () => me.uid(); export const subscribe = (f) => { me.bells.add(f); return () => {}; };`,
      "./featureFlags": `export const featureFlags = ${JSON.stringify({ ...featureFlags, ...flags })};`,
      // What React does with it: hears the bell, and draws only when the value is another one.
      react: `export const useSyncExternalStore = (sub, get) => { const seen = { value: get(), draws: 0 }; sub(() => { const v = get(); if (!Object.is(v, seen.value)) { seen.value = v; seen.draws++; } }); return seen; };`,
    }, `const { window, document } = globalThis.${id};`);
    Object.assign(tab, m, {
      fire: (type, e = {}) => { for (const f of events[type] ?? []) f(e); },
      /** The storage events of the other tabs arrive. */
      hear() { for (const key of tab.news.splice(0)) tab.fire("storage", { key }); },
      becomes(next) { tab.uid = next; for (const f of bells) f(); },
    });
    phone.tabs.push(tab);
    return tab;
  };
  phone.stored = () => JSON.parse(phone.data[KEY] ?? "null");
  return phone;
}

await t("the key and the shape of a line are the ones from before", async () => {
  const phone = newPhone();
  const tab = await phone.open();
  assert.deepEqual(tab.putInCart(row("a"), 8.5, () => 3), { units: 3, displays: 0, cartons: null, wasAdjusted: false, priceTotal: 25.5, step: 1 });
  assert.deepEqual(phone.stored(), { a: { qty: 3, name: "מוצר a", price: 8.5, sku: "sa", picture_link: "pic-a", display_qty: 1, display_name: null } });
});

await t("whole packs, whatever is asked; the cap never breaks a pack; 0 takes the line out", async () => {
  const phone = newPhone();
  const tab = await phone.open();
  const pack = row("a", { display_qty: 12, sell_by: "display", display_name: "מארז" });
  const got = tab.putInCart(pack, 2, () => 13);
  assert.deepEqual([got.units, got.wasAdjusted], [24, true]);
  assert.equal(tab.putInCart(pack, 2, (have) => have + 12).units, 36);
  assert.equal(tab.putInCart(pack, 2, () => 1e9).units, 100_008);
  assert.equal(phone.stored().a.display_qty, 12);
  tab.putInCart(pack, 2, () => 0);
  assert.deepEqual(phone.stored(), {});
});

await t("a price that is not known is stored as 0, never as nothing", async () => {
  const phone = newPhone();
  const tab = await phone.open();
  tab.putInCart(row("a", { price: null }), null, () => 1);
  assert.equal(phone.stored().a.price, 0);
});

await t("two tabs add at the same moment: no line is lost, although neither heard of the other", async () => {
  const phone = newPhone();
  const one = await phone.open(), two = await phone.open();
  one.putInCart(row("a"), 1, () => 1);
  two.putInCart(row("b"), 2, () => 2);
  one.putInCart(row("c"), 3, () => 3);
  assert.deepEqual(Object.keys(phone.stored()), ["a", "b", "c"]);
  assert.deepEqual(Object.keys(one.getCart()), ["a", "b", "c"]);
  two.hear();
  assert.deepEqual(Object.keys(two.getCart()), ["a", "b", "c"]);
});

await t("only the card whose number changed is drawn again", async () => {
  const phone = newPhone({ [KEY]: JSON.stringify({ a: line(1), b: line(2) }) });
  const tab = await phone.open();
  const cards = Object.fromEntries(["a", "b", "c"].map((id) => [id, tab.useCartQty(id)]));
  assert.deepEqual([cards.a.value, cards.b.value, cards.c.value], [1, 2, 0]);
  tab.putInCart(row("b"), 5, () => 3);
  assert.deepEqual([cards.a.draws, cards.b.draws, cards.c.draws], [0, 1, 0]);
  assert.equal(cards.b.value, 3);
});

await t("a change that changes nothing writes nothing and draws nothing", async () => {
  const phone = newPhone({ [KEY]: JSON.stringify({ a: line(1) }) });
  const tab = await phone.open();
  const cart = tab.useCart(), before = phone.data[KEY];
  tab.updateCart((c) => c);
  assert.equal(cart.draws, 0);
  assert.equal(phone.data[KEY], before);
});

await t("the first person ever signed in keeps the cart that is on the phone", async () => {
  const phone = newPhone({ [KEY]: JSON.stringify({ a: line(4) }) });
  const tab = await phone.open("dana");
  assert.equal(tab.getCart().a.qty, 4);
  assert.equal(phone.data[OWNER], "dana");
});

await t("the next person finds an empty cart, and the first one finds his lines again", async () => {
  const phone = newPhone({ [KEY]: JSON.stringify({ a: line(4) }) });
  const tab = await phone.open("dana");
  const cart = tab.useCart();
  tab.becomes(null);
  assert.deepEqual(cart.value, {}, "signed out: nothing is shown");
  assert.equal(phone.stored().a.qty, 4, "and nothing is lost");
  tab.becomes("noa");
  assert.deepEqual(cart.value, {});
  tab.putInCart(row("b"), 9, () => 1);
  assert.deepEqual(Object.keys(phone.stored()), ["b"]);
  tab.becomes(null); tab.becomes("dana");
  assert.deepEqual(Object.keys(cart.value), ["a"]);
  tab.becomes(null); tab.becomes("noa");
  assert.deepEqual(Object.keys(cart.value), ["b"]);
});

await t("the person changes in another tab: this one follows, and does not put the old lines back", async () => {
  const phone = newPhone({ [KEY]: JSON.stringify({ a: line(4) }) });
  const one = await phone.open("dana"), two = await phone.open("dana");
  one.becomes("noa");
  two.uid = "noa"; // signed in, and the bell has not rung here yet
  two.putInCart(row("b"), 9, () => 1);
  assert.deepEqual(Object.keys(phone.stored()), ["b"]);
  assert.deepEqual(Object.keys(JSON.parse(phone.data[`${KEY}:dana`])), ["a"]);
});

await t("nobody is signed in: nothing is shown and nothing is written", async () => {
  const phone = newPhone({ [KEY]: JSON.stringify({ a: line(4) }), [OWNER]: "dana" });
  const tab = await phone.open(null);
  assert.deepEqual(tab.getCart(), {});
  tab.updateCart(() => ({ b: line(1) }));
  assert.deepEqual(Object.keys(phone.stored()), ["a"]);
});

await t("damaged: not JSON, a list, lines that are no lines", async () => {
  for (const bad of ["{", "null", "[]", "5", '"x"', JSON.stringify({ a: null, b: 7, c: "x", d: {}, e: line(0), f: line("many") })]) {
    const phone = newPhone({ [KEY]: bad });
    const tab = await phone.open();
    assert.deepEqual(tab.getCart(), {}, bad);
    tab.putInCart(row("a"), 1, () => 1);
    assert.deepEqual(Object.keys(phone.stored()), ["a"]);
  }
  const phone = newPhone({ [KEY]: JSON.stringify({ a: null, b: line(2) }) });
  assert.deepEqual(Object.keys((await phone.open()).getCart()), ["b"]);
});

await t("blocked storage: the page remembers, and forgets when somebody else signs in", async () => {
  const phone = newPhone();
  phone.blocked = true;
  const tab = await phone.open("dana");
  tab.putInCart(row("a"), 1, () => 2);
  tab.putInCart(row("b"), 1, () => 1);
  assert.deepEqual(Object.keys(tab.getCart()), ["a", "b"]);
  tab.becomes("noa");
  assert.deepEqual(tab.getCart(), {});
});

await t("full storage: the page remembers, and writes again when there is room", async () => {
  const phone = newPhone({ [KEY]: JSON.stringify({ a: line(1) }), [OWNER]: "dana" });
  const tab = await phone.open("dana");
  phone.full = true;
  tab.putInCart(row("b"), 1, () => 1);
  tab.putInCart(row("c"), 1, () => 1);
  assert.deepEqual(Object.keys(tab.getCart()), ["a", "b", "c"]);
  phone.full = false;
  tab.putInCart(row("d"), 1, () => 1);
  assert.deepEqual(Object.keys(phone.stored()), ["a", "b", "c", "d"]);
});

await t("full storage and another person: he does not see the lines of the first one", async () => {
  const phone = newPhone({ [KEY]: JSON.stringify({ a: line(1) }), [OWNER]: "dana" });
  phone.full = true;
  const tab = await phone.open("noa");
  assert.deepEqual(tab.getCart(), {});
});

await t("a tab that slept, or a page out of the back/forward cache, looks again", async () => {
  const phone = newPhone();
  const one = await phone.open(), two = await phone.open();
  const cart = one.useCart();
  two.putInCart(row("a"), 1, () => 1);
  one.news.length = 0; // it never heard of it
  one.fire("pageshow", { persisted: true });
  assert.deepEqual(Object.keys(cart.value), ["a"]);
  two.putInCart(row("b"), 1, () => 1);
  one.fire("visibilitychange");
  assert.deepEqual(Object.keys(cart.value), ["a", "b"]);
});

await t("ff_cached_identity off: one cart per phone, as before", async () => {
  const phone = newPhone({ [KEY]: JSON.stringify({ a: line(1) }) });
  const tab = await phone.open(null, { flags: { ff_cached_identity: false } });
  assert.deepEqual(Object.keys(tab.getCart()), ["a"]);
  tab.updateCart((c) => ({ ...c, b: line(1) }));
  assert.deepEqual(Object.keys(phone.stored()), ["a", "b"]);
  assert.equal(OWNER in phone.data, false);
});

await t("nearly full storage and another person: everybody keeps his own lines", async () => {
  const phone = newPhone(), tab = await phone.open("dana");
  for (let i = 0; i < 12; i++) tab.putInCart(row(`a${i}`), 5, () => i + 1);
  const hers = phone.stored();
  phone.room = phone.size() + 500; // less than her lines take
  tab.becomes("noa");
  assert.deepEqual(tab.getCart(), {});
  for (const id of ["b", "c"]) tab.putInCart(row(id), 5, () => 6);
  assert.deepEqual(Object.keys(phone.stored()), ["b", "c"]);
  tab.becomes("dana");
  assert.deepEqual(phone.stored(), hers);
  tab.becomes("noa");
  assert.deepEqual(Object.keys(phone.stored()), ["b", "c"]);
});

await t("cartons of 2,880 add up: the fourth is not cut to 9,999", async () => {
  const phone = newPhone(), tab = await phone.open();
  const cards = row("a", { display_qty: 36, sell_by: "display" });
  for (const units of [2880, 5760, 8640, 11_520, 14_400]) assert.equal(tab.putInCart(cards, 2, (have) => have + 2880).units, units);
});

await t("a cart of exactly the minimum comes to exactly the minimum", async () => {
  const { cartSum } = await newPhone().open();
  // A real cart with 20% off. Added up as they are it is 3499.9999999999995.
  const real = [{ price: 4.8, qty: 2 }, { price: 2, qty: 96 }, { price: 5.6, qty: 589 }];
  assert.ok(real.reduce((s, l) => s + l.price * l.qty, 0) < 3500);
  assert.equal(cartSum(real), 3500);
  assert.equal(cartSum([]), 0);
  assert.equal(cartSum([{ price: 0.01, qty: 1 }]), 0.01);
  assert.equal(cartSum([{ price: undefined, qty: 5 }, { price: 1.1, qty: 3 }]), 3.3, "a damaged line does not spoil the others");
  // Against the same sum counted in whole agorot from the start, with every price that a discount can make.
  let seed = 11;
  const random = (max) => (seed = (seed * 48271) % 2147483647) % max;
  for (let i = 0; i < 20_000; i++) {
    const lines = Array.from({ length: 1 + random(40) }, () => ({ agorot: 1 + random(30_000), qty: 1 + random(i % 10 ? 600 : 99_999) }));
    const want = lines.reduce((s, l) => s + BigInt(l.agorot) * BigInt(l.qty), 0n);
    assert.equal(cartSum(lines.map((l) => ({ price: l.agorot / 100, qty: l.qty }))), Number(want) / 100);
  }
});

await t("an order is in: what was sent leaves the cart, and what she added while it was on its way stays", async () => {
  const phone = newPhone(), tab = await phone.open("dana");
  tab.putInCart(row("a"), 5, () => 144);
  tab.putInCart(row("b"), 5, () => 3);
  tab.putInCart(row("less"), 5, () => 10);
  const sent = tab.getCart();
  tab.putInCart(row("a"), 5, () => 146);
  tab.putInCart(row("less"), 5, () => 4);
  tab.putInCart(row("new"), 5, () => 7);
  tab.takeOutOfCart("dana", sent);
  assert.deepEqual(Object.entries(phone.stored()).map(([id, l]) => [id, l.qty]), [["a", 2], ["new", 7]]);
  assert.deepEqual(tab.getCart(), phone.stored());
});

await t("an order is in: the lines of the one who sent it go, wherever they are by now", async () => {
  const phone = newPhone(), tab = await phone.open("dana");
  const send = (id, qty) => { tab.putInCart(row(id), 5, () => qty); return tab.getCart(); };
  tab.takeOutOfCart("dana", send("a", 2)); // she is still here
  assert.deepEqual([tab.getCart(), phone.stored()], [{}, {}]);
  let sent = send("b", 2);
  tab.becomes("noa");
  send("c", 3);
  tab.takeOutOfCart("dana", sent); // hers wait, and the cart of this phone is Noa's
  assert.deepEqual(Object.keys(phone.stored()), ["c"]);
  tab.becomes("dana");
  assert.deepEqual(tab.getCart(), {});
  sent = send("d", 1);
  send("e", 6); // not in the order
  tab.becomes(null); // she signed out meanwhile, and nobody came after her
  tab.takeOutOfCart("dana", sent);
  tab.becomes("dana");
  assert.deepEqual(Object.keys(tab.getCart()), ["e"]);
  phone.blocked = true;
  tab.takeOutOfCart("noa", sent);
});

await t("\"to the cart\": asked for on one page, and good for one opening", async () => {
  const tab = await newPhone().open();
  assert.equal(tab.cartWanted(), false);
  tab.wantCart();
  assert.equal(tab.cartWanted(), true);
  assert.equal(tab.cartWanted(), true, "looking at it is not opening it");
  tab.cartIsOpen();
  assert.equal(tab.cartWanted(), false);
});

console.log(`\n${n} cartStore tests passed`);
