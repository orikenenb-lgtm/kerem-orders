// The browser's own speech recognition, in Hebrew, as Chrome on an Android phone really does it (docs/DECISIONS.md, D-050):
// it stops by itself after every pause, repeats what it said already, and says "no-speech" when nobody speaks. Here that becomes one
// text that only grows, until he presses stop or is silent for two rounds.

import { finished } from "./orderWords";

type Heard = { readonly isFinal: boolean; readonly 0: { readonly transcript: string } };
type Recognition = {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number;
  onresult: ((e: { results: ArrayLike<Heard> }) => void) | null; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
};
/** done: he pressed stop, or was silent. */
export type Ended = "done" | "refused" | "network" | "missing";

const maker = (): (new () => Recognition) | undefined => {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};
export const canListen = (): boolean => !!maker();

/** The parts of one round. Android sends "נדו", "נדו ענבים", "נדו ענבים 60" as three parts: each has the one before it in it. */
export function together(parts: readonly string[]): string {
  let all = "";
  for (const p of parts.map((x) => x.replace(/\s+/g, " ").trim())) {
    if (!p || all === p || all.endsWith(` ${p}`)) continue;
    all = !all || p.startsWith(`${all} `) ? p : `${all} ${p}`;
  }
  return all;
}
/** After a pause: a new line when the one before it is whole. */
export function goOn(before: string, more: string): string {
  if (!before || !more) return before || more;
  return before + (finished(before.slice(before.lastIndexOf("\n") + 1)) && more[0] !== "ו" ? "\n" : " ") + more;
}

/** Rounds in which nothing was said, one after the other, and then it stops. */
const SILENT = 2;
export function listen({ heard, ended }: { heard: (text: string) => void; ended: (why: Ended) => void }): { stop: () => void; drop: () => void } {
  const Maker = maker();
  let before = "", now = "", silent = 0, stopping = false, over = false, rec: Recognition | null = null, last: ReturnType<typeof setTimeout> | undefined;
  const finish = (why: Ended) => { if (over) return; over = true; clearTimeout(last); ended(why); };
  const round = (again: boolean) => {
    if (over) return;
    if (!Maker) { finish("missing"); return; }
    now = "";
    const r = (rec = new Maker());
    let why: Ended | null = null;
    r.lang = "he-IL"; r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
    r.onresult = (e) => {
      if (over || rec !== r) return;
      now = together(Array.from(e.results, (x) => x[0].transcript));
      heard(goOn(before, now));
    };
    r.onerror = ({ error }) => {
      if (error === "not-allowed" || error === "service-not-allowed") why = "refused";
      else if (error === "network") why = "network";
      else if (error === "audio-capture" || error === "language-not-supported") why = "missing";
    };
    r.onend = () => {
      if (over || rec !== r) return;
      before = goOn(before, now);
      silent = now ? 0 : silent + 1;
      if (why || stopping || silent >= SILENT) finish(why ?? "done"); else round(true);
    };
    // Right after the end of a round some phones are not ready yet.
    try { r.start(); } catch { if (again) last = setTimeout(round, 400, false); else finish("missing"); }
  };
  round(true);
  return {
    /** What he said last still comes in. */
    stop: () => { if (over || stopping) return; stopping = true; last = setTimeout(finish, 2000, "done"); try { rec?.stop(); } catch { finish("done"); } },
    /** At once, and nothing comes any more. */
    drop: () => { if (over) return; over = true; clearTimeout(last); try { rec?.abort(); } catch { /* it was not running */ } },
  };
}
