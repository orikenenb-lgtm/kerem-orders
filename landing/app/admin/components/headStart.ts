// Two ways to have a list sooner than the screen that shows it.

import { featureFlags } from "../../../lib/featureFlags";
import { currentUid, getIdentity, subscribe, whenWiped, type Identity } from "../../../lib/identity";
import { readLast, whenSaved } from "../../../lib/lastAnswer";

/**
 * The list of the last visit, read while the page's code is still starting, so it can be in the first drawing.
 * Good for some seconds, as long as the same person is here with the same rights, and until `over()`: the
 * screen calls it when it has the server's list, or it would begin with the old one when it opens again.
 */
export function lastSoon<T>(name: string): { list: () => T | null; over: () => void } {
  let got: T | null = null;
  let ended = !featureFlags.ff_staff_fast || typeof window === "undefined";
  let stop = () => {};
  const over = () => { ended = true; got = null; stop(); };
  if (!ended) {
    whenWiped(over);
    // This code may run long before its screen opens (a link to it is loaded ahead): an order that he sends in between
    // makes the list old.
    stop = whenSaved((saved) => { if (saved === name) over(); });
    void readLast<T>(name).then((x) => {
      if (!x || ended) return;
      got = x.data;
      setTimeout(over, 5_000);
    });
  }
  return { list: () => got, over };
}

/** Was the page loaded at this address, on its first screen? `other` = what in the address leads to another one. */
export const openedAt = (path: string, other?: RegExp): boolean =>
  window.location.pathname.replace(/\/$/, "").endsWith(path) && !other?.test(window.location.search);

/**
 * The question that a screen begins with, asked before there is a screen: while the page's code is still starting
 * if his last visit says that he may see the answer, and otherwise the moment the server says so. `may` decides;
 * the database checks for itself, so whoever may not see it gets nothing.
 */
export function askSoon<T>(may: (who: Identity) => boolean, ask: () => Promise<T>): { take: () => Promise<T> } {
  let asked: { uid: string; at: number; answer: Promise<T> } | null = null;
  let over = !featureFlags.ff_staff_fast || typeof window === "undefined";
  const begin = () => {
    const who = getIdentity();
    if (over || !who.session || !may(who)) return;
    over = true;
    asked = { uid: who.session.user.id, at: performance.now(), answer: ask() };
  };
  begin();
  if (!over) {
    const stop = subscribe(() => {
      begin();
      if (over || getIdentity().phase === "confirmed") stop();
    });
  }
  return {
    /** For the first screen: that answer, whatever it is, if it is his and was asked for seconds ago. Otherwise asks now. */
    take() {
      const a = asked;
      asked = null;
      over = true;
      return a && a.uid === currentUid() && performance.now() - a.at < 10_000 ? a.answer : ask();
    },
  };
}
