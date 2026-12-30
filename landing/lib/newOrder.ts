// "הזמנה חדשה" was pressed: the catalogue asks once for whom it is (WhoFirst in app/catalog/OrderForBox.tsx). From then on his
// prices and what he bought before stand on every product. Asked only when a button was pressed that begins an order, and never
// in the middle of one.

import { useSyncExternalStore } from "react";
import { getCart } from "./cartStore";

let asking = false;
const listeners = new Set<() => void>();
const set = (x: boolean) => { if (asking === x) return; asking = x; for (const f of [...listeners]) f(); };
export const startOrder = (): void => set(Object.keys(getCart()).length === 0);
export const askForWhom = (): void => set(true);
export const asked = (): void => set(false);
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const useAsking = (): boolean => useSyncExternalStore(subscribe, () => asking, () => false);
