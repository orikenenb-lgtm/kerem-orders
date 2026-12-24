// Unit tests for lib/siteUpdate.ts and lib/headGuard.ts: when an open page may load
// itself again. Plain node; the browser side is in e2e/platform.offline.spec.ts.
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import ts from "../node_modules/typescript/lib/typescript.js";

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "siteupd-"));
const load = (name) => {
  const { outputText } = ts.transpileModule(readFileSync(join(here, "..", "lib", `${name}.ts`), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  writeFileSync(join(tmp, `${name}.mjs`), outputText.replace(/"\.\/(siteUpdate|supabaseUrl)"/g, '"./$1.mjs"'));
  return import(pathToFileURL(join(tmp, `${name}.mjs`)).href);
};
const M = await load("siteUpdate");
await load("supabaseUrl");
const { HEAD_GUARD } = await load("headGuard");

let n = 0;
const test = (name, fn) => { fn(); n++; console.log("✓", name); };
const memory = (value) => { const m = new Map(value === undefined ? [] : [["kt-auto-reload", value]]); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), m }; };
const T = 1_800_000_000_000, MIN = 60_000;

test("the same new build: at once, then after 1, 2, 5, 10 and again 10 minutes", () => {
  globalThis.sessionStorage = memory();
  let now = T;
  assert.equal(M.takeReloadTurn("b", now), true);
  for (const wait of [1, 2, 5, 10, 10]) {
    assert.equal(M.takeReloadTurn("b", now + wait * MIN - 1), false, `too early before ${wait} min`);
    now += wait * MIN;
    assert.equal(M.takeReloadTurn("b", now), true, `after ${wait} min`);
  }
});

test("another reason does not have to wait as long, but never less than a minute", () => {
  globalThis.sessionStorage = memory();
  assert.equal(M.takeReloadTurn("b", T), true);
  assert.equal(M.takeReloadTurn("files", T + MIN - 1), false);
  assert.equal(M.takeReloadTurn("files", T + MIN), true);
  assert.equal(M.takeReloadTurn("c", T + MIN + 1), false);
  assert.equal(M.takeReloadTurn("c", T + 2 * MIN), true);
});

test("what the old version left in the storage, or anybody else, does not get in the way", () => {
  for (const value of [String(T - 5), "not json", "null", "[]", "{}", JSON.stringify({ why: "b", tries: "x", at: null })]) {
    globalThis.sessionStorage = memory(value);
    assert.equal(M.takeReloadTurn("b", T), true, value);
    assert.equal(M.takeReloadTurn("b", T + 1), false, value);
  }
});

test("a clock that was set back does not switch the updates off", () => {
  globalThis.sessionStorage = memory();
  M.takeReloadTurn("b", T + 1000 * MIN);
  assert.equal(M.takeReloadTurn("b", T), true);
  assert.equal(M.takeReloadTurn("b", T - 200), false, "a moment back is not a new minute");
});

test("without a memory there is no reload, because it could be a loop", () => {
  globalThis.sessionStorage = { getItem: () => null, setItem: () => { throw new Error("QuotaExceededError"); } };
  assert.equal(M.takeReloadTurn("b", T), false);
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, get() { throw new Error("SecurityError"); } });
  assert.equal(M.takeReloadTurn("b", T), false);
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, writable: true, value: memory() });
});

test("the build of a page, and of a place without a page", () => {
  assert.equal(M.buildId(), "dev"); // node: nothing here may reload or keep anything
  globalThis.document = { documentElement: { dataset: { build: "abc" } } };
  assert.equal(M.buildId(), "abc");
  globalThis.document = { visibilityState: "visible" }; // the made-up phone of tests/parity
  assert.equal(M.buildId(), "dev");
  delete globalThis.document;
});

test("which errors are a missing code file", () => {
  const err = (name, message) => Object.assign(new Error(message), { name });
  for (const e of [err("ChunkLoadError", "x"), new Error("Failed to load chunk /kerem-orders/_next/static/chunks/a.js from module 123"), new Error("Loading chunk 12 failed.")]) assert.equal(M.isGoneFile(e), true, String(e));
  for (const e of [null, undefined, "text", 5, new Error("Failed to fetch"), new TypeError("x is undefined"), new Error("The user wrote: Failed to load chunk of cheese"), {}]) assert.equal(M.isGoneFile(e), false, String(e));
});

/** The script of <head> in a made-up page. `tags`: what stands above it. */
function head({ online = true, stored, entries = [], tags = [], caches, now = T } = {}) {
  const did = [], timers = [];
  const on = {};
  const window = { caches };
  const context = { window, caches, URL, navigator: { onLine: online }, location: { origin: "https://o.example", pathname: "/kerem-orders/login/", reload: () => did.push("reload") }, sessionStorage: memory(stored), performance: { getEntriesByType: () => entries }, document: { querySelectorAll: () => tags },
    setTimeout: (fn, ms, ...a) => timers.push([ms, () => fn(...a)]), Date: { now: () => context.at }, at: now, addEventListener: (type, fn, capture) => { assert.equal(capture, true); on[type] = fn; }, JSON };
  vm.runInNewContext(HEAD_GUARD, context);
  return { did, timers, window, context, fail: (target) => on.error({ target }), press: on.click };
}
const OWN = "https://o.example/kerem-orders/_next/static/chunks/a.js";
const script = (src = OWN) => ({ tagName: "SCRIPT", src, removed: 0, remove() { this.removed++; } });
const style = (rel = "stylesheet", href = OWN.replace(".js", ".css")) => ({ tagName: "LINK", rel, href, removed: 0, remove() { this.removed++; } });

test("head script: only a script or style sheet of the page itself, only before the page runs, only with a line", () => {
  const p = head();
  for (const target of [null, {}, script("https://challenges.cloudflare.com/turnstile/v0/api.js"), { tagName: "IMG", src: OWN }, style("preload", OWN), style("prefetch", OWN)]) p.fail(target);
  assert.deepEqual(p.did, []);
  p.fail(script());
  assert.deepEqual(p.did, ["reload"]);
  const css = head();
  css.fail(style());
  assert.deepEqual(css.did, ["reload"]);
  const running = head();
  running.window.ktRuns = true;
  running.fail(script());
  const offline = head({ online: false });
  offline.fail(script());
  assert.deepEqual([running.did, offline.did], [[], []]);
  // The line is back: he does not have to do anything.
  offline.context.navigator.onLine = true;
  offline.timers[0][1]();
  assert.deepEqual(offline.did, ["reload"]);
});

test("head script: a tag that failed goes, or the loader of Next would wait for it; a style sheet stays", () => {
  const p = head();
  const [js, css] = [script(), style()];
  p.window.ktRuns = true;
  p.fail(js);
  p.fail(css);
  assert.deepEqual([js.removed, css.removed], [1, 0]);
});

test("head script: when the loader of Next is there, it gets three seconds to load the file again", () => {
  const p = head();
  p.window.TURBOPACK = [["chunks", "that", "wait", "for", "the", "loader"]];
  p.fail(script());
  assert.deepEqual(p.did, ["reload"]);
  const q = head();
  q.window.TURBOPACK = { push() {} };
  q.fail(script());
  assert.deepEqual([q.did, q.timers.map(([ms]) => ms)], [[], [3000]]);
  q.timers[0][1]();
  assert.deepEqual(q.did, ["reload"]);
  const r = head();
  r.window.TURBOPACK = { push() {} };
  r.fail(script());
  r.window.ktRuns = true;
  r.timers[0][1]();
  assert.deepEqual(r.did, []);
});

test("head script: a file that failed before the listener was there is found as well, once", () => {
  const [good, bad, other] = [script(), script(OWN.replace("a.js", "b.js")), script("https://o.example/x.js")];
  const entry = (t, responseStatus, decodedBodySize = 0) => ({ name: t.src, responseStatus, decodedBodySize });
  assert.deepEqual(head({ tags: [good, bad, other], entries: [entry(good, 200), entry(other, 404)] }).did, []);
  assert.deepEqual(head({ tags: [good, bad, other], entries: [entry(good, 200), entry(bad, 404)] }).did, ["reload"]);
  assert.deepEqual([good, bad, other].map((t) => t.removed), [0, 1, 0]);
  // No answer at all is status 0. So is a file whose status the browser does not tell, but that one has a body.
  assert.deepEqual(head({ tags: [script()], entries: [entry(good, 0)] }).did, ["reload"]);
  assert.deepEqual(head({ tags: [script()], entries: [entry(good, 0, 5000)] }).did, []);
  assert.deepEqual(head({ tags: [script()], entries: [entry(good, undefined)] }).did, [], "an older browser");
});

test("head script: a dead page tries again every 15 seconds, until it runs; the other reloads know about it", () => {
  const p = head({ stored: JSON.stringify({ why: "b", tries: 1, at: T - 5000 }) });
  p.fail(script());
  assert.deepEqual([p.did, p.timers.map(([ms]) => ms)], [[], [15_000]]);
  p.context.at = T + 15_000;
  p.timers[0][1]();
  assert.deepEqual(p.did, ["reload"]);
  // Its note is understood by takeReloadTurn.
  globalThis.sessionStorage = p.context.sessionStorage;
  assert.equal(M.takeReloadTurn("b", T + 15_000 + MIN - 1), false);
  assert.equal(M.takeReloadTurn("b", T + 15_000 + MIN), true);
  const q = head({ stored: JSON.stringify({ at: T }) });
  q.fail(script());
  q.window.ktRuns = true;
  q.context.at = T + 15_000;
  q.timers[0][1]();
  assert.deepEqual(q.did, []);
});

test("head script: the last press before the page runs is kept, and none after that", () => {
  const p = head();
  const [first, last, later] = [{}, {}, {}];
  p.press(first);
  p.press(last);
  assert.equal(p.window.ktTap, last);
  p.window.ktRuns = true;
  p.press(later);
  assert.equal(p.window.ktTap, last);
});

console.log(`\n${n} siteUpdate tests passed`);
