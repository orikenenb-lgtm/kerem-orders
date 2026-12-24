"use client";

// The answer to what was just pressed or scanned. It stands where it belongs in the page, and when that place is not
// on the screen it comes into view: a count of 40 items is 6,000 pixels long, and an answer up there is no answer.

import { useEffect, useRef, type ReactNode } from "react";
import { msgStyle } from "./styles";

/** `m` is a new object for every answer, also when the words are the same. `more` goes on in the same sentence. */
export default function Said({ m, more, children }: { m: { ok: boolean; text?: string }; more?: ReactNode; children?: ReactNode }) {
  const box = useRef<HTMLDivElement | null>(null);
  // The room for the header is kept by the page itself (scroll-padding-top in globals.css). Below stays room for the
  // button under the message, and for the one that floats over the bottom of the page (AutoUpdate).
  useEffect(() => { box.current?.scrollIntoView({ block: "nearest" }); }, [m]);
  return (
    <div ref={box} role={m.ok ? "status" : "alert"} style={{ ...msgStyle(m.ok), display: "flex", gap: "0.6rem", alignItems: "center", flexWrap: "wrap", scrollMarginBottom: 84 }}>
      {m.text !== undefined && <span style={{ flex: "1 1 180px", minWidth: 0, overflowWrap: "anywhere" }}>{m.text}{more}</span>}
      {children}
    </div>
  );
}
