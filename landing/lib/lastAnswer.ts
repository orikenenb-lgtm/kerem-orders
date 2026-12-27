// The last list of the signed-in user, shown at once while the fresh one is on
// its way: his orders, the quotes list, the stock counts.
//
// Never for a number that somebody acts on without a fresh answer (what is
// allowed and what is not: docs/performance/ROCKET.md, section 10).

import { currentUid, isStill, whenWiped } from "./identity";
import { kvDrop, kvGet, kvPut } from "./kv";

const SCHEMA = 1;
const KEEP_MS = 7 * 24 * 60 * 60_000;
/** Longer lists are not kept: writing them would be felt. */
const MAX_LENGTH = 300_000;
type Kept = { schema: number; at: number; text: string };

/** For a phone that keeps nothing: as long as this page is open. */
const memory = new Map<string, Kept>();
/** Somebody left this page while a list of his may still have been on its way.
 *  It must not be kept under the name of whoever signed in after him. */
const ON_THE_WAY_MS = 60_000;
let leftAt = -ON_THE_WAY_MS;
whenWiped((what) => {
  memory.clear();
  if (what === "all") leftAt = Date.now();
});

/** Who holds a kept list in his hand: from the moment another one is kept under its name, or none, his is out of date. */
const holders = new Set<(name: string) => void>();
export const whenSaved = (tell: (name: string) => void) => { holders.add(tell); return () => { holders.delete(tell); }; };

const keyOf = (uid: string, name: string) => `last:${uid}:${name}`;

/** What saveLast kept under this name for the user who is signed in now. */
export async function readLast<T>(name: string): Promise<{ data: T; at: number } | null> {
  const uid = currentUid();
  if (!uid) return null;
  const key = keyOf(uid, name);
  const kept = memory.get(key) ?? ((await kvGet([key]))[0] as Kept | undefined);
  if (!kept || !isStill(uid)) return null;
  const age = Date.now() - kept.at;
  try {
    if (kept.schema === SCHEMA && age > -60_000 && age < KEEP_MS) return { data: JSON.parse(kept.text) as T, at: kept.at };
  } catch { /* damaged */ }
  memory.delete(key);
  void kvDrop((k) => k === key);
  return null;
}

/** Keeps a list for his next visit. Best effort: never waits, never fails. */
export function saveLast(name: string, data: unknown): void {
  holders.forEach((tell) => tell(name));
  const uid = currentUid();
  if (!uid || !isStill(uid) || Date.now() - leftAt < ON_THE_WAY_MS) return;
  const key = keyOf(uid, name);
  let text: string | undefined;
  try { text = JSON.stringify(data); } catch { /* not a list */ }
  if (text === undefined || text.length > MAX_LENGTH) {
    // An old short list must not come back in its place.
    memory.delete(key);
    void kvDrop((k) => k === key);
    return;
  }
  const kept: Kept = { schema: SCHEMA, at: Date.now(), text };
  memory.set(key, kept);
  void kvPut([[key, kept]]);
}
