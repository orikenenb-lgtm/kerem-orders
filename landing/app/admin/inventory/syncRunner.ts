// Finishes the Rivhit update of approved counts in the background, so a person
// can keep counting (in a new count) while the previous one is still being sent.
//
// While the inventory screen is open, every 20 seconds: any count that is
// approved / syncing / needs_attention and still has pending lines gets a
// sync_count call (each call works for ~2 minutes and stops by itself).
// The server claims lines one by one (conditional updates), so two screens or
// two calls never send the same line twice. A count that errors is left alone
// for a while instead of being retried in a loop.

import { featureFlags } from "../../../lib/featureFlags";
import { fetchCountsNeedingSync, invokeSync } from "./components/api";

/** One sync at a time from this browser (the review screen's own run sets it too). */
export const syncGate = { busy: false };

const TICK_MS = 20_000;
/** The screen itself is loaded first. */
const FIRST_MS = featureFlags.ff_staff_fast ? 3_000 : 0;

export function startSyncRunner(): () => void {
  let stopped = false;
  const backoff = new Map<string, number>();

  const tick = async () => {
    if (stopped || syncGate.busy) return;
    syncGate.busy = true;
    try {
      const ids = await fetchCountsNeedingSync();
      for (const id of ids) {
        if (stopped) break;
        if ((backoff.get(id) ?? 0) > Date.now()) continue;
        const r = await invokeSync<{ stopped?: string | null }>({ action: "sync_count", count_id: id });
        if (!r.ok) { backoff.set(id, Date.now() + 120_000); continue; }
        const why = r.data?.stopped;
        if (why === "rate_limited" || why === "network") backoff.set(id, Date.now() + 60_000);
      }
    } catch {
      /* never break the screen; the next tick tries again */
    } finally {
      syncGate.busy = false;
    }
  };

  const t = setInterval(() => { void tick(); }, TICK_MS);
  const first = setTimeout(() => { void tick(); }, FIRST_MS);
  return () => { stopped = true; clearInterval(t); clearTimeout(first); };
}
