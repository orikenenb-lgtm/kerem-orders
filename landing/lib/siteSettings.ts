// The shop's public settings: the minimum order, and whether prices include VAT.
//
// They come with every answer of the catalogue (lib/catalogStore.ts) and are kept
// for the next visit, so the header, the footer and the cart show one number and
// nobody asks for it separately.

import { useSyncExternalStore } from "react";
import type { Settings } from "./bootstrap";
import { MIN_ORDER_FALLBACK } from "./config";
import { ring, subscribe } from "./identity";
import { supabase } from "./supabaseClient";

export type ShopSettings = { minOrder: number; vatIncluded: boolean };

const KEY = "kt_settings_v1";
const parse = (s: Settings): ShopSettings => {
  // Fail CLOSED: an unknown minimum is the fallback, never "no minimum".
  const n = Number(s.min_order_total);
  const vat = s.prices_include_vat;
  return { minOrder: Number.isFinite(n) && n > 0 ? n : MIN_ORDER_FALLBACK, vatIncluded: vat === undefined || vat === "true" || vat === "1" };
};
const UNKNOWN = parse({});

let now: ShopSettings = UNKNOWN;
/** When the server said it (0 = never). */
let saidAt = 0;
if (typeof window !== "undefined") {
  try {
    const kept = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as { schema?: number; at?: number; settings?: Settings } | null;
    if (kept?.schema === 1 && kept.settings && Number(kept.at) <= Date.now() + 60_000) { now = parse(kept.settings); saidAt = Number(kept.at); }
  } catch { /* blocked or damaged: the fallback */ }
}

/** From an answer of the server, or from the HTML of the build (`at` = its time).
 *  Older news never replaces newer. true = something changed; the caller rings. */
export function applySettings(s: Settings | undefined, at = Date.now()): boolean {
  at = Math.min(at, Date.now()); // the time of the build, on a phone whose clock is behind
  if (!s || !Object.keys(s).length || at < saidAt) return false;
  const next = parse(s);
  const changed = next.minOrder !== now.minOrder || next.vatIncluded !== now.vatIncluded;
  if (changed) now = next;
  saidAt = at;
  try { window.localStorage.setItem(KEY, JSON.stringify({ schema: 1, at, settings: s })); } catch { /* blocked: this page remembers */ }
  return changed;
}

export const getShopSettings = (): ShopSettings => now;
export function useShopSettings(): ShopSettings {
  return useSyncExternalStore(subscribe, getShopSettings, () => UNKNOWN);
}

/** A question of their own: only for a page that asks for no catalogue at all
 *  (a guest at the sign-in screen), and where the new way is switched off. */
let asking: Promise<void> | null = null;
export function askSettings(): Promise<void> {
  return (asking ??= (async () => {
    const { data, error } = await supabase.from("site_settings").select("key,value").in("key", ["min_order_total", "prices_include_vat"]);
    if (error) { asking = null; return; } // a later page asks again
    applySettings(Object.fromEntries(((data ?? []) as { key: string; value: string }[]).map((r) => [r.key, r.value])) as Settings);
    ring();
  })());
}
