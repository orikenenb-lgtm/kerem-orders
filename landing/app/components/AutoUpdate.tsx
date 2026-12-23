"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { SUPABASE_URL } from "../../lib/supabaseUrl";

const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
const MY_BUILD = process.env.NEXT_PUBLIC_BUILD_ID ?? "dev";
const POLL_MS = 60_000;

// Reloads the page by itself when a newer build of the site is published, so
// nobody has to close the tab or clear the browser cache. Skipped while a field
// holds typed text (nothing is lost) and at most once per minute (no loops).
export default function AutoUpdate() {
  const path = usePathname() ?? "";
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (MY_BUILD === "dev") return;
    let stopped = false;
    const typing = () => {
      // Any field with typed text anywhere on the page (focused or not) blocks the reload.
      return Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        "input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea"))
        .some((el) => el.value.trim() !== "");
    };
    const check = async () => {
      if (stopped || document.visibilityState !== "visible") return;
      try {
        const r = await fetch(`${BASE}/build-id.json?t=${Date.now()}`, { cache: "no-store" });
        if (!r.ok) return;
        const { id, db } = (await r.json()) as { id?: string; db?: string };
        // The site moved to another database: whatever is typed here can never be saved from this page.
        const moved = !!db && db !== SUPABASE_URL;
        if (!id || id === MY_BUILD || (typing() && !moved)) return;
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
  if (!path.includes("/admin")) return null;
  // Manual button for the admin pages: clears cached files and loads the newest build.
  const refresh = async () => {
    setBusy(true);
    try {
      if ("caches" in window) { const keys = await caches.keys(); await Promise.all(keys.map((k) => caches.delete(k))); }
    } catch { /* ignore */ }
    const u = new URL(window.location.href);
    u.searchParams.set("_v", String(Date.now()));
    window.location.replace(u.toString());
  };
  // The quotes screens are worked with a thumb down to the bottom edge. There it
  // waits at the end of the page: floating, it covered buttons, and a wrong tap reloads.
  const place: React.CSSProperties = /\/admin\/quotes(\/|$)/.test(path)
    ? { display: "block", margin: "0 auto 16px" } : { position: "fixed", insetInlineEnd: 12, bottom: 12, zIndex: 50 };
  return (
    <button type="button" onClick={() => void refresh()} disabled={busy} data-testid="update-software"
      style={{ ...place, minHeight: 44, padding: "0 1rem", borderRadius: 999, border: "1px solid #c9b6ee", background: "#fff", color: "#4a2d8f", fontWeight: 700, fontSize: "0.9rem", boxShadow: "0 2px 10px rgba(0,0,0,.15)" }}>
      {busy ? "מעדכן…" : "↻ עדכון תוכנה"}
    </button>
  );
}
