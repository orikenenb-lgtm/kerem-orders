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
let answer: { to: string; at: number } | null = null;

/** "התנתקות" (lib/identity.ts): whoever signs in next does not come to the screen that this one left. */
export function leftOnPurpose(): void {
  left = Date.now();
  answer = null;
  try { sessionStorage.removeItem(KEY); } catch { /* blocked */ }
}

/** From a screen for people who are signed in to the sign-in. `more`: "?ended=1", his sign-in is over. */
export function toLogin(router: { replace: (href: string) => void }, more = ""): void {
  const to = window.location.pathname.slice(BASE.length) + window.location.search;
  // Without a place to write it down he comes to the catalogue, as before.
  if (Date.now() - left > 5_000 && OURS.test(to)) try { sessionStorage.setItem(KEY, JSON.stringify({ to, at: Date.now() })); } catch { /* blocked */ }
  router.replace(`/login${more}`);
}

/** Where to after signing in. The form and the session both ask, one right after the other, and hear the same. */
export function afterLogin(): string {
  try {
    const w = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as { to?: unknown; at?: unknown } | null;
    sessionStorage.removeItem(KEY);
    if (w && typeof w.to === "string" && OURS.test(w.to) && Date.now() - Number(w.at) < GOOD_FOR) answer = { to: w.to, at: Date.now() };
  } catch { /* blocked, or nothing of ours */ }
  return answer && Date.now() - answer.at < 10_000 ? answer.to : "/catalog";
}
