// Tests for supabase/functions/quotes/{index,db}.ts: who may call what, the
// answers, and every database request. Plain node, no network.
//
// The real index.ts runs here with the real supabase-js client. Only fetch and
// Deno are fake: fetch plays PostgREST, the auth server and Rivhit. The fake
// PostgREST reads the migration, so a wrong table, column, function, parameter
// name or grant fails the test. The engine itself is tested in quotesEngine.test.mjs.
import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../node_modules/typescript/lib/typescript.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const fnDir = join(root, "supabase", "functions", "quotes");
const tmp = mkdtempSync(join(tmpdir(), "quotes-edge-"));
const supabaseJs = pathToFileURL(createRequire(import.meta.url).resolve("@supabase/supabase-js")).href;
for (const name of ["engine", "rivhit", "access", "db", "index"]) {
  const js = ts.transpileModule(readFileSync(join(fnDir, `${name}.ts`), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText
    .replace(/from ['"]\.\/(\w+)\.ts['"]/g, "from './$1.mjs'")
    .replace("jsr:@supabase/supabase-js@2", supabaseJs);
  writeFileSync(join(tmp, `${name}.mjs`), js);
}

// ---------------------------------------------------------------------------
// What the migration really offers
// ---------------------------------------------------------------------------
const sql = readFileSync(join(root, "supabase", "2026-12-quotes.sql"), "utf8").replace(/--.*$/gm, "");
const tables = new Map([["customers", new Set(["rivhit_id", "agent_id"])]]); // not defined in this repo
for (const [, name, cols] of sql.matchAll(/create table if not exists public\.(\w+) \(([\s\S]*?)\n\);/g)) {
  tables.set(name, new Set([...cols.matchAll(/^ {2}([a-z_]+) +[a-z]/gm)].map((m) => m[1]).filter((c) => c !== "constraint")));
}
const functions = new Map();
for (const [, name, args] of sql.matchAll(/create or replace function public\.(\w+)\(([^)]*(?:\([^)]*\)[^)]*)*)\)\s*returns/g)) {
  functions.set(name, args.split(",").map((a) => a.trim()).filter(Boolean).map((a) => ({ name: a.split(/\s+/)[0], optional: /default/.test(a) })));
}
const grants = (role) => new Set([...sql.matchAll(new RegExp(`grant execute on function([^;]*?)to ${role};`, "g"))]
  .flatMap((m) => [...m[1].matchAll(/public\.(\w+)\(/g)].map((x) => x[1])));
const serviceMay = grants("service_role");
const userMay = grants("authenticated");
serviceMay.add("_get_inventory_cron_secret").add("_get_rivhit_token");
functions.set("_get_inventory_cron_secret", []).set("_get_rivhit_token", []);
assert.ok(tables.get("quote_corrections").has("audited_at") && functions.get("quotes_finish_correction").length === 9 && serviceMay.size === 12 && userMay.has("quote_get"), "the migration could not be read");

// ---------------------------------------------------------------------------
// The outside world
// ---------------------------------------------------------------------------
const URL_ = "http://supabase.test";
const SERVICE = "service-key-SECRET";
const ANON = "anon-key";
const TOKEN = "RIVHIT-TOKEN-SECRET";
const CRON = "c".repeat(64);
const people = { // jwt -> user
  "jwt-worker": "aaaaaaaa-0000-4000-8000-000000000001", "jwt-approver": "aaaaaaaa-0000-4000-8000-000000000002", "jwt-customer": "aaaaaaaa-0000-4000-8000-000000000003",
};
const may = { [people["jwt-worker"]]: ["view", "pick", "correct"], [people["jwt-approver"]]: ["view", "pick", "correct", "approve", "prices", "stop"], [people["jwt-customer"]]: [] };
/** The customer's card in Rivhit. Together: the name on his quotes. */
const CARD = { last_name: "לקוח", first_name: "סודי" };
const ID = "bbbbbbbb-0000-4000-8000-000000000001";
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();

const line = (n, item_id, quantity, price) => ({ line: n, item_id, catalog_number: `C${item_id}`, description: `פריט ${item_id}`, quantity, bruto_price_nis: price, price_nis: price, total_line: Math.round(quantity * price * 100) / 100, storage_id: 1, price_mtc: 0 });
const details = (number, items, extra = {}) => ({
  items, document_number: `06/${String(number).padStart(6, "0")}`, customer_id: 367, customer_name: "לקוח סודי", customer_id_number: "999999999", customer_address: "רחוב סודי",
  agent_id: 12, sort_code: 993, comments: "", order: "", price_include_vat: true, currency_id: 1, discount_amount: 0, discount_percent: 0, project_id: 0,
  document_total: items.reduce((s, i) => s + i.total_line, 0), is_cancelled: false, is_closed: false, ...extra,
});

let w; // the world of the running test
function reset(o = {}) {
  w = {
    env: { SUPABASE_URL: URL_, SUPABASE_SERVICE_ROLE_KEY: SERVICE, SUPABASE_ANON_KEY: ANON },
    db: {
      quote_settings: [{ id: 1, writes_enabled: true, approval_required: true, allowed_customer_ids: [367] }],
      quotes: [], quote_corrections: [], customers: [{ rivhit_id: 367, agent_id: 12 }],
    },
    docs: new Map([[7741, details(7741, [line(1, 501, 2, 10)])]]),
    rest: [], rpcs: [], rivhit: [], logs: [], delays: [], slots: 0, down: null, next: 8000, rpc: {}, ...o,
  };
}
const reply = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const pgError = (message, code = "P0001", status = 400) => reply(status, { message, code, details: null, hint: null });

/** The part of PostgREST's query language that db.ts uses. Anything else throws. */
function select(table, params) {
  const cols = tables.get(table);
  assert.ok(cols, `no table ${table}`);
  const known = (c) => assert.ok(cols.has(c), `no column ${table}.${c}`);
  let rows = w.db[table];
  let want = null;
  let order = [];
  let limit = Infinity;
  for (const [k, v] of params) {
    if (k === "select") { want = v.split(","); want.forEach(known); continue; }
    if (k === "limit") { limit = Number(v); continue; }
    if (k === "order") { order = v.split(",").map((x) => x.split(".")); order.forEach(([c]) => known(c)); continue; }
    known(k);
    const [op, ...rest] = v.split(".");
    const arg = rest.join(".");
    if (op === "eq") rows = rows.filter((r) => String(r[k]) === arg);
    else if (op === "gte") rows = rows.filter((r) => r[k] !== null && r[k] >= arg);
    else if (op === "in") { const set = arg.slice(1, -1).split(","); rows = rows.filter((r) => set.includes(String(r[k]))); }
    else if (v === "not.is.null") rows = rows.filter((r) => r[k] !== null && r[k] !== undefined);
    else throw new Error(`filter ${k}=${v}`);
  }
  const sorted = [...rows].sort((a, b) => {
    for (const [c, dir, nulls] of order) {
      const [x, y] = [a[c] ?? null, b[c] ?? null];
      if (x === y) continue;
      if (x === null || y === null) return (x === null) === (nulls === "nullsfirst") ? -1 : 1;
      return (x < y ? -1 : 1) * (dir === "desc" ? -1 : 1);
    }
    return 0;
  });
  return sorted.slice(0, limit).map((r) => Object.fromEntries(want.map((c) => [c, r[c] ?? null])));
}

const row = (id) => w.db.quote_corrections.find((c) => c.id === id);
/** The SQL functions, just enough for index.ts and db.ts. */
const rpcs = {
  _get_inventory_cron_secret: () => CRON,
  _get_rivhit_token: () => TOKEN,
  quote_can_for: ({ p_uid, p_action }) => (may[p_uid] ?? []).includes(p_action),
  quotes_live_slot: () => ++w.slots <= 30,
  quote_get: ({ p_number }) => {
    const q = w.db.quotes.find((x) => x.number === p_number);
    return q ? { quote: { number: p_number }, lines: [], marks: [] } : pgError("QUOTE_NOT_FOUND");
  },
  quotes_store_details: ({ p_number, p_details, p_hash }) => {
    let q = w.db.quotes.find((x) => x.number === p_number);
    if (!q) w.db.quotes.push(q = { number: p_number });
    Object.assign(q, { details: p_details, details_hash: p_hash, details_at: iso() });
    return { dropped_marks: w.dropped ?? [] };
  },
  quotes_upsert_list: ({ p_rows }) => {
    for (const r of p_rows) w.db.quotes.push({ number: r.document_number, list_synced_at: iso() });
    return p_rows.length;
  },
  quotes_made_by: () => null,
  quotes_due: () => w.db.quote_corrections.filter((c) => ["approved", "unknown", "created", "sending"].includes(c.status)).map((c) => c.id),
  quotes_claim: ({ p_id, p_token, p_for }) => {
    const c = row(p_id);
    const from = p_for === "send" ? ["approved", "unknown", "created"] : ["unknown", "created", "needs_attention"];
    if (!c || !from.includes(c.status) || c.claim_token) return null;
    Object.assign(c, { claim_token: p_token, ...(p_for === "send" ? { status: "sending" } : {}) });
    return c;
  },
  quotes_engine_update: ({ p_id, p_token, p_patch }) => {
    const c = row(p_id);
    if (p_token === null) { Object.assign(c, p_patch); return c.status === "done"; }
    if (!c || c.claim_token !== p_token) return false;
    Object.assign(c, p_patch, { version: c.version + 1 });
    return true;
  },
  quotes_finish_correction: ({ p_id, p_token }) => {
    const c = row(p_id);
    if (c.claim_token !== p_token) return false;
    Object.assign(c, { status: "done", claim_token: null });
    return true;
  },
  quotes_raise_alert: () => 1,
};

function supabaseServer(url, init) {
  const bearer = String(new Headers(init.headers).get("authorization")).replace("Bearer ", "");
  const path = url.pathname;
  if (path === "/auth/v1/user") return people[bearer] ? reply(200, { id: people[bearer], aud: "authenticated" }) : reply(401, { msg: "invalid JWT" });
  const key = new Headers(init.headers).get("apikey");
  const role = bearer === SERVICE ? "service" : "user";
  assert.equal(key, role === "service" ? SERVICE : ANON, "apikey");
  const name = path.split("/").pop();
  if (path.startsWith("/rest/v1/rpc/")) {
    const args = init.body ? JSON.parse(init.body) : {};
    const signature = functions.get(name);
    assert.ok(signature, `no function ${name}`);
    assert.ok((role === "service" ? serviceMay : userMay).has(name), `${role} may not run ${name}`);
    for (const a of Object.keys(args)) assert.ok(signature.some((s) => s.name === a), `${name} has no parameter ${a}`);
    for (const s of signature) assert.ok(s.optional || s.name in args, `${name}: ${s.name} is missing`);
    w.rpcs.push({ name, args, role, bearer });
    if (w.down === name) return pgError("connection lost to customer לקוח סודי", "08006", 503);
    const out = (w.rpc[name] ?? rpcs[name])(args);
    return out instanceof Response ? out : reply(200, out);
  }
  assert.equal(role, "service", "tables are read with the service key only");
  assert.equal(init.method ?? "GET", "GET", "tables are never written directly");
  w.rest.push(`${name}${decodeURIComponent(url.search)}`);
  if (w.down === name) return pgError("relation is gone", "42P01", 404);
  return reply(200, select(name, url.searchParams));
}

function rivhitServer(url, init) {
  const method = url.pathname.split("/").pop();
  const b = JSON.parse(init.body);
  assert.equal(b.api_token, TOKEN);
  w.rivhit.push({ method: b.check_only ? "check" : method, body: b });
  if (w.down === "rivhit") return new Response("bad gateway", { status: 502 });
  const ok = (data) => reply(200, { error_code: 0, client_message: "", data });
  if (method === "Document.Details") return w.docs.has(b.document_number) ? ok(w.docs.get(b.document_number)) : reply(200, { error_code: -30, client_message: "המסמך לא קיים", data: null });
  if (method === "Document.List") {
    return ok({
      document_list: [...w.docs].filter(([n]) => !b.from_document_number || n === b.from_document_number).map(([n, d]) => ({
        document_type: 6, document_number: n, customer_id: d.customer_id, order: d.order, comments: d.comments, is_cancelled: d.is_cancelled, is_closed: d.is_closed, amount: d.document_total,
      })),
    });
  }
  // As the real Rivhit does it (CONTRACT.md, L2 and L3): a cancel always works, and leaves a closed document with negative prices.
  if (method === "Document.Cancel") {
    const d = w.docs.get(b.document_number);
    const n = w.next++;
    const minus = (i) => ({ ...i, price_nis: -i.price_nis, bruto_price_nis: -i.bruto_price_nis, total_line: -i.total_line });
    w.docs.set(n, {
      ...d, items: d.items.map(minus), document_number: `06/${n}`, document_total: -d.document_total, is_closed: true, is_cancelled: false,
      comments: `ביטול הצעת מחיר מספר ${b.document_number}\n${b.comments}`,
    });
    Object.assign(d, { is_cancelled: true, is_closed: true });
    return ok({ status: 1, cancel_document_type: 6, cancel_document_number: n });
  }
  if (method === "Document.New") {
    if (b.check_only) return ok({});
    const n = w.next++;
    w.docs.set(n, details(n, b.items.map((i, k) => ({ ...line(k + 1, i.item_id, i.quantity, i.price_nis), ...i })), {
      agent_id: b.agent_id, sort_code: b.sort_code, comments: b.comments, order: b.order,
      customer_name: `${b.last_name || CARD.last_name} ${b.first_name || CARD.first_name}`, // L1: the card fills what is missing
    }));
    return ok({ document_type: 6, document_number: n });
  }
  throw new Error(`Rivhit ${method}`);
}

const problems = []; // assertion errors inside fetch would otherwise look like network errors
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url ?? String(input));
  try {
    if (url.origin === URL_) return supabaseServer(url, init);
    if (url.origin === "https://api.rivhit.co.il") return rivhitServer(url, init);
    throw new Error(`network: ${url}`);
  } catch (e) {
    problems.push(e);
    throw e;
  }
};
// The pauses between Rivhit calls are recorded and move the clock, but nobody waits for them.
const realSetTimeout = globalThis.setTimeout;
const realNow = Date.now;
let skipped = 0;
Date.now = () => realNow() + skipped;
globalThis.setTimeout = (fn, ms, ...a) => { if (ms > 0 && ms <= 5000) { w.delays.push(ms); skipped += ms; ms = 0; } return realSetTimeout(fn, ms, ...a); };
const realLog = console.log;

let handler;
const background = [];
globalThis.Deno = { env: { get: (k) => w.env[k] }, serve: (h) => { handler = h; } };
globalThis.EdgeRuntime = { waitUntil: (p) => background.push(p) };
reset();
await import(pathToFileURL(join(tmp, "index.mjs")).href);
const D = await import(pathToFileURL(join(tmp, "db.mjs")).href);
const { createClient } = await import(supabaseJs);

/** One request to the function. Whatever comes back or is logged must be free of secrets. */
async function call(body, { jwt, cron, method = "POST", raw } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (jwt) headers.Authorization = `Bearer ${jwt}`;
  if (cron !== undefined) headers["x-inventory-cron"] = cron;
  const from = w.logs.length;
  console.log = (s) => w.logs.push(String(s));
  let res;
  try {
    res = await handler(new Request("http://edge.test/quotes", { method, headers, ...(method === "POST" ? { body: raw ?? JSON.stringify(body) } : {}) }));
  } finally { console.log = realLog; }
  const text = await res.text();
  const logged = w.logs.slice(from).join("\n");
  for (const secret of [TOKEN, SERVICE, CRON, "999999999", "רחוב סודי"]) {
    assert.ok(!text.includes(secret) && !logged.includes(secret), `leaked: ${secret}`);
  }
  assert.ok(!/לקוח סודי|jwt-/.test(logged), `a name or a JWT in the log: ${logged}`);
  if (problems.length) throw problems.splice(0)[0];
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  return { status: res.status, headers: res.headers, body: text.startsWith("{") ? JSON.parse(text) : text, log: logged ? JSON.parse(logged) : null };
}
const worker = { jwt: "jwt-worker" };
const approver = { jwt: "jwt-approver" };
const cron = { cron: CRON };
const called = (name) => w.rpcs.filter((r) => r.name === name);

let passed = 0;
async function test(name, fn) {
  reset();
  try { await fn(); passed++; } catch (e) { console.log = realLog; console.error(`FAILED: ${name}`); throw e; }
}
const refused = (r, status, error) => {
  assert.deepEqual([r.status, r.body.error], [status, error]);
  assert.ok(/[א-ת]/.test(r.body.message), "every error has a Hebrew text");
};

// ---------------------------------------------------------------------------
// Who may call what
// ---------------------------------------------------------------------------
const PEOPLE_ACTIONS = { status: {}, details: { number: 7741 }, refresh_list: {}, send: { correction_id: ID }, resolve: { correction_id: ID, outcome: "keep_new", note: "x", expected_version: 1 } };
const CRON_ACTIONS = ["sync_list", "run_due", "audit"];

await test("method and body", async () => {
  const o = await call(null, { method: "OPTIONS" });
  assert.equal(o.status, 200);
  // Everything supabase-js sends from the page. One missing name and the browser blocks every call.
  const allowed = o.headers.get("access-control-allow-headers").split(/\s*,\s*/);
  for (const h of ["authorization", "apikey", "content-type", "x-client-info", "x-region"]) assert.ok(allowed.includes(h), h);
  assert.equal((await call(null, { method: "GET" })).status, 405);
  for (const raw of ["", "{", "null", "[]", "3", '"status"']) refused(await call(null, { ...worker, raw }), 400, "QUOTE_BAD_INPUT:body");
});

await test("no session, a bad session and the public key are 401", async () => {
  for (const action of [...Object.keys(PEOPLE_ACTIONS), ...CRON_ACTIONS, "nope"]) {
    for (const jwt of [undefined, "jwt-forged", ANON, SERVICE]) refused(await call({ action, ...PEOPLE_ACTIONS[action] }, { jwt }), 401, "AUTH");
  }
  assert.deepEqual([w.rpcs, w.rest, w.rivhit], [[], [], []], "nothing happens before the check");
});

await test("each action asks the database for its own permission", async () => {
  const table = { status: "view", details: "view", refresh_list: "view", send: "approve", resolve: "approve" };
  for (const [action, args] of Object.entries(PEOPLE_ACTIONS)) {
    for (const jwt of Object.keys(people)) {
      reset();
      const r = await call({ action, ...args }, { jwt });
      const asked = called("quote_can_for");
      assert.deepEqual(asked.map((x) => x.args), [{ p_uid: people[jwt], p_action: table[action] }]);
      if (may[people[jwt]].includes(table[action])) assert.ok(r.body.error !== "QUOTE_FORBIDDEN", `${action} ${jwt}`);
      else {
        refused(r, 403, "QUOTE_FORBIDDEN");
        assert.deepEqual([w.rpcs.length, w.rest, w.rivhit], [1, [], []]);
      }
    }
  }
});

await test("anything but a clean true is a no", async () => {
  for (const answer of [null, "true", 1, [true], { ok: true }]) {
    w.rpc = { quote_can_for: () => answer };
    refused(await call({ action: "status" }, approver), 403, "QUOTE_FORBIDDEN");
  }
  w.rpc = {};
  w.down = "quote_can_for";
  refused(await call({ action: "status" }, approver), 403, "QUOTE_FORBIDDEN");
});

await test("a signed-in user gets no cron action and no unknown action", async () => {
  for (const action of [...CRON_ACTIONS, "nope", "", "constructor", null, 5, ["send"]]) refused(await call({ action, full: true }, approver), 403, "QUOTE_FORBIDDEN");
  assert.deepEqual([w.rpcs, w.rivhit], [[], []]);
});

await test("the cron secret: exact, and for cron actions only", async () => {
  for (const secret of ["", "x", CRON.slice(1), `${CRON}c`, `${CRON.slice(0, -1)}d`]) {
    // A valid session does not help a wrong secret.
    for (const jwt of [undefined, "jwt-approver"]) refused(await call({ action: "run_due" }, { cron: secret, jwt }), 403, "QUOTE_FORBIDDEN");
  }
  for (const action of [...Object.keys(PEOPLE_ACTIONS), "nope"]) refused(await call({ action, ...PEOPLE_ACTIONS[action] }, { ...cron, jwt: "jwt-approver" }), 403, "QUOTE_FORBIDDEN");
  for (const stored of [null, "", "short", 5]) {
    w.rpc = { _get_inventory_cron_secret: () => stored };
    refused(await call({ action: "run_due" }, { cron: String(stored ?? "") }), 403, "QUOTE_FORBIDDEN");
  }
  w.rpc = {};
  w.down = "_get_inventory_cron_secret";
  refused(await call({ action: "run_due" }, cron), 403, "QUOTE_FORBIDDEN");
  assert.equal(w.rivhit.length, 0);
  w.down = null;
  for (const action of CRON_ACTIONS) assert.equal((await call({ action }, cron)).status, 200, action);
});

// ---------------------------------------------------------------------------
// People's actions
// ---------------------------------------------------------------------------
await test("status", async () => {
  assert.deepEqual((await call({ action: "status" }, worker)).body, { writes_enabled: true, approval_required: true, allowed: "list", env_off: false });
  Object.assign(w.db.quote_settings[0], { approval_required: false, allowed_customer_ids: null });
  assert.deepEqual((await call({ action: "status" }, worker)).body, { writes_enabled: true, approval_required: false, allowed: "all", env_off: false });
  for (const [v, off] of [["off", true], ["OFF ", true], ["false", true], ["0", true], ["on", false], ["", false]]) {
    w.env.QUOTES_RIVHIT_WRITES = v;
    assert.equal((await call({ action: "status" }, worker)).body.env_off, off, `env "${v}"`);
  }
  w.db.quote_settings = [];
  assert.deepEqual((await call({ action: "status" }, worker)).body, { writes_enabled: false, approval_required: true, allowed: "list", env_off: false });
  w.down = "quote_settings";
  const r = await call({ action: "status" }, worker);
  refused(r, 500, "INTERNAL");
  assert.deepEqual([r.log.outcome, r.log.where, r.log.code], ["exception", "loadStatus", "42P01"]);
  assert.equal(w.rivhit.length, 0);
});

await test("details: live, stored, then served from the cache for 15 seconds", async () => {
  w.dropped = [{ line: 1 }];
  const r = await call({ action: "details", number: 7741 }, worker);
  assert.deepEqual(r.body, { quote: { quote: { number: 7741 }, lines: [], marks: [] }, correctable: { ok: true, reason: null }, dropped_marks: [{ line: 1 }] });
  assert.deepEqual([w.rivhit.length, w.slots], [1, 1]);
  assert.deepEqual(called("quote_get").map((x) => [x.role, x.bearer]), [["user", "jwt-worker"]], "quote_get runs as the user");
  assert.equal(called("quotes_store_details")[0].args.p_details.customer_id_number, "999999999", "the snapshot keeps everything");

  const again = await call({ action: "details", number: 7741 }, worker);
  assert.deepEqual([again.status, again.body.correctable.ok, again.body.dropped_marks, w.rivhit.length, w.slots], [200, true, [], 1, 1]);
  w.db.quotes[0].details_at = iso(16_000);
  await call({ action: "details", number: 7741 }, worker);
  assert.equal(w.rivhit.length, 2);
  w.db.quotes[0].details_at = null; // the list sync saw another amount
  await call({ action: "details", number: 7741 }, worker);
  assert.equal(w.rivhit.length, 3);
  w.db.quotes[0].details_at = iso(-3_600_000); // a clock that is wrong must not freeze the copy
  await call({ action: "details", number: 7741 }, worker);
  assert.equal(w.rivhit.length, 4);
});

await test("details: Rivhit is silent, and the copy is used and says so", async () => {
  const first = await call({ action: "details", number: 7741 }, worker);
  assert.equal("stale" in first.body, false);
  w.db.quotes[0].details_at = iso(60_000);
  w.down = "rivhit";
  const r = await call({ action: "details", number: 7741 }, worker);
  assert.deepEqual([r.status, r.body.stale, r.body.correctable, w.rivhit.length], [200, true, { ok: true, reason: null }, 2]);
  assert.equal(called("quotes_store_details").length, 1, "a copy is not stored as something new");
});

await test("details: refusals", async () => {
  for (const number of [undefined, null, 0, -1, 1.5, "7741", 2 ** 31, NaN, [7741], true]) refused(await call({ action: "details", number }, worker), 400, "QUOTE_BAD_INPUT:number");
  assert.equal(w.rest.length + w.rivhit.length, 0);
  refused(await call({ action: "details", number: 5 }, worker), 404, "QUOTE_NOT_FOUND");
  w.down = "rivhit";
  refused(await call({ action: "details", number: 7741 }, worker), 502, "QUOTE_RIVHIT_ERROR");
  w.down = null;
  w.rpc = { _get_rivhit_token: () => null };
  const calls = w.rivhit.length;
  refused(await call({ action: "details", number: 7741 }, worker), 502, "QUOTE_RIVHIT_ERROR");
  w.rpc = {};
  w.slots = 30;
  refused(await call({ action: "details", number: 7741 }, worker), 429, "QUOTE_TOO_MANY_CALLS");
  assert.equal(w.rivhit.length, calls);
  w.slots = 0;
  w.docs.set(7741, details(7741, [line(1, 501, 2, 10)], { is_cancelled: true }));
  const c = await call({ action: "details", number: 7741 }, worker);
  assert.deepEqual([c.status, c.body.correctable.ok, typeof c.body.correctable.reason], [200, false, "string"]);
  w.rpc = { quote_get: () => pgError("QUOTE_FORBIDDEN") };
  refused(await call({ action: "details", number: 7741 }, worker), 403, "QUOTE_FORBIDDEN");
  w.rpc = { quote_get: () => pgError("boom לקוח סודי") };
  const x = await call({ action: "details", number: 7741 }, worker);
  refused(x, 500, "INTERNAL");
  assert.ok(!JSON.stringify(x.body).includes("boom"));
});

await test("refresh_list: once per 30 seconds for everybody", async () => {
  w.db.quotes.push({ number: 1, list_synced_at: null }, { number: 2, list_synced_at: iso(40_000) }, { number: 3, list_synced_at: iso(90_000) });
  assert.deepEqual((await call({ action: "refresh_list" }, worker)).body, { ok: true, refreshed: true });
  const b = w.rivhit[0].body;
  assert.deepEqual([w.rivhit.length, b.from_document_type, b.to_document_type], [1, 6, 6]);
  assert.deepEqual((await call({ action: "refresh_list" }, approver)).body, { ok: true, refreshed: false });
  assert.equal(w.rivhit.length, 1);
  w.db.quotes = [];
  w.down = "rivhit";
  refused(await call({ action: "refresh_list" }, worker), 502, "QUOTE_RIVHIT_ERROR");
  w.slots = 30;
  refused(await call({ action: "refresh_list" }, worker), 429, "QUOTE_TOO_MANY_CALLS");
  assert.equal(w.rivhit.length, 2);
});

const newQuote = (extra = {}) => ({
  id: ID, kind: "new", source_number: null, customer_id: 367, customer_name: "לקוח סודי", base_hash: null, base_snapshot: null,
  lines: [{ src_line: null, item_id: 501, quantity: 2, price_nis: 10, price_source: "catalog", description: "פריט 501", catalog_number: "C501" }],
  total_nis: 20, comments: null, status: "approved", request_ref: null, order_marker: null, new_payload: null, expected: null, new_started_at: null, new_number: null,
  cancel_ref: null, cancel_started_at: null, claim_token: null, claimed_at: null, attempts: 0, last_error: null, created_at: iso(60_000), version: 3, ...extra,
});

await test("send: the whole way for a new quote", async () => {
  w.db.quote_corrections.push(newQuote());
  const r = await call({ action: "send", correction_id: ID }, approver);
  assert.deepEqual([r.status, r.body], [200, { id: ID, status: "done", last_error: null, new_number: 8000 }]);
  assert.deepEqual(w.rivhit.map((c) => c.method), ["check", "Document.New", "Document.Details"]);
  assert.equal(w.rivhit[1].body.agent_id, 12, "the customer's own agent");
  assert.ok(!("last_name" in w.rivhit[1].body) && !("first_name" in w.rivhit[1].body), "the name comes from the card");
  assert.ok(called("quotes_engine_update").every((c) => c.args.p_detail.triggered_by === people["jwt-approver"]), "the events name the person");
  assert.deepEqual(["quotes_claim", "quotes_finish_correction"].map((f) => called(f)[0].args.p_by), [people["jwt-approver"], people["jwt-approver"]], "the first and the last event too");
  assert.equal(background.length > 0, true, "the run survives a closed page");
  // The answer was lost and the phone asks again.
  const again = await call({ action: "send", correction_id: ID }, approver);
  assert.deepEqual([again.status, again.body], [200, { id: ID, status: "done", last_error: null, new_number: 8000, stopped: "not_claimed" }]);
  assert.equal(w.rivhit.length, 3);
});

await test("send: the whole way for a correction, and what it leaves behind is not a quote", async () => {
  const E = await import(pathToFileURL(join(tmp, "engine.mjs")).href);
  const source = w.docs.get(7741);
  w.db.quote_corrections.push(newQuote({
    kind: "correction", source_number: 7741, base_hash: await E.hashDetails(source), base_snapshot: JSON.parse(JSON.stringify(source)),
    lines: [{ src_line: 1, item_id: 501, quantity: 5, price_nis: 10, price_source: "quote", description: "פריט 501", catalog_number: "C501" }], total_nis: 50,
  }));
  const r = await call({ action: "send", correction_id: ID }, approver);
  assert.deepEqual([r.status, r.body], [200, { id: ID, status: "done", last_error: null, new_number: 8000 }]);
  assert.deepEqual(w.rivhit.map((c) => c.method), ["check", "Document.Details", "Document.New", "Document.Details", "Document.Details", "Document.Cancel", "Document.Details", "Document.Details"]);
  assert.deepEqual(w.rivhit.slice(-2).map((c) => c.body.document_number), [7741, 8000], "the last look is at the new quote");
  assert.deepEqual(called("quotes_made_by").map((c) => c.args), [{ p_number: 7741, p_order: "" }], "is the source itself an open end?");
  assert.equal(called("quotes_raise_alert").length, 0);
  assert.deepEqual([w.rivhit[2].body.last_name, w.rivhit[2].body.first_name, w.docs.get(8000).customer_name], ["לקוח", "סודי", "לקוח סודי"]);
  assert.equal(called("quotes_finish_correction")[0].args.p_source_details.is_cancelled, true);

  // The reversal, opened by its number.
  assert.deepEqual([w.docs.get(8001).is_closed, w.docs.get(8001).document_total], [true, -20]);
  const x = await call({ action: "details", number: 8001 }, worker);
  assert.equal(x.body.correctable.ok, false);
  assert.match(x.body.correctable.reason, /מסמך ביטול/);
});

await test("send: every switch stops it before Rivhit", async () => {
  const off = async (change) => {
    reset();
    w.db.quote_corrections.push(newQuote());
    change();
    const r = await call({ action: "send", correction_id: ID }, approver);
    assert.deepEqual([r.status, r.body], [200, { id: ID, status: "approved", last_error: "SENDING_OFF", new_number: null }]);
    assert.equal(w.rivhit.length, 0);
  };
  await off(() => { w.env.QUOTES_RIVHIT_WRITES = "off"; });
  await off(() => { w.env.QUOTES_RIVHIT_WRITES = "stop"; });
  await off(() => { w.db.quote_settings[0].writes_enabled = false; });
  await off(() => { w.db.quote_settings[0].writes_enabled = "true"; });
  await off(() => { w.db.quote_settings[0].allowed_customer_ids = []; });
  await off(() => { w.db.quote_settings[0].allowed_customer_ids = [1]; });
  await off(() => { w.db.quote_settings = []; });
  await off(() => { w.down = "quote_settings"; });
});

await test("send: refusals", async () => {
  for (const id of [undefined, 5, "x", `${ID}' or 1=1`]) refused(await call({ action: "send", correction_id: id }, approver), 400, "QUOTE_BAD_INPUT:correction_id");
  refused(await call({ action: "send", correction_id: ID }, approver), 404, "QUOTE_NOT_FOUND");
  for (const status of ["draft", "submitted", "rejected", "cancelled"]) {
    w.db.quote_corrections = [newQuote({ status })];
    refused(await call({ action: "send", correction_id: ID }, approver), 409, `QUOTE_BAD_STATUS:${status}`);
  }
  w.db.quote_corrections = [newQuote({ status: "sending", claim_token: "x" })];
  assert.deepEqual((await call({ action: "send", correction_id: ID }, approver)).body, { id: ID, status: "sending", last_error: null, new_number: null, stopped: "not_claimed" });
  w.db.quote_corrections = [newQuote()];
  w.rpc = { _get_rivhit_token: () => "" };
  refused(await call({ action: "send", correction_id: ID }, approver), 502, "QUOTE_RIVHIT_ERROR");
  assert.equal(row(ID).status, "approved", "without a token nothing is claimed");
  w.rpc = {};
  w.down = "quotes_claim";
  const r = await call({ action: "send", correction_id: ID }, approver);
  refused(r, 500, "INTERNAL");
  assert.deepEqual([r.log.where, r.log.code], ["quotes_claim", "08006"]);
  assert.equal(w.rivhit.length, 0);
});

await test("send: Rivhit's text reaches the user but not the log", async () => {
  w.db.quote_corrections.push(newQuote({ total_nis: 21 }));
  const a = await call({ action: "send", correction_id: ID }, approver);
  assert.deepEqual([a.body.status, a.body.last_error, a.log.code], ["failed", "TOTAL_MISMATCH", "TOTAL_MISMATCH"]);
  w.db.quote_corrections = [newQuote({ lines: [{ ...newQuote().lines[0], price_nis: null }] })];
  const b = await call({ action: "send", correction_id: ID }, approver);
  assert.match(b.body.last_error, /^PREFLIGHT:.*[א-ת]/);
  assert.equal(b.log.code, "PREFLIGHT");
});

await test("resolve", async () => {
  const ask = (o = {}) => call({ action: "resolve", correction_id: ID, outcome: "none", note: "בוטל ידנית", expected_version: 3, ...o }, approver);
  refused(await ask({ correction_id: "x" }), 400, "QUOTE_BAD_INPUT:correction_id");
  refused(await ask({ outcome: undefined }), 400, "QUOTE_BAD_INPUT:outcome");
  refused(await ask({ note: undefined }), 400, "QUOTE_BAD_INPUT:note");
  for (const v of [undefined, "3", 1.5]) refused(await ask({ expected_version: v }), 400, "QUOTE_BAD_INPUT:version");
  refused(await ask(), 404, "QUOTE_NOT_FOUND");
  const started = { status: "needs_attention", new_started_at: iso(20 * 60_000), order_marker: "KT-AAAAAAAA", new_number: 7741 };
  w.db.quote_corrections = [newQuote(started)];
  refused(await ask({ note: "  " }), 400, "QUOTE_BAD_INPUT:note");
  refused(await ask({ outcome: "keep_old" }), 400, "QUOTE_BAD_INPUT:outcome");
  refused(await ask({ expected_version: 2 }), 409, "QUOTE_CONFLICT:3");
  const m = await ask();
  refused(m, 409, "QUOTE_RESOLVE_MISMATCH");
  assert.match(m.body.message, /7741/, "the instruction replaces the general text");
  assert.deepEqual([m.body.source, m.body.new], [null, { number: 7741, live: true }]);
  assert.equal(row(ID).claim_token, null);
  w.docs.get(7741).is_cancelled = true;
  const ok = await ask({ expected_version: row(ID).version });
  assert.deepEqual([ok.status, ok.body], [200, { id: ID, status: "cancelled", new_number: 7741 }]);
  assert.ok(w.rivhit.every((c) => c.method === "Document.Details"), "resolve only reads");

  // Rivhit said that it exists (-107), and nobody finds it: the person has to say that he searched. Only a real true counts.
  w.db.quote_corrections = [newQuote({ ...started, new_number: null, last_error: "DUPLICATE_REF" })];
  for (const searched of [undefined, "true", 1, false]) {
    const q = await ask({ expected_version: row(ID).version, searched });
    refused(q, 409, "QUOTE_RESOLVE_MISMATCH");
    assert.deepEqual([q.body.confirm, q.body.new], ["searched", null]);
  }
  assert.equal((await ask({ expected_version: row(ID).version, searched: true })).body.status, "cancelled");
});

// ---------------------------------------------------------------------------
// Cron
// ---------------------------------------------------------------------------
await test("sync_list: 14 days, or every month when full is really true", async () => {
  assert.deepEqual((await call({ action: "sync_list" }, cron)).body, { ok: true, windows: 1, failed: 0, rows: 1 });
  assert.equal((await call({ action: "sync_list", full: "yes" }, cron)).body.windows, 1);
  const r = await call({ action: "sync_list", full: true }, cron);
  assert.ok(r.body.ok && r.body.windows >= 24);
  assert.equal(w.rivhit.length, 2 + r.body.windows);
  assert.ok(w.delays.filter((ms) => ms > 250 && ms <= 320).length >= 23, "calls are spaced");
  w.down = "rivhit";
  const p = await call({ action: "sync_list" }, cron);
  assert.deepEqual([p.status, p.body.ok, p.log.outcome], [200, false, "partial"]);
});

await test("run_due: sends what waits; with the server switch off it only frees crashed rows", async () => {
  const OTHER = ID.replace(/1$/, "2");
  w.db.quote_corrections.push(newQuote(), newQuote({ id: OTHER, status: "unknown", new_started_at: iso(), claim_token: "someone" }));
  const r = await call({ action: "run_due" }, cron);
  assert.deepEqual(r.body.results.map((x) => [x.id, x.status, x.stopped ?? null]), [[ID, "done", null], [OTHER, null, "not_claimed"]]);
  assert.equal(r.body.left, 0);
  assert.ok(called("quotes_engine_update").every((c) => !("triggered_by" in c.args.p_detail)));
  assert.ok([...called("quotes_claim"), ...called("quotes_finish_correction")].every((c) => c.args.p_by === null), "the cron is nobody");

  reset();
  w.env.QUOTES_RIVHIT_WRITES = "off";
  w.db.quote_corrections.push(newQuote(), newQuote({ id: OTHER, status: "sending" }));
  w.rpc = { quotes_claim: ({ p_id }) => { row(p_id).claim_token = w.rpcs.at(-1).args.p_token; return row(p_id); } };
  const off = await call({ action: "run_due" }, cron);
  assert.deepEqual(off.body.results, [{ id: OTHER, status: "approved", last_error: "SENDING_OFF", new_number: null }]);
  assert.equal(w.rivhit.length, 0);
});

await test("audit: oldest first, stamps, raises, and leaves room for the others", async () => {
  const E = await import(pathToFileURL(join(tmp, "engine.mjs")).href);
  const good = E.expectedFromDetails(w.docs.get(7741));
  w.docs.set(7742, details(7742, [line(1, 501, 3, 10)]));
  const done = (n, extra) => newQuote({ id: ID.replace(/1$/, String(n)), status: "done", finished_at: iso(86_400_000), audited_at: null, new_number: 7741, expected: good, ...extra });
  w.db.quotes = [{ number: 7743, replaced_by: 7750 }, { number: 7741, replaced_by: null }];
  w.db.quote_corrections = [
    done(1, { audited_at: iso(1000) }), done(2, { new_number: 7742 }), done(3, { finished_at: iso(100 * 86_400_000) }), done(4, { audited_at: iso(5000), new_number: 7743 }), newQuote({ id: ID.replace(/1$/, "5") }),
  ];
  const r = await call({ action: "audit" }, cron);
  assert.deepEqual(r.body, { checked: 3, alerts: 1, unread: 0, left: 0 });
  const stamps = called("quotes_engine_update");
  assert.deepEqual(stamps.map((s) => s.args.p_id.at(-1)), ["2", "4", "1"], "never checked first, then the oldest; older than 90 days not at all");
  assert.ok(stamps.every((s) => s.args.p_token === null && Object.keys(s.args.p_patch).join() === "audited_at"));
  assert.deepEqual(w.rivhit.map((c) => c.body.document_number), [7742, 7741], "a quote we replaced ourselves is skipped");
  const a = called("quotes_raise_alert")[0].args;
  assert.deepEqual([a.p_kind, a.p_quote_number, a.p_correction_id.at(-1)], ["changed_in_rivhit", 7742, "2"]);
  assert.ok(w.delays.some((ms) => ms > 320 && ms <= 450), `slower than the others: ${w.delays}`);
});

// ---------------------------------------------------------------------------
// db.ts alone
// ---------------------------------------------------------------------------
await test("db: settings are read every time and never widen by accident", async () => {
  const db = D.supabaseDb(createClient(URL_, SERVICE, { auth: { persistSession: false } }));
  assert.deepEqual(await db.getSettings(), { writes_enabled: true, allowed_customer_ids: [367] });
  w.db.quote_settings[0].writes_enabled = false;
  assert.equal((await db.getSettings()).writes_enabled, false);
  assert.equal(w.rest.length, 2);
  w.db.quote_settings[0].allowed_customer_ids = null;
  assert.equal((await db.getSettings()).allowed_customer_ids, null);
  w.db.quote_settings[0].allowed_customer_ids = "{367}";
  assert.equal(await db.getSettings(), null);
  const noColumn = D.supabaseDb({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { writes_enabled: true }, error: null }) }) }) }) });
  assert.equal(await noColumn.getSettings(), null, "a missing list is not 'everyone'");
});

await test("db: only true is a yes, errors throw, agent falls back to 0", async () => {
  const db = D.supabaseDb(createClient(URL_, SERVICE, { auth: { persistSession: false } }));
  for (const answer of [false, null, "true", 1]) {
    w.rpc = { quotes_engine_update: () => answer, quotes_finish_correction: () => answer };
    assert.equal(await db.engineUpdate(ID, ID, { claim_token: null }, "x", {}), false);
    assert.equal(await db.finishCorrection({ id: ID, token: ID, newDetails: {}, newHash: "h", sourceDetails: null, sourceHash: null, expected: null, note: null }), false);
    await assert.rejects(db.markAudited(ID, iso()), D.DbError);
  }
  assert.deepEqual(called("quotes_engine_update")[0].args.p_patch, { claim_token: null }, "null means release, so it must be sent");
  assert.equal(await db.customerAgentId(367), 12);
  assert.equal(await db.customerAgentId(5), 0);
  w.db.customers[0].agent_id = null;
  assert.equal(await db.customerAgentId(367), 0);
  w.db.quotes = [{ number: 7741, replaced_by: 7750 }, { number: 7750, replaced_by: null }];
  assert.deepEqual([await db.replacedBy(7741), await db.replacedBy(7750), await db.replacedBy(1)], [7750, null, null]);
  w.rpc = { quotes_made_by: () => ({ id: ID, source_number: 7741, status: "created" }) };
  assert.equal((await db.madeBy(7750, "KT-A")).source_number, 7741);
  const before = w.rpcs.length;
  await db.upsertList([]);
  assert.equal(w.rpcs.length, before);
  for (const [down, run] of [["quotes_claim", () => db.claim(ID, ID, "send")], ["quotes_made_by", () => db.madeBy(1, "")], ["quotes", () => db.replacedBy(1)], ["quote_corrections", () => db.getCorrection(ID)], ["quotes_due", () => db.due()],
    ["quotes_store_details", () => db.storeDetails(1, {}, "h")], ["quote_settings", () => db.getSettings()], ["customers", () => db.customerAgentId(1)]]) {
    w.down = down;
    await assert.rejects(run(), D.DbError, down);
  }
});

assert.equal(problems.length, 0);
await Promise.allSettled(background);
console.log(`quotesEdge: ${passed} tests passed`);
process.exit(0); // supabase-js keeps timers alive
