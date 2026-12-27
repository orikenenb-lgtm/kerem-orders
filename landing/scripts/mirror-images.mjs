// Deploy-time copies of the product photos. See lib/imageMirror.ts for the why.
//
//   node scripts/mirror-images.mjs
//
// 1. Reads the PUBLIC product list (catalog_public: the same anon RPC the
//    public /view catalogue and the /p/ pages already use; nothing private).
// 2. .pimg-cache/ (kept between deploys by actions/cache) holds what earlier
//    runs fetched. GitHub may drop that cache whenever it likes, and a proxy that
//    is down cannot make the photos again: what is missing here and stands on the
//    live site is taken from there first (MIRROR_LIVE_BASE).
//      480/<key>.jpg    the proxy's own small picture, byte for byte
//      480/<key>.webp   the same picture, made here; about half the bytes
//      960/<key>.webp   made here from the proxy's big picture
//      480/index.json   when each one was fetched, and what failed
//    Only what is missing is asked for: new small photos first, then missing
//    big ones, then a second look at a few old ones.
//    The small copy of a product that left the public list stays for a year, in
//    a list of its own (lib/imageMirror.off.data.ts): managers go on meeting it
//    (finished products, old orders), and a group that is shown again has its
//    photos at once.
// 3. Publishes to public/pimg/ and writes the list lib/imageMirror.data.ts:
//    once before the first download, so a run that is cut off still ships
//    everything it had, and once at the end.
//
// The pictures come from the PROXY and not from Rivhit's originals: the proxy
// turns phone photos the wrong way and the saved rotations make up for exactly
// that (supabase/functions/detect-orientation/lib.ts). Its pixels are the ones
// people see on the site today.
//
// Photos the manager uploaded (Supabase Storage) are fetched once, as they are.
//
// Gentle on the proxy, which serves customers at the same time: 2 requests at
// a time, at most 3 tries per photo, a total time budget. When two photos in a
// row fail, it asks for photos that worked before: if those fail too, the proxy
// (or Rivhit behind it) is down, and the run goes on without it, in less than a
// minute. That is not the fault of the photos: they are asked for again in the
// next deploy. A photo that failed by itself rests for a day, then two, up to a
// week, so a dead link does not cost time in every deploy.
//
// NEVER fails the deploy: whatever goes wrong, it publishes the photos it has.
// Every photo without a static copy keeps using the proxy exactly as before.
// One case it reports to the workflow (at_risk=yes): the cache is gone and the
// live site did not answer. A site built then would replace the only copies that
// are left, so the workflow stops before the build.
//
// Env (all optional):
//   MIRROR_BUDGET_SEC   everything stops after this              (default 720)
//   MIRROR_BIG_SEC      big photos and second looks stop after this, missing
//                       small ones go on         (default MIRROR_BUDGET_SEC)
//   MIRROR_CONCURRENCY  requests at the same time                  (default 2)
//   MIRROR_REFRESH_DAYS copies older than this are looked at again (default 14)
//   MIRROR_REFRESH_MAX  at most this many of them per run         (default 40)
//     → with the daily rebuild every copy is compared with Rivhit about every
//       3 weeks, so a photo replaced there under the same id is current again
//       within that time.
//   MIRROR_MAX_MB       no big photos past this total size       (default 250)
//   MIRROR_LIVE_BASE    address of the live site; without it nothing is taken from there
//   MIRROR_SAMPLE=N     only the first N products, writes nothing (CI smoke test)
//   KEREM_PUBLIC_PRODUCTS_FIXTURE  read products from a JSON file (local tests)
//   MIRROR_ROOT, MIRROR_PROXY_BASE, MIRROR_RETRY_MS, MIRROR_QUIET_MS  local tests only
//
// The Pages limit is 1 GB for the whole site.

import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
// Node reads these two as they are (it drops the types).
import { featureFlags } from "../lib/featureFlags.ts";
import { SUPABASE_KEY, SUPABASE_URL } from "../lib/supabaseUrl.ts";

// MIRROR_ROOT: run against a temp copy instead of landing/.
const ROOT = process.env.MIRROR_ROOT || join(dirname(fileURLToPath(import.meta.url)), "..");
const SMALL = 480;
const BIG = 960;
const QUALITY = { [SMALL]: 75, [BIG]: 78 };
/** Copies of products that left the public list: how many, and how long (the big ones only in the cache, for a group that comes back). */
const OFF_MOST = 1500, OFF_DAYS = 365, OFF_BIG_DAYS = 30;
const MAX_BYTES = 12 * 1024 * 1024; // the proxy refuses originals over 10 MB
const RIVHIT_PREFIX = "https://api.rivhit.co.il/online/FileService.svc/getItemPic/";
const SITE_PHOTO = /^\/storage\/v1\/object\/public\/product-photos\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9]{10,16})\.jpg$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- keys and URLs: must match lib/imageMirror.ts and lib/images.ts --------
// (tests/imageMirror.test.mjs asserts all of them on a table of links)
export function normRot(rot) {
  const deg = Number(rot);
  return Number.isFinite(deg) ? ((Math.round(deg) % 360) + 360) % 360 : 0;
}
/** [product id, time] of a photo in this project's own bucket, else null. */
function sitePhoto(link) {
  let u;
  try { u = new URL(link); } catch { return null; }
  return u.origin === new URL(SUPABASE_URL).origin && !u.username && !u.password && !u.search && !u.hash ? SITE_PHOTO.exec(u.pathname)?.slice(1) ?? null : null;
}
export function mirrorKeyFor(pictureLink, rot = 0) {
  const link = (pictureLink || "").trim();
  const site = sitePhoto(link);
  if (site) return `site_${site[0]}_${site[1]}`;
  if (!link.startsWith(RIVHIT_PREFIX)) return "";
  const m = /^([0-9]{1,20})\/([A-Za-z0-9]{1,64})$/.exec(link.slice(RIVHIT_PREFIX.length));
  if (!m) return "";
  const r = normRot(rot);
  return `${m[1]}_${m[2]}${r ? `_r${r}` : ""}`;
}
export function proxyUrlFor(pictureLink, rot = 0, base = SUPABASE_URL, width = SMALL) {
  const r = normRot(rot);
  return `${base}/functions/v1/rivhit-img?u=${encodeURIComponent(pictureLink)}&w=${width}&v=2${r ? `&rot=${r}` : ""}`;
}

// ---- the product list --------------------------------------------------------
async function rpc(name, body, stop) {
  let last;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
        method: "POST",
        headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.any([AbortSignal.timeout(20_000), stop]),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      last = e;
      if (stop.aborted) break;
      if (attempt < 3) await sleep(2000 * attempt);
    }
  }
  throw new Error(`${name} failed (${last?.message ?? last})`);
}
async function publicProducts(stop) {
  const fixture = process.env.KEREM_PUBLIC_PRODUCTS_FIXTURE;
  if (fixture) return JSON.parse(readFileSync(fixture, "utf8")).products;
  const byId = new Map();
  let total = 0;
  for (let pass = 1; pass <= 3; pass++) {
    for (let off = 0; ; off += 60) {
      const rows = await rpc("catalog_public", { q: null, cat: "all", lim: 60, off }, stop);
      for (const r of rows) {
        total = Math.max(total, Number(r.total) || 0);
        byId.set(r.id, { id: r.id, picture_link: r.picture_link, rotation_override: r.rotation_override ?? null });
      }
      if (rows.length < 60 || off > 20_000) break;
    }
    if (byId.size >= total) break;
  }
  return [...byId.values()];
}

// ---- one request -------------------------------------------------------------
/** Why there is no picture. `again`: another try in this run can help. */
class Miss extends Error {
  constructor(why, again = false) { super(why); this.again = again; }
}
async function ask(url, stop, patience = 25_000) {
  let r;
  try {
    r = await fetch(url, { signal: AbortSignal.any([AbortSignal.timeout(patience), stop]) });
    // 546 is how a proxy worker dies of its memory limit: worth another try.
    if (!r.ok) throw new Miss(`http-${r.status}`, r.status >= 500 || r.status === 429);
    const parts = [];
    let size = 0;
    for await (const part of r.body) {
      size += part.length;
      if (size > MAX_BYTES) throw new Miss("too-big");
      parts.push(part);
    }
    return { buf: Buffer.concat(parts), type: r.headers.get("content-type") || "" };
  } catch (e) {
    void r?.body?.cancel().catch(() => {});
    if (e instanceof Miss) throw e;
    if (stop.aborted) throw new Miss("budget");
    throw new Miss(e?.name === "TimeoutError" ? "timeout" : "network", true);
  }
}

// ---- pictures ----------------------------------------------------------------
/** The encoder that Next brings along (an optional package of it), or null. */
async function loadSharp() {
  try {
    const { default: sharp } = await import("sharp");
    // A broken installation must not look like 700 broken photos.
    await sharp({ create: { width: 8, height: 8, channels: 3, background: "#fff" } }).webp().toBuffer();
    return sharp;
  } catch (e) {
    console.warn(`::warning::sharp is not usable (${e?.message ?? e}): small photos stay JPEG, big ones use the proxy`);
    return null;
  }
}
/** Without an encoder: is this a JPEG of a sane size? */
export function isGoodJpeg(buf, contentType) {
  return (
    /^image\/jpeg\b/i.test(contentType || "") &&
    buf.length >= 2_000 &&
    buf.length <= 900_000 &&
    buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
  );
}
/** What a browser would show for these bytes, at most `width` pixels wide.
 *  Decodes every pixel, so a damaged file ends here and not on the site. */
function toWebp(sharp, buf, width) {
  // "error" refuses a file that is cut off. "warning" would refuse harmless oddities as well, in all photos at once if the proxy's encoder has one.
  return sharp(buf, { failOn: "error", limitInputPixels: 50_000_000 })
    .autoOrient()
    .resize({ width, withoutEnlargement: true })
    // WebP keeps half the colour resolution. smartSubsample: without it yellow
    // print on a blue box turns pale.
    .webp({ quality: QUALITY[width], effort: 6, smartSubsample: true })
    .toBuffer();
}
/** Do two pictures show the same thing, whatever their sizes? As 24 x 24 greys
 *  the small and the big copy of one photo differ by 1-2 of 255; a tilt, a
 *  crop, other light or another toy by 9 and more. */
export async function alike(sharp, a, b) {
  const [x, y] = await Promise.all([a, b].map(async (buf) => {
    const { autoOrient: { width, height } } = await sharp(buf).metadata();
    return { ratio: width / height, tiny: await sharp(buf, { failOn: "error" }).autoOrient().greyscale().resize(24, 24, { fit: "fill", fastShrinkOnLoad: false }).raw().toBuffer() };
  }));
  const off = x.tiny.reduce((sum, v, i) => sum + Math.abs(v - y.tiny[i]), 0) / x.tiny.length;
  return Math.abs(x.ratio / y.ratio - 1) < 0.02 && off < 5;
}

// ---- main ----------------------------------------------------------------------
export async function main() {
  const budgetSec = Number(process.env.MIRROR_BUDGET_SEC || 720);
  const bigSec = Math.min(budgetSec, Number(process.env.MIRROR_BIG_SEC || budgetSec));
  const workers = Math.max(1, Number(process.env.MIRROR_CONCURRENCY || 2));
  const refreshDays = Number(process.env.MIRROR_REFRESH_DAYS || 14);
  const refreshMax = Number(process.env.MIRROR_REFRESH_MAX || 40);
  const maxBytes = Number(process.env.MIRROR_MAX_MB || 250) * 1024 * 1024;
  const retryMs = Number(process.env.MIRROR_RETRY_MS || 3000);
  const quietMs = Number(process.env.MIRROR_QUIET_MS || 45_000);
  // Any non-empty MIRROR_SAMPLE means "smoke test, write nothing": even a
  // malformed value can never fall through to a full run that writes files.
  const sampleRaw = (process.env.MIRROR_SAMPLE || "").trim();
  const sample = sampleRaw ? Math.max(1, Math.floor(Number(sampleRaw)) || 12) : 0;
  const base = process.env.MIRROR_PROXY_BASE || SUPABASE_URL;
  const live = sample ? "" : (process.env.MIRROR_LIVE_BASE || "").replace(/\/+$/, "");
  const stop = AbortSignal.timeout(budgetSec * 1000);
  const now = Date.now();

  const sharp = featureFlags.ff_fast_photos ? await loadSharp() : null;
  let products = [], why = "it is empty";
  try { products = await publicProducts(stop); } catch (e) { if (sample) throw e; why = e?.message ?? String(e); }
  if (sample) products = products.slice(0, sample);

  /** key → where it comes from. In the order of the site's lists, so the first screens get their big photos first. */
  const wanted = new Map();
  let notMirrorable = 0;
  for (const p of products) {
    const key = mirrorKeyFor(p.picture_link, p.rotation_override);
    const site = key.startsWith("site_");
    if (!key || (site && !sharp)) { notMirrorable++; continue; } // an upload is up to 1200 px and has no small version
    wanted.set(key, { link: p.picture_link.trim(), rot: normRot(p.rotation_override), site });
  }

  // ---- what earlier runs left
  const KEPT = join(ROOT, "scripts", "kept-photos");
  const cache = sample ? mkdtempSync(join(tmpdir(), "mirror-sample-")) : join(ROOT, ".pimg-cache");
  const file = (width, key, ext = "webp") => join(cache, String(width), `${key}.${ext}`);
  for (const width of [SMALL, BIG]) mkdirSync(join(cache, String(width)), { recursive: true });
  const indexFile = join(cache, String(SMALL), "index.json");
  /** key → { at, bytes } of the last good fetch; { misses, missedAt } while it keeps failing. */
  let index = {};
  try { index = JSON.parse(readFileSync(indexFile, "utf8")) || {}; } catch { /* the first run, or a broken file */ }
  /** Write, then rename: a run killed in the middle never leaves half a file. */
  const save = (path, content) => { writeFileSync(`${path}.tmp`, content); renameSync(`${path}.tmp`, path); };
  const drop = (path) => rmSync(path, { force: true });
  const hasSmall = (key) => !!index[key]?.at && (existsSync(file(SMALL, key)) || existsSync(file(SMALL, key, "jpg")));
  const hasBig = (key) => existsSync(file(BIG, key));

  const stats = {
    products: products.length, mirrorable: wanted.size, notMirrorable, alreadyCached: [...wanted.keys()].filter(hasSmall).length,
    fromLiveSite: 0, atRisk: false, proxyDown: false, converted: 0, downloaded: 0, big: 0, refreshed: 0, replaced: 0, failed: {}, downloadMs: {}, downloadedKB: 0,
  };
  const times = [];

  // ---- one photo
  /** The proxy's picture of this photo, or the uploaded file itself. */
  async function take(key, width) {
    const { link, rot, site } = wanted.get(key);
    const t0 = Date.now();
    const { buf, type } = await ask(site ? link.replace(new URL(SUPABASE_URL).origin, base) : proxyUrlFor(link, rot, base, width), stop);
    times.push(Date.now() - t0);
    stats.downloadedKB += Math.round(buf.length / 1024);
    if (!sharp) {
      if (!isGoodJpeg(buf, type)) throw new Miss("not-a-photo");
      return { buf, own: true };
    }
    const m = await sharp(buf).metadata().catch(() => null);
    if (!m || !["jpeg", "png", "webp", "gif"].includes(m.format) || (m.pages ?? 1) > 1) throw new Miss("not-a-photo");
    // When the proxy cannot read a photo it passes the original through: not
    // resized, or with its EXIF tag, and WITHOUT the saved rotation. Browsers
    // show it the same way, so a copy is right only if nothing had to be turned.
    const own = !site && m.format === "jpeg" && !m.exif && m.width <= width;
    // (Nor if the photo has a tag that lays it down: the proxy obeys that one the wrong way round, the browser does not.)
    if (!own && !site && (rot || m.orientation >= 5)) throw new Miss("not-turned");
    return { buf, own };
  }
  const encode = (buf, width) => toWebp(sharp, buf, width).catch(() => { throw new Miss("damaged", true); });

  /** A new small copy, or a second look at an old one. */
  async function getSmall(key) {
    const { buf, own } = await take(key, SMALL);
    const small = sharp ? await encode(buf, SMALL) : null;
    const big = sharp && wanted.get(key).site ? await encode(buf, BIG) : null;
    const same = (path, content) => !!content && existsSync(path) && readFileSync(path).equals(content);
    // Other bytes than before = replaced in Rivhit under the same id. The big
    // copy shows the old photo then, and must go together with the small one.
    // (A copy that came back from the live site has no JPEG to compare with.)
    const replaced = hasSmall(key) && !same(file(SMALL, key, "jpg"), own ? buf : null) && !same(file(SMALL, key), small);
    if (replaced) { stats.replaced++; drop(file(BIG, key)); }
    if (own) save(file(SMALL, key, "jpg"), buf); else drop(file(SMALL, key, "jpg"));
    if (small) save(file(SMALL, key), small); else drop(file(SMALL, key));
    if (big) save(file(BIG, key), big);
    index[key] = { at: new Date().toISOString(), bytes: buf.length };
  }
  const smallCopy = (key) => readFileSync(existsSync(file(SMALL, key)) ? file(SMALL, key) : file(SMALL, key, "jpg"));
  async function getBig(key) {
    const { buf } = await take(key, BIG);
    const big = await encode(buf, BIG);
    // The small copy may be weeks old. If the photo was replaced since then,
    // the card would show one toy and the product page another.
    if (!(await alike(sharp, buf, smallCopy(key)))) {
      await getSmall(key);
      if (!(await alike(sharp, buf, smallCopy(key)))) throw new Miss("not-the-same-photo");
    }
    save(file(BIG, key), big);
    delete index[key].misses;
    delete index[key].missedAt;
  }

  // ---- what the live site has and this machine has not
  /** Photos of which nobody can say whether the live site has them. */
  const unsure = new Set();
  async function takeFromLive() {
    const jobs = [...wanted.keys()].filter((key) => !hasSmall(key) || (sharp && !hasBig(key)));
    // Not all evening for a site that does not answer.
    const enough = AbortSignal.any([stop, AbortSignal.timeout(150_000)]);
    let silent = 0;
    /** The file, null = the live site does not have it. */
    const get = async (width, key) => {
      for (let attempt = 1; ; attempt++) {
        try {
          const { buf } = await ask(`${live}/pimg/${width}/${key}.${sharp ? "webp" : "jpg"}`, enough, 15_000);
          silent = 0;
          return buf;
        } catch (e) {
          if (e.message === "http-404") { silent = 0; return null; }
          if (!e.again || attempt === 3 || enough.aborted || ++silent >= 24) throw e;
          await sleep(retryMs * attempt);
        }
      }
    };
    const whole = (buf) => (sharp ? sharp(buf, { failOn: "error" }).stats().then(() => true, () => false) : isGoodJpeg(buf, "image/jpeg"));
    await inParallel(jobs, 8, async (key) => {
      const had = hasSmall(key);
      try {
        if (enough.aborted || silent >= 24) throw new Miss("no-answer");
        if (!had) {
          if (existsSync(join(KEPT, `${key}.webp`))) return; // what the live site has may be just that old picture
          const small = await get(SMALL, key);
          if (!small || !(await whole(small))) return;
          save(file(SMALL, key, sharp ? "webp" : "jpg"), small);
          index[key] = { at: new Date().toISOString(), bytes: small.length };
          stats.fromLiveSite++;
        }
        const big = sharp && !hasBig(key) ? await get(BIG, key) : null;
        // The live site can be older than the small copy here, and show the toy that was there before.
        if (big && (await alike(sharp, big, smallCopy(key)).catch(() => false))) {
          save(file(BIG, key), big);
          delete index[key].misses;
          delete index[key].missedAt;
        }
      } catch {
        if (!hasSmall(key)) unsure.add(key);
      }
    });
    if (stats.fromLiveSite) save(indexFile, JSON.stringify(index));
  }
  /** Would this build take copies off the live site that exist nowhere else? */
  const tellRisk = () => {
    stats.atRisk = [...unsure].filter((key) => !hasSmall(key)).length > wanted.size / 4;
    sayRisk(stats.atRisk);
  };

  // ---- publishing
  function publish() {
    const out = (width) => join(ROOT, "public", "pimg", String(width));
    const kept = { [SMALL]: new Set(), [BIG]: new Set() };
    let total = 0;
    const put = (width, name) => {
      const from = join(cache, String(width), name);
      const size = statSync(from).size;
      if (width === BIG && total + size > maxBytes) return false;
      copyFileSync(from, join(out(width), name));
      kept[width].add(name);
      total += size;
      return true;
    };
    for (const width of [SMALL, BIG]) mkdirSync(out(width), { recursive: true });
    const mark = new Map(), off = [];
    for (const key of [...wanted.keys()].filter(hasSmall).sort()) {
      const webp = sharp && existsSync(file(SMALL, key));
      if (!webp && !existsSync(file(SMALL, key, "jpg"))) continue;
      put(SMALL, `${key}.${webp ? "webp" : "jpg"}`);
      // For a week after the first deploy, then away with it (about 30 MB): pages of the site before it are still open and ask for this name.
      if (webp && existsSync(file(SMALL, key, "jpg"))) put(SMALL, `${key}.jpg`);
      mark.set(key, webp ? "-" : "*");
    }
    // A photo that we have no copy of: a small old picture of it is better than none (KEPT, scripts/kept-photos/README.md).
    let old = 0;
    if (sharp) for (const key of wanted.keys()) if (!mark.has(key) && existsSync(join(KEPT, `${key}.webp`))) {
      copyFileSync(join(KEPT, `${key}.webp`), join(out(SMALL), `${key}.webp`));
      kept[SMALL].add(`${key}.webp`);
      mark.set(key, "-");
      old++;
    }
    let left = 0;
    for (const key of wanted.keys()) if (hasSmall(key) && mark.get(key) === "-" && hasBig(key)) { if (put(BIG, `${key}.webp`)) mark.set(key, ""); else left++; }
    if (left) console.warn(`::warning::the photos reached ${Math.round(maxBytes / 1024 / 1024)} MB: ${left} big ones stay on the proxy`);
    // Last, so that they never take the place of a photo that customers see.
    for (const key of Object.keys(index).filter((k) => index[k].gone && !wanted.has(k) && hasSmall(k)).sort()) {
      const webp = sharp && existsSync(file(SMALL, key));
      if ((!webp && !existsSync(file(SMALL, key, "jpg"))) || total > maxBytes) continue;
      put(SMALL, `${key}.${webp ? "webp" : "jpg"}`);
      off.push(key + (webp ? "-" : "*"));
    }
    // The lists first and the clean-up last: at no moment do they name a file that is not there.
    writeDataFile(join(ROOT, "lib", "imageMirror.data.ts"), "MIRRORED_480", [...mark].map(([key, m]) => key + m));
    writeDataFile(join(ROOT, "lib", "imageMirror.off.data.ts"), "MIRRORED_OFF", off);
    for (const width of [SMALL, BIG]) for (const f of readdirSync(out(width))) if (!kept[width].has(f)) drop(join(out(width), f));
    return { published: mark.size, publishedKept: old, publishedBig: kept[BIG].size, publishedOff: off.length, publishedMB: Math.round((total / 1024 / 1024) * 10) / 10 };
  }

  // ---- the work
  /** A photo that failed in the last runs: a day after the first time, up to a week (four hours less, the nightly build is not on the minute).
   *  A card photo that is still missing: half an hour the first three times, because often the proxy was ill and not the photo. */
  const resting = (key) => index[key]?.misses > 0 && now - Date.parse(index[key].missedAt) < (index[key].misses <= 3 && !hasSmall(key) ? 0.5 : Math.min(index[key].misses, 7) * 24 - 4) * 3_600_000;

  // No list, or an empty one (the build stops then): publish what is here, ask for nothing, forget nothing.
  if (!products.length && !sample) {
    for (const key of Object.keys(index)) if (!index[key].gone) wanted.set(key, {});
    Object.assign(stats, publish());
    sayRisk(!stats.published);
    console.warn(`::warning::no product list (${why}): the ${stats.published} photos of the last deploy are published again`);
    return stats;
  }

  try {
    if (sharp) {
      // Small photos that an earlier version of this script left as JPEG only.
      const old = [...wanted.keys()].filter((key) => hasSmall(key) && !existsSync(file(SMALL, key)));
      await inParallel(old, availableParallelism(), async (key) => {
        if (stop.aborted) return;
        try {
          const jpg = readFileSync(file(SMALL, key, "jpg"));
          save(file(SMALL, key), await toWebp(sharp, jpg, SMALL));
          stats.converted++;
        } catch {
          delete index[key]; // not a whole picture: fetch it again
        }
      });
    }
    if (!sample) {
      publish();
      if (live) await takeFromLive();
      if (stats.fromLiveSite) publish();
      tellRisk();
    }

    /** Does the proxy still give photos that it gave before? Two at a time, twice: a single one dies now and then. */
    async function proxyAnswers() {
      const good = [...wanted.keys()].filter((key) => !wanted.get(key).site && hasSmall(key) && !index[key].misses);
      if (good.length < 2) return null; // nothing to compare with
      for (let round = 0; round < 2; round++) {
        if (round) await sleep(retryMs);
        const at = Math.floor(Math.random() * good.length);
        const answers = await Promise.all([good[at], good[(at + 1) % good.length]].map((key) =>
          ask(proxyUrlFor(wanted.get(key).link, wanted.get(key).rot, base), stop, 12_000).then(() => true, (e) => !e.again)));
        if (answers.includes(true)) return true;
      }
      return false;
    }

    const keys = [...wanted.keys()].filter((key) => !resting(key));
    const age = (key) => now - Date.parse(index[key].at);
    // In this order: a new product must not wait for 600 big photos.
    const NEW = { rank: 0, get: getSmall, count: "downloaded" }, LARGE = { rank: 1, get: getBig, count: "big" }, OLD = { rank: 2, get: getSmall, count: "refreshed" };
    const jobs = [
      ...keys.filter((key) => !hasSmall(key)).map((key) => ({ ...NEW, key })),
      ...(sharp ? keys.filter((key) => hasSmall(key) && !hasBig(key)).map((key) => ({ ...LARGE, key })) : []),
      // Oldest first. An uploaded photo never changes: a new one gets a new name.
      ...keys.filter((key) => hasSmall(key) && !wanted.get(key).site && age(key) > refreshDays * 86_400_000)
        .sort((a, b) => age(b) - age(a)).slice(0, refreshMax).map((key) => ({ ...OLD, key })),
    ];
    /** To the front of its own kind: what was begun is finished first. */
    const add = (job) => { const at = jobs.findIndex((j) => j.rank >= job.rank); jobs.splice(at < 0 ? jobs.length : at, 0, job); };
    if (!sample) console.log(`mirror-images: ${wanted.size} photos, ${stats.alreadyCached} small and ${[...wanted.keys()].filter(hasBig).length} big ones from earlier; ${jobs.length} to fetch, at most ${bigSec} s (${budgetSec} s for missing small ones)`);

    let done = 0;
    const began = Date.now();
    /** Photos that failed since the last good answer. 20 of them: it is the proxy and not a photo (when there is no good photo to ask). */
    const sick = new Set();
    /** The question to the proxy that is on its way. Everybody waits for the answer. */
    let checking = null;
    let answeredAt = 0;
    let down = false;
    async function check() {
      // A few dead links together: do not ask for the good photos again and again.
      let answers = Date.now() - answeredAt < 30_000 || (await proxyAnswers());
      // No good photo to ask for. Then: not one answer in 45 s is a proxy that is down.
      const silence = answers === null && !times.length && sick.size >= 4 && Date.now() - began > quietMs;
      if (silence) answers = false;
      if (answers) { sick.clear(); if (Date.now() - answeredAt >= 30_000) answeredAt = Date.now(); }
      if (answers !== false || stop.aborted) return;
      down = stats.proxyDown = true;
      // Not their fault: the next deploy asks for them again. (After a mere silence nobody knows: they rest half an hour and let others go first.)
      for (const key of sick) if (silence) missed.add(key); else missed.delete(key);
      sick.clear();
    }
    /** Photos that used up their tries. */
    const missed = new Set();
    /** Is there time for it? And when the proxy is down: only an uploaded photo, which does not come through it. */
    const may = (j) => (j.rank === 0 || Date.now() < now + bigSec * 1000) && (!down || wanted.get(j.key).site);
    await Promise.all(Array.from({ length: workers }, async () => {
      while (!stop.aborted && sick.size < 20) {
        if (checking) await checking;
        const allowed = jobs.filter(may);
        if (!allowed.length) return;
        const job = allowed.find((j) => !(j.after > Date.now()));
        if (!job) { await sleep(Math.min(200, retryMs)); continue; }
        jobs.splice(jobs.indexOf(job), 1);
        const { key } = job;
        try {
          await job.get(key);
          sick.clear();
          stats[job.count]++;
          // A new photo, or a replaced one, still needs its big copy.
          if (sharp && job.get === getSmall && !hasBig(key)) add({ ...LARGE, key });
          if (++done % 25 === 0) save(indexFile, JSON.stringify(index));
        } catch (e) {
          const why = e instanceof Miss ? e.message : `error: ${e?.message ?? e}`;
          if (why === "budget") { add(job); return; }
          stats.failed[why] = (stats.failed[why] || 0) + 1;
          if (down && !wanted.get(key).site) { add(job); continue; }
          if (e.again) sick.add(key); else sick.clear();
          const failures = (job.failures ?? 0) + 1;
          if (e.again && failures < 3) add({ ...job, failures, after: Date.now() + retryMs * failures });
          else missed.add(key);
          if (sick.size && sick.size % 2 === 0 && !checking && jobs.some((j) => may(j) && !wanted.get(j.key).site)) checking = check().finally(() => { checking = null; });
        }
      }
    }));
    if (down) console.warn(`::warning::the photo proxy does not answer, Rivhit is probably down: ${jobs.length} photos wait for the next deploy, all copies stay`);
    if (sick.size >= 20) {
      console.warn("::warning::the photo proxy failed for 20 photos in a row: no more photos in this run");
      // They rest as well: if it was 20 dead links and not the proxy, the next run gets past them.
      for (const key of sick) missed.add(key);
    }
    for (const key of missed) index[key] = { ...index[key], misses: (index[key]?.misses || 0) + 1, missedAt: new Date().toISOString() };

    times.sort((a, b) => a - b);
    const pct = (p) => times[Math.min(times.length - 1, Math.floor((p / 100) * times.length))] ?? 0;
    stats.downloadMs = { p50: pct(50), p95: pct(95), max: pct(100) };
    stats.leftForNextTime = jobs.length;

    if (sample) {
      const kb = (width, ext) => { const f = readdirSync(join(cache, String(width))).filter((n) => n.endsWith(ext)); return Math.round(f.reduce((s, n) => s + statSync(join(cache, String(width), n)).size, 0) / 1024 / Math.max(1, f.length)); };
      stats.averageKB = { smallJpeg: kb(SMALL, ".jpg"), small: kb(SMALL, ".webp"), big: kb(BIG, ".webp") };
      console.log(`mirror-images (sample ${sample}, nothing written): ${JSON.stringify(stats)}`);
      return stats;
    }

    // A product that left the public list keeps its copy for a while. Not a photo
    // that was only turned or replaced: its product has another one now.
    const photoOf = (key) => key.replace(/_r[0-9]+$/, "").replace(/^(site_[^_]+)_.*/, "$1");
    const photos = new Set([...wanted.keys()].map(photoOf));
    for (const key of wanted.keys()) if (index[key]) delete index[key].gone;
    const off = Object.keys(index).filter((key) => !wanted.has(key) && hasSmall(key) && !photos.has(photoOf(key)));
    for (const key of off) index[key].gone ??= new Date().toISOString();
    const days = (key) => (now - Date.parse(index[key].gone)) / 86_400_000;
    const stay = new Set(off.filter((key) => days(key) < OFF_DAYS).sort((a, b) => days(a) - days(b)).slice(0, OFF_MOST));
    for (const key of Object.keys(index)) if (!wanted.has(key) && !stay.has(key)) delete index[key];
    save(indexFile, JSON.stringify(index));
    for (const width of [SMALL, BIG]) for (const f of readdirSync(join(cache, String(width)))) {
      const key = f.replace(/\.(webp|jpg)$/, "");
      if (f !== "index.json" && !wanted.has(key) && !(stay.has(key) && (width === SMALL || days(key) < OFF_BIG_DAYS))) drop(join(cache, String(width), f));
    }

    Object.assign(stats, publish());
    tellRisk();
    // Which ones, so that nobody has to guess it from a count.
    const without = [...wanted.keys()].filter((key) => !hasSmall(key));
    if (without.length) console.log(`mirror-images: no copy yet: ${without.slice(0, 100).join(" ")}${without.length > 100 ? ` and ${without.length - 100} more` : ""}`);
    console.log(`mirror-images: ${stats.published} of ${wanted.size} photos published as static files, ${stats.publishedBig} of them also big, ${stats.publishedOff} of products that left the list, ${stats.publishedMB} MB. ${JSON.stringify(stats)}`);
    return stats;
  } finally {
    if (sample) rmSync(cache, { recursive: true, force: true });
  }
}

async function inParallel(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

/** entries: "<key>" both sizes, "<key>-" only the small WebP, "<key>*" only the small JPEG. */
export function writeDataFile(dataFile, name, entries) {
  const head = readFileSync(dataFile, "utf8").split("\n").filter((l) => l.startsWith("//")).join("\n");
  writeFileSync(`${dataFile}.tmp`, `${head}\nexport const ${name}: string = ${JSON.stringify(entries.join(","))};\n`);
  renameSync(`${dataFile}.tmp`, dataFile);
}

/** For the workflow: "yes" = do not build a site out of this. The last word counts. */
function sayRisk(risk) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `at_risk=${risk ? "yes" : "no"}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main().catch((e) => {
    // Never block a deploy: the site simply keeps using the proxy for photos.
    console.warn(`::warning::mirror-images skipped (${e?.message ?? e}): photos keep loading through the proxy`);
  });
}
