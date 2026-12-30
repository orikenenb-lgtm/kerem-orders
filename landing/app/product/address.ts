// The address of a product, and which product is open according to the address.
//
// A product opens INSIDE the page that is on the screen, the catalogue or another
// product: only the address changes, so there is nothing to load and the way back
// is one frame. The route /product/ (page.tsx) is for links, reloads and new tabs.
// Next is told of the new address by its own pushState.

import { useCallback, useLayoutEffect, useSyncExternalStore, type MouseEvent } from "react";
import { usePathname } from "next/navigation";

const PATH = `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/product/`;
/** The address changed without the back button. */
export const MOVED = "kt-nav";

export const productHref = (id: string) => `${PATH}?id=${encodeURIComponent(id)}`;

/** A click that opens here. The others (a new tab, a new window) are the browser's. */
export const opensHere = (e: MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/** The id in the address ("" = a product address without one), or null: not a product. */
export function productInAddress(): string | null {
  const { pathname, search } = window.location;
  return `${pathname.replace(/\/$/, "")}/` === PATH ? new URLSearchParams(search).get("id") ?? "" : null;
}

/** How many products were opened one after the other: as many steps back is the
 *  catalogue. Kept in the history entry, so it is right after back and forward too. */
const steps = () => Number((window.history.state as { ktSteps?: unknown } | null)?.ktSteps) || 0;

export function openProduct(id: string): void {
  window.history.pushState({ ktSteps: steps() + 1 }, "", productHref(id));
  window.dispatchEvent(new Event(MOVED));
  // A new screen starts at the top. (On the way back the browser knows the place.)
  window.scrollTo({ top: 0, behavior: "instant" });
}
/** Back to the catalogue, past all the products that were opened from it. */
export const leaveProducts = () => window.history.go(-Math.max(1, steps()));

/** The open product, as productInAddress(). `before` is called while the old
 *  screen is still there. `query`: the id as Next knows it, on the route. */
export function useOpenProduct(before?: () => void, query?: string): string | null {
  // A <Link> (the menu, over an open product) changes the address without a word,
  // and only when the new page is being drawn. By the time of a layout effect it is right.
  const path = usePathname();
  useLayoutEffect(() => { window.dispatchEvent(new Event(MOVED)); }, [path, query]);
  return useSyncExternalStore(
    useCallback((changed: () => void) => {
      const look = () => { before?.(); changed(); };
      window.addEventListener("popstate", look);
      window.addEventListener(MOVED, look);
      return () => { window.removeEventListener("popstate", look); window.removeEventListener(MOVED, look); };
    }, [before]),
    productInAddress,
    () => null,
  );
}
