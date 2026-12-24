// The questions to the server (lib/bootstrap.ts): which answers are believed,
// and when the calls of before are used instead.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import ts from "../node_modules/typescript/lib/typescript.js";
import { loadTs } from "./parity/load-ts.mjs";

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("✓", name); };
const UID = "00000000-0000-4000-8000-000000000001";
const PRODUCT = { id: "a", name: "אוטו", price: 10, sku: "s", barcode: "", category: "כ", picture_link: "x", rotation_override: null, unit_name: null, display_qty: 1, display_name: null, carton_qty: null, min_order_qty: 1, order_step: 1, sell_by: "unit" };
const GOOD = {
  uid: UID, profile: { id: UID, email: "e", full_name: "f", business_name: "b", phone: "p", role: "customer", discount_percent: 5, max_discount_percent: null }, staff: { level: null, view: false }, quotes: null,
  settings: { min_order_total: "3500" }, price_overrides: [], catalog: { version: "v1", categories: [{ category: "כ", n: 1 }], products: [PRODUCT] },
};
const OLD = {
  profiles: [{ ...GOOD.profile, vat_number: "51", city: "חיפה" }], my_staff_access: GOOD.staff, my_quote_access: { view: true }, price_overrides: [], site_settings: [{ key: "min_order_total", value: "3500" }],
  catalog_categories: GOOD.catalog.categories, products: [PRODUCT], catalog_public: [{ ...PRODUCT, total: 1 }], catalog_public_prices: [{ ...PRODUCT, total: 1 }], catalog_public_categories: GOOD.catalog.categories,
};
const store = {};
globalThis.window = { get localStorage() { if (store.blocked) throw new Error("SecurityError"); return { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } }; } };

/** `answers`: name → { status, body } for the new functions; the old calls always work, unless they are in `answers` too.
 *  `have`: the version he sends. `token`: null = a guest. */
async function ask(what, answers, { keep = false, have = "v0", token = null } = {}) {
  if (!keep) for (const k of Object.keys(store)) delete store[k];
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const name = new URL(String(input)).pathname.split("/").pop();
    calls.push({ name, init });
    const a = answers[name] ?? (name in OLD ? { status: 200, body: OLD[name] } : { status: 404, body: { code: "PGRST202" } });
    if (a === "offline") throw new TypeError("Failed to fetch");
    return new Response(typeof a.body === "string" ? a.body : JSON.stringify(a.body), { status: a.status });
  };
  const lib = await loadTs("bootstrap", { "./supabaseClient": 'import { createClient } from "@supabase/supabase-js"; export const supabase = createClient("https://db.test", "sb_publishable_x", { auth: { persistSession: false, autoRefreshToken: false } });' });
  const signal = new AbortController().signal;
  const r = what === "member" ? await lib.askMember(UID, "token", "v0", signal) : await lib.askPublic(what === "prices", token, have, signal);
  return { r, calls: calls.map((c) => c.name), first: calls[0] };
}
const old = (x) => x.calls.length > 1;

await t("a good answer: one POST to the bare address, with the token", async () => {
  const { r, calls, first } = await ask("member", { app_bootstrap: { status: 200, body: GOOD } });
  assert.equal(r.ok, true);
  assert.deepEqual(calls, ["app_bootstrap"]);
  assert.equal(first.init.method, "POST");
  assert.equal(first.init.headers.Authorization, "Bearer token");
  assert.equal(first.init.body, '{"p_have":"v0"}');
  assert.deepEqual(r.data.profile, GOOD.profile);
  assert.deepEqual(r.data.snapshot, { version: "v1", categories: GOOD.catalog.categories, rows: [PRODUCT] });
});

await t("any answer of another shape is 'not installed': the old calls answer, and it is remembered", async () => {
  const cases = {
    "the mock's []": { status: 200, body: [] }, "null": { status: 200, body: null }, "a text": { status: 200, body: '"x"' }, "no version": { status: 200, body: { ...GOOD, catalog: {} } },
    "no products": { status: 200, body: { ...GOOD, catalog: { version: "v" } } }, "no prices": { status: 200, body: { ...GOOD, price_overrides: undefined } }, "404": { status: 404, body: { code: "PGRST202" } },
    "a broken function": { status: 404, body: { code: "42883", message: "function my_staff_access() does not exist" } }, "a missing column": { status: 400, body: { code: "42703" } }, "too slow inside": { status: 500, body: { code: "57014" } },
  };
  for (const [what, a] of Object.entries(cases)) {
    const x = await ask("member", { app_bootstrap: a });
    assert.equal(x.r.ok, true, what);
    assert.ok(old(x), what);
    assert.ok(Number(store.kt_norpc) > 0, what);
    const again = await ask("member", { app_bootstrap: { status: 200, body: GOOD } }, { keep: true });
    assert.ok(!again.calls.includes("app_bootstrap"), `${what}: not asked again for 10 minutes`);
    store.kt_norpc = String(Date.now() - 11 * 60_000);
    assert.deepEqual((await ask("member", { app_bootstrap: { status: 200, body: GOOD } }, { keep: true })).calls, ["app_bootstrap"], what);
  }
});

await t("a server or a network in trouble is not 'not installed'", async () => {
  for (const a of ["offline", { status: 503, body: { code: "PGRST002" } }, { status: 502, body: "<html>bad gateway" }, { status: 429, body: {} }, { status: 504, body: {} }]) {
    const x = await ask("member", { app_bootstrap: a });
    assert.deepEqual([x.r.ok, x.r.why, x.calls.length, store.kt_norpc], [false, "none", 1, undefined], JSON.stringify(a));
  }
  const x = await ask("member", { app_bootstrap: { status: 401, body: { code: "PGRST303" } } });
  assert.deepEqual([x.r.why, x.calls.length, store.kt_norpc], ["token", 1, undefined]);
});

await t("an answer about somebody else is not believed", async () => {
  const x = await ask("member", { app_bootstrap: { status: 200, body: { ...GOOD, uid: "other" } } });
  assert.deepEqual([x.r.ok, x.r.why, x.calls.length], [false, "none", 1]);
});

await t("'unchanged' and an empty profile come through as they are", async () => {
  const x = await ask("member", { app_bootstrap: { status: 200, body: { ...GOOD, profile: null, catalog: { version: "v0", unchanged: true } } } });
  assert.equal(x.r.data.profile, null);
  assert.deepEqual(x.r.data.snapshot, { version: "v0", unchanged: true });
});

await t("the old calls: only what the screens use is kept of the profile", async () => {
  const { r } = await ask("member", {});
  assert.deepEqual(r.data.profile, GOOD.profile);
  assert.deepEqual(r.data.quotes, { view: true });
  assert.deepEqual(r.data.settings, { min_order_total: "3500" });
  assert.deepEqual(r.data.snapshot.rows, [PRODUCT]);
});

await t("the old calls: a part that failed is 'not known', never 'none'", async () => {
  const down = { status: 500, body: { message: "x" } };
  const part = async (name) => (await ask("member", { [name]: down })).r;
  assert.equal((await part("my_staff_access")).data.staff, undefined);
  assert.equal((await part("my_quote_access")).data.quotes, undefined);
  assert.equal((await part("site_settings")).data.settings, undefined);
  assert.equal((await ask("member", { my_quote_access: { status: 404, body: { code: "PGRST202" } } })).r.data.quotes, null, "a database without the quotes");
  // Without these there would be a wrong price or a wrong person on the screen.
  for (const name of ["price_overrides", "catalog_categories"]) assert.equal((await part(name)).ok, false, name);
  assert.equal((await ask("member", { profiles: { status: 400, body: { code: "x" } } })).r.ok, false);
  assert.equal((await ask("member", { products: { status: 400, body: { code: "x" } } })).r.ok, false);
});

await t("the old calls: no profile row is null, which is not an error", async () => {
  const { r } = await ask("member", { profiles: { status: 200, body: [] } });
  assert.deepEqual([r.ok, r.data.profile], [true, null]);
});

await t("guests: no token is sent, and a closed price list is a clear answer", async () => {
  const good = { status: 200, body: { settings: {}, version: "v1", categories: [], products: [{ ...PRODUCT, sku: undefined }] } };
  const x = await ask("public", { catalog_public_snapshot: good });
  assert.equal(x.first.init.headers.Authorization, undefined);
  assert.equal(x.first.init.body, '{"p_prices":false,"p_have":"v0"}');
  assert.equal(x.r.data.snapshot.rows[0].sku, null);
  const closed = { status: 401, body: { code: "42501", message: "PRICES_CLOSED" } };
  assert.deepEqual((await ask("prices", { catalog_public_snapshot: closed })).r, { ok: false, why: "closed" });
  const x2 = await ask("prices", { catalog_public_snapshot: { status: 404, body: { code: "PGRST202" } }, catalog_public_prices: closed });
  assert.deepEqual(x2.r, { ok: false, why: "closed" });
});

await t("the page asked for the prices before the code came: that answer is taken, once, and only for the same question", async () => {
  const early = (body, status = 200) => { globalThis.ktPrices = Promise.resolve(new Response(JSON.stringify(body), { status })); };
  const PRICES = { settings: {}, version: "early", categories: [], products: [PRODUCT] };
  const server = { catalog_public_snapshot: { status: 200, body: { ...PRICES, version: "server" } } };
  const version = (x) => x.r.data.snapshot.version;
  early(PRICES);
  const first = await ask("prices", server, { have: null });
  assert.deepEqual([version(first), first.calls], ["early", []]);
  assert.equal(version(await ask("prices", server, { have: null })), "server", "the next question goes to the server");
  for (const [what, options] of [["public", { have: null }], ["prices", { have: "v0" }], ["prices", { have: null, token: "his" }]]) {
    early(PRICES);
    assert.equal(version(await ask(what, server, options)), "server", JSON.stringify([what, options]));
  }
  early({ code: "42501" }, 401);
  assert.deepEqual((await ask("prices", server, { have: null })).r, { ok: false, why: "closed" });
  early({ code: "PGRST202" }, 404);
  assert.deepEqual((await ask("prices", server, { have: null })).calls.includes("catalog_public_prices"), true, "not installed: the old calls");
  globalThis.ktPrices = Promise.reject(new TypeError("Failed to fetch"));
  assert.deepEqual((await ask("prices", server, { have: null })).r, { ok: false, why: "none" });
});

await t("blocked storage: the page itself remembers that the functions are missing", async () => {
  store.blocked = true;
  const { r } = await ask("public", {}, { keep: true });
  assert.equal(r.ok, true);
  delete store.blocked;
});

// ---- the build (lib/publicProducts.ts): the products in the HTML and in /public-catalog.json ---

const SHOP = Array.from({ length: 130 }, (_, i) => ({ id: `p${i}`, name: `מוצר ${String(i).padStart(3, "0")}`, category: "כ", picture_link: "x", rotation_override: null }));
async function build(rpc, { flags } = {}) {
  const names = [];
  globalThis.fetch = async (input, init = {}) => {
    const name = new URL(String(input)).pathname.split("/").pop();
    names.push(name);
    const args = JSON.parse(init.body ?? "{}");
    const a = rpc[name]?.(args) ?? { catalog_public_categories: () => [{ category: "כ", n: SHOP.length }], catalog_public: () => SHOP.slice(args.off, args.off + args.lim).map((p) => ({ ...p, total: SHOP.length, in_stock: true, rank: 1 })),
      site_settings: () => [{ key: "min_order_total", value: "3500" }] }[name]?.() ?? 404;
    return typeof a === "number" ? new Response("{}", { status: a }) : new Response(JSON.stringify(a));
  };
  const { featureFlags } = await loadTs("featureFlags");
  const lib = await loadTs("publicProducts", flags ? { "./featureFlags": `export const featureFlags = ${JSON.stringify({ ...featureFlags, ...flags })};` } : {});
  const wait = globalThis.setTimeout;
  globalThis.setTimeout = (f, ms, ...more) => wait(f, ms > 10_000 ? ms : 0, ...more); // its pauses between two tries
  try { return { lib, names, first: await lib.getFirstScreen(), all: await lib.getFirstScreen(Infinity) }; } finally { globalThis.setTimeout = wait; }
}

await t("the build: one call, the version of the server, and never more than /view shows", async () => {
  const x = await build({ catalog_public_snapshot: (a) => ({ version: "v7", settings: { min_order_total: "3500" }, categories: [{ category: "כ", n: 130 }], products: SHOP.map((p) => ({ ...p, price: 9, sku: "secret" })), asked: a }) });
  assert.deepEqual(x.names, ["catalog_public_snapshot"]);
  assert.deepEqual([x.first.rows.length, x.first.total, x.first.version, x.all.rows.length], [48, 130, "v7", 130]);
  assert.deepEqual(Object.keys(x.first.rows[0]), ["id", "name", "picture_link", "category", "rotation_override"]);
  assert.ok(!/secret|price|sku/.test(JSON.stringify(x.all)));
  assert.ok(Math.abs(x.first.builtAt - Date.now()) < 5000);
});

await t("the build on a database without the function: the old calls, and no version", async () => {
  const x = await build({});
  assert.deepEqual(x.all.rows.map((r) => r.id), SHOP.map((p) => p.id), "in the order of names");
  assert.deepEqual([x.all.version, x.all.settings.min_order_total], [null, "3500"]);
});

await t("the build when the function only fails: the old calls, and a version, because it is there", async () => {
  const x = await build({ catalog_public_snapshot: () => 500 });
  assert.deepEqual([x.all.rows.length, x.all.version], [130, "unknown"]);
});

await t("the build stops when there is no list, or an empty one: the live site stays", async () => {
  await assert.rejects(build({ catalog_public_snapshot: () => 500, catalog_public: () => 500 }), /failed 3 times/);
  await assert.rejects(build({ catalog_public: () => [] }), /0 products/);
  await assert.rejects(build({ catalog_public_snapshot: () => ({ version: "v", categories: [], products: [] }) }), /0 products/);
});

await t("ff_products_in_html off: nothing in the HTML, the product pages stay; and the other way round", async () => {
  const a = await build({}, { flags: { ff_products_in_html: false } });
  assert.deepEqual([a.all.rows.length, a.all.total, (await a.lib.getPublicCatalog()).products.length], [0, 0, 130]);
  const b = await build({}, { flags: { ff_public_product_pages: false } });
  assert.deepEqual([b.all.rows.length, (await b.lib.getPublicCatalog()).products.length], [130, 0]);
});

await t("ff_public_product_pages off alone: the build asks nobody, so a deploy gets out while the database is away (docs/ROLLBACK.md)", async () => {
  const off = readFileSync(new URL("../lib/featureFlags.ts", import.meta.url), "utf8").replace("  ff_public_product_pages: true,", "  ff_public_product_pages: false,");
  const { featureFlags } = await loadTs("featureFlags", {}, "", ts.transpileModule(off, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText);
  const x = await build({ catalog_public_snapshot: () => 500, catalog_public: () => 500, catalog_public_categories: () => 500 }, { flags: featureFlags });
  assert.deepEqual([x.names, x.all.rows, (await x.lib.getPublicCatalog()).products], [[], [], []]);
});

console.log(`\n${n} bootstrap tests passed`);
process.exit(0);
