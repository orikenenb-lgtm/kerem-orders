// Unit + end-to-end tests for the deploy-time photo copies:
//   lib/imageMirror.ts        (browser side: key, which file to try first)
//   scripts/mirror-images.mjs (deploy side: fetch, check, convert, publish)
// Run with `npm test` (plain node). The end-to-end part runs the real script
// against a local fake proxy in TEMP folders: it never touches the repo,
// Supabase or Rivhit.
import { strict as assert } from "node:assert";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import ts from "../node_modules/typescript/lib/typescript.js";

const landing = join(dirname(fileURLToPath(import.meta.url)), "..");
const temp = mkdtempSync(join(tmpdir(), "imgmirror-"));
const load = (path) => import(pathToFileURL(path).href);

/** The browser modules, with a known list of shipped photos. */
async function browserModules(list) {
  const dir = mkdtempSync(join(temp, "lib-"));
  for (const name of ["supabaseUrl", "images", "imageMirror"]) {
    const js = ts.transpileModule(readFileSync(join(landing, "lib", `${name}.ts`), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
    writeFileSync(join(dir, `${name}.mjs`), js.replace(/from "\.\/([\w.]+)"/g, 'from "./$1.mjs"'));
  }
  writeFileSync(join(dir, "imageMirror.data.mjs"), `export const MIRRORED_480 = ${JSON.stringify(list)};\n`);
  return { ...(await load(join(dir, "images.mjs"))), ...(await load(join(dir, "imageMirror.mjs"))) };
}

const ACCOUNT = "https://api.rivhit.co.il/online/FileService.svc/getItemPic/512481045/";
const LINK = `${ACCOUNT}jom4r4xl`;
const UPLOAD_ID = "11111111-2222-4333-8444-555555555555";
const UPLOAD = `https://vpfyrbkczmdkbzezwwpb.supabase.co/storage/v1/object/public/product-photos/${UPLOAD_ID}/1795700000000.jpg`;

const { rivhitImg, mirrorKey, mirrorSrc, warmBigPhoto, MIRROR_WIDTH, MIRROR_BIG } =
  await browserModules(`512481045_jom4r4xl,512481045_jom4r4xl_r180-,512481045_old*,site_${UPLOAD_ID}_1795700000000`);
const script = await load(join(landing, "scripts", "mirror-images.mjs"));

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log("✓", name); };

const GOOD = [[LINK, 0], [LINK, 180], [LINK, -90], [LINK, 360], [LINK, 90.4], [LINK, null], [`${ACCOUNT}AbC123`, 270], [` ${LINK} `, 0]];
const BAD = [
  LINK.replace("https", "http"), LINK.replace("api.rivhit.co.il", "evil.example"), LINK.replace("co.il", "co.il@evil.com"),
  `${ACCOUNT}../x`, `${LINK}?x=1`, `${ACCOUNT}a/b`, "", null, undefined, "not a link", "javascript:alert(1)",
  UPLOAD.replace("https", "http"), UPLOAD.replace("vpfyrbkczmdkbzezwwpb", "evil"), `${UPLOAD}?x=1`, UPLOAD.replace(".jpg", ".svg"), UPLOAD.replace("product-photos", "other"), UPLOAD.replace(UPLOAD_ID, ".."),
];

await test("keys: plain ids only, rotation normalised like the proxy URL", () => {
  assert.equal(mirrorKey(LINK, 0), "512481045_jom4r4xl");
  assert.equal(mirrorKey(LINK, 180), "512481045_jom4r4xl_r180");
  assert.equal(mirrorKey(LINK, -90), "512481045_jom4r4xl_r270");
  assert.equal(mirrorKey(LINK, 360), "512481045_jom4r4xl");
  assert.equal(mirrorKey(LINK, null), "512481045_jom4r4xl");
  assert.equal(mirrorKey(UPLOAD, 180), `site_${UPLOAD_ID}_1795700000000`, "an uploaded photo is upright: its rotation does not count");
  for (const l of BAD) assert.equal(mirrorKey(l, 0), "", `must refuse ${l}`);
});

await test("the deploy script derives exactly the same keys as the browser", () => {
  for (const [l, r] of [...GOOD, [UPLOAD, 0], [` ${UPLOAD}`, 90], ...BAD.map((l) => [l, 0])]) assert.equal(script.mirrorKeyFor(l, r), mirrorKey(l, r), `${l} ${r}`);
});

await test("the deploy script asks for exactly the addresses the browser would load from the proxy", () => {
  for (const [l, r] of GOOD.slice(0, 7)) {
    assert.equal(script.proxyUrlFor(l, r), rivhitImg(l, 480, r), `${l} ${r}`);
    assert.equal(script.proxyUrlFor(l, r, undefined, 960), rivhitImg(l, 960, r), `${l} ${r}`);
  }
});

await test("browser: a static file only when this build has one of the size", () => {
  const at = (l, w, r) => mirrorSrc(l, w, r, "/kerem-orders");
  assert.deepEqual([MIRROR_WIDTH, MIRROR_BIG], [480, 960]);
  assert.equal(at(LINK, 480, 0), "/kerem-orders/pimg/480/512481045_jom4r4xl.webp");
  assert.equal(at(LINK, 900, 0), "/kerem-orders/pimg/960/512481045_jom4r4xl.webp", "the product page asks for 900");
  assert.equal(at(LINK, 960, 0), "/kerem-orders/pimg/960/512481045_jom4r4xl.webp");
  assert.equal(at(LINK, 480, 180), "/kerem-orders/pimg/480/512481045_jom4r4xl_r180.webp");
  assert.equal(at(LINK, 960, 180), "", "- = only the small one");
  assert.equal(at(`${ACCOUNT}old`, 480, 0), "/kerem-orders/pimg/480/512481045_old.jpg", "* = only the small one, as JPEG");
  assert.equal(at(`${ACCOUNT}old`, 960, 0), "");
  assert.equal(at(UPLOAD, 480, 0), `/kerem-orders/pimg/480/site_${UPLOAD_ID}_1795700000000.webp`);
  assert.equal(at(UPLOAD, 960, 0), `/kerem-orders/pimg/960/site_${UPLOAD_ID}_1795700000000.webp`);
  assert.equal(at(LINK, 480, 90), "", "a rotation that was not shipped goes through the proxy");
  assert.equal(at(`${ACCOUNT}AbC123`, 480, 270), "", "a photo that is not in this build goes through the proxy");
  assert.equal(at(LINK, 0, 0), "", "0 = the untouched original");
  assert.equal(at(LINK, 1600, 0), "", "more pixels than we have");
  assert.equal(at("", 480, 0), "");
});

await test("browser: an empty list (local build, CI) has no copies at all", async () => {
  const none = await browserModules("");
  assert.equal(none.mirrorSrc(LINK, 480, 0), "");
  assert.equal(none.mirrorSrc(LINK, 960, 0), "");
});

await test("browser: the copies that only managers load are added, and change nothing in the main list", async () => {
  const m = await browserModules("512481045_jom4r4xl");
  assert.equal(m.mirrorSrc(`${ACCOUNT}gone`, 480, 180), "");
  m.addCopies("512481045_gone_r180-,512481045_jom4r4xl-");
  assert.equal(m.mirrorSrc(`${ACCOUNT}gone`, 480, 180), "/pimg/480/512481045_gone_r180.webp");
  assert.equal(m.mirrorSrc(`${ACCOUNT}gone`, 960, 180), "");
  assert.equal(m.mirrorSrc(LINK, 960, 0), "/pimg/960/512481045_jom4r4xl.webp");
  m.addCopies("");
});

await test("only the two screens that repair photos look past the copies, and the list for managers is loaded by the management alone", () => {
  const files = readdirSync(join(landing, "app"), { recursive: true }).filter((f) => f.endsWith(".tsx"));
  const where = (what) => files.filter((f) => what.test(readFileSync(join(landing, "app", f), "utf8"))).map((f) => f.replaceAll("\\", "/")).sort();
  assert.deepEqual(where(/<ProductImage\b[^>]*\bonStatus=/), ["admin/fix-images/page.tsx", "admin/images-review/page.tsx"]);
  assert.deepEqual(where(/imageMirror\.off\.data/), ["admin/components/OffCopies.tsx"]);
  assert.deepEqual(where(/components\/OffCopies/), ["admin/layout.tsx"]);
});

await test("finger on a card: fetches the big static copy once, and never the proxy", () => {
  warmBigPhoto(LINK, 0); // the server has no Image: nothing happens, no error
  const asked = [];
  globalThis.Image = class { set src(v) { this.address = v; asked.push(v); } getAttribute() { return this.address; } };
  for (let i = 0; i < 3; i++) warmBigPhoto(LINK, 0);
  warmBigPhoto(LINK, 180); warmBigPhoto(LINK, 90); warmBigPhoto(`${ACCOUNT}old`, 0); warmBigPhoto("", null); warmBigPhoto(null, null);
  delete globalThis.Image;
  assert.deepEqual(asked, ["/pimg/960/512481045_jom4r4xl.webp"]);
});

await test("without an encoder only real JPEGs of a sane size are accepted", () => {
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(5000)]);
  assert.equal(script.isGoodJpeg(jpg, "image/jpeg"), true);
  assert.equal(script.isGoodJpeg(jpg, "text/html"), false);
  assert.equal(script.isGoodJpeg(Buffer.alloc(5000), "image/jpeg"), false);
  assert.equal(script.isGoodJpeg(jpg.subarray(0, 100), "image/jpeg"), false);
});

// ------------------------------------------------------------- the real script --

/** A toy: red head on top, blue foot at the bottom left, so every turn shows. `toy` changes its body. */
const draw = (toy = 1) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1600"><rect width="1200" height="1600" fill="#f4f2f0"/><rect x="300" y="${200 + toy * 30}" width="600" height="1000" rx="90" fill="hsl(${toy * 67} 80% 45%)"/><circle cx="600" cy="260" r="170" fill="#e11"/><rect x="120" y="1300" width="420" height="200" fill="#12c"/></svg>`)).removeAlpha();
/** What the proxy makes of it. Drawn once each: the tests ask for them hundreds of times. */
const pictures = {};
const picture = (width, toy) => (pictures[`${width} ${toy}`] ??= draw(toy).resize(width).jpeg({ quality: 78 }).toBuffer());
/** The original as an upright phone stores it: lying on its side, with a tag. */
const phonePhoto = async (toy) => sharp(await draw(toy).jpeg({ quality: 90 }).toBuffer()).rotate(270).withMetadata({ orientation: 6 }).jpeg({ quality: 90 }).toBuffer();
/** The colours of a published picture where the head and the foot must be. */
async function headAndFoot(path) {
  const { data, info } = await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (x, y) => { const i = (Math.floor(y * info.height) * info.width + Math.floor(x * info.width)) * 3; const [r, g, b] = data.subarray(i, i + 3); return r > 180 && g < 80 ? "red" : b > 160 && r < 90 ? "blue" : "other"; };
  return [info.width, info.height, at(0.5, 0.16), at(0.27, 0.87)];
}

const P = (id, rotation_override = null) => ({ id, name: id, picture_link: ACCOUNT + id, rotation_override });
/** A copy of landing/ with the script in it. `flag: false` = ff_fast_photos off. */
function makeSite(products, { flag = true } = {}) {
  const root = mkdtempSync(join(temp, "site-"));
  for (const d of ["lib", "scripts"]) mkdirSync(join(root, d));
  cpSync(join(landing, "scripts", "mirror-images.mjs"), join(root, "scripts", "mirror-images.mjs"));
  cpSync(join(landing, "lib", "supabaseUrl.ts"), join(root, "lib", "supabaseUrl.ts"));
  const flags = readFileSync(join(landing, "lib", "featureFlags.ts"), "utf8").replace(/ff_fast_photos: (true|false)/, `ff_fast_photos: ${flag}`);
  assert.match(flags, new RegExp(`ff_fast_photos: ${flag},`));
  writeFileSync(join(root, "lib", "featureFlags.ts"), flags);
  writeFileSync(join(root, "lib", "imageMirror.data.ts"), "// header\nexport const MIRRORED_480: string = \"\";\n");
  symlinkSync(join(landing, "node_modules"), join(root, "node_modules"));
  writeFileSync(join(root, "lib", "imageMirror.off.data.ts"), "// off\nexport const MIRRORED_OFF: string = \"\";\n");
  const listed = (file, name) => new RegExp(`${name}: string = "(.*)";`).exec(readFileSync(join(root, "lib", file), "utf8"))[1].split(",").filter(Boolean).map((k) => k.replace("512481045_", ""));
  const site = {
    root,
    sell: (list) => writeFileSync(join(root, "products.json"), JSON.stringify({ categories: [], products: list })),
    list: () => listed("imageMirror.data.ts", "MIRRORED_480"),
    offList: () => listed("imageMirror.off.data.ts", "MIRRORED_OFF"),
    files: (dir) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)).filter((f, _, all) => f !== "index.json" && !(dir.startsWith("public/") && all.includes(f.replace(".jpg", ".webp")) && f.endsWith(".jpg"))).map((f) => f.replace("512481045_", "")).sort() : []),
    pub: (width, name) => join(root, "public", "pimg", String(width), name.startsWith("site_") ? name : `512481045_${name}`),
    index: (change) => { const f = join(root, ".pimg-cache", "480", "index.json"); const i = JSON.parse(readFileSync(f, "utf8")); if (change) { change(i); writeFileSync(f, JSON.stringify(i)); } return i; },
    async run(env = {}) {
      const all = { MIRROR_ROOT: root, KEREM_PUBLIC_PRODUCTS_FIXTURE: join(root, "products.json"), MIRROR_PROXY_BASE: proxy.base, MIRROR_BUDGET_SEC: "60", MIRROR_RETRY_MS: "20", ...env };
      Object.assign(process.env, all);
      try { return await (await load(join(root, "scripts", "mirror-images.mjs"))).main(); }
      finally { for (const k of Object.keys(all)) delete process.env[k]; }
    },
  };
  site.sell(products);
  return site;
}

/** The fake proxy (and the storage of uploaded photos). `answer(id, width, times asked)` → a picture, a status, or a response of its own. */
const proxy = { asked: [], answer: null, most: 0, now: 0 };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname.startsWith("/live/")) {
    const a = proxy.live(url.pathname);
    res.writeHead(typeof a === "number" ? a : 200, { "content-type": "image/webp" });
    res.end(typeof a === "number" ? "" : a);
    return;
  }
  const upload = url.pathname.startsWith("/storage/");
  const id = (upload ? url.pathname : url.searchParams.get("u")).split("/").pop();
  const width = Number(url.searchParams.get("w"));
  const ask = upload ? `upload ${id}` : `${id} ${width}${url.searchParams.get("rot") ? ` rot ${url.searchParams.get("rot")}` : ""}`;
  proxy.asked.push(ask);
  proxy.most = Math.max(proxy.most, ++proxy.now);
  res.on("finish", () => proxy.now--); // earlier than "close": the script's next question may be here before that
  const a = await proxy.answer(id, width, proxy.asked.filter((x) => x === ask).length, res);
  if (a === undefined) return;
  if (typeof a === "number") { res.writeHead(a); res.end("{}"); return; }
  res.writeHead(200, { "content-type": "image/jpeg" });
  res.end(a);
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
proxy.base = `http://127.0.0.1:${server.address().port}`;
const during = async (answer, fn) => { proxy.answer = answer; proxy.asked = []; proxy.most = proxy.now = 0; const warn = console.warn, log = console.log; const said = []; console.warn = console.log = (...t) => said.push(t.join(" ")); try { return { result: await fn(), said: said.join("\n"), asked: proxy.asked }; } finally { console.warn = warn; console.log = log; } };
const well = (id, width) => picture(width, 1);

const answers = {
  dead: () => 546,
  gone: () => 502,
  flaky: (w, times) => (times === 1 ? 546 : picture(w, 2)),
  html: (w, times, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(`<html>${"x".repeat(5000)}`); },
  liar: () => Buffer.from(`<html>${"x".repeat(5000)}`),
  cut: async (w) => { const b = await picture(w, 3); return b.subarray(0, Math.floor(b.length / 2)); },
  huge: (w, times, res) => { res.writeHead(200, { "content-type": "image/jpeg" }); const chunk = Buffer.alloc(1 << 20, 1); const more = () => { while (!res.destroyed && res.write(chunk)); }; res.on("drain", more); more(); },
  smallonly: (w) => (w === 480 ? picture(w, 4) : 546),
  passed: () => phonePhoto(5),
  passedturned: () => phonePhoto(6),
};
const mixed = (id, width, times, res) => (id.endsWith(".jpg") ? draw(7).jpeg().toBuffer() : answers[id] ? answers[id](width, times, res) : picture(width, 1));

const shop = makeSite([
  P("ok1"), P("ok2", 180), P("dead"), P("gone"), P("flaky"), P("html"), P("liar"), P("cut"), P("huge"), P("smallonly"), P("passed"), P("passedturned", 180),
  { id: "up", picture_link: UPLOAD, rotation_override: 180 }, { ...P("none"), picture_link: "" }, { ...P("null"), picture_link: null },
]);
await test("first run: good photos in both sizes, everything else refused, nothing asked more than 3 times", async () => {
  const { result, asked, said } = await during(mixed, () => shop.run());
  assert.deepEqual(shop.files("public/pimg/480"), ["flaky.webp", "ok1.webp", "ok2_r180.webp", `site_${UPLOAD_ID}_1795700000000.webp`, "smallonly.webp"]);
  assert.deepEqual(shop.files("public/pimg/960"), ["flaky.webp", "ok1.webp", "ok2_r180.webp", `site_${UPLOAD_ID}_1795700000000.webp`]);
  assert.deepEqual(shop.list(), ["flaky", "ok1", "ok2_r180", "smallonly-", `site_${UPLOAD_ID}_1795700000000`]);
  assert.match(readFileSync(join(shop.root, "lib", "imageMirror.data.ts"), "utf8"), /^\/\/ header/);
  const times = (what) => asked.filter((a) => a === what).length;
  assert.deepEqual([times("dead 480"), times("gone 480"), times("cut 480"), times("smallonly 960")], [3, 3, 3, 3], "what may get better is tried 3 times");
  assert.deepEqual([times("html 480"), times("liar 480"), times("huge 480"), times("passedturned 480 rot 180")], [1, 1, 1, 1], "what cannot get better is asked once");
  assert.deepEqual([times("dead 960"), times("ok2 960 rot 180")], [0, 1], "no small copy, no question for the big one");
  assert.ok(times("ok2 480 rot 180") <= 2, "once for the copy, and perhaps once to see whether the proxy still answers");
  assert.deepEqual([times("upload 1795700000000.jpg"), asked.some((a) => a.startsWith("1795"))], [1, false], "an uploaded photo is fetched once, from its own place and not through the proxy");
  assert.equal(result.notMirrorable, 2);
  assert.equal(result.published, 5);
  assert.ok(existsSync(shop.pub(480, "ok1.jpg")), "for a week also under the name that pages of the site before know");
  assert.ok(!/warning/.test(said), said);
});

await test("the published files are the right pictures: upright, the right size, really WebP", async () => {
  const upright = (w) => [w, (w * 4) / 3, "red", "blue"];
  for (const width of [480, 960]) for (const name of ["ok1.webp", "flaky.webp", `site_${UPLOAD_ID}_1795700000000.webp`]) {
    assert.deepEqual(await headAndFoot(shop.pub(width, name)), upright(width), `${name} ${width}`);
    const m = await sharp(shop.pub(width, name)).metadata();
    assert.deepEqual([m.format, !!m.exif], ["webp", false]);
  }
  assert.ok(readFileSync(join(shop.root, ".pimg-cache", "480", "512481045_ok1.jpg")).equals(await picture(480, 1)), "the proxy's own small file is kept byte for byte");
});

await test("second run: nothing that is here is asked again, and failed photos rest", async () => {
  const before = [shop.files("public/pimg/480"), shop.files("public/pimg/960"), shop.list()];
  const { asked } = await during(() => 546, () => shop.run());
  assert.deepEqual(asked, []);
  assert.deepEqual([shop.files("public/pimg/480"), shop.files("public/pimg/960"), shop.list()], before);
  // A day later they are asked again, and after a second failure they rest for two days.
  shop.index((i) => { for (const e of Object.values(i)) if (e.missedAt) e.missedAt = new Date(Date.now() - 21 * 3_600_000).toISOString(); });
  const later = await during(mixed, () => shop.run());
  assert.ok(later.asked.includes("dead 480") && later.asked.includes("smallonly 960"));
  assert.ok(!later.asked.some((a) => a.startsWith("ok1 960")));
  // A small one that is missing is asked for in three deploys before it has to wait that long.
  shop.index((i) => { assert.equal(i["512481045_dead"].misses, 2); for (const e of Object.values(i)) if (e.missedAt) e.missedAt = new Date(Date.now() - 21 * 3_600_000).toISOString(); });
  const third = await during(mixed, () => shop.run());
  assert.deepEqual([third.asked.includes("dead 480"), third.asked.includes("smallonly 960")], [true, false]);
  shop.index((i) => { for (const e of Object.values(i)) if (e.missedAt) { e.misses = 4; e.missedAt = new Date(Date.now() - 21 * 3_600_000).toISOString(); } });
  assert.deepEqual((await during(mixed, () => shop.run())).asked, []);
});

await test("a photo that recovers is taken, and its bad record is gone", async () => {
  shop.index((i) => { i["512481045_smallonly"].missedAt = "2020-01-01T00:00:00Z"; i["512481045_dead"].missedAt = "2020-01-01T00:00:00Z"; });
  await during(well, () => shop.run());
  assert.ok(shop.list().includes("dead"));
  const index = shop.index();
  assert.deepEqual([index["512481045_dead"].misses, index["512481045_smallonly"].misses], [undefined, undefined]);
});

await test("a product that left the list keeps its small copy, in the list for managers, for a year", async () => {
  const before = shop.list();
  shop.sell([P("ok1")]);
  const { asked } = await during(() => 546, () => shop.run());
  assert.deepEqual(asked, []);
  assert.deepEqual([shop.list(), shop.files("public/pimg/960")], [["ok1"], ["ok1.webp"]]);
  assert.deepEqual(shop.offList(), before.filter((k) => k !== "ok1").map((k) => `${k.replace(/-$/, "")}-`), "only small ones");
  assert.ok(existsSync(shop.pub(480, "flaky.webp")));
  // On sale again: both sizes at once, without a question. (This is how 56 products had no photo on 27 December.)
  shop.sell([P("ok1"), P("flaky")]);
  const back = await during(() => 502, () => shop.run());
  assert.deepEqual([back.asked, shop.list()], [[], ["flaky", "ok1"]]);
  assert.equal(shop.index()["512481045_flaky"].gone, undefined);
  // The big one goes after a month, everything after a year.
  shop.sell([P("ok1")]);
  await during(well, () => shop.run());
  const ago = (days) => shop.index((i) => { for (const e of Object.values(i)) if (e.gone) e.gone = new Date(Date.now() - days * 86_400_000).toISOString(); });
  ago(31);
  await during(well, () => shop.run());
  assert.ok(shop.offList().includes("flaky-"));
  assert.deepEqual(shop.files(".pimg-cache/960"), ["ok1.webp"]);
  ago(366);
  await during(well, () => shop.run());
  assert.deepEqual([shop.offList(), shop.files("public/pimg/480"), shop.files(".pimg-cache/480"), shop.files(".pimg-cache/960")], [[], ["ok1.webp"], ["ok1.jpg", "ok1.webp"], ["ok1.webp"]]);
});

await test("a photo that was turned or replaced leaves no old copy behind", async () => {
  const site = makeSite([P("a"), { id: "up", picture_link: UPLOAD }]);
  await during(mixed, () => site.run());
  site.sell([P("a", 180), { id: "up", picture_link: UPLOAD.replace("1795700000000", "1795800000000") }]);
  await during(mixed, () => site.run());
  assert.deepEqual([site.list(), site.offList()], [["a_r180", `site_${UPLOAD_ID}_1795800000000`], []]);
});

await test("old copies: the same bytes cost one request, a replaced photo changes in both sizes", async () => {
  const site = makeSite([P("same"), P("new"), P("young")]);
  await during(well, () => site.run());
  const old = () => site.index((i) => { for (const [k, e] of Object.entries(i)) if (!k.endsWith("young")) e.at = "2020-01-01T00:00:00Z"; });
  old();
  const now = (id, width) => picture(width, id === "new" ? 3 : 1);
  const { result, asked } = await during(now, () => site.run());
  assert.deepEqual([...asked].sort(), ["new 480", "new 960", "same 480"]);
  assert.deepEqual([result.refreshed, result.replaced, result.big], [2, 1, 1]);
  for (const [width, toy] of [[480, 3], [960, 3]]) assert.ok(await script.alike(sharp, readFileSync(site.pub(width, "new.webp")), await picture(width, toy)), `${width} shows the new photo`);
  assert.ok(Date.now() - Date.parse(site.index()["512481045_same"].at) < 60_000);
  // Replaced, and the big one cannot be had now: better no big copy than the old toy.
  old();
  await during((id, width) => (width === 960 ? 546 : picture(width, id === "new" ? 4 : 1)), () => site.run());
  assert.deepEqual(site.list(), ["new-", "same", "young"]);
  // The deploy after a push looks at no old ones.
  old();
  assert.deepEqual((await during(now, () => site.run({ MIRROR_REFRESH_MAX: "0" }))).asked.filter((a) => a.endsWith("480")), []);
});

await test("the big photo shows another toy than the old small copy: the small one is fetched again", async () => {
  const site = makeSite([P("a"), P("b")]);
  await during((id, width) => (width === 960 ? 546 : picture(width, 1)), () => site.run());
  assert.deepEqual(site.list(), ["a-", "b-"]);
  site.index((i) => { for (const e of Object.values(i)) e.missedAt = "2020-01-01T00:00:00Z"; });
  // a was replaced in Rivhit meanwhile; b's big answer never fits.
  const { asked } = await during((id, width) => picture(width, id === "a" ? 5 : width === 960 ? 6 : 1), () => site.run());
  assert.deepEqual([...asked].sort(), ["a 480", "a 960", "b 480", "b 960"]);
  assert.deepEqual(site.list(), ["a", "b-"]);
  assert.ok(await script.alike(sharp, readFileSync(site.pub(480, "a.webp")), await picture(480, 5)));
});

await test("the cache of the old script: small photos are converted without one request for them", async () => {
  const site = makeSite([P("one"), P("two", 180), P("broken")]);
  const cache = join(site.root, ".pimg-cache", "480");
  mkdirSync(cache, { recursive: true });
  for (const k of ["one", "two_r180"]) writeFileSync(join(cache, `512481045_${k}.jpg`), await picture(480, 1));
  writeFileSync(join(cache, "512481045_broken.jpg"), (await picture(480, 1)).subarray(0, 3000));
  const at = new Date().toISOString();
  writeFileSync(join(cache, "index.json"), JSON.stringify({ "512481045_one": { at, bytes: 1 }, "512481045_two_r180": { at, bytes: 1 }, "512481045_broken": { at, bytes: 1 } }));
  const { result, asked } = await during(well, () => site.run());
  assert.equal(result.converted, 2);
  assert.deepEqual([...asked].sort(), ["broken 480", "broken 960", "one 960", "two 960 rot 180"], "only the damaged one is asked for again");
  assert.deepEqual(site.list(), ["broken", "one", "two_r180"]);
});

await test("a proxy that is down is left alone, and what we have is still published", async () => {
  const many = Array.from({ length: 60 }, (_, i) => P(`p${i}`));
  const site = makeSite(many.slice(0, 2));
  await during(well, () => site.run());
  site.sell(many);
  const { asked, said } = await during(() => 546, () => site.run());
  assert.ok(asked.length <= 10, `${asked.length} questions`); // it was 53 on 27 December, 15 s each
  assert.match(said, /warning::the photo proxy does not answer, Rivhit is probably down: 5[0-9] photos wait for the next deploy, all copies stay/);
  assert.deepEqual(site.list(), ["p0", "p1"]);
  assert.ok(Object.values(site.index()).every((e) => !e.misses), "not the fault of the photos");
  // 20 dead links are not a dead proxy: photos that worked before still do.
  await during((id, width) => (Number(id.slice(1)) > 1 && Number(id.slice(1)) < 22 ? 546 : picture(width, 1)), () => site.run());
  assert.equal(site.list().length, 40);
});

await test("a dead proxy that answers slowly: noticed after two rounds, uploaded photos still come", async () => {
  const site = makeSite([P("a"), P("b")]);
  await during(well, () => site.run());
  site.sell([P("a"), P("b"), ...Array.from({ length: 30 }, (_, i) => P(`n${i}`)), { id: "up", picture_link: UPLOAD }]);
  const slow = async (id) => { if (id.endsWith(".jpg")) return draw(7).jpeg().toBuffer(); await new Promise((ok) => setTimeout(ok, 300)); return 502; };
  const { result, asked } = await during(slow, () => site.run());
  assert.equal(result.proxyDown, true);
  // First photos, twice the known good ones, and what was on its way: with 15 s per answer about 45 s.
  assert.ok(asked.filter((a) => a.startsWith("n")).length <= 5, asked.join());
  assert.deepEqual(site.list(), ["a", "b", `site_${UPLOAD_ID}_1795700000000`]);
  const next = await during(well, () => site.run());
  assert.equal(next.result.published, 33, "the next deploy asks for all of them again");
});

await test("without one good photo to compare with, 20 failures in a row end the run", async () => {
  const site = makeSite(Array.from({ length: 60 }, (_, i) => P(`p${i}`)));
  const { asked, said } = await during(() => 546, () => site.run());
  assert.ok([20, 21].includes(new Set(asked).size), "one more can be on its way");
  assert.match(said, /warning::the photo proxy failed for 20 photos in a row/);
});

await test("no good photo to compare with, and not one answer: the run ends after a while of silence", async () => {
  const site = makeSite(Array.from({ length: 60 }, (_, i) => P(`p${i}`)));
  const { asked, result } = await during(async () => { await new Promise((ok) => setTimeout(ok, 100)); return 502; }, () => site.run({ MIRROR_QUIET_MS: "250" }));
  assert.equal(result.proxyDown, true);
  assert.ok(new Set(asked).size <= 9, `${new Set(asked).size} photos`);
});

/** The live site: what another machine published. Its address is under the fake server. */
const liveOf = (site, id) => {
  const f = /^\/live\/pimg\/(480|960)\/(.+)$/.exec(id);
  const path = f && join(site.root, "public", "pimg", f[1], f[2]);
  return path && existsSync(path) ? readFileSync(path) : 404;
};
await test("the cache is gone and Rivhit is down: every copy comes back from the live site", async () => {
  const goods = [P("a"), P("b", 180), P("c"), { id: "up", picture_link: UPLOAD }];
  const old = makeSite(goods);
  await during(mixed, () => old.run());
  const site = makeSite([...goods, P("new1"), P("new2"), P("new3")]);
  proxy.live = (path) => liveOf(old, path);
  const output = join(site.root, "output");
  const { result, asked } = await during(() => 502, () => site.run({ MIRROR_LIVE_BASE: `${proxy.base}/live/`, GITHUB_OUTPUT: output }));
  assert.deepEqual([site.list(), result.fromLiveSite, result.published, result.publishedBig], [old.list(), 4, 4, 4]);
  for (const width of [480, 960]) for (const f of old.files(`public/pimg/${width}`)) assert.ok(readFileSync(site.pub(width, f)).equals(readFileSync(old.pub(width, f))), f);
  assert.ok(asked.length <= 12, `${asked.length} questions to the dead proxy`);
  assert.equal(readFileSync(output, "utf8").trim().split("\n").pop(), "at_risk=no", "new photos that nobody has are no risk");
  // A second look finds the same bytes: the big copy stays.
  site.index((i) => { for (const e of Object.values(i)) e.at = "2020-01-01T00:00:00Z"; });
  site.sell(goods);
  const again = await during(mixed, () => site.run({ MIRROR_LIVE_BASE: `${proxy.base}/live` }));
  assert.deepEqual([again.result.refreshed, again.result.replaced, again.result.fromLiveSite], [3, 0, 0]);
});

await test("a photo that only Rivhit has, and Rivhit is down: its small old picture is shown, until the real one comes", async () => {
  const site = makeSite([P("a"), P("old", 180), P("none")]);
  mkdirSync(join(site.root, "scripts", "kept-photos"));
  const small = await sharp(await draw(5).jpeg().toBuffer()).resize(120).webp().toBuffer();
  writeFileSync(join(site.root, "scripts", "kept-photos", "512481045_old_r180.webp"), small);
  proxy.live = () => small; // the site that is live shows the same old picture: it must not come back as a real copy
  const first = await during((id, width) => (id === "a" ? picture(width, 1) : 502), () => site.run({ MIRROR_LIVE_BASE: `${proxy.base}/live` }));
  assert.ok(site.list().includes("old_r180-"), String(site.list()));
  assert.equal(first.result.publishedKept, 1);
  assert.ok(readFileSync(site.pub(480, "old_r180.webp")).equals(small));
  site.index((i) => { for (const k of Object.keys(i)) { delete i[k].misses; delete i[k].missedAt; } });
  const then = await during(well, () => site.run());
  assert.equal(then.result.publishedKept, 0);
  assert.ok(site.list().includes("old_r180"), String(site.list()));
  assert.ok(!readFileSync(site.pub(480, "old_r180.webp")).equals(small));
});

await test("the live site gives an older toy, half a file or a web page: not taken", async () => {
  const old = makeSite([P("a"), P("b"), P("c")]);
  await during(well, () => old.run());
  const site = makeSite([P("a"), P("b"), P("c")]);
  await during((id, width) => (width === 960 ? 546 : picture(width, 5)), () => site.run()); // the photos were replaced
  site.index((i) => { delete i["512481045_b"]; delete i["512481045_c"]; });
  proxy.live = (path) => (path.endsWith("b.webp") ? readFileSync(old.pub(480, "b.webp")).subarray(0, 900) : path.endsWith("c.webp") ? Buffer.from("<html></html>") : liveOf(old, path));
  const { result } = await during(() => 502, () => site.run({ MIRROR_LIVE_BASE: `${proxy.base}/live` }));
  assert.deepEqual([site.list(), result.fromLiveSite], [["a-"], 0]);
});

await test("cache gone and the live site silent: the workflow is told not to publish; one missing photo is no reason", async () => {
  const goods = Array.from({ length: 8 }, (_, i) => P(`p${i}`));
  const last = (file) => readFileSync(file, "utf8").trim().split("\n").pop();
  proxy.live = () => 503;
  const empty = makeSite(goods);
  const risky = await during(() => 502, () => empty.run({ MIRROR_LIVE_BASE: `${proxy.base}/live`, GITHUB_OUTPUT: join(empty.root, "output") }));
  assert.deepEqual([risky.result.atRisk, last(join(empty.root, "output"))], [true, "at_risk=yes"]);
  // The proxy makes them all again: nothing is lost.
  empty.index((i) => { for (const e of Object.values(i)) e.missedAt = "2020-01-01T00:00:00Z"; });
  const healed = await during(well, () => empty.run({ MIRROR_LIVE_BASE: `${proxy.base}/live`, GITHUB_OUTPUT: join(empty.root, "output") }));
  assert.deepEqual([healed.result.published, last(join(empty.root, "output"))], [8, "at_risk=no"]);
  empty.sell([...goods, P("new")]);
  await during(() => 502, () => empty.run({ MIRROR_LIVE_BASE: `${proxy.base}/live`, GITHUB_OUTPUT: join(empty.root, "output") }));
  assert.equal(last(join(empty.root, "output")), "at_risk=no");
  proxy.live = null;
});

await test("a few dead links in a row are not a dead proxy", async () => {
  const site = makeSite([...Array.from({ length: 19 }, (_, i) => P(`gone${i}`)), P("ok1"), P("ok2")]);
  await during((id, width) => (id.startsWith("gone") ? 502 : picture(width, 1)), () => site.run());
  assert.deepEqual(site.list(), ["ok1", "ok2"]);
});

await test("a photo that died once is tried again soon, before the rest of its kind", async () => {
  const site = makeSite([P("old1"), P("old2"), P("old3")]);
  await during((id, width) => (width === 960 ? 546 : picture(width, 1)), () => site.run());
  site.index((i) => { for (const e of Object.values(i)) e.missedAt = "2020-01-01T00:00:00Z"; });
  site.sell([P("old1"), P("old2"), P("old3"), P("fresh")]);
  const once = async (id, width, times) => { await new Promise((ok) => setTimeout(ok, 150)); return times === 1 && ["fresh", "old1"].includes(id) && !(id === "fresh" && width === 960) ? 546 : picture(width, 1); };
  const { asked } = await during(once, () => site.run({ MIRROR_CONCURRENCY: "1", MIRROR_RETRY_MS: "50" }));
  assert.deepEqual(asked, ["fresh 480", "old1 960", "fresh 480", "fresh 960", "old1 960", "old2 960", "old3 960"], "the new product first of all, then the list from the top");
  assert.deepEqual(site.list(), ["fresh", "old1", "old2", "old3"]);
});

await test("a proxy that never answers: ends on time, with everything it had", async () => {
  const site = makeSite([P("ok1")]);
  await during(well, () => site.run());
  site.sell([P("ok1"), P("slow1"), P("slow2"), P("slow3")]);
  const t0 = Date.now();
  await during(() => undefined, () => site.run({ MIRROR_BUDGET_SEC: "1" }));
  assert.ok(Date.now() - t0 < 2500, `${Date.now() - t0} ms`);
  assert.deepEqual(site.list(), ["ok1"]);
  assert.equal(site.index()["512481045_slow1"], undefined, "running out of time is not the photo's fault");
});

await test("big photos have their own, shorter time; missing small ones go on", async () => {
  const site = makeSite([P("a"), P("b"), P("c"), P("d")]);
  const slowly = async (id, width) => { await new Promise((ok) => setTimeout(ok, 250)); return well(id, width); };
  const { result } = await during(slowly, () => site.run({ MIRROR_BIG_SEC: "0.1" }));
  assert.equal(proxy.most, 2, "requests at the same time");
  assert.deepEqual(site.list(), ["a-", "b-", "c-", "d-"]);
  assert.equal(result.leftForNextTime, 4);
  // Dying once just before the time is up is no reason to rest for a day.
  // The time starts before the script has read its files: long enough that a machine that stands still for a moment does not use it up.
  const { asked } = await during(async () => { await new Promise((ok) => setTimeout(ok, 2100)); return 546; }, () => site.run({ MIRROR_BIG_SEC: "2" }));
  assert.deepEqual(asked, ["a 960", "b 960"]);
  await during(well, () => site.run());
  assert.deepEqual(site.list(), ["a", "b", "c", "d"]);
});

await test("a run that is killed in the middle leaves a complete older set", async () => {
  const site = makeSite([P("ok1")]);
  await during(well, () => site.run());
  rmSync(join(site.root, "public"), { recursive: true }); // a new checkout: only the cache is there
  writeFileSync(join(site.root, "lib", "imageMirror.data.ts"), "// header\nexport const MIRRORED_480: string = \"\";\n");
  site.sell([P("ok1"), P("slow")]);
  let seen;
  await during((id) => { if (id === "slow") seen ??= [site.list(), site.files("public/pimg/480"), site.files("public/pimg/960")]; return 546; }, () => site.run());
  assert.deepEqual(seen, [["ok1"], ["ok1.webp"], ["ok1.webp"]], "published before the first question");
});

await test("size limit: big photos stop, small ones never do", async () => {
  const site = makeSite([P("a"), P("b"), P("c")]);
  const { result, said } = await during(well, () => site.run({ MIRROR_MAX_MB: "0.001" }));
  assert.deepEqual(site.list(), ["a-", "b-", "c-"]);
  assert.deepEqual([result.publishedBig, site.files("public/pimg/960")], [0, []]);
  assert.match(said, /warning::the photos reached 0 MB: 3 big ones stay on the proxy/);
});

await test("flag off: small JPEG files byte for byte, and no question for a big one", async () => {
  const site = makeSite([P("ok1"), P("html"), { id: "up", picture_link: UPLOAD }], { flag: false });
  const { asked } = await during(mixed, () => site.run());
  assert.deepEqual(asked, ["ok1 480", "html 480"]);
  assert.deepEqual([site.list(), site.files("public/pimg/480"), site.files("public/pimg/960")], [["ok1*"], ["ok1.jpg"], []]);
  assert.ok(readFileSync(site.pub(480, "ok1.jpg")).equals(await picture(480, 1)));
});

await test("no sharp on the machine: the same, with one warning", async () => {
  const hooks = registerHooks({ resolve: (name, context, next) => { if (name === "sharp") throw new Error("Cannot find package 'sharp'"); return next(name, context); } });
  try {
    const site = makeSite([P("ok1")]);
    const { asked, said } = await during(well, () => site.run());
    assert.deepEqual(asked, ["ok1 480"]);
    assert.deepEqual([site.list(), site.files("public/pimg/480")], [["ok1*"], ["ok1.jpg"]]);
    assert.match(said, /warning::sharp is not usable/);
  } finally { hooks.deregister(); }
});

await test("a broken index file or no products at all are not a reason to fail", async () => {
  const site = makeSite([P("ok1")]);
  mkdirSync(join(site.root, ".pimg-cache", "480"), { recursive: true });
  writeFileSync(join(site.root, ".pimg-cache", "480", "index.json"), "{ half a fi");
  await during(well, () => site.run());
  assert.deepEqual(site.list(), ["ok1"]);
  site.sell([]);
  await during(well, () => site.run());
  assert.deepEqual([site.list(), site.files("public/pimg/480"), site.files("public/pimg/960")], [["ok1"], ["ok1.webp"], ["ok1.webp"]]);
});

await test("smoke-test mode does the whole work and writes nothing", async () => {
  for (const value of ["5", "not-a-number"]) {
    const site = makeSite([P("ok1")]);
    const before = readdirSync(site.root).sort();
    const { result, asked } = await during(well, () => site.run({ MIRROR_SAMPLE: value }));
    assert.deepEqual([result.downloaded, result.big, asked], [1, 1, ["ok1 480", "ok1 960"]]);
    assert.ok(result.averageKB.big > 0);
    assert.deepEqual(readdirSync(site.root).sort(), before, "no .pimg-cache, no public/");
    assert.deepEqual(site.list(), []);
  }
});

server.close();
server.closeAllConnections();
rmSync(temp, { recursive: true, force: true });
console.log(`\n${n} imageMirror tests passed`);
