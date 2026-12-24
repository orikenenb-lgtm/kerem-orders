// Build-time data of the public catalogue: for the product pages (/p/ and
// /p/<id>/), for the first products in the HTML of /, /view and /prices
// (getFirstScreen), and for /public-catalog.json.
//
// Google can only index what is in the HTML it downloads. Every product page
// on the site so far was either behind the sign-in (/catalog, /product) or a
// client-rendered list (/view), so not one of the ~940 products was findable
// by name. These pages are generated once per deploy as plain static HTML.
//
// EXPOSURE: nothing new. The list comes from catalog_public_snapshot(), or
// where it is not installed from catalog_public() and catalog_public_categories()
// — the exact anon RPCs the public /view catalogue already calls from every
// visitor's browser — and a page shows only what /view shows: name, photo,
// category. Never a price, sku/barcode or stock count. Products hidden by the
// manager or moved to "ניגמרים" are not in them, so they get no page.
//
// FAILURE: if the list cannot be read the build FAILS, on purpose. A failed
// deploy leaves the live site exactly as it was; publishing with zero
// products would delete every product page Google has indexed.
//
// Local test builds have no network to Supabase: KEREM_PUBLIC_PRODUCTS_FIXTURE
// points at a JSON file { categories, products } used instead.

import { readFileSync } from "node:fs";
import type { FirstScreen, Settings } from "./catalogStore";
import { featureFlags } from "./featureFlags";
import { SUPABASE_KEY, SUPABASE_URL } from "./supabaseUrl";

export type PublicItem = {
  id: string;
  name: string;
  picture_link: string;
  category: string;
  rotation_override: number | null;
};
export type PublicCategory = { category: string; n: number };
/** The products are in the server's order of names. */
export type PublicCatalogData = {
  categories: PublicCategory[];
  products: PublicItem[];
  /** Of catalog_public_snapshot(): the browser sends it back and gets the list
   *  only when it changed. Missing = the function is not installed, and then the
   *  browser does not wait to hear that from the server. */
  version?: string | null;
  settings?: Settings;
};

/** The id of the one page generated when there are no product pages (flag
 *  off): a static export needs at least one path per dynamic route. */
export const PLACEHOLDER_ID = "_";

const PAGE = 60; // catalog_public() caps lim at 60

/** null = the function is not installed in the database (404). */
async function ask(path: string, body?: Record<string, unknown>): Promise<unknown> {
  let last: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
        method: body ? "POST" : "GET",
        headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return (await r.json()) as unknown;
    } catch (e) {
      last = e;
      if (attempt < 3) await new Promise((res) => setTimeout(res, 2000 * attempt));
    }
  }
  throw new Error(`public product pages: ${path} failed 3 times (${String((last as Error)?.message ?? last)}) — build stopped so the live site keeps its current pages`);
}

const item = (r: PublicItem): PublicItem =>
  ({ id: r.id, name: r.name, picture_link: r.picture_link, category: r.category, rotation_override: r.rotation_override ?? null });

/** Everything in one call (supabase/2026-12-rocket.sql), or null when it is not there. */
async function readSnapshot(): Promise<PublicCatalogData | null> {
  if (!featureFlags.ff_one_call) return null;
  const s = (await ask("rpc/catalog_public_snapshot", { p_prices: false, p_have: null })) as PublicCatalogData | null;
  if (!s || typeof s.version !== "string" || !Array.isArray(s.products) || !Array.isArray(s.categories)) return null;
  // Field by field: what goes into the HTML is decided here, not by the database.
  return { version: s.version, settings: s.settings ?? {}, categories: s.categories.map((c) => ({ category: c.category, n: c.n })), products: s.products.map(item) };
}

async function readPages(): Promise<PublicCatalogData> {
  const list = async <T>(name: string, body: Record<string, unknown>): Promise<T[]> => {
    const rows = await ask(`rpc/${name}`, body);
    if (!Array.isArray(rows)) throw new Error(`public product pages: ${name} did not answer with a list`);
    return rows as T[];
  };
  const categories = await list<PublicCategory>("catalog_public_categories", {});
  // catalog_public() orders by name only, and a dozen names repeat — rows that
  // tie across a page boundary are not guaranteed to come back in the same
  // order on the next call, so one pass could skip one. Collect by id and
  // repeat the pass (at most 3) until every row the RPC counts is in hand.
  // `at` = its place in the list, so the order of names survives the repeats.
  const byId = new Map<string, { at: number; row: PublicItem }>();
  let total = 0;
  for (let pass = 1; pass <= 3; pass++) {
    for (let off = 0; ; off += PAGE) {
      const rows = await list<PublicItem & { total?: number }>("catalog_public", { q: null, cat: "all", lim: PAGE, off });
      rows.forEach((r, i) => {
        total = Math.max(total, Number(r.total) || 0);
        byId.set(r.id, { at: off + i, row: item(r) });
      });
      if (rows.length < PAGE) break;
      if (off > 20_000) throw new Error("public product pages: catalog_public paging did not end");
    }
    if (byId.size >= total) break;
  }
  if (byId.size < total) console.warn(`public product pages: ${byId.size} of ${total} products read`);
  const settings = await ask("site_settings?select=key,value&key=in.(min_order_total,prices_include_vat)");
  return {
    categories,
    products: [...byId.values()].sort((a, b) => a.at - b.at).map((x) => x.row),
    settings: Object.fromEntries((Array.isArray(settings) ? settings : []).map((r: { key: string; value: string }) => [r.key, r.value])),
  };
}

async function load(): Promise<PublicCatalogData> {
  if (!featureFlags.ff_public_product_pages && !featureFlags.ff_products_in_html) return { categories: [], products: [] };

  const fixture = process.env.KEREM_PUBLIC_PRODUCTS_FIXTURE;
  // Any version: no version would tell the browsers that the database is an old one.
  if (fixture) return { version: "fixture", ...(JSON.parse(readFileSync(fixture, "utf8")) as PublicCatalogData) };

  // null = not installed. An error is something else: the old calls may still work.
  const snapshot = await readSnapshot().catch(() => undefined);
  const data = snapshot ?? { ...(await readPages()), version: snapshot === null ? null : "unknown" };
  if (data.products.length === 0) {
    throw new Error("public product pages: the public catalogue has 0 products — build stopped so the live site keeps its current pages");
  }
  return data;
}

// One read per build worker, shared by generateStaticParams, every page,
// generateMetadata and the sitemap.
let cached: Promise<PublicCatalogData> | null = null;
const read = () => (cached ??= load());

/** For the product pages: empty when they are switched off. */
export async function getPublicCatalog(): Promise<PublicCatalogData> {
  return featureFlags.ff_public_product_pages ? read() : { categories: [], products: [] };
}

/** How many products a page has in its HTML: the first page of the grid. */
const FIRST_ROWS = 48;
const builtAt = Date.now();

/** What useCatalog() starts from: the first products by name, without prices.
 *  No rows (flag off, a test build without products) = the page loads as before. */
export async function getFirstScreen(rows = FIRST_ROWS): Promise<FirstScreen> {
  const { categories, products, version, settings } = featureFlags.ff_products_in_html ? await read() : { categories: [], products: [] };
  return { rows: products.slice(0, rows), categories, total: products.length, version: version ?? null, builtAt, settings: settings ?? {} };
}

/** Stable in-page anchor for a category on the /p/ index (its position in
 *  the Rivhit group order — Hebrew ids work but are ugly in a shared URL). */
export function categoryAnchor(categories: PublicCategory[], category: string): string {
  const i = categories.findIndex((c) => c.category === category);
  return i >= 0 ? `cat-${i + 1}` : "";
}
