"use client";

// "נגמר": one product goes to "ניגמרים" in Rivhit and off the site, and back. Everything about it is in here: the question,
// the way to Rivhit, what came of it and the button that helps. It fits into any screen of a manager:
//
//   <FinishedButton product={{ id, name }} onMoved={(back) => …} />
//
// Whoever is not a manager sees nothing. The question lies over the page beside the button that was pressed, so nothing
// in a list moves when it opens, and no line cuts it off. Several products can be pressed one after the other.

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useAuth } from "../../../lib/auth";
import { aloud, askHe, type Question, type Say } from "../../../lib/finished";
import { tokens } from "../../../lib/ui";
import { useBackCloses } from "./backCloses";
import { anew, drop, goOn, hold, move, stepOf, subscribe, whenUnseen, type Product } from "./finishedMoves";

const RED = "#C0143C", GREEN = "#1A7A4D";
const TONE: Record<Say["tone"], string> = { ok: GREEN, warn: "#B45309", bad: RED };
const nothing = () => undefined;

type Props = {
  product: Product;
  /** It is in "ניגמרים" already: the button brings it back. */
  finished?: boolean;
  /** Where it came from, if that is known here: the question names it. */
  category?: string | null;
  /** Brought back, it stays off the site: the question says so. */
  hidden?: boolean;
  /** It was moved, in Rivhit and on the site. */
  onMoved?: (back: boolean) => void;
};

/** One button for one product. A card that shows the next one gets a new button: an open question would be about that one, and "yes" would move it. */
export default function FinishedButton(props: Props) {
  return <Finished key={props.product.id} {...props} />;
}

function Finished({ product, finished = false, category = null, hidden = false, onMoved }: Props) {
  const { isManager } = useAuth();
  const { id, name } = product;
  const step = useSyncExternalStore(subscribe, () => stepOf(id), nothing);
  const [asked, setAsked] = useState<{ q: Question; by: HTMLElement; at: Place } | null>(null);
  const box = useRef<HTMLSpanElement | null>(null);

  useEffect(() => hold(id), [id]);
  const known = useRef(step); // what was over before this button came is no news
  const news = useEffectEvent((back: boolean) => onMoved?.(back));
  useEffect(() => {
    if (step === known.current) return;
    known.current = step;
    if (step?.moved) news(step.back);
  }, [step]);

  if (!isManager) return null;

  const busy = step?.at === "busy";
  const back = step?.at === "done" ? !step.back : finished; // after "נגמר" comes "להחזיר", and the other way round
  const ask = (q: Question) => (e: React.MouseEvent<HTMLElement>) => setAsked({ q, by: e.currentTarget, at: { clientX: e.clientX, clientY: e.clientY } });
  const answer = (yes: boolean) => {
    const q = asked?.q;
    setAsked(null);
    box.current?.focus({ preventScroll: true }); // the button he pressed may be gone
    if (!yes || !q) return;
    if (q === "move" || q === "back") void move(product, q === "back");
    else void drop(product);
  };
  const open = step?.request && step.request.status !== "failed" ? step.request.status : null;
  const giveUp = open === "pending" ? "ביטול" : "סגירה";
  const words = asked && (step?.at === "done" ? askHe(asked.q, step.category) : askHe(asked.q, category, hidden));
  const say = step?.say;

  return (
    // Its taps are its own, also those on the question: a line that opens at a tap does not hear them.
    <span ref={box} tabIndex={-1} onClick={(e) => e.stopPropagation()} style={step?.at === "stop" ? { ...wrap, ...wide } : wrap}>
      {say && (
        <span role={say.tone === "bad" ? "alert" : "status"} data-autoupdate={busy ? "wait" : undefined}
          style={{ ...line, flexBasis: step?.at === "stop" ? 200 : 150, color: busy ? tokens.body : TONE[say.tone] }}>
          {busy && <span aria-hidden="true" className="kt-spinner" style={{ marginInlineEnd: "0.4rem" }} />}{say.text}
        </span>
      )}
      {!busy && (
        <span style={buttons}>
          {step?.at === "stop" ? (
            <>
              {say?.help === "hide" || say?.help === "count" ? <Link href={say.help === "hide" ? "/admin/hidden" : "/admin/inventory"} style={{ ...btn, ...helps }}>{say.label}</Link>
                : say?.help ? <button type="button" onClick={() => (say.help === "go" ? goOn(product) : void (say.help === "anew" ? anew(product) : move(product, step.back)))} aria-label={`${say.label}: ${name}`} style={{ ...btn, ...helps }}>{say.label}</button> : null}
              {open !== "in_progress" && (
                <button type="button" onClick={open ? ask(open === "pending" ? "drop" : "drop-unknown") : () => void drop(product)} aria-label={`${giveUp}: ${name}`} style={{ ...btn, ...quiet }}>{giveUp}</button>
              )}
            </>
          ) : (
            <>
              {say?.help === "hide" && <Link href="/admin/hidden" style={{ ...btn, ...helps }}>{say.label}</Link>}
              <button type="button" onClick={ask(back ? "back" : "move")} aria-haspopup="dialog" aria-expanded={!!asked} aria-label={`${back ? "להחזיר" : "נגמר"}: ${name}`}
                style={{ ...btn, ...(back ? bringBack : takeOff) }}>{back ? "להחזיר" : "נגמר"}</button>
            </>
          )}
        </span>
      )}
      {asked && words && createPortal(<Ask by={asked.by} at={asked.at} name={name} words={words} color={asked.q === "back" ? GREEN : RED} answer={answer} />, asked.by.closest(".kt-scope-classic") ?? document.body)}
    </span>
  );
}

const GUARD_MS = 400;
type Place = { clientX: number; clientY: number };
/** The second half of a double tap comes down where the first one did. Whoever taps somewhere else means it, however quick he is. */
const samePlace = (a: Place, b: Place): boolean => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) < 24;
/** It lands on what was under the question: on the button of the next product, whose question would then stand where this one stood. */
function onlyOneTap(at: Place) {
  const until = performance.now() + GUARD_MS;
  const stop = (e: MouseEvent) => { if (e.detail > 0 && e.timeStamp < until && samePlace(e, at)) { e.preventDefault(); e.stopPropagation(); } };
  window.addEventListener("click", stop, true);
  setTimeout(() => window.removeEventListener("click", stop, true), GUARD_MS + 100);
}

const EDGE = 12;
/** Beside its button and over everything else, but outside of every list: some lists cut off what sticks out of a line. */
function Ask({ by, at, name, words, color, answer }: {
  by: HTMLElement; at: Place; name: string; words: ReturnType<typeof askHe>; color: string; answer: (yes: boolean) => void;
}) {
  const card = useRef<HTMLDivElement | null>(null);
  const openedAt = useRef(0);
  const away = useEffectEvent(() => answer(false));
  useBackCloses(() => answer(false));

  useLayoutEffect(() => {
    const c = card.current;
    if (!c) return;
    const place = () => {
      const { clientWidth, clientHeight } = document.documentElement;
      Object.assign(c.style, { left: "0px", top: "0px", width: `${Math.min(340, clientWidth - 2 * EDGE)}px` });
      const me = c.getBoundingClientRect(), b = by.getBoundingClientRect();
      // From the edge of the button that is nearer to the edge of the screen, towards the middle.
      const from = b.left + b.right < clientWidth ? b.left : b.right - me.width;
      const left = Math.max(EDGE, Math.min(from, clientWidth - EDGE - me.width));
      // Under the button; above it when there is no room below, but never behind the header of the page.
      const under = b.bottom + 6, over = b.top - 6 - me.height;
      const top = under + me.height > clientHeight - EDGE && over > 100 ? over : under;
      Object.assign(c.style, { left: `${left - me.left}px`, top: `${top - me.top}px` });
    };
    place();
    openedAt.current = performance.now();
    // The card itself takes the focus and none of its buttons, so the Enter of a scanner answers nothing.
    c.focus({ preventScroll: true });
    c.scrollIntoView({ block: "nearest" });
    const outside = (e: MouseEvent) => {
      const { target } = e;
      if (!(target instanceof Element) || c.contains(target)) return;
      // The question takes its step out of the history now, and a page that is on its way would be lost by that. So this tap only closes it.
      if (target.closest("a[href]")) { e.preventDefault(); e.stopPropagation(); }
      away();
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") away(); };
    window.addEventListener("resize", place);
    document.addEventListener("click", outside, true);
    document.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("click", outside, true);
      document.removeEventListener("keydown", esc);
    };
  }, [by]);

  const press = (yes: boolean) => (e: React.MouseEvent) => {
    // The second half of the tap that opened it. (The page may have moved the question under the finger.)
    if (e.detail > 0 && performance.now() - openedAt.current < GUARD_MS && samePlace(e, at)) return;
    onlyOneTap(e);
    answer(yes);
  };
  return (
    <div ref={card} role="alertdialog" tabIndex={-1} aria-label={`${words.before}${name}${words.after}`} data-testid="finished-ask" style={{ ...cardStyle, borderColor: color }}>
      <p style={{ margin: 0, overflowWrap: "anywhere", textWrap: "pretty" }}>{words.before}<strong>{name}</strong>{words.after}</p>
      <span style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
        <button type="button" onClick={press(true)} style={{ ...btn, flex: 1, color: "#fff", background: color, borderColor: color }}>{words.yes}</button>
        <button type="button" onClick={press(false)} style={{ ...btn, flex: 1 }}>{words.no}</button>
      </span>
    </div>
  );
}

// He pressed yes and went on to another screen: the answer comes over that one, and looks like Answer.tsx. A bad one stays
// until he has read it, also when the next product went well. Made by hand, because a React root of its own
// (react-dom/client) in here cuts a file that every customer downloads in two.
let told: HTMLElement | undefined;
whenUnseen((name, say) => {
  if (!say) return told?.replaceChildren();
  if (!told) {
    told = document.createElement("div");
    // Between the answers a finger reaches the page behind them.
    told.style.cssText = "position: fixed; inset: auto 0 0; z-index: 120; box-sizing: border-box; max-width: 664px; max-height: 60vh; overflow-y: auto; margin-inline: auto; padding: 12px 12px 16px; display: grid; gap: 8px; pointer-events: none";
    document.body.append(told);
  }
  const ok = say.tone === "ok", box = document.createElement("div"), words = document.createElement("span"), close = document.createElement("button");
  box.setAttribute("role", ok ? "status" : "alert");
  box.style.cssText = `display: flex; align-items: center; gap: 0.4rem; padding-inline-start: 0.9rem; font: 0.9rem/1.4 ${tokens.assistant}; color: ${TONE[say.tone]}; background: #fff; border: 1px solid; border-radius: 12px; box-shadow: 0 2px 10px rgba(20,16,32,0.18); pointer-events: auto`;
  words.textContent = aloud(name, say);
  words.style.cssText = "flex: 1; min-width: 0; overflow-wrap: anywhere; padding: 0.5rem 0";
  close.type = "button";
  close.textContent = "✕";
  close.ariaLabel = "סגירת ההודעה";
  close.style.cssText = `width: 44px; height: 44px; flex-shrink: 0; border: none; background: none; color: ${tokens.body}; font-size: 1rem; cursor: pointer`;
  close.onclick = () => box.remove();
  box.append(words, close);
  told.append(box);
  if (ok) setTimeout(() => box.remove(), Math.max(6_000, words.textContent.length * 80));
  else box.dataset.autoupdate = "wait"; // a new version of the site does not load itself over what he has not read
});

const wrap: CSSProperties = { display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: "0.35rem 0.6rem", minHeight: 44, minWidth: 0, maxWidth: "100%", outline: "none" };
/** What went wrong needs more words: it begins at the beginning of the line, whatever this stands in. */
const wide: CSSProperties = { display: "flex", flex: "1 1 auto" };
/** "✓ עבר…" stands beside its button also on the smallest phone, in a line as high as the button alone. */
const line: CSSProperties = { flexGrow: 1, flexShrink: 1, minWidth: 0, fontFamily: tokens.assistant, fontWeight: 600, fontSize: "0.88rem", lineHeight: 1.3, overflowWrap: "anywhere" };
/** At the end of the line, where the button was. */
const buttons: CSSProperties = { display: "inline-flex", flexWrap: "wrap", gap: "0.4rem", marginInlineStart: "auto" };
const btn: CSSProperties = {
  display: "inline-flex", alignItems: "center", justifyContent: "center", boxSizing: "border-box", minHeight: 44, padding: "0.4rem 1rem", borderRadius: 999, cursor: "pointer", whiteSpace: "nowrap",
  fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.88rem", lineHeight: 1.2, color: tokens.text, background: "#fff", border: `1px solid ${tokens.border}`,
};
const helps: CSSProperties = { borderColor: "currentColor", textDecoration: "none" };
const quiet: CSSProperties = { color: tokens.body, fontWeight: 500 };
const takeOff: CSSProperties = { color: RED, borderColor: "rgba(192,20,60,0.35)", background: "rgba(192,20,60,0.05)" };
const bringBack: CSSProperties = { color: GREEN, borderColor: "rgba(26,122,77,0.45)" };
const cardStyle: CSSProperties = {
  position: "absolute", zIndex: 130, boxSizing: "border-box", display: "grid", gap: "0.7rem", padding: "0.85rem", outline: "none",
  fontFamily: tokens.assistant, fontSize: "1rem", lineHeight: 1.45, textAlign: "start", color: tokens.text, background: "#fff",
  border: "1.5px solid", borderRadius: 16, boxShadow: "0 10px 34px rgba(20,16,32,0.24)",
};
