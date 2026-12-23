import { useCallback, useLayoutEffect, useRef, type MouseEvent } from "react";

const GUARD_MS = 400;

/**
 * A tap that was aimed at something else. When a line leaves the list or the page
 * jumps, another button slides under the finger, and the second half of a double
 * tap presses it: another product is removed, another line is marked. So a tap
 * made up to 400 ms after the screen moved does nothing.
 *
 * `layout`: any text that changes whenever the buttons change their places.
 * Null = there are none yet: what appears on an empty screen moves nothing.
 */
export function useTapGuard(layout: string | null): { onClickCapture: (e: MouseEvent) => void; moved: () => void } {
  const until = useRef(0);
  const last = useRef(layout);
  const moved = useCallback(() => { until.current = performance.now() + GUARD_MS; }, []);
  useLayoutEffect(() => {
    if (last.current === layout) return;
    const first = last.current === null;
    last.current = layout;
    if (first) return;
    moved();
    // Counted again from the moment it is drawn: a slow phone would use up the time before.
    requestAnimationFrame(() => requestAnimationFrame(moved));
  }, [layout, moved]);
  const onClickCapture = useCallback((e: MouseEvent) => {
    // detail 0 = the keyboard or a screen reader: those do not aim.
    if (e.detail > 0 && e.timeStamp < until.current) { e.preventDefault(); e.stopPropagation(); }
  }, []);
  return { onClickCapture, moved };
}
