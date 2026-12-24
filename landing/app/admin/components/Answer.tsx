"use client";

// What came of the last thing he did, on the part of the screen he is looking at. The manager's lists are thousands of
// pixels long, and an answer above the list was written where nobody was. There is one, the newest. A good one goes by itself.

import { useEffect, type CSSProperties } from "react";
import { tokens } from "../../../lib/ui";

export type Said = { text: string; bad: boolean; /** Until he closes it: there is something in it to copy. */ stay?: boolean };

/** For the ref of a line that says what is wrong: on a small phone it can come up below the edge. */
export const intoView = (el: HTMLElement | null) => { el?.scrollIntoView({ block: "nearest" }); };

export default function Answer({ said, say, inBar = false }: {
  said: Said | null;
  say: (said: Said | null) => void;
  /** A part of a bar that is fixed to the screen already. */
  inBar?: boolean;
}) {
  useEffect(() => {
    if (!said || said.bad || said.stay) return;
    const t = setTimeout(() => say(null), Math.max(6_000, said.text.length * 80));
    return () => clearTimeout(t);
  }, [said, say]);

  if (!said) return null;
  // Above the update button of the admin pages (AutoUpdate.tsx) and above every bar.
  const place: CSSProperties = inBar ? { flexBasis: "100%" }
    : { position: "fixed", insetInline: 12, bottom: 64, zIndex: 120, maxWidth: 640, marginInline: "auto", boxShadow: "0 6px 24px rgba(20,16,32,0.18)" };
  return (
    <div
      role={said.bad ? "alert" : "status"}
      data-autoupdate={said.bad || said.stay ? "wait" : undefined} // a new version of the site does not load itself over what he has not read
      style={{ ...place, display: "flex", alignItems: "center", gap: "0.4rem", fontFamily: tokens.assistant, fontSize: "0.9rem", lineHeight: 1.4, color: said.bad ? "#C0143C" : "#1A7A4D", background: "#fff", border: "1px solid currentColor", borderRadius: 12, paddingInlineStart: "0.9rem" }}
    >
      {/* Eight long names of products are half of a small phone. */}
      <span style={{ flex: 1, minWidth: 0, maxHeight: "30vh", overflowY: "auto", overflowWrap: "anywhere", padding: "0.5rem 0" }}>{said.text}</span>
      <button onClick={() => say(null)} aria-label="סגירת ההודעה" style={{ width: 44, height: 44, flexShrink: 0, border: "none", background: "none", color: tokens.body, fontSize: "1rem", cursor: "pointer" }}>✕</button>
    </div>
  );
}
