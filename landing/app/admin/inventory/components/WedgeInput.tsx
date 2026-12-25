"use client";

// Keyboard-wedge (USB/Bluetooth) scanner support.
//
// A wedge scanner "types" the code very fast and then presses Enter (or Tab).
// Three places can receive it:
//  1. The scan field itself — always on screen, dir=ltr, autocomplete off.
//     Enter or Tab ends the code (Tab only when there is something to submit).
//  2. Nowhere (focus on a button or the page) — see useWedge: a document
//     listener collects a FAST burst and submits it on Enter/Tab. Slow keys (a
//     person) are ignored, so normal use of the page is never hijacked. The
//     Enter of a scan must never reach a button: a phone keeps the focus on the
//     last button that was tapped, and the scan would press it again ("+1",
//     "לוקט", "אישור הספירה"). So a barcode that came too slowly is announced
//     instead of ignored, and a button that was tapped gives the focus back.
//     A screen without a scan field needs this too.
//  3. Another field (a quantity, the search) — see useQtyBurstGuard: a scanner
//     burst there must not become a quantity of 7,290,000,000,017.

import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { isBrokenScan, isWedgeBurst, isWholeBarcode, WEDGE_IDLE_MS, WEDGE_MAX_AVG_MS, WEDGE_MAX_GAP_MS } from "../../../../lib/inventory";
import { tokens } from "../../../../lib/ui";
import { field, labelStyle, secondaryBtn } from "./styles";

export type WedgeHandle = { focus: () => void; clear: () => void };
export const SCAN_MISSED = "הסריקה לא נקלטה. סרקו שוב.";
/** The same when it landed in a quantity: the field got back what it held before the scan, and a digit that he typed in
 *  the same moment may have gone with it. */
export const QTY_MISSED = "הסריקה לא נקלטה. בדקו את הכמות וסרקו שוב.";

/** When the key was pressed, not when this page got round to it. */
const keyTime = (e: { timeStamp: number }) => (e.timeStamp > 0 ? e.timeStamp : performance.now());

let lastKey = -Infinity;
/** The same without what ends a code: some scanners send two of them. */
let lastTyped = -Infinity;
/** When a scan was taken: its first end. The second one is not his, and saves, presses and moves nothing. */
let taken = -Infinity;
/** The same, and nothing that was entered since takes it back. */
let scanned = -Infinity;
const take = (at: number) => { taken = scanned = at; };
/** What came into a field last. The field may have refused it by now: the quantity takes nothing while a save is running. */
let came: { el: EventTarget | null; value: string; at: number } = { el: null, value: "", at: -Infinity };
if (typeof document !== "undefined") {
  document.addEventListener("keydown", (e) => {
    lastKey = keyTime(e);
    if (e.key !== "Enter" && e.key !== "Tab") { if (!e.ctrlKey) lastTyped = lastKey; }
    else if (lastTyped <= taken && lastKey - taken <= WEDGE_MAX_GAP_MS) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  document.addEventListener("input", (e) => {
    taken = -Infinity; // something was entered since: the Enter is his
    came = { el: e.target, value: (e.target as HTMLInputElement).value, at: keyTime(e) };
  }, true);
}
/** Waits (1.5 s at most) until no scanner is in the middle of a code. Closing the quantity field then would cut the
 *  code in two, and its end could be the code of another product. `gap` = so long without a key. */
export async function scannerQuiet(gap = WEDGE_MAX_GAP_MS): Promise<void> {
  const end = performance.now() + 1_500;
  while (performance.now() < end && performance.now() - lastKey < gap) await new Promise((ok) => setTimeout(ok, 20));
}
/** Before an item opens: waits while keys go on arriving after the last scan. That is a second read of the scanner, or a
 *  person who types the number before the item is open. Opened in the middle of that, the item would take only the end of it. */
export async function keysOver(): Promise<void> { if (lastTyped > scanned) await scannerQuiet(500); }

function isEditable(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return (el as HTMLElement).isContentEditable === true;
}

/** What a screen had heard of a scan when another one took its place (the count has just arrived): the end of a code
 *  alone could be the code of another product. */
let half: { keys: string[]; times: number[] } = { keys: [], times: [] };

/** Scans typed while no field is focused. For the whole screen, once: with a scan field on it, WedgeInput does it. */
export function useWedge(onScan: (code: string) => void, onMissed: () => void, on = true) {
  const ref = useRef({ onScan, onMissed });
  useEffect(() => { ref.current = { onScan, onMissed }; });
  // In a layout effect: from the moment this screen is seen, no key of a scan is missed.
  useLayoutEffect(() => {
    if (!on) return;
    let keys = [...half.keys]; // if they are old, the next key finds a long silence behind it
    let times = [...half.times];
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
        take(now);
        if (ok) ref.current.onScan(text); else ref.current.onMissed();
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
    return () => { half = { keys, times }; document.removeEventListener("keydown", onKey, true); document.removeEventListener("click", onClick); };
  }, [on]);
}

const WedgeInput = forwardRef<WedgeHandle, {
  onScan: (code: string) => void;
  /** A scan that cannot be used (too slow, or with a hole): say so, loudly. */
  onMissed: () => void;
  disabled?: boolean;
  /** Catch bursts typed while nothing is focused (off while a dialog is open). */
  listenGlobally?: boolean;
  /** What the button does with a code that was typed by hand. */
  does?: string;
}>(function WedgeInput({ onScan, onMissed, disabled = false, listenGlobally = true, does = "חיפוש" }, ref) {
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  useWedge(onScan, onMissed, listenGlobally && !disabled);

  useImperativeHandle(ref, () => ({
    focus: () => inputRef.current?.focus(),
    clear: () => setValue(""),
  }), []);

  const submit = () => {
    // Read the DOM value: a scanner types faster than a render can follow.
    const v = inputRef.current?.value ?? value;
    if (!v.trim()) return false;
    setValue("");
    onScan(v);
    return true;
  };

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
            if (e.key !== "Enter" && (e.key !== "Tab" || e.shiftKey || !value.trim())) return;
            e.preventDefault();
            if (submit()) take(keyTime(e));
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
          // The 13 digits of a barcode are seen on a phone 320 wide too.
          style={{ ...field, flex: 1, minWidth: 0, paddingInline: "0.6rem", textAlign: "left" }}
        />
        <button type="button" onClick={() => { submit(); inputRef.current?.focus(); }} disabled={disabled || !value.trim()}
          style={{ ...secondaryBtn, paddingInline: "0.8rem", whiteSpace: "nowrap", opacity: disabled || !value.trim() ? 0.55 : 1 }}>
          {does}
        </button>
      </div>
      <span id="inv-scan-help" style={{ fontFamily: tokens.assistant, fontSize: "0.8rem", color: tokens.dim }}>
        סורק חיצוני מקליד לכאן לבד. Enter מסיים.
      </span>
    </div>
  );
});

export default WedgeInput;

/** With the same hand nobody gets from the keys to the trigger of the scanner in less. */
const HAND_MS = 400;
const NO_RUN = { before: "", text: "", fast: false, torn: false };
/** Four digits at least, and nothing but what a code is made of. */
const CODE_TYPED = /^(?=(?:.*\d){4})[0-9A-Za-z-]{5,}$/;
/** The longest barcode on a box, and as many digits as a whole one has. */
const BARCODE_MAX = 14, BARCODE_LIKE = /^\d{12,14}$/;

/**
 * Guard for a field that is not for codes (a quantity, the search): a scanner
 * burst that lands there (the manager scanned the next item without saving) is
 * taken OUT of the field and handed to `onBurst` instead. A person typing —
 * even fast — never reaches the 5-character / 60 ms-average threshold, so
 * normal typing is untouched.
 *
 * Returns an onKeyDown handler to spread on the input. Call `onEnter` for a
 * normal Enter.
 */
export function useQtyBurstGuard(opts: {
  getValue: () => string;
  setValue: (v: string) => void;
  /** The scanned code, and what is left in the field without it. */
  onBurst: (code: string, rest: string) => void;
  onEnter: () => void;
  /** A code with a pause in it (a weak Bluetooth line). Its beginning looks like a number that he typed, and its end like
   *  the code of another product: the field gets back what it held, and nothing is looked for. Without this function the
   *  part after the pause is taken for the code. `all` = its pieces together, with a number that he typed right before it. */
  onMissed?: (all: string) => void;
}) {
  const keys = useRef<string[]>([]);
  const times = useRef<number[]>([]);
  /** The field as it was before each of these keys. */
  const before = useRef<string[]>([]);
  /** The same before the first piece of a code with pauses, and all its pieces. `fast` = one of them came as only a scanner types. */
  const run = useRef(NO_RUN);
  /** Some terminals put the code into the field as a text, at once or in pieces: then a key has no name, and the
   *  field itself says what came. `head` and `tail` stood on the two sides of the cursor: what was marked is not in
   *  them, because the code took its place (69 marked, and a code that begins with 69 as well). */
  const put = useRef<{ before: string; head: string; tail: string; from: number; last: number } | null>(null);
  const optsRef = useRef(opts);
  useEffect(() => { optsRef.current = opts; });
  const forget = () => { keys.current = []; times.current = []; before.current = []; run.current = NO_RUN; };

  return (e: React.KeyboardEvent<HTMLInputElement>) => {
    const now = keyTime(e);
    if (e.key === "Enter" || e.key === "Tab") {
      let text = keys.current.join("");
      let [rest = "", after1 = ""] = before.current; // without the first key, and with it
      // 5+ chars: a short code (00777) after a typed "5" must not become 500,777 (R8).
      let burst = isWedgeBurst(times.current, text, 5);
      const p = put.current;
      if (!burst && p && now - p.last <= WEDGE_MAX_GAP_MS) {
        const v = e.currentTarget && came.el === e.currentTarget && came.at >= p.from ? came.value : optsRef.current.getValue();
        const at = v.length >= p.head.length + p.tail.length && v.startsWith(p.head) && v.endsWith(p.tail);
        text = at ? v.slice(p.head.length, v.length - p.tail.length) : v;
        rest = p.before;
        after1 = at ? p.head + text.slice(0, 1) + p.tail : rest;
        burst = CODE_TYPED.test(text) && now - p.from <= WEDGE_MAX_AVG_MS * text.length;
      }
      // His last digit came only a moment before the code, and the two arrived as one: a digit more than a barcode has, and
      // without it a whole one. (None of our codes looks like that.) The digit stays in the field.
      // A 0 in a field that was empty is no digit of his: some scanners make 14 digits of 13. As "his", it was counted as 0 pieces.
      if (burst && optsRef.current.onMissed && text.length >= BARCODE_MAX && isWholeBarcode(text.slice(1)) && (text[0] === "0" ? rest !== "" : !isWholeBarcode(text))) {
        text = text.slice(1);
        rest = after1;
      }
      const r = run.current;
      // A whole code right after a number that he typed: he has pulled the trigger with his other hand. The number is his.
      // Also the 0 of "20", although a barcode with a 0 in front of it is whole too: ours are found without it.
      // (38 of our 659 codes have a wrong last digit. Those are known by the length: number and code together are too long for one barcode.)
      const typed = r.text.slice(0, r.text.length - text.length);
      const own = burst && !r.fast
        && (isWholeBarcode(text) ? !Number(typed) || !isWholeBarcode(r.text) : BARCODE_LIKE.test(text) && r.text.length > BARCODE_MAX);
      const torn = r.torn && !own && (burst || (r.fast && isBrokenScan(r.text)));
      forget(); put.current = null;
      if (torn && optsRef.current.onMissed) {
        e.preventDefault();
        take(now);
        optsRef.current.setValue(r.before);
        optsRef.current.onMissed(r.text);
        return;
      }
      if (burst) {
        e.preventDefault();
        take(now);
        // Also when the field took only the end of the code (it takes nothing while a save is running), or when the
        // code took the place of a number that was marked: it gets back what it held.
        optsRef.current.setValue(rest);
        optsRef.current.onBurst(text, rest);
        return;
      }
      if (e.key === "Enter") { e.preventDefault(); optsRef.current.onEnter(); }
      return;
    }
    if (e.key === "Shift") return; // a capital letter in the code
    // Not a scanner: a key for correcting, or one that is held down.
    if (e.key.length !== 1 || e.repeat) {
      forget();
      if (e.key !== "Unidentified") put.current = null;
      else if (put.current && now - put.current.last <= WEDGE_MAX_GAP_MS) put.current.last = now;
      else {
        const before = optsRef.current.getValue(), el: HTMLInputElement | undefined = e.currentTarget; // the notes of a quote hand over the key only
        put.current = { before, head: before.slice(0, el?.selectionStart ?? before.length), tail: before.slice(el?.selectionEnd ?? before.length), from: now, last: now };
      }
      return;
    }
    put.current = null;
    const t = times.current;
    const gap = t.length ? now - t[t.length - 1] : Infinity;
    if (gap > WEDGE_MAX_GAP_MS) {
      const r = run.current;
      const fast = r.fast || (t.length > 2 && (t[t.length - 1] - t[0]) / (t.length - 1) <= WEDGE_MAX_AVG_MS);
      run.current = gap < (fast ? WEDGE_IDLE_MS : HAND_MS) ? { ...r, fast, torn: true } : { ...NO_RUN, before: optsRef.current.getValue() };
      keys.current = []; times.current = []; before.current = [];
    }
    before.current.push(optsRef.current.getValue());
    run.current = { ...run.current, text: run.current.text + e.key };
    keys.current.push(e.key);
    times.current.push(now);
  };
}
