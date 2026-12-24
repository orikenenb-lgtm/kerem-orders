"use client";

import type { ReactNode } from "react";
import { tokens } from "../../../lib/ui";

/** For the `ref` of an answer that stands under its button: when that was at the edge of the window, the answer comes into it. */
export const intoView = (line: HTMLElement | null) => { line?.scrollIntoView({ block: "nearest" }); };

/**
 * The answer to a press, where he is looking: it stays in the window however far the list was scrolled, until he closes
 * it or presses something else. (Above a long list nobody read it: the button jumped back, and nothing was said.)
 * Put it straight into the long column: it goes as far as its parent. Without `onClose` it stays until it is not true
 * any more: a list that could not be loaded. `onlyHere` = it says something that is written nowhere else, so the page
 * does not load itself again over it (components/AutoUpdate.tsx).
 */
export default function StickyAnswer({ text, ok = false, onlyHere, onClose, children }: { text: string; ok?: boolean; onlyHere?: boolean; onClose?: () => void; children?: ReactNode }) {
  return (
    <div role={ok ? "status" : "alert"} data-autoupdate={onlyHere ? "wait" : undefined} style={{
      // Below the header, and clear of the bottom edge, where a button may float over the page.
      position: "sticky", top: "calc(var(--kt-header-h, 96px) + 8px)", bottom: 72, zIndex: 30,
      display: "flex", alignItems: "center", flexWrap: "wrap", minHeight: 46, marginBottom: "1rem", paddingInline: onClose ? "0.9rem 0" : "0.9rem", borderRadius: 12,
      fontFamily: tokens.assistant, fontSize: "0.95rem", lineHeight: 1.5,
      color: ok ? "#1A7A4D" : "#C0143C", background: ok ? "#EFFAF4" : "#FFF1F4", border: `1px solid ${ok ? "#A9DDC2" : "#F3B4C2"}`,
    }}>
      <span style={{ flex: 1, minWidth: 0, padding: "0.6rem 0" }}>{text}</span>
      {children}
      {onClose && (
        <button type="button" onClick={onClose} aria-label="סגירת ההודעה"
          style={{ width: 44, height: 44, flexShrink: 0, background: "none", border: "none", color: "inherit", fontSize: "1rem", cursor: "pointer" }}>✕</button>
      )}
    </div>
  );
}
