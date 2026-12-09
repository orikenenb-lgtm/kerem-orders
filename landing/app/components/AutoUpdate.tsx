"use client";

import { useEffect } from "react";

const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
const MY_BUILD = process.env.NEXT_PUBLIC_BUILD_ID ?? "dev";
const POLL_MS = 60_000;

// Reloads the page by itself when a newer build of the site is published, so
// nobody has to close the tab or clear the browser cache. Skipped while a field
// holds typed text (nothing is lost) and at most once per minute (no loops).
export default function AutoUpdate() {
  useEffect(() => {
    if (MY_BUILD === "dev") return;
    let stopped = false;
    const typing = () => {
      const a = document.activeElement;
      return (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement) && a.value !== "";
    };
    const check = async () => {
      if (stopped || document.visibilityState !== "visible") return;
      try {
        const r = await fetch(`${BASE}/build-id.json?t=${Date.now()}`, { cache: "no-store" });
        if (!r.ok) return;
        const { id } = (await r.json()) as { id?: string };
        if (!id || id === MY_BUILD || typing()) return;
        const last = Number(sessionStorage.getItem("kt-auto-reload") ?? "0");
        if (Date.now() - last < 60_000) return;
        sessionStorage.setItem("kt-auto-reload", String(Date.now()));
        window.location.reload();
      } catch { /* offline or storage blocked: try again next tick */ }
    };
    void check();
    const t = window.setInterval(check, POLL_MS);
    const onVis = () => { void check(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { stopped = true; window.clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, []);
  return null;
}
