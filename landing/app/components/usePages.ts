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

/** He is on his way back to a page (the phone's back button), until he touches it. */
let back = false;
if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => { back = true; });
  for (const e of ["pointerdown", "keydown", "click"]) window.addEventListener(e, () => { back = false; }, true);
}
export const cameBack = () => back;
/** The cards of every list as he left it, as long as this page load lives: one height for each. The browser puts him
 *  back where he was, but only if the page is as long as it was then, and a card that he passed too fast still has the
 *  height that was guessed for it (.far in PublicCatalog.module.css). They are drawn in one go, so there is an end to
 *  it; all of today's 683 products take a slow phone 0.7 s, and half of them hardly less. */
const left = new Map<string, number[]>();
const MOST = 20 * PAGE;
const listOf = (question: string) => `${window.location.pathname} ${question}`;
/** Without padding and border, as `contain-intrinsic-block-size` counts. */
function heightsOf(grid: Element): number[] {
  const cards = [...grid.children].slice(0, MOST);
  if (!cards.length) return [];
  const s = getComputedStyle(cards[0]);
  const edge = [s.paddingTop, s.paddingBottom, s.borderTopWidth, s.borderBottomWidth].reduce((n, x) => n + parseFloat(x), 0);
  return cards.map((c) => c.getBoundingClientRect().height - edge);
}

/** After the frame that is being made now is on the screen. */
const afterPaint = (run: () => void) => { requestAnimationFrame(() => { setTimeout(run, 0); }); };

/** `question`: category, price, sort and text as one string. `total`: products in
 *  the answer. `start`: cards to begin with, for a list that was there before.
 *  Put `end` on an empty element right under the grid. */
export function usePages(question: string, total: number, density: GridDensity, start = 0): { count: number; end: RefObject<HTMLDivElement | null> } {
  // The HTML of the build has a whole page, and so has the first drawing over it:
  // nobody knows the width of the screen before that.
  const narrow = useIsNarrow();
  const first = () => (back && left.get(listOf(question))?.length) || (narrow ? oneScreen(density) : PAGE);
  const [pages, setPages] = useState(() => ({ question, count: start || first() }));
  // In this very render, so that no frame shows a new answer with an old length.
  if (pages.question !== question) setPages({ question, count: first() });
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
  const list = useRef("");
  useLayoutEffect(() => {
    list.current = listOf(question);
    // He is back: the guess for every card is its height of then, before the browser looks for his place.
    const cards = end.current?.previousElementSibling?.children;
    if (back && cards) left.get(list.current)?.forEach((h, i) => { if (h > 0) (cards[i] as HTMLElement | undefined)?.style.setProperty("contain-intrinsic-block-size", `auto ${h}px`); });
  }, [question]);
  useLayoutEffect(() => {
    const grid = end.current?.previousElementSibling;
    if (!grid) return;
    // He leaves: the cards are still there at this moment, but the address may be the new one already.
    return () => {
      const now = heightsOf(grid);
      if (now[0] > 0 || !left.has(list.current)) left.set(list.current, now); // the list behind an open product has no heights
    };
  }, []);
  return { count, end };
}

/** Brings the chosen category into sight inside its row, which is much longer than a phone is wide. Only the row
 *  moves, never the page. `chosen`: its name, or "all", the first one. `n`: how many there are. */
export function useChosenInSight(chosen: string, n: number): RefObject<HTMLDivElement | null> {
  const row = useRef<HTMLDivElement>(null);
  const before = useRef("all");
  useLayoutEffect(() => {
    if (chosen === "all" && before.current === "all") return; // it is where the row begins: nothing to measure
    before.current = chosen;
    const chip = row.current?.querySelector('[aria-pressed="true"]');
    if (!chip || !row.current) return;
    const [c, r] = [chip, row.current].map((e) => e.getBoundingClientRect());
    if (c.left < r.left || c.right > r.right) row.current.scrollBy({ left: c.left + c.width / 2 - r.left - r.width / 2, behavior: "instant" });
  }, [chosen, n]);
  return row;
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
    const { bottom, height } = bar.current.getBoundingClientRect();
    // Where the bar ends when it sticks: an answer of three products makes the page so short that the bar itself is
    // pushed out at the top, and he would look at the footer.
    const stuck = (parseFloat(getComputedStyle(bar.current).top) || 0) + height;
    const hidden = results.current.getBoundingClientRect().top - Math.max(bottom, stuck);
    if (hidden < 0) window.scrollBy({ top: hidden, behavior: "instant" });
  }, [question, bar, results]);
}

/** "קטלוג" in the menu or at the foot, pressed on the very page that it leads to. Next only goes up and takes the category
 *  out of the address, and the list stayed in the category. `all` brings every product again, from the top. */
export function useLinkToHere(all: () => void): void {
  const now = useRef(all);
  useEffect(() => { now.current = all; });
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element).closest?.("a");
      // With one of these keys it opens somewhere else.
      if (a && a.pathname === window.location.pathname && a.host === window.location.host && !a.search && !a.hash && !(e.ctrlKey || e.metaKey || e.shiftKey)) {
        window.scrollTo({ top: 0, behavior: "instant" }); // before the new list: it would come from as deep as he is
        now.current();
      }
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);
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
