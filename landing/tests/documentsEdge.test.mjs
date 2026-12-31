// Tests for supabase/functions/documents/index.ts on a day without Rivhit: a document is opened from our copy, a new one is kept, nothing is
// asked twice, and it goes out once when Rivhit is back. Plain node, no network: the real index.ts with the real supabase-js; only fetch and
// Deno are fake. The engine itself is tested in documents.test.mjs and quotesEngine.test.mjs.
import { strict as assert } from "node:assert";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../node_modules/typescript/lib/typescript.js";

const supabase = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "supabase");
const tmp = mkdtempSync(join(tmpdir(), "documents-edge-"));
const supabaseJs = pathToFileURL(createRequire(import.meta.url).resolve("@supabase/supabase-js")).href;
for (const f of ["quotes/engine", "quotes/rivhit", "quotes/access", "quotes/db", "documents/engine", "documents/db", "documents/index"]) {
  mkdirSync(join(tmp, dirname(f)), { recursive: true });
  const js = ts.transpileModule(readFileSync(join(supabase, "functions", `${f}.ts`), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  writeFileSync(join(tmp, `${f}.mjs`), js.replace(/(from ['"]\.[^'"]+)\.ts(['"])/g, "$1.mjs$2").replace("jsr:@supabase/supabase-js@2", supabaseJs));
}
const sql = ["2026-12-documents.sql", "2026-12-rivhit-down.sql"].map((f) => readFileSync(join(supabase, f), "utf8")).join("\n");
/** A function has these parameters in the SQL files, or this fails. */
const params = (fn) => { const m = sql.match(new RegExp(`function public\\.${fn}\\(([^)]*)\\)`)); assert.ok(m, `no function ${fn}`); return m[1].split(",").map((a) => a.trim().split(/\s+/)[0]).filter(Boolean); };

const URL_ = "http://supabase.test", TOKEN = "RIVHIT-TOKEN-SECRET", CRON = "c".repeat(64), MANAGER = "aaaaaaaa-0000-4000-8000-000000000001", ID = "bbbbbbbb-0000-4000-8000-000000000001";
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const line = (n, item_id, quantity, price) => ({ line: n, item_id, catalog_number: `C${item_id}`, description: `פריט ${item_id}`, quantity, bruto_price_nis: price, price_nis: price, total_line: quantity * price, storage_id: 1 });
const paper = (type, number, items, x = {}) => ({ items, document_number: `0${type}/${String(number).padStart(6, "0")}`, customer_id: 367, customer_name: "לקוח סודי", customer_id_number: "999999999", customer_city: "חיפה", agent_id: 12, sort_code: 100, comments: "", order: "",
  price_include_vat: true, currency_id: 1, discount_amount: 0, discount_percent: 0, project_id: 0, document_date: "31/12/2026", document_total: items.reduce((s, i) => s + i.total_line, 0), is_cancelled: false, is_closed: false, ...x });

/** How Rivhit was down on 26-30.12: a page of the gateway, an answer about itself, nothing at all. */
const SILENCE = { gateway: () => new Response("<html>504</html>", { status: 504 }), sick: () => reply(200, { error_code: 500, client_message: "שגיאת התחברות", data: null }), nothing: () => { throw new TypeError("fetch failed"); } };
let w;
function world() {
  w = { down: null, docs: new Map([["1/4000", paper(1, 4000, [line(1, 501, 10, 12)])]]), rows: new Map(), copies: new Map(), quotes: new Map(), asked: [], logs: [], next: 5000 };
}
const live = (r) => ["approved", "sending", "unknown", "created"].includes(r.status);
const asRow = (r) => ({ ...r, doc_kind: r.kind, kind: r.kind === "fix" ? "correction" : "new" });
const rpcs = {
  _get_inventory_cron_secret: () => CRON, _get_rivhit_token: () => TOKEN, documents_can: ({ p_uid }) => p_uid === MANAGER,
  rivhit_copy_keep: ({ p_type, p_number, p_details }) => { w.copies.set(`${p_type}/${p_number}`, { doc_type: p_type, doc_number: p_number, details: p_details, at: "2026-12-31T08:00:00Z" }); return null; },
  documents_add: ({ p }) => {
    const r = { id: p.id, kind: p.kind, customer_id: p.customer_id, customer_name: "לקוח סודי", source_number: p.source_number, lines: p.lines, comments: p.comments, total_nis: p.total_nis, base_snapshot: p.base_snapshot, base_hash: p.base_hash, status: "approved", request_ref: null,
      order_marker: null, new_payload: null, expected: null, new_started_at: null, new_number: null, cancel_ref: null, cancel_started_at: null, cancel_number: null, link: null, claim_token: null, attempts: 0, last_error: null, created_at: new Date().toISOString(), version: 1 };
    w.rows.set(p.id, r);
    return asRow(r);
  },
  documents_claim: ({ p_id, p_token }) => { const r = w.rows.get(p_id); if (!r || r.claim_token || !live(r)) return null; Object.assign(r, { claim_token: p_token, status: "sending" }); return asRow(r); },
  documents_engine_update: ({ p_id, p_token, p_patch }) => { const r = w.rows.get(p_id); if (!p_token || r.claim_token !== p_token) return false; Object.assign(r, p_patch); return true; },
  documents_finish: ({ p_id, p_token }) => { const r = w.rows.get(p_id); if (r.claim_token !== p_token) return false; Object.assign(r, { status: "done", claim_token: null }); return true; },
  documents_due: () => [...w.rows.values()].filter(live).map((r) => ({ id: r.id, kind: r.kind })),
};
const tables = {
  document_settings: () => [{ writes_enabled: true, allowed_customer_ids: null }], customers: () => [{ agent_id: 12 }],
  documents: (q) => [...w.rows.values()].filter((r) => (!q.has("id") || q.get("id") === `eq.${r.id}`) && (!q.has("new_number") || q.get("new_number") === `eq.${r.new_number}`)),
  rivhit_copies: (q) => [...w.copies.values()].filter((c) => q.get("doc_type") === `eq.${c.doc_type}` && q.get("doc_number") === `eq.${c.doc_number}`),
  quotes: (q) => [...w.quotes].filter(([n]) => q.get("number") === `eq.${n}`).map(([, x]) => x),
};
function rivhit(method, b) {
  assert.equal(b.api_token, TOKEN);
  w.asked.push(b.check_only ? "check" : method);
  if (w.down) return SILENCE[w.down]();
  const ok = (data) => reply(200, { error_code: 0, client_message: "", data }), at = `${b.document_type}/${b.document_number}`;
  if (method === "Document.Details") return w.docs.has(at) ? ok(w.docs.get(at)) : reply(200, { error_code: -30, client_message: "המסמך לא קיים", data: null });
  if (method === "Document.List") return ok({ document_list: [...w.docs].filter(([k]) => k.startsWith(`${b.from_document_type}/`)).map(([k, d]) => ({ document_type: b.from_document_type, document_number: Number(k.split("/")[1]), order: d.order, comments: d.comments, customer_id: 367, amount: d.document_total, is_cancelled: d.is_cancelled, is_closed: d.is_closed })) });
  if (method === "Document.New") {
    if (b.check_only) return ok({});
    const n = w.next++;
    w.docs.set(`${b.document_type}/${n}`, paper(b.document_type, n, b.items.map((i, k) => ({ ...line(k + 1, i.item_id, i.quantity, i.price_nis), ...i })), { agent_id: b.agent_id, sort_code: b.sort_code, comments: b.comments, order: b.order }));
    return ok({ document_type: b.document_type, document_number: n, document_link: "https://x.rivhit.co.il/a" });
  }
  if (method === "Document.Cancel") {
    const d = w.docs.get(at), n = w.next++;
    w.docs.set(`3/${n}`, paper(3, n, d.items.map((i) => ({ ...i, price_nis: -i.price_nis, bruto_price_nis: -i.bruto_price_nis, total_line: -i.total_line })), { is_closed: true, comments: `ביטול ${b.document_number}` }));
    Object.assign(d, { is_cancelled: true, is_closed: true });
    return ok({ status: 1, cancel_document_type: 3, cancel_document_number: n });
  }
  throw new Error(method);
}
const problems = [];
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url ?? String(input)), name = url.pathname.split("/").pop(), body = init.body ? JSON.parse(init.body) : {};
  if (url.origin === "https://api.rivhit.co.il") return rivhit(name, body);
  try {
    assert.equal(url.origin, URL_);
    if (name === "user") return new Headers(init.headers).get("authorization") === "Bearer jwt-manager" ? reply(200, { id: MANAGER, aud: "authenticated" }) : reply(200, { id: "aaaaaaaa-0000-4000-8000-000000000002", aud: "authenticated" });
    if (url.pathname.includes("/rpc/")) {
      if (!name.startsWith("_get")) for (const k of Object.keys(body)) assert.ok(params(name).includes(k), `${name} has no ${k}`);
      return reply(200, rpcs[name](body) ?? null);
    }
    return reply(200, tables[name](url.searchParams).map((r) => Object.fromEntries(url.searchParams.get("select").split(",").map((c) => { const [as, col] = c.includes(":") ? c.split(":") : [c, c]; return [as, r[col] ?? null]; }))));
  } catch (e) { problems.push(e); throw e; }
};
const realTimeout = globalThis.setTimeout, realLog = console.log;
globalThis.setTimeout = (f, ms, ...a) => realTimeout(f, ms <= 5000 ? 0 : ms, ...a);
let handler;
globalThis.Deno = { env: { get: (k) => ({ SUPABASE_URL: URL_, SUPABASE_SERVICE_ROLE_KEY: "service" })[k] }, serve: (h) => { handler = h; } };
await import(pathToFileURL(join(tmp, "documents/index.mjs")).href);
async function call(body, headers = { Authorization: "Bearer jwt-manager" }) {
  console.log = (s) => w.logs.push(String(s));
  try {
    const r = await handler(new Request("http://x/documents", { method: "POST", headers, body: JSON.stringify(body) }));
    const text = await r.text();
    if (problems.length) throw problems.splice(0)[0];
    for (const secret of [TOKEN, CRON, "999999999"]) assert.ok(!text.includes(secret) && !w.logs.join().includes(secret), "a secret came out");
    assert.ok(!w.logs.join().includes("לקוח סודי"), "a name in the log");
    return { status: r.status, body: JSON.parse(text) };
  } finally { console.log = realLog; }
}
const cron = () => call({ action: "run_due" }, { "x-inventory-cron": CRON });
let passed = 0;
const test = async (name, f) => { world(); try { await f(); passed++; } catch (e) { console.error(`FAILED: ${name}`); throw e; } };

await test("open: live, and the copy is kept; silent: the copy; silent and no copy: said so", async () => {
  const first = await call({ action: "open", type: 1, number: 4000 });
  assert.deepEqual([first.status, first.body.stale, first.body.total, first.body.lines.length, w.copies.has("1/4000")], [200, null, 120, 1, true]);
  for (const how of Object.keys(SILENCE)) {
    w.down = how;
    const r = await call({ action: "open", type: 1, number: 4000 });
    assert.deepEqual([r.status, r.body.stale, r.body.hash, r.body.lines], [200, "2026-12-31T08:00:00Z", first.body.hash, first.body.lines], how);
    assert.deepEqual([(await call({ action: "open", type: 1, number: 4001 })).status, (await call({ action: "copy", type: 1, number: 4000 })).body.error], [502, "DOCUMENT_RIVHIT_ERROR"], how);
  }
  w.quotes.set(7741, { number: 7741, details: paper(6, 7741, [line(1, 501, 2, 10)]), details_at: "2026-12-30T08:00:00Z" });
  assert.deepEqual([(await call({ action: "open", type: 6, number: 7741 })).body.stale], ["2026-12-30T08:00:00Z"], "a quote has its copy in quotes");
  w.down = null;
  assert.equal((await call({ action: "open", type: 1, number: 9 })).status, 404, "Rivhit answers, and has no such document");
  assert.equal((await call({ action: "open", type: 1, number: 4000 }, { Authorization: "Bearer jwt-worker" })).status, 403);
});
for (const how of Object.keys(SILENCE)) await test(`an invoice on such a day (${how}): kept, and out once when Rivhit is back`, async () => {
  w.down = how;
  const ask = { action: "issue", id: ID, kind: "invoice", customer_id: 367, lines: [{ item_id: 501, catalog_number: "C501", description: "פריט 501", quantity: 10, price_nis: 12, bruto_price_nis: 12 }], comments: "", total: 120 };
  const r = await call(ask);
  assert.deepEqual([r.status, r.body.status, r.body.new_number, r.body.total], [200, "approved", null, 120]);
  assert.equal((await call(ask)).body.status, "approved", "pressed again: the same one");
  assert.equal(w.rows.size, 1);
  const attempts = w.rows.get(ID).attempts;
  for (let i = 0; i < 30; i++) { w.asked.length = 0; assert.deepEqual((await cron()).body, { done: 0, left: 1 }); assert.deepEqual(w.asked, ["Document.List"], "one question a round"); }
  assert.deepEqual([w.rows.get(ID).status, w.rows.get(ID).attempts], ["approved", attempts], "an hour of silence costs it nothing");
  w.down = null;
  assert.deepEqual((await cron()).body, { done: 1, left: 0 });
  assert.deepEqual([w.rows.get(ID).status, w.rows.get(ID).new_number, [...w.docs.keys()].filter((k) => k.startsWith("1/")).length], ["done", 5000, 2]);
  assert.deepEqual((await cron()).body, { done: 0, left: 0 });
});
await test("an invoice is cancelled from the copy: only after Rivhit was asked again, and not when it changed there meanwhile", async () => {
  for (const changed of [false, true]) {
    world();
    const { hash } = (await call({ action: "open", type: 1, number: 4000 })).body;
    w.down = "gateway";
    const r = await call({ action: "issue", id: ID, kind: "cancel", customer_id: 367, source_number: 4000, base_hash: hash });
    assert.deepEqual([r.status, r.body.status, w.asked.includes("Document.Cancel")], [200, "approved", false]);
    w.down = null;
    if (changed) w.docs.get("1/4000").is_closed = true; // it was paid
    await cron();
    assert.deepEqual([w.rows.get(ID).status === "done", w.asked.filter((m) => m === "Document.Cancel").length], changed ? [false, 0] : [true, 1]);
  }
});
console.log(`documentsEdge: ${passed} tests passed`);
