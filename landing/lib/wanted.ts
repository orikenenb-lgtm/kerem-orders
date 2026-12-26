// The screen that somebody asked for while he was not signed in: after signing in he stands on it, and not in the
// catalogue. A worker opens the stock count from his home screen and his sign-in has run out; a customer opens the link
// of a product that he was sent.

const KEY = "kt_wanted";
const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
/** Longer than any sign-in takes. Later it is another visit. */
const GOOD_FOR = 10 * 60_000;
/** Screens of our own, for people who are signed in. Nobody can be sent anywhere else by this. */
const OURS = /^\/(admin|account|catalog|product)\/(?!.*\.\.)[\w\-./?=&%+~!*(),:]*$/;

let left = -Infinity;
/** Who was signed in last while this page was open. The screen that he left is for him only (as in lib/catalogReturn.ts). */
let whose: string | null = null;
let answer: { to: string; at: number } | null = null;

const forget = () => { try { sessionStorage.removeItem(KEY); } catch { /* blocked */ } };
function wish(): { to: string; whose: unknown } | null {
  try {
    const w = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as { to?: unknown; at?: unknown; whose?: unknown } | null;
    return w && typeof w.to === "string" && OURS.test(w.to) && Date.now() - Number(w.at) < GOOD_FOR ? { to: w.to, whose: w.whose } : null;
  } catch { return null; } // blocked, or nothing of ours
}

/** lib/identity.ts: his session is over here, whoever ended it. Another tab hears it too. */
export function wasHere(uid: string): void { whose = uid; }

/** "התנתקות": whoever signs in next does not come to the screen that this one left. */
export function leftOnPurpose(): void { left = Date.now(); answer = null; forget(); }

/** Every page says where he is (SiteHeader). Whoever went on from the sign-in by himself does not want that screen any more. */
export function wentTo(path: string): void { if (!/^\/(login|register|forgot)$/.test(path)) forget(); }

/** From a screen for people who are signed in to the sign-in. `more`: "?ended=1", his sign-in is over. */
export function toLogin(router: { replace: (href: string) => void }, more = ""): void {
  const to = window.location.pathname.slice(BASE.length) + window.location.search;
  // Without a place to write it down he comes to the catalogue, as before.
  if (Date.now() - left > 5_000 && OURS.test(to)) try { sessionStorage.setItem(KEY, JSON.stringify({ to, at: Date.now(), whose })); } catch { /* blocked */ }
  router.replace(`/login${more}`);
}

/** Where he will stand after signing in, as far as that is known before: the sign-in loads it while he types. */
export const wanted = (): string => wish()?.to ?? "/catalog";

/** Where to, now that `uid` is signed in. The form and the session both ask, one right after the other, and hear the same. */
export function afterLogin(uid: string | null): string {
  const w = wish();
  forget();
  if (w && (!w.whose || w.whose === uid)) answer = { to: w.to, at: Date.now() };
  return answer && Date.now() - answer.at < 10_000 ? answer.to : "/catalog";
}
