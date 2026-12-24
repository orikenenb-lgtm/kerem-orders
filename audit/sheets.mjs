// Temporary, never merged. Contact sheets of all product photos, as the shop
// shows them, so that every one can be looked at. Only public data: the list a
// guest gets, and the files of the site. Every product has a running number.
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { SUPABASE_KEY, SUPABASE_URL } from "../landing/lib/supabaseUrl.ts";
import { mirrorKeyFor, proxyUrlFor } from "../landing/scripts/mirror-images.mjs";
const sharp = createRequire(new URL("../landing/package.json", import.meta.url))("sharp");

const SITE = "https://orikenenb-lgtm.github.io/kerem-orders/pimg/480/";
const COLS = 4, ROWS = 4, W = 380, H = 380, LABEL = 28;
const out = new URL("./out/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });

const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/catalog_public_snapshot`, { method: "POST", headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" }, body: "{}" });
const { products } = await r.json();
products.sort((a, b) => (a.id < b.id ? -1 : 1));
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const get = async (url) => {
  const a = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!a.ok || !/^image\//.test(a.headers.get("content-type") ?? "")) throw new Error(`${a.status}`);
  return Buffer.from(await a.arrayBuffer());
};
const items = products.map((p, i) => ({ n: i + 1, id: p.id, from: "", link: !!p.picture_link, size: "" }));
const pics = new Array(products.length);
async function one(i) {
  const p = products[i], it = items[i];
  if (!p.picture_link) { it.from = "no link"; return; }
  const key = mirrorKeyFor(p.picture_link, p.rotation_override ?? 0);
  if (key) for (const ext of ["webp", "jpg"]) try { pics[i] = await get(`${SITE}${key}.${ext}`); it.from = `site ${ext}`; return; } catch { /* the next one */ }
  const url = key ? proxyUrlFor(p.picture_link, p.rotation_override ?? 0) : p.picture_link;
  for (let t = 0; t < 3; t++) try { pics[i] = await get(url); it.from = key ? "proxy" : "upload"; return; } catch (e) { it.from = `failed ${e.message}`; await wait(2000); }
}
let next = 0;
await Promise.all(Array.from({ length: 6 }, async () => { while (next < products.length) await one(next++); }));

const per = COLS * ROWS;
for (let s = 0; s * per < products.length; s++) {
  const cells = [];
  for (let k = 0; k < per && s * per + k < products.length; k++) {
    const i = s * per + k, x = (k % COLS) * W, y = Math.floor(k / COLS) * (H + LABEL);
    if (pics[i]) {
      const m = await sharp(pics[i]).metadata();
      items[i].size = `${m.width}x${m.height}`;
      const img = await sharp(pics[i]).resize(W - 8, H - 8, { fit: "inside" }).toBuffer({ resolveWithObject: true });
      cells.push({ input: img.data, left: x + Math.round((W - img.info.width) / 2), top: y + LABEL + Math.round((H - img.info.height) / 2) });
    }
    const text = `${items[i].n}${pics[i] ? "" : "  " + items[i].from}`;
    cells.push({ input: Buffer.from(`<svg width="${W}" height="${LABEL}"><rect width="${W}" height="${LABEL}" fill="#222"/><text x="${W / 2}" y="21" font-family="DejaVu Sans, sans-serif" font-size="20" font-weight="700" fill="#fff" text-anchor="middle">${text}</text></svg>`), left: x, top: y });
  }
  await sharp({ create: { width: COLS * W, height: ROWS * (H + LABEL), channels: 3, background: "#ffffff" } }).composite(cells).jpeg({ quality: 82 }).toFile(`${out}sheet-${String(s + 1).padStart(2, "0")}.jpg`);
}
writeFileSync(`${out}index.json`, JSON.stringify(items));
const count = {}; for (const i of items) count[i.from] = (count[i.from] ?? 0) + 1;
console.log(products.length, "products", count);
