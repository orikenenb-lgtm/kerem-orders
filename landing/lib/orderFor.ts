// The order a manager is making now: for which customer, and what he changed on its prices
// (supabase/2026-12-orders-for-customers.sql, docs/DECISIONS.md D-032 and D-035).
//
// Every customer card of Rivhit can be chosen, also one without an account here, or a new customer is written down. From then
// on the catalogue, the open product and the cart show THAT customer's prices, and the order carries his card. All of it ends
// with the order: the next one must not go to the same customer, or at the same prices, by accident.

import { useMemo, useSyncExternalStore } from "react";
import { getCart, updateCart, type Cart } from "./cartStore";
import { getCatalog, useCatalog, type Catalog } from "./catalogStore";
import { currentUid, getIdentity, subscribe as onIdentity } from "./identity";
import { cleanTerms, NO_TERMS, withTerms, type Terms } from "./orderTerms";
import { buildPriceMap, resolvePrice, type PriceMap, type PriceOverrideRow } from "./pricing";
import { supabase } from "./supabaseClient";
import { discountPct } from "./ui";

export type CustomerCard = { rivhit_id: number; name: string; city: string | null; phone: string | null; discount_percent: number; user_id: string | null; last_order_at: string | null };
/** Written into orders.new_customer. His card in Rivhit is opened on the way there (supabase/functions/rivhit-push). */
export type NewCustomer = { name: string; phone: string; city: string; vat_number: string };
/** `added`: he has no card yet, and rivhit_id is 0. */
export type OrderFor = Omit<CustomerCard, "last_order_at"> & { added?: NewCustomer; overrides: PriceOverrideRow[]; at: number };

const KEY = "kt_order_for:", TERMS = "kt_order_terms:";
/** A choice of yesterday is forgotten: nobody remembers it, and the order would go to the wrong customer. */
const KEEP_MS = 12 * 60 * 60 * 1000;

type Order = { f: OrderFor | null; terms: Terms };
const NOTHING: Order = { f: null, terms: NO_TERMS };
let now: Order = NOTHING;
let read = "";
const listeners = new Set<() => void>();
const ring = () => { for (const f of [...listeners]) f(); };

/** The last decision about the customer counts, whatever it is: another one, a new one, none, or the question closed. The prices
 *  of a customer who was chosen before it may still be on their way, and must not bring him back (they did, and the order went to
 *  the wrong one). */
let turn = 0;
/** Whose prices are on their way now (rivhit_id). */
let coming: number | null = null;
const decide = (who: number | null = null): number => { coming = who; return ++turn; };

const lately = (at: unknown) => { const age = Date.now() - Number(at); return age > -60_000 && age < KEEP_MS; };
function stored(uid: string): Order {
  const get = (key: string): Record<string, unknown> | null => { try { return JSON.parse(window.localStorage.getItem(key + uid) ?? "null"); } catch { return null; } };
  const x = get(KEY) as OrderFor | null, t = get(TERMS);
  return {
    f: x && (Number(x.rivhit_id) > 0 || !!x.added?.name) && typeof x.name === "string" && Array.isArray(x.overrides) && lately(x.at) ? x : null,
    // As long as there are lines, their prices stay what he made them.
    terms: t && (lately(t.at) || Object.keys(getCart()).length > 0) ? cleanTerms(t) : NO_TERMS,
  };
}
/** Only a manager orders for others and sets prices, whatever is stored on the phone. */
const whose = (): string => (getIdentity().profile?.role === "manager" ? currentUid() ?? "" : "");
function order(): Order {
  const uid = whose();
  if (uid !== read) { read = uid; now = uid ? stored(uid) : NOTHING; }
  return now;
}
function set(change: Partial<Order>): void {
  const uid = whose();
  if (!uid) return;
  now = { ...order(), ...change };
  const keep = (key: string, x: object | null) => { try { if (x) window.localStorage.setItem(key + uid, JSON.stringify(x)); else window.localStorage.removeItem(key + uid); } catch { /* this page remembers */ } };
  if ("f" in change) keep(KEY, now.f);
  if ("terms" in change) keep(TERMS, now.terms === NO_TERMS ? null : { ...now.terms, at: Date.now() });
  ring();
}
const subscribe = (f: () => void) => {
  listeners.add(f);
  const off = onIdentity(f);
  const other = (e: StorageEvent) => {
    if (e.key !== null && !e.key.startsWith(KEY) && !e.key.startsWith(TERMS)) return;
    // Another tab chose after this one, or sent the order.
    if (!e.key?.startsWith(TERMS)) decide();
    read = "\u0000"; f();
  };
  window.addEventListener("storage", other);
  return () => { listeners.delete(f); off(); window.removeEventListener("storage", other); };
};
/** Tells when the order gets another customer or other prices. */
export const onOrder = subscribe;
export const getOrderFor = (): OrderFor | null => order().f;
export const useOrderFor = (): OrderFor | null => useSyncExternalStore(subscribe, getOrderFor, () => null);
/** The customer who was chosen and is not here yet, or null. Until then nothing can be sent. */
export const getComing = (): number | null => coming;
export const useComing = (): number | null => useSyncExternalStore(subscribe, getComing, () => null);
/** He closed the question while a customer was on his way: that one does not come. */
export function cancelChoice(): void { if (coming === null) return; decide(); ring(); }
export const getTerms = (): Terms => order().terms;
export const useTerms = (): Terms => useSyncExternalStore(subscribe, getTerms, () => NO_TERMS);

/** The prices for everybody stay; the special ones are his and not the manager's. */
export function pricesFor(general: PriceMap, f: Pick<OrderFor, "overrides" | "user_id">): PriceMap {
  const all: PriceOverrideRow[] = [...general].flatMap(([product_id, p]) => (p.all === undefined ? [] : [{ product_id, user_id: null, price: p.all }]));
  return buildPriceMap([...all, ...f.overrides], f.user_id);
}
function shopPrices(c: Catalog, { f, terms }: Order): Catalog {
  if (!f && terms === NO_TERMS) return c;
  return { ...c, discount: terms.pct || (f ? f.discount_percent : c.discount), priceMap: withTerms(f ? pricesFor(c.priceMap, f) : c.priceMap, terms) };
}

/** The catalogue with the prices of whoever the order is for, and with what the manager changed. */
export function useShopCatalog(): Catalog {
  const c = useCatalog("member"), f = useOrderFor(), terms = useTerms();
  return useMemo(() => shopPrices(c, { f, terms }), [c, f, terms]);
}

/** What is in the cart already gets the prices of now. */
function reprice(): void {
  if (!Object.keys(getCart()).length) return;
  const { byId, priceMap, discount } = shopPrices(getCatalog("member"), order()), { prices } = order().terms;
  updateCart((cart) => {
    const next: Cart = {};
    let other = false;
    for (const [id, l] of Object.entries(cart)) {
      const list = byId.get(id)?.price, price = prices[id] ?? (list === null || list === undefined ? l.price : resolvePrice(id, list, priceMap, discount));
      next[id] = price === l.price ? l : { ...l, price };
      other ||= price !== l.price;
    }
    return other ? next : cart;
  });
}
/** Lines that came in another way than through the catalogue ("order again") get the prices of this order too. */
export function repriceOrder(): void { const { f, terms } = order(); if (f || terms !== NO_TERMS) reprice(); }

/** A percentage off the whole order; 0 = none. */
export function setPercent(pct: number): void { set({ terms: cleanTerms({ ...getTerms(), pct }) }); reprice(); }
/** The price of one product in this order; null = back to what it was. */
export function setPrice(id: string, price: number | null): void {
  const prices = { ...getTerms().prices };
  if (price === null) delete prices[id]; else prices[id] = price;
  set({ terms: cleanTerms({ ...getTerms(), prices }) });
  reprice();
}
/** A new order: what was set for the one before does not go to the next customer. */
export function dropTerms(): void { if (getTerms() !== NO_TERMS) { set({ terms: NO_TERMS }); reprice(); } }
/** The order is in, and its lines are out of the cart. What he added while it was on its way is still there, with the prices
 *  he gave it. Every other price goes, also of a product that he took out again: the next customer must not get it. */
export function endOrder(): void {
  const cart = getCart(), prices = Object.fromEntries(Object.entries(getTerms().prices).filter(([id]) => id in cart));
  decide();
  set({ f: null, terms: cleanTerms({ pct: 0, prices }) });
  reprice();
}

/** The order is in, and somebody else is signed in here by now. When he comes back nobody is chosen. */
export function forgetOrder(uid: string): void { try { for (const k of [KEY, TERMS]) window.localStorage.removeItem(k + uid); } catch { /* this page forgets by itself */ } }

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

/** New customers all have the number 0. One whose name was corrected still has his telephone. */
const isSame = (a: OrderFor, b: OrderFor) => a.rivhit_id === b.rivhit_id && (a.rivhit_id > 0 || a.name === b.name || (!!a.phone && a.phone === b.phone));
/** Every way to a customer, or to none. The prices that were set for one go with him as long as nothing is in the cart. In the
 *  middle of an order they stay. */
function put(f: OrderFor | null): void {
  decide();
  const was = getOrderFor(), other = !!was && !(f && isSame(was, f)) && !Object.keys(getCart()).length;
  set(other ? { f, terms: NO_TERMS } : { f });
  reprice();
}
/** "failed": his prices did not come, so nothing was chosen. "late": something else was decided meanwhile. */
export async function chooseCustomer(c: CustomerCard): Promise<"chosen" | "failed" | "late"> {
  const uid = currentUid(), mine = decide(c.rivhit_id);
  ring();
  const overrides = await specialPrices(c.user_id).catch(() => null);
  if (turn !== mine) return "late";
  if (!overrides || currentUid() !== uid) { cancelChoice(); return overrides ? "late" : "failed"; }
  const { rivhit_id, name, city, phone, discount_percent, user_id } = c;
  put({ rivhit_id, name, city, phone, discount_percent, user_id, overrides, at: Date.now() });
  return "chosen";
}
/** Somebody who has no card yet. He pays the general prices. Nothing is asked here, so it works whoever is down. */
export const addCustomer = (added: NewCustomer): void =>
  put({ rivhit_id: 0, name: added.name, city: added.city || null, phone: added.phone || null, discount_percent: 0, user_id: null, added, overrides: [], at: Date.now() });
export function clearCustomer(): void { if (getOrderFor()) put(null); else cancelChoice(); }
/** The same customer, with what freshCustomer() found. */
export const updateCustomer = (f: OrderFor): void => put({ ...f, at: Date.now() });
/** He was chosen so long ago that it is another day. A page that stays open does not read the choice again, so it asks here. */
export function customerIsOld(): boolean { const f = getOrderFor(); return !!f && !lately(f.at); }
/** "Go on with him": from now on he counts as chosen today. */
export function keepCustomer(): void { const f = getOrderFor(); if (f) updateCustomer(f); }
/** As the database has him now. "gone": his card is not active any more. null = no answer. */
export async function freshCustomer(f: OrderFor): Promise<OrderFor | "gone" | null> {
  if (f.added) return f; // nobody has a card of him yet
  const [rows, overrides] = await Promise.all([findCustomers(String(f.rivhit_id)), specialPrices(f.user_id)]);
  if (!rows) return null;
  const c = rows.find((x) => x.rivhit_id === f.rivhit_id);
  if (!c) return "gone";
  const his = c.user_id === f.user_id ? overrides : await specialPrices(c.user_id);
  return his && { ...f, name: c.name, city: c.city, phone: c.phone, discount_percent: c.discount_percent, user_id: c.user_id, overrides: his };
}
