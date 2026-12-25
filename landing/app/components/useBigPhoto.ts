"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from "react";

/** Moves the big photo in its frame to the part that belongs to this point of the screen. */
export type ShowPart = (frame: HTMLElement, x: number, y: number) => void;

/** [frame, big, press]. A press on the photo of one product makes it twice as big (the styles say how), to be moved around
 *  in its frame, and the next press makes it small again. The phone's own pinch keeps working: nothing is hijacked.
 *  `show`: where the photo follows the mouse, it begins under the mouse as well. */
export function useBigPhoto(show?: ShowPart): [RefObject<HTMLDivElement | null>, boolean, (e: MouseEvent) => void] {
  const frame = useRef<HTMLDivElement>(null);
  const mouse = useRef<[number, number] | null>(null);
  const opened = useRef(0);
  const [big, setBig] = useState(false);
  useEffect(() => { opened.current = performance.now(); }, []);
  useLayoutEffect(() => {
    const f = frame.current;
    if (!big || !f) return;
    if (show && mouse.current) { show(f, ...mouse.current); return; }
    // From the middle, where the toy is.
    const [all, seen] = [f.children[0], f].map((e) => e.getBoundingClientRect());
    f.scrollBy({ left: all.left + all.width / 2 - seen.left - seen.width / 2, top: (all.height - seen.height) / 2, behavior: "instant" });
  }, [big, show]);
  useEffect(() => {
    if (!big) return;
    // At the edge of the photo the finger is not the browser's "back". Only the page can say that: on the frame it did not hold.
    const { style } = document.documentElement;
    style.overscrollBehaviorX = "none";
    return () => { style.overscrollBehaviorX = ""; };
  }, [big]);
  const press = useCallback((e: MouseEvent) => {
    // The second of two quick taps on a card of the list: the product has opened under his finger, and he did not mean its photo.
    if (performance.now() - opened.current < 400) return;
    mouse.current = (e.nativeEvent as PointerEvent).pointerType === "mouse" ? [e.clientX, e.clientY] : null;
    setBig((b) => !b);
  }, []);
  return [frame, big, press];
}
