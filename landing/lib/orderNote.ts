// What is written to the whole order. For a manager (`keep`) it is kept as the lines of the cart are: also over a reload, for each
// person on this device, and it goes with them.

import { useSyncExternalStore } from "react";
import { getCart } from "./cartStore";
import { currentUid, subscribe as onIdentity } from "./identity";

const KEY = "kt_order_note:";
let now = "";
/** Whose it is. */
let read: string | null = null;
const listeners = new Set<() => void>();
const ring = () => { for (const f of [...listeners]) f(); };
const store = (uid: string, text: string) => { try { if (text) window.localStorage.setItem(KEY + uid, text); else window.localStorage.removeItem(KEY + uid); } catch { /* this page remembers */ } };

export function getNote(): string {
  const uid = currentUid() ?? "";
  if (uid === read) return now;
  read = uid; now = "";
  if (!uid) return now;
  // Without lines it belongs to an order that he gave up.
  if (!Object.keys(getCart()).length) store(uid, "");
  else try { now = window.localStorage.getItem(KEY + uid) ?? ""; } catch { /* storage is blocked */ }
  return now;
}
/** `uid`: whose order it is. Somebody else may be signed in here by the time it is in. */
export function setNote(text: string, keep = false, uid = currentUid() ?? ""): void {
  if (!uid) return;
  store(uid, keep ? text : "");
  if (uid !== currentUid()) return;
  read = uid; now = text;
  ring();
}
const subscribe = (f: () => void) => {
  listeners.add(f);
  const off = onIdentity(f);
  const other = (e: StorageEvent) => { if (e.key === null || e.key.startsWith(KEY)) { read = null; f(); } };
  window.addEventListener("storage", other);
  return () => { listeners.delete(f); off(); window.removeEventListener("storage", other); };
};
export const useNote = (): string => useSyncExternalStore(subscribe, getNote, () => "");
