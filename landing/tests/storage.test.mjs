// lib/storage.ts loads the storage part of supabase-js only when somebody uploads.
// Its requests must be the ones that supabase.storage sends. Plain node, no network:
// both upload the same photo into a made-up fetch, and the two requests are compared.
// Also: nothing in the site may use the two parts that are left out of the build.
import { strict as assert } from "node:assert";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../node_modules/typescript/lib/typescript.js";

const here = dirname(fileURLToPath(import.meta.url));
const lib = join(here, "..", "lib");
let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log("✓", name); };

// ---- a browser with a signed-in user ----
const stored = new Map();
globalThis.localStorage = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v), removeItem: (k) => stored.delete(k) };
globalThis.window = globalThis;
globalThis.document = { visibilityState: "hidden", addEventListener() {}, documentElement: { dataset: {} } };
globalThis.addEventListener ??= () => {};
const sent = [];
globalThis.fetch = async (url, init) => {
  sent.push({ url: String(url), method: init.method, headers: Object.fromEntries(new Headers(init.headers)), body: init.body });
  return new Response(JSON.stringify({ Id: "1", Key: "product-photos/x" }), { headers: { "content-type": "application/json" } });
};

// ---- the real modules, next to node_modules so that their imports are found ----
const made = [];
const load = async (name) => {
  const js = ts.transpileModule(readFileSync(join(lib, `${name}.ts`), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const file = join(here, `.tmp-${process.pid}-${name}.mjs`);
  writeFileSync(file, js.replace(/from "\.\/(\w+)"/g, (_, m) => `from "./.tmp-${process.pid}-${m}.mjs"`));
  made.push(file);
  return pathToFileURL(file).href;
};
process.on("exit", () => { for (const f of made) rmSync(f, { force: true }); });
const { SESSION_KEY, SUPABASE_KEY, SUPABASE_URL } = await import(await load("supabaseUrl"));
const token = "header.payload.signature";
stored.set(SESSION_KEY, JSON.stringify({ access_token: token, refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: "u1" } }));
const { supabase } = await import(await load("supabaseClient"));
const { storageFrom } = await import(await load("storage"));

const PATH = "11111111-2222-4333-8444-555555555555/1795700000000.jpg";
const photo = new Blob([Uint8Array.from([0xff, 0xd8, 0xff, 1, 2, 3])], { type: "image/jpeg" });
const options = { contentType: "image/jpeg", upsert: false, cacheControl: "31536000" };

await test("the same upload as supabase.storage: address, method, token, settings and the photo", async () => {
  const before = await supabase.storage.from("product-photos").upload(PATH, photo, options);
  const after = await (await storageFrom("product-photos")).upload(PATH, photo, options);
  assert.deepEqual(after, before);
  const [a, b] = sent;
  assert.equal(sent.length, 2);
  assert.equal(b.url, a.url);
  assert.equal(b.url, `${SUPABASE_URL}/storage/v1/object/product-photos/${PATH}`);
  assert.equal(b.method, a.method);
  const plain = (h) => Object.entries(h).filter(([k]) => k !== "x-client-info"); // the name of the library that asks
  assert.deepEqual(plain(b.headers), plain(a.headers));
  assert.deepEqual([b.headers.authorization, b.headers.apikey, b.headers["x-upsert"]], [`Bearer ${token}`, SUPABASE_KEY, "false"]);
  const parts = async (form) => Promise.all([...form.entries()].map(async ([k, v]) => [k, typeof v === "string" ? v : [v.type, v.size, Buffer.from(await v.arrayBuffer()).toString("hex")]]));
  assert.deepEqual(await parts(b.body), await parts(a.body));
});

await test("the same public address, and the same answer when the server refuses", async () => {
  assert.deepEqual((await storageFrom("product-photos")).getPublicUrl(PATH), supabase.storage.from("product-photos").getPublicUrl(PATH));
  globalThis.fetch = async () => new Response(JSON.stringify({ statusCode: "403", error: "Unauthorized", message: "new row violates row-level security policy" }), { status: 400, headers: { "content-type": "application/json" } });
  const { error } = await (await storageFrom("product-photos")).upload(PATH, photo, options);
  assert.equal(error.message, "new row violates row-level security policy");
});

await test("no screen uses supabase.storage or Realtime: with ff_slim_client they are not in the build", () => {
  const all = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? all(join(dir, f.name)) : /\.tsx?$/.test(f.name) ? [join(dir, f.name)] : []));
  for (const f of [...all(lib), ...all(join(here, "..", "app"))]) {
    if (f.includes(`${join("lib", "stubs")}`)) continue;
    const code = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    assert.doesNotMatch(code, /\bsupabase\s*\.\s*(storage|channel|removeChannel|removeAllChannels|getChannels|realtime)\b/, f);
  }
});

await test("the stand-ins have what supabase-js takes from the real packages", () => {
  const client = readFileSync(join(here, "..", "node_modules", "@supabase", "supabase-js", "dist", "index.mjs"), "utf8");
  for (const [pkg, stub] of [["realtime-js", "realtime"], ["storage-js", "storage"]]) {
    const names = client.match(new RegExp(`import \\{([^}]+)\\} from "@supabase/${pkg}"`))[1].split(",").map((x) => x.trim());
    const text = readFileSync(join(lib, "stubs", `${stub}.ts`), "utf8");
    for (const name of names) assert.match(text, new RegExp(`export class ${name}\\b`), `${name} of ${pkg}`);
  }
  // What the client calls on them by itself, without being asked.
  const used = new Set([...client.matchAll(/this\.realtime\.(\w+)/g)].map((m) => m[1]));
  const text = readFileSync(join(lib, "stubs", "realtime.ts"), "utf8");
  for (const method of used) assert.match(text, new RegExp(`\\b${method}\\(`), method);
});

console.log(`\n${n} storage tests passed`);
process.exit(0); // the client keeps a timer for the token
