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
 * `opens`: for a window that comes up under the finger and asks something. So long
 * it takes no answer: he has to have seen the question.
 */
export function useTapGuard(layout: string | null, opens = 0): { onClickCapture: (e: MouseEvent) => void; moved: () => void } {
  const until = useRef(0);
  const last = useRef<string | null | undefined>(opens ? undefined : layout);
  const hold = useCallback((ms: number) => { until.current = Math.max(until.current, performance.now() + ms); }, []);
  const moved = useCallback(() => hold(GUARD_MS), [hold]);
  useLayoutEffect(() => {
    const before = last.current;
    if (before === layout) return;
    last.current = layout;
    if (before === null) return;
    const ms = before === undefined ? opens : GUARD_MS;
    hold(ms);
    // Counted again from the moment it is drawn: a slow phone would use up the time before.
    requestAnimationFrame(() => requestAnimationFrame(() => hold(ms)));
  }, [layout, hold, opens]);
  const onClickCapture = useCallback((e: MouseEvent) => {
    // detail 0 = the keyboard or a screen reader: those do not aim.
    if (e.detail > 0 && e.timeStamp < until.current) { e.preventDefault(); e.stopPropagation(); }
  }, []);
  return { onClickCapture, moved };
}
