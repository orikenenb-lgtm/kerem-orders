// Speed lab: how long does a person in Israel wait on this site?
//
//   node scripts/speedLab.mjs --prepare <copy of landing>
//       Puts the lab's product photos into the copy, with the copy's own mirror-images.mjs, and prints the
//       build command. Without it every card photo goes through the slow proxy, unlike on the live site.
//   node scripts/speedLab.mjs --out <copy>/out --label before --json before.json
//   node scripts/speedLab.mjs --out <copy>/out --label after --compare before.json
//
//   --only <regex>    only the flows whose id matches (--list shows them)
//   --runs <n>        default 3; the table shows the median and the range
//   --old-db          the database does not know the new functions yet: they answer PGRST202
//   --h2              all calls share one connection, which only the first ones wait for (what HTTP/2 promises)
//   --preflight <ms>  price of the browser's "may I?" (CORS OPTIONS) before each new data address, default 0
//   --shots <dir>     a picture of the screen at the end of every step
//
// Nothing reaches the internet: Chromium resolves every host name to one local server. It answers with fixed
// made-up data and waits as long as the real thing does (MODEL). Old and new code run against the same server.
//
// A time is what the person sees: the first frame in which the right text is on the screen, or in which every
// photo on the screen is loaded and decoded. It counts from the start of the page load, or from the moment the
// finger leaves the glass. Network events are never used as a finish line. (Checked against a film of the screen:
// the glass itself follows 0 to 34 ms later.)
//
// What it leaves out: a line that changes or loses packets, the browser's store of compiled code, photos that have
// no static copy yet, and (without --preflight) the question before each new data address.
//
// Needs openssl (a throwaway certificate) and Chromium (SPEEDLAB_CHROMIUM, or Playwright's own).

import { execFileSync, spawn } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createSecureServer } from "node:http2";
import { cpus, loadavg, tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const arg = (name, fallback = "") => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const has = (name) => process.argv.includes(`--${name}`);
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
/** The promise, or undefined when it takes too long. */
async function within(ms, promise) {
  let timer;
  try { return await Promise.race([promise, new Promise((ok) => { timer = setTimeout(ok, ms); })]); } finally { clearTimeout(timer); }
}
const RUNS = Number(arg("runs", "3"));

// ------------------------------------------------- how long the real thing takes --

/** Milliseconds, measured on the live site from a phone in Israel on 2026-12-23, except where it says otherwise. */
const MODEL = {
  data: 380, // PostgREST on an open connection. The database is in Sydney: this is distance, not computing
  dataNew: 1000, // the first call of a page load, and every call that finds no free open connection (see --h2)
  auth: 650, // sign in, and the hourly token refresh
  preflight: Number(arg("preflight", "0")),
  page: 60, // one round trip to GitHub Pages
  pageNew: 120, // two more round trips to open the connection
  bytesPerMs: 1250, // 10 Mbit/s, shared by everything that is on its way
  photoMedian: 1300, photoP95: 6000, // rivhit-img, which resizes the original on every request
  // What an edge function does on top of one data call. Assumed, not measured.
  work: { "quotes:status": 150, "quotes:details": 1500, "inventory-sync:status": 800 },
  slowerCpu: { phone: 4, desktop: 1 },
};

/** Always the same "random" numbers for the same seed. */
function rand(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (s) => [...s].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);
const normal = (r) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

const photoTimes = (() => {
  const r = rand(42);
  const spread = Math.log(MODEL.photoP95 / MODEL.photoMedian) / 1.645;
  return Array.from({ length: 3000 }, () => MODEL.photoMedian * Math.exp(spread * normal(r))).sort((a, b) => a - b);
})();
/** The same photo waits the same time in every lab run. Its runs take turns in the fast, middle and slow part of
 *  the distribution, so the median of three runs is near the real median and the range shows the bad luck. */
function photoDelay(id, run) {
  const part = (run + hash(id)) % RUNS;
  return photoTimes[Math.floor(((part + rand(hash(`${id}:${run}`))()) / RUNS) * photoTimes.length)];
}

// ---------------------------------------------------------------- made-up data --

/** [category in Rivhit's order, products in it, what they are] */
const SHOP = [
  ["מותגים", 78, "בובת פרוזן|תיק ספיידרמן|פאזל מיקי|שעון סטיץ|קלמר פוקימון|מנורת לילה פרוזן"],
  ["דספלאים מותגים", 70, "דספלאי מחזיקי מפתחות|דספלאי כדורי סטיץ|דספלאי טבעות אור|דספלאי סביבוני קרב"],
  ["50 אחוז הנחה", 62, "אוזניות חוט|מטריה לילדים|רמקול קטן|שעון דיגיטלי|פנס ראש"],
  ["הפתעות", 58, "ביצת הפתעה|שקית הפתעה|כדור הפתעה|קופסת הפתעה"],
  ["מוצרי בנים", 52, "רובוט מכונית|מסוק מכבי אש|משאית זבל|אופנוע מרוץ|טנק לוחמים"],
  ["מוצרי טליה מותגים", 46, "ווקי טוקי לוחמים|ערכת רופא|ערכת מטבח|משחק דיג"],
  ["לגו מותגים", 42, "לגו לוחמים|לגו טירה|לגו תחנת משטרה|לגו חללית"],
  ["סקוויזי וסקוצי", 38, "סקוויזי בננה|סקוויזי חתול|סקוויזי עוגה|סקוויזי פנדה"],
  ["סחורה חדשה 1", 34, "בועות סבון|אקדח בועות|עפיפון דרקון|מאוורר ידני"],
  ["עגלות בובה", 31, "עגלת שכיבה|עגלת טיולון|עגלת תאומים"],
  ["קלפים ושקיות", 28, "קלפים זהב|קלפי כדורגל|אלבום קלפים"],
  ["מוצרי בנות", 26, "סט איפור|סט תכשיטים|בובת נסיכה|בית בובות"],
  ["חוברות ומדבקות", 24, "חוברת צביעה|חוברת מדבקות|חוברת עבודה"],
  ["מוצרי אופניים", 22, "קסדת אופניים|פעמון אופניים|מגיני ברכיים"],
  ["כדורים", 20, "כדור גומי|כדור כדורסל|כדור ים|כדור קופץ"],
  ["מוצרי תינוקות", 18, "רעשן לתינוק|מובייל לעריסה|נשכן"],
  ["מוצרי קופה", 14, "סוכריה מתנפחת|מסטיק קעקוע"],
  ["רובים", 11, "רובה מים|רובה חיצים"],
  ["סביבונים", 9, "סביבון לחצן|סביבון עץ"],
  ["סליים", 6, "סליים לוחמים|סליים חלל"],
];
const LOOKS = ["עם אורות וצלילים", "בקופסה", "ענק", "איכותי", "מוזיקלי", "נטען", "מיני", "מתקפל", "לילדים", "דגם חדש"];
const COLORS = ["צהוב", "כחול", "ורוד", "ירוק", "סגול", "אדום", "קרם", "טורקיז"];
/** Looks random, so the data packs as badly as the real thing. */
const uuid = (kind, n) => createHash("md5").update(`${kind} ${n}`).digest("hex").replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/, "$1-$2-4$3-8$4-$5");
const SYNCED = "2026-12-23T05:15:04.120+00:00";
const RIVHIT_PIC = "https://api.rivhit.co.il/online/FileService.svc/getItemPic/";

/** The size of the live shop: 689 products in 20 categories, median price 13, four in ten sold by the pack. */
const PRODUCTS = (() => {
  const r = rand(689);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const names = new Set();
  const rows = [];
  SHOP.forEach(([category, count, kinds], group) => {
    for (let i = 0; i < count; i++) {
      const pack = r() < 0.4 ? pick([6, 12, 15, 24]) : 1;
      const carton = pick([72, 96, 144, 240, 288, 360]);
      const words = [pick(kinds.split("|")), pick(LOOKS), r() < 0.6 ? pick(COLORS) : "", pack > 1 ? `1/${pack} ק ${carton}` : `${carton} יח`];
      let name = words.filter(Boolean).join(" ");
      for (let n = 2; names.has(name); n++) name = [...words.slice(0, 3), `מס ${n}`, words[3]].filter(Boolean).join(" ");
      names.add(name);
      const n = rows.length + 1;
      rows.push({
        id: uuid("product", n), rivhit_id: 20000 + n, name, price: Math.max(1.5, Math.min(390, Math.round(13 * Math.exp(1.2 * normal(r)) * 10) / 10)),
        sku: `69${String(Math.floor(r() * 1e11)).padStart(11, "0")}`, barcode: "",
        picture_link: `${RIVHIT_PIC}999999999/${createHash("md5").update(`photo ${n}`).digest("hex").toUpperCase()}`,
        stock_quantity: Math.floor(r() * 500), rotation_override: r() < 0.5 ? 180 : null, unit_name: "יחידה",
        display_qty: pack, display_name: "מארז", carton_qty: null, min_order_qty: 1, order_step: 1, sell_by: pack > 1 ? "display" : "unit",
        category, group_id: group + 1, is_active: true, updated_at: SYNCED,
      });
    }
  });
  return rows.sort((a, b) => a.name.localeCompare(b.name, "he"));
})();
const CATEGORIES = SHOP.map(([category, n]) => ({ category, n }));

const person = (n, full_name, more) => ({
  id: uuid("person", n), email: `person${n}@lab.invalid`, full_name, business_name: `${full_name} בע״מ`, phone: "050-000-0000", vat_number: "", city: "חיפה", street: "",
  role: "customer", discount_percent: 0, max_discount_percent: null, rivhit_customer_id: 300 + n, created_at: SYNCED, ...more,
});
const PEOPLE = {
  customer: person(1, "דנה לוי", { discount_percent: 12 }),
  manager: person(2, "אבי כרם", { role: "manager" }),
};
/** The one manager-set price: for our customer, on a product of the first screen. */
const OVERRIDE = { id: uuid("price", 1), product_id: PRODUCTS[1].id, user_id: PEOPLE.customer.id, price: 7.77, created_at: SYNCED };

const base64 = (x) => Buffer.from(JSON.stringify(x)).toString("base64url");
/** What supabase-js keeps in localStorage. The token is unsigned: only this server reads it. */
function sessionOf(who, seconds = 3600) {
  const { id, email, full_name } = PEOPLE[who];
  const expires_at = Math.floor(Date.now() / 1000) + seconds;
  const user = { id, email, aud: "authenticated", role: "authenticated", app_metadata: { provider: "email" }, user_metadata: { full_name }, created_at: SYNCED };
  return { access_token: `${base64({ alg: "HS256", typ: "JWT" })}.${base64({ sub: id, exp: expires_at, role: "authenticated" })}.lab`, token_type: "bearer", expires_in: seconds, expires_at, refresh_token: `refresh ${who}`, user };
}
/** Who is asking: from his token, as the database knows it. */
function whoIs(authorization = "") {
  const part = authorization.split(".")[1];
  if (!part) return "guest";
  const { sub } = JSON.parse(Buffer.from(part, "base64url").toString());
  return Object.keys(PEOPLE).find((k) => PEOPLE[k].id === sub) ?? "guest";
}

const money = (n) => `${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** What a card must show: the customer's own price, else the list price less his discount. */
const priceFor = (who, p) => money(who === "customer" ? (p.id === OVERRIDE.product_id ? OVERRIDE.price : Math.round(p.price * (100 - PEOPLE.customer.discount_percent)) / 100) : p.price);

const some = (seed, n) => { const r = rand(seed); return Array.from({ length: n }, () => PRODUCTS[Math.floor(r() * PRODUCTS.length)]); };
const daysAgo = (n) => new Date(Date.parse("2026-12-23T08:00:00Z") - n * 86_400_000).toISOString();
const SHOPS = ["צעצועי הצפון", "עולם הילד", "פינת המתנות", "בזאר השרון", "טוי סנטר", "מתנות ועוד", "כל בו הגליל", "הדובי הצהוב"];

const ORDERS = Array.from({ length: 40 }, (_, i) => {
  const order_items = some(1000 + i, 8 + (i * 7) % 24).map((p, k) => ({
    id: uuid("line", i * 100 + k), order_id: uuid("order", i), product_id: p.id, product_name: p.name, product_sku: p.sku, unit_price: p.price, quantity: 12 * (1 + (k % 5)),
  }));
  return {
    id: uuid("order", i), user_id: PEOPLE.customer.id, status: ["new", "processing", "done", "done"][i % 4], total: order_items.reduce((s, l) => s + l.unit_price * l.quantity, 0), note: "",
    created_at: daysAgo(i * 2), contact_name: "דנה לוי", contact_phone: "050-000-0000", contact_email: "person1@lab.invalid", business_name: SHOPS[i % SHOPS.length],
    rivhit_doc_id: 5000 + i, rivhit_doc_link: null, rivhit_error: null, order_items,
  };
});

const quoteLines = (number) => some(number, 24).map((p, i) => ({
  line: i + 1, item_id: p.rivhit_id, catalog_number: p.sku, description: p.name, quantity: 12 * (1 + (i % 4)), price_nis: p.price, bruto_price_nis: p.price, total_line: Math.round(p.price * 1200 * (1 + (i % 4))) / 100,
}));
const QUOTES = Array.from({ length: 52 }, (_, i) => ({
  number: 7741 - i, customer_id: 300 + (i % 8), customer_name: SHOPS[i % SHOPS.length], phone: "050-000-0000", doc_date: daysAgo(i / 3).slice(0, 10), doc_time: "10:15:00",
  amount: quoteLines(7741 - i).reduce((s, l) => s + l.total_line, 0), is_closed: false, is_cancelled: false, is_reversal: false, line_count: 24, pick_status: ["new", "picking", "picked"][i % 3], note: null,
  lock_name: null, lock_until: null, replaced_by: null, replaces: null, version: 1, list_synced_at: SYNCED, details_at: SYNCED, open_correction: null, made_by: null, marked_count: 0, missing_count: 0, partial_count: 0,
}));
const COUNTS = Array.from({ length: 6 }, (_, i) => ({
  id: uuid("count", i), storage_id: null, storage_name: "מחסן ראשי", status: i ? "done" : "draft", note: null, created_by: PEOPLE.manager.id, created_at: daysAgo(i * 9), approved_by: null, approved_at: null, finished_at: null, version: 3, mode: "simulation",
}));

// ------------------------------------------------------------------ the backend --

const TABLES = {
  products: () => PRODUCTS,
  profiles: (who) => (who === "manager" ? Object.values(PEOPLE) : who === "guest" ? [] : [PEOPLE[who]]),
  price_overrides: (who) => (who === "guest" ? [] : [OVERRIDE]),
  site_settings: () => [{ key: "min_order_total", value: "3500" }, { key: "enforce_order_rules", value: "true" }],
  orders: () => ORDERS,
  inventory_counts: () => COUNTS,
  inventory_count_lines: () => [],
  inventory_settings: () => [{ id: 1, highlight_abs_diff: 20, rivhit_writes_enabled: false }],
};

const only = (cols) => { const keys = cols.split(","); return (row) => Object.fromEntries(keys.map((k) => [k.trim(), row[k.trim()] ?? null])); };

/** The part of PostgREST the site uses: filters, order, paging, chosen columns, the exact count. */
function selectRows(all, q) {
  let rows = all;
  for (const [col, cond] of q) {
    if (["select", "order", "limit", "offset", "or", "on_conflict"].includes(col)) continue;
    const [op, ...rest] = cond.split(".");
    const v = rest.join(".");
    const list = op === "in" ? v.slice(1, -1).split(",").map((x) => x.replace(/^"|"$/g, "")) : null;
    rows = rows.filter((r) => ({
      eq: () => String(r[col]) === v, neq: () => String(r[col]) !== v, in: () => list.includes(String(r[col])), is: () => String(r[col]) === v,
      gt: () => r[col] > Number(v), gte: () => r[col] >= Number(v), lt: () => r[col] < Number(v), lte: () => r[col] <= Number(v),
    })[op]?.() ?? true);
  }
  const order = (q.get("order") ?? "").split(",").filter(Boolean).map((o) => o.split("."));
  rows = [...rows].sort((a, b) => {
    for (const [col, dir] of order) {
      const d = typeof a[col] === "number" ? a[col] - b[col] : String(a[col] ?? "").localeCompare(String(b[col] ?? ""), "he");
      if (d) return dir === "desc" ? -d : d;
    }
    return 0;
  });
  const off = Number(q.get("offset") ?? 0);
  const page = rows.slice(off, off + Number(q.get("limit") ?? 1000));
  const cols = q.get("select") ?? "*";
  return { total: rows.length, off, page: cols.startsWith("*") || cols.includes("(") ? page : page.map(only(cols)) };
}

/** Like the database: what contains the text comes first (rank 1), near misses follow. */
function searchProducts(q) {
  const near = q.length > 3 ? q.slice(0, 3) : q;
  const hit = PRODUCTS.filter((p) => p.name.includes(q) || p.sku.startsWith(q));
  return [...hit.map((p) => ({ ...p, rank: 1 })), ...PRODUCTS.filter((p) => !hit.includes(p) && p.name.includes(near)).map((p) => ({ ...p, rank: 0.4 }))];
}
const paged = (rows, lim, off) => rows.slice(off ?? 0, (off ?? 0) + (lim ?? 48)).map((p) => ({ ...p, total: rows.length }));
const publicFields = only("id,name,category,picture_link,rotation_override");
function catalogPublic(prices, { q, cat, lim, off }) {
  const rows = (q ? searchProducts(q) : PRODUCTS.map((p) => ({ ...p, rank: 0 }))).filter((p) => !cat || cat === "all" || p.category === cat);
  return paged(rows, Math.min(lim ?? 24, 60), off).map((p) => ({ ...publicFields(p), in_stock: true, ...(prices ? { price: p.price } : {}), rank: p.rank, total: p.total }));
}
const everything = (keys, value) => Object.fromEntries(keys.map((k) => [k, value]));
const staffAccess = (who) => ({ level: who === "manager" ? "owner" : null, ...everything(["view", "count", "approve", "report", "manage", "cost", "owner"], who === "manager") });
const quoteAccess = (who) => ({ level: who === "manager" ? "owner" : null, ...everything(["view", "pick", "correct", "approve", "prices", "stop", "settings"], who === "manager") });
function quoteGet(number) {
  const quote = QUOTES.find((x) => x.number === number);
  const lines = quoteLines(number);
  const info = only("rivhit_id,name,sku,barcode,price,stock_quantity,picture_link,rotation_override,is_active");
  return {
    quote: { ...quote, details_hash: "h", comments: "להוציא עד יום חמישי", order_ref: "", agent_id: 12 }, lines, details: {}, marks: [],
    products: Object.fromEntries(PRODUCTS.filter((p) => lines.some((l) => l.item_id === p.rivhit_id)).map((p) => [String(p.rivhit_id), info(p)])),
    customer: { discount_percent: 0, price_list_id: null }, correction: null, corrections_history: [], alerts: [], events: [], settings: { writes_enabled: false, approval_required: true },
  };
}

const RPC = {
  my_staff_access: (_, who) => staffAccess(who),
  my_quote_access: (_, who) => quoteAccess(who),
  catalog_categories: () => CATEGORIES,
  catalog_public_categories: () => CATEGORIES,
  catalog_public: (a) => catalogPublic(false, a),
  catalog_public_prices: (a) => catalogPublic(true, a),
  search_products: (a) => paged(searchProducts(a.q), a.lim, a.off),
  quotes_search: (a) => QUOTES.filter((x) => !a.p_q || String(x.number).startsWith(a.p_q) || x.customer_name.includes(a.p_q)).slice(a.p_offset ?? 0, (a.p_offset ?? 0) + (a.p_limit ?? 50)),
  quote_get: (a) => quoteGet(a.p_number),
  quotes_mine: () => [],
  quotes_pending: () => ({ corrections: [], alerts: [] }),
  inv_products_info: () => [],
};
const EDGE = {
  "quotes:status": () => ({ writes_enabled: false, approval_required: true, allowed: "list", env_off: true }),
  "quotes:details": (b) => ({ quote: quoteGet(b.number), correctable: { ok: true, reason: null }, dropped_marks: [] }),
  "inventory-sync:status": () => ({ ok: true, mode: "simulation", writes_enabled: false, configured: true, storages: [{ storage_id: null, storage_name: "מחסן ראשי" }] }),
};

// The two functions of the fast version (docs/performance/ROCKET.md, section 2). `p_have` = the version the browser has.
const settings = () => ({ min_order_total: "3500" }); // the live site has no row for prices_include_vat
function snapshot(products, have) {
  const version = createHash("md5").update(JSON.stringify([products, CATEGORIES])).digest("hex");
  return version === have ? { version, unchanged: true } : { version, categories: CATEGORIES, products };
}
const NEW_RPC = {
  app_bootstrap: (a, who) => ({
    uid: PEOPLE[who].id, profile: only("id,email,full_name,business_name,phone,role,discount_percent,max_discount_percent")(PEOPLE[who]), staff: staffAccess(who), quotes: quoteAccess(who), settings: settings(),
    price_overrides: who === "customer" ? [only("product_id,user_id,price")(OVERRIDE)] : [],
    catalog: snapshot(PRODUCTS.map(only("id,name,price,sku,barcode,category,picture_link,rotation_override,unit_name,display_qty,display_name,carton_qty,min_order_qty,order_step,sell_by")), a.p_have),
  }),
  catalog_public_snapshot: (a) => ({ settings: settings(), ...snapshot(PRODUCTS.map((p) => ({ ...publicFields(p), ...(a.p_prices ? { price: p.price } : {}) })), a.p_have) }),
};

// --------------------------------------------------------------------- photos --

const WIDTHS = [480, 900, 960];
/** 24 toy pictures as real JPEG files: about 45 KB at 480 px and 130 KB at 900 px, like what rivhit-img returns. */
async function makePhotos() {
  const { default: sharp } = await import("sharp"); // comes with Next
  const draw = async (i, width) => {
    const height = Math.round((width * 4) / 3);
    const r = rand(i + 1);
    const color = () => `hsl(${Math.floor(r() * 360)} 75% ${30 + Math.floor(r() * 45)}%)`;
    const shapes = Array.from({ length: 30 }, () => `<rect x="${60 + r() * 320}" y="${100 + r() * 420}" width="${15 + r() * 90}" height="${10 + r() * 60}" rx="8" fill="${color()}"/>`).join("");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 480 640"><rect width="480" height="640" fill="#f4f2f0"/><rect x="60" y="100" width="360" height="450" rx="30" fill="${color()}"/>${shapes}</svg>`;
    // The grain gives the file the weight of a photograph.
    const strength = 25 + (i % 6) * 8;
    const grain = Buffer.from(Uint8Array.from({ length: 360 * 480 * 3 }, () => 128 + strength * (r() + r() + r() - 1.5) * 2));
    const overlay = await sharp(grain, { raw: { width: 360, height: 480, channels: 3 } }).resize(width, height).png({ compressionLevel: 1 }).toBuffer();
    return sharp(Buffer.from(svg)).composite([{ input: overlay, blend: "soft-light" }]).removeAlpha().jpeg({ quality: 78 }).toBuffer();
  };
  const made = new Map();
  for (const width of WIDTHS) for (let i = 0; i < 24; i++) made.set(`${width} ${i}`, await draw(i, width));
  // No width = the original: the largest we have.
  return (link, width) => made.get(`${WIDTHS.find((w) => width && w >= width) ?? WIDTHS.at(-1)} ${hash(link) % 24}`);
}

// ---------------------------------------------------------- the server and the wait --

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".jpg": "image/jpeg", ".webp": "image/webp", ".avif": "image/avif", ".png": "image/png", ".mp4": "video/mp4", ".wasm": "application/wasm",
};
const ZIPPED = [".html", ".js", ".css", ".json", ".txt", ".xml", ".svg"];
const KIND = { ".html": "html", ".js": "js", ".css": "css", ".woff2": "font", ".jpg": "photo", ".webp": "photo", ".avif": "photo" };
const CORS = { "access-control-allow-origin": "*", "access-control-expose-headers": "content-range" };
const SITE = "kerem.test";
const BASE = "/kerem-orders";

/** The state of the world one person meets. The flows change it, the server reads it. */
const world = {
  run: 0, yesterday: false,
  pool: { open: 0, busy: 0 }, // connections to Supabase
  siteOpenAt: 0, // when the connection to GitHub Pages is ready; 0 = not opened yet
  log: [], active: 0, quietSince: 0, unknown: new Set(),
  newPageLoad() { this.pool = { open: 0, busy: 0 }; this.siteOpenAt = 0; },
};

/** The phone's line: 10 Mbit/s for everything that is on its way. As on a CDN, the `priority` header of the browser
 *  decides who goes first (u=0 is the most urgent, 3 when it says nothing) and who shares a turn (i). */
const line = {
  jobs: [], timer: null, at: 0, room: 0,
  send(stream, body, priority = "") {
    return new Promise((ok) => {
      this.jobs.push({ stream, body, sent: 0, ok, urgency: Number(priority.match(/u=(\d)/)?.[1] ?? 3), shares: /(^|[ ,])i/.test(priority) });
      if (!this.timer) { this.at = performance.now(); this.room = 0; this.timer = setTimeout(() => this.push(), 1); }
    });
  },
  push() {
    const now = performance.now();
    this.room = Math.min(this.room + (now - this.at) * MODEL.bytesPerMs, 40_000);
    this.at = now;
    while (this.room > 0 && this.jobs.length) {
      const first = Math.min(...this.jobs.map((j) => j.urgency));
      const [job] = this.jobs.splice(this.jobs.findIndex((j) => j.urgency === first), 1);
      const piece = job.body.subarray(job.sent, job.sent + 8192);
      job.sent += piece.length;
      this.room -= piece.length;
      const last = job.sent >= job.body.length;
      if (!job.stream.destroyed) { if (last) job.stream.end(piece); else job.stream.write(piece); }
      if (last || job.stream.destroyed) job.ok(); else if (job.shares) this.jobs.push(job); else this.jobs.unshift(job);
    }
    this.timer = this.jobs.length ? setTimeout(() => this.push(), 1) : null;
  },
};

async function readBody(stream) {
  let text = "";
  for await (const part of stream) text += part;
  try { return JSON.parse(text || "{}"); } catch { return {}; }
}

/** What Supabase answers, and how long it takes: { status, headers, json | bytes, ms, name }. */
async function supabaseAnswer(stream, headers, url, photo) {
  const who = whoIs(headers.authorization);
  const path = url.pathname;
  const json = (body, status = 200, more = {}) => ({ status, json: body, headers: more });
  if (path === "/functions/v1/rivhit-img") {
    const link = url.searchParams.get("u") ?? "";
    return { status: 200, bytes: photo(link, Number(url.searchParams.get("w"))), headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=2592000, immutable" }, ms: photoDelay(link, world.run), name: "photo proxy", kind: "proxy" };
  }
  const args = headers[":method"] === "GET" || headers[":method"] === "HEAD" ? {} : await readBody(stream);
  if (path.startsWith("/auth/v1/")) {
    const him = Object.keys(PEOPLE).find((k) => PEOPLE[k].email === args.email || args.refresh_token === `refresh ${k}`) ?? who;
    const answer = path.endsWith("/logout") ? {} : path.endsWith("/user") ? sessionOf(who).user : sessionOf(him);
    return { ...json(answer), ms: MODEL.auth, name: `auth ${url.searchParams.get("grant_type") ?? path.split("/").pop()}`, kind: "auth" };
  }
  const missing = (what) => json({ code: "PGRST202", message: `Could not find ${what} in the schema cache`, details: null, hint: null }, 404);
  const surprise = (what) => { world.unknown.add(what); return missing(what); };
  if (path.startsWith("/functions/v1/")) {
    const name = `${path.split("/").pop()}:${args.action ?? ""}`;
    return { ...(EDGE[name] ? json(EDGE[name](args)) : surprise(name)), extra: MODEL.work[name] ?? 0, name };
  }
  if (path.startsWith("/rest/v1/rpc/")) {
    const name = path.split("/").pop();
    const given = { ...Object.fromEntries(url.searchParams), ...args };
    if (NEW_RPC[name] && has("old-db")) return { ...missing(name), name };
    if (name === "app_bootstrap" && who === "guest") return { ...json({ code: "42501", message: `permission denied for function ${name}`, details: null, hint: null }, 401), name };
    const answer = NEW_RPC[name] ?? RPC[name];
    return { ...(answer ? json(answer(given, who)) : surprise(name)), name };
  }
  const table = path.split("/").pop();
  // No flow writes anything: an order or a price that is sent from here would be a mistake.
  if (!TABLES[table] || !["GET", "HEAD"].includes(headers[":method"])) return { ...surprise(`${headers[":method"]} ${table}`), name: table };
  const { total, off, page } = selectRows(TABLES[table](who), url.searchParams);
  const one = headers.accept?.includes("vnd.pgrst.object");
  if (one && page.length !== 1) return { ...json({ code: "PGRST116", message: "no rows", details: null, hint: null }, 406), name: table };
  return { ...json(one ? page[0] : page, 200, { "content-range": `${page.length ? `${off}-${off + page.length - 1}` : "*"}/${headers.prefer?.includes("count=exact") ? total : "*"}` }), name: table };
}

const files = new Map();
/** One file of the site as GitHub Pages sends it. */
function siteFile(out, path) {
  let file = normalize(join(out, decodeURIComponent(path)));
  if (!file.startsWith(out)) return null;
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  const known = files.get(file);
  if (known !== undefined) return known;
  let found = null;
  if (existsSync(file)) {
    const ext = extname(file);
    const raw = readFileSync(file);
    found = { body: ZIPPED.includes(ext) ? gzipSync(raw) : raw, zipped: ZIPPED.includes(ext), type: TYPES[ext] ?? "application/octet-stream", kind: KIND[ext] ?? "other", etag: `"${createHash("md5").update(raw).digest("hex").slice(0, 16)}"`, own: ext === ".html" ? raw.toString() : "" };
  }
  files.set(file, found);
  return found;
}

/** Chromium trusts this one key (--ignore-certificate-errors-spki-list), so the pages are cached like real ones. */
function throwawayCertificate() {
  const dir = mkdtempSync(join(tmpdir(), "speedlab-"));
  const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=speed lab"], { stdio: "ignore" });
  const made = { key: readFileSync(key), cert: readFileSync(cert) };
  rmSync(dir, { recursive: true });
  return { ...made, pin: createHash("sha256").update(new X509Certificate(made.cert).publicKey.export({ type: "spki", format: "der" })).digest("base64") };
}

async function startServer(out, photo) {
  const { key, cert, pin } = throwawayCertificate();
  const server = createSecureServer({ key, cert });
  server.on("sessionError", () => {});
  server.on("stream", async (stream, headers) => {
    stream.on("error", () => {}); // the page went away
    const came = Date.now();
    const host = headers[":authority"].split(":")[0];
    const url = new URL(headers[":path"], `https://${host}`);
    const until = (ms) => sleep(Math.max(0, came + ms - Date.now()));
    if (headers[":method"] === "OPTIONS") {
      world.log.push({ kind: "preflight", name: url.pathname, start: came, end: came + MODEL.preflight, bytes: 0 });
      await until(MODEL.preflight);
      if (!stream.destroyed) stream.respond({ ":status": 204, ...CORS, "access-control-allow-headers": headers["access-control-request-headers"] ?? "*", "access-control-allow-methods": "GET,HEAD,POST,PATCH,DELETE", "access-control-max-age": world.yesterday ? "1" : "7200" }, { endStream: true });
      return;
    }
    world.active++;
    const entry = { kind: "other", name: url.pathname + url.search, start: came, end: 0, bytes: 0, status: 200 };
    world.log.push(entry);
    try {
      let status, head, body;
      if (host === SITE) {
        world.siteOpenAt ||= came + MODEL.pageNew;
        const wait = Math.max(0, world.siteOpenAt - came) + MODEL.page;
        const inside = url.pathname.startsWith(`${BASE}/`);
        let file = inside ? siteFile(out, url.pathname.slice(BASE.length)) : null;
        status = file ? 200 : 404;
        file ??= siteFile(out, "/404.html") ?? { body: Buffer.from("404"), type: "text/plain", kind: "other", etag: '""' };
        // `age`: files kept from yesterday are past their 10 minutes, so the browser asks about each one again.
        head = { "content-type": file.type, "cache-control": "max-age=600", etag: file.etag, age: world.yesterday ? "600" : "0", ...(file.zipped ? { "content-encoding": "gzip", vary: "Accept-Encoding" } : {}) };
        const same = status === 200 && headers["if-none-match"]?.includes(file.etag);
        if (same) { status = 304; delete head["content-encoding"]; delete head["content-type"]; }
        body = same || headers[":method"] === "HEAD" ? null : file.body;
        // Next looks ahead at the pages behind the links on the screen: a HEAD, then its own text files.
        entry.kind = status === 404 ? "404" : url.searchParams.has("_rsc") || headers[":method"] === "HEAD" ? "route" : url.pathname.endsWith("/build-id.json") ? "other" : file.kind;
        if (entry.kind === "html") entry.own = file.own;
        await until(wait);
      } else if (host.endsWith(".supabase.co")) {
        const { pool } = world;
        const a = await supabaseAnswer(stream, headers, url, photo);
        Object.assign(entry, { kind: a.kind ?? "data", name: a.name });
        head = { ...CORS, ...a.headers };
        body = a.bytes;
        if (!body) { body = gzipSync(JSON.stringify(a.json)); Object.assign(head, { "content-type": "application/json; charset=utf-8", "content-encoding": "gzip" }); }
        if (headers[":method"] === "HEAD") body = null;
        status = a.status;
        let ms = a.ms;
        if (entry.kind === "data") {
          pool.readyAt ??= came + MODEL.dataNew - MODEL.data;
          if (has("h2")) ms = Math.max(0, pool.readyAt - came) + MODEL.data;
          else if (pool.busy < pool.open) ms = MODEL.data;
          else { ms = MODEL.dataNew; pool.open++; }
          ms += a.extra ?? 0;
        } else if (entry.kind === "auth" && pool.busy >= pool.open) { pool.open++; pool.readyAt ??= came; }
        if (entry.kind !== "proxy") pool.busy++;
        entry.wait = Math.round(ms);
        await until(ms);
        if (entry.kind !== "proxy") pool.busy--;
      } else {
        if (headers.referer) world.unknown.add(`host ${host}`); // else it is the browser's own business
        [status, head, body] = [404, CORS, null];
      }
      entry.status = status;
      entry.bytes = body?.length ?? 0;
      if (!stream.destroyed) stream.respond({ ":status": status, ...head }, { endStream: !body });
      if (body) await line.send(stream, body, headers.priority);
    } catch (e) {
      world.unknown.add(`${entry.name}: ${e.message}`);
      if (!stream.destroyed && !stream.headersSent) stream.respond({ ":status": 500, ...CORS }, { endStream: true });
    } finally {
      entry.end = world.quietSince = Date.now();
      world.active--;
    }
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return { server, pin, port: server.address().port };
}

// ------------------------------------------------------------------- --prepare --

/** Lets the copy's own mirror script fetch the photos from here, so a new version of it is tested as well. */
async function prepare(landing) {
  const photo = await makePhotos();
  const proxy = createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    res.writeHead(200, { "content-type": "image/jpeg" });
    res.end(photo(url.searchParams.get("u") ?? "", Number(url.searchParams.get("w"))));
  });
  await new Promise((ok) => proxy.listen(0, "127.0.0.1", ok));
  const list = join(landing, "speedlab-products.json");
  writeFileSync(list, JSON.stringify({ categories: CATEGORIES, products: PRODUCTS.map(publicFields) }));
  const env = { ...process.env, KEREM_PUBLIC_PRODUCTS_FIXTURE: list, MIRROR_ROOT: landing, MIRROR_PROXY_BASE: `http://127.0.0.1:${proxy.address().port}`, MIRROR_CONCURRENCY: "8" };
  const code = await new Promise((ok) => spawn(process.execPath, [join(landing, "scripts", "mirror-images.mjs")], { env, stdio: "inherit" }).on("exit", ok));
  proxy.close();
  console.log(`\n${code === 0 ? "Now build the copy" : "mirror-images.mjs failed"}:\n  cd ${landing} && KEREM_PUBLIC_PRODUCTS_FIXTURE=${list} GITHUB_SHA=speedlab npm run build`);
  process.exitCode = code;
}

// ------------------------------------------------------------ inside the page --

/** Runs in the page before its own code. `prices`: product name → what this person must see on its card. */
function inPage({ prices, storage }) {
  for (const [k, v] of Object.entries(storage)) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
  const now = (t = performance.now()) => performance.timeOrigin + t;
  const lab = (window.__lab = { t0: 0, marks: {}, letters: [], tasks: [], cls: 0 });

  new PerformanceObserver((l) => l.getEntries().forEach((e) => lab.tasks.push([now(e.startTime), e.duration]))).observe({ type: "longtask", buffered: true });
  // Layout shift as Chrome counts it: the worst burst, with gaps under a second and at most five seconds long.
  let sum = 0, first = 0, last = 0;
  new PerformanceObserver((l) => l.getEntries().forEach((e) => {
    if (e.hadRecentInput) return;
    if (e.startTime - last > 1000 || e.startTime - first > 5000) { sum = 0; first = e.startTime; }
    last = e.startTime;
    sum += e.value;
    lab.cls = Math.max(lab.cls, sum);
  })).observe({ type: "layout-shift", buffered: true });

  // ---- what is on the screen
  const onScreen = (el) => {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && r.bottom > 4 && r.top < innerHeight - 4 && r.right > 4 && r.left < innerWidth - 4;
  };
  const all = (sel) => [...document.querySelectorAll(sel)].filter(onScreen);
  const nameOf = (card) => card.querySelector("h3").textContent.trim();
  const cards = () => all(".kt-card").filter((c) => c.querySelector("h3"));
  const firstPrice = (el) => el.textContent.match(/₪([\d,]+\.\d\d)/)?.[1];
  const loaded = (imgs, width = 1) => imgs.every((i) => i?.complete && i.naturalWidth >= width) && imgs;

  /** The finish lines. Each answers "is it on the screen now?"; an array answer = photos that must be decoded too. */
  const tests = {
    /** An element with this text. */
    see: ([sel, text = ""]) => all(sel).some((el) => el.textContent.includes(text)),
    /** These words, wherever they are on the screen. */
    words: (words) => { const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); while (texts.nextNode()) if (texts.currentNode.data.includes(words) && onScreen(texts.currentNode.parentElement)) return true; return false; },
    gone: ([sel, text = ""]) => !tests.see([sel, text]),
    every: (list) => list.every(([test, a]) => tests[test](a)),
    value: ([sel, value]) => all(sel).some((el) => el.value === value),
    /** Every card on the screen is one of ours (or of `only`), with this person's price. */
    cards: ({ only, priced } = {}) => { const on = cards(); return on.length > 1 && on.every((c) => { const n = nameOf(c); return n in prices && (!only || only.includes(n)) && (!priced || firstPrice(c) === prices[n]); }); },
    photos: (a) => tests.cards(a) && loaded(cards().map((c) => c.querySelector("img"))),
    images: ([sel, width]) => { const on = all(sel); return on.length > 0 && loaded(on, width); },
    /** One card. `inPlace`: where it was when it was tapped. */
    card: ({ name, priced, inPlace }) => cards().some((c) => nameOf(c) === name && (!priced || firstPrice(c) === prices[name]) && (!inPlace || Math.abs(c.getBoundingClientRect().top - Number(sessionStorage.labTop)) < 30)),
    product: ({ name }) => tests.see(["h1", name]) && firstPrice(document.querySelector("main")) === prices[name],
    /** Any picture of the open product (the page may lay a sharp one over a small one), not of the products beside it. */
    productPhoto: ({ name, width }) => { const good = all("main img").filter((i) => !i.closest(".kt-card") && loaded([i], width)); return tests.see(["h1", name]) && good.length > 0 && good; },
  };

  // ---- the clock
  // A message posted in a frame arrives after that frame is drawn.
  const afterPaint = (fn) => { const c = new MessageChannel(); c.port1.onmessage = fn; c.port2.postMessage(0); };
  /** `marks`: { what the person waits for: [test, argument] }. Counting starts when lab.t0 is set. */
  lab.watch = (marks) => {
    lab.marks = {};
    lab.finished = Promise.all(Object.entries(marks).map(([mark, [test, a]]) => new Promise((ok) => {
      const done = () => afterPaint(() => { lab.marks[mark] = now(); ok(); });
      const look = () => {
        const hit = lab.t0 > 0 && tests[test](a);
        if (!hit) requestAnimationFrame(look);
        else if (Array.isArray(hit)) void Promise.all(hit.map((i) => i.decode().catch(() => {}))).then(() => requestAnimationFrame(done));
        else done();
      };
      requestAnimationFrame(look);
    })));
  };
  const task = (from, to) => Math.max(0, ...lab.tasks.filter(([at, ms]) => at + ms > from && at < to).map(([, ms]) => ms));
  lab.report = () => ({
    t0: lab.t0, cls: lab.cls, task: task(0, Infinity), letters: lab.letters,
    marks: Object.fromEntries(Object.entries(lab.marks).map(([k, at]) => [k, { ms: at - lab.t0, task: task(lab.t0, at) }])),
  });

  // ---- the person's hands
  /** Where to put the finger. Brings the element to the middle of the screen when it is hidden or covered. */
  lab.aim = ([sel, text = ""]) => {
    const el = [...document.querySelectorAll(sel)].find((x) => x.textContent.includes(text));
    if (!el) return null;
    const middle = () => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 60) }; };
    let p = middle();
    sessionStorage.labTop = String(el.closest(".kt-card")?.getBoundingClientRect().top ?? 0);
    if (!el.contains(document.elementFromPoint(p.x, p.y))) { el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); p = middle(); }
    return p;
  };
  /** Counting starts when the finger leaves the glass. */
  lab.onRelease = (marks) => {
    lab.t0 = 0;
    addEventListener("pointerup", (e) => { lab.t0 = now(e.timeStamp); }, { capture: true, once: true });
    lab.watch(marks);
  };
  /** Every letter: until it is drawn. The marks count from the last letter. */
  lab.onTyping = (sel, letters, marks) => {
    lab.t0 = 0;
    lab.letters = [];
    let n = 0;
    document.querySelector(sel).addEventListener("beforeinput", (e) => {
      const at = now(e.timeStamp);
      if (++n === letters) lab.t0 = at;
      requestAnimationFrame(() => afterPaint(() => lab.letters.push(now() - at)));
    }, { capture: true });
    lab.watch(marks);
  };
  /** A customer in a hurry: straight to the end of what is loaded, again and again, until this product is there. */
  lab.chase = (name, marks) => {
    lab.t0 = now();
    lab.watch(marks);
    const step = () => {
      const card = [...document.querySelectorAll(".kt-card h3")].find((h) => h.textContent.trim() === name);
      if (card && onScreen(card)) return;
      if (card) card.scrollIntoView({ block: "center", behavior: "instant" });
      else scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
      requestAnimationFrame(step);
    };
    step();
  };
  lab.goBack = (marks) => { lab.t0 = now(); lab.watch(marks); history.back(); };
}

// --------------------------------------------------------------------- a visit --

const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2.75, isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (Linux; Android 15; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36" },
  desktop: { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 },
};
const PATIENCE = 45_000;

/** One person with one browser, empty at the start. The flows below tell him what to do. */
class Visitor {
  steps = []; errors = new Set(); page = null; shot = 0; tomorrow = false;
  constructor(browser, refs, { id, who, signsIn = who, device = "phone", cart }) { Object.assign(this, { browser, refs, id, who, signsIn, device, cart }); }

  async start() {
    this.context = await this.browser.newContext({ ...DEVICES[this.device], locale: "he-IL", timezoneId: "Asia/Jerusalem" });
    this.storage = {};
    if (this.who !== "guest") for (const ref of this.refs) this.storage[`sb-${ref}-auth-token`] = JSON.stringify(sessionOf(this.who));
    if (this.cart) this.storage.kt_cart_v2 = JSON.stringify(this.cart);
    return this;
  }
  close() { return this.context.close(); }

  /** Types the address in a new tab. `marks` are recorded only when the flow is about the page load. */
  async open(path, marks, record = true) {
    await this.page?.close();
    world.newPageLoad();
    const page = (this.page = await this.context.newPage());
    page.on("pageerror", (e) => this.errors.add(e.message));
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) this.errors.add(m.text()); }); // a 404 is listed by the server
    this.cdp = await this.context.newCDPSession(page);
    await this.cdp.send("Emulation.setCPUThrottlingRate", { rate: MODEL.slowerCpu[this.device] });
    const prices = Object.fromEntries(PRODUCTS.map((p) => [p.name, priceFor(this.signsIn, p)]));
    await page.addInitScript(inPage, { prices, storage: this.storage });
    // The clock survives a page that reloads itself: he still waits.
    await page.addInitScript((m) => { const { __lab: lab } = window; lab.t0 = Number((sessionStorage.labStart ??= String(performance.timeOrigin))); lab.watch(m); }, marks);
    const from = world.log.length;
    await page.goto(`https://${SITE}${BASE}/${path}`, { waitUntil: "commit" });
    await this.finish(marks, from, record && "load");
  }
  /** The page is there and quiet; nothing is measured yet. */
  async ready(path, marks) { await this.open(path, marks, false); }

  async tap(target, marks) {
    const aim = () => this.page.evaluate((t) => window.__lab.aim(t), target);
    if (!(await aim())) throw new Error(`nothing to tap: ${target}`);
    await this.quiet(300); // it may have scrolled
    const p = await aim();
    const from = world.log.length;
    await this.page.evaluate((m) => window.__lab.onRelease(m), marks);
    if (this.device === "phone") {
      await this.cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [p] });
      await sleep(80); // a real tap: a page may use this time
      await this.cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      await this.page.mouse.move(p.x, p.y, { steps: 4 });
      await sleep(150);
      await this.page.mouse.down();
      await sleep(80);
      await this.page.mouse.up();
    }
    await this.finish(marks, from, "tap");
  }
  async type(selector, word, marks) {
    await this.page.focus(selector);
    const from = world.log.length;
    await this.page.evaluate(([s, n, m]) => window.__lab.onTyping(s, n, m), [selector, word.length, marks]);
    for (const letter of word) { await this.page.keyboard.insertText(letter); await sleep(140); }
    await this.finish(marks, from, "type");
  }
  async scrollTo(name, marks) {
    const from = world.log.length;
    await this.page.evaluate(([n, m]) => window.__lab.chase(n, m), [name, marks]);
    await this.finish(marks, from, "scroll");
  }
  async back(marks) {
    const from = world.log.length;
    await this.page.evaluate((m) => window.__lab.goBack(m), marks);
    await this.finish(marks, from, "back");
  }
  /** He comes back tomorrow: the sign-in must be renewed and every kept file is past its 10 minutes. */
  async sleepOver() {
    await sleep(2500); // a page may put things away for later only when it has nothing else to do
    await this.page.evaluate(() => {
      for (const k of Object.keys(localStorage)) if (/^sb-.*-auth-token$/.test(k)) localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k)), expires_at: Math.floor(Date.now() / 1000) - 60 }));
    });
    world.yesterday = false;
    this.tomorrow = true;
  }

  /** Waits until everything he waits for was seen, then until the line is quiet, and writes the step down. */
  async finish(marks, from, record) {
    const until = Date.now() + PATIENCE;
    // A page that reloads itself starts watching again (open), so ask the new one.
    while (Date.now() < until && !(await within(until - Date.now(), this.page.evaluate(() => window.__lab.finished.then(() => true)).catch(() => sleep(50)))));
    await this.quiet();
    const r = await this.page.evaluate(() => window.__lab.report());
    if (arg("shots")) await this.page.screenshot({ path: join(arg("shots"), `${this.id}-${++this.shot}.png`) });
    const missed = Object.keys(marks).filter((m) => !r.marks[m]);
    if (missed.length) this.errors.add(`never seen: ${missed.join(", ")}`);
    if (record) this.steps.push({ ...r, kind: record, waits: marks, log: world.log.slice(from) });
  }
  async quiet(ms = 700) {
    const until = Date.now() + 12_000;
    while (Date.now() < until && (world.active > 0 || Date.now() - world.quietSince < ms)) await sleep(50);
  }
}

// --------------------------------------------------------------------- the flows --

const CHIPS = '[aria-label="סינון לפי קטגוריה"] button';
const inCategory = (c) => PRODUCTS.filter((p) => p.category === c).map((p) => p.name);
const WORD = "פנס"; // after "פנ" other products come first, so the last letter really has to change the screen
const withWord = PRODUCTS.filter((p) => p.name.includes(WORD)).map((p) => p.name);
const tenToTwenty = PRODUCTS.filter((p) => p.price >= 10 && p.price < 20).map((p) => p.name);
const CATEGORY = "הפתעות"; // none of its products is on the first screen
const [FIRST, , THIRD] = PRODUCTS;
const PAGE_2 = PRODUCTS[48].name, PAGE_3 = PRODUCTS[96].name;
const link = (p) => [`a[aria-label="פרטים על ${p.name}"]`];
const priced = { priced: true };
const grid = (a = {}) => ({ "the products": ["cards", a], "all photos on the screen": ["photos", a] });
const details = (p) => ({ "name and price": ["product", { name: p.name }], "a photo": ["productPhoto", { name: p.name, width: 400 }], "the big photo": ["productPhoto", { name: p.name, width: 800 }] });
const step = (p) => (p.display_qty > 1 ? p.display_qty : 1);
const CART = Object.fromEntries(some(7, 12).map((p) => [p.id, { qty: 2 * step(p), name: p.name, price: Number(priceFor("customer", p).replace(",", "")), sku: p.sku, picture_link: p.picture_link, display_qty: p.display_qty, display_name: p.display_name }]));
const BOTH = ["first visit", "next day"];
/** What came in overnight. A page may show yesterday's list first, so the new row is a wait of its own. */
const night = (list, row) => () => { list.unshift(row); return () => { list.shift(); }; };
const NEW_ORDER = { ...ORDERS[0], id: uuid("order", "new"), business_name: "לקוח מהלילה", order_items: [{ ...ORDERS[0].order_items[0], id: uuid("line", "new"), product_name: "מוצר מהלילה" }] };
const NEW_QUOTE = { ...QUOTES[0], number: QUOTES[0].number + 1, customer_name: "לקוח מהלילה" };
const [ORDER] = ORDERS, [QUOTE] = QUOTES;

/** `visits`: a page load, measured with an empty browser (a customer is already signed in) and again the next day:
 *  everything was kept, but each file must be checked with the site, and the sign-in must be renewed. */
const FLOWS = [
  { id: "home", who: "guest", title: "Home, guest", visits: BOTH, run: (v) => v.open("", { "the title": ["see", ["h1"]], "the categories": ["see", ["main a", SHOP[0][0]]] }) },
  { id: "view", who: "guest", title: "Public catalogue", visits: BOTH, run: (v) => v.open("view/", grid()) },
  { id: "view-category", who: "guest", title: "Public catalogue: another category", run: async (v) => { await v.ready("view/", grid()); await v.tap([CHIPS, CATEGORY], grid({ only: inCategory(CATEGORY) })); } },
  { id: "view-search", who: "guest", title: "Public catalogue: search", run: async (v) => { await v.ready("view/", grid()); await v.type("#kt-public-search", WORD, grid({ only: withWord })); } },
  { id: "view-next", who: "guest", title: "Public catalogue: scroll to page 2", run: async (v) => { await v.ready("view/", grid()); await v.scrollTo(PAGE_2, { "product 49": ["card", { name: PAGE_2 }] }); } },

  { id: "prices", who: "guest", title: "Public price list", visits: BOTH, run: (v) => v.open("prices/", grid(priced)) },

  { id: "home-customer", who: "customer", title: "Home, customer", visits: BOTH, run: (v) => v.open("", { "the button to his catalogue": ["see", ["main a", "לקטלוג"]], "the categories": ["see", ["main a", SHOP[0][0]]] }) },
  { id: "catalog", who: "customer", title: "Catalogue", visits: BOTH, run: (v) => v.open("catalog/", grid(priced)) },
  { id: "catalog-new-price", who: "customer", title: "Catalogue, after a price on the first screen went up", visits: ["next day"], overnight: () => { FIRST.price += 1; return () => { FIRST.price -= 1; }; }, run: (v) => v.open("catalog/", { "the new price": ["cards", priced] }) },
  { id: "catalog-category", who: "customer", title: "Catalogue: another category", run: async (v) => { await v.ready("catalog/", grid(priced)); await v.tap([CHIPS, CATEGORY], grid({ ...priced, only: inCategory(CATEGORY) })); } },
  { id: "catalog-price", who: "customer", title: "Catalogue: prices 10-20", run: async (v) => { await v.ready("catalog/", grid(priced)); await v.tap(['[aria-label="סינון לפי מחיר"] button', "₪10–20"], grid({ ...priced, only: tenToTwenty })); } },
  { id: "catalog-search", who: "customer", title: "Catalogue: search", run: async (v) => { await v.ready("catalog/", grid(priced)); await v.type("#kt-catalog-search", WORD, grid({ ...priced, only: withWord })); } },
  { id: "catalog-add", who: "customer", title: "Catalogue: add to cart", run: async (v) => {
    await v.ready("catalog/", grid(priced));
    await v.tap([`[data-pid="${FIRST.id}"] button`, "הוספה"], { "the quantity on the card": ["value", [`input[aria-label="כמות — ${FIRST.name}"]`, String(step(FIRST))]] });
    await v.tap([`button[aria-label="עוד — ${FIRST.name}"]`], { "one more": ["value", [`input[aria-label="כמות — ${FIRST.name}"]`, String(2 * step(FIRST))]] });
  } },
  { id: "product", who: "customer", title: "Open a product, and back", run: async (v) => {
    await v.ready("catalog/", grid(priced));
    await v.tap(link(THIRD), details(THIRD));
    await v.back({ "back: the same card, in its place": ["card", { name: THIRD.name, priced: true, inPlace: true }], "back: all photos": ["photos", priced] });
  } },
  { id: "deep", who: "customer", title: "Scroll to page 3, open a product, and back", run: async (v) => {
    const p = PRODUCTS[96];
    await v.ready("catalog/", grid(priced));
    await v.scrollTo(PAGE_3, { "product 97": ["card", { name: PAGE_3, priced: true }] });
    await v.tap([`[data-pid="${p.id}"] button`, "הוספה"], { "its quantity, with 144 cards on the page": ["value", [`input[aria-label="כמות — ${p.name}"]`, String(step(p))]] });
    await v.tap(link(p), details(p));
    await v.back({ "back: the same card, in its place": ["card", { name: p.name, priced: true, inPlace: true }] });
  } },
  { id: "product-link", who: "customer", title: "A link to a product", visits: BOTH, run: (v) => v.open(`product/?id=${THIRD.id}`, details(THIRD)) },
  { id: "account", who: "customer", title: "My orders", visits: BOTH, overnight: night(ORDERS, NEW_ORDER), run: (v) => v.open("account/", { "his orders": ["words", ORDER.order_items[0].product_name], ...(v.tomorrow && { "the order of this night": ["words", "מוצר מהלילה"] }) }) },
  { id: "cart", who: "customer", cart: CART, title: "Open the cart", run: async (v) => {
    await v.ready("catalog/", grid(priced));
    await v.tap(['button[aria-haspopup="dialog"]', "העגלה"], { "its lines": ["see", ['[role="dialog"]', Object.values(CART)[0].name]], "its photos": ["images", ['[role="dialog"] img']] });
  } },
  { id: "login", who: "guest", signsIn: "customer", title: "Sign in, until the catalogue", run: async (v) => {
    await v.ready("login/", { form: ["see", ["#login-password"]] });
    await v.page.fill('input[autocomplete="username"]', PEOPLE.customer.email);
    await v.page.fill("#login-password", "not a real password");
    await v.tap(["form button[type=submit]", "התחברות"], grid(priced));
  } },

  { id: "admin", who: "manager", title: "Manager home", visits: BOTH, overnight: night(ORDERS, NEW_ORDER), run: (v) => v.open("admin/", { "the orders": ["words", ORDER.business_name], ...(v.tomorrow && { "the order of this night": ["words", "לקוח מהלילה"] }) }) },
  { id: "quotes", who: "manager", title: "Quotes", visits: BOTH, overnight: night(QUOTES, NEW_QUOTE), run: (v) => v.open("admin/quotes/", { "the list": ["see", [`[data-testid="q-card-${QUOTE.number}"]`]], ...(v.tomorrow && { "the quote of this night": ["see", [`[data-testid="q-card-${NEW_QUOTE.number}"]`]] }) }) },
  { id: "quote", who: "manager", title: "Open a quote, and back", run: async (v) => {
    const n = QUOTE.number;
    await v.ready("admin/quotes/", { list: ["see", [`[data-testid="q-card-${n}"]`]] });
    await v.tap([`[data-testid="q-card-${n}"]`], { "its lines": ["see", ['[data-testid="q-line-1"]']], "checked with Rivhit": ["every", [["see", ['[data-testid="q-line-1"]']], ["gone", ["main p", "בודק מול רווחית"]]]] });
    await v.back({ "back: the list": ["see", [`[data-testid="q-card-${n}"]`]] });
  } },
  { id: "inventory", who: "manager", title: "Stock count", visits: BOTH, run: (v) => v.open("admin/inventory/", { "ready to count": ["see", ["main button", "המשך ספירה"]] }) },

  { id: "desktop-view", who: "guest", device: "desktop", title: "Desktop: public catalogue", visits: ["first visit"], run: (v) => v.open("view/", grid()) },
  { id: "desktop-catalog", who: "customer", device: "desktop", title: "Desktop: catalogue", visits: BOTH, run: (v) => v.open("catalog/", grid(priced)) },
  { id: "desktop-browse", who: "customer", device: "desktop", title: "Desktop: another category, then a product", run: async (v) => {
    await v.ready("catalog/", grid(priced));
    await v.tap([CHIPS, CATEGORY], grid({ ...priced, only: inCategory(CATEGORY) }));
    const p = PRODUCTS.find((x) => x.category === CATEGORY);
    await v.tap(link(p), details(p));
    await v.back({ "back: the same card, in its place": ["card", { name: p.name, priced: true, inPlace: true }] });
  } },
];

/** What the contract asks for (docs/performance/ROCKET.md, section 13): flow, visit, wait or page weight, at most.
 *  The weight of a page: 15 KB less than in docs/performance/rocket-baseline.json. */
const GOALS = [
  ["catalog", "next day", "the products", 600], ["catalog", "first visit", "the products", 1700], ["login", "", "the products", 1700], ["catalog-new-price", "next day", "the new price", 2100],
  ["catalog-category", "", "the products", 50], ["catalog-price", "", "the products", 50], ["view-category", "", "the products", 50], ["catalog-search", "", "the products", 50], ["view-search", "", "the products", 50],
  ["view-next", "", "product 49", 50], ["deep", "", "product 97", 200], ["catalog-add", "", "the quantity on the card", 50], ["deep", "", "its quantity, with 144 cards on the page", 50],
  ["product", "", "name and price", 100], ["product", "", "a photo", 100], ["product", "", "the big photo", 400], ["deep", "", "name and price", 100], ["deep", "", "a photo", 100], ["deep", "", "the big photo", 400],
  ["product", "", "back: the same card, in its place", 100], ["deep", "", "back: the same card, in its place", 300],
  ["product-link", "first visit", "name and price", 1700], ["product-link", "next day", "name and price", 600],
  ["view", "first visit", "the products", 900], ["view", "first visit", "all photos on the screen", 1300], ["home", "first visit", "the categories", 700],
  ["view", "next day", "the products", 500], ["home", "next day", "the categories", 500], ["home-customer", "next day", "the button to his catalogue", 500],
  ["cart", "", "its lines", 100], ["cart", "", "its photos", 400],
  ["account", "next day", "his orders", 600], ["admin", "next day", "the orders", 600], ["quotes", "next day", "the list", 600], ["inventory", "next day", "ready to count", 600],
  ["account", "first visit", "his orders", 1700], ["admin", "first visit", "the orders", 2100], ["quotes", "first visit", "the list", 2100], ["inventory", "first visit", "ready to count", 2100],
  ["quote", "", "its lines", 420], ["quote", "", "back: the list", 100],
  ["catalog", "first visit", "dataCalls", 1], ["catalog", "next day", "dataCalls", 2],
  ...Object.entries({ home: 219.2, view: 218.5, catalog: 226.6, "product-link": 217.4, account: 200.1, admin: 243.1, quotes: 275.3, inventory: 244.9 }).map(([id, kb]) => [id, "first visit", "js", kb]),
  ...["home", "view", "catalog", "product-link", "account", "admin", "quotes", "inventory"].flatMap((id) => [[id, "first visit", "longestTask", id === "catalog" ? 150 : 200], [id, "first visit", "layoutShift", 0.05]]),
];

// ------------------------------------------------------------------ the numbers --

const sorted = (xs) => [...xs].sort((a, b) => a - b);
const median = (xs) => (xs.length ? sorted(xs)[Math.floor((xs.length - 1) / 2)] : null);
const kb = (log, ...kinds) => Math.round(log.filter((e) => kinds.includes(e.kind)).reduce((n, e) => n + e.bytes, 0) / 102.4) / 10;

/** All runs of one flow → what is written down about it. */
function summarize({ flow, visit, runs }) {
  const steps = runs.map((r) => r.steps);
  const whole = steps.reduce((a, b) => (b.length > a.length ? b : a)); // a run may have stopped half way
  const waits = [];
  const add = (what, times, tasks = []) => waits.push({ what, median: median(times), runs: times, ...(tasks.length ? { task: median(tasks) } : {}) });
  whole.forEach((step, i) => {
    const here = steps.map((r) => r[i]).filter(Boolean);
    if (step.kind === "type") add("a letter to be drawn (the slowest)", here.filter((x) => x.letters.length).map((x) => Math.round(Math.max(...x.letters))));
    for (const what of Object.keys(step.waits)) {
      const seen = here.map((x) => x.marks[what]).filter(Boolean);
      add(what, seen.map((m) => Math.round(m.ms)), seen.map((m) => Math.round(m.task)));
    }
  });
  const loads = steps.map((r) => r.find((x) => x.kind === "load")).filter(Boolean);
  const page = loads.length && weigh(loads[0].log);
  if (page) Object.assign(page, { longestTask: median(loads.map((x) => Math.round(x.task))), layoutShift: median(loads.map((x) => Math.round(x.cls * 1000) / 1000)) });
  // Of one run: when each call left and came back, counted from the same moment as the waits.
  const calls = whole.map((x) => x.log.filter((e) => ["data", "auth", "proxy"].includes(e.kind)).map((e) => `${Math.round(e.start - x.t0)}-${Math.round(e.end - x.t0)} ${e.name}`));
  return { id: flow.id, visit, title: flow.title, waits, ...(page ? { page } : {}), calls, errors: [...new Set(runs.flatMap((r) => r.errors))] };
}
/** What a page load brought, in KB after compression. */
function weigh(all) {
  // Code that the page's own HTML does not name belongs to the pages behind its links.
  const html = all.find((e) => e.kind === "html")?.own;
  const log = all.map((e) => (["js", "css"].includes(e.kind) && html && !html.includes(e.name.split("/").pop()) ? { ...e, kind: "route" } : e));
  return {
    js: kb(log, "js"), css: kb(log, "css"), fonts: kb(log, "font"), html: kb(log, "html"), linkedPages: kb(log, "route"), data: kb(log, "data", "auth"), photos: kb(log, "photo", "proxy"),
    requests: log.filter((e) => e.kind !== "preflight").length, dataCalls: log.filter((e) => ["data", "auth"].includes(e.kind)).length,
  };
}

const table = (head, rows) => {
  const line = (cells) => `| ${cells.join(" | ")} |`;
  return [line(head), line(head.map((_, i) => (i > 1 ? "---:" : "---"))), ...rows.map(line)].join("\n");
};
const ms = (n) => (n === null || n === undefined ? "never" : n.toLocaleString("en-US"));

function show(result, before) {
  const old = new Map((before?.flows ?? []).flatMap((f) => f.waits.map((w) => [`${f.id} ${f.visit} ${w.what}`, w.median])));
  const rows = result.flows.flatMap((f) => f.waits.map((w, i) => {
    const was = old.get(`${f.id} ${f.visit} ${w.what}`);
    return [
      i ? "" : `${f.title}${f.visit ? `, ${f.visit}` : ""}`, w.what, ...(before ? [ms(was)] : []), ms(w.median), w.runs.length ? `${ms(Math.min(...w.runs))}-${ms(Math.max(...w.runs))}` : "",
      ...(before ? [was && w.median ? `${w.median <= was ? "-" : "+"}${Math.round(Math.abs(1 - w.median / was) * 100)}%` : ""] : []), w.task ? ms(w.task) : "",
    ];
  }));
  console.log(`\n${result.label}: waiting time in ms, the median of ${result.runs} runs. Phone 390x844 with a CPU ${MODEL.slowerCpu.phone} times slower, unless the row says desktop. Calls: ${result.model.calls}${MODEL.preflight ? `, ${MODEL.preflight} ms for each preflight` : ""}.\n`);
  console.log(table(["What he does", "He waits for", ...(before ? [before.label] : []), before ? result.label : "median", "range", ...(before ? ["change"] : []), "longest task"], rows));
  const pages = result.flows.filter((f) => f.page && f.visit === "first visit");
  console.log(`\nWhat a first visit downloads (KB after compression):\n`);
  console.log(table(["Page", "id", "JS", "CSS", "fonts", "HTML", "pages behind its links", "data", "photos", "requests", "of them data calls", "longest task ms", "layout shift"],
    pages.map((f) => [f.title, f.id, ...["js", "css", "fonts", "html", "linkedPages", "data", "photos", "requests", "dataCalls", "longestTask", "layoutShift"].map((k) => f.page[k])])));
  const goals = GOALS.flatMap(([id, visit, what, most]) => {
    const f = result.flows.find((x) => x.id === id && x.visit === visit);
    if (!f) return []; // not measured this time
    const got = f.page?.[what] ?? f.waits.find((w) => w.what === what)?.median;
    return [[`${id}${visit && `, ${visit}`}`, what, ms(most), ms(got), got <= most ? "yes" : "NO"]];
  });
  console.log(`\nThe goals of the contract: ${goals.filter((g) => g[4] === "yes").length} of ${goals.length} reached.\n`);
  console.log(table(["Flow", "What", "at most", "now", "reached"], goals));
  for (const f of result.flows) for (const e of f.errors) console.log(`! ${f.id} ${f.visit}: ${e}`);
  if (result.machine.busiestLoad > result.machine.cores) console.log(`! The machine was busy with other work (load ${result.machine.busiestLoad} on ${result.machine.cores} cores): the times are too long. Look at the lowest of each range, or run it again.`);
  if (result.unknown.length) console.log(`! The pages asked for things this lab does not know: ${result.unknown.join(", ")}`);
}

/** One run of one flow, by a person nobody has seen before. */
async function once(browser, refs, { flow, visit }, run) {
  Object.assign(world, { run, yesterday: visit === "next day", log: [] });
  const v = await new Visitor(browser, refs, flow).start();
  let undo;
  try {
    await flow.run(v);
    if (visit === "next day") {
      await v.sleepOver();
      v.steps = [];
      undo = flow.overnight?.();
      await flow.run(v);
    }
  } catch (e) { v.errors.add(String(e.message ?? e).split("\n")[0]); }
  undo?.();
  await v.close();
  return { steps: v.steps, errors: [...v.errors] };
}

async function main() {
  const out = resolve(arg("out"));
  if (!existsSync(join(out, "index.html"))) throw new Error(`${out} is not an exported site`);
  const photosBuilt = existsSync(join(out, "pimg", "480")) ? readdirSync(join(out, "pimg", "480")).length : 0;
  if (photosBuilt < PRODUCTS.length) console.warn(`WARNING: only ${photosBuilt} of ${PRODUCTS.length} product photos are in this build. Run --prepare before the build, or the photo times mean nothing.`);
  // The build decides which Supabase project it talks to, and so under which name it looks for the sign-in.
  const chunks = join(out, "_next", "static", "chunks");
  const refs = new Set(readdirSync(chunks).filter((f) => f.endsWith(".js")).flatMap((f) => [...readFileSync(join(chunks, f), "utf8").matchAll(/https:\/\/([a-z]{20})\.supabase\.co/g)].map((m) => m[1])));
  if (arg("shots")) mkdirSync(arg("shots"), { recursive: true });

  const { server, pin, port } = await startServer(out, await makePhotos());
  const { chromium } = await import("@playwright/test");
  const local = "/opt/pw-browsers/chromium"; // the container's own, as in playwright.config.ts
  const browser = await chromium.launch({
    executablePath: process.env.SPEEDLAB_CHROMIUM ?? (existsSync(local) ? local : undefined),
    args: ["--no-proxy-server", `--ignore-certificate-errors-spki-list=${pin}`, `--host-resolver-rules=MAP * 127.0.0.1:${port}, EXCLUDE 127.0.0.1`],
  });

  // Round by round: a heavy job of a neighbour then spoils one run of some flows, and not all the runs of one.
  const plan = FLOWS.filter((f) => new RegExp(arg("only", ".")).test(f.id)).flatMap((flow) => (flow.visits ?? [""]).map((visit) => ({ flow, visit, runs: [] })));
  let busiest = 0;
  for (let run = 0; run < RUNS; run++) for (const p of plan) {
    p.runs.push(await once(browser, refs, p, run));
    busiest = Math.max(busiest, loadavg()[0]);
    const { steps, errors } = p.runs[run];
    console.log(`${run + 1}/${RUNS} ${p.flow.id} ${p.visit}: ${steps.flatMap((x) => Object.entries(x.marks).map(([what, m]) => `${what} ${Math.round(m.ms)}`)).join(", ")}${errors.map((e) => ` ! ${e}`).join("")}`);
  }
  // How fast this machine is, to compare two results: a fixed sum, slowed down like the phone.
  const page = await browser.newPage();
  await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: MODEL.slowerCpu.phone });
  const sum = await page.evaluate(() => [0, 0, 0, 0, 0].map(() => { const t = performance.now(); let x = 0; for (let i = 0; i < 2e7; i++) x += Math.sqrt(i); return x > 0 ? Math.round(performance.now() - t) : 0; }));
  const version = browser.version();
  await browser.close();
  server.close();

  const { slowerCpu, ...waits } = MODEL;
  const result = {
    label: arg("label", "result"), date: new Date().toISOString(), runs: RUNS, chromium: version, machine: { cores: cpus().length, cpu: cpus()[0].model, fixedSumMs: median(sum), busiestLoad: Math.round(busiest * 10) / 10 },
    model: { ...waits, slowerCpu, calls: has("h2") ? "all on one connection" : "a new connection when none is free", newFunctions: !has("old-db") }, unknown: [...world.unknown], flows: plan.map(summarize),
  };
  const before = arg("compare") && JSON.parse(readFileSync(arg("compare"), "utf8"));
  show(result, before);
  if (arg("json")) {
    // One flow per line: short to read, and git shows what changed.
    const { flows: list, ...head } = result;
    writeFileSync(arg("json"), `${JSON.stringify(head, null, 1).slice(0, -2)},\n "flows": [\n  ${list.map((f) => JSON.stringify(f)).join(",\n  ")}\n ]\n}\n`);
    console.log(`\nWritten to ${arg("json")}`);
  }
}

if (has("prepare")) await prepare(resolve(arg("prepare")));
else if (has("list")) for (const f of FLOWS) console.log(`${f.id.padEnd(18)} ${f.title}`);
else if (arg("out")) await main();
else console.log(readFileSync(new URL(import.meta.url), "utf8").split("\n\n")[0].replace(/^\/\/ ?/gm, ""));
