// For which customer a manager is ordering now (supabase/2026-12-orders-for-customers.sql).
//
// Every customer card of Rivhit can be chosen, also one without an account here. From then on the catalogue, the open
// product and the cart show THAT customer's prices, and the order carries his card. The choice ends with the order:
// the next one must not go to the same customer by accident.

import { useMemo, useSyncExternalStore } from "react";
import { getCart, updateCart, type Cart } from "./cartStore";
import { getCatalog, useCatalog, type Catalog } from "./catalogStore";
import { currentUid, subscribe as onIdentity } from "./identity";
import { buildPriceMap, resolvePrice, type PriceMap, type PriceOverrideRow } from "./pricing";
import { supabase } from "./supabaseClient";
import { discountPct } from "./ui";

export type CustomerCard = { rivhit_id: number; name: string; city: string | null; phone: string | null; discount_percent: number; user_id: string | null; last_order_at: string | null };
export type OrderFor = Omit<CustomerCard, "last_order_at"> & { overrides: PriceOverrideRow[]; at: number };

const KEY = "kt_order_for:";
/** A choice of yesterday is forgotten: nobody remembers it, and the order would go to the wrong customer. */
const KEEP_MS = 12 * 60 * 60 * 1000;

let now: OrderFor | null = null;
let read = "";
const listeners = new Set<() => void>();

function stored(uid: string): OrderFor | null {
  try {
    const x = JSON.parse(window.localStorage.getItem(KEY + uid) ?? "null") as OrderFor | null;
    const age = Date.now() - Number(x?.at);
    return x && Number(x.rivhit_id) > 0 && typeof x.name === "string" && Array.isArray(x.overrides) && age > -60_000 && age < KEEP_MS ? x : null;
  } catch { return null; }
}
export function getOrderFor(): OrderFor | null {
  const uid = currentUid() ?? "";
  if (uid !== read) { read = uid; now = uid ? stored(uid) : null; }
  return now;
}
function set(next: OrderFor | null): void {
  const uid = currentUid();
  if (!uid) return;
  read = uid;
  now = next;
  try { if (next) window.localStorage.setItem(KEY + uid, JSON.stringify(next)); else window.localStorage.removeItem(KEY + uid); } catch { /* this page remembers */ }
  for (const f of [...listeners]) f();
}
const subscribe = (f: () => void) => {
  listeners.add(f);
  const off = onIdentity(f);
  const other = (e: StorageEvent) => { if (e.key?.startsWith(KEY)) { read = "\u0000"; f(); } };
  window.addEventListener("storage", other);
  return () => { listeners.delete(f); off(); window.removeEventListener("storage", other); };
};
export const useOrderFor = (): OrderFor | null => useSyncExternalStore(subscribe, getOrderFor, () => null);

/** The prices for everybody stay; the special ones are his and not the manager's. */
export function pricesFor(general: PriceMap, f: Pick<OrderFor, "overrides" | "user_id">): PriceMap {
  const all: PriceOverrideRow[] = [...general].flatMap(([product_id, p]) => (p.all === undefined ? [] : [{ product_id, user_id: null, price: p.all }]));
  return buildPriceMap([...all, ...f.overrides], f.user_id);
}

/** The catalogue with the prices of whoever the order is for. */
export function useShopCatalog(): Catalog {
  const c = useCatalog("member");
  const f = useOrderFor();
  return useMemo(() => (f ? { ...c, discount: f.discount_percent, priceMap: pricesFor(c.priceMap, f) } : c), [c, f]);
}

/** What is in the cart already gets the prices of the new choice. */
function reprice(f: OrderFor | null): void {
  const c = getCatalog("member");
  const map = f ? pricesFor(c.priceMap, f) : c.priceMap, discount = f ? f.discount_percent : c.discount;
  if (!Object.keys(getCart()).length) return;
  updateCart((cart) => {
    const next: Cart = {};
    for (const [id, l] of Object.entries(cart)) {
      const list = c.byId.get(id)?.price;
      next[id] = list === null || list === undefined ? l : { ...l, price: resolvePrice(id, list, map, discount) };
    }
    return next;
  });
}

/** null = the server did not answer. */
export async function findCustomers(q: string): Promise<CustomerCard[] | null> {
  const { data, error } = await supabase.rpc("manager_customers", { p_q: q });
  return error ? null : ((data ?? []) as CustomerCard[]).map((c) => ({ ...c, discount_percent: discountPct(c.discount_percent) }));
}
async function specialPrices(user_id: string | null): Promise<PriceOverrideRow[] | null> {
  if (!user_id) return [];
  const { data, error } = await supabase.from("price_overrides").select("product_id,user_id,price").eq("user_id", user_id);
  return error ? null : ((data ?? []) as PriceOverrideRow[]).filter((r) => r.user_id === user_id);
}

/** false = his prices did not come, so nothing was chosen. */
export async function chooseCustomer(c: CustomerCard): Promise<boolean> {
  const uid = currentUid();
  const overrides = await specialPrices(c.user_id);
  if (!overrides || currentUid() !== uid) return false;
  const { rivhit_id, name, city, phone, discount_percent, user_id } = c;
  const f: OrderFor = { rivhit_id, name, city, phone, discount_percent, user_id, overrides, at: Date.now() };
  set(f);
  reprice(f);
  return true;
}
export function clearCustomer(repriced = true): void {
  if (!getOrderFor()) return;
  set(null);
  if (repriced) reprice(null);
}
/** As the database has him now. "gone": his card is not active any more. null = no answer. */
export async function freshCustomer(f: OrderFor): Promise<OrderFor | "gone" | null> {
  const [rows, overrides] = await Promise.all([findCustomers(String(f.rivhit_id)), specialPrices(f.user_id)]);
  if (!rows) return null;
  const c = rows.find((x) => x.rivhit_id === f.rivhit_id);
  if (!c) return "gone";
  const his = c.user_id === f.user_id ? overrides : await specialPrices(c.user_id);
  return his && { ...f, name: c.name, city: c.city, phone: c.phone, discount_percent: c.discount_percent, user_id: c.user_id, overrides: his };
}
