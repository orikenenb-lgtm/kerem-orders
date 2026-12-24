"use client";

// One quote: see it and pick it, by tapping or by scanning.
//
// The marks live in a PickStore (lib/quotes.ts), outside React: every scan is
// counted at once from the latest value, written to localStorage and sent in
// the background, so neither a fast scanner nor a slow network loses a mark.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ils, tokens } from "../../../../lib/ui";
import { featureFlags } from "../../../../lib/featureFlags";
import { formatWhen } from "../../../../lib/inventory";
import {
  andHe, countHe, formatQty, formatQuoteDate, normText, NOTE_LINE, openPairText, PICK_LABEL, PICK_STATUSES, quoteErrorText, UNMARKED,
  type Correction, type CorrectionGet, type PickStatus, type PickStore, type QuoteError, type QuoteEvent, type QuoteLine, type ScanOutcome,
} from "../../../../lib/quotes";
import Scanner from "../../inventory/components/Scanner";
import WedgeInput, { QTY_MISSED, SCAN_MISSED, type WedgeHandle } from "../../inventory/components/WedgeInput";
import { fetchCorrection, getPickStore, setPickStatus, type QuoteViewProps } from "./api";
import DiffTable, { CommentsDiff } from "./DiffTable";
import { OthersMarks, UnsentDrafts } from "./ListView";
import { useNoteScan } from "./noteScan";
import PickLine, { lineDomId, type LineActions } from "./PickLine";
import { approvedBy, CorrectionPill, DroppedMarks, ErrorBox, FailedMarks, feedback, Notice, PickPill, Pill } from "./StatusBits";
import { bigBtn, card, choiceBtn, field, h2, muted, row, smallBtn, stack, TONE, toneBox } from "./styles";
import { useTapGuard } from "./tapGuard";

const ffFast = featureFlags.ff_staff_fast;
const POLL_MS = 20_000;
/** The list sync sees a change only by the total and the comments. Someone who
 *  stands in front of one quote for long gets Rivhit's own copy again. */
const LIVE_AGAIN_MS = 5 * 60_000;
const showOnPage = (id: string) => document.getElementById(id)?.scrollIntoView({ block: "center" });
type ScanMsg = { tone: "ok" | "warn" | "bad"; text: string; no: number };

/** `content-visibility` lets a phone skip the lines that are off the screen.
 *  On a phone the site header goes away with the page and the scan bar takes its
 *  place: both of them would leave room for hardly one line. And no room is kept
 *  for the header above what has the focus (globals.css), or every key typed into
 *  the bar would move the list. A window under 480 px has no fixed bar. */
const CSS = `
.kt-q-line{content-visibility:auto;contain-intrinsic-size:auto 176px}
.kt-q-scan #inv-scan-help{display:none}
.kt-q-scan label{font-size:.8rem!important}
.kt-q-sticky{position:sticky;top:var(--kt-header-h,96px);z-index:20}
@media (max-width:759px) and (min-height:481px){html.kt-premium{scroll-padding-top:0}header{position:relative!important}.kt-q-sticky{top:0}.kt-q-sticky[data-over]{z-index:60}.kt-q-sticky[data-over]::before{content:"";position:absolute;inset:-1px -1rem 0;z-index:-1;background:#fff}}
@media (max-height:480px){.kt-q-sticky{position:static}}
`;

export default function QuoteView({ number, from, old, access, user, navigate }: QuoteViewProps) {
  const store = useMemo(() => getPickStore(user, number), [user, number]);
  const s = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const data = s.data;
  const quote = data?.quote ?? null;
  const [err, setErr] = useState<QuoteError | null>(null);
  const [live, setLive] = useState<"loading" | "ok" | "failed">("loading");
  const [liveErr, setLiveErr] = useState<QuoteError | null>(null);
  const [correctable, setCorrectable] = useState<{ ok: boolean; reason: string | null } | null>(null);
  const [camera, setCamera] = useState(false);
  const [scanMsg, setScanMsg] = useState<ScanMsg | null>(null);
  const [onlyOpen, setOnlyOpen] = useState(false);
  /** The line tapped last. In "only what is left" it stays until the next one, so the worker sees what he marked. */
  const [kept, setKept] = useState<number | null>(null);
  const wedge = useRef<WedgeHandle | null>(null);
  const bar = useRef<HTMLDivElement | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { store.setCanPick(access.pick); }, [store, access.pick]);

  // The saved copy opens at once; Rivhit's own copy follows.
  const liveAt = useRef(0);
  const loadLive = useCallback(async () => {
    liveAt.current = Date.now();
    const r = await store.refreshLive();
    if (!alive.current) return;
    if (!r.ok) { setLive("failed"); setLiveErr(r.err); return; }
    setLive("ok");
    setLiveErr(null);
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

  const allLines = data?.lines ?? null;
  const shown = onlyOpen && allLines ? allLines.filter((l) => { const v = s.views.get(l.line); return v && (v.state === null || v.state === "partial" || v.conflict || s.active === l.line || kept === l.line); }) : allLines;
  const guard = useTapGuard(shown && `${onlyOpen}|${s.choices.length}|${shown.map((l) => l.line).join()}`);
  const { moved } = guard;

  const goTo = useCallback((line: number) => {
    const move = () => {
      const el = document.getElementById(lineDomId(line));
      const b = bar.current?.getBoundingClientRect();
      if (!el || !b) return;
      const stuck = getComputedStyle(bar.current!).position === "sticky";
      const h = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--kt-header-h")); // 0 where the site header does not stay at the top
      const headerH = stuck && window.innerWidth < 760 ? 0 : Number.isNaN(h) ? 96 : h;
      const by = el.getBoundingClientRect().top - headerH - (stuck ? b.height : 0) - 10;
      if (Math.abs(by) > 4) moved();
      window.scrollBy({ top: by, behavior: "instant" });
    };
    requestAnimationFrame(() => {
      move();
      // The lines above got their real height only now.
      requestAnimationFrame(move);
    });
  }, [moved]);

  const show = useCallback((tone: ScanMsg["tone"], text: string) => setScanMsg((m) => ({ tone, text, no: (m?.no ?? 0) + 1 })), []);
  const say = useCallback((o: ScanOutcome) => {
    setKept(null);
    switch (o.kind) {
      case "invalid": feedback("bad"); show("bad", o.error); return;
      case "blocked": feedback("bad"); show("bad", store.getSnapshot().stale ? "ההצעה השתנתה ברווחית וטוענים אותה מחדש. הסריקה לא נספרה. סרקו שוב." : "אי אפשר לסמן בהצעה הזאת עכשיו. הסריקה לא נספרה."); return;
      case "none": feedback("bad"); show("bad", `הפריט לא בהצעה (${o.code})`); return;
      case "full": feedback("bad"); show("bad", `השורה כבר לוקטה במלואה: ${o.line.description}`); setOnlyOpen(false); goTo(o.line.line); return;
      case "choose": feedback("ok"); show("warn", "הפריט נמצא בכמה שורות. בחרו שורה."); return;
      case "counted":
        if (o.extra > 0) { feedback("bad"); show("bad", `${o.line.description}: השורה מלאה. ${o.extra} סריקות לא נספרו.`); }
        else { feedback(o.done ? "done" : "ok"); show("ok", `${o.done ? "✓ " : ""}${o.line.quantity > 0 ? `${formatQty(o.picked)} מתוך ${formatQty(o.line.quantity)} · ` : ""}${o.line.description}`); }
        goTo(o.line.line);
    }
  }, [goTo, show, store]);
  /** The open line, asked before a scan leads away from it: what is typed there and not saved would be gone without a word. */
  const openLine = useRef<(() => string | null) | null>(null);
  // Also while the camera is open: the scanner was quicker, and the camera goes. Unheard, its Enter would press "close the camera".
  const onScan = useCallback((code: string) => {
    setCamera(false);
    const unsaved = openLine.current?.(), { active } = store.getSnapshot();
    if (unsaved) { feedback("bad"); show("bad", unsaved); if (active !== null) goTo(active); return; }
    say(store.scan(code));
  }, [store, say, show, goTo]);
  const missed = useCallback((text: string) => { setCamera(false); feedback("bad"); show("bad", text); }, [show]);
  const onMissed = useCallback(() => missed(SCAN_MISSED), [missed]);

  // Stable for the whole life of the screen, so PickLine's memo holds.
  const actions = useMemo<LineActions>(() => {
    // The last scan message was about what was there before this tap.
    const back = (line: number) => { setKept(line); setScanMsg(null); if (window.matchMedia("(pointer: fine)").matches) wedge.current?.focus(); };
    return {
      mark: (line, state, qty, note) => { store.mark(line, state, qty, note); back(line); },
      add: (line, units) => { store.addUnits(line, units); back(line); },
      toggle: (line) => store.setActive(store.getSnapshot().active === line ? null : line),
      note: (line, text) => { const v = store.valueOf(line); if (v.state) store.mark(line, v.state, v.picked_qty, text); back(line); },
      resolve: (line, choice) => store.resolve(line, choice),
      scan: onScan,
      scanField: (text) => { openLine.current?.(); say(store.scanFromField(text)); },
      missed: () => missed(QTY_MISSED),
      beforeScan: (ask) => { openLine.current = ask; },
    };
  }, [store, onScan, say, missed]);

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
  const openEdit = () => navigate({ q: number, view: "edit", c: c?.status === "draft" ? c.id : null });

  return (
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
        {quote.phone && <a href={`tel:${quote.phone}`} style={{ color: tokens.accent, fontFamily: tokens.assistant, minHeight: 44, display: "inline-flex", alignItems: "center", width: "fit-content" }}><bdi dir="ltr">{quote.phone}</bdi></a>}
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
        {live === "loading" && <p role="status" style={muted}>בודק מול רווחית…</p>}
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
          {s.missing > 0 && <span style={{ ...muted, color: TONE.bad.fg, fontWeight: 700 }}>{countHe(s.missing, "שורה אחת חסרה", "שורות חסרות")}</span>}
        </div>
        {s.waiting > 0 && (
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
              <div className="kt-q-scan" style={{ flex: 1, minWidth: 0 }}><WedgeInput ref={wedge} onScan={onScan} onMissed={onMissed} /></div>
              <button type="button" onClick={() => setCamera(true)} aria-label="סריקה במצלמה" style={{ ...smallBtn, minHeight: 48, padding: "0.4rem 0.7rem", flex: "0 0 auto" }}>מצלמה</button>
            </div>
            {scanMsg && (
              <div key={scanMsg.no} role={scanMsg.tone === "bad" ? "alert" : "status"} data-testid="q-scan-msg"
                style={{ ...toneBox(scanMsg.tone), padding: "0.45rem 0.7rem", fontWeight: 700, ...(scanMsg.tone === "ok" ? { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } : {}), ...(scanMsg.tone === "bad" ? { background: TONE.bad.fg, color: "#fff" } : {}) }}>
                {scanMsg.text}
              </div>
            )}
          </>
        )}
      </div>}

      {s.choices[0] && lines && (
        <Chooser code={s.choices[0].code} count={s.choices[0].count} options={s.choices[0].lines.map((n) => lines.find((l) => l.line === n)).filter((l): l is QuoteLine => !!l)}
          store={store} onDone={say} />
      )}
      {camera && (
        <Scanner onDetected={onScan}
          onClose={(e) => { setCamera(false); if (e) setScanMsg((m) => ({ tone: "warn", text: e, no: (m?.no ?? 0) + 1 })); }} />
      )}

      {!lines ? (
        live === "failed" ? <ErrorBox text={`שורות ההצעה עוד לא נטענו מרווחית.${liveErr ? ` ${quoteErrorText(liveErr)}` : ""}`} onRetry={() => { setLive("loading"); void loadLive(); }} /> : <p role="status" style={muted}>טוען את השורות…</p>
      ) : (
        <>
          {!quote.is_reversal && <button type="button" aria-pressed={onlyOpen} onClick={() => { setKept(null); setOnlyOpen(!onlyOpen); }} style={{ ...choiceBtn(onlyOpen), minHeight: 44 }}>{onlyOpen ? "להציג את כל השורות" : "רק מה שנשאר"}</button>}
          <ul data-testid="q-lines" style={{ ...stack("0.55rem"), margin: 0, padding: 0 }}>
            {shown!.map((l) => (
              <PickLine key={l.line} l={l} product={data.products[String(l.item_id)]} view={s.views.get(l.line) ?? UNMARKED} active={s.active === l.line} canPick={canPick} actions={actions} />
            ))}
          </ul>
          {onlyOpen && !shown!.length && <p style={muted}>כל השורות טופלו.</p>}
        </>
      )}

      {access.pick && !quote.is_reversal && <QuoteNote store={store} text={s.note.text} pending={s.note.pending} theirs={s.note.conflict?.theirs.note ?? null} canEdit={canPick} onScan={onScan} />}
      {mayWork && (
        <StatusButtons store={store} number={number} status={quote.pick_status} unmarked={s.total - s.handled - s.partial} missing={s.missing} partial={s.partial} pair={pair}
          correction={c?.status ?? null} onCorrect={correctable?.ok === false || !canCorrect ? null : openEdit} />
      )}
      <PastCorrections list={data.corrections_history} number={number} navigate={navigate} />
      <History events={data.events} />
    </div>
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

function Chooser({ code, count, options, store, onDone }: { code: string; count: number; options: QuoteLine[]; store: PickStore; onDone: (o: ScanOutcome) => void }) {
  // The window itself takes the focus and none of its buttons, so the Enter of a scanner chooses nothing.
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const was = document.activeElement;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") store.cancelChoice(code); };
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
        <button type="button" onClick={() => store.cancelChoice(code)} style={smallBtn}>לא לסמן</button>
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

function StatusButtons({ store, number, status, unmarked, missing, partial, pair, correction, onCorrect }: {
  store: PickStore; number: number; status: PickStatus; unmarked: number; missing: number; partial: number; pair: string | null;
  /** The status of the open correction. Anything but a draft: the missing goods are already on their way to a manager. */
  correction: Correction["status"] | null;
  /** null = this quote cannot be corrected here. */
  onCorrect: (() => void) | null;
}) {
  const [busy, setBusy] = useState<PickStatus | null>(null);
  const [err, setErr] = useState("");
  const [ask, setAsk] = useState<PickStatus | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => { if (ask) box.current?.scrollIntoView({ block: "nearest" }); }, [ask]);
  const short = missing + partial > 0 && (correction === null || correction === "draft");
  const question = [
    pair,
    unmarked > 0 && (unmarked === 1 ? "נשארה שורה אחת שלא סומנה." : `נשארו ${unmarked} שורות שלא סומנו.`),
    short && `${andHe([missing > 0 && countHe(missing, "שורה אחת חסרה", "שורות חסרות"), partial > 0 && countHe(partial, "שורה אחת חלקית", "שורות חלקיות")])}. ההצעה עדיין בכמויות המלאות.`,
  ].filter((x): x is string => !!x);
  const tap = (next: PickStatus) => {
    if (busy || next === status) return;
    if (next !== "new" && next !== "picking" && question.length) { setErr(""); setAsk(next); } else void set(next);
  };
  const set = async (next: PickStatus) => {
    setAsk(null);
    setBusy(next);
    setErr("");
    const version = () => store.getSnapshot().data?.quote.version ?? 0;
    let r = await setPickStatus(number, next, version());
    if (!r.ok && r.err.code === "QUOTE_CONFLICT") {
      // The version also moves with a note or a first mark: ask again only if the status itself changed.
      const f = await store.refresh();
      if (f.ok && f.data.quote.pick_status === status) r = await setPickStatus(number, next, version());
      else if (f.ok) { setBusy(null); setErr(`מישהו כבר שינה את המצב ל"${PICK_LABEL[f.data.quote.pick_status]}".`); return; }
    }
    setBusy(null);
    if (r.ok) store.patchQuote({ pick_status: next, version: r.data.version });
    else { setErr(quoteErrorText(r.err)); void store.refresh(); }
  };
  return (
    <section aria-label="מצב ההצעה" style={{ ...card, padding: "0.8rem", ...stack("0.5rem") }}>
      <h2 style={h2}>מצב ההצעה</h2>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(84px, 1fr))", gap: "0.4rem" }}>
        {PICK_STATUSES.map((p) => (
          <button key={p} type="button" aria-pressed={status === p} disabled={busy !== null} onClick={() => tap(p)} style={choiceBtn(status === p, "ok")}>{busy === p ? "שומר…" : PICK_LABEL[p]}</button>
        ))}
      </div>
      {ask && question.length > 0 && (
        <div role="alertdialog" aria-label={`לסמן ${PICK_LABEL[ask]}?`} data-testid="q-status-ask" ref={box} style={{ ...toneBox("warn"), scrollMargin: "110px 0 16px", ...stack("0.5rem") }}>
          {question.map((x) => <span key={x}>{x}</span>)}
          {short && onCorrect && <button type="button" onClick={onCorrect} style={{ ...bigBtn(), minHeight: 50 }}>{correction === "draft" ? "להמשיך את התיקון" : "לתקן את ההצעה עכשיו"}</button>}
          <div style={row}>
            <button type="button" onClick={() => void set(ask)} style={smallBtn}>{short ? `לסמן "${PICK_LABEL[ask]}" בלי לתקן` : `לסמן "${PICK_LABEL[ask]}"`}</button>
            <button type="button" onClick={() => setAsk(null)} style={smallBtn}>חזרה</button>
          </div>
        </div>
      )}
      {err && <p role="alert" style={toneBox("bad")}>{err}</p>}
    </section>
  );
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
