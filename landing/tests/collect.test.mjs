// Tests for supabase/functions/collect-sync: what customers owe and bought, read from a fake Rivhit SERVER with faults.
// The real index.ts runs with the real supabase-js client; only fetch and Deno are fake. The fake database keeps what it is
// told and checks every function and parameter against the SQL file; its rules (HELD, SHRANK) are in supabase/tests/collect.test.sql.
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../node_modules/typescript/lib/typescript.js";

const here = dirname(fileURLToPath(import.meta.url));
const functions = join(here, "..", "..", "supabase", "functions");
const tmp = mkdtempSync(join(tmpdir(), "collect-"));
const supabaseJs = pathToFileURL(createRequire(import.meta.url).resolve("@supabase/supabase-js")).href;
for (const file of ["quotes/engine", "quotes/rivhit", "collect-sync/engine", "collect-sync/reader", "collect-sync/quotes", "collect-sync/index"]) {
  mkdirSync(join(tmp, dirname(file)), { recursive: true });
  const js = ts.transpileModule(readFileSync(join(functions, `${file}.ts`), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  writeFileSync(join(tmp, `${file}.mjs`), js.replace(/(from ['"][^'"]+)\.ts(['"])/g, "$1.mjs$2").replace("jsr:@supabase/supabase-js@2", supabaseJs));
}
const load = (n) => import(pathToFileURL(join(tmp, `${n}.mjs`)).href);
const E = await load("collect-sync/engine");
const R = await load("collect-sync/reader");

// What the SQL file really offers to the function.
const sql = ["2026-12-collect.sql", "2026-12-mirror.sql", "2026-12-rivhit-down.sql"].map((f) => readFileSync(join(functions, "..", f), "utf8")).join("\n").replace(/--.*$/gm, "");
const signature = new Map([...sql.matchAll(/create or replace function public\.((?:collect|rivhit_cop)\w+)\(([^)]*)\)/g)].map(([, name, args]) => [name, args.split(",").map((a) => a.trim().split(/\s+/)[0]).filter(Boolean)]));
const granted = new Set([...sql.slice(sql.indexOf("grant execute")).matchAll(/grant execute on function([^;]*?)to service_role;/g)].flatMap((m) => [...m[1].matchAll(/public\.(\w+)\(/g)].slice(0).map((x) => x[1])));
assert.ok(signature.size > 15 && granted.size > 10, "the SQL file could not be read");

const TOKEN = "RIVHIT-TOKEN-SECRET", CRON = "c".repeat(64), SERVICE = "service-key", SECRET_NAME = "שם סודי";
const people = { "jwt-manager": ["u1", "manager"], "jwt-customer": ["u2", "customer"] };
let handler, w;
globalThis.Deno = { env: { get: (k) => ({ SUPABASE_URL: "http://supabase.test", SUPABASE_SERVICE_ROLE_KEY: SERVICE })[k] }, serve: (f) => { handler = f; } };

const open = (n, more = {}) => ({ balance: 60, currency_id: 1, customer_id: 900, customer_name: SECRET_NAME, document_number: n, document_type: 1, due_date: "04/08/2025", issue_date: "04/07/2025", order: "", paid_amount: 40, reference: "", total_amount: 100, total_amount_mtc: 0, ...more });
const doc = (n, date, more = {}) => ({ document_type: 1, document_number: n, document_date: date, amount: 118, customer_id: 900, customer_name: SECRET_NAME, is_cancelled: false, is_closed: false, ...more });
const items = [{ line: 1, item_id: 7, catalog_number: "S7", description: "כדור", quantity: 10, price_nis: 9, total_line: 90 }, { line: 2, item_id: 8, catalog_number: "S8", description: "בובה", quantity: 1, price_nis: 10, total_line: 10 }];

function world(more = {}) {
  w = {
    enabled: true, stored: { docs: new Map(), receipts: new Map(), lines: new Map() }, fails: [], calls: [], bodies: [], logs: [], probes: [], lease: null, due: {}, months: ["2026-02-01", "2026-01-01"], known: [], fault: () => null,
    rivhit: {
      "Document.TypeList": () => ({ document_type_list: [{ document_type: 1, document_name: "חשבונית מס", is_accounting: true }, { document_type: 3, document_name: "חשבונית זיכוי", is_accounting: true }, { document_type: 6, document_name: "הצעת מחיר", is_accounting: false }] }),
      "Customer.OpenDocuments": () => ({ open_documents: [open(1), open(2, { due_date: "04/08/2025 00:00:00" })] }),
      "Customer.List": () => ({ customer_list: [{ customer_id: 900, last_name: SECRET_NAME, customer_type: 1, balance: 120 }, { customer_id: 950, customer_type: 20, balance: 5 }] }),
      "Document.List": (b) => ({ document_list: b.from_date === "01/02/2026" ? [doc(11, "03/02/2026"), doc(12, "28/02/2026"), doc(13, "03/02/2026", { document_type: 2 })].slice(0, 2) : [doc(9, "31/01/2026")] }),
      "Document.Details": () => ({ items, document_total: 118 }),
      "Receipt.List": (b) => ({ receipt_list: b.from_date === "01/02/2026" ? [{ receipt_type: 1, receipt_number: 5, receipt_date: "05/02/2026", amount: 40, customer_id: 900, customer_name: SECRET_NAME, is_cancelled: false }] : [] }),
      "Accounting.PnLReport": () => ({ pnl_report: [{ account_id: 4, account_name: "מכירות", balance: 10.5, pnl_code: 1, pnl_name: "הכנסות" }] }),
    }, ...more,
  };
}
const answer = (status, body) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const db = {
  _get_inventory_cron_secret: () => CRON,
  _get_rivhit_token: () => w.token ?? TOKEN,
  collect_work: () => ({ enabled: w.enabled, types: !w.known.length, debts: true, balances: true, pnl: true, year: 2026, docs: w.months, receipts: w.months, lines: 0, quotes: w.quotes?.length ?? 0, known: w.known, ...w.due }),
  collect_begin: ({ p_token }) => (w.lease ? false : ((w.lease = p_token), true)),
  collect_end: ({ p_token }) => { if (w.lease === p_token) w.lease = null; return null; },
  collect_fail: ({ p_part, p_code }) => { w.fails.push(`${p_part} ${p_code}`); return null; },
  collect_store_types: ({ p_rows }) => { w.known = p_rows.map((r) => ({ type: r.type, role: !r.accounting ? "other" : r.name.includes("זיכוי") ? "credit" : "sale" })); return "ok"; },
  collect_store_open: ({ p_rows, p_accept }) => { w.accept = p_accept; w.stored.open = p_rows; return w.openSays ?? "ok"; },
  collect_store_balances: ({ p_rows }) => { w.stored.balances = p_rows; return "ok"; },
  collect_store_docs: ({ p_month, p_rows }) => { for (const r of p_rows) w.stored.docs.set(r.number, r); w.months = w.months.filter((m) => m !== p_month); return "ok"; },
  collect_store_receipts: ({ p_rows }) => { for (const r of p_rows) w.stored.receipts.set(r.number, r); return "ok"; },
  collect_docs_wait: ({ p_limit }) => [...w.stored.docs.values()].filter((d) => !w.stored.lines.has(d.number)).slice(0, p_limit).map((d) => ({ doc_type: d.type, doc_number: d.number, amount: d.amount })),
  collect_store_lines: ({ p_number, p_rows, p_error }) => { w.stored.lines.set(p_number, p_error ?? p_rows); return p_error ? "failed" : "ok"; },
  collect_store_pnl: ({ p_year, p_rows }) => { (w.stored.pnl ??= {})[p_year] = p_rows; return "ok"; },
  collect_quotes_wait: ({ p_limit }) => (w.quotes ?? []).filter((n) => !w.copied?.has(n) && !w.badQuotes?.has(n)).slice(0, p_limit),
  collect_quote_failed: ({ p_number, p_error }) => { (w.badQuotes ??= new Map()).set(p_number, p_error); return null; },
  quotes_store_details: ({ p_number, p_details, p_hash }) => { assert.ok(p_hash); (w.copied ??= new Map()).set(p_number, p_details); return { dropped_marks: [] }; },
  rivhit_copies_wait: ({ p_limit }) => (w.old ?? []).filter((n) => !w.copies?.has(n)).slice(0, p_limit).map((n) => ({ doc_type: 1, doc_number: n })),
  rivhit_copy_keep: ({ p_number, p_details, p_error }) => { (w.copies ??= new Map()).set(p_number, p_error ?? p_details); return null; },
  collect_save_probe: (p) => { w.probes.push(p); return null; },
};
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url), path = url.pathname;
  const headers = new Headers(init.headers), body = init.body ? JSON.parse(init.body) : {};
  if (url.host === "api.rivhit.co.il") {
    const method = path.split("/").pop(), { api_token, ...b } = body;
    w.calls.push(method); w.bodies.push(b);
    assert.ok(R.READS.includes(method), `${method} is not a reading`);
    assert.equal(api_token, TOKEN);
    const bad = w.fault(method, b, w.calls.length);
    if (bad instanceof Error) throw bad;
    return bad ?? answer(200, { error_code: 0, client_message: "", data: w.rivhit[method](b) });
  }
  if (path === "/auth/v1/user") { const p = people[headers.get("authorization").replace("Bearer ", "")]; return p ? answer(200, { id: p[0] }) : answer(401, { message: "no" }); }
  assert.equal(headers.get("apikey"), SERVICE);
  if (path === "/rest/v1/profiles") { const role = Object.values(people).find((p) => `eq.${p[0]}` === url.searchParams.get("id"))?.[1]; return answer(200, role ? { role } : null); }
  const fn = path.replace("/rest/v1/rpc/", "");
  if (/^(collect|rivhit_cop)/.test(fn)) {
    assert.ok(granted.has(fn), `${fn} is not granted to the server`);
    for (const k of Object.keys(body)) assert.ok(signature.get(fn).includes(k), `${fn} has no ${k}`);
  }
  if (w.dbBreaks === fn) return answer(500, { code: "XX000", message: `broken ${SECRET_NAME}` });
  return answer(200, JSON.stringify(db[fn](body) ?? null));
};
const realLog = console.log;
await load("collect-sync/index");
async function call(mode, who = { "x-inventory-cron": CRON }) {
  console.log = (x) => w.logs.push(String(x));
  // One call a second, without the waiting: the clock of the timers is ours here.
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (f, ms, ...a) => real(f, ms === 40_000 ? ms : 0, ...a);
  try {
    const r = await handler(new Request("http://x/collect-sync", { method: "POST", headers: who, body: JSON.stringify({ mode }) }));
    return { status: r.status, body: await r.json() };
  } finally { globalThis.setTimeout = real; console.log = realLog; }
}
const manager = { authorization: "Bearer jwt-manager" };
let passed = 0;
async function test(name, more, f) {
  world(more);
  try { await f(); } catch (e) { console.error(`✗ ${name}`); throw e; }
  // Whatever happened: no name, no token in a log or a note.
  for (const s of [...w.logs, ...w.fails, JSON.stringify(w.probes)]) assert.ok(!s.includes(SECRET_NAME) && !s.includes(TOKEN), "a secret came out");
  assert.equal(w.lease, null, "the run is over and the next one may begin");
  passed++;
}
const down = () => answer(504, "<html>504 Gateway Time-out</html>");

await test("who may", {}, async () => {
  assert.equal((await call("refresh", {})).status, 401);
  assert.equal((await call("refresh", { authorization: "Bearer jwt-nobody" })).status, 401);
  for (const mode of ["probe", "refresh", "accept", "run"]) assert.equal((await call(mode, { authorization: "Bearer jwt-customer" })).status, 403, mode);
  assert.equal((await call("run", manager)).status, 403);
  assert.equal((await call("else", manager)).status, 403);
  assert.equal((await call("run", { "x-inventory-cron": "d".repeat(64) })).status, 403);
  assert.equal((await call("accept", { "x-inventory-cron": CRON })).status, 403);
  assert.deepEqual(w.calls, []);
});
await test("off until it is turned on", { enabled: false }, async () => {
  assert.equal((await call("run")).body.outcome, "off");
  assert.equal((await call("refresh", manager)).body.outcome, "off");
  assert.deepEqual(w.calls, []);
});
await test("a whole run", {}, async () => {
  const { body } = await call("run");
  assert.deepEqual(body.failed, {});
  assert.equal(body.outcome, "ok");
  assert.deepEqual(w.stored.open[0], { type: 1, number: 1, receipt: false, customer: 900, name: SECRET_NAME, issued: "2025-07-04", due: "2025-08-04", total: 100, paid: 40, balance: 60 });
  assert.equal(w.stored.open[1].due, "2025-08-04");
  assert.deepEqual(w.stored.balances, [{ customer: 900, balance: 120, kind: 1 }, { customer: 950, balance: 5, kind: 20 }]);
  assert.deepEqual([...w.stored.docs.keys()], [11, 12, 9]);
  assert.equal(w.stored.docs.get(12).date, "2026-02-28");
  assert.equal(body.lines, 3);
  // The invoice is 118 and its lines are 100: 18% VAT is on every price.
  assert.deepEqual(w.stored.lines.get(11).map((l) => [l.item, l.price, l.total]), [[7, 10.62, 106.2], [8, 11.8, 11.8]]);
  assert.deepEqual(Object.keys(w.stored.pnl), ["2025", "2026"]);
  assert.deepEqual(w.bodies[w.calls.indexOf("Customer.OpenDocuments")], { accounting_only: true, until_date: "31/12/2028" });
  const list = w.bodies[w.calls.indexOf("Document.List")];
  assert.deepEqual(list, { from_document_type: 1, to_document_type: 3, from_date: "01/02/2026", to_date: "28/02/2026" });
});
await test("Rivhit is down: two questions, nothing stored, everything noted", { known: [{ type: 1, role: "sale" }], fault: down }, async () => {
  const { body } = await call("run");
  assert.equal(body.outcome, "down");
  assert.deepEqual(w.calls, ["Customer.OpenDocuments", "Customer.List"]);
  assert.deepEqual(w.fails, ["debts HTTP:504", "balances HTTP:504"]);
  assert.equal(w.stored.open, undefined);
});
for (const [name, bad, code] of [
  ["cut in the middle", () => answer(200, '{"error_code":0,"data":{"open_documents":[{"balance":1'), "BAD_JSON"],
  ["the line breaks", () => new TypeError(`fetch failed ${TOKEN}`), "NETWORK"],
  ["too many calls", () => answer(429, ""), "RATE_LIMITED"],
  ["it says no", () => answer(200, { error_code: -9, client_message: SECRET_NAME, data: null }), "REFUSED:-9"],
  ["no list in it", () => answer(200, { error_code: 0, data: { something: [] } }), "SHAPE:Customer.OpenDocuments.open_documents"],
  ["null", () => answer(200, { error_code: 0, data: null }), "SHAPE:Customer.OpenDocuments.open_documents"],
  ["a field is gone", () => answer(200, { error_code: 0, data: { open_documents: [open(1), open(2, { paid_amount: undefined })] } }), "SHAPE:Customer.OpenDocuments.paid_amount"],
  ["another date", () => answer(200, { error_code: 0, data: { open_documents: [open(1, { due_date: "2025-08-04" })] } }), "SHAPE:Customer.OpenDocuments.due_date"],
  ["31 February", () => answer(200, { error_code: 0, data: { open_documents: [open(1, { issue_date: "31/02/2025" })] } }), "SHAPE:Customer.OpenDocuments.issue_date"],
  ["the balance is the customer's and not the document's", () => answer(200, { error_code: 0, data: { open_documents: [open(1, { balance: 5000 }), open(2, { balance: 5000 })] } }), "SHAPE:Customer.OpenDocuments.balance<>total-paid"],
]) await test(`debts: ${name}`, { fault: (m) => (m === "Customer.OpenDocuments" ? bad() : null) }, async () => {
  const { body } = await call("run");
  assert.equal(body.failed.debts, code);
  assert.ok(w.fails.includes(`debts ${code}`));
  assert.equal(w.stored.open, undefined, "nothing of it is stored");
  assert.ok(w.stored.docs.size === 3 && w.stored.balances, "the rest is read all the same");
});
await test("nobody owes, said in both ways: the database decides", { openSays: "HELD", fault: (m) => (m === "Customer.OpenDocuments" ? answer(500, { error_code: "-2,", client_message: "לא נמצאו נתונים", data: null }) : null) }, async () => {
  const { body } = await call("refresh", manager);
  assert.deepEqual(w.stored.open, []);
  assert.equal(body.failed.debts, "HELD");
  assert.equal(w.accept, false);
  w.openSays = "ok";
  await call("accept", manager);
  assert.equal(w.accept, true);
});
await test("a person waits for the debts and this month only", {}, async () => {
  await call("refresh", manager);
  assert.deepEqual(w.calls, ["Document.TypeList", "Customer.OpenDocuments", "Customer.List", "Document.List", "Receipt.List"]);
});
await test("another month in the answer: Rivhit did not take our dates", { fault: (m, b) => (m === "Document.List" && b.from_date === "01/01/2026" ? answer(200, { error_code: 0, data: { document_list: [doc(9, "31/01/2026"), doc(10, "01/02/2026")] } }) : null) }, async () => {
  assert.equal((await call("run")).body.failed.docs, "SHAPE:Document.List: another month");
  assert.deepEqual([...w.stored.docs.keys()], [11, 12]);
});
await test("without the types nobody knows what an invoice is", { fault: (m) => (m === "Document.TypeList" ? answer(200, { error_code: 0, data: { document_type_list: [{ document_type: 1, document_name: "x" }] } }) : null) }, async () => {
  assert.equal((await call("run")).body.failed.types, "SHAPE:Document.TypeList.is_accounting");
  assert.deepEqual(w.calls, ["Document.TypeList"]);
});
await test("it breaks among the lines, and the next run goes on there", { fault: (m, b) => (m === "Document.Details" && b.document_number !== 11 ? down() : null) }, async () => {
  assert.equal((await call("run")).body.outcome, "down");
  assert.deepEqual([...w.stored.lines.keys()], [11]);
  assert.ok(w.fails.includes("lines HTTP:504"));
  w.fault = () => null; w.calls.length = 0;
  w.due = { debts: false, balances: false, pnl: false, docs: [], receipts: [] };
  assert.equal((await call("run")).body.lines, 2);
  assert.deepEqual(w.calls, ["Document.Details", "Document.Details"]);
});
await test("a copy of every document, for the day when Rivhit does not answer: the new ones with their lines, the old ones after them", { old: [3, 4], due: { debts: false, balances: false, pnl: false } }, async () => {
  assert.equal((await call("run")).body.outcome, "ok");
  assert.deepEqual([...w.copies.keys()].sort((a, b) => a - b), [3, 4, 9, 11, 12]);
  assert.deepEqual(w.copies.get(11).items, items, "as Rivhit gives it");
  // It falls silent among them: what is there stays, and the rest comes in the next run.
  world({ old: [3, 4], known: [{ type: 1, role: "sale" }], due: { debts: false, balances: false, pnl: false, docs: [], receipts: [] }, fault: (m, b) => (b.document_number === 4 ? down() : null) });
  await call("run");
  assert.deepEqual([...w.copies.keys()], [3]);
});
await test("lines that are not this invoice's", { fault: (m, b) => (m !== "Document.Details" ? null : b.document_number === 11 ? answer(200, { error_code: 0, data: { items, document_total: 500 } }) : b.document_number === 12 ? answer(200, { error_code: 0, data: { items: [items[1]], document_total: 118 } }) : null) }, async () => {
  await call("run");
  assert.equal(w.stored.lines.get(11), "SHAPE:Document.Details.document_total<>amount");
  assert.equal(w.stored.lines.get(12), "SHAPE:Document.Details.total_line<>document_total");
  assert.equal(w.stored.lines.get(9).length, 2);
});
await test("the database breaks: said without its words, and the next run may begin", { dbBreaks: "collect_store_open" }, async () => {
  const r = await call("run");
  assert.deepEqual(r, { status: 500, body: { error: "internal" } });
});
await test("two runs at once", {}, async () => {
  w.lease = "another";
  assert.equal((await call("run")).body.outcome, "busy");
  assert.deepEqual(w.calls, []);
  w.lease = null;
});
await test("no token", { token: "" }, async () => { assert.equal((await call("run")).status, 500); assert.deepEqual(w.calls, []); });
await test("probe: names and types, never a value, and also while the rest is off", { enabled: false }, async () => {
  const { body } = await call("probe", manager);
  assert.deepEqual([...new Set(w.probes.map((p) => p.p_method))], ["Document.TypeList", "Customer.OpenDocuments", "Document.List", "Receipt.List", "Customer.List", "Accounting.PnLReport"].sort((a, b) => w.calls.indexOf(a) - w.calls.indexOf(b)));
  const o = body.answers.find((a) => a.method === "Customer.OpenDocuments");
  assert.equal(o.outcome, "understood");
  assert.deepEqual(o.fields["open_documents[].due_date"], ["text dd/mm/yyyy", "text dd/mm/yyyy + time"]);
  assert.deepEqual(o.fields["open_documents[].balance"], ["integer"]);
  const all = JSON.stringify([body, w.probes]);
  for (const v of [SECRET_NAME, "04/08/2025", "900", "חשבונית", "הכנסות", "10.5"]) assert.ok(!all.includes(v), `${v} is a value`);
  assert.equal(w.stored.open, undefined);
});
await test("probe: a key that is no name is a value", {}, async () => {
  assert.deepEqual(E.fieldsOf({ "050-1234567": { a: 1.5 }, b: [null, true] }), { ".": ["object"], "?": ["object"], "?.a": ["decimal"], b: ["list"], "b[]": ["boolean", "null"] });
});
await test("probe while Rivhit is down: two questions", { fault: down }, async () => {
  const { body } = await call("probe", manager);
  assert.deepEqual(body.answers.map((a) => a.outcome), ["HTTP:504", "HTTP:504"]);
});
const quoteDetails = (n, more = {}) => ({ document_type: "6", document_number: String(n), is_cancelled: false, is_closed: false, customer_id: 900, customer_name: SECRET_NAME, document_total: 100, items, ...more });
const both = { "Document.Details": (b) => (b.document_type === 6 ? quoteDetails(b.document_number) : { items, document_total: 118 }) };
await test("the lines of quotes are copied: the newest first and before the old invoices, one that cannot be read loses its turn", { quotes: Array.from({ length: 45 }, (_, i) => 7800 - i) }, async () => {
  Object.assign(w.rivhit, both);
  w.fault = (m, b) => (b.document_number === 7799 ? answer(200, { error_code: 7, client_message: SECRET_NAME }) : b.document_number === 7798 ? answer(200, { error_code: 0, data: quoteDetails(1) }) : null);
  const { body } = await call("run");
  assert.equal(body.quotes, 43);
  assert.equal(body.lines, 3);
  assert.deepEqual([...w.badQuotes.keys()], [7799, 7798], "a refusal, and an answer about another quote");
  assert.equal(w.copied.get(7800).items.length, 2);
  const kinds = w.bodies.filter((_, i) => w.calls[i] === "Document.Details").map((b) => b.document_type);
  assert.deepEqual([kinds.indexOf(1), kinds.length], [30, 48]);
});
await test("Rivhit goes down among the quotes: none of them is blamed", { quotes: [5, 4, 3] }, async () => {
  Object.assign(w.rivhit, both);
  w.fault = (m, b) => (b.document_type === 6 ? down() : null);
  const { body } = await call("run");
  assert.equal(body.outcome, "down");
  assert.equal(w.badQuotes, undefined);
});
await test("a person who waits does not wait for quotes", { quotes: [5] }, async () => {
  await call("refresh", manager);
  assert.equal(w.copied, undefined);
});
await test("the reader cannot write", {}, async () => {
  const read = R.rivhitReader({ token: TOKEN });
  for (const m of ["Document.New", "Document.Cancel", "Receipt.New", "Customer.Update"]) await assert.rejects(() => read(m), /not a reading/);
  assert.deepEqual(w.calls, []);
});
await test("one call a second, also side by side", {}, async () => {
  let clock = 0; const at = [];
  const read = R.rivhitReader({ token: TOKEN, nowMs: () => clock, sleep: async (ms) => { clock += ms; }, fetchImpl: async () => { at.push(clock); return answer(200, { error_code: 0, data: 1 }); } });
  await read("Customer.List"); await read("Customer.List"); await read("Customer.List");
  assert.deepEqual(at, [0, 1000, 2000]);
});
await test("price of one unit", {}, async () => {
  const one = (total, rows) => E.parseLines({ document_total: total, items: rows.map((r, i) => ({ line: i + 1, item_id: 1, quantity: r[0], price_nis: r[1], total_line: r[2] })) }, total).map((l) => l.price);
  assert.deepEqual(one(100, [[10, 10, 100]]), [10]); // with VAT already
  assert.deepEqual(one(90, [[10, 10, 100]]), [9]); // 10% off the whole document
  assert.deepEqual(one(-50, [[-5, 10, -50]]), [10]); // a return
  assert.deepEqual(one(0, [[0, 0, 0]]), [0]);
});
console.log(`collect: ${passed} tests passed`);
