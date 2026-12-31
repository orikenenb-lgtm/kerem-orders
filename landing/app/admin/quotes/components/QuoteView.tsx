"use client";

// One quote: see it and pick it, by tapping or by scanning.
//
// The marks live in a PickStore (lib/quotes.ts), outside React: every scan is
// counted at once from the latest value, written to localStorage and sent in
// the background, so neither a fast scanner nor a slow network loses a mark.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { useAuth } from "../../../../lib/auth";
import { ils, tokens } from "../../../../lib/ui";
import { featureFlags } from "../../../../lib/featureFlags";
import { formatWhen } from "../../../../lib/inventory";
import {
  countHe, formatQty, formatQuoteDate, normText, NOTE_LINE, openPairText, PICK_LABEL, PICK_STATUSES, quoteErrorText, UNMARKED,
  type Correction, type CorrectionGet, type LineView, type MarkState, type PickStatus, type PickStore, type QuoteError, type QuoteEvent, type QuoteLine, type ScanOutcome,
} from "../../../../lib/quotes";
import WedgeInput, { QTY_MISSED, SCAN_MISSED, type WedgeHandle } from "../../inventory/components/WedgeInput";
import { fetchCorrection, getPickStore, keepScanWhole, scansWhole, setPickStatus, type QuoteViewProps } from "./api";
import { useBackCloses } from "../../components/backCloses";
import Camera from "../../components/Camera";
import type FinishedButton from "../../components/FinishedButton";
import DiffTable, { CommentsDiff } from "./DiffTable";
import FinishSheet from "./FinishSheet";
import { OthersMarks, UnsentDrafts } from "./ListView";
import { useNoteScan } from "./noteScan";
import PickLine, { lineDomId, type AskTyped, type LineActions } from "./PickLine";
import { approvedBy, CorrectionPill, DroppedMarks, ErrorBox, FailedMarks, feedback, Notice, PickPill, Pill, TwiceMarks } from "./StatusBits";
import { bigBtn, card, choiceBtn, field, h2, muted, row, smallBtn, stack, TONE, toneBox } from "./styles";
import { useTapGuard } from "./tapGuard";

const ffFast = featureFlags.ff_staff_fast;
const POLL_MS = 20_000;
/** The list sync sees a change only by the total and the comments. Someone who
 *  stands in front of one quote for long gets Rivhit's own copy again. */
const LIVE_AGAIN_MS = 5 * 60_000;
const showOnPage = (id: string) => document.getElementById(id)?.scrollIntoView({ block: "center" });
type ScanMsg = { tone: "ok" | "warn" | "bad"; text: string; no: number };
/** A scanner that read the same box twice, or a trigger that was pulled twice. For a second box he has to turn round first. */
const SAME_BOX_MS = 2_000;
/** What stands on the screen stays there when something above it goes. Safari learned it late. */
const anchors = () => window.CSS.supports("overflow-anchor", "auto");

/** `content-visibility` lets a phone skip the lines that are off the screen.
 *  On a phone the site header goes away with the page and the scan bar takes its
 *  place: both of them would leave room for hardly one line. And no room is kept
 *  for the header above what has the focus (globals.css), or every key typed into
 *  the bar would move the list. A window under 480 px (a phone on its side) has no fixed bar: only the answer to a scan stays before his eyes. */
const CSS = `
.kt-q-line{content-visibility:auto;contain-intrinsic-size:auto 176px}
.kt-q-slim{contain-intrinsic-size:auto 62px}
.kt-q-scan #inv-scan-help{display:none}
.kt-q-scan label{font-size:.8rem!important}
.kt-q-sticky{position:sticky;top:var(--kt-header-h,96px);z-index:20}
@media (max-width:759px) and (min-height:481px){html.kt-premium{scroll-padding-top:0}header{position:relative!important}.kt-q-sticky{top:0}.kt-q-sticky[data-over]{z-index:60}.kt-q-sticky[data-over]::before{content:"";position:absolute;inset:-1px -1rem 0;z-index:-1;background:#fff}}
@media (max-height:480px){.kt-q-sticky{position:static}.kt-q-msg{position:fixed;inset-inline:12px;bottom:12px;z-index:60;box-shadow:0 6px 16px rgba(26,23,48,.3)}}
`;


export default function QuoteView({ number, from, old, access, user, navigate }: QuoteViewProps) {
  const store = useMemo(() => getPickStore(user, number), [user, number]);
  const s = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const { isManager } = useAuth();
  const data = s.data;
  const quote = data?.quote ?? null;
  const [err, setErr] = useState<QuoteError | null>(null);
  const [live, setLive] = useState<"loading" | "ok" | "failed">("loading");
  const [liveErr, setLiveErr] = useState<QuoteError | null>(null);
  const [correctable, setCorrectable] = useState<{ ok: boolean; reason: string | null } | null>(null);
  const [camera, setCamera] = useState(false);
  const [scanMsg, setScanMsg] = useState<ScanMsg | null>(null);
  /** The lines as they stand in the quote. Otherwise what is left comes first, and what was dealt with goes down by itself. */
  const [asWritten, setAsWritten] = useState(false);
  /**
   * The lines that went down to what was dealt with. A line never goes while it, or the place where it goes, can be seen:
   * something would slide under a finger that marks one after the other. It goes when both are off the screen, and with
   * the next scan, which moves the screen anyway. Null = the lines are not here yet.
   */
  const [down, setDown] = useState<ReadonlySet<number> | null>(null);
  const [tidied, setTidied] = useState(0);
  const below = useRef<HTMLDivElement | null>(null);
  const tidy = useCallback((except?: number) => {
    setDown(new Set([...store.getSnapshot().settled].filter((n) => n !== except)));
    setTidied((n) => n + 1);
  }, [store]);
  const [whole, setWhole] = useState(scansWhole);
  const wedge = useRef<WedgeHandle | null>(null);
  const bar = useRef<HTMLDivElement | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { store.setCanPick(access.pick); }, [store, access.pick]);
  useEffect(() => { store.setWhole(whole); }, [store, whole]);

  // The saved copy opens at once; Rivhit's own copy follows.
  const liveAt = useRef(0);
  const loadLive = useCallback(async () => {
    liveAt.current = Date.now();
    const r = await store.refreshLive();
    if (!alive.current) return;
    if (!r.ok) { setLive("failed"); setLiveErr(r.err); return; }
    // Rivhit is silent and this is our copy: all goes on with it, and the screen says that it is a copy.
    setLive(r.data.stale ? "failed" : "ok");
    setLiveErr(r.data.stale ? { code: "QUOTE_RIVHIT_ERROR", value: null, message: "", retryable: true } : null);
    setErr(null);
    setCorrectable(r.data.correctable ?? null);
  }, [store]);
  useEffect(() => {
    let on = true;
    void (ffFast ? store.look() : store.refresh()).then((r) => { if (on && !r.ok) setErr(r.err); });
    // After it, so the copy that opens the screen is the first request.
    const t = setTimeout(() => void loadLive(), 0);
    return () => { on = false; clearTimeout(t); };
  }, [store, loadLive]);
  const { stale } = s;
  useEffect(() => {
    const again = () => {
      if (document.visibilityState !== "visible") return;
      // The new lines did not come yet, or the copy is old: ask Rivhit. That answer holds the marks too.
      if (stale || Date.now() - liveAt.current > LIVE_AGAIN_MS) { void loadLive(); return; }
      void store.refresh();
      store.kick();
    };
    const t = setInterval(again, POLL_MS);
    window.addEventListener("focus", again);
    return () => { clearInterval(t); window.removeEventListener("focus", again); };
  }, [store, stale, loadLive]);
  // The quote changed in Rivhit while it is on the screen: get the new lines at once. The scan field is hidden until then, perhaps with half a code in it.
  useEffect(() => { if (stale) { wedge.current?.clear(); void Promise.resolve().then(loadLive); } }, [stale, loadLive]);

  // Above the header only once it touches it, so the open site menu stays on top.
  useEffect(() => {
    const onScroll = () => {
      const el = bar.current;
      const h = parseFloat(document.documentElement.style.getPropertyValue("--kt-header-h")) || 96;
      if (el) el.toggleAttribute("data-over", el.getBoundingClientRect().top < h);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // A replaced quote is finished: go on with the new one.
  const replacedBy = quote?.replaced_by ?? null;
  useEffect(() => { if (!old && replacedBy && replacedBy !== number && replacedBy !== from) navigate({ q: replacedBy, from: number }); }, [old, replacedBy, number, from, navigate]);

  const isAway = (l: QuoteLine) => (!down || down.has(l.line)) && s.settled.has(l.line);
  const all = data?.lines ?? [];
  const left = asWritten ? all : all.filter((l) => !isAway(l));
  const away = asWritten ? [] : all.filter(isAway);
  /**
   * An open card down there stays in its group while he works in it, whatever he marks. "+1" at a missing product would take it away from
   * under his finger, and the next taps would mark others.
   */
  const [atHand, setAtHand] = useState<{ line: number | null; group: MarkState | null }>({ line: null, group: null });
  const group = s.active === null || !down?.has(s.active) || !s.settled.has(s.active) ? null : (atHand.line === s.active && atHand.group) || s.views.get(s.active)!.state;
  if (atHand.line !== s.active || atHand.group !== group) setAtHand({ line: s.active, group });
  const awayAs = (state: MarkState) => away.filter((l) => ((l.line === s.active && group) || s.views.get(l.line)!.state) === state);
  const missing = awayAs("missing"), fewer = awayAs("partial"), picked = awayAs("picked");
  // What moves the buttons under the finger. (A row that opens and a panel that becomes full: in `actions`.)
  /** The open line: what is typed there and not saved would be gone without a word. */
  const openLine = useRef<AskTyped | null>(null);
  /** He wants to call the order finished, and something is not in it: that is shown first. */
  const [ask, setAsk] = useState<PickStatus | null>(null);
  /** Which product stands on which line. Rivhit's new lines come between two looks, and another product lies under the finger. */
  const shape = useMemo(() => data?.lines?.map((l) => `${l.line}:${l.item_id}:${l.quantity}`).join() ?? null, [data?.lines]);
  const guard = useTapGuard(shape === null ? null : `${shape}|${asWritten}|${s.choices.length}|${s.conflicts}|${tidied}|${ask}|${camera}`);
  const { moved } = guard;

  const downNow = useRef(down);
  useEffect(() => { downNow.current = down; });
  if (!down && all.length) setDown(new Set(s.settled));
  // Open again, by him or by somebody else: it is one of those that are left, and stays there when it is dealt with. It pushes the others down.
  else if (down && [...down].some((n) => !s.settled.has(n))) { setDown(new Set([...down].filter((n) => s.settled.has(n)))); setTidied(tidied + 1); }
  const resting = down ? all.filter((l) => s.settled.has(l.line) && !down.has(l.line)).map((l) => l.line).join() : "";
  useEffect(() => {
    if (!resting) return;
    if (!anchors()) {
      // Such a browser would let the page jump when a line above it goes. There they go with the next scan, or when he is back at the top.
      const atTop = () => { if (window.scrollY < 4) tidy(store.getSnapshot().active ?? undefined); };
      window.addEventListener("scroll", atTop, { passive: true });
      return () => window.removeEventListener("scroll", atTop);
    }
    const hidden = new Set<Element>(), place = below.current;
    const io = new IntersectionObserver((es) => {
      for (const e of es) if (e.isIntersecting) hidden.delete(e.target); else hidden.add(e.target);
      if (!place || !hidden.has(place)) return;
      const gone = [...hidden].filter((e) => e !== place).map((e) => Number(e.getAttribute("data-line"))).filter((n) => {
        if (store.getSnapshot().active !== n) return true;
        if (openLine.current?.("scan")) return false; // a number is typed there and not saved
        store.setActive(null);
        return true;
      });
      if (!gone.length) return;
      setDown((d) => d && new Set([...d, ...gone]));
      // A quick swipe may have brought him there meanwhile, and that list just got longer.
      requestAnimationFrame(() => { const r = place.getBoundingClientRect(); if (r.top < window.innerHeight && r.bottom > 0) moved(); });
    });
    if (place) io.observe(place);
    for (const n of resting.split(",")) { const el = document.getElementById(lineDomId(Number(n))); if (el) io.observe(el); }
    return () => io.disconnect();
  }, [resting, store, moved, tidy]);

  const trip = useRef(0);
  useEffect(() => {
    const his = () => { trip.current++; }; // his own finger leads now
    window.addEventListener("pointerdown", his, { capture: true, passive: true });
    window.addEventListener("wheel", his, { passive: true });
    return () => { window.removeEventListener("pointerdown", his, { capture: true }); window.removeEventListener("wheel", his); };
  }, []);
  const goTo = useCallback((line: number) => {
    const mine = ++trip.current, until = performance.now() + 2_000;
    let still = 0;
    const move = () => {
      if (mine !== trip.current) return; // the next scan leads somewhere else
      const el = document.getElementById(lineDomId(line));
      const b = bar.current?.getBoundingClientRect();
      if (!el || !b) return;
      const stuck = getComputedStyle(bar.current!).position === "sticky";
      const h = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--kt-header-h")); // 0 where the site header does not stay at the top
      const headerH = stuck && window.innerWidth < 760 ? 0 : Number.isNaN(h) ? 96 : h;
      const by = el.getBoundingClientRect().top - headerH - (stuck ? b.height : 0) - 10, was = window.scrollY;
      window.scrollBy({ top: by, behavior: "instant" });
      const went = Math.abs(window.scrollY - was);
      if (went > 4) moved();
      still = went > 1 ? 0 : still + 1;
      // After a long way the lines get their real height one after the other and push it away again, until it lies under the bar. And the
      // page may still be rolling from his last swipe.
      if (still < 5 && performance.now() < until) requestAnimationFrame(move);
    };
    requestAnimationFrame(move);
  }, [moved]);

  const said = useRef(0);
  const msgNow = useRef(scanMsg);
  useEffect(() => { msgNow.current = scanMsg; });
  const show = useCallback((tone: ScanMsg["tone"], text: string) => setScanMsg({ tone, text, no: ++said.current }), []);
  const justIn = useRef({ line: -1, at: 0 });
  const say = useCallback((o: ScanOutcome) => {
    if (o.kind === "full" && justIn.current.line === o.line.line && performance.now() - justIn.current.at < SAME_BOX_MS) return;
    if (o.kind === "counted" || o.kind === "begun" || o.kind === "full") tidy(o.kind === "full" ? undefined : o.line.line);
    switch (o.kind) {
      case "invalid": feedback("bad"); show("bad", o.error); return;
      case "blocked": feedback("bad"); show("bad", store.getSnapshot().stale ? "ההצעה השתנתה ברווחית וטוענים אותה מחדש. הסריקה לא נספרה. סרקו שוב." : "אי אפשר לסמן בהצעה הזאת עכשיו. הסריקה לא נספרה."); return;
      case "none": feedback("bad"); show("bad", `הפריט לא בהצעה (${o.code})`); return;
      case "full": {
        const who = store.getSnapshot().views.get(o.line.line)?.marked_name;
        feedback("bad");
        show("bad", `${o.line.quantity > 1 ? `כבר לוקטו כל ה־${formatQty(o.line.quantity)}` : "כבר לוקט"}${who && who !== user.name ? ` (${who})` : ""}, לא לשים שוב: ${o.line.description}`);
        goTo(o.line.line);
        return;
      }
      case "differs": feedback("bad"); show("bad", `יש כאן שני סימונים שונים: ${o.line.description}. קודם בוחרים מה נכון.`); goTo(o.line.line); return;
      case "begun": feedback("bad"); show("warn", `כבר לוקטו ${formatQty(o.picked)} מתוך ${formatQty(o.line.quantity)}: ${o.line.description}. נכנסו עוד? כותבים כמה יש עכשיו בסך הכול.`); goTo(o.line.line); return;
      case "choose": feedback("ok"); show("warn", "הפריט נמצא בכמה שורות. בחרו שורה."); return;
      case "counted":
        if (whole) justIn.current = { line: o.line.line, at: performance.now() }; // piece by piece the 25th of 24 is one too many
        if (o.extra > 0) { feedback("bad"); show("bad", `${o.line.description}: השורה מלאה. ${o.extra} סריקות לא נספרו.`); }
        else {
          feedback(o.done ? "done" : "ok");
          // The words about the other line stand first: this message is one line high, and a long name is cut.
          show("ok", `${o.done ? "✓ " : ""}${o.line.quantity > 0 ? `${formatQty(o.picked)} מתוך ${formatQty(o.line.quantity)}` : ""}${o.more ? ` (יש עוד שורה כזאת, ${formatQty(o.more)} יח׳)` : ""}${o.line.quantity > 0 ? " · " : ""}${o.line.description}`);
        }
        goTo(o.line.line);
    }
  }, [goTo, tidy, show, store, user.name, whole]);
  // Also while the camera is open: the scanner was quicker, and the camera goes. Unheard, its Enter would press "close the camera".
  const onScan = useCallback((code: string) => {
    setCamera(false);
    const unsaved = openLine.current?.("scan"), { active } = store.getSnapshot();
    if (unsaved) { feedback("bad"); show("bad", unsaved); if (active !== null) goTo(active); return; }
    say(store.scan(code));
  }, [store, say, show, goTo]);
  const missed = useCallback((text: string) => { setCamera(false); feedback("bad"); show("bad", text); }, [show]);
  const onMissed = useCallback(() => missed(SCAN_MISSED), [missed]);
  /** His finger goes on from the open line. False = something is typed there that cannot be saved: he sees it, and why. */
  const leaveLine = useCallback((): boolean => {
    const unsaved = openLine.current?.("leave"), { active } = store.getSnapshot();
    if (!unsaved) return true;
    feedback("bad");
    show("bad", unsaved);
    if (active !== null) goTo(active);
    return false;
  }, [store, show, goTo]);

  // Somebody else put it in before him, and this phone could not know: he hears it, as if he had scanned it a second time.
  const twice = useRef(0);
  useEffect(() => {
    const n = s.twice.length;
    if (n > twice.current) { feedback("bad"); if (s.active === s.twice[n - 1].line) goTo(s.active); }
    twice.current = n;
  }, [s.twice, s.active, goTo]);

  /** Moved to "finished" from here (products.id). A line that goes down is drawn anew there, and must not forget it. */
  const [retired, setRetired] = useState<ReadonlySet<string>>(new Set());
  const onRetired = useCallback((id: string, back: boolean) => setRetired((was) => { const now = new Set(was); if (back) now.delete(id); else now.add(id); return now; }), []);
  // The button is fetched as soon as there is an order on the screen: at the shelf there may be no network. Until it is there, and for whoever is no manager, a missing product is just missing.
  const [Retire, setRetire] = useState<typeof FinishedButton | null>(null);
  useEffect(() => {
    if (!isManager || !data || Retire) return;
    let on = true;
    void import("../../components/FinishedButton").then((m) => { if (on) setRetire(() => m.default); }, () => { /* with the next missing product */ });
    return () => { on = false; };
  }, [isManager, data, Retire, s.missing]);

  // Stable for the whole life of the screen, so PickLine's memo holds.
  const actions = useMemo<LineActions>(() => {
    const settled = (line: number) => store.getSnapshot().settled.has(line);
    /** The field of a card that opened low on the screen would stand under its edge. */
    const inSight = (line: number) => requestAnimationFrame(() => { const r = document.getElementById(lineDomId(line))?.getBoundingClientRect(); if (r && r.bottom > window.innerHeight) goTo(line); });
    const isDown = (line: number) => !!downNow.current?.has(line) && settled(line);
    const change = (line: number, fn: () => void) => {
      const wasDown = isDown(line);
      fn();
      if (wasDown && !settled(line)) goTo(line); // it went up to those that are left
      // The last scan message was about what was there before this tap. The bar gets lower without it.
      if (msgNow.current && (!anchors() || window.scrollY === 0)) moved();
      setScanMsg(null);
      if (window.matchMedia("(pointer: fine)").matches) wedge.current?.focus();
    };
    return {
      mark: (line, state, qty, note) => {
        if (store.getSnapshot().active === line) openLine.current?.("drop");
        const gone = () => store.valueOf(line).state === "missing", was = gone();
        change(line, () => store.mark(line, state, qty, note));
        if (isManager && gone() !== was) moved(); // the row "will it come back?" comes and goes with it
      },
      add: (line, units) => { change(line, () => store.addUnits(line, units)); if (store.valueOf(line).state === "picked") moved(); }, // full: the row with "+1" goes
      toggle: (line) => {
        if (!leaveLine()) return;
        const opens = store.getSnapshot().active !== line;
        store.setActive(opens ? line : null);
        if (isDown(line)) moved(); // a narrow row opens
        if (opens) inSight(line);
      },
      note: (line, text) => change(line, () => { const v = store.valueOf(line); if (v.state) store.mark(line, v.state, v.picked_qty, text); }),
      resolve: (line, choice) => store.resolve(line, choice),
      scan: onScan,
      scanField: (text) => { openLine.current?.("scan"); say(store.scanFromField(text)); },
      missed: () => missed(QTY_MISSED),
      typed: (ask) => { openLine.current = ask; },
      isStill: (l) => { const now = store.getSnapshot().data?.lines?.find((x) => x.line === l.line); return now?.item_id === l.item_id && now.quantity === l.quantity; },
      retired: onRetired,
    };
  }, [store, onScan, say, missed, leaveLine, goTo, moved, isManager, onRetired]);

  const pickStatus = usePickStatus(store, number, quote?.pick_status ?? "new");

  if (!data || !quote) {
    const e = live === "failed" ? liveErr : null;
    if (e && err) {
      return (
        <ErrorBox text={e.code === "QUOTE_NOT_FOUND" ? `הצעה ${number} לא נמצאה ברווחית.` : quoteErrorText(e)}
          onRetry={() => { setErr(null); setLive("loading"); void store.refresh().then((r) => { if (alive.current && !r.ok) setErr(r.err); }); void loadLive(); }} />
      );
    }
    return <p role="status" style={muted}>טוען את הצעה {number}…</p>;
  }

  const lines = data.lines;
  const mayWork = access.pick && !quote.is_cancelled && !quote.is_reversal && !quote.replaced_by && !quote.made_by;
  const canPick = mayWork && !stale;
  const canCorrect = access.correct && !quote.is_cancelled && !quote.is_reversal && !quote.replaced_by && !quote.made_by;
  const c = data.correction;
  const pair = openPairText(quote);
  const firstConflict = lines?.find((l) => s.views.get(l.line)?.conflict);
  const noteWaits = s.note.conflict ? 1 : 0;
  /** What waits does not go out by itself in a moment: there is no network, or he has to decide. */
  const held = s.stuck || s.conflicts > 0;
  const openEdit = () => { if (leaveLine()) navigate({ q: number, view: "edit", c: c?.status === "draft" ? c.id : null }); };
  const openIn = (views: ReadonlyMap<number, LineView>) => [...views].flatMap(([n, v]) => (v.state === null || v.conflict ? [n] : []));
  const unmarkedIn = (views: ReadonlyMap<number, LineView>) => openIn(views).length;
  const unmarked = unmarkedIn(s.views);
  // A correction that is on its way: a manager knows already what is missing.
  const isShort = (x: { missing: number; partial: number }) => x.missing + x.partial > 0 && (!c || c.status === "draft");
  const short = isShort(s);
  const saveStatus = (next: PickStatus) => {
    const known = openIn(store.getSnapshot().views);
    return pickStatus.set(next, () => {
      if (openIn(store.getSnapshot().views).every((n) => known.includes(n))) return true;
      setAsk(next); // the answers to his last marks brought something that is open: he sees that first
      return false;
    });
  };
  const setStatus = async (next: PickStatus) => { if (await saveStatus(next)) { setAsk(null); setScanMsg(null); } };
  const askStatus = (next: PickStatus) => {
    if (pickStatus.busy || next === quote.pick_status || !leaveLine()) return;
    pickStatus.clear();
    const now = store.getSnapshot(); // with the number that was typed and not saved
    if (next === "new" || next === "picking" || !(pair || unmarkedIn(now.views) > 0 || isShort(now))) { void setStatus(next); return; }
    setAsk(next);
    void store.refresh(); // what somebody else dealt with since the last look is not left
  };
  const working = quote.pick_status === "new" || quote.pick_status === "picking";
  const allMarked = s.total > 0 && s.handled === s.total && !unmarked;
  const finishHere = mayWork && !!lines && working && allMarked;
  const renderLine = (l: QuoteLine) => (
    <PickLine key={l.line} l={l} product={data.products[String(l.item_id)]} view={s.views.get(l.line) ?? UNMARKED} active={s.active === l.line} canPick={canPick} actions={actions} slim={isAway(l)}
      Retire={Retire} moved={retired.has(data.products[String(l.item_id)]?.id ?? "")} />
  );

  return (
    <>
    <div style={stack("0.75rem")} onClickCapture={guard.onClickCapture}>
      <style>{CSS}</style>
      {from && <MovedNotice user={user} from={from} to={number} />}
      {pair && (
        <Notice tone="bad" alert testId="q-pair">
          <span style={row}>
            <strong style={{ flex: "1 1 200px", minWidth: 0 }}>{pair}</strong>
            {quote.made_by?.source_number && <button type="button" onClick={() => navigate({ q: quote.made_by!.source_number, old: true })} style={smallBtn}>להצעה {quote.made_by.source_number}</button>}
            {!quote.made_by && c?.new_number && <button type="button" onClick={() => navigate({ q: c.new_number })} style={smallBtn}>להצעה {c.new_number}</button>}
            {access.approve && <button type="button" onClick={() => navigate({ view: "approvals", c: (quote.made_by ?? quote.open_correction)!.id })} style={smallBtn}>לטיפול</button>}
          </span>
        </Notice>
      )}
      <UnsentDraftHere userId={user.id} number={number} open={c?.status === "draft" && c.created_by === user.id ? c : null} navigate={navigate} />
      <OthersMarks userId={user.id} number={number} />
      <header style={{ ...card, padding: "0.8rem", ...stack("0.4rem") }}>
        <h1 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.3rem", color: tokens.text, margin: 0, overflowWrap: "anywhere" }}>{quote.customer_name || "ללא שם"}</h1>
        <span style={muted}>{quote.is_reversal ? "מסמך ביטול" : "הצעה"} {quote.number} · {formatQuoteDate(quote.doc_date)} {quote.doc_time?.slice(0, 5)} · <strong>{quote.amount === null ? "" : ils(quote.amount)}</strong></span>
        {/* One row: the list of what has to be picked stays as high on the screen as it was. */}
        <div style={{ ...row, justifyContent: "space-between" }}>
          {quote.phone && <a href={`tel:${quote.phone}`} style={{ color: tokens.accent, fontFamily: tokens.assistant, minHeight: 44, display: "inline-flex", alignItems: "center", width: "fit-content" }}><bdi dir="ltr">{quote.phone}</bdi></a>}
          {!!lines?.length && !quote.is_reversal && <Link href={`/admin/print/?quote=${quote.number}`} prefetch={false} data-testid="q-print" style={{ ...smallBtn, display: "inline-flex", alignItems: "center", textDecoration: "none" }}>🖨 הדפסה</Link>}
          {isManager && !!lines?.length && !quote.is_reversal && !quote.is_cancelled && <Link href={`/admin/documents/?new=invoice&from=6-${quote.number}`} prefetch={false} data-testid="q-invoice" style={{ ...smallBtn, display: "inline-flex", alignItems: "center", textDecoration: "none" }}>🧾 חשבונית</Link>}
        </div>
        {quote.comments && <p style={{ ...muted, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{quote.comments}</p>}
        <div style={{ ...row, gap: "0.35rem" }}>
          {quote.is_reversal ? <Pill tone="bad">מסמך ביטול</Pill> : <PickPill status={quote.pick_status} />}
          {quote.is_cancelled && <Pill tone="bad">בוטלה</Pill>}
          {quote.is_closed && !quote.is_reversal && <Pill tone="neutral">סגורה</Pill>}
          {quote.lock_name && quote.lock_name !== user.name && <Pill tone="warn">בעריכה אצל {quote.lock_name}</Pill>}
        </div>
        {quote.is_reversal && <Notice tone="bad" testId="q-reversal"><strong>זו לא הצעת מחיר.</strong> רווחית יצרה את המסמך הזה כשהצעה בוטלה. אין מה ללקט, ואי אפשר לתקן אותו.</Notice>}
        {quote.replaces && (
          <span style={{ ...muted, ...row }}>מחליפה את הצעה {quote.replaces}.
            <button type="button" onClick={() => navigate({ q: quote.replaces, old: true })} style={smallBtn}>להצעה הישנה</button>
          </span>
        )}
        {quote.replaced_by && <Notice tone="info">ההצעה הוחלפה ב-{quote.replaced_by}. <button type="button" onClick={() => navigate({ q: quote.replaced_by })} style={smallBtn}>להצעה {quote.replaced_by}</button></Notice>}
        {/* The answer in the place of the question: without it everything below would jump, a second after he began to work. */}
        {live !== "failed" && <p role="status" style={muted}>{live === "loading" ? "בודק מול רווחית…" : "✓ נבדק מול רווחית"}</p>}
        {live === "failed" && liveErr && !stale && lines && (
          <div style={{ ...toneBox("warn"), ...row }}>
            <span style={{ flex: "1 1 160px" }}>לא הצלחנו לבדוק מול רווחית. מוצג העותק {data.quote.details_at ? `מ-${formatWhen(data.quote.details_at)}` : "השמור"}. {liveErr.code === "NETWORK" ? "" : quoteErrorText(liveErr)}</span>
            <button type="button" onClick={() => { setLive("loading"); void loadLive(); }} style={smallBtn}>נסו שוב</button>
          </div>
        )}
        {c && (
          <div style={{ ...row, justifyContent: "space-between" }}>
            <span style={muted}>תיקון{c.created_name ? ` של ${c.created_name}` : ""}: <CorrectionPill status={c.status} /></span>
            {access.approve && !["draft", "done", "cancelled"].includes(c.status) && <button type="button" onClick={() => navigate({ view: "approvals", c: c.id })} style={smallBtn}>לאישורים</button>}
          </div>
        )}
        {canCorrect && (
          <>
            <button type="button" data-testid="q-edit" disabled={correctable?.ok === false} onClick={openEdit}
              style={{ ...choiceBtn(false), minHeight: 50, color: tokens.accent, opacity: correctable?.ok === false ? 0.5 : 1 }}>תיקון ההצעה</button>
            {correctable?.ok === false && <p style={{ ...muted, color: TONE.warn.fg }}>אי אפשר לתקן כאן: {correctable.reason || "ההצעה לא מתאימה לתיקון."}</p>}
          </>
        )}
      </header>

      {data.alerts.map((a) => <Notice key={a.id} tone="bad" alert>{a.message}</Notice>)}
      <DroppedMarks marks={s.dropped} products={data.products} onDismiss={() => store.dismissDropped()} />
      <FailedMarks id="q-failed" failed={s.failed} onDismiss={() => store.dismissFailed()} />
      {s.unsaved && <Notice tone="bad" alert>הדפדפן לא שומר סימונים במכשיר. אל תסגרו את הדף עד שהכול נשלח.</Notice>}

      {/* Rivhit did not give the lines: there is nothing to count or to scan. */}
      {!quote.is_reversal && (lines || live !== "failed" || s.waiting > 0 || quote.is_cancelled) && <div className="kt-q-sticky" ref={bar} style={{ background: "#fff", border: `1px solid ${tokens.border}`, borderRadius: 14, padding: "0.55rem 0.6rem", boxShadow: "0 6px 16px rgba(26,23,48,0.10)", ...stack("0.4rem") }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.6rem" }}>
          <strong data-testid="q-progress" aria-label={`טופלו ${s.handled} מתוך ${s.total} שורות`} style={{ fontFamily: tokens.rubik, fontSize: "1.15rem", color: tokens.text, visibility: lines ? undefined : "hidden" }}><bdi dir="ltr">{s.handled}/{s.total}</bdi></strong>
          <div aria-hidden="true" style={{ flex: 1, height: 8, borderRadius: 99, background: tokens.surface, overflow: "hidden" }}>
            <div style={{ width: `${s.total ? (s.handled / s.total) * 100 : 0}%`, height: "100%", background: TONE.ok.fg }} />
          </div>
          {/* A mark is on its way for a moment after every tap. In a row of its own it would push the lines down and up again. */}
          {s.waiting > 0 && !held && <span data-testid="q-waiting" style={{ ...muted, whiteSpace: "nowrap" }}>שולח…</span>}
          {s.missing > 0 && <span style={{ ...muted, color: TONE.bad.fg, fontWeight: 700 }}>{countHe(s.missing, "מוצר אחד חסר", "מוצרים חסרים")}</span>}
        </div>
        {s.waiting > 0 && held && (
          <div role="status" data-testid="q-waiting" style={{ ...muted, color: s.conflicts || s.stuck ? TONE.bad.fg : TONE.warn.fg, fontWeight: 700 }}>
            {[
              s.waiting - s.conflicts > 0 && `${countHe(s.waiting - s.conflicts, "סימון אחד ממתין", "סימונים ממתינים")} לשליחה${s.stuck ? " (אין חיבור, ננסה שוב לבד)" : ""}`,
              s.conflicts > noteWaits && `${countHe(s.conflicts - noteWaits, "סימון אחד מחכה", "סימונים מחכים")} להחלטה שלכם`,
              noteWaits > 0 && "ההערה להצעה מחכה להחלטה שלכם",
            ].filter(Boolean).join(". ")}
            {firstConflict && <> <button type="button" data-testid="q-show-conflict" onClick={() => goTo(firstConflict.line)} style={smallBtn}>להצגה (שורה {firstConflict.line})</button></>}
            {noteWaits > 0 && <> <button type="button" data-testid="q-show-note" onClick={() => showOnPage("q-quote-note")} style={smallBtn}>להצגת ההערה</button></>}
          </div>
        )}
        {quote.is_cancelled && !quote.replaced_by && <Notice tone="bad" alert testId="q-cancelled">ההצעה בוטלה ברווחית. לא ללקט אותה.</Notice>}
        {s.failed.length > 0 && <button type="button" data-testid="q-show-failed" onClick={() => showOnPage("q-failed")} style={{ ...smallBtn, justifySelf: "start", color: TONE.bad.fg }}>{countHe(s.failed.length, "סימון אחד לא נשמר", "סימונים לא נשמרו")}. להצגה</button>}
        {/* In the bar, because it explains why the buttons on every line are gone. */}
        {stale && <Notice tone="bad" alert testId="q-stale">ההצעה השתנתה ברווחית. {live === "failed" ? "השורות החדשות עוד לא הגיעו, ולכן אי אפשר לסמן. ננסה שוב לבד." : "טוענים אותה מחדש…"}</Notice>}
        {access.pick && lines && !quote.replaced_by && (
          <>
            {/* Hidden and not gone when nothing may be marked: he goes on scanning with his eyes on the shelf, and has to hear that it does not count. */}
            <div style={{ display: canPick ? "flex" : "none", gap: "0.45rem", alignItems: "end" }}>
              <div className="kt-q-scan" style={{ flex: 1, minWidth: 0 }}><WedgeInput ref={wedge} onScan={onScan} onMissed={onMissed} does="סימון" /></div>
              <button type="button" onClick={() => setCamera(true)} aria-label="סריקה במצלמה" style={{ ...smallBtn, minHeight: 48, padding: "0.4rem 0.7rem", flex: "0 0 auto" }}>מצלמה</button>
            </div>
            {/* A green "it is in" over "it was in already" would be two answers. */}
            {scanMsg && !(scanMsg.tone === "ok" && s.twice.length > 0) && (
              <div key={scanMsg.no} className="kt-q-msg" role={scanMsg.tone === "bad" ? "alert" : "status"} data-testid="q-scan-msg"
                style={{ ...toneBox(scanMsg.tone), padding: "0.45rem 0.7rem", fontWeight: 700, ...(scanMsg.tone === "ok" ? { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } : {}), ...(scanMsg.tone === "bad" ? { background: TONE.bad.fg, color: "#fff" } : {}) }}>
                {scanMsg.text}
              </div>
            )}
          </>
        )}
        <TwiceMarks marks={s.twice} onDismiss={() => { store.dismissTwice(); moved(); }} />
        {/* It comes by itself with the last product, wherever he stands in the list. */}
        {finishHere && <button type="button" data-testid="q-finish" disabled={pickStatus.busy !== null} onClick={() => askStatus("picked")} style={{ ...bigBtn(pickStatus.busy !== null), minHeight: 50 }}>{pickStatus.busy ? "שומר…" : "✓ הכול סומן. לסיים את ההזמנה"}</button>}
        {finishHere && pickStatus.err && !ask && <p role="alert" style={{ ...toneBox("bad"), padding: "0.45rem 0.7rem" }}>{pickStatus.err}</p>}
        {mayWork && lines && !working && (
          <div role="status" data-testid="q-finished" style={{ ...toneBox(unmarked ? "warn" : "ok"), padding: "0.35rem 0.7rem", ...row, justifyContent: "space-between" }}>
            <strong style={{ flex: "1 1 140px", minWidth: 0 }}>{unmarked ? `סומנה "${PICK_LABEL[quote.pick_status]}", ו${unmarked === 1 ? "מוצר אחד לא סומן" : `־${unmarked} מוצרים לא סומנו`}` : `✓ סומנה "${PICK_LABEL[quote.pick_status]}"`}</strong>
            <button type="button" onClick={() => navigate({})} style={smallBtn}>לכל ההצעות</button>
          </div>
        )}
      </div>}

      {s.choices[0] && lines && (
        <Chooser code={s.choices[0].code} count={whole ? 1 : s.choices[0].count} options={s.choices[0].lines.map((n) => lines.find((l) => l.line === n)).filter((l): l is QuoteLine => !!l)}
          store={store} onDone={say} onCancel={() => setScanMsg(null)} />
      )}
      {camera && (
        <Camera onDetected={onScan}
          onClose={(e) => { setCamera(false); if (e) show("warn", e); }} />
      )}

      {!lines ? (
        live === "failed" ? <ErrorBox text={`שורות ההצעה עוד לא נטענו מרווחית.${liveErr ? ` ${quoteErrorText(liveErr)}` : ""}`} onRetry={() => { setLive("loading"); void loadLive(); }} /> : <p role="status" style={muted}>טוען את השורות…</p>
      ) : (
        <>
          {!quote.is_reversal && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "0.45rem" }}>
              <button type="button" aria-pressed={asWritten} onClick={() => { tidy(); setAsWritten(!asWritten); }} style={choiceBtn(asWritten)}>לפי הסדר בהצעה</button>
              {canPick && <button type="button" aria-pressed={!whole} data-testid="q-one-by-one"
                onClick={() => { keepScanWhole(!whole); setWhole(!whole); show("ok", whole ? "מעכשיו כל סריקה היא יחידה אחת." : "מעכשיו סריקה אחת מסמנת את כל הכמות."); }} style={choiceBtn(!whole)}>לסרוק יחידה־יחידה</button>}
            </div>
          )}
          {/* As long as a product stands here: without it the last one would slide up under his finger with its first mark. */}
          {canPick && !asWritten && left.some((l) => s.views.has(l.line)) && <h2 data-testid="q-left" style={h2}>{s.total === s.handled ? "הכול סומן" : s.total - s.handled === 1 ? "נשאר מוצר אחד" : `נשארו ${s.total - s.handled} מוצרים`}</h2>}
          <ul data-testid="q-lines" style={{ ...stack("0.55rem"), margin: 0, padding: 0 }}>{left.map(renderLine)}</ul>
          <div ref={below} style={{ ...stack("0.75rem"), minHeight: 1 }}>
            {mayWork && working && !allMarked && <button type="button" data-testid="q-finish" onClick={() => askStatus("picked")} style={{ ...choiceBtn(false), minHeight: 52, color: tokens.accent }}>לסיים את ההזמנה</button>}
            {missing.length > 0 && <Done title={`חסרים (${missing.length})`} testId="q-missing">{missing.map(renderLine)}</Done>}
            {fewer.length > 0 && <Done title={`נכנס רק חלק (${fewer.length})`} testId="q-fewer">{fewer.map(renderLine)}</Done>}
            {picked.length > 0 && <Done title={`כבר לוקטו (${picked.length})`} testId="q-picked">{picked.map(renderLine)}</Done>}
          </div>
        </>
      )}

      {access.pick && !quote.is_reversal && <QuoteNote store={store} text={s.note.text} pending={s.note.pending} theirs={s.note.conflict?.theirs.note ?? null} canEdit={canPick} onScan={onScan} />}
      {mayWork && (
        <section aria-label="מצב ההצעה" style={{ ...card, padding: "0.8rem", ...stack("0.5rem") }}>
          <h2 style={h2}>מצב ההצעה</h2>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(84px, 1fr))", gap: "0.4rem" }}>
            {PICK_STATUSES.map((p) => (
              <button key={p} type="button" aria-pressed={quote.pick_status === p} disabled={pickStatus.busy !== null} onClick={() => askStatus(p)} style={choiceBtn(quote.pick_status === p, "ok")}>{pickStatus.busy === p ? "שומר…" : PICK_LABEL[p]}</button>
            ))}
          </div>
          {pickStatus.err && !ask && !finishHere && <p role="alert" style={toneBox("bad")}>{pickStatus.err}</p>}
        </section>
      )}
      <PastCorrections list={data.corrections_history} number={number} navigate={navigate} />
      <History events={data.events} />
    </div>
    {/* Outside the guard: the list behind it moves with every mark, this window does not. */}
    {ask && lines && (
      <FinishSheet next={ask} lines={lines} views={s.views} products={data.products} me={user.name} pair={pair} said={scanMsg} covered={s.choices.length > 0} busy={pickStatus.busy !== null} err={pickStatus.err}
        onMark={canPick ? (line, state, qty) => { store.mark(line, state, qty); } : null}
        onBack={(line, write) => { pickStatus.drop(); setAsk(null); if (line !== null) { setAsWritten(false); if (write) store.setActive(line); goTo(line); } }} onFinish={() => void setStatus(ask)}
        correct={!short || correctable?.ok === false || !canCorrect ? null : {
          label: c?.status === "draft" ? "להמשיך את התיקון" : "לתקן את ההצעה עכשיו",
          go: () => void saveStatus(ask).then((ok) => { if (ok && alive.current) openEdit(); }),
        }} />
    )}
    </>
  );
}

/** Edits of this quote that this user began and did not send, here or saved on the server. */
function UnsentDraftHere({ userId, number, open, navigate }: { userId: string; number: number; open: Correction | null; navigate: QuoteViewProps["navigate"] }) {
  const mine = useMemo(() => (open ? [open] : []), [open]);
  return <UnsentDrafts userId={userId} mine={mine} number={number} navigate={navigate} />;
}

/** The user was moved here from a replaced quote. Marks that did not get there
 *  are listed; they are never put on the new document by themselves. */
function MovedNotice({ user, from, to }: { user: QuoteViewProps["user"]; from: number; to: number }) {
  // Live: marks may still be on their way (and refused) when we get here.
  const old = useMemo(() => getPickStore(user, from), [user, from]);
  const { failed } = useSyncExternalStore(old.subscribe, old.getSnapshot, old.getSnapshot);
  return (
    <>
      <Notice tone="info" testId="q-moved">הצעה {from} הוחלפה בהצעה {to}. עברתם להצעה החדשה.</Notice>
      <FailedMarks title={`סימונים שלא נשמרו בהצעה ${from}`} failed={failed} onDismiss={() => old.dismissFailed()} />
    </>
  );
}

function Chooser({ code, count, options, store, onDone, onCancel }: { code: string; count: number; options: QuoteLine[]; store: PickStore; onDone: (o: ScanOutcome) => void; onCancel: () => void }) {
  // The window itself takes the focus and none of its buttons, so the Enter of a scanner chooses nothing.
  const box = useRef<HTMLDivElement | null>(null);
  const cancelled = useRef(onCancel);
  useEffect(() => { cancelled.current = onCancel; });
  useBackCloses(() => { store.cancelChoice(code); onCancel(); });
  useEffect(() => {
    const was = document.activeElement;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { store.cancelChoice(code); cancelled.current(); } };
    box.current?.focus({ preventScroll: true });
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("keydown", esc);
      if (was instanceof HTMLElement && was !== document.body) was.focus({ preventScroll: true });
    };
  }, [store, code]);
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 900, background: "rgba(10,8,20,0.45)", display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
      <div ref={box} role="dialog" aria-modal="true" aria-label="בחירת שורה" tabIndex={-1} data-testid="q-chooser" style={{ outline: "none", width: "min(100%, 600px)", maxHeight: "75vh", overflowY: "auto", background: "#fff", borderRadius: "18px 18px 0 0", padding: "1rem", boxSizing: "border-box", ...stack("0.55rem") }}>
        <h2 style={h2}>הפריט נמצא בכמה שורות. לאיזו שורה?</h2>
        {count > 1 && <p style={muted}>נסרק {count} פעמים.</p>}
        {options.map((l) => {
          const v = store.valueOf(l.line);
          return (
            <button key={l.line} type="button" onClick={() => onDone(store.choose(code, l.line))} style={{ ...choiceBtn(false), minHeight: 60, textAlign: "start", padding: "0.5rem 0.8rem", overflowWrap: "anywhere" }}>
              {l.description}
              <span style={{ ...muted, display: "block" }}>שורה {l.line} · {v.state === "picked" ? "לוקטה במלואה" : `לוקטו ${formatQty(v.picked_qty)} מתוך ${formatQty(l.quantity)}`} · {ils(l.price_nis)}</span>
            </button>
          );
        })}
        <button type="button" onClick={() => { store.cancelChoice(code); onCancel(); }} style={smallBtn}>לא לסמן</button>
      </div>
    </div>
  );
}

function QuoteNote({ store, text, pending, theirs, canEdit, onScan }: { store: PickStore; text: string; pending: boolean; theirs: string | null; canEdit: boolean; onScan: (code: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const noteScan = useNoteScan({ getValue: () => draft ?? "", setValue: setDraft, onScan });
  return (
    <section id="q-quote-note" aria-label="הערה להצעה" style={{ ...card, padding: "0.8rem", ...stack("0.5rem") }}>
      <h2 style={h2}>הערה להצעה</h2>
      {theirs !== null && (
        <div role="alert" style={{ ...toneBox("warn"), ...stack("0.4rem") }}>
          <strong>מישהו שינה את ההערה בינתיים.</strong>
          <span style={{ whiteSpace: "pre-wrap" }}>ההערה שלכם: {text || "ריק"}</span>
          <span style={{ whiteSpace: "pre-wrap" }}>ההערה השנייה: {theirs || "ריק"}</span>
          <div style={row}>
            <button type="button" onClick={() => store.resolve(NOTE_LINE, "mine")} style={smallBtn}>לשמור את ההערה שלי</button>
            <button type="button" onClick={() => store.resolve(NOTE_LINE, "theirs")} style={smallBtn}>לשמור את השנייה</button>
          </div>
        </div>
      )}
      {draft === null ? (
        <>
          {text && <p style={{ ...muted, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{text}</p>}
          {pending && <p style={{ ...muted, color: TONE.warn.fg }}>ממתינה לשליחה</p>}
          {canEdit && <button type="button" onClick={() => setDraft(text)} style={{ ...smallBtn, justifySelf: "start" }}>{text ? "עריכת ההערה" : "הוספת הערה"}</button>}
        </>
      ) : (
        <>
          <textarea data-testid="q-note" aria-label="הערה להצעה" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={noteScan} rows={3} maxLength={10000} style={{ ...field, resize: "vertical" }} />
          <div style={row}>
            {/* While nothing may be marked (the bar says why) a note cannot be saved either. It stays in its field. */}
            <button type="button" disabled={!canEdit} onClick={() => { if (normText(draft) === normText(text) || store.setNote(draft)) setDraft(null); }} style={{ ...smallBtn, opacity: canEdit ? 1 : 0.5 }}>שמירה</button>
            <button type="button" onClick={() => setDraft(null)} style={smallBtn}>ביטול</button>
          </div>
        </>
      )}
    </section>
  );
}

/** What was dealt with, under the list of what is left. */
function Done({ title, testId, children }: { title: string; testId: string; children: ReactNode }) {
  return (
    <section aria-label={title} data-testid={testId} style={stack("0.45rem")}>
      <h2 style={h2}>{title}</h2>
      <ul style={{ ...stack("0.4rem"), margin: 0, padding: 0 }}>{children}</ul>
    </section>
  );
}

function usePickStatus(store: PickStore, number: number, status: PickStatus) {
  const [busy, setBusy] = useState<PickStatus | null>(null);
  const [err, setErr] = useState("");
  /** The marks go first. Until they are there he can still change his mind. */
  const waits = useRef<object | null>(null);
  /** True = the server took it. `still` is asked once his last marks are there: false = not now. */
  const set = async (next: PickStatus, still: () => boolean): Promise<boolean> => {
    setBusy(next);
    setErr("");
    // Finished while his marks still wait on this phone: whoever opens the order next would put it all in again.
    if (next !== "new" && next !== "picking") {
      const mine = waits.current = {};
      const sent = await store.flush();
      if (waits.current !== mine) return false; // he went back to the picking
      waits.current = null;
      if (!sent) setErr("אין חיבור, והסימונים עוד לא נשלחו. ההזמנה לא נסגרה. נסו שוב.");
      if (!sent || !still()) { setBusy(null); return false; }
    }
    const version = () => store.getSnapshot().data?.quote.version ?? 0;
    let r = await setPickStatus(number, next, version());
    if (!r.ok && r.err.code === "QUOTE_CONFLICT") {
      // The version also moves with a note or a first mark: ask again only if the status itself changed.
      const f = await store.refresh(), now = f.ok ? f.data.quote.pick_status : null;
      if (now === status || (status === "new" && now === "picking")) r = await setPickStatus(number, next, version()); // "picking" comes with his own first mark
      else if (f.ok) { setBusy(null); setErr(`מישהו כבר שינה את המצב ל"${PICK_LABEL[f.data.quote.pick_status]}".`); return false; }
    }
    setBusy(null);
    if (r.ok) store.patchQuote({ pick_status: next, version: r.data.version });
    else { setErr(quoteErrorText(r.err)); void store.refresh(); }
    return r.ok;
  };
  /** He goes back to the picking: what was not sent yet is not sent any more. */
  const drop = () => { if (waits.current) { waits.current = null; setBusy(null); } };
  return { busy, err, set, drop, clear: () => setErr("") };
}

/** Finished and rejected corrections of this quote, and the one that made it: what was changed, by whom, and who approved. */
function PastCorrections({ list, number, navigate }: { list: readonly Correction[]; number: number; navigate: QuoteViewProps["navigate"] }) {
  if (!list.length) return null;
  return (
    <section aria-label="תיקונים קודמים" data-testid="q-past" style={stack("0.5rem")}>
      <h2 style={h2}>תיקונים קודמים</h2>
      {list.map((c) => <PastCorrection key={c.id} c={c} number={number} navigate={navigate} />)}
    </section>
  );
}
function PastCorrection({ c, number, navigate }: { c: Correction; number: number; navigate: QuoteViewProps["navigate"] }) {
  const [g, setG] = useState<CorrectionGet | null>(null);
  const [err, setErr] = useState("");
  const load = () => {
    if (g) return;
    setErr("");
    void fetchCorrection(c.id).then((r) => { if (r.ok) setG(r.data); else setErr(quoteErrorText(r.err)); });
  };
  const name = c.kind === "new" ? "הצעה חדשה" : c.new_number === number ? `התיקון שיצר את ההצעה הזאת, מהצעה ${c.source_number}` : `תיקון${c.new_number ? ` שיצר את הצעה ${c.new_number}` : ""}`;
  return (
    <details data-testid={`q-past-${c.id}`} onToggle={(e) => { if (e.currentTarget.open) load(); }} style={{ ...card, padding: "0.4rem 0.8rem" }}>
      <summary style={{ minHeight: 44, cursor: "pointer", padding: "0.35rem 0" }}>
        <span style={{ ...muted, color: tokens.text, fontWeight: 700 }}>{name}</span> <CorrectionPill status={c.status} />
        <span style={{ ...muted, display: "block" }}>{c.created_name || "ללא שם"} · {formatWhen(c.created_at)}{c.approved_name ? ` · ${approvedBy(c.approved_name)}` : ""}</span>
      </summary>
      <div style={{ ...stack("0.5rem"), padding: "0.3rem 0 0.6rem" }}>
        {err && <ErrorBox text={err} onRetry={load} />}
        {!g && !err && <p role="status" style={muted}>טוען…</p>}
        {c.reason && <span style={muted}>סיבה: {c.reason}</span>}
        {c.reject_reason && <span style={muted}>סיבת ההחזרה: {c.reject_reason}</span>}
        {c.resolve_note && <span style={muted}>איך טופל: {c.resolve_note}</span>}
        {g && <DiffTable kind={c.kind} base={g.base_lines ?? []} lines={g.correction.lines} products={g.products} />}
        {g && <CommentsDiff kind={c.kind} before={null} after={c.comments} done={c.status === "done"} />}
        {c.source_number && c.source_number !== number && <button type="button" onClick={() => navigate({ q: c.source_number, old: true })} style={{ ...smallBtn, justifySelf: "start" }}>להצעה הישנה {c.source_number}</button>}
        {c.new_number && c.new_number !== number && <button type="button" onClick={() => navigate({ q: c.new_number })} style={{ ...smallBtn, justifySelf: "start" }}>להצעה {c.new_number}</button>}
      </div>
    </details>
  );
}

const EVENT_HE: Record<string, string> = {
  line_marked: "שורה סומנה", line_cleared: "סימון נוקה", marks_dropped: "סימונים נמחקו כי ההצעה השתנתה", return_to_shelf: "להחזיר למדף", pick_status: "שינוי מצב", note: "ההערה שונתה",
  created: "תיקון נפתח", saved: "תיקון נשמר", rebased: "התיקון הועבר לגרסה החדשה", submitted: "נשלח לאישור", approved: "אושר", rejected: "הוחזר לתיקון", reopened: "נפתח שוב לעריכה",
  approval_withdrawn: "האישור בוטל", cancelled: "התיקון בוטל", retried: "ניסיון נוסף", sending: "נשלח לרווחית", status_changed: "מצב התיקון השתנה", done: "הושלם", alert_raised: "התראה", alert_resolved: "ההתראה טופלה",
  new_started: "ההצעה החדשה נשלחה לרווחית", new_resent: "ההצעה החדשה נשלחה שוב", new_created: "ההצעה החדשה נוצרה", new_found: "ההצעה החדשה נמצאה ברווחית", compare_diff: "ההצעה החדשה שונה ממה שאושר",
  cancel_started: "ביקשנו לבטל את ההצעה הישנה", cancel_wait: "מחכים לביטול ההצעה הישנה", send_retry: "אין תשובה, ננסה שוב", send_failed: "השליחה נכשלה", sending_off: "השליחה כבויה, התיקון ממתין",
  needs_attention: "דורש טיפול", resolve_refused: "טיפול ידני: המצב ברווחית לא התאים", resolved: "טופל ידנית",
};
function History({ events }: { events: readonly QuoteEvent[] }) {
  if (!events.length) return null;
  return (
    <details style={{ ...card, padding: "0.4rem 0.8rem" }}>
      <summary style={{ ...h2, fontSize: "1rem", minHeight: 44, lineHeight: "44px", cursor: "pointer" }}>היסטוריה</summary>
      <ul style={{ margin: "0 0 0.5rem", paddingInlineStart: "1.1rem" }}>
        {events.map((e) => {
          const to = e.kind === "pick_status" ? e.detail?.to : null;
          return <li key={e.id} style={muted}>{formatWhen(e.at)} · {EVENT_HE[e.kind] ?? "עדכון"}{typeof to === "string" ? ` (${PICK_LABEL[to as PickStatus] ?? to})` : ""}{e.actor_name ? ` · ${e.actor_name}` : ""}</li>;
        })}
      </ul>
    </details>
  );
}
