// The cart: ONE for the whole site, in localStorage, written the moment it changes.
//
// The catalogue, the product that is open inside it and "order again" all change
// it. With a copy each, the older copy was written last and a line was lost. So
// nobody keeps a copy: whoever wants to change something says how (updateCart),
// and it is done on what is stored at that moment, also by another tab.
//
// A cart belongs to one person. On a shared phone the next one finds his own, and
// the lines of the one before him wait under his name until he signs in again.

import { useSyncExternalStore } from "react";
import type { CatalogRow } from "./bootstrap";
import { CART_KEY, readCart } from "./cart";
import { featureFlags } from "./featureFlags";
import { currentUid, subscribe as onIdentity } from "./identity";
import { MAX_UNITS, resolveQuantity } from "./quantity";

export type CartLine = {
  qty: number; name: string; price: number; sku: string | null; picture_link: string;
  /** How it is sold (ff_display_quantities), so that the cart can count in packs.
   *  Lines from before that are single units. */
  display_qty?: number | null;
  display_name?: string | null;
};
export type Cart = Record<string, CartLine>;

/** What the lines cost together, counted in whole agorot. Added up as they are, 2 × 4.80 + 96 × 2 + 589 × 5.60 is
 *  3499.9999999999995: a cart of exactly the minimum was refused with "₪0.00 are missing". */
export const cartSum = (lines: Iterable<{ price: number; qty: number }>): number => {
  let agorot = 0;
  for (const l of lines) agorot += Math.round(l.price * l.qty * 100) || 0;
  return agorot / 100;
};

const ffQty = featureFlags.ff_display_quantities;
/** With the flag off nobody here knows who is signed in: one cart per phone, as before. */
const personal = featureFlags.ff_cached_identity;
const OWNER_KEY = "kt_cart_owner";
/** Where the lines of somebody who is not signed in now wait. */
const waiting = (uid: string) => `${CART_KEY}:${uid}`;
const EMPTY: Cart = {};

let now: Cart = EMPTY;
/** Whose it is, and the text it was read from (or written as). */
let whose: string | null = null;
let text: string | null = null;

const listeners = new Set<() => void>();
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
const ring = () => { for (const f of [...listeners]) f(); };

/** Somebody else signed in on this phone. The first one ever takes what is there. */
function handOver(s: Storage, uid: string): void {
  const before = s.getItem(OWNER_KEY);
  if (before === uid) return;
  if (before) {
    const lines = s.getItem(CART_KEY), his = s.getItem(waiting(uid));
    // First out, then in: a nearly full storage has no room for the same lines twice.
    s.removeItem(CART_KEY);
    s.removeItem(waiting(uid));
    if (lines) s.setItem(waiting(before), lines);
    if (his) s.setItem(CART_KEY, his);
  }
  s.setItem(OWNER_KEY, uid);
}

/** A damaged line must not break the page that draws it. */
const clean = (c: Record<string, CartLine>): Cart =>
  Object.fromEntries(Object.entries(c).filter(([, l]) => l && typeof l === "object" && Number(l.qty) > 0));

/** Takes what is stored now. */
function read(): void {
  const uid = personal ? currentUid() : null;
  try {
    const s = window.localStorage;
    if (uid) handOver(s, uid);
    const stored = personal && !uid ? null : s.getItem(CART_KEY);
    if (stored !== text || uid !== whose) now = clean(readCart<CartLine>(stored));
    text = stored;
  } catch {
    // Storage is blocked: this page remembers. But never the lines of another person.
    if (uid !== whose) { now = EMPTY; text = null; }
  }
  whose = uid;
}
/** Reads again; whoever shows the cart hears of it only when it is another one. */
function look(): void {
  const was = now;
  read();
  if (now !== was) ring();
}

export const getCart = (): Cart => now;

/** Changes the cart. `next` gets the lines that are stored now and returns the new ones. */
export function updateCart(next: (c: Cart) => Cart): void {
  const was = now;
  read();
  if (personal && !whose) return; // nobody is signed in: nobody's cart
  now = next(now);
  if (now === was) return;
  try {
    const written = JSON.stringify(now);
    window.localStorage.setItem(CART_KEY, written);
    text = written;
  } catch { /* full or blocked: this page remembers */ }
  ring();
}

/** The order of this person is in: what was `sent` leaves his cart, and what he added while it was on its way stays.
 *  Also when somebody else is signed in here by now, and his lines wait for him. `typed`: a manager writes how many, for the
 *  next customer, and that number stays as he wrote it. */
export function takeOutOfCart(uid: string, sent: Cart, typed = false): void {
  const rest = (c: Cart): Cart => {
    const next: Cart = {};
    for (const [id, l] of Object.entries(c)) {
      const went = Number(sent[id]?.qty) || 0, qty = typed && l.qty !== went ? l.qty : l.qty - went;
      if (qty > 0) next[id] = qty === l.qty ? l : { ...l, qty };
    }
    return next;
  };
  if (currentUid() === uid) return updateCart(rest);
  try {
    const s = window.localStorage, key = s.getItem(OWNER_KEY) === uid ? CART_KEY : waiting(uid);
    const left = rest(clean(readCart<CartLine>(s.getItem(key))));
    if (Object.keys(left).length) s.setItem(key, JSON.stringify(left)); else s.removeItem(key);
  } catch { /* blocked: nothing of him is kept */ }
}

/** "To the cart" on a product or on an old order: the catalogue that comes now opens with the cart (CartDrawer.tsx). */
let wanted = false;
export const wantCart = (): void => { wanted = true; };
export const cartWanted = (): boolean => wanted;
export const cartIsOpen = (): void => { wanted = false; };

/** Sets how many units of a product are in the cart (0 = out), at the price he
 *  pays now. EVERY way into the cart comes through here, so a quantity is always
 *  whole packs. Returns what it became. */
export function putInCart(p: CatalogRow, price: number | null, units: (have: number) => number): { units: number; wasAdjusted: boolean } {
  let got = { units: 0, wasAdjusted: false };
  updateCart((c) => {
    // The cap comes first, so that it cannot break a pack.
    const asked = Math.min(units(Number(c[p.id]?.qty) || 0), MAX_UNITS);
    got = ffQty ? resolveQuantity({ ...p, price: price ?? 0 }, asked) : { units: asked, wasAdjusted: false };
    const next = { ...c };
    if (got.units <= 0) delete next[p.id];
    else next[p.id] = {
      qty: got.units, name: p.name, price: price ?? 0, sku: p.sku, picture_link: p.picture_link,
      ...(ffQty ? { display_qty: p.display_qty ?? null, display_name: p.display_name ?? null } : {}),
    };
    return next;
  });
  return got;
}

export const useCart = (): Cart => useSyncExternalStore(subscribe, getCart, () => EMPTY);
/** How many units of one product: a card is drawn again only for its own number. */
export const useCartQty = (id: string): number => useSyncExternalStore(subscribe, () => now[id]?.qty ?? 0, () => 0);

if (typeof window !== "undefined") {
  read();
  if (personal) onIdentity(() => { if (currentUid() !== whose) look(); });
  // Another tab. A page out of the back/forward cache, or a tab that slept, missed its news.
  window.addEventListener("storage", (e) => { if (e.key === CART_KEY || e.key === null) look(); });
  window.addEventListener("pageshow", (e) => { if (e.persisted) look(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") look(); });
}
