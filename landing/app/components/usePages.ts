"use client";

// The grids of the catalogue pages: how many cards are drawn, and from where.
//
// All products are on the phone, so nothing here waits for the server. What takes
// time is drawing. A new question therefore starts with what fits the screen, and
// the answer is there in one frame; the rest of the page follows right after it,
// and the next page when the browser has nothing to do, so it is there before he is.

import { startTransition, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { whenIdle } from "../../lib/catalogQuery";
import { useIsNarrow, type GridDensity } from "../../lib/gridDensity";
import { readUrlCategory } from "../../lib/urlCategory";

export const PAGE = 48;
/** Three rows on a phone: more than what fits under the search. */
const oneScreen = (density: GridDensity) => (density === "3" ? 9 : 6);

/** After the frame that is being made now is on the screen. */
const afterPaint = (run: () => void) => { requestAnimationFrame(() => { setTimeout(run, 0); }); };

/** `question`: category, price, sort and text as one string. `total`: products in
 *  the answer. `start`: cards to begin with, for a list that was there before.
 *  Put `end` on an empty element under the grid. */
export function usePages(question: string, total: number, density: GridDensity, start = 0): { count: number; end: RefObject<HTMLDivElement | null> } {
  // The HTML of the build has a whole page, and so has the first drawing over it:
  // nobody knows the width of the screen before that.
  const first = useIsNarrow() ? oneScreen(density) : PAGE;
  const [pages, setPages] = useState({ question, count: start || first });
  // In this very render, so that no frame shows a new answer with an old length.
  if (pages.question !== question) setPages({ question, count: first });
  const { count } = pages;

  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = end.current;
    if (!el || count >= total) return;
    let live = true;
    const more = () => {
      if (!live) return;
      live = false;
      startTransition(() => setPages((p) => (p.question === question ? { question, count: (Math.floor(p.count / PAGE) + 1) * PAGE } : p)));
    };
    if (count < PAGE) afterPaint(more);
    else if (count === PAGE) whenIdle(more);
    // About three phone screens ahead: whoever scrolls fast meets products.
    const near = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) more(); }, { rootMargin: "2000px" });
    near.observe(el);
    return () => { live = false; near.disconnect(); };
  }, [question, count, total]);
  return { count, end };
}

/** Asked from deep inside a list (the search and the categories stay in reach
 *  there), a new question is answered from its first product. "" = no list yet. */
export function useFromTheStart(question: string, bar: RefObject<HTMLElement | null>, results: RefObject<HTMLElement | null>): void {
  const answered = useRef(question);
  useLayoutEffect(() => {
    const first = answered.current === "";
    if (answered.current === question) return;
    answered.current = question;
    if (first || !bar.current || !results.current) return;
    const hidden = results.current.getBoundingClientRect().top - bar.current.getBoundingClientRect().bottom;
    if (hidden < 0) window.scrollBy({ top: hidden, behavior: "instant" });
  }, [question, bar, results]);
}

/** The category of a link (?cat=, the tiles of the home page). In a layout effect:
 *  the address is right by then, also after a <Link>, and nothing is painted yet.
 *  `off`: he comes back to a list that has a category of its own. */
export function useUrlCategory(choose: (category: string) => void, off = false): void {
  useLayoutEffect(() => {
    const asked = off ? null : readUrlCategory();
    if (asked) choose(asked);
    delete document.documentElement.dataset.deep; // DeepLink.tsx
  }, [choose, off]);
}
