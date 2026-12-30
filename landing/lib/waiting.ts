// How many orders of customers wait for the approval of a manager (supabase/2026-12-customer-link.sql).

import { useEffect, useSyncExternalStore } from "react";
import { useAuth } from "./auth";
import { supabase } from "./supabaseClient";

const EVERY_MS = 60_000;
let now: number | null = null;
let users = 0, askedAt = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

/** Asks now: also after he approved one. A question without an answer changes nothing. */
export async function askWaiting(): Promise<void> {
  askedAt = Date.now();
  const { data, error } = await Promise.resolve(supabase.rpc("orders_to_approve")).catch(() => ({ data: null, error: true }));
  if (error || typeof data !== "number" || data === now) return;
  now = data;
  for (const f of [...listeners]) f();
}
const look = () => { if (document.visibilityState === "visible" && Date.now() - askedAt > 5_000) void askWaiting(); };
function use(): () => void {
  if (++users === 1) {
    look();
    timer = setInterval(look, EVERY_MS);
    window.addEventListener("focus", look);
  }
  return () => {
    if (--users) return;
    clearInterval(timer);
    window.removeEventListener("focus", look);
    now = null; // the next one on this device may be somebody else
    askedAt = 0;
  };
}
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };

/** null = not known (yet), or he is not a manager. Never shown as 0. */
export function useWaiting(): number | null {
  const { isManager } = useAuth();
  useEffect(() => (isManager ? use() : undefined), [isManager]);
  const n = useSyncExternalStore(subscribe, () => now, () => null);
  return isManager ? n : null;
}
