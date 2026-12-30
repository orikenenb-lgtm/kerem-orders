// Whether our own small number pad is on this page (app/components/NumberPad.tsx: a manager, with a finger). Then a number field
// asks the device for no keyboard: Samsung's takes half of the screen, black, and no page can make it smaller.

import { useSyncExternalStore } from "react";

let here = 0;
const listeners = new Set<() => void>();
export const padIsHere = (): (() => void) => {
  const tell = (by: number) => { here += by; for (const f of [...listeners]) f(); };
  tell(1);
  return () => tell(-1);
};
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };

/** What a number field needs for the pad. `decimal`: with a point in it. Without the pad: the device's own number keys. */
export function usePad(decimal = false) {
  const pad = useSyncExternalStore(subscribe, () => here > 0, () => false);
  return { inputMode: pad ? "none" as const : decimal ? "decimal" as const : "numeric" as const, "data-pad": decimal ? "." : "00" };
}

/** The search of the catalogue: from the quantity of one product "הבא" on the pad leads there, to the next one. */
export const SEARCH_ID = "kt-catalog-search";

/** Two taps closer than this are one that was made twice. */
export const TWICE_MS = 350;
/** Where he pressed last, and where and when something closed under his finger: a customer in a list, the pad itself. The second tap
 *  of a double one would hit what stood behind it, so NumberPad.tsx drops it. */
export const lastPress = { x: 0, y: 0 }, closedAt = { t: -Infinity, x: 0, y: 0 };
export function closedUnder(at: { x: number; y: number } = lastPress): void { closedAt.t = performance.now(); closedAt.x = at.x; closedAt.y = at.y; }

export type Box = { left: number; top: number; right: number; bottom: number };
const GAP = 6, EDGE = 6;
/**
 * Where the pad stands: beside the product he writes for, on the side with more room, so that he sees the photo and the number.
 * No room beside it: above it, and otherwise beside the field, or above or below the field, at the side.
 * `w`, `h`: the free part of the window, without the bar at the bottom.
 */
export function padPlace(field: Box, product: Box | null, pad: { w: number; h: number }, w: number, h: number): { x: number; y: number } {
  const clamp = (n: number, most: number) => Math.round(Math.max(EDGE, Math.min(n, most)));
  const beside = (field.top + field.bottom) / 2 - pad.h / 2;
  const across = (field.left + field.right) / 2 > w / 2 ? EDGE : w - pad.w - EDGE;
  for (const b of [product, field]) {
    if (!b) continue;
    const left = b.left, right = w - b.right, need = pad.w + GAP + EDGE;
    if (Math.max(left, right) >= need) return { x: Math.round(left > right ? b.left - GAP - pad.w : b.right + GAP), y: clamp(beside, h - pad.h - EDGE) };
    // "Add" of an open product stands in one row with the number, and is what he presses next.
    if (b === product && b.top - GAP - pad.h >= EDGE) return { x: Math.round(across), y: Math.round(b.top - GAP - pad.h) };
  }
  const over = field.top - GAP - pad.h, under = field.bottom + GAP;
  return { x: Math.round(across), y: over >= EDGE ? Math.round(over) : clamp(under, h - pad.h - EDGE) };
}
