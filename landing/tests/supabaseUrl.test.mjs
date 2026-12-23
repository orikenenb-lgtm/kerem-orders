// Unit tests for lib/supabaseUrl.ts: one address for the whole site, and the
// session that is taken over after a move to another project. Plain node.
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../node_modules/typescript/lib/typescript.js";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "..", "lib", "supabaseUrl.ts"), "utf8");
const tmp = mkdtempSync(join(tmpdir(), "supaurl-"));
writeFileSync(join(tmp, "supabaseUrl.mjs"), ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText);
const M = await import(pathToFileURL(join(tmp, "supabaseUrl.mjs")).href);

let n = 0;
const test = (name, fn) => { fn(); n++; console.log("✓", name); };

const FORMER = "abcdefghijklmnopqrst";
const OLD_KEY = `sb-${FORMER}-auth-token`;
const SESSION = { access_token: "a", refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: 4_000_000_000, user: { id: "u1", email: "x@example.invalid" } };

/** localStorage of a phone, as `window.localStorage`. `broken`: the calls that throw. `room`: characters it holds.
 *  `changed` is called after every single change, as another tab would see it. */
function phone(content = {}, broken = [], { room = Infinity, changed = () => {} } = {}) {
  const m = new Map(Object.entries(content));
  const guard = (name) => { if (broken.includes(name)) throw new Error(`${name} is blocked`); };
  const localStorage = {
    getItem: (k) => { guard("getItem"); return m.get(k) ?? null; },
    setItem: (k, v) => {
      guard("setItem");
      if ([...m].reduce((n, [key, value]) => n + (key === k ? 0 : key.length + value.length), k.length + v.length) > room) throw new Error("QuotaExceededError");
      m.set(k, String(v)); changed(m);
    },
    removeItem: (k) => { guard("removeItem"); m.delete(k); changed(m); },
  };
  globalThis.window = broken.includes("window.localStorage") ? { get localStorage() { throw new Error("SecurityError"); } } : { localStorage };
  return m;
}
const adopt = (former) => { M.adoptFormerSession(former); delete globalThis.window; };

test("the session has the name that supabase-js gives it", () => {
  assert.equal(M.SESSION_KEY, `sb-${new URL(M.SUPABASE_URL).hostname.split(".")[0]}-auth-token`);
});

test("no former project: nothing is read and nothing changes", () => {
  const m = phone({ [OLD_KEY]: JSON.stringify(SESSION) }, ["getItem"]);
  adopt(null);
  assert.deepEqual([...m.keys()], [OLD_KEY]);
  const today = phone({ [OLD_KEY]: JSON.stringify(SESSION) });
  M.adoptFormerSession(); // as the site calls it
  delete globalThis.window;
  if (M.FORMER_REF === null) assert.deepEqual([...today.keys()], [OLD_KEY]);
});

test("a session of the former project is taken over: same person, same refresh token, to be renewed at once", () => {
  const m = phone({ [OLD_KEY]: JSON.stringify(SESSION), kt_cart_v2: "{}" });
  adopt(FORMER);
  assert.deepEqual([...m.keys()].sort(), ["kt_cart_v2", M.SESSION_KEY].sort());
  assert.deepEqual(JSON.parse(m.get(M.SESSION_KEY)), { ...SESSION, expires_at: 1 });
});

test("two tabs at once: at every moment one of the two names holds the session", () => {
  const seen = []; // what a tab finds that opens after each change
  phone({ [OLD_KEY]: JSON.stringify(SESSION) }, [], { changed: (m) => seen.push({ old: m.has(OLD_KEY), now: m.has(M.SESSION_KEY) }) });
  adopt(FORMER);
  assert.deepEqual(seen, [{ old: true, now: true }, { old: false, now: true }]);
});

test("a full storage: the session is still taken over", () => {
  const old = JSON.stringify(SESSION);
  const m = phone({ [OLD_KEY]: old, kt_cart_v2: "{}" }, [], { room: OLD_KEY.length + old.length + "kt_cart_v2{}".length });
  adopt(FORMER);
  assert.deepEqual(JSON.parse(m.get(M.SESSION_KEY)), { ...SESSION, expires_at: 1 });
  assert.deepEqual([...m.keys()].sort(), ["kt_cart_v2", M.SESSION_KEY].sort());
});

test("calling it again changes nothing", () => {
  const m = phone({ [OLD_KEY]: JSON.stringify(SESSION) });
  M.adoptFormerSession(FORMER);
  const after = JSON.stringify([...m]);
  adopt(FORMER);
  assert.equal(JSON.stringify([...m]), after);
});

test("signed in to the new project already: that session stays, the old one goes", () => {
  const mine = JSON.stringify({ ...SESSION, access_token: "new", refresh_token: "new" });
  const m = phone({ [OLD_KEY]: JSON.stringify(SESSION), [M.SESSION_KEY]: mine });
  adopt(FORMER);
  assert.deepEqual([...m], [[M.SESSION_KEY, mine]]);
});

test("a broken value goes away without an error and without a session", () => {
  for (const bad of ["", "null", "{", "[]", "\"text\"", "{}", JSON.stringify({ access_token: "a" }), JSON.stringify({ access_token: "a", refresh_token: null })]) {
    const m = phone({ [OLD_KEY]: bad });
    adopt(FORMER);
    assert.deepEqual([...m], [], `left behind by ${bad || "an empty text"}`);
  }
});

test("blocked storage, and the server without any: no error", () => {
  for (const broken of [["window.localStorage"], ["getItem"], ["removeItem"], ["setItem"]]) {
    phone({ [OLD_KEY]: JSON.stringify(SESSION) }, broken);
    adopt(FORMER);
  }
  adopt(FORMER); // no window at all
});

test("scripts/move/switch-site.mjs finds the address, the key, the region and FORMER_REF by their text", () => {
  assert.equal(source.match(/https:\/\/([a-z]{20})\.supabase\.co/g).length, 1);
  assert.equal(source.match(/sb_publishable_[A-Za-z0-9_-]+/g).length, 1);
  assert.equal(source.match(/"[a-z]{2}-[a-z]+-\d"/g).length, 1);
  assert.match(source, /\bFORMER_REF\b[^=\n]*=\s*(null|"[a-z]{20}")/);
});

console.log(`\n${n} supabaseUrl tests passed`);
