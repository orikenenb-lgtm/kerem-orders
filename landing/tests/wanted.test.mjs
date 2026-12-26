// Unit tests for lib/wanted.ts: after signing in, back to the screen that was asked for, and to no other.
import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../node_modules/typescript/lib/typescript.js";

const here = dirname(fileURLToPath(import.meta.url));
const js = ts.transpileModule(readFileSync(join(here, "..", "lib", "wanted.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const file = join(mkdtempSync(join(tmpdir(), "wanted-")), "m.mjs");
writeFileSync(file, js);
process.env.NEXT_PUBLIC_BASE_PATH = "/kerem-orders";

let clock = 1_000_000_000_000, kept = {}, blocked = false, n = 0;
Date.now = () => clock;
const store = (f) => (...a) => { if (blocked) throw new Error("SecurityError"); return f(...a); };
globalThis.sessionStorage = { getItem: store((k) => kept[k] ?? null), setItem: store((k, v) => { kept[k] = String(v); }), removeItem: store((k) => { delete kept[k]; }) };
globalThis.window = { location: { pathname: "", search: "" } };
/** Another page of the same tab: only what is written down is left. */
const page = async (address) => { const u = new URL(address, "https://x.test"); window.location = { pathname: `/kerem-orders${u.pathname}`, search: u.search }; return import(`${pathToFileURL(file).href}?${++n}`); };
const went = []; const router = { replace: (to) => went.push(to) };
const t = async (name, f) => { kept = {}; blocked = false; went.length = 0; clock += 86_400_000; await f(); console.log("✓", name); };

await t("a worker opens the count, signs in, and the count is there", async () => {
  (await page("/admin/inventory/?count=0f3c&view=count")).toLogin(router);
  assert.deepEqual(went, ["/login"]);
  clock += 40_000;
  const { afterLogin } = await page("/login/");
  assert.equal(afterLogin("dana"), "/admin/inventory/?count=0f3c&view=count");
  assert.equal(afterLogin("dana"), "/admin/inventory/?count=0f3c&view=count", "the form and the session both ask");
  clock += 11_000;
  assert.equal(afterLogin("dana"), "/catalog", "once");
});
await t("the product of a link that he was sent, a category, his orders; and he is told that his sign-in is over", async () => {
  for (const to of ["/product/?id=3d4cc591-340b-454e-8820-1b2c3d4e5f60", "/catalog/?cat=%D7%9B%D7%93%D7%95%D7%A8%D7%99%D7%9D%20(1:12)", "/account/"]) {
    (await page(to)).toLogin(router, "?ended=1");
    assert.equal(went.pop(), "/login?ended=1");
    assert.equal((await page("/login/")).afterLogin("dana"), to);
  }
});
await t("whoever signed out on purpose does not leave his screen to the next one", async () => {
  const p = await page("/admin/quotes/?q=7741");
  p.toLogin(router); // as if something of his own were written down already
  p.leftOnPurpose();
  p.toLogin(router);
  assert.equal(p.afterLogin("dana"), "/catalog");
  assert.equal((await page("/login/")).afterLogin("dana"), "/catalog");
});
await t("a screen that somebody stood on is for him only: another tab heard that his session is over, or his token was refused", async () => {
  for (const [who, to] of [["dana", "/admin/inventory/?view=count"], ["moshe", "/catalog"], [null, "/catalog"]]) {
    const p = await page("/admin/inventory/?view=count");
    p.wasHere("dana");
    p.toLogin(router);
    assert.equal((await page("/login/")).afterLogin(who), to, String(who));
  }
  // Nobody was signed in here: the link of a product is for whoever signs in.
  (await page("/product/?id=1")).toLogin(router);
  assert.equal((await page("/login/")).afterLogin("moshe"), "/product/?id=1");
});
await t("he went on from the sign-in by himself: that screen is forgotten. The three doors of the sign-in keep it", async () => {
  (await page("/account/")).toLogin(router);
  const { wentTo, wanted, afterLogin } = await page("/login/");
  for (const door of ["/login", "/register", "/forgot"]) wentTo(door);
  assert.equal(wanted(), "/account/", "known before, and still there after it was asked");
  assert.equal(wanted(), "/account/");
  wentTo("/view");
  assert.equal(wanted(), "/catalog");
  assert.equal(afterLogin("dana"), "/catalog");
});
await t("after ten minutes it is another visit", async () => {
  (await page("/account/")).toLogin(router);
  clock += 10 * 60_000 + 1;
  assert.equal((await page("/login/")).afterLogin("dana"), "/catalog");
});
await t("only screens of our own", async () => {
  for (const to of ["//evil.test/", "/admin/../../evil", "https://evil.test/admin/", "/adminx/", "/view/", "/admin/<script>", "/admin/\\evil.test", 7, null]) {
    kept.kt_wanted = JSON.stringify({ to, at: clock });
    assert.equal((await page("/login/")).afterLogin("dana"), "/catalog", String(to));
  }
  kept.kt_wanted = "no json";
  assert.equal((await page("/login/")).afterLogin("dana"), "/catalog");
});
await t("blocked storage: the catalogue, as before", async () => {
  blocked = true;
  const p = await page("/admin/");
  p.toLogin(router); p.leftOnPurpose();
  assert.deepEqual(went, ["/login"]);
  assert.equal(p.afterLogin("dana"), "/catalog");
});
console.log("\n8 wanted tests passed");
