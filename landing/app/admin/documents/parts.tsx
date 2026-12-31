"use client";

import type { CSSProperties, ReactNode } from "react";
import { button, small } from "../components/collectParts";
import { tokens } from "../../../lib/ui";

export const field: CSSProperties = { width: "100%", minHeight: 48, padding: "0.6rem 0.9rem", fontSize: "1rem", fontFamily: tokens.assistant, color: tokens.text, background: "#fff", border: `1px solid ${tokens.dim}`, borderRadius: 12 };
const TONES = { ok: { color: "#14603C", background: "#EEF8F2", border: "1px solid #A9D8BE" }, warn: { color: "#7A4200", background: "#FFF9EC", border: "1px solid #F0D9A8" }, bad: { color: "#B00020", background: "#FFF1F4", border: "1px solid #F3B4C2" } } as const;

export function Problem({ tone, again, children }: { tone: keyof typeof TONES; again?: () => void; children: ReactNode }) {
  return (
    <div role={tone === "ok" ? "status" : "alert"} style={{ ...small, ...TONES[tone], borderRadius: 12, padding: "0.7rem 0.9rem", margin: "0 0 0.8rem", display: "flex", alignItems: "center", gap: "0.8rem", flexWrap: "wrap", fontSize: "0.98rem" }}>
      <span style={{ flex: "1 1 200px", minWidth: 0, overflowWrap: "anywhere" }}>{children}</span>
      {again && <button type="button" onClick={again} style={button}>נסו שוב</button>}
    </div>
  );
}
