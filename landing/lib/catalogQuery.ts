// Browse and search the catalogue that is already on this phone: no React, no
// network, about 3 ms on a phone.
//
// The answer is the one the server gives today: search_products for a customer,
// catalog_public / catalog_public_prices for a guest (supabase/catalog-live.sql).
// Same products, same order, same "similar results" note. tests/parity/ proves
// it against a real Postgres; docs/performance/ROCKET.md section 6 is the rule.

import type { Catalog, CatalogRow } from "./catalogStore";
import { orderExactFirst, sanitizeQuery } from "./searchRank";
import { trigrams, wordSimilarity } from "./trgm";

export type Query = {
  text: string;
  /** A category name, or "all". */
  category: string;
  /** Price bucket: from `lo`, up to and not including `hi`. */
  lo?: number;
  hi?: number;
  sort: "name" | "price_asc" | "price_desc";
};
/** ALL the products found, in order; the page decides how many it draws. */
export type Found = { rows: readonly CatalogRow[]; search: boolean; fuzzy: boolean };

/** The pages the server used to send. "Exact first" is still done inside each one. */
const BLOCK = 48;

/** `text ilike '%<s>%'`. A backslash is LIKE's escape: the next character is
 *  plain. As the last character it turns the closing % into a real percent sign. */
function contains(s: string): (text: string | null) => boolean {
  let plain = "", atEnd = false;
  const cs = [...s];
  for (let i = 0; i < cs.length; i++) {
    if (cs[i] !== "\\") plain += cs[i];
    else if (i + 1 < cs.length) plain += cs[++i];
    else { plain += "%"; atEnd = true; }
  }
  const p = plain.toLowerCase();
  return (text) => {
    if (!text) return false;
    const t = text.toLowerCase();
    return atEnd ? t.endsWith(p) : t.includes(p);
  };
}

// The pieces of a name are made once per row object. A row that did not change
// keeps its object (catalogStore), so a refresh does not make them again.
const pieces = new WeakMap<object, number[]>();
function piecesOf(row: { name: string }): number[] {
  let t = pieces.get(row);
  if (!t) pieces.set(row, (t = trigrams(row.name)));
  return t;
}

/** Runs it when the browser has nothing better to do, at the latest after a few
 *  seconds. (Safari has no requestIdleCallback.) */
export function whenIdle(run: () => void): void {
  if (window.requestIdleCallback) window.requestIdleCallback(run, { timeout: 3000 });
  else window.setTimeout(run, 300);
}

/** Makes the pieces ahead, a little at a time, so the first letter of a search
 *  is as fast as the others: all at once would block a phone for 90 ms. */
export function warmSearch(rows: readonly CatalogRow[], from = 0): void {
  if (from >= rows.length) return;
  whenIdle(() => {
    for (const r of rows.slice(from, from + 100)) piecesOf(r);
    warmSearch(rows, from + 100);
  });
}

/** [row, rank] in the server's order: rank down, then name. The rows come in
 *  the server's name order and the sort is stable, so the array gives the name. */
export function ranked(rows: readonly CatalogRow[], s: string, member: boolean): [CatalogRow, number][] {
  const has = contains(s);
  const q = trigrams(s);
  const letters = [...s].length;
  if (member && letters < 2) return []; // search_products: length(qq) >= 2
  const all = rows.map((r): [CatalogRow, number] =>
    [r, has(r.name) || (member && (has(r.sku) || has(r.barcode))) ? 1 : wordSimilarity(q, piecesOf(r))]);
  // catalog_public: one letter drops nothing.
  const kept = letters < 2 ? all : all.filter(([, rank]) => rank >= 0.3);
  return kept.sort((a, b) => b[1] - a[1]);
}

/** `pays`: what one of it costs this person, for the price bucket and the order by price. Without it the list price,
 *  which is what the server went by: with 12% off, "₪5–10" had cards of ₪4.40 in it. */
export function runQuery(c: Pick<Catalog, "rows">, q: Query, rules: "member" | "public", pays: (r: CatalogRow) => number | null = (r) => r.price): Found {
  const member = rules === "member";
  const s = sanitizeQuery(q.text);
  const inCategory = q.category === "all" ? c.rows : c.rows.filter((r) => r.category === q.category);

  if (member ? s.length < 2 : s === "") {
    const { lo, hi } = q;
    let hit = inCategory;
    if (lo !== undefined || hi !== undefined) {
      hit = hit.filter((r) => { const x = pays(r); return x !== null && (lo === undefined || x >= lo) && (hi === undefined || x < hi); });
    }
    if (s) {
      const has = contains(s);
      hit = hit.filter((r) => has(r.name) || has(r.sku) || has(r.barcode));
    }
    if (q.sort !== "name") {
      const up = q.sort === "price_asc" ? 1 : -1;
      hit = hit.map((r): [CatalogRow, number] => [r, pays(r) ?? 0]).sort((a, b) => (a[1] - b[1]) * up).map(([r]) => r);
    }
    return { rows: hit, search: false, fuzzy: false };
  }

  // A customer's search looks in all categories, a guest's in the chosen one.
  const list = ranked(member ? c.rows : inCategory, s, member);
  const rows: CatalogRow[] = [];
  for (let i = 0; i < list.length; i += BLOCK) rows.push(...orderExactFirst(list.slice(i, i + BLOCK).map(([r]) => r), s));
  const fuzzy = s.length >= 2 && list.length > 0 && !list.slice(0, BLOCK).some(([, rank]) => rank >= 0.55);
  return { rows, search: true, fuzzy };
}

export type Shown = Found & {
  /** Only the chosen category was searched. */
  only: boolean;
  /** He searched in a category that has nothing like it, and sees the others instead. */
  notHere: boolean;
  /** How many more the other categories have. */
  more: number;
};
/** What a customer sees. A search stays in the category he stands in; `everywhere`: he asked for all of them. */
export function shownFor(c: Pick<Catalog, "rows">, q: Query, everywhere: boolean, pays?: (r: CatalogRow) => number | null): Shown {
  const all = runQuery(c, q, "member", pays);
  if (!all.search || q.category === "all" || everywhere) return { ...all, only: false, notHere: false, more: 0 };
  const here = runQuery({ rows: c.rows.filter((r) => r.category === q.category) }, q, "member", pays);
  // Only something similar here, and the thing itself somewhere else: that is what he looks for.
  if (!here.rows.length || (here.fuzzy && !all.fuzzy)) return { ...all, only: false, notHere: all.rows.length > 0, more: 0 };
  return { ...here, only: true, notHere: false, more: Math.max(0, all.rows.length - here.rows.length) };
}
