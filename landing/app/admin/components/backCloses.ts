import { useEffect, useRef } from "react";

/** How many windows lie over the screen, by the step of the history that he is on. */
const stepNow = (): number => Number((window.history.state as { ktStep?: unknown } | null)?.ktStep) || 0;
/** A window lies over the screen. What it leads to takes the place of its step: "back" leads to the screen, and not to the window. */
export const onWindowStep = (): boolean => stepNow() > 0;
/** The step of one that has just been closed in another way. What opens in the same moment (the question about the next product) takes it. */
let free = 0;
/** Such a step is on its way back. What opens now waits for that with its own: the browser would take that one instead. */
let leaving = false;

/**
 * The back button of the phone closes the window that lies over the screen, and does not leave the screen under it. The window
 * gets a step of its own in the history. Closed in another way, that step goes too.
 */
export function useBackCloses(close: () => void): void {
  const now = useRef(close);
  useEffect(() => { now.current = close; });
  useEffect(() => {
    let step = 0; // none yet
    const take = () => {
      step = stepNow();
      if (free && free === step) { free = 0; return; }
      // On the way back the browser would put the page where it stood when this opened, and he may have moved it since.
      window.history.scrollRestoration = "manual";
      window.history.pushState({ ...window.history.state, ktStep: ++step }, "");
    };
    const onPop = () => { if (!step) take(); else if (stepNow() < step) now.current(); };
    window.addEventListener("popstate", onPop);
    if (!leaving) take();
    return () => {
      window.removeEventListener("popstate", onPop);
      if (step && stepNow() === step) free = step;
      setTimeout(() => {
        if (!step || free !== step) return calm();
        free = 0;
        if (stepNow() !== step) return calm(); // he is on another page by now
        leaving = true;
        window.addEventListener("popstate", () => { leaving = false; calm(); }, { once: true });
        window.history.back();
      });
    };
  }, []);
}
/** The place of the page is the browser's again, after the frame in which it would have moved it. */
const calm = () => { requestAnimationFrame(() => { if (!stepNow()) window.history.scrollRestoration = "auto"; }); };
