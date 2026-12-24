"use client";

import { useEffect, useLayoutEffect, useState } from "react";
import { buildId, forgetEverything, forgetPages, isGoneFile, noteBuild, takeReloadTurn } from "../../lib/siteUpdate";
import { isSaving } from "../../lib/supabaseClient";
import { SUPABASE_URL } from "../../lib/supabaseUrl";

const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
const POLL_MS = 60_000;
/** So long without a touch, and nobody is in the middle of something. */
const QUIET_MS = 30_000;

/** A field with typed text, anywhere on the page. Fields whose value is stored
 *  (the quantities of the cart) say data-autoupdate="ignore": they count only
 *  while the cursor is in them. */
const typing = () =>
  Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    "input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea"))
    .some((el) => el.value.trim() !== "" && (el === document.activeElement || el.dataset.autoupdate !== "ignore"));

// Reloads the page by itself when a newer build of the site is published, so
// nobody has to close the tab or clear the browser cache. Skipped while a field
// holds typed text (nothing is lost) and at most once per minute (no loops).
export default function AutoUpdate() {
  // In a layout effect: from this very moment React answers every press itself.
  useLayoutEffect(() => {
    window.ktRuns = true; // for lib/headGuard.ts
    const tap = window.ktTap;
    window.ktTap = undefined;
    // He pressed a button before the code was here. A press that is still on its way
    // through the page (eventPhase) gets there by itself: never twice. A form that was
    // sent like that has loaded the page again, so its button is left out.
    const button = tap?.eventPhase === 0 ? (tap.target as Element).closest?.<HTMLElement>("button:not([type=submit])") : null;
    if (button?.isConnected) button.click();
  }, []);
  useEffect(() => {
    if (buildId() === "dev") return;
    noteBuild();
    let stopped = false;
    let again = 0;
    let touchedAt = -Infinity;
    const onTouch = () => { touchedAt = performance.now(); };
    const check = async () => {
      if (stopped || document.visibilityState !== "visible") return;
      try {
        const r = await fetch(`${BASE}/build-id.json?t=${Date.now()}`, { cache: "no-store" });
        if (!r.ok) return;
        const { id, db } = (await r.json()) as { id?: string; db?: string };
        if (!id || id === buildId()) return;
        // A kept page would bring the old build back on a slow line. Also when
        // the reload has to wait: he may close the tab before that.
        await forgetPages();
        // The site moved to another database: whatever is typed here can never be saved from this page.
        const moved = !!db && db !== SUPABASE_URL;
        if (stopped || (typing() && !moved)) return;
        // While something is being saved, or his finger was here a moment ago, or
        // he reads what he has just looked for: later. An order begins with
        // questions only, so the button that sends it says "wait" by itself.
        if (isSaving() || document.querySelector('[data-autoupdate="wait"]') || (!moved && performance.now() - touchedAt < QUIET_MS)) {
          window.clearTimeout(again);
          again = window.setTimeout(check, 10_000);
          return;
        }
        if (takeReloadTurn(id)) window.location.reload();
      } catch { /* offline or storage blocked: try again next tick */ }
    };
    void check();
    const t = window.setInterval(check, POLL_MS);
    const onVis = () => { void check(); };
    // Code that is loaded only when it is needed, and is gone since a deploy.
    const onRejected = (e: PromiseRejectionEvent) => { if (isGoneFile(e.reason)) void check(); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("unhandledrejection", onRejected);
    window.addEventListener("pointerdown", onTouch, true);
    window.addEventListener("keydown", onTouch, true);
    return () => {
      stopped = true;
      window.clearInterval(t);
      window.clearTimeout(again);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("unhandledrejection", onRejected);
      window.removeEventListener("pointerdown", onTouch, true);
      window.removeEventListener("keydown", onTouch, true);
    };
  }, []);
  return null;
}

/** For the staff: clears the files that are kept on this phone and loads the newest version. It stands in the strip at
 *  the top of every admin page (SiteHeader.tsx) and on the card of one that broke (error.tsx), and never over a page:
 *  floating in the corner it covered the buttons of the stock count and the totals of the orders, and a wrong tap loads
 *  the page again. */
export function UpdateButton({ className, face }: { className: string; face?: string }) {
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    setBusy(true);
    await forgetEverything();
    const u = new URL(window.location.href);
    u.searchParams.set("_v", String(Date.now()));
    window.location.replace(u.toString());
  };
  return (
    <button type="button" onClick={() => void refresh()} disabled={busy} data-testid="update-software" className={className}>
      <span className={face}>{busy ? "מעדכן…" : "↻ עדכון תוכנה"}</span>
    </button>
  );
}
