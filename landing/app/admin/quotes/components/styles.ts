import type { CSSProperties } from "react";
import { tokens } from "../../../../lib/ui";
import type { Tone } from "../../../../lib/quotes";

// The stock-count screen's phone-first styles, plus what only quotes need.
export { bigBtn, card, ERR, field, ghostBtn, h2, labelStyle, msgStyle, note, OK, secondaryBtn, selStyle, WARN } from "../../inventory/components/styles";
import { ERR, OK, secondaryBtn, WARN } from "../../inventory/components/styles";

export const TONE: Record<Tone, { fg: string; bg: string; line: string }> = {
  neutral: { fg: "#4B4860", bg: "rgba(75,72,96,0.08)", line: "rgba(75,72,96,0.25)" },
  info: { fg: "#1D4ED8", bg: "rgba(29,78,216,0.08)", line: "rgba(29,78,216,0.3)" },
  ok: { fg: OK, bg: "rgba(26,122,77,0.09)", line: "rgba(26,122,77,0.35)" },
  warn: { fg: WARN, bg: "rgba(180,83,9,0.09)", line: "rgba(180,83,9,0.35)" },
  bad: { fg: ERR, bg: "rgba(192,20,60,0.07)", line: "rgba(192,20,60,0.35)" },
};

export const tonePill = (tone: Tone): CSSProperties => ({
  display: "inline-block", fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.8rem", color: TONE[tone].fg, background: TONE[tone].bg,
  borderRadius: 999, padding: "0.2rem 0.65rem", maxWidth: "100%", overflowWrap: "anywhere",
});
export const toneBox = (tone: Tone): CSSProperties => ({
  fontFamily: tokens.assistant, fontSize: "0.95rem", lineHeight: 1.45, color: TONE[tone].fg, background: TONE[tone].bg, margin: 0,
  border: `1px solid ${TONE[tone].line}`, borderRadius: 12, padding: "0.6rem 0.8rem", overflowWrap: "anywhere",
});

/** A button in a row of equal ones. Never under 44px. The thicker frame of the chosen one is taken from its padding, or its words would break into two lines. */
export const choiceBtn = (on: boolean, tone: Tone = "info"): CSSProperties => ({
  minHeight: 46, minWidth: 0, borderRadius: 12, padding: on ? "calc(0.3rem - 1px) calc(0.4rem - 1px)" : "0.3rem 0.4rem", cursor: "pointer", fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.95rem", lineHeight: 1.2,
  border: on ? `2px solid ${TONE[tone].fg}` : `1px solid ${tokens.border}`,
  background: on ? TONE[tone].bg : "#fff", color: on ? TONE[tone].fg : tokens.body,
});
export const smallBtn: CSSProperties = { ...secondaryBtn, minHeight: 44, fontSize: "0.92rem", padding: "0.4rem 0.9rem" };
export const row: CSSProperties = { display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" };
export const stack = (gap = "0.8rem"): CSSProperties => ({ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap });
export const muted: CSSProperties = { fontFamily: tokens.assistant, fontSize: "0.88rem", color: tokens.body, margin: 0, lineHeight: 1.45 };
