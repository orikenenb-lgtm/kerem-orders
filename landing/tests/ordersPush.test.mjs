// Tests for supabase/functions/rivhit-push/{engine,card,lib}.ts: an order reaches Rivhit once, and a customer card is opened once, whatever breaks on the way.
// A fake Rivhit SERVER behind the real adapter (quotes/rivhit.ts), a fake database with the same rules as the SQL.
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../node_modules/typescript/lib/typescript.js";

const here = dirname(fileURLToPath(import.meta.url));
const functions = join(here, "..", "..", "supabase", "functions");
const tmp = mkdtempSync(join(tmpdir(), "orders-"));
for (const file of ["quotes/engine", "quotes/rivhit", "rivhit-push/engine", "rivhit-push/card", "rivhit-push/lib"]) {
  mkdirSync(join(tmp, dirname(file)), { recursive: true });
  const js = ts.transpileModule(readFileSync(join(functions, `${file}.ts`), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  writeFileSync(join(tmp, `${file}.mjs`), js.replace(/(from ['"][^'"]+)\.ts(['"])/g, "$1.mjs$2"));
}
const load = (n) => import(pathToFileURL(join(tmp, `${n}.mjs`)).href);
const E = await load("rivhit-push/engine");
const C = await load("rivhit-push/card");
const L = await load("rivhit-push/lib");
const R = await load("quotes/rivhit");

const MIN = 60_000;
const T0 = Date.parse("2026-12-27T10:00:00Z");
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function world({ orders = [{}], card, accounts = {}, cards = [], stored = [] } = {}) {
  let clock = T0, tokens = 0;
  const w = { docs: [], calls: [], mode: "up", refs: new Set(), refuse: null, cut: null, accounts, cards: [...cards], stored: [...stored], refuseCard: null, learns: true };
  w.pass = (m) => { clock += m * MIN; };
  w.orders = orders.map((o, i) => ({
    id: uuid(i + 1), user_id: "u1", customer_id: 100 + i, customer_name: "לקוח", total: 74, note: "", created_at: new Date(T0).toISOString(),
    state: "waiting", marker: `KT-AAAAAAA${i}`, legacy: false, ref_no: 0, attempts: 0, first_at: null, last_at: null, customer_at: null, told_at: null, agent_id: 3,
    next_at: new Date(T0).toISOString(), lease: 0, token: null, doc_id: null,
    items: [{ name: "כדור", sku: "1", quantity: 12, price: "4.50", item_id: 7 }, { name: "בובה", sku: "2", quantity: 1, price: 20, item_id: 8 }], ...o,
  }));
  const of = (id) => w.orders.find((o) => o.id === id);
  const make = (b, extra = {}) => {
    const d = { document_type: 6, document_number: 8000 + w.docs.length, customer_id: b.customer_id, order: b.order ?? "", comments: b.comments, amount: b.items.reduce((s, i) => s + i.quantity * i.price_nis, 0), is_closed: false, is_cancelled: false, body: b, ...extra };
    w.docs.push(d);
    return d;
  };
  w.make = make;
  const answer = (status, body) => ({ status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
  const fetchImpl = async (url, { body }) => {
    const method = url.split("/").pop(), b = JSON.parse(body);
    w.calls.push(method);
    if (w.mode === "down") return answer(504, "<html>504 Gateway Time-out</html>");
    if (method === "Document.List") {
      if (w.mode === "blind") return answer(504, "<html></html>");
      return answer(200, { error_code: 0, data: { document_list: w.docs.filter((d) => !d.hidden) } });
    }
    if (method === "Customer.List") {
      if (w.mode === "blind") return answer(504, "<html></html>");
      return answer(200, { error_code: 0, data: { customer_list: w.cards.filter((c) => !c.hidden) } });
    }
    if (method === "Customer.New") {
      if (w.refuseCard) return answer(200, { error_code: -9, client_message: w.refuseCard });
      if (w.mode === "no-card") return answer(504, "<html></html>");
      // As Rivhit gives it back: the VAT number is a number.
      const c = { customer_id: 500 + w.cards.length, first_name: b.first_name, last_name: b.last_name, phone: b.phone, city: b.city, email: b.email, vat_number: b.vat_number ?? 0, body: b, hidden: w.mode === "late" };
      w.cards.push(c);
      return w.mode === "up" ? answer(200, { error_code: 0, data: { customer_id: c.customer_id } }) : answer(504, "<html></html>");
    }
    assert.equal(method, "Document.New");
    if (b.prevent_duplicates && w.refs.has(b.request_reference)) return answer(200, { error_code: -107, client_message: "כפול" });
    if (w.refuse) return answer(200, { error_code: -5, client_message: w.refuse });
    w.refs.add(b.request_reference);
    const d = w.mode === "swallow" ? null : make(b, w.mode === "late" ? { hidden: true } : {});
    if (w.mode !== "up") return answer(504, "<html></html>"); // made (or lost), and the answer never comes
    if (w.cut) throw w.cut;
    return answer(200, { error_code: 0, data: { document_number: d.document_number, document_link: "https://x/doc" } });
  };
  w.deps = {
    now: () => new Date(clock), uuid: () => uuid(900 + ++tokens),
    rivhit: R.liveRivhit({ token: "secret-token", fetchImpl, minIntervalMs: 0 }),
    db: {
      due: async () => w.orders.filter((o) => !o.doc_id && ["waiting", "unsure"].includes(o.state) && Date.parse(o.next_at) <= clock && o.lease <= clock).map((o) => o.id),
      claim: async (id, token, person) => {
        const o = of(id);
        if (!o || o.doc_id || o.lease > clock) return null;
        if (!person && (!["waiting", "unsure"].includes(o.state) || Date.parse(o.next_at) > clock)) return null;
        Object.assign(o, { token, lease: clock + 4 * MIN, state: ["refused", "stuck", null].includes(o.state) ? "waiting" : o.state });
        return structuredClone(o);
      },
      save: async (id, token, patch, release) => {
        const o = of(id);
        if (w.crash?.(patch)) throw new Error("crash");
        if (o.token !== token || o.lease <= clock) return false;
        assert(!("next_at" in patch) || Date.parse(patch.next_at) > clock, "the next try is in the future");
        if ("customer_at" in patch && patch.customer_at === null) o.card_keys = null;
        Object.assign(o, patch, release ? { token: null, lease: 0 } : { lease: clock + 4 * MIN });
        return true;
      },
      // orders_card_begin(): the same rules, and like there nothing happens between the question and the answer.
      beginCard: async (id, token, keys, readAt) => {
        const o = of(id);
        assert(keys.length, "somebody it is for");
        if (w.crash?.({ begin: true })) throw new Error("crash");
        if (o.token !== token || o.lease <= clock) return "lost";
        if (w.orders.some((x) => x.customer_at && (x === o || x.card_keys?.some((k) => keys.includes(k))) && Date.parse(readAt) < Date.parse(x.customer_at) + 10 * MIN)) return "wait";
        Object.assign(o, { customer_at: new Date(clock).toISOString(), card_keys: keys, lease: clock + 4 * MIN });
        return "go";
      },
      taken: async (numbers, but) => w.orders.filter((o) => o.id !== but && numbers.includes(o.doc_id)).map((o) => o.doc_id),
    },
    card: card ?? ((o, begin) => C.findCard(cardDeps, o, begin)),
  };
  const ask = async (method, body) => { const r = await fetchImpl(`x/${method}`, { body: JSON.stringify(body) }); return R.classify(r.status, await r.text()); };
  const cardDeps = {
    now: w.deps.now, account: async (id) => w.accounts[id] ?? null, agentOf: async () => 4,
    stored: async () => structuredClone(w.stored),
    live: async () => { const r = await ask("Customer.List", {}); return r.kind === "ok" ? { kind: "ok", data: C.cardRows(r.data) } : r; },
    customerNew: async (b) => { const r = await ask("Customer.New", b); if (w.crash?.({ card: true })) throw new Error("crash"); return r; },
    learn: async (c) => { if (w.learns) w.stored.push(c); },
    link: async (user, id) => { w.accounts[user].rivhit_customer_id = id; },
  };
  w.push = (n = 0, person = true) => E.pushOrder(w.deps, w.orders[n].id, person);
  w.run = () => E.runDue(w.deps, clock + MIN);
  return w;
}
let n = 0;
async function test(name, f) { try { await f(); n++; } catch (e) { console.error(`✗ ${name}`); throw e; } }

await test("one order, one document, with the customer it is for", async () => {
  const w = world();
  const r = await w.push();
  assert.equal(r.outcome, "sent");
  assert.deepEqual(w.calls, ["Document.New"]);
  const { body } = w.docs[0];
  assert.equal(body.customer_id, 100);
  assert.equal(body.order, "KT-AAAAAAA0");
  assert.equal(body.agent_id, 3);
  assert.equal(body.items.length, 2);
  assert.deepEqual([body.items[0].quantity, body.items[0].price_nis, body.items[0].item_id], [12, 4.5, 7]);
  assert.equal(w.orders[0].doc_id, 8000);
  assert.equal(w.orders[0].error, null);
  assert.equal((await w.push()).outcome, "busy");
  assert.equal(w.docs.length, 1);
});

await test("Rivhit is down for hours: it waits, never fails, and goes in once", async () => {
  const w = world({ orders: [{}, {}, {}] });
  w.mode = "down";
  for (let i = 0; i < 200; i++) { await w.run(); w.pass(2); }
  assert.equal(w.docs.length, 0);
  assert(w.orders.every((o) => ["waiting", "unsure"].includes(o.state)));
  w.mode = "up";
  for (let i = 0; i < 20; i++) { await w.run(); w.pass(2); }
  assert.equal(w.docs.length, 3);
  assert(w.orders.every((o) => o.state === "sent"));
});

await test("while it is down only one order asks per round", async () => {
  const w = world({ orders: [{}, {}, {}] });
  w.mode = "down";
  await w.run();
  assert.equal(w.calls.length, 1);
});

await test("made, but the answer was a 504: found by its mark, not made again", async () => {
  const w = world();
  w.mode = "lost-answer";
  assert.equal((await w.push()).outcome, "unsure");
  assert.equal(w.docs.length, 1);
  w.mode = "up";
  w.pass(3);
  const r = (await w.run())[0];
  assert.equal(r.outcome, "sent");
  assert.equal(r.doc_id, 8000);
  assert.equal(w.docs.length, 1);
});

await test("a document that turns up late: nothing is sent again before 10 minutes, also by hand", async () => {
  const w = world();
  w.mode = "late";
  await w.push();
  w.mode = "up";
  for (let i = 0; i < 4; i++) { w.pass(2); assert.equal((await w.push()).outcome, "unsure"); }
  w.docs[0].hidden = false;
  w.pass(3);
  assert.equal((await w.push()).outcome, "sent");
  assert.equal(w.docs.length, 1);
});

await test("really not made: after 10 minutes and a search it goes again", async () => {
  const w = world();
  w.mode = "down";
  await w.push();
  w.mode = "up";
  for (let i = 0; i < 8; i++) { w.pass(2); await w.run(); }
  assert.equal(w.docs.length, 1);
  assert.equal(w.orders[0].state, "sent");
});

await test("the search does not answer: it is not sent", async () => {
  const w = world();
  w.mode = "down";
  await w.push();
  w.mode = "blind";
  for (let i = 0; i < 50; i++) { w.pass(20); await w.run(); }
  assert.equal(w.docs.length, 0);
  assert(!w.calls.slice(1).includes("Document.New"));
});

await test("a crash after the document left: found again", async () => {
  const w = world();
  w.crash = (p) => p.state === "sent";
  await assert.rejects(w.push());
  assert.equal(w.docs.length, 1);
  w.crash = null;
  assert.equal((await w.push()).outcome, "busy", "still held");
  w.pass(5);
  assert.equal((await w.push()).outcome, "sent");
  assert.equal(w.docs.length, 1);
});

await test("a refusal waits for a person, and his new try has a new reference", async () => {
  const w = world();
  w.refuse = "פריט לא קיים";
  const r = await w.push();
  assert.equal(r.outcome, "refused");
  assert.equal(r.error, "פריט לא קיים");
  w.pass(60);
  assert.deepEqual(await w.run(), []);
  w.refuse = null;
  assert.equal((await w.push()).outcome, "sent");
  assert.equal(w.docs[0].body.request_reference, `${w.orders[0].id}-1`);
  assert.equal(w.docs.length, 1);
});

await test("Rivhit knows it but cannot find it: a person looks", async () => {
  const w = world();
  w.mode = "swallow";
  await w.push();
  w.mode = "up";
  for (let i = 0; i < 40; i++) { w.pass(5); await w.run(); }
  assert.equal(w.orders[0].state, "stuck");
  assert.equal(w.docs.length, 0);
});

await test("an order from before the queue: found by its sum and words, never made twice", async () => {
  const w = world({ orders: [{ state: null, legacy: true }] });
  w.make({ customer_id: 100, comments: `${E.COMMENT} — דחוף`, items: w.orders[0].items.map((i) => ({ quantity: i.quantity, price_nis: Number(i.price) })) });
  w.pass(60);
  const r = await w.push();
  assert.equal(r.doc_id, 8000);
  assert.equal(w.docs.length, 1);
  assert(!w.calls.includes("Document.New"));
});

await test("two old orders of the same sum: each its own document", async () => {
  const w = world({ orders: [{ state: null, legacy: true }, { state: null, legacy: true, customer_id: 100 }] });
  w.make({ customer_id: 100, comments: E.COMMENT, items: w.orders[0].items.map((i) => ({ quantity: i.quantity, price_nis: Number(i.price) })) });
  w.pass(60);
  await w.push(0);
  await w.push(1);
  assert.deepEqual(w.orders.map((o) => o.doc_id), [8000, 8001]);
});

await test("an old order that never arrived is sent for the customer chosen since", async () => {
  const w = world({ orders: [{ state: null, legacy: true, customer_id: 555 }] });
  w.pass(60);
  assert.equal((await w.push()).outcome, "sent");
  assert.equal(w.docs[0].customer_id, 555);
});

await test("it is there, but under another customer: said, not made again", async () => {
  const w = world();
  w.mode = "lost-answer";
  await w.push();
  w.mode = "up";
  w.orders[0].customer_id = 222;
  w.pass(3);
  await w.run();
  assert.equal(w.docs.length, 1);
  assert.match(w.orders[0].note, /100/);
  assert.match(w.orders[0].note, /222/);
});

await test("the reversal of a cancelled quote carries our mark and is not the order", async () => {
  const w = world();
  w.mode = "lost-answer";
  await w.push();
  w.docs[0].is_cancelled = true;
  w.docs.unshift({ ...w.docs[0], document_number: 7999, comments: "ביטול הצעת מחיר מספר 8000", is_closed: true, is_cancelled: false });
  w.mode = "up";
  w.pass(3);
  await w.run();
  assert.equal(w.orders[0].doc_id, 8000);
});

await test("a customer without a card: only then a card is looked for", async () => {
  const w = world({ orders: [{ customer_id: null, agent_id: null }], card: async (o, begin) => { assert.equal(await begin(["name:x"], new Date(T0).toISOString()), "go"); return { kind: "ok", id: 77, agent_id: 9 }; } });
  assert.equal((await w.push()).outcome, "sent");
  assert.deepEqual([w.docs[0].customer_id, w.docs[0].body.agent_id], [77, 9]);
  assert(w.orders[0].customer_at);
  const wait = world({ orders: [{ customer_id: null }], card: async () => ({ kind: "wait", why: "רווחית לא עונה כרגע" }) });
  assert.equal((await wait.push()).outcome, "waiting");
  assert.equal(wait.docs.length, 0);
});

await test("a sum that does not fit its lines is never sent", async () => {
  const w = world({ orders: [{ total: 75 }] });
  assert.equal((await w.push()).outcome, "refused");
  assert.deepEqual(w.calls, []);
});

await test("two at the same moment", async () => {
  const w = world();
  const r = await Promise.all([w.push(), w.push(), w.run()]);
  assert.equal(w.docs.length, 1);
  assert.equal(r.flat().filter((x) => x.outcome === "sent").length, 1);
});

await test("nothing breaks it: 300 random weeks", async () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  for (let round = 0; round < 300; round++) {
    const w = world({ orders: [{}, { legacy: rnd() < 0.5, total: 74 }, {}] });
    for (let i = 0; i < 40; i++) {
      w.mode = ["up", "down", "lost-answer", "blind", "late", "up"][Math.floor(rnd() * 6)];
      // What came late is there before the 10 minutes are over (R3).
      for (const d of w.docs) if (d.hidden) { d.seen = (d.seen ?? 0) + 1; if (d.seen > 1) d.hidden = false; }
      const boom = rnd() < 0.1;
      w.crash = boom ? () => rnd() < 0.5 : null;
      try { if (rnd() < 0.3) await w.push(Math.floor(rnd() * 3)); else await w.run(); } catch (e) { assert.equal(e.message, "crash"); }
      w.crash = null;
      w.pass(1 + Math.floor(rnd() * 4));
    }
    w.mode = "up";
    for (const d of w.docs) d.hidden = false;
    for (let i = 0; i < 30; i++) { w.pass(5); await w.run(); }
    for (const o of w.orders) assert.equal(w.docs.filter((d) => d.order === o.marker).length, 1, `round ${round}`);
    assert(w.orders.every((o) => o.state === "sent"));
  }
});

await test("the card of an account", () => {
  const list = [
    { rivhit_id: 1, name: 'צעצועי הצפון בע"מ', phone: "04-1112223", email: "a@x.co", vat_number: "" },
    { rivhit_id: 2, name: "כפיר", phone: "972501234567", email: "", vat_number: "512345678" },
    { rivhit_id: 3, name: "x", phone: "", email: "", vat_number: "000000000" },
  ];
  const who = (p) => L.matchCard({ business_name: "", full_name: "", phone: "", email: "", vat_number: "", ...p }, list);
  assert.equal(who({ vat_number: "51-2345678" }).how, "vat");
  assert.equal(who({ phone: "050-1234567" }).row.rivhit_id, 2);
  assert.equal(who({ email: "A@x.co " }).row.rivhit_id, 1);
  assert.equal(who({ business_name: "צעצועי הצפון בע״מ" }).how, "name");
  assert.equal(who({ business_name: "צעצועי הצפון" }).how, "name");
  assert.equal(who({ vat_number: "000000000", phone: "123" }), null);
});

// ------------------------------------------------------------ a customer without a card
const NEW = { name: "צעצועי הגבעה", phone: "050-7654321", city: "עכו", vat_number: "012345678" };
const other = { customer_id: 40, first_name: "", last_name: "חנות אחרת", phone: "04-9990000", vat_number: 555555555 };
const fresh = (x = {}, o = {}) => ({ customer_id: null, agent_id: null, user_id: "boss", customer_name: NEW.name, new_customer: { ...NEW, ...x }, ...o });
const shop = (orders, more = {}) => world({ orders, cards: [other], accounts: { boss: { rivhit_customer_id: 1 } }, ...more });
const made = (w) => w.cards.filter((c) => c.body).length;

await test("a new customer: a card, then the document on it, and the order knows its number", async () => {
  const w = shop([fresh()]);
  assert.equal((await w.push()).outcome, "sent");
  assert.deepEqual(w.calls, ["Customer.List", "Customer.New", "Document.New"]);
  const { body } = w.cards[1];
  assert.deepEqual([body.last_name, body.phone, body.city, body.vat_number], [NEW.name, NEW.phone, "עכו", 12345678]);
  assert.equal(w.docs[0].customer_id, 501);
  assert.equal(w.orders[0].customer_id, 501);
  assert.deepEqual(w.orders[0].new_customer, NEW);
});

await test("he has a card after all, here or in Rivhit: that one is used", async () => {
  const here = shop([fresh()], { stored: [{ rivhit_id: 60, name: "שם אחר", phone: "+972 50 765 4321", vat_number: "", email: "", agent_id: 3 }] });
  assert.equal((await here.push()).outcome, "sent");
  assert.deepEqual([here.calls, here.orders[0].customer_id, here.docs[0].body.agent_id], [["Document.New"], 60, 3]);
  const there = shop([fresh({ phone: "" })], { cards: [other, { customer_id: 61, last_name: "x", vat_number: 12345678 }] });
  assert.equal((await there.push()).outcome, "sent");
  assert.deepEqual([made(there), there.orders[0].customer_id, there.stored[0].rivhit_id], [0, 61, 61]);
});

await test("Rivhit is down: no card is asked for, and all goes in when it is back", async () => {
  const w = shop([fresh(), {}]);
  w.mode = "down";
  for (let i = 0; i < 50; i++) { await w.run(); w.pass(5); }
  assert(!w.calls.includes("Customer.New"));
  assert.equal(w.orders[0].customer_at, null);
  w.mode = "up";
  w.pass(15);
  await w.run();
  assert.deepEqual([made(w), w.docs.length], [1, 2]);
});

for (const mode of ["lost-answer", "late"]) await test(`the card was made, and the answer was a 504 (${mode}): not asked for again`, async () => {
  const w = shop([fresh({ phone: "", vat_number: "" }), {}]);
  w.mode = mode;
  assert.equal((await w.push()).outcome, "waiting");
  assert.equal(made(w), 1);
  w.mode = "up";
  if (mode === "late") {
    for (let i = 0; i < 4; i++) { w.pass(2); assert.equal((await w.push()).outcome, "waiting"); }
    assert.equal((await w.push(1)).outcome, "sent", "the others go on");
    w.cards[1].hidden = false;
  }
  w.pass(3);
  assert.equal((await w.push()).outcome, "sent");
  assert.deepEqual([made(w), w.orders[0].customer_id], [1, 501]);
});

await test("one that waits for its card does not stop the others", async () => {
  const w = shop([fresh(), {}]);
  w.mode = "late";
  await w.push();
  w.mode = "up";
  w.pass(3);
  assert.deepEqual((await w.run()).map((r) => r.outcome), ["waiting", "sent"]);
});

await test("the card was really not made: asked for again after 10 minutes and a new reading", async () => {
  const w = shop([fresh()]);
  w.mode = "no-card";
  await w.push();
  w.mode = "up";
  w.pass(9);
  assert.equal((await w.push()).outcome, "waiting");
  w.pass(2);
  w.mode = "blind";
  assert.equal((await w.push()).outcome, "waiting", "no reading, no card");
  assert.equal(made(w), 0);
  w.mode = "up";
  assert.equal((await w.push()).outcome, "sent");
  assert.equal(made(w), 1);
});

for (const at of ["card", "customer_id", "begin"]) await test(`a crash around the new card (${at})`, async () => {
  const w = shop([fresh()]);
  w.crash = (p) => at in p;
  await assert.rejects(w.push(), /crash/);
  w.crash = null;
  for (let i = 0; i < 5; i++) { w.pass(5); await w.push(); }
  assert.deepEqual([made(w), w.docs.length, w.orders[0].state], [1, 1, "sent"]);
});

await test("two orders for the same new customer: one card", async () => {
  for (const second of [{}, { name: "שם אחר" }, { phone: "", vat_number: "" }]) for (const mode of ["up", "lost-answer", "late"]) for (const learns of [true, false]) for (const together of [true, false]) {
    const w = shop([fresh(), fresh(second)]);
    Object.assign(w, { mode, learns });
    if (together) await Promise.all([w.push(0), w.push(1)]); else { await w.push(0); await w.push(1); }
    const name = JSON.stringify([second, mode, learns, together]);
    assert.equal(made(w), 1, name);
    w.mode = "up";
    w.pass(4);
    await w.run();
    for (const c of w.cards) c.hidden = false;
    for (let i = 0; i < 6; i++) { w.pass(10); await w.run(); }
    assert.deepEqual([made(w), w.docs.map((d) => d.customer_id)], [1, [501, 501]], name);
  }
});

await test("Rivhit refuses the card: a person looks, and his next try goes at once", async () => {
  const w = shop([fresh(), fresh()]);
  w.refuseCard = "שם לא תקין";
  const r = await w.push();
  assert.equal(r.outcome, "refused");
  assert.match(r.error, /שם לא תקין/);
  assert.equal(w.orders[0].customer_at, null);
  w.refuseCard = null;
  assert.equal((await w.push(1)).outcome, "sent", "the other one does not wait for a card that is not coming");
  assert.equal((await w.push()).outcome, "sent");
  assert.equal(made(w), 1);
});

await test("an order that cannot go out opens no card", async () => {
  const w = shop([fresh({}, { total: 75 })]);
  assert.equal((await w.push()).outcome, "refused");
  assert.deepEqual(w.calls, []);
});

await test("an empty list of cards is no answer", async () => {
  const w = shop([fresh()], { cards: [] });
  assert.equal((await w.push()).outcome, "waiting");
  assert.equal(made(w), 0);
});

await test("an account without a card: the same rules, and it is linked", async () => {
  const kid = { rivhit_customer_id: null, business_name: "", full_name: "דן", phone: "", email: "k@x.co", vat_number: "" };
  const w = shop([{ customer_id: null, user_id: "kid" }, { customer_id: null, user_id: "kid" }], { accounts: { kid } });
  w.mode = "lost-answer";
  await Promise.all([w.push(0), w.push(1)]);
  w.mode = "up";
  for (let i = 0; i < 4; i++) { w.pass(10); await w.run(); }
  assert.deepEqual([made(w), w.docs.length, kid.rivhit_customer_id], [1, 2, 501]);
  assert.equal(w.orders[0].customer_id, null, "his own order names no card, as before");
});

await test("which card is his", () => {
  const card = (rivhit_id, name, phone = "", vat_number = "") => ({ rivhit_id, name, phone, vat_number, email: "" });
  const who = (p, ...list) => L.matchNew({ name: "", phone: "", city: "", vat_number: "", ...p }, list)?.row.rivhit_id ?? null;
  assert.equal(who({ name: "א", vat_number: "012345678" }, card(1, "ב", "", "12345678")), 1);
  assert.equal(who({ name: "דן" }, card(1, "דנה"), card(2, "דן")), 2);
  assert.equal(who({ name: "דן כהן", phone: "050-1111111" }, card(1, "דן כהן", "050-2222222")), null, "another phone: somebody else");
  assert.equal(who({ name: "דן כהן", phone: "050-1111111" }, card(1, "דן כהן", "050-2222222"), card(2, "דן כהן")), 2);
  assert.equal(who({ name: "דן", phone: "050-1111111", vat_number: "511111111" }, card(1, "רן", "0501111111", "522222222")), null);
  assert.equal(who({ name: 'בע"מ' }, card(1, "כלום בעמ"), card(2, 'בע"מ')), 2);
  assert.equal(who({ name: "רשת החנויות הגדולה של הצפון והעמקים" }, card(1, "רשת החנויות הגדולה של הצ")), 1, "cut by Rivhit");
  assert.equal(who({ name: "" }, card(1, "")), null);
});

await test("one card and one document each: 400 random weeks with new customers", async () => {
  let seed = 11;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  for (let round = 0; round < 400; round++) {
    // Twice the same new customer (sometimes with less typed), another one, and an ordinary order.
    const w = shop([fresh(), fresh(rnd() < 0.5 ? {} : { phone: "", vat_number: "" }), fresh({ name: "בובות הים", phone: "04-8123456", vat_number: "" }), {}]);
    for (let i = 0; i < 40; i++) {
      w.mode = ["up", "down", "lost-answer", "blind", "late", "no-card"][Math.floor(rnd() * 6)];
      w.learns = rnd() < 0.8;
      for (const d of [...w.docs, ...w.cards]) if (d.hidden) { d.seen = (d.seen ?? 0) + 1; if (d.seen > 1) d.hidden = false; }
      const boom = rnd() < 0.2;
      w.crash = boom ? () => rnd() < 0.4 : null;
      const some = rnd() < 0.3 ? [w.push(0), w.push(1)] : rnd() < 0.3 ? [w.push(Math.floor(rnd() * 4)), w.run()] : [w.run()];
      for (const r of await Promise.allSettled(some)) if (r.status === "rejected") assert.equal(r.reason.message, "crash");
      w.crash = null;
      w.pass(1 + Math.floor(rnd() * 4));
    }
    Object.assign(w, { mode: "up", learns: true });
    for (const d of [...w.docs, ...w.cards]) d.hidden = false;
    for (let i = 0; i < 30; i++) { w.pass(5); await w.run(); }
    const name = `round ${round}`;
    assert.deepEqual(w.cards.filter((c) => c.body).map((c) => c.last_name).sort(), ["בובות הים", NEW.name].sort(), name);
    const id = (n) => w.cards.find((c) => c.last_name === n).customer_id;
    assert.deepEqual(w.orders.map((o) => o.customer_id), [id(NEW.name), id(NEW.name), id("בובות הים"), 103], name);
    for (const o of w.orders) assert.deepEqual(w.docs.filter((d) => d.order === o.marker).map((d) => d.customer_id), [o.customer_id], name);
  }
});

await test("the mails about Rivhit", () => {
  const down = L.alertMail({ id: 1, kind: "down", since: "2026-12-26T22:45:00Z" });
  assert.match(down.subject, /לא עונה/);
  assert.match(down.text, /00:45/);
  const back = (x) => L.alertMail({ id: 2, kind: "back", since: "2026-12-26T22:45:00Z", until: "2026-12-27T07:00:00Z", orders: 0, waiting: 0, look: 0, ...x });
  assert.match(back({ orders: 3 }).subject, /3 הזמנות נכנסו/);
  assert.match(back({ orders: 1 }).text, /הזמנה אחת שחיכתה נכנסה/);
  assert.match(back({ orders: 1, waiting: 2, look: 1 }).text, /2 הזמנות עדיין מחכות[^]*בדיקה/);
  assert.match(back({}).subject, /לא חיכו הזמנות/);
  assert.doesNotMatch(back({ waiting: 2 }).text, /לא היו/);
});

await test("the mail says that nothing has to be typed again", () => {
  const items = [{ name: "כדור", quantity: 2, price: 5 }];
  const m = L.orderMail({ customer_name: "כפיר", total: 10 }, items, { outcome: "unsure" }, false);
  assert.match(m.subject, /כפיר/);
  assert.match(m.text, /אין צורך להקליד אותה שוב/);
  assert.match(L.orderMail({ total: 10 }, items, { outcome: "sent", doc_id: 5 }, true).subject, /נכנסה לרווחית/);
  const waits = L.orderMail({ customer_name: "כפיר", total: 10 }, items, { outcome: "approval" }, false).text;
  assert.match(waits, /מחכה לאישור שלכם/);
  assert.doesNotMatch(waits, /תיכנס לרווחית לבד/);
});

console.log(`ordersPush: ${n} tests passed`);
