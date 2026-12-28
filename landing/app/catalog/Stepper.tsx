"use client";

import { useState, type CSSProperties } from "react";
import { usePad } from "../../lib/pad";
import { typedQuantity } from "../../lib/quantity";
import css from "./catalog.module.css";

/** − quantity + on a card and on a cart line. */
export default function Stepper({ qty, onChange, accent, compact, step = 1, onCommitTyped, label, typing, onLeft }: {
  qty: number; onChange: (q: number) => void; accent: string; compact?: boolean;
  /** Wave 3 (ff_display_quantities): +/- move by this many units. Default 1. */
  step?: number;
  /** Wave 3: when set, typed input edits a local draft committed on blur/Enter
   *  (so a normalizer can't fight each keystroke); +/- commit immediately.
   *  When absent (flag off) typing calls onChange per keystroke, as today. */
  onCommitTyped?: (q: number) => void;
  /** Product name for the accessible names — a grid renders dozens of
   *  steppers, and bare "כמות"/"פחות"/"עוד" are indistinguishable in a
   *  screen reader's form-controls list. */
  label?: string;
  /** A manager types: a tap on the number clears it, so 24 takes two keys and not 23 presses. */
  typing?: boolean;
  /** Opened by "הוספה" with nothing in it yet: the field is empty and has the cursor. Called when he leaves it without a number. */
  onLeft?: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(onLeft ? "" : null);
  const pad = usePad();
  const suffix = label ? ` — ${label}` : "";
  // Round 40px buttons on a lavender track (catalog.module.css); the accent
  // only colours the glyphs.
  const btn: CSSProperties = { color: accent };
  // From what the field shows, also when the press comes before he has left the field.
  const press = (by: number) => { setDraft(null); onChange((Number(draft) || qty) + by); };
  return (
    <div className={css.stepper}>
      <button aria-label={`פחות${suffix}`} className={css.stepBtn} style={btn} onClick={() => press(-step)}>−</button>
      <input
        value={draft ?? qty}
        autoFocus={!!onLeft}
        placeholder={typing ? "0" : undefined}
        onFocus={typing ? () => setDraft("") : undefined}
        // The cart is stored, so a new build of the site may load at any time (AutoUpdate).
        data-autoupdate="ignore"
        onChange={(e) => {
          const digits = typedQuantity(e.target.value);
          if (onCommitTyped) { setDraft(digits); return; }
          const n = parseInt(digits, 10);
          onChange(Number.isFinite(n) ? n : 0);
        }}
        onBlur={onCommitTyped ? (e) => {
          if (draft === null) return;
          // An empty field means "I cleared it to retype", not "remove this
          // line" — restore the current qty instead of committing 0 (which
          // would delete the cart line the moment focus leaves). A typed 0
          // still removes, as documented.
          if (draft === "") {
            // On the way to "+" or to a carton of the same card it stays open: closed under his finger, the press would be lost.
            const to = e.relatedTarget, card = e.currentTarget.closest("[data-pid]");
            if (onLeft && to instanceof Node && card?.contains(to)) return;
            setDraft(null); onLeft?.(); return;
          }
          const n = parseInt(draft, 10);
          setDraft(null);
          onCommitTyped(Number.isFinite(n) ? n : 0);
        } : undefined}
        onKeyDown={onCommitTyped ? (e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); } : undefined}
        aria-label={`כמות${suffix}`}
        // Five digits do not fit beside − and + in the size of four.
        style={String(draft ?? qty).length > 4 ? { fontSize: "0.8rem" } : undefined}
        className={`${css.stepInput}${compact ? ` ${css.stepInputCompact}` : ""}`} {...(typing ? pad : { inputMode: "numeric" as const })} />
      <button aria-label={`עוד${suffix}`} className={css.stepBtn} style={btn} onClick={() => press(step)}>+</button>
    </div>
  );
}
