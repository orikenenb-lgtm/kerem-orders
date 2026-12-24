// A new build of the site, and what an open page does about it.
//
// GitHub Pages holds only the files of the newest build. A page that was opened
// before a deploy, or that came out of a cache, asks for scripts that are gone.
// The cure is always the same: forget the pages of the old build that the service
// worker keeps, and load again. Docs: docs/performance/README.md, "Service worker".

const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

/**
 * The build this page belongs to; "dev" outside the deploy, and then the page never
 * reloads itself and has no service worker. It stands in the HTML (app/layout.tsx)
 * and not in the code: inside a script file it gave that file a new name in every
 * deploy, and every phone downloaded the same code again.
 */
export const buildId = () => globalThis.document?.documentElement?.dataset?.build ?? "dev";

/** Kept pages. The same name as in app/sw.js/worker.js. */
export const PAGES = "kt-html-v1";
/** Every version of our three caches. The address orikenenb-lgtm.github.io is
 *  shared by all of the owner's sites, so nothing else in there may be touched. */
const OUR_CACHES = /^kt-(static|photo|html)-/;

/** Waits for storage work, but never lets broken storage hold up the page. */
const within = (ms: number, work: Promise<unknown>) =>
  Promise.race([work.catch(() => undefined), new Promise((ok) => setTimeout(ok, ms))]);

/**
 * This page is old, so the kept pages of its build go: they would bring it back at
 * the next slow connection. On such a line the worker may already hold this very
 * page of the new build, with all its files. That copy stays: the reload wants it.
 */
export async function forgetPages(): Promise<void> {
  const clean = async () => {
    const cache = await caches.open(PAGES);
    const here = location.origin + location.pathname;
    const old = (await (await cache.match(here))?.text())?.includes(`data-build="${buildId()}"`);
    for (const page of await cache.keys()) if (page.url !== here || old) await cache.delete(page);
  };
  if ("caches" in window) await within(1000, clean());
}

/** Everything that may hold an old file: our caches and our service worker. */
export async function forgetEverything(): Promise<void> {
  const clean = async () => {
    for (const name of await caches.keys()) if (OUR_CACHES.test(name)) await caches.delete(name);
  };
  const unregister = async () => {
    const worker = await navigator.serviceWorker.getRegistration(`${BASE}/`);
    // The question is answered with the closest one, which can be another site's.
    if (worker && new URL(worker.scope).pathname === `${BASE}/`) await worker.unregister();
  };
  await within(3000, Promise.all([
    "serviceWorker" in navigator ? unregister() : undefined,
    "caches" in window ? clean() : undefined,
  ]));
}

/** The first page of a new build on this phone: all pages kept until now are of an older one. */
export function noteBuild(): void {
  try {
    if (localStorage.getItem("kt_build") === buildId()) return;
    localStorage.setItem("kt_build", buildId());
  } catch { return; } // blocked storage: nothing was kept either
  if ("caches" in window) caches.delete(PAGES).catch(() => {});
}

/** The note about the last reload of this tab by itself. lib/headGuard.ts writes it too. */
export const TURN_KEY = "kt-auto-reload";
/** Minutes to the next try for the same build. The servers behind GitHub Pages
 *  do not change at the same moment, so a page can be old after a reload. */
const WAIT_MINUTES = [1, 2, 5, 10];

/**
 * May the page reload itself now? A yes is also written down as a try: at most
 * one a minute in this tab, whatever the reason, so there is never a loop.
 * @param why the new build, or "files" when a file of this build is gone
 */
export function takeReloadTurn(why: string, now = Date.now()): boolean {
  try {
    let last: { why?: unknown; tries?: unknown; at?: unknown } = {};
    try { last = JSON.parse(sessionStorage.getItem(TURN_KEY) ?? "{}") ?? {}; } catch { /* not ours */ }
    const tries = last.why === why ? Number(last.tries) || 1 : 0;
    const wait = WAIT_MINUTES[Math.min(Math.max(tries, 1), WAIT_MINUTES.length) - 1] * 60_000;
    // Both ways: a clock is sometimes set back by a moment. By hours = the note is worthless.
    if (Math.abs(now - (Number(last.at) || 0)) < wait) return false;
    sessionStorage.setItem(TURN_KEY, JSON.stringify({ why, tries: tries + 1, at: now }));
    return true;
  } catch { return false; } // without a memory it could loop
}

export async function reloadFresh(): Promise<void> {
  await forgetPages();
  window.location.reload();
}

/** A script file that this page needs is gone (or did not get through). */
export function isGoneFile(error: unknown): boolean {
  const e = error as { name?: unknown; message?: unknown } | null | undefined;
  return e?.name === "ChunkLoadError" || /^(Failed to load chunk|Loading (CSS )?chunk) /.test(String(e?.message ?? ""));
}

/** For the error screens. False = the page stays, show the message. */
export async function reloadForGoneFile(): Promise<boolean> {
  if (!navigator.onLine || !takeReloadTurn("files")) return false;
  await reloadFresh();
  return true;
}

declare global {
  interface Window {
    /** React has started in this page: AutoUpdate says so to lib/headGuard.ts. */
    ktRuns?: boolean;
    /** The last press before that (lib/headGuard.ts). */
    ktTap?: Event;
  }
}
