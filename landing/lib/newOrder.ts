// "הזמנה חדשה" was pressed: the catalogue asks once for whom it is (WhoFirst in app/catalog/OrderForBox.tsx). From then on his
// prices and what he bought before stand on every product. Asked only when a button was pressed that begins an order, and never
// in the middle of one. (Except on the next day, below.)

import { useSyncExternalStore } from "react";
import { getCart } from "./cartStore";
import { clearCustomer, customerIsOld, dropTerms } from "./orderFor";
import { setNote } from "./orderNote";

let asking = false;
const listeners = new Set<() => void>();
const set = (x: boolean) => { if (asking === x) return; asking = x; for (const f of [...listeners]) f(); };
/** true = the cart is empty, so an order begins here, and nothing is left of one that he gave up: no price and no note. */
export function beginOrder(): boolean {
  if (Object.keys(getCart()).length) return false;
  dropTerms();
  setNote("");
  return true;
}
export const startOrder = (): void => set(beginOrder());
export const askForWhom = (): void => set(true);
export const asked = (): void => set(false);
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const useAsking = (): boolean => useSyncExternalStore(subscribe, () => asking, () => false);

/** He comes back to a page that was open since yesterday. That customer is forgotten, and his prices with him. In the middle of an
 *  order he is asked once, "להמשיך עם X", and only his yes lets the order go on for him. */
function cameBack(): void {
  if (document.visibilityState !== "visible" || !customerIsOld()) return;
  if (beginOrder()) clearCustomer(); else askForWhom();
}
if (typeof window !== "undefined") {
  document.addEventListener("visibilitychange", cameBack);
  for (const e of ["focus", "pageshow"]) window.addEventListener(e, cameBack);
}
