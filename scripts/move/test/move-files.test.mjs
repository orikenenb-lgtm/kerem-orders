// Tests scripts/move/move-files/index.ts in plain node: Deno and fetch are
// fake, two projects live in memory. Run by run.sh.
import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const ts = (await import(pathToFileURL(join(process.env.LANDING ?? join(root, "landing"), "node_modules/typescript/lib/typescript.js")).href)).default;
const file = join(mkdtempSync(join(tmpdir(), "move-files-")), "index.mjs");
writeFileSync(file, ts.transpileModule(readFileSync(join(root, "scripts/move/move-files/index.ts"), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText);

const OLD = "https://mcdchalyzeqjkkgfeznd.supabase.co", NEW = "https://vpfyrbkczmdkbzezwwpb.supabase.co";
let handler, stored, broken;
async function load(env) {
  stored = new Map();
  broken = false;
  globalThis.Deno = { env: { get: (name) => env[name] }, serve: (h) => { handler = h; } };
  await import(`${pathToFileURL(file).href}?${Math.random()}`);
}
const photo = new Uint8Array(5000).map((_, i) => (i * 7) % 256);
const photos = new Map([["/product-photos/ab/17957.jpg", photo], ["/chart/שם עם רווח.png", photo.slice(1)]]);
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url), path = decodeURIComponent(u.pathname).replace(/^\/storage\/v1\/object(\/public)?/, ""), home = u.origin === globalThis.Deno.env.get("SUPABASE_URL");
  if (init.method === "POST") {
    assert.ok(home, "nothing is ever written to the other project");
    if (init.headers.Authorization !== "Bearer the-key") return new Response("no", { status: 403 });
    stored.set(path, { bytes: new Uint8Array(init.body), type: init.headers["Content-Type"], cache: init.headers["Cache-Control"] });
    return new Response("{}");
  }
  const bytes = home ? stored.get(path)?.bytes : photos.get(path);
  return bytes ? new Response(broken && home ? bytes.slice(1) : bytes, { headers: { "content-type": "image/jpeg", "cache-control": "max-age=31536000" } }) : new Response("", { status: 400 });
};
const post = async (body) => (await handler(new Request("https://x/", { method: "POST", body: JSON.stringify(body) }))).json();
const files = [{ bucket: "product-photos", file: "ab/17957.jpg" }, { bucket: "chart", file: "שם עם רווח.png" }];

await load({ SUPABASE_URL: NEW, SUPABASE_SERVICE_ROLE_KEY: "the-key", INVENTORY_RIVHIT_MODE: "live" });
assert.deepEqual((await post({ files })).files.map((f) => f.result), ["the same, 5000 bytes", "the same, 4999 bytes"]);
assert.deepEqual([stored.get("/product-photos/ab/17957.jpg").type, stored.get("/product-photos/ab/17957.jpg").cache], ["image/jpeg", "max-age=31536000"]);
assert.match((await post({ files: [{ bucket: "product-photos", file: "gone.jpg" }] })).files[0].result, /FAILED: the other project answered 400/);
for (const f of ["../secret", "a//b", "", 5]) assert.match((await post({ files: [{ bucket: "chart", file: f }] })).files[0].result, /refused/);
assert.match((await post({ files: "all" })).error, /a list/);
broken = true;
assert.match((await post({ files })).files[0].result, /FAILED: not the same file/);

const seen = await (await handler(new Request("https://x/"))).json();
assert.deepEqual([seen.secrets.SUPABASE_SERVICE_ROLE_KEY, seen.secrets.TURNSTILE_SECRET, seen.switches.INVENTORY_RIVHIT_MODE, seen.switches.QUOTES_RIVHIT_WRITES], ["there", "MISSING", "live", "(not set)"]);
assert.ok(!JSON.stringify(seen).includes("the-key"), "a secret is never printed");

// The way back, and a project that has only the new kind of keys.
photos.clear();
await load({ SUPABASE_URL: OLD, SUPABASE_SECRET_KEYS: '{"default": "the-key"}' });
photos.set("/product-photos/ab/17957.jpg", photo);
assert.equal((await post({ files: files.slice(0, 1) })).files[0].result, "the same, 5000 bytes");
console.log("move-files: all passed");
