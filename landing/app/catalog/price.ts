// What one product costs this customer, for the card and for the product view.
//
// Rows, special prices and discount are always taken from ONE Catalog object: they
// came in one answer of the server. The discount of the profile may be newer or
// older than the prices, and the two together would be a price nobody pays.

import type { Catalog, CatalogRow } from "../../lib/catalogStore";
import { hasSpecialPrice, resolvePrice } from "../../lib/pricing";

export type Price = {
  /** null = the price is not known. Drawn as an empty line, never as ₪0.00. */
  pays: number | null;
  /** Before the fixed discount (a price set for everybody counts as the list price). */
  list: number | null;
  /** A price the manager set for him: final, and no discount badge beside it. */
  special: boolean;
};

export function priceOf(p: CatalogRow, { priceMap, discount }: Pick<Catalog, "priceMap" | "discount">): Price {
  const special = hasSpecialPrice(p.id, priceMap);
  const list = priceMap.get(p.id)?.all ?? p.price;
  if (list === null && !special) return { pays: null, list, special };
  return { pays: resolvePrice(p.id, list ?? 0, priceMap, discount), list, special };
}
