"use client";

// A small number pad of our own beside the product, in the place of the device's keyboard (lib/pad.ts). It writes into whichever
// field with data-pad has the cursor, the way a keyboard does: the field does not know the difference, and a real keyboard or a
// scanner still works. With the menu of a manager (ManagerMenu.tsx), so nobody else downloads it.

import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { closedAt, closedUnder, lastPress, padIsHere, padPlace, SEARCH_ID, TWICE_MS } from "../../lib/pad";
import { MOVED } from "../product/address";
import css from "./NumberPad.module.css";

/** What the pad must not cover: the product in the list, and the row with "add" of an open one. */
const OWN = "[data-pid], [data-pad-off]";
const padded = (x: EventTarget | null): HTMLInputElement | null => (x instanceof HTMLInputElement && x.dataset.pad && !x.disabled && !x.readOnly ? x : null);

function write(f: HTMLInputElement, key: string): void {
  let from = f.selectionStart ?? f.value.length;
  const to = f.selectionEnd ?? from;
  if (key === "⌫") { if (from === to) from = Math.max(0, from - 1); if (from === to) return; }
  else if (f.maxLength > 0 && f.value.length - (to - from) + key.length > f.maxLength) return;
  f.setRangeText(key === "⌫" ? "" : key, from, to, "end");
  f.dispatchEvent(new Event("input", { bubbles: true }));
}

const inField = () => padded(document.activeElement);

// ------------------------------------------------------------------------------------------------------ "back" --
// The pad looks like a keyboard, so the back button of the tablet closes it, and he stays where he is with the number that he
// typed. For that the page gets one step in the history with its first number. It stays there when the pad is closed in another
// way (a step back after every number would be one navigation each), and "back" without the pad passes over it.

const stepNow = (): number => Number((window.history.state as { ktPad?: unknown } | null)?.ktPad) || 0;
/** Which entry of the history he is on, where the browser says it: only so is "forward" told from "back". */
const entryNow = (): number => (window as unknown as { navigation?: { currentEntry?: { index: number } | null } }).navigation?.currentEntry?.index ?? -1;
let step = 0, entry = -1;
const look = () => { step = stepNow(); entry = entryNow(); };
function takeStep(): void {
  // In the cart "back" closes the cart, and what he typed counts.
  if (!stepNow() && !(window.history.state as { ktCart?: unknown } | null)?.ktCart) {
    // On the way back the browser would put the page where it stood at the first number.
    window.history.scrollRestoration = "manual";
    // On the page of a product it is one more step to the catalogue (steps() in product/address.ts).
    const now = window.history.state as { ktSteps?: number } | null;
    window.history.pushState({ ...now, ...(now?.ktSteps ? { ktSteps: now.ktSteps + 1 } : {}), ktPad: Date.now() }, "");
    window.history.scrollRestoration = "auto";
  }
  look();
}
function onBack(): void {
  const field = inField(), was = step, forward = entryNow() > entry;
  look();
  field?.blur(); // the number counts
  if (!was || was === step || forward) return;
  if (field) requestAnimationFrame(() => { window.history.scrollRestoration = "auto"; });
  else window.history.back();
}

// --------------------------------------------------------------------------------------------- where a press lands --
// A number counts when he leaves its field, and he leaves it by pressing something else. In that moment the page may move (a line
// is gone, a price is a button again), and the browser gives the press to whatever stands under his finger now.

/** The second tap of a double one, on "אישור", "הבא" or a customer: that is gone, and it would hit what was behind it. */
const SAME_SPOT = 48;
/** A finger that moved more than this did not press. */
const STILL = 14;
let press: { x: number; y: number; on: HTMLElement | null; drop: boolean } | null = null;
const stop = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); };
const far = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
function onDown(e: PointerEvent): void {
  if (!e.isTrusted) return;
  const since = performance.now() - closedAt.t, drop = since >= 0 && since < TWICE_MS && far(closedAt, e) < SAME_SPOT;
  press = { x: e.clientX, y: e.clientY, on: !drop && inField() ? (e.target as Element).closest<HTMLElement>("button, a") : null, drop };
  if (drop) { stop(e); return; }
  lastPress.x = e.clientX; lastPress.y = e.clientY;
}
/** Without it the cursor would go there. */
const onMouse = (e: MouseEvent) => { if (press?.drop && e.isTrusted) stop(e); };
function onClick(e: MouseEvent): void {
  const p = press;
  if (!p || !e.isTrusted || !e.detail) return; // of the page itself, or of the keys
  press = null;
  if (p.drop) { stop(e); return; }
  if (!p.on?.isConnected || p.on.contains(e.target as Node) || far(p, { x: e.clientX, y: e.clientY }) > STILL) return;
  stop(e);
  p.on.click();
}

export default function NumberPad() {
  const [touch] = useState(() => window.matchMedia("(pointer: coarse)").matches);
  const [field, setField] = useState<HTMLInputElement | null>(null);
  const pad = useRef<HTMLDivElement>(null);
  useEffect(() => {
    look();
    // Also with a real keyboard: a page that is left, or that the tablet throws away behind another app, keeps the number.
    const leave = () => { if (document.visibilityState === "hidden") inField()?.blur(); }, gone = () => inField()?.blur();
    const all: [EventTarget, string, (e: never) => void][] = [
      [window, "popstate", onBack], [window, MOVED, look], [window, "pagehide", gone], [document, "visibilitychange", leave],
      [window, "pointerdown", onDown], [window, "mousedown", onMouse], [window, "click", onClick],
    ];
    // Before everybody else: "back" may take the field off the page.
    for (const [who, what, f] of all) who.addEventListener(what, f as EventListener, true);
    return () => { for (const [who, what, f] of all) who.removeEventListener(what, f as EventListener, true); };
  }, []);
  useEffect(() => {
    if (!touch) return;
    const gone = padIsHere();
    const on = (e: FocusEvent) => { const f = padded(e.target); if (f) takeStep(); setField(f); }, off = (e: FocusEvent) => { if (!padded(e.relatedTarget)) setField(null); };
    document.addEventListener("focusin", on);
    document.addEventListener("focusout", off);
    return () => { gone(); document.removeEventListener("focusin", on); document.removeEventListener("focusout", off); };
  }, [touch]);
  useLayoutEffect(() => {
    if (!field) return;
    const place = () => {
      const p = pad.current;
      // A field that is taken off the page with the cursor in it tells nobody.
      if (!field.isConnected) { setField(null); return; }
      if (!p) return;
      const bar = document.querySelector("[data-bottom-bar]")?.getBoundingClientRect().top || window.innerHeight;
      const at = padPlace(field.getBoundingClientRect(), field.closest(OWN)?.getBoundingClientRect() ?? null, { w: p.offsetWidth, h: p.offsetHeight }, document.documentElement.clientWidth, Math.min(bar, window.innerHeight));
      p.style.transform = `translate(${at.x}px, ${at.y}px)`;
    };
    place();
    let frame = 0;
    const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(place); };
    window.addEventListener("scroll", later, { passive: true, capture: true });
    window.addEventListener("resize", later);
    // The card around the field may have grown with it.
    const seen = new ResizeObserver(later);
    seen.observe(field.closest(OWN) ?? field);
    return () => { cancelAnimationFrame(frame); seen.disconnect(); window.removeEventListener("scroll", later, { capture: true }); window.removeEventListener("resize", later); };
  }, [field]);
  if (!field) return null;
  // Not from a price: its quantity is still to come. Not from the cart: there nobody looks for a product.
  const search = field.dataset.pad === "00" && field.closest("[data-pid]") ? document.getElementById(SEARCH_ID) : null;
  const done = (e: ReactMouseEvent) => { closedUnder({ x: e.clientX, y: e.clientY }); field.blur(); };
  const key = (k: string, label?: string) => <button key={k} type="button" tabIndex={-1} aria-label={label} onClick={() => write(field, k)} className={css.key} data-soft={label ? "" : undefined}>{k}</button>;
  return createPortal(
    // The cursor stays in the field: a press in here must not take it away.
    <div ref={pad} role="group" aria-label="לוח מספרים" dir="ltr" onMouseDown={(e) => e.preventDefault()} onClick={(e) => e.stopPropagation()} className={css.pad}>
      {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((k) => key(k))}
      {field.dataset.pad === "." ? key(".") : key("00")}{key("0")}{key("⌫", "מחיקה")}
      <div className={css.end}>
        {search && <button type="button" tabIndex={-1} aria-label="הבא, חיפוש מוצר נוסף" onClick={(e) => { done(e); search.focus({ preventScroll: true }); }} className={css.next}><span aria-hidden="true">🔍</span> הבא</button>}
        <button type="button" tabIndex={-1} onClick={done} className={css.ok}>אישור ✓</button>
      </div>
    </div>, document.body);
}
