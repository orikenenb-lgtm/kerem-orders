"use client";

import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";

/** [frame, big, press]. A press on the photo of one product makes it twice as big (the styles say how), to be moved around
 *  in its frame, and the next press makes it small again. The phone's own pinch keeps working: nothing is hijacked. */
export function useBigPhoto(): [RefObject<HTMLDivElement | null>, boolean, () => void] {
  const frame = useRef<HTMLDivElement>(null);
  const [big, setBig] = useState(false);
  useLayoutEffect(() => {
    const f = frame.current;
    if (!big || !f) return;
    // From the middle, where the toy is.
    const [all, seen] = [f.children[0], f].map((e) => e.getBoundingClientRect());
    f.scrollBy({ left: all.left + all.width / 2 - seen.left - seen.width / 2, top: (all.height - seen.height) / 2, behavior: "instant" });
  }, [big]);
  return [frame, big, useCallback(() => setBig((b) => !b), [])];
}
