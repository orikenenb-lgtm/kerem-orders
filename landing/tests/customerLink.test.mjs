// Tests for supabase/functions/customer-link: a personal link becomes a sign-in, and nothing else does.
// The real index.ts runs with the real supabase-js client; only fetch and Deno are fake. The fake database keeps the rules of
// supabase/2026-12-customer-link.sql in short (they are tested in supabase/tests/customer-link.test.sql) and checks every function
// and parameter against that file.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../node_modules/typescript/lib/typescript.js";

const here = dirname(fileURLToPath(import.meta.url)), functions = join(here, "..", "..", "supabase", "functions"), tmp = mkdtempSync(join(tmpdir(), "link-"));
const supabaseJs = pathToFileURL(createRequire(import.meta.url).resolve("@supabase/supabase-js")).href;
for (const file of ["rivhit-express/lib", "customer-link/index"]) {
  mkdirSync(join(tmp, dirname(file)), { recursive: true });
  const js = ts.transpileModule(readFileSync(join(functions, `${file}.ts`), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  writeFileSync(join(tmp, `${file}.mjs`), js.replace(/(from ['"][^'"]+)\.ts(['"])/g, "$1.mjs$2").replace("jsr:@supabase/supabase-js@2", supabaseJs));
}
const sql = readFileSync(join(functions, "..", "2026-12-customer-link.sql"), "utf8").replace(/--.*$/gm, "");
const signature = new Map([...sql.matchAll(/create or replace function public\.(customer_link_\w+)\(([^)]*)\)/g)].map(([, name, args]) => [name, args.split(",").map((a) => a.trim().split(/\s+/)[0]).sort()]));
const server = sql.slice(sql.lastIndexOf("revoke all on function public._session_alive")).match(/grant execute on function([^;]*?)to service_role;/)[1];

const SERVICE = "service-key", NAME = "שם סודי", PHONE = "050-1234567", SECRET = "A".repeat(31) + "1", OTHER = "B".repeat(32);
const CUSTOMER = "11111111-0000-4000-8000-000000000001", MANAGER = "11111111-0000-4000-8000-000000000002", LINK = "11111111-0000-4000-8000-000000000009";
const hash = (s) => createHash("sha256").update(s).digest("hex");
let handler, w;
globalThis.Deno = { env: { get: (k) => ({ SUPABASE_URL: "http://supabase.test", SUPABASE_SERVICE_ROLE_KEY: SERVICE })[k] }, serve: (f) => { handler = f; } };
const logs = [];
console.log = (x) => { logs.push(String(x)); };
globalThis.setTimeout = ((real) => (f, ms) => real(f, Math.min(ms, 1)))(globalThis.setTimeout);

/** One card (904), a link to it, and the accounts that there are. */
function world(more = {}) {
  w = {
    links: [{ id: LINK, card: 904, hash: hash(SECRET), cancelled: false }], active: true, misses: new Map(), making: null, calls: [], fault: () => null,
    users: new Map([[MANAGER, { id: MANAGER, email: "boss@t.invalid" }]]), profiles: new Map([[MANAGER, { id: MANAGER, role: "manager", rivhit_customer_id: 904 }]]), jwts: { "jwt-manager": MANAGER }, ...more,
  };
  logs.length = 0;
}
const withAccount = () => { w.users.set(CUSTOMER, { id: CUSTOMER, email: "shop@t.invalid" }); w.profiles.set(CUSTOMER, { id: CUSTOMER, role: "customer", rivhit_customer_id: 904 }); w.jwts["jwt-customer"] = CUSTOMER; };
const account = () => [...w.profiles.values()].find((p) => p.role === "customer" && p.rivhit_customer_id === 904)?.id ?? null;
const live = (id) => w.links.find((l) => l.id === id && !l.cancelled);
const db = {
  customer_link_find: ({ p_hash, p_who }) => {
    if ((w.misses.get(p_who) ?? 0) >= 20) return { busy: true };
    const l = w.links.find((x) => x.hash === p_hash && !x.cancelled);
    if (!l || !w.active) { w.misses.set(p_who, (w.misses.get(p_who) ?? 0) + 1); return null; }
    return { link: l.id, card: 904, name: NAME, city: "יבנה", phone: PHONE, user: account() };
  },
  customer_link_make: ({ p_link, p_token }) => (!live(p_link) ? "gone" : account() ? "have" : w.making && w.making !== p_token ? "wait" : ((w.making = p_token), "go")),
  customer_link_bind: ({ p_link, p_token, p_user }) => {
    if (!live(p_link) || w.making !== p_token || account()) return false;
    w.profiles.get(p_user).rivhit_customer_id = 904; w.making = null;
    return true;
  },
  customer_link_email: ({ p_link, p_user }) => (live(p_link) && account() === p_user ? w.users.get(p_user).email : null),
  customer_link_ready: ({ p_link, p_user }) => { if (live(p_link) && account() === p_user) return true; w.users.get(p_user).token = null; return false; },
};
const answer = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input)), method = init.method ?? "GET", body = init.body ? JSON.parse(init.body) : null, name = url.pathname.split("/").pop();
  assert.equal(url.host, "supabase.test", "nobody else is asked, and no mail is sent");
  w.calls.push(`${method} ${name}`);
  const fault = w.fault(name, body);
  if (fault) return fault;
  if (url.pathname.startsWith("/rest/v1/rpc/")) {
    assert.deepEqual(Object.keys(body).sort(), signature.get(name), `${name}: the parameters of the SQL file`);
    assert.ok(server.includes(`public.${name}(`), `${name}: the server may`);
    return answer(200, db[name](body));
  }
  if (name === "profiles") {
    if (method === "GET") return answer(200, [...w.profiles.values()].filter((p) => p.rivhit_customer_id === 904).map(({ id }) => ({ id })));
    assert.ok(!("rivhit_customer_id" in body), "the card is given by the database");
    w.profiles.set(body.id, { rivhit_customer_id: null, ...body });
    return answer(201);
  }
  if (name === "user") { const id = w.jwts[new Headers(init.headers).get("authorization")?.replace("Bearer ", "")]; return id ? answer(200, { id }) : answer(403, { code: "session_not_found", message: "x" }); }
  if (name === "generate_link") {
    assert.equal(body.type, "magiclink");
    const u = [...w.users.values()].find((x) => x.email === body.email) ?? { id: "new", email: body.email };
    u.token = `hashed-${w.calls.length}`;
    return answer(200, { ...u, action_link: "x", email_otp: "123456", hashed_token: u.token, verification_type: "magiclink", redirect_to: "" });
  }
  if (method === "POST" && name === "users") { const id = crypto.randomUUID(); w.users.set(id, { id, ...body }); return answer(200, { id, email: body.email }); }
  if (method === "DELETE") { w.users.delete(name); w.profiles.delete(name); return answer(200, {}); }
  throw new Error(`${method} ${url.pathname}`);
};
await import(pathToFileURL(join(tmp, "customer-link/index.mjs")).href);
async function open(body = { token: SECRET }, { jwt, ip = "1.1.1.1" } = {}) {
  const r = await handler(new Request("http://f/customer-link", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "x-forwarded-for": ip, ...(jwt ? { authorization: `Bearer ${jwt}` } : {}) } }));
  return { http: r.status, ...(await r.json()) };
}
const GONE = { http: 200, status: "gone" };
let n = 0;
const say = console.error;
async function t(name, f) { try { await f(); n++; } catch (e) { say(`✗ ${name}`); throw e; } }

await t("the first opening makes an ordinary customer account, bound to the card, and signs in to it", async () => {
  world();
  const r = await open();
  assert.equal(r.status, "open");
  assert.equal(r.type, "magiclink");
  const id = account(), u = w.users.get(id), p = w.profiles.get(id);
  assert.equal(r.token_hash, u.token);
  assert.match(u.email, /^link-[0-9a-f-]{36}@phone\.kerem-toys\.invalid$/, "nobody can sign up with this address, or guess it");
  assert.deepEqual(u.app_metadata.link.rivhit_id, 904);
  assert.ok(!("password" in u) && u.email_confirm === true);
  assert.deepEqual([p.role, p.full_name, p.business_name, p.phone, p.city, p.email], ["customer", NAME, NAME, PHONE, "יבנה", null]);
  assert.notEqual(id, MANAGER, "the manager has the same card, and it is not his account");
  assert.deepEqual(Object.keys(r).sort(), ["http", "status", "token_hash", "type"], "nothing else leaves the server");
});

await t("the second opening is the same account, also from another phone", async () => {
  world();
  await open();
  const id = account(), size = w.users.size;
  const r = await open({ token: SECRET }, { ip: "2.2.2.2" });
  assert.equal(r.token_hash, w.users.get(id).token);
  assert.equal(w.users.size, size);
});

await t("a card that has a customer account: that one, and nothing of it is changed", async () => {
  world(); withAccount();
  const r = await open();
  assert.equal(r.token_hash, w.users.get(CUSTOMER).token);
  assert.deepEqual(w.calls, ["POST customer_link_find", "POST customer_link_email", "POST generate_link", "POST customer_link_ready"]);
});

await t("two first openings at once: one account", async () => {
  world();
  const rs = await Promise.all([open(), open({ token: SECRET }, { ip: "2.2.2.2" }), open({ token: SECRET }, { ip: "3.3.3.3" })]);
  assert.deepEqual(rs.map((r) => r.status), ["open", "open", "open"]);
  assert.equal(w.users.size, 2);
});

await t("wrong, cancelled, closed or not a secret at all: one and the same answer", async () => {
  world(); withAccount();
  assert.deepEqual(await open({ token: OTHER }), GONE);
  w.active = false; assert.deepEqual(await open(), GONE); w.active = true;
  w.links[0].cancelled = true; assert.deepEqual(await open(), GONE);
  for (const b of [{}, { token: null }, { token: ["x"] }, { token: "" }, { token: `${SECRET}x` }, { token: "' or 1=1 --" }, "no json", "null", "[]"]) assert.deepEqual(await open(b), GONE);
  assert.ok(!w.calls.includes("POST generate_link"));
});

await t("guessing ends, for him who guesses", async () => {
  world(); withAccount();
  for (let i = 0; i < 20; i++) assert.equal((await open({ token: OTHER.slice(2) + String(10 + i) })).status, "gone");
  assert.equal((await open()).status, "busy");
  assert.equal((await open({ token: SECRET }, { ip: "9.9.9.9" })).status, "open");
  assert.ok(![...w.misses.keys()].some((k) => k.includes("1.1.1.1")), "his address is not written down");
});

await t("somebody else is signed in here: said, and nothing is made or given", async () => {
  world();
  assert.deepEqual(await open({ token: SECRET, have: MANAGER }, { jwt: "jwt-manager" }), { http: 200, status: "other", name: NAME });
  withAccount();
  assert.deepEqual(await open({ token: SECRET, have: MANAGER }, { jwt: "jwt-manager" }), { http: 200, status: "other", name: NAME });
  assert.deepEqual([...new Set(w.calls)], ["POST customer_link_find"]);
});

await t("he himself is signed in here: nothing to do, unless his session was ended", async () => {
  world(); withAccount();
  assert.deepEqual(await open({ token: SECRET, have: CUSTOMER }, { jwt: "jwt-customer" }), { http: 200, status: "same" });
  delete w.jwts["jwt-customer"];
  assert.equal((await open({ token: SECRET, have: CUSTOMER }, { jwt: "jwt-customer" })).status, "open");
  assert.equal((await open({ token: SECRET, have: CUSTOMER }, { jwt: "jwt-manager" })).status, "open", "the session of another one is not his");
});

await t("cancelled while the token is made: it is not given out", async () => {
  world(); withAccount();
  w.fault = (name) => { if (name === "customer_link_ready") w.links[0].cancelled = true; return null; };
  assert.deepEqual(await open(), GONE);
  assert.equal(w.users.get(CUSTOMER).token, null);
  world();
  w.fault = (name) => { if (name === "customer_link_bind") w.links[0].cancelled = true; return null; };
  assert.deepEqual(await open(), GONE);
  assert.equal(w.users.size, 1, "the account that was not wanted any more is gone");
});

await t("an account that was made meanwhile by hand: ours goes, and the next opening finds that one", async () => {
  world();
  w.fault = (name) => { if (name === "customer_link_bind") withAccount(); return null; };
  assert.equal((await open()).http, 500);
  assert.equal(w.users.size, 2);
  w.fault = () => null;
  assert.equal((await open()).token_hash, w.users.get(CUSTOMER).token);
});

await t("whatever does not answer: no sign-in, and no account that is left behind", async () => {
  for (const broken of ["customer_link_find", "customer_link_make", "users", "profiles", "customer_link_bind", "customer_link_email", "generate_link", "customer_link_ready"]) {
    world();
    w.fault = (name) => (name === broken ? answer(500, { code: "XX000", message: `${NAME} ${SECRET}` }) : null);
    const r = await open();
    assert.equal(r.http, 500, broken);
    assert.ok(!r.token_hash, broken);
    if (["users", "profiles", "customer_link_bind"].includes(broken)) assert.equal(account(), null, broken);
    assert.ok(w.users.size <= (["customer_link_email", "generate_link", "customer_link_ready"].includes(broken) ? 2 : 1), broken);
    w.fault = () => null;
    if (w.making) w.making = null; // half a minute later
    assert.equal((await open()).status, "open", `${broken}: the next time`);
  }
});

await t("Supabase Auth answers about somebody else: nothing is given", async () => {
  world(); withAccount();
  w.fault = (name) => (name === "generate_link" ? answer(200, { id: MANAGER, email: "x", hashed_token: "of-the-manager", verification_type: "magiclink" }) : null);
  const r = await open();
  assert.equal(r.http, 500);
  assert.ok(!JSON.stringify(r).includes("of-the-manager"));
});

await t("no secret, name, phone or address in the logs", async () => {
  world();
  const all = [];
  for (const f of [() => open(), () => open({ token: OTHER }), () => open({ token: SECRET, have: MANAGER })]) { await f(); all.push(...logs); }
  const text = all.join("\n");
  assert.ok(text.includes('"status":"open"') && text.includes('"status":"gone"') && text.includes('"status":"other"'));
  for (const x of [SECRET, OTHER, hash(SECRET), NAME, PHONE, "1234567", "invalid", "hashed-", "1.1.1.1", SERVICE]) assert.ok(!text.includes(x), x);
});

await t("only POST", async () => {
  assert.equal((await handler(new Request("http://f/x"))).status, 405);
  assert.equal((await handler(new Request("http://f/x", { method: "OPTIONS" }))).status, 200);
});
say(`customer-link: ${n} tests passed`);
