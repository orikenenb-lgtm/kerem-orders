"use client";

// Keyboard-wedge (USB/Bluetooth) scanner support.
//
// A wedge scanner "types" the code very fast and then presses Enter (or Tab).
// Three places can receive it:
//  1. The scan field itself — always on screen, dir=ltr, autocomplete off.
//     Enter or Tab ends the code (Tab only when there is something to submit).
//  2. Nowhere (focus on a button or the page) — a document listener collects
//     a FAST burst and submits it on Enter/Tab. Slow keys (a person) are
//     ignored, so normal use of the page is never hijacked. The Enter of a scan
//     must never reach a button: a phone keeps the focus on the last button that
//     was tapped, and the scan would press it again ("+1", "לוקט"). So a barcode
//     that came too slowly is announced instead of ignored, and a button that
//     was tapped gives the focus back.
//  3. The quantity field — see useQtyBurstGuard: a scanner burst there must
//     not become a quantity of 7,290,000,000,017.

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { isBrokenScan, isWedgeBurst, WEDGE_IDLE_MS, WEDGE_MAX_GAP_MS } from "../../../../lib/inventory";
import { tokens } from "../../../../lib/ui";
import { field, labelStyle, secondaryBtn } from "./styles";

export type WedgeHandle = { focus: () => void; clear: () => void };
export const SCAN_MISSED = "הסריקה לא נקלטה. סרקו שוב.";

/** When the key was pressed, not when this page got round to it. */
const keyTime = (e: { timeStamp: number }) => (e.timeStamp > 0 ? e.timeStamp : performance.now());

let lastKey = -Infinity;
/** The same without what ends a code: some scanners send two of them. */
let lastTyped = -Infinity;
if (typeof document !== "undefined") document.addEventListener("keydown", (e) => {
  lastKey = keyTime(e);
  if (!e.ctrlKey && e.key !== "Enter" && e.key !== "Tab") lastTyped = lastKey;
}, true);
/** Waits (1.5 s at most) until no scanner is in the middle of a code. Closing the quantity field then would cut the
 *  code in two, and its end could be the code of another product. `gap` = so long without a key. */
export async function scannerQuiet(gap = WEDGE_MAX_GAP_MS): Promise<void> {
  const end = performance.now() + 1_500;
  while (performance.now() < end && performance.now() - lastKey < gap) await new Promise((ok) => setTimeout(ok, 20));
}
/** Called at a scan. The answer waits while keys go on arriving after it: a second read of the scanner, or a person who
 *  types before the item is open. Opened in the middle of that, the item would take only the end of it as its quantity. */
export function keysAfterNow(): () => Promise<void> {
  const mark = lastTyped;
  return async () => { if (lastTyped > mark) await scannerQuiet(500); };
}

function isEditable(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return (el as HTMLElement).isContentEditable === true;
}

const WedgeInput = forwardRef<WedgeHandle, {
  onScan: (code: string) => void;
  /** A scan that cannot be used (too slow, or with a hole): say so, loudly. */
  onMissed: () => void;
  disabled?: boolean;
  /** Catch bursts typed while nothing is focused (off while a dialog is open). */
  listenGlobally?: boolean;
}>(function WedgeInput({ onScan, onMissed, disabled = false, listenGlobally = true }, ref) {
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const onScanRef = useRef(onScan);
  const onMissedRef = useRef(onMissed);
  useEffect(() => { onScanRef.current = onScan; onMissedRef.current = onMissed; });

  useImperativeHandle(ref, () => ({
    focus: () => inputRef.current?.focus(),
    clear: () => setValue(""),
  }), []);

  const submit = () => {
    // Read the DOM value: a scanner types faster than a render can follow.
    const v = inputRef.current?.value ?? value;
    if (!v.trim()) return false;
    setValue("");
    onScanRef.current(v);
    return true;
  };

  // (2) bursts with no field focused.
  useEffect(() => {
    if (!listenGlobally || disabled) return;
    let keys: string[] = [];
    let times: number[] = [];
    const forget = () => { keys = []; times = []; };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditable(document.activeElement)) { forget(); return; }
      const now = keyTime(e);
      // A gap inside a code must not cut its beginning off: the rest could be
      // the code of another product. Only a long silence starts something new.
      if (times.length && now - times[times.length - 1] > WEDGE_IDLE_MS) forget();
      if (e.key === "Enter" || e.key === "Tab") {
        const text = keys.join("");
        const ok = isWedgeBurst(times, text);
        forget();
        if (!ok && !isBrokenScan(text)) return;
        e.preventDefault();
        if (ok) onScanRef.current(text); else onMissedRef.current();
        return;
      }
      // A key held down, or a person pressing a button with the space bar. A space inside a code stays in it: the
      // code is refused as a whole, because what follows the space could be the code of another product.
      if (e.repeat || (e.key === " " && !keys.length)) { forget(); return; }
      if (e.key.length !== 1) return;
      keys.push(e.key);
      times.push(now);
    };
    // `detail` is 0 for a click made with the keyboard: that user keeps his place.
    const onClick = (e: MouseEvent) => {
      const el = document.activeElement;
      if (e.detail > 0 && el instanceof HTMLElement && el.matches("button, a, summary, [role=button]") && el.contains(e.target as Node)) el.blur();
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("click", onClick);
    return () => { document.removeEventListener("keydown", onKey, true); document.removeEventListener("click", onClick); };
  }, [listenGlobally, disabled]);

  return (
    <div style={{ display: "grid", gap: "0.35rem" }}>
      <label style={labelStyle} htmlFor="inv-scan">
        ברקוד — סורק או הקלדה
      </label>
      <div style={{ display: "flex", gap: "0.5rem" }}>
        <input
          id="inv-scan"
          ref={inputRef}
          data-testid="inv-scan-input"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); submit(); }
            else if (e.key === "Tab" && !e.shiftKey && value.trim()) { e.preventDefault(); submit(); }
          }}
          disabled={disabled}
          dir="ltr"
          inputMode="text"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="search"
          placeholder="7290000000000"
          aria-describedby="inv-scan-help"
          style={{ ...field, flex: 1, minWidth: 0, fontSize: "1.15rem", letterSpacing: "0.03em", textAlign: "left" }}
        />
        <button type="button" onClick={() => { submit(); inputRef.current?.focus(); }} disabled={disabled || !value.trim()}
          style={{ ...secondaryBtn, whiteSpace: "nowrap", opacity: disabled || !value.trim() ? 0.55 : 1 }}>
          חיפוש
        </button>
      </div>
      <span id="inv-scan-help" style={{ fontFamily: tokens.assistant, fontSize: "0.8rem", color: tokens.dim }}>
        סורק חיצוני מקליד לכאן לבד. Enter מסיים.
      </span>
    </div>
  );
});

export default WedgeInput;

/**
 * Guard for the quantity field: a scanner burst that lands there (the manager
 * scanned the next item without saving) is taken OUT of the quantity and
 * handed to `onBurst` instead. A person typing — even fast — never reaches the
 * 5-character / 60 ms-average threshold, so normal typing is untouched.
 *
 * Returns an onKeyDown handler to spread on the input. Call `onEnter` for a
 * normal Enter.
 */
export function useQtyBurstGuard(opts: {
  getValue: () => string;
  setValue: (v: string) => void;
  /** The scanned code, and what is left in the quantity field without it. */
  onBurst: (code: string, rest: string) => void;
  onEnter: () => void;
}) {
  const keys = useRef<string[]>([]);
  const times = useRef<number[]>([]);
  /** The field as it was before the first of these keys. */
  const before = useRef("");
  const optsRef = useRef(opts);
  useEffect(() => { optsRef.current = opts; });

  return (e: React.KeyboardEvent<HTMLInputElement>) => {
    const now = keyTime(e);
    if (e.key === "Enter" || e.key === "Tab") {
      const text = keys.current.join("");
      // 5+ chars: a short code (00777) after a typed "5" must not become 500,777 (R8).
      const burst = isWedgeBurst(times.current, text, 5);
      keys.current = []; times.current = [];
      if (burst) {
        e.preventDefault();
        const v = optsRef.current.getValue();
        // It may have taken only the end of the code (it takes nothing while a save is running): then it gets back what it held.
        const rest = v.endsWith(text) ? v.slice(0, v.length - text.length) : before.current;
        optsRef.current.setValue(rest);
        optsRef.current.onBurst(text, rest);
        return;
      }
      if (e.key === "Enter") { e.preventDefault(); optsRef.current.onEnter(); }
      return;
    }
    if (e.key.length !== 1) { keys.current = []; times.current = []; return; }
    const t = times.current;
    if (t.length && now - t[t.length - 1] > WEDGE_MAX_GAP_MS) { keys.current = []; times.current = []; }
    if (!keys.current.length) before.current = optsRef.current.getValue();
    keys.current.push(e.key);
    times.current.push(now);
  };
}
