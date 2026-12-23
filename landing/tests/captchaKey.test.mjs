// Where the two functions that open accounts (signup, rivhit-express) and the
// temporary carrier of the move (scripts/move/captcha-key) take the captcha's
// secret key from, and that it never leaves them. Plain node, no network: the
// real index.ts files run with the real supabase-js client; only Deno and fetch
// are fake.
import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../node_modules/typescript/lib/typescript.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const tmp = mkdtempSync(join(tmpdir(), "captcha-key-"));
const supabaseJs = pathToFileURL(createRequire(import.meta.url).resolve("@supabase/supabase-js")).href;

let serve; // the handler of the function that was loaded last
let w;
globalThis.Deno = { env: { get: (k) => w.env[k] }, serve: (f) => { serve = f; } };
const realLog = console.log;
const say = (...a) => realLog(...a);
console.log = (...a) => { (w?.logs ?? []).push(a.join(" ")); };

async function load(dir, files) {
  const out = join(tmp, dir.replace(/\W/g, "_"));
  mkdirSync(out, { recursive: true });
  for (const f of files) {
    writeFileSync(join(out, `${f}.mjs`), ts.transpileModule(readFileSync(join(root, dir, `${f}.ts`), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText.replace(/from ['"]\.\/(\w+)\.ts['"]/g, "from './$1.mjs'").replace("jsr:@supabase/supabase-js@2", supabaseJs));
  }
  await import(pathToFileURL(join(out, "index.mjs")).href);
  return serve;
}

const SERVICE = "SERVICE-KEY-SECRET", IN_ENV = "0xENV-captcha-secret", IN_VAULT = "0xVAULT-captcha-secret", CRON = "c".repeat(64);
function reset(o = {}) {
  w = { env: { SUPABASE_URL: "http://supabase.test", SUPABASE_SERVICE_ROLE_KEY: SERVICE }, vault: null, solved: true, asked: [], rpcs: [], users: 0, logs: [], rpcDown: false, ...o };
}
const reply = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url ?? String(input));
  if (url.host === "challenges.cloudflare.com") {
    const p = new URLSearchParams(String(init.body));
    w.asked.push(p.get("secret"));
    return reply(200, w.solved ? { success: true, hostname: "orikenenb-lgtm.github.io" } : { success: false, "error-codes": ["timeout-or-duplicate"] });
  }
  assert.equal(url.host, "supabase.test", `nobody else is called (${url})`);
  const auth = new Headers(init.headers).get("apikey");
  if (url.pathname.startsWith("/rest/v1/rpc/")) {
    const name = url.pathname.split("/").pop();
    w.rpcs.push([name, init.body ? JSON.parse(init.body) : {}, auth]);
    if (w.rpcDown) return reply(503, { message: "down" });
    if (name === "_get_turnstile_secret") return reply(200, w.vault);
    if (name === "_get_inventory_cron_secret") return reply(200, CRON);
    if (name === "_move_store_captcha_key") return w.refuse ? reply(400, { code: "P0001", message: "no" }) : reply(204);
    return reply(404, { code: "PGRST202", message: "no such function" });
  }
  if (url.pathname === "/auth/v1/admin/users" && init.method === "POST") { w.users++; return reply(200, { id: "aaaaaaaa-0000-4000-8000-000000000001", email: "x@y.co" }); }
  if (url.pathname.startsWith("/rest/v1/")) return reply(200, []);
  throw new Error(`unexpected request: ${init.method} ${url}`);
};
const post = (body, headers = {}) => new Request("http://f.test/", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
/** The key is nowhere but in the question to Cloudflare. */
const silent = async (r) => {
  const text = await r.clone().text();
  for (const s of [IN_ENV, IN_VAULT, SERVICE]) assert.ok(!text.includes(s) && !w.logs.join("\n").includes(s), "a secret in an answer or in the log");
  return { status: r.status, body: JSON.parse(text) };
};

let n = 0;
const t = async (name, fn) => { await fn(); n++; say("✓", name); };

const signup = await load("supabase/functions/signup", ["lib", "index"]);
const join1 = (extra = {}) => post({ email: "new@example.com", password: "secret1", turnstileToken: "solved", ...extra });

await t("signup: the function's own setting wins and the vault is not asked", async () => {
  reset({ vault: IN_VAULT }); w.env.TURNSTILE_SECRET = IN_ENV;
  const r = await silent(await signup(join1()));
  assert.equal(r.status, 200); assert.deepEqual(w.asked, [IN_ENV]); assert.equal(w.rpcs.length, 0); assert.equal(w.users, 1);
});
await t("signup: without a setting the key comes from the vault, asked with the service key", async () => {
  reset({ vault: IN_VAULT });
  const r = await silent(await signup(join1()));
  assert.equal(r.status, 200); assert.deepEqual(w.asked, [IN_VAULT]); assert.deepEqual(w.rpcs[0], ["_get_turnstile_secret", {}, SERVICE]);
  assert.ok(w.logs.some((l) => l.includes('"captcha":"ok"')));
});
await t("signup: with the key from the vault a robot is refused and no account is made", async () => {
  reset({ vault: IN_VAULT });
  assert.equal((await silent(await signup(join1({ turnstileToken: "" })))).status, 400);
  reset({ vault: IN_VAULT, solved: false });
  assert.equal((await silent(await signup(join1()))).status, 400);
  assert.equal(w.users, 0);
});
await t("signup: no key anywhere, or the database does not answer = as before, people get in and the log says why", async () => {
  for (const o of [{}, { rpcDown: true }]) {
    reset(o);
    assert.equal((await silent(await signup(join1()))).status, 200); assert.equal(w.asked.length, 0);
    assert.ok(w.logs.some((l) => l.includes('"captcha":"unconfigured"')));
  }
});

const express = await load("supabase/functions/rivhit-express", ["lib", "index"]);
const lookup = (token = "solved") => post({ action: "lookup", ident: "0501234567", turnstileToken: token });
await t("rivhit-express: setting first, then the vault", async () => {
  reset({ vault: IN_VAULT }); w.env.TURNSTILE_SECRET = IN_ENV;
  await silent(await express(lookup())); assert.deepEqual(w.asked, [IN_ENV]);
  reset({ vault: IN_VAULT });
  assert.equal((await silent(await express(lookup()))).status, 200); assert.deepEqual(w.asked, [IN_VAULT]);
});
await t("rivhit-express: no key = closed, as before", async () => {
  for (const o of [{}, { rpcDown: true }]) {
    reset(o);
    const r = await silent(await express(lookup()));
    assert.equal(r.status, 400); assert.equal(w.asked.length, 0); assert.ok(w.logs.some((l) => l.includes("unconfigured")));
  }
});

const carrier = await load("scripts/move/captcha-key", ["index"]);
await t("the carrier: only for the cron secret, and it says only that it worked", async () => {
  reset(); w.env.TURNSTILE_SECRET = IN_ENV;
  for (const h of [{}, { "x-inventory-cron": "wrong" }]) {
    assert.equal((await silent(await carrier(post({}, h)))).status, 403);
    assert.ok(!w.rpcs.some(([f]) => f === "_move_store_captcha_key"));
  }
  const r = await silent(await carrier(post({}, { "x-inventory-cron": CRON })));
  assert.deepEqual(r, { status: 200, body: { result: "stored" } });
  assert.deepEqual(w.rpcs.at(-1), ["_move_store_captcha_key", { p_key: IN_ENV }, SERVICE]);
});
await t("the carrier: nothing to carry, or the vault refuses", async () => {
  reset(); assert.equal((await silent(await carrier(post({}, { "x-inventory-cron": CRON })))).status, 404);
  reset({ refuse: true }); w.env.TURNSTILE_SECRET = IN_ENV;
  assert.equal((await silent(await carrier(post({}, { "x-inventory-cron": CRON })))).status, 500);
});
await t("the SQL: only the service role may read the key", () => {
  const sql = readFileSync(join(root, "supabase", "2026-12-captcha-key.sql"), "utf8").replace(/--.*$/gm, "");
  assert.match(sql, /revoke all on function public\._get_turnstile_secret\(\) from public, anon, authenticated;/);
  assert.deepEqual([...sql.matchAll(/grant execute on function [^;]* to ([^;]+);/g)].map((m) => m[1].trim()), ["service_role"]);
});

console.log = realLog;
say(`captchaKey: ${n} tests passed`);
