"use client";

// A small number pad of our own beside the product, in the place of the device's keyboard (lib/pad.ts). It writes into whichever
// field with data-pad has the cursor, the way a keyboard does: the field does not know the difference, and a real keyboard or a
// scanner still works. With the menu of a manager (ManagerMenu.tsx), so nobody else downloads it.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { padIsHere, padPlace, SEARCH_ID } from "../../lib/pad";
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

export default function NumberPad() {
  const [touch] = useState(() => window.matchMedia("(pointer: coarse)").matches);
  const [field, setField] = useState<HTMLInputElement | null>(null);
  const pad = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!touch) return;
    const gone = padIsHere();
    const on = (e: FocusEvent) => setField(padded(e.target)), off = (e: FocusEvent) => { if (!padded(e.relatedTarget)) setField(null); };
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
  const key = (k: string, label?: string) => <button key={k} type="button" tabIndex={-1} aria-label={label} onClick={() => write(field, k)} className={css.key} data-soft={label ? "" : undefined}>{k}</button>;
  return createPortal(
    // The cursor stays in the field: a press in here must not take it away.
    <div ref={pad} role="group" aria-label="לוח מספרים" dir="ltr" onMouseDown={(e) => e.preventDefault()} onClick={(e) => e.stopPropagation()} className={css.pad}>
      {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((k) => key(k))}
      {field.dataset.pad === "." ? key(".") : key("00")}{key("0")}{key("⌫", "מחיקה")}
      <div className={css.end}>
        {search && <button type="button" tabIndex={-1} aria-label="הבא, חיפוש מוצר נוסף" onClick={() => { field.blur(); search.focus({ preventScroll: true }); }} className={css.next}><span aria-hidden="true">🔍</span> הבא</button>}
        <button type="button" tabIndex={-1} onClick={() => field.blur()} className={css.ok}>אישור ✓</button>
      </div>
    </div>, document.body);
}
