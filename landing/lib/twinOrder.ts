// Was this order written a second time? An order without a customer waits, and then the same goods are typed again for the right
// one. Each order goes into Rivhit once, but these are two orders: sent both, the customer is asked for everything twice. Nothing is decided here, the screen only says it (app/admin/components/OrderPush.tsx).
// Pure. tests/twinOrder.test.mjs.

type Line = { product_id?: string | null; product_name: string };
export type TwinRow = { id: string; status: string; created_at: string; rivhit_customer_id?: number | null; order_items?: Line[] | null };

const DAYS = 7;
/** Fewer products than this in common say nothing: many customers take the same three. */
const LEAST = 4;
const products = (o: TwinRow) => new Set((o.order_items ?? []).map((i) => i.product_id || i.product_name));

/**
 * The order that looks like this one: nearly all the products of `o` are in it, and it is of the same week. `same` of `lines`
 * products. Only said on the order that somebody still has to decide about: the one without a customer, and of two for the same
 * customer the later one. Two customers who take the same are two orders.
 */
export function twinOf<T extends TwinRow>(o: T, all: readonly T[]): { order: T; same: number; lines: number } | null {
  const mine = products(o);
  if (o.status === "cancelled" || mine.size < LEAST) return null;
  const at = Date.parse(o.created_at), who = o.rivhit_customer_id ?? null;
  let best: { order: T; same: number; lines: number } | null = null;
  for (const x of all) {
    if (x.id === o.id || x.status === "cancelled" || Math.abs(Date.parse(x.created_at) - at) > DAYS * 86_400_000) continue;
    const other = x.rivhit_customer_id ?? null;
    if (who !== null && (other !== who || Date.parse(x.created_at) > at)) continue;
    // Both without a customer: the later one says it.
    if (who === null && other === null && Date.parse(x.created_at) > at) continue;
    const theirs = products(x);
    let same = 0;
    for (const p of mine) if (theirs.has(p)) same++;
    if (same >= LEAST && same >= mine.size * 0.75 && same > (best?.same ?? 0)) best = { order: x, same, lines: mine.size };
  }
  return best;
}
