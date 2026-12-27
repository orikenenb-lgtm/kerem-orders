// What a manager changes on the prices of ONE order: a percentage for all of it, and the price of single products.
// Pure rules, no storage (that is lib/orderFor.ts), so the list, the open product, the cart and the check before sending
// work out the same price with the same resolvePrice (lib/pricing.ts).
//
// * A price set by hand is final. No discount comes off it.
// * The percentage comes INSTEAD of the customer's fixed discount and not on top of it (as in D-021): whoever writes 15%
//   means 15%, and not 23.5%. A price that was agreed with this customer is lower than the list, so there it comes off that one.

import type { PriceMap } from "./pricing";

export type Terms = {
  /** 0 = none, and then the customer's own discount counts. */
  pct: number;
  /** product id → the price of one unit, set by hand. */
  prices: Readonly<Record<string, number>>;
};
export const NO_TERMS: Terms = { pct: 0, prices: {} };
export const MAX_PRICE = 1_000_000;

export function withTerms(map: PriceMap, t: Terms): PriceMap {
  const byHand = Object.entries(t.prices);
  if (!t.pct && !byHand.length) return map;
  const next: PriceMap = new Map(map);
  if (t.pct) for (const [id, p] of map) if (p.mine !== undefined) next.set(id, { all: p.mine });
  for (const [id, price] of byHand) { const under = next.get(id) ?? {}; next.set(id, { ...under, mine: price, under }); }
  return next;
}

/** What he typed, as a number with at most two decimals: "12.5", "12,50", "1,200", "₪38". null = this is no such number. */
function typed(text: string, most: number): number | null {
  const s = text.replace(/[\s₪%\u200e\u200f]/g, "");
  // A comma is a decimal point only when it is alone and one or two digits stand behind it.
  const n = /^\d*,\d{1,2}$/.test(s) ? s.replace(",", ".") : s.replace(/,/g, "");
  if (!/^(\d+\.?\d*|\.\d+)$/.test(n)) return null;
  const x = Math.round(Number(`${Number(n)}e2`)) / 100;
  return x <= most ? x : null;
}
export const typedPrice = (text: string): number | null => typed(text, MAX_PRICE);
export const typedPercent = (text: string): number | null => typed(text, 100);

/** What is stored may be damaged or from another version. */
export function cleanTerms(x: unknown): Terms {
  const o = (x && typeof x === "object" ? x : {}) as { pct?: unknown; prices?: unknown };
  const ok = (n: unknown, most: number): n is number => typeof n === "number" && n >= 0 && n <= most;
  const prices = Object.fromEntries(Object.entries(o.prices && typeof o.prices === "object" ? o.prices : {}).filter(([, p]) => ok(p, MAX_PRICE))) as Record<string, number>;
  const pct = ok(o.pct, 100) ? o.pct : 0;
  return pct || Object.keys(prices).length ? { pct, prices } : NO_TERMS;
}
