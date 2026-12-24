"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { featureFlags } from "../../lib/featureFlags";
import { buildId, forgetEverything } from "../../lib/siteUpdate";

const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

/** Pages that the worker was asked to keep since this load. */
const asked = new Set<string>();

/** The script files that this page has loaded, for a worker that was not there yet. */
const loadedFiles = () =>
  performance.getEntriesByType("resource").map((e) => e.name).filter((u) => u.startsWith(`${location.origin}${BASE}/_next/static/`));

/** Until a worker that is just being installed has taken over, or was given up. */
const inCharge = (worker: ServiceWorker) => new Promise<void>((ok) => {
  const look = () => { if (worker.state === "activated" || worker.state === "redundant") ok(); };
  worker.addEventListener("statechange", look);
  look();
});

async function keepForNextVisit() {
  try {
    const page = location.pathname;
    if (asked.has(page)) return;
    const registration = await navigator.serviceWorker.register(`${BASE}/sw.js`, { scope: `${BASE}/`, updateViaCache: "none" });
    // Browsers look for a new worker on their own, but not always at once; this
    // is what makes the kill file (docs/ROLLBACK.md) arrive at the next visit.
    if (!asked.size) await registration.update().catch(() => {});
    asked.add(page);
    // Work for the old worker would hold up a new one: Chrome waits until the old one has been idle for 30 seconds.
    const next = registration.installing ?? registration.waiting;
    if (next) await inCharge(next);
    registration.active?.postMessage({ type: "kt-warm", page, files: loadedFiles() });
  } catch { /* a private window, blocked, or no network: the site works without it */ }
}

/** Registers app/sw.js/worker.js and tells it which pages to keep; with the flag off,
 *  removes it. Only when the page is loaded and has nothing left to do: a first visit
 *  must not pay for the next one, and a worker that still answers this page would put
 *  back what is deleted too early. */
export default function ServiceWorker() {
  const path = usePathname();
  useEffect(() => {
    if (buildId() === "dev" || !("serviceWorker" in navigator)) return;
    const work = () => { void (featureFlags.ff_service_worker ? keepForNextVisit() : forgetEverything()); };
    let timer = 0;
    const start = () => {
      // Safari has no requestIdleCallback.
      timer = window.setTimeout(() => { if ("requestIdleCallback" in window) requestIdleCallback(work, { timeout: 5000 }); else work(); }, 1000);
    };
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start, { once: true });
    return () => { window.clearTimeout(timer); window.removeEventListener("load", start); };
  }, [path]);
  return null;
}
