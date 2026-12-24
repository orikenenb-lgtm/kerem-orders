"use client";

import { useState, type CSSProperties } from "react";
import css from "./catalog.module.css";

/** − quantity + on a card and on a cart line. */
export default function Stepper({ qty, onChange, accent, compact, step = 1, onCommitTyped, label }: {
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
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const suffix = label ? ` — ${label}` : "";
  // Round 40px buttons on a lavender track (catalog.module.css); the accent
  // only colours the glyphs.
  const btn: CSSProperties = { color: accent };
  return (
    <div className={css.stepper}>
      <button aria-label={`פחות${suffix}`} className={css.stepBtn} style={btn} onClick={() => onChange(qty - step)}>−</button>
      <input
        value={draft ?? qty}
        // The cart is stored, so a new build of the site may load at any time (AutoUpdate).
        data-autoupdate="ignore"
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, "");
          if (onCommitTyped) { setDraft(digits); return; }
          const n = parseInt(digits, 10);
          onChange(Number.isFinite(n) ? n : 0);
        }}
        onBlur={onCommitTyped ? () => {
          if (draft === null) return;
          // An empty field means "I cleared it to retype", not "remove this
          // line" — restore the current qty instead of committing 0 (which
          // would delete the cart line the moment focus leaves). A typed 0
          // still removes, as documented.
          if (draft === "") { setDraft(null); return; }
          const n = parseInt(draft, 10);
          setDraft(null);
          onCommitTyped(Number.isFinite(n) ? n : 0);
        } : undefined}
        onKeyDown={onCommitTyped ? (e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); } : undefined}
        aria-label={`כמות${suffix}`}
        className={`${css.stepInput}${compact ? ` ${css.stepInputCompact}` : ""}`} inputMode="numeric" />
      <button aria-label={`עוד${suffix}`} className={css.stepBtn} style={btn} onClick={() => onChange(qty + step)}>+</button>
    </div>
  );
}
