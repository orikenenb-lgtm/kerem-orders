// "מה שאתם קונים בדרך כלל": what the signed-in customer bought before, for his own card (my_usual() in supabase/2026-12-customer-link.sql).
// Shown at once from his last visit. A guest, a manager and a customer without a card have none.

import { useEffect, useSyncExternalStore } from "react";
import { currentUid, subscribe as onIdentity } from "./identity";
import { readLast, saveLast } from "./lastAnswer";
import { supabase } from "./supabaseClient";

/** Quantities are whole packs already. */
export type UsualRow = { id: string; times: number; usual: number; last_day: string; last: number };

const LAST = "usual";
const KEEP_MS = 5 * 60_000;
const NONE: readonly UsualRow[] = [];
let whose: string | null = null, rows = NONE, askedAt = 0;
const listeners = new Set<() => void>();
const ring = () => { for (const f of [...listeners]) f(); };

const clean = (x: unknown): UsualRow[] => (Array.isArray(x) ? (x as UsualRow[]).filter((r) => r && typeof r.id === "string" && Number(r.last) > 0) : []);
function show(uid: string, next: readonly UsualRow[]): void {
  if (whose !== uid || JSON.stringify(next) === JSON.stringify(rows)) return;
  rows = next;
  ring();
}

/** Asks for the one who is signed in now, unless it was asked a moment ago. */
export async function askUsual(): Promise<void> {
  const uid = currentUid();
  if (uid !== whose) { whose = uid; rows = NONE; askedAt = 0; }
  if (!uid || Date.now() - askedAt < KEEP_MS) return;
  const first = askedAt === 0;
  askedAt = Date.now();
  let answered = false;
  if (first) void readLast<unknown>(LAST).then((kept) => { if (kept && !answered) show(uid, clean(kept.data)); });
  const { data, error } = await Promise.resolve(supabase.rpc("my_usual")).catch(() => ({ data: null, error: true }));
  // What was on the screen stays when there is no answer.
  if (error || currentUid() !== uid) { if (whose === uid) askedAt = first ? 0 : askedAt; return; }
  answered = true;
  const next = clean(data);
  show(uid, next);
  saveLast(LAST, next.length ? next : undefined);
}

const subscribe = (f: () => void) => {
  listeners.add(f);
  const off = onIdentity(f); // somebody else: his list is not that of the one before him
  return () => { listeners.delete(f); off(); };
};
/** `uid`: the customer who is signed in; null = nobody, or no customer, and then nothing is asked. */
export function useUsual(uid: string | null): readonly UsualRow[] {
  useEffect(() => { if (uid) void askUsual(); }, [uid]);
  const now = useSyncExternalStore(subscribe, () => (whose === currentUid() ? rows : NONE), () => NONE);
  return uid ? now : NONE;
}
