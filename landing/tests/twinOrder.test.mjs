// Which order looks like one that was typed twice (lib/twinOrder.ts).
import { twinOf } from "../lib/twinOrder.ts";
let n = 0;
const ok = (name, yes) => { if (!yes) { console.error(`✗ ${name}`); process.exit(1); } n++; console.log(`✓ ${name}`); };
const order = (id, day, customer, from, to, more = {}) => ({ id, status: "new", created_at: `2026-12-${day}T10:00:00Z`, rivhit_customer_id: customer, order_items: Array.from({ length: to - from }, (_, i) => ({ product_id: `p${from + i}`, product_name: `מוצר ${from + i}` })), ...more });
const is = (o, all) => { const t = twinOf(o, all); return t && [t.order.id, t.same, t.lines]; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const old = order("old", 27, null, 0, 38), again = order("again", 28, 352, 2, 45), others = order("others", 28, 590, 24, 112);
ok("typed again the next day for a customer, with more in it", same(is(old, [others, again, old]), ["again", 36, 38]));
ok("the one with the customer is right, and says nothing", is(again, [others, again, old]) === null);
ok("an order that only shares some products is another one", is(old, [others, old]) === null);
ok("a cancelled one is no twin", is(old, [{ ...again, status: "cancelled" }, old]) === null);
ok("and a cancelled one asks nothing", is({ ...old, status: "cancelled" }, [again, old]) === null);
ok("more than a week apart: he orders the same again", is(old, [{ ...again, created_at: "2027-01-05T10:00:00Z" }, old]) === null);
ok("two customers with the same goods", is(order("a", 28, 7, 0, 20), [order("b", 27, 8, 0, 20)]) === null);
const first = order("first", 27, 7, 0, 20), second = order("second", 28, 7, 0, 20);
ok("the same customer twice: the later one says it", same(is(second, [second, first]), ["first", 20, 20]) && is(first, [second, first]) === null);
const none1 = order("n1", 27, null, 0, 20), none2 = order("n2", 28, null, 0, 20);
ok("both without a customer: also only the later one", same(is(none2, [none1, none2]), ["n1", 20, 20]) && is(none1, [none1, none2]) === null);
ok("three products in common say nothing", is(order("s", 27, null, 0, 3), [order("t", 28, 7, 0, 3)]) === null);
ok("the most alike of several", same(is(old, [order("less", 28, 5, 0, 30), again]), ["again", 36, 38]));
ok("lines without a product number are known by their name", is({ ...old, order_items: old.order_items.map(({ product_name }) => ({ product_name })) }, [{ ...again, order_items: again.order_items.map(({ product_name }) => ({ product_name })) }])?.[1] === 36);
ok("an order without lines", is(order("e", 27, null, 0, 0), [again]) === null && is(old, [{ ...again, order_items: null }]) === null);
console.log(`\n${n} twin order tests passed`);
