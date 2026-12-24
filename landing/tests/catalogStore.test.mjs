// The catalogue on the phone (lib/catalogStore.ts): what is shown at once, when
// the server is asked, what is kept, and what happens when it does not answer.
// The real modules on a pretend phone and server (tests/parity/phone.mjs).
import { strict as assert } from "node:assert";
import { advance, DAY, HOUR, KEY, later, MIN, newPhone, newServer } from "./parity/phone.mjs";

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("✓", name); };
const VIEW = "/view/", CATALOG = "/catalog/", PRICES = "/prices/";
const ids = (c) => c.rows.map((r) => r.id).join("");
/** What a page with useCatalog() does while it is open. */
const mount = (page, scope) => page.store.openCatalog(scope);
const visit = async (phone, path = CATALOG, ms = 5000) => { const page = await phone.open(path); await advance(ms); page.close(); };
const memory = (phone, scope) => [phone.kv.get(`rows:${scope}`), phone.kv.get(`meta:${scope}`)];
const signedIn = async (who = "dana", more = {}) => {
  const server = newServer(more), phone = newPhone(server);
  phone.signedIn(who);
  return { server, phone };
};

await t("first visit: loading, then everything, asked once and before the page is drawn", async () => {
  const { server, phone } = await signedIn();
  const page = await phone.open(CATALOG);
  assert.equal(page.cat().status, "loading");
  await advance(60, 10);
  assert.equal(server.count("app_bootstrap"), 1, "nobody had to open anything for that");
  const close = mount(page, "member");
  await advance(1000);
  const c = page.cat();
  assert.deepEqual([c.status, c.fresh, c.total, c.discount, c.offline], ["ready", true, 3, 10, false]);
  assert.deepEqual(c.categories, [{ category: "כדורים", n: 2 }, { category: "בובות", n: 1 }]);
  assert.equal(c.byId.get("b"), c.rows[1]);
  assert.equal(server.count("app_bootstrap"), 1);
  close();
});

await t("next visit: the products of the last one, in the first moment", async () => {
  const { server, phone } = await signedIn();
  await visit(phone);
  later(2 * DAY);
  const page = await phone.open(CATALOG);
  server.slow = 3000;
  await advance(30, 10);
  const c = page.cat();
  assert.deepEqual([c.status, c.fresh, ids(c), c.discount], ["ready", false, "abc", 10]);
});

await t("nothing changed: a small answer, and not one product is drawn again", async () => {
  const { server, phone } = await signedIn();
  await visit(phone);
  const page = await phone.open(CATALOG); await advance(50, 10);
  const before = page.cat();
  await advance(1000);
  const after = page.cat();
  assert.notEqual(after, before);
  assert.equal(after.fresh, true);
  for (const k of ["rows", "byId", "categories", "priceMap"]) assert.equal(after[k], before[k], k);
  assert.equal(server.calls.at(-1).args.p_have, memory(phone, "member")[1].version);
});

await t("one price changed: only that product is a new object", async () => {
  const { server, phone } = await signedIn();
  await visit(phone);
  server.products[1].price = 21;
  const page = await phone.open(CATALOG); await advance(50, 10);
  const before = page.cat();
  await advance(1000);
  const after = page.cat();
  assert.equal(after.byId.get("b").price, 21);
  assert.deepEqual(after.rows.map((r, i) => r === before.rows[i]), [true, false, true]);
});

await t("the order is the server's order of names; a new and a hidden product find their place", async () => {
  const { server, phone } = await signedIn();
  await visit(phone);
  server.products.push({ ...server.products[0], id: "d", name: "אלון" });
  server.products[2].is_active = false;
  const page = await phone.open(CATALOG); await advance(1000);
  assert.equal(ids(page.cat()), "adb");
  assert.equal(page.cat().total, 3);
  assert.equal(page.cat().byId.has("c"), false);
});

await t("a new special price arrives although the products did not change", async () => {
  const { server, phone } = await signedIn();
  await visit(phone);
  server.overrides.push({ product_id: "a", user_id: server.people.dana.id, price: 7.77 }, { product_id: "b", user_id: null, price: 15 }, { product_id: "c", user_id: server.people.noa.id, price: 1 });
  const page = await phone.open(CATALOG); await advance(1000);
  assert.deepEqual([...page.cat().priceMap], [["a", { mine: 7.77 }], ["b", { all: 15 }]]);
});

await t("price, discount, identity and settings change in one step", async () => {
  const { server, phone } = await signedIn();
  await visit(phone);
  server.products[0].price = 100; server.people.dana.discount_percent = 50; server.settings.min_order_total = "4000";
  server.overrides = [{ product_id: "b", user_id: server.people.dana.id, price: 1 }];
  const page = await phone.open(CATALOG); await advance(50, 10);
  const seen = [];
  const look = () => [page.cat().byId.get("a").price, page.cat().discount, page.cat().priceMap.size, page.who().profile.discount_percent].join();
  assert.equal(look(), "10,10,0,10");
  page.identity.subscribe(() => seen.push(look()));
  await advance(1000);
  assert.deepEqual([...new Set(seen)], ["100,50,1,50"]);
  assert.equal(page.settings.getShopSettings().minOrder, 4000);
});

await t("a manager sees no other customer's price", async () => {
  const { server, phone } = await signedIn("avi");
  server.overrides = [{ product_id: "a", user_id: server.people.dana.id, price: 1 }, { product_id: "b", user_id: server.people.avi.id, price: 2 }];
  for (const installed of [true, false]) {
    server.installed = installed;
    phone.kv.clear();
    const page = await phone.open(CATALOG); await advance(5000);
    assert.deepEqual([...page.cat().priceMap], [["b", { mine: 2 }]]);
    assert.deepEqual(memory(phone, "member")[1].overrides.map((o) => o.product_id), ["b"], "and none is kept on his phone");
    page.close();
  }
});

await t("when it asks: at the start, opening a page after 10 s, back after a minute, every 5 minutes", async () => {
  const { server, phone } = await signedIn();
  const page = await phone.open(CATALOG);
  const count = () => server.count("app_bootstrap");
  let close = mount(page, "member"); await advance(5000);
  assert.equal(count(), 1);
  close(); close = mount(page, "member"); await advance(1000);
  assert.equal(count(), 1, "5 seconds later: still good");
  close(); await advance(10_000); close = mount(page, "member"); await advance(1000);
  assert.equal(count(), 2, "he may come from a screen where he changed a price");
  await page.leaveAndReturn(30_000); await advance(1000);
  assert.equal(count(), 2, "half a minute in another app");
  await page.leaveAndReturn(MIN); await advance(1000);
  assert.equal(count(), 3);
  await advance(4 * MIN);
  assert.equal(count(), 3);
  await advance(2 * MIN);
  assert.equal(count(), 4, "every 5 minutes while it is on the screen");
  page.document.visibilityState = "hidden"; page.fire("visibilitychange");
  await advance(30 * MIN);
  assert.equal(count(), 4, "never in the background");
  close();
});

await t("one call at a time; `force` during a call asks once more after it", async () => {
  const { server, phone } = await signedIn();
  const page = await phone.open(CATALOG); await advance(50, 10);
  const other = page.store.refreshCatalog("member");
  server.products[0].price = 11; // after the question left? the second one will know
  const forced = [page.store.refreshCatalog("member", true), page.store.refreshCatalog("member", true)];
  assert.equal(server.count("app_bootstrap"), 1);
  await advance(1000);
  assert.deepEqual(await Promise.all([other, ...forced]), [true, true, true]);
  assert.equal(server.count("app_bootstrap"), 2, "two wishes, one more call");
  assert.equal(page.cat().byId.get("a").price, 11);
  void page.store.refreshCatalog("member"); await advance(500);
  assert.equal(server.count("app_bootstrap"), 2, "confirmed a moment ago");
  void page.store.refreshCatalog("member", true); await advance(500);
  assert.equal(server.count("app_bootstrap"), 3);
});

await t("no answer: error, tries after 2, 5, 15 and 60 s, and heals by itself", async () => {
  const { server, phone } = await signedIn("dana", { offline: true, slow: 10 });
  const page = await phone.open(CATALOG);
  const from = Date.now();
  await advance(200, 10);
  assert.equal(page.cat().status, "error");
  await advance(90_000, 100);
  const times = server.calls.filter((c) => c.what === "app_bootstrap").map((c) => Math.round((c.at - from) / 1000));
  assert.deepEqual(times, [0, 2, 7, 22, 82]);
  server.offline = false;
  page.fire("online"); await advance(1000);
  assert.equal(page.cat().status, "ready");
});

await t("the server is silent: given up after 15 s, and asked again", async () => {
  const { server, phone } = await signedIn();
  server.instead.app_bootstrap = "hang";
  const page = await phone.open(CATALOG);
  await advance(14_000, 100);
  assert.equal(page.cat().status, "loading");
  await advance(1500, 100);
  assert.equal(page.cat().status, "error");
  delete server.instead.app_bootstrap;
  await advance(3000);
  assert.equal(page.cat().status, "ready");
});

await t("the network is gone: the last visit stays, and after 10 minutes the page says so", async () => {
  const { server, phone } = await signedIn();
  await visit(phone);
  later(4 * MIN);
  server.offline = true;
  const page = await phone.open(CATALOG); const close = mount(page, "member"); await advance(3000);
  assert.deepEqual([page.cat().status, ids(page.cat()), page.cat().offline], ["ready", "abc", false]);
  await advance(8 * MIN);
  assert.equal(page.cat().offline, true);
  const { rows } = page.cat();
  server.offline = false;
  await page.leaveAndReturn(1000); await advance(1000);
  assert.deepEqual([page.cat().offline, page.cat().fresh, page.cat().rows === rows], [false, true, true]);
  close();
});

await t("'try again' after an error shows that something happens", async () => {
  const { server, phone } = await signedIn("dana", { offline: true, slow: 10 });
  const page = await phone.open(CATALOG); await advance(200, 10);
  assert.equal(page.cat().status, "error");
  server.offline = false; server.slow = 500;
  const done = page.store.refreshCatalog("member", true);
  assert.equal(page.cat().status, "loading");
  await advance(1000);
  assert.equal(await done, true);
  assert.equal(page.cat().status, "ready");
});

// ---------------------------------------------------------------- the memory --

await t("what is kept: two records of one version, nothing secret in them", async () => {
  const { server, phone } = await signedIn();
  await visit(phone);
  const [rows, meta] = memory(phone, "member");
  assert.equal(rows.version, meta.version);
  assert.equal(meta.uid, server.people.dana.id);
  assert.deepEqual([rows.schema, meta.schema], [1, 1]);
  assert.ok(!phone.everything().includes("stock_quantity") && !phone.everything().includes("סודי"));
});

await t("the products are written again only when they changed", async () => {
  const { server, phone } = await signedIn();
  await visit(phone);
  const [first] = memory(phone, "member");
  await visit(phone);
  assert.equal(memory(phone, "member")[0], first, "the very same record");
  server.products[0].name = "אוטו חדש";
  await visit(phone);
  assert.notEqual(memory(phone, "member")[0].version, first.version);
});

await t("old, damaged, foreign and half memory is as good as none, and is deleted", async () => {
  const spoil = {
    "an older format of the rows": ([r]) => { r.schema = 0; }, "a newer format of the prices": ([, m]) => { m.schema = 2; },
    "two versions": ([r]) => { r.version = "other"; }, "older than a week": ([, m]) => { m.confirmedAt -= 8 * DAY; },
    "from the future": ([, m]) => { m.confirmedAt += HOUR; }, "without a time": ([, m]) => { delete m.confirmedAt; },
    "somebody else's prices": ([, m]) => { m.uid = "somebody"; }, "damaged text": ([r]) => { r.text = r.text.slice(0, -5); },
    "not a list": ([r]) => { r.text = '{"rows":7,"categories":[]}'; }, "no rows record": ([, m], phone) => { phone.kv.delete("rows:member"); void m; },
    "no prices record": (_, phone) => { phone.kv.delete("meta:member"); }, "a text": (_, phone) => { phone.kv.set("rows:member", "x"); },
  };
  for (const [what, damage] of Object.entries(spoil)) {
    const { server, phone } = await signedIn();
    await visit(phone);
    damage(memory(phone, "member"), phone);
    server.offline = true;
    const page = await phone.open(CATALOG); await advance(1000);
    assert.equal(page.cat().rows.length, 0, what);
    assert.deepEqual(memory(phone, "member"), [undefined, undefined], `${what}: deleted`);
    server.offline = false;
    await page.leaveAndReturn(1000); await advance(4000);
    assert.equal(page.cat().rows.length, 3, what);
    assert.ok(memory(phone, "member")[0], `${what}: and written again`);
  }
});

await t("storage that is blocked, broken, full or dead: the page works from the server", async () => {
  for (const idb of ["throws", "fails", "hangs", "full"]) {
    const { phone } = await signedIn();
    await visit(phone); phone.kv.clear(); // it worked once, so now it is asked
    phone.idb = idb;
    const page = await phone.open(CATALOG);
    await advance(2000);
    assert.equal(page.cat().status, "ready", idb);
    await advance(5000);
    assert.equal(phone.kv.size, 0, idb);
  }
  const { server, phone } = await signedIn();
  await visit(phone);
  phone.idb = "dies"; // iOS closes the connection behind our back: opened again
  server.offline = true;
  const page = await phone.open(CATALOG); await advance(500);
  assert.equal(page.cat().rows.length, 3);
});

await t("storage that never answers holds the question up for less than half a second", async () => {
  const { server, phone } = await signedIn();
  await visit(phone); server.calls.length = 0;
  phone.idb = "hangs";
  const from = Date.now();
  await phone.open(CATALOG); await advance(3000, 10);
  const waited = server.calls[0].at - from;
  assert.ok(waited >= 390 && waited <= 450, `${waited}`);
});

await t("a browser that has only the big storage: the public pages still open from the last visit", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.storageBlocked = true; // localStorage and sessionStorage
  await visit(phone, VIEW);
  server.offline = true;
  const page = await phone.open(VIEW); await advance(100, 10);
  assert.equal(page.cat("public").rows.length, 3);
});

await t("a phone that was never here: the question does not wait for an empty memory", async () => {
  for (const [path, who] of [[CATALOG, "dana"], [PRICES, null], [VIEW, null]]) {
    const server = newServer(), phone = newPhone(server);
    server.build("v1");
    if (who) { await visit(phone, "/login/"); phone.signedIn(who); server.calls.length = 0; }
    phone.idb = "hangs";
    const from = Date.now();
    await phone.open(path); await advance(300, 5);
    assert.ok(server.calls[0].at - from <= 10, `${path} ${server.calls[0].at - from}`);
  }
});

await t("two tabs: what one learned, the other shows without asking", async () => {
  const { server, phone } = await signedIn();
  const one = await phone.open(CATALOG), two = await phone.open(CATALOG); await advance(3000);
  server.products[0].price = 99;
  const calls = server.calls.length;
  void one.store.refreshCatalog("member", true); await advance(4000);
  assert.equal(two.cat().byId.get("a").price, 99);
  assert.equal(server.calls.length, calls + 1);
});

await t("two tabs: 'unchanged' is about the products he had when he asked, not about newer ones", async () => {
  const { server, phone } = await signedIn();
  const two = await phone.open(CATALOG); await advance(3000);
  const old = memory(phone, "member")[1].version;
  server.slow = 4000; void two.store.refreshCatalog("member", true); await advance(100);
  // The server has said "unchanged", and that is still on its way when the price changes and the other tab gets it.
  const said = { uid: server.people.dana.id, profile: server.people.dana, staff: {}, quotes: null, settings: {}, price_overrides: [], catalog: { version: old, unchanged: true } };
  server.slow = 50; server.products[0].price = 99;
  const one = await phone.open(CATALOG); await advance(3000); one.close();
  assert.equal(two.cat().byId.get("a").price, 99);
  server.instead.app_bootstrap = { status: 200, body: said }; await advance(2000);
  assert.equal(two.cat().fresh, true, "it has arrived");
  delete server.instead.app_bootstrap;
  void two.store.refreshCatalog("member", true); await advance(1000);
  const asked = server.calls.at(-1).args.p_have;
  assert.notEqual(asked, old, "or a price that goes back to the old one would never be corrected");
  assert.equal(asked, memory(phone, "member")[1].version);
});

await t("a bad line: an answer that has begun gets its time, one that stops does not", async () => {
  const { server, phone } = await signedIn();
  server.body = 30_000;
  const page = await phone.open(CATALOG); await advance(28_000, 100);
  assert.deepEqual([page.cat().status, server.count("app_bootstrap")], ["loading", 1], "not cut off after 15 s, to begin from zero");
  await advance(3000, 100);
  assert.equal(page.cat().status, "ready");
  page.close(); phone.kv.clear(); server.calls.length = 0; server.body = 1e9;
  const next = await phone.open(CATALOG); await advance(47_000, 100);
  assert.equal(next.cat().status, "error");
  server.body = 0; await advance(3000, 100);
  assert.equal(next.cat().status, "ready");
});

// ----------------------------------------------------------- the public pages --

const FILE = "public-catalog.json", ASK = "catalog_public_snapshot";

await t("/view, first visit: the file of the build gives everything, the server only confirms it", async () => {
  const server = newServer(), phone = newPhone(server);
  // The version in the file is the server's own.
  const probe = await phone.open(VIEW); await advance(3000);
  assert.equal(probe.cat("public").status, "ready", "without the file the server gives it");
  const version = server.calls.length && memory(phone, "public")[1].version;
  probe.close(); phone.kv.clear();
  server.build(version); later(DAY); server.calls.length = 0;
  server.slow = 50;
  const page = await phone.open(VIEW);
  await advance(80, 5);
  assert.deepEqual([page.cat("public").status, page.cat("public").fresh, ids(page.cat("public"))], ["ready", false, "abc"]);
  assert.equal(page.cat("public").rows[0].price, null, "never a price from the file");
  const { rows } = page.cat("public");
  await advance(1000);
  assert.deepEqual(server.calls.map((c) => c.what), [FILE, ASK]);
  assert.equal(server.calls[1].args.p_have, version);
  assert.equal(page.cat("public").fresh, true);
  assert.equal(page.cat("public").rows, rows);
});

await t("the file is from the last deploy: the server's answer corrects it", async () => {
  const server = newServer(), phone = newPhone(server);
  server.build(null);
  server.products[0].is_active = false; server.products[1].name = "בובה גדולה";
  const page = await phone.open(VIEW); await advance(3000);
  assert.deepEqual(page.cat("public").rows.map((r) => r.name), ["בובה גדולה", "כדור"]);
});

await t("/prices: the names at once, the prices from the server only", async () => {
  const server = newServer(), phone = newPhone(server);
  server.build("v1"); server.overrides = [{ product_id: "a", user_id: null, price: 8 }, { product_id: "b", user_id: server.people.dana.id, price: 1 }];
  server.instead[ASK] = "hang";
  const page = await phone.open(PRICES); await advance(500, 10);
  assert.deepEqual(page.cat("prices").rows.map((r) => r.price), [null, null, null]);
  assert.equal(server.calls.find((c) => c.what === ASK).args.p_have, null, "the version of the file is of a list without prices");
  delete server.instead[ASK];
  await advance(20_000, 100);
  assert.deepEqual(page.cat("prices").rows.map((r) => r.price), [8, 20, 30], "what everybody pays");
  assert.equal(page.cat("prices").priceMap.size, 0);
});

await t("/prices, first visit, and the prices do not come: said at the first failure, and gone when they are here", async () => {
  for (const build of [{ minutes: 2 }, { minutes: 600 }, { minutes: 2, fileLater: 1000 }]) {
    const server = newServer(), phone = newPhone(server);
    server.build("v1"); later(build.minutes * MIN);
    if (build.fileLater) server.slower[FILE] = build.fileLater; // the bad news comes first
    server.instead[ASK] = { status: 500, body: {} };
    server.instead.catalog_public_prices = { status: 500, body: {} };
    const page = await phone.open(PRICES); const close = mount(page, "prices"); await advance(1500, 10);
    const c = page.cat("prices");
    assert.deepEqual([c.status, ids(c), c.rows[0].price, c.offline], ["ready", "abc", null, true], JSON.stringify(build));
    server.instead = {};
    void page.store.refreshCatalog("prices", true); await advance(1000);
    assert.deepEqual([page.cat("prices").offline, page.cat("prices").rows[0].price], [false, 10]);
    close();
  }
  // Without prices nothing is missing: the names of today's build are as good as the server's.
  const server = newServer(), phone = newPhone(server);
  server.build("v1"); later(2 * MIN);
  server.instead[ASK] = { status: 500, body: {} }; server.instead.catalog_public = { status: 500, body: {} };
  const page = await phone.open(VIEW); const close = mount(page, "public"); await advance(1500, 10);
  assert.deepEqual([page.cat("public").status, page.cat("public").offline], ["ready", false]);
  close();
});

await t("the owner closed the price list: nothing of it stays", async () => {
  const server = newServer(), phone = newPhone(server);
  await visit(phone, PRICES);
  assert.ok(memory(phone, "prices")[0]);
  server.pricesClosed = true;
  const page = await phone.open(PRICES); const close = mount(page, "prices"); await advance(3000);
  assert.deepEqual([page.cat("prices").status, page.cat("prices").rows.length], ["error", 0]);
  assert.deepEqual(memory(phone, "prices"), [undefined, undefined]);
  assert.equal(server.count(ASK), 2, "a clear answer is not asked again and again");
  server.pricesClosed = false;
  void page.store.refreshCatalog("prices", true); await advance(1000);
  assert.equal(page.cat("prices").rows.length, 3);
  close();
});

await t("... also when the file of the build comes after that answer", async () => {
  const server = newServer({ pricesClosed: true }), phone = newPhone(server);
  server.build("v1"); server.slower[FILE] = 2000;
  const page = await phone.open(PRICES); await advance(5000);
  assert.deepEqual([page.cat("prices").status, page.cat("prices").rows.length], ["error", 0]);
});

await t("a signed-in user: the public pages do not wait for his token", async () => {
  for (const [path, scope] of [[VIEW, "public"], [PRICES, "prices"]]) {
    const { server, phone } = await signedIn("dana");
    later(DAY);
    server.instead["auth:refresh_token"] = "hang";
    const page = await phone.open(path); await advance(1000);
    assert.equal(page.cat(scope).status, "ready", path);
    assert.equal(server.calls.find((c) => c.what === ASK).uid, null, "asked as a guest");
  }
});

await t("a price list that is closed to guests only: he says who he is, and it stays his", async () => {
  const { server, phone } = await signedIn("dana");
  server.pricesClosed = "guests";
  const page = await phone.open(PRICES); const close = mount(page, "prices"); await advance(4000);
  assert.deepEqual(page.cat("prices").rows.map((r) => r.price), [10, 20, 30]);
  assert.equal(memory(phone, "prices")[1].uid, server.people.dana.id);
  page.signOut(); await advance(50);
  assert.equal(page.cat("prices").rows.length, 0, "gone together with him");
  await advance(3000);
  assert.equal(page.cat("prices").status, "error");
  close(); page.close();
  // Whatever is left on the phone (here: somebody else's) is not shown to a guest.
  phone.signedIn("dana"); const his = await phone.open(PRICES); await advance(4000); his.close();
  delete phone.localStorage[KEY];
  server.slow = 3000;
  const guest = await phone.open(PRICES); await advance(1000);
  assert.equal(guest.cat("prices").rows.length, 0);
});

await t("a guest at the sign-in page: one small question for the minimum order", async () => {
  const server = newServer({ settings: { min_order_total: "4200" } }), phone = newPhone(server);
  const page = await phone.open("/login/"); await advance(4000);
  assert.deepEqual(server.calls.map((c) => c.what), ["site_settings"]);
  assert.equal(page.settings.getShopSettings().minOrder, 4200);
  page.close(); server.calls.length = 0;
  const next = await phone.open(VIEW); await advance(4000);
  assert.equal(server.count("site_settings"), 0, "it comes with the catalogue");
  assert.equal(next.settings.getShopSettings().minOrder, 4200);
});

await t("an unknown minimum is the fallback, never 'no minimum'", async () => {
  for (const settings of [{}, { min_order_total: "0" }, { min_order_total: "abc" }, { min_order_total: "" }]) {
    const server = newServer({ settings }), phone = newPhone(server);
    const page = await phone.open(VIEW);
    await advance(5000);
    assert.equal(page.cat("public").fresh, true);
    assert.equal(page.settings.getShopSettings().minOrder, 3500, JSON.stringify(settings));
  }
});

await t("the settings in the HTML of an older build do not replace newer ones", async () => {
  const server = newServer({ settings: { min_order_total: "3500" } }), phone = newPhone(server);
  const first = server.build("v1"); later(DAY);
  server.settings.min_order_total = "4000";
  await visit(phone, VIEW);
  server.offline = true;
  const page = await phone.open(VIEW);
  const close = page.store.openCatalog("public", first); await advance(1000);
  assert.equal(page.settings.getShopSettings().minOrder, 4000);
  close();
  // But for a first visit they are better than the fallback in the code.
  const fresh = newPhone(server); server.settings.min_order_total = "5000";
  const news = server.build("v2"); server.file = null;
  const page2 = await fresh.open("/"); page2.store.openCatalog("public", news); await advance(1000);
  assert.equal(page2.settings.getShopSettings().minOrder, 5000);
});

await t("... and a phone whose clock is behind still believes the server", async () => {
  const server = newServer({ settings: { min_order_total: "3500" } }), phone = newPhone(server);
  const first = server.build("v1"); server.settings.min_order_total = "4000";
  later(-2 * HOUR); // for this phone the build is from the future
  const page = await phone.open(VIEW);
  const close = page.store.openCatalog("public", first); await advance(3000);
  assert.equal(page.settings.getShopSettings().minOrder, 4000);
  close();
});

// ------------------------------------------------ before the SQL is installed --

await t("the database does not know the new functions: the old calls give the same catalogue", async () => {
  const { server, phone } = await signedIn("dana");
  server.overrides = [{ product_id: "a", user_id: server.people.dana.id, price: 3 }, { product_id: "b", user_id: null, price: 15 }];
  const views = [];
  for (const installed of [true, false]) {
    server.installed = installed; server.calls.length = 0;
    phone.kv.clear(); delete phone.localStorage.kt_identity_v1;
    const page = await phone.open(CATALOG); await advance(4000);
    const c = page.cat();
    views.push(JSON.stringify([c.status, c.rows, c.categories, [...c.priceMap], c.discount, page.who().profile, page.who().staff, page.who().quotes, page.settings.getShopSettings().minOrder]));
    page.close();
  }
  assert.equal(views[1], views[0]);
  assert.deepEqual(server.calls.map((c) => c.what).sort(), ["app_bootstrap", "catalog_categories", "my_quote_access", "my_staff_access", "price_overrides", "products", "profiles", "site_settings"]);
});

await t("... and it asks for them again only after 10 minutes", async () => {
  const { server, phone } = await signedIn("dana", { installed: false });
  await visit(phone); server.calls.length = 0;
  await visit(phone);
  assert.equal(server.count("app_bootstrap"), 0);
  assert.equal(server.count("products"), 1);
  later(11 * MIN); server.installed = true; server.calls.length = 0;
  await visit(phone);
  assert.deepEqual(server.calls.filter((c) => c.what !== "auth:refresh_token").map((c) => c.what), ["app_bootstrap"]);
});

await t("... also for guests, page after page of 60", async () => {
  const server = newServer({ installed: false }), phone = newPhone(server);
  server.products = Array.from({ length: 500 }, (_, i) => ({ ...server.products[0], id: `p${i}`, name: `מוצר ${String(i).padStart(3, "0")}`, price: i }));
  for (const [path, scope, name] of [[VIEW, "public", "catalog_public"], [PRICES, "prices", "catalog_public_prices"]]) {
    server.calls.length = 0;
    const page = await phone.open(path); await advance(6000, 20);
    assert.equal(page.cat(scope).rows.length, 500);
    assert.deepEqual(page.cat(scope).rows.map((r) => r.id), server.products.map((p) => p.id));
    assert.equal(page.cat(scope).rows[7].price, scope === "prices" ? 7 : null);
    assert.equal(server.count(name), 9);
    page.close();
  }
});

await t("ff_one_call off: the new functions are never called", async () => {
  const { server, phone } = await signedIn();
  for (const path of [CATALOG, VIEW]) { const page = await phone.open(path, { flags: { ff_one_call: false } }); await advance(5000); assert.equal(page.cat(path === VIEW ? "public" : "member").total, 3); page.close(); }
  assert.equal(server.count("app_bootstrap") + server.count(ASK), 0);
});

await t("... and /prices shows the first prices with the first page, without waiting for the 'no'", async () => {
  const server = newServer({ installed: false }), phone = newPhone(server);
  server.products = Array.from({ length: 200 }, (_, i) => ({ ...server.products[0], id: `p${i}`, name: `מוצר ${String(i).padStart(3, "0")}`, price: i }));
  server.build(null); // what the build writes when it did not find the new function
  server.instead.catalog_public_snapshot = "hang";
  const page = await phone.open(PRICES);
  await advance(260, 5);
  const priced = () => page.cat("prices").rows.filter((r) => r.price !== null).length;
  assert.deepEqual([page.cat("prices").rows.length, priced(), page.cat("prices").fresh], [200, 60, false]);
  await advance(300, 5);
  assert.deepEqual([page.cat("prices").rows.length, priced(), page.cat("prices").fresh], [200, 200, true]);
});

console.log(`\n${n} catalogStore tests passed`);
process.exit(0);
