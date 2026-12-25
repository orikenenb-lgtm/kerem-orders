import { useEffect, useRef } from "react";

const stepNow = (): number => { const n = (window.history.state as { ktStep?: unknown } | null)?.ktStep; return typeof n === "number" ? n : 0; };
/** A window lies over the screen: the place it leads to takes the place of its step (page.tsx, navigate). */
export const onWindowStep = (): boolean => stepNow() > 0;

/**
 * The back button of the phone closes the window that lies on top, and does not leave the screen under it. The window gets a step of its
 * own in the history. Closed in another way, that step goes too.
 */
export function useBackCloses(close: () => void): void {
  const now = useRef(close);
  useEffect(() => { now.current = close; });
  useEffect(() => {
    const step = stepNow() + 1, { scrollRestoration } = window.history;
    // Going back must not take the list to where it stood when the window opened: the screen may just be on its way to a line.
    window.history.scrollRestoration = "manual";
    window.history.pushState({ ...window.history.state, ktStep: step }, "");
    window.history.scrollRestoration = "manual";
    const onPop = () => { if (stepNow() < step) now.current(); };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      const calm = () => { window.history.scrollRestoration = scrollRestoration; };
      if (stepNow() !== step) { calm(); return; }
      window.addEventListener("popstate", calm, { once: true });
      window.history.back();
    };
  }, []);
}
