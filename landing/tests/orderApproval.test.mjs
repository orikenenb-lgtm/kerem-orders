// supabase/functions/rivhit-push/index.ts: an order that waits for a manager does not go to Rivhit, whoever asks, and the owner
// hears of it once. The real function with the real supabase-js client; only fetch and Deno are fake. What the database refuses by
// itself is in supabase/tests/customer-link.test.sql.
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../node_modules/typescript/lib/typescript.js";

const here = dirname(fileURLToPath(import.meta.url)), functions = join(here, "..", "..", "supabase", "functions"), tmp = mkdtempSync(join(tmpdir(), "approval-"));
const supabaseJs = pathToFileURL(createRequire(import.meta.url).resolve("@supabase/supabase-js")).href;
for (const file of ["quotes/engine", "quotes/rivhit", "rivhit-push/engine", "rivhit-push/card", "rivhit-push/lib", "rivhit-push/index"]) {
  mkdirSync(join(tmp, dirname(file)), { recursive: true });
  const js = ts.transpileModule(readFileSync(join(functions, `${file}.ts`), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  writeFileSync(join(tmp, `${file}.mjs`), js.replace(/(from ['"][^'"]+)\.ts(['"])/g, "$1.mjs$2").replace("jsr:@supabase/supabase-js@2", supabaseJs));
}
const ORDER = "11111111-0000-4000-8000-000000000001";
const CRON = "c".repeat(40);
let handler, o, calls, mails, mailStatus, claims, toTell, token, queue;
globalThis.Deno = { env: { get: (k) => ({ SUPABASE_URL: "http://supabase.test", SUPABASE_SERVICE_ROLE_KEY: "service" })[k] }, serve: (f) => { handler = f; } };
/** A minute from now, as the database writes it. */
const LATER = new Date(Date.now() + 60_000).toISOString(), PAST = new Date(Date.now() - 1000).toISOString();
const print = console.log;
console.log = () => {};
const world = (more = {}) => {
  o = { id: ORDER, user_id: "customer", rivhit_doc_id: null, push_state: "waiting", push_attempts: 0, push_next_at: LATER, status: "new", approval: "waiting", push_told_at: null, customer_name: "חנות", total: 90, order_items: [{ name: "כדור", quantity: 10, price: 9 }], ...more };
  calls = []; mails = []; claims = []; mailStatus = 200; toTell = [ORDER]; token = "token"; queue = 200;
};
const answer = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input)), method = init.method ?? "GET", name = url.pathname.split("/").pop(), body = init.body ? JSON.parse(init.body) : null;
  calls.push(`${method} ${name}`);
  if (url.host === "formsubmit.co") { mails.push(body.הודעה); if (mailStatus === "down") throw new TypeError("connection refused"); return answer(mailStatus, {}); }
  assert.equal(url.host, "supabase.test", "Rivhit is not asked");
  if (name === "user") return answer(200, { id: new Headers(init.headers).get("authorization").replace("Bearer ", "") });
  const one = (row) => answer(200, new Headers(init.headers).get("accept")?.includes("object") ? row : row ? [row] : []);
  if (name === "profiles") return one({ role: url.searchParams.get("id") === "eq.boss" ? "manager" : "customer" });
  if (name === "order_push_settings") return one({ notify_email: "office@t.invalid" });
  if (name === "orders" && method === "GET") { const due = url.searchParams.get("push_next_at"); return due && Date.parse(o.push_next_at) > Date.parse(due.slice(4)) ? answer(200, []) : one(o); }
  if (name === "orders") {
    // As the database: only a row that fits every condition is written.
    const fits = [...url.searchParams].every(([k, v]) => k === "select" || k === "id" || (v === "is.null" ? o[k] === null : `eq.${o[k]}` === v));
    if (fits) Object.assign(o, body);
    return answer(200, fits ? [o] : []);
  }
  if (name === "_get_rivhit_token") return answer(200, token);
  if (name === "orders_push_claim") { claims.push({ person: body.p_person, next_at: o.push_next_at }); return answer(200, null); }
  if (name === "_get_inventory_cron_secret") return answer(200, CRON);
  if (name === "orders_push_due") return queue === 200 ? answer(200, []) : answer(queue, { code: "XX000", message: "x" });
  if (name === "orders_to_tell") return toTell ? answer(200, toTell) : answer(404, { code: "PGRST202", message: "no such function" });
  throw new Error(`${method} ${url}`);
};
await import(pathToFileURL(join(tmp, "rivhit-push/index.mjs")).href);
async function push(who) {
  const r = await handler(new Request("http://f/x", { method: "POST", body: JSON.stringify({ action: "push_order", order_id: ORDER }), headers: { authorization: `Bearer ${who}` } }));
  return { http: r.status, ...(await r.json()) };
}
async function job() {
  const r = await handler(new Request("http://f/x", { method: "POST", body: JSON.stringify({ action: "run_due" }), headers: { "x-inventory-cron": CRON } }));
  return r.status;
}
const WAITS = { http: 200, ok: true, waiting: true, state: "approval" };

world();
assert.deepEqual(await push("customer"), WAITS);
assert.equal(mails.length, 1);
assert.match(mails[0], /חנות[^]*כדור × 10[^]*מחכה לאישור שלכם/);
assert.deepEqual(await push("customer"), WAITS);
assert.deepEqual(await push("boss"), WAITS);
assert.equal(mails.length, 1, "told once");
assert.ok(!calls.includes("POST orders_push_claim"));
assert.equal((await push("somebody")).http, 403);

world({ order_items: [] });
await push("customer");
assert.deepEqual([mails.length, o.push_told_at], [0, null], "without its lines it is no order yet");
world(); mailStatus = 422;
await push("customer");
assert.equal(o.push_told_at, null, "the mail did not leave: the next time again");
world({ approval: "declined" });
assert.deepEqual(await push("boss"), WAITS);
assert.equal(mails.length, 0);
for (const approval of [null, "approved"]) {
  world({ approval });
  assert.equal((await push("boss")).state, "busy");
  assert.ok(calls.includes("POST orders_push_claim"), `${approval}: goes the way of every order`);
}

// The page was closed before it said anything: the job tells the owner, once, also while there is no way to Rivhit.
world({ push_next_at: PAST }); token = null;
assert.equal(await job(), 500);
assert.equal(mails.length, 1);
assert.match(mails[0], /מחכה לאישור שלכם/);
token = "token";
assert.equal(await job(), 200);
assert.deepEqual(await push("customer"), WAITS);
assert.equal(mails.length, 1, "told once, whoever asks");
world({ approval: "approved" });
await job();
assert.equal(mails.length, 0, "answered in this second");
// The mail did not leave: not every two minutes from now on.
const minutes = () => Math.round((Date.parse(o.push_next_at) - Date.now()) / 60_000);
world({ push_next_at: PAST }); mailStatus = 422;
await job();
assert.deepEqual([o.push_told_at, o.push_attempts, minutes()], [null, 0, 15]);
await job();
assert.equal(mails.length, 1, "another run of the job in that time finds nothing");
// Nobody knows whether it left: again, later each time, and not for ever.
for (const status of ["down", 500, 503]) {
  world(); mailStatus = status;
  await push("customer");
  await push("customer");
  const waits = [minutes()];
  while (!o.push_told_at && waits.length < 20) { o.push_next_at = PAST; await job(); if (!o.push_told_at) waits.push(minutes()); }
  assert.deepEqual([mails.length, waits], [6, [15, 30, 45, 60, 75]], String(status));
}
// It comes back after the first try: told, and that is all.
world(); mailStatus = 503;
await push("customer");
assert.equal(o.push_told_at, null);
mailStatus = 200; o.push_next_at = PAST;
await job();
await job();
assert.ok(o.push_told_at);
assert.equal(mails.length, 2);
// The orders for Rivhit cannot be asked for: the answer waits for the mail all the same.
world({ push_next_at: PAST }); queue = 500;
assert.equal(await job(), 500);
assert.deepEqual([mails.length, !!o.push_told_at], [1, true]);
// The orders for Rivhit do not depend on it.
world(); toTell = null;
assert.equal(await job(), 200);
assert.ok(calls.includes("POST orders_push_due"));

// Only a manager asks "as a person", which also sends what was cancelled or refused. An agent's new order is due at once.
world({ approval: null });
await push("boss");
assert.deepEqual(claims, [{ person: true, next_at: LATER }]);
world({ approval: null });
await push("customer");
assert.equal(claims[0].person, false);
assert.ok(Date.parse(claims[0].next_at) < Date.now(), "not a minute later");
for (const more of [{ push_attempts: 2 }, { push_state: "refused" }]) {
  world({ approval: null, ...more });
  await push("customer");
  assert.deepEqual(claims, [{ person: false, next_at: LATER }], JSON.stringify(more));
}
print("orderApproval: passed");
