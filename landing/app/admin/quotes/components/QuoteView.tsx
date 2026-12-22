"use client";

// One quote: see it and pick it, by tapping or by scanning.
//
// The marks live in a PickStore (lib/quotes.ts), outside React: every scan is
// counted at once from the latest value, written to localStorage and sent in
// the background, so neither a fast scanner nor a slow network loses a mark.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ils, tokens } from "../../../../lib/ui";
import { formatWhen } from "../../../../lib/inventory";
import {
  countHe, formatQty, formatQuoteDate, normText, NOTE_LINE, PICK_LABEL, PICK_STATUSES, quoteErrorText, UNMARKED,
  type Mark, type PickStatus, type PickStore, type QuoteError, type QuoteEvent, type QuoteLine, type ScanOutcome,
} from "../../../../lib/quotes";
import Scanner from "../../inventory/components/Scanner";
import WedgeInput, { type WedgeHandle } from "../../inventory/components/WedgeInput";
import { fetchDetails, getPickStore, setPickStatus, type QuoteViewProps } from "./api";
import PickLine, { lineDomId, type LineActions } from "./PickLine";
import { CorrectionPill, DroppedMarks, ErrorBox, FailedMarks, feedback, Notice, PickPill, Pill } from "./StatusBits";
import { card, choiceBtn, field, h2, muted, row, smallBtn, stack, TONE, toneBox } from "./styles";

const POLL_MS = 20_000;
type ScanMsg = { tone: "ok" | "warn" | "bad"; text: string; no: number };

/** `content-visibility` lets a phone skip the lines that are off the screen.
 *  On a phone the scan bar slides over the site header, which would otherwise
 *  leave room for hardly one line. */
const CSS = `
.kt-q-line{content-visibility:auto;contain-intrinsic-size:auto 176px}
.kt-q-scan #inv-scan-help{display:none}
.kt-q-scan label{font-size:.8rem!important}
.kt-q-sticky{position:sticky;top:var(--kt-header-h,96px);z-index:20}
@media (max-width:759px){.kt-q-sticky{top:0}.kt-q-sticky[data-over]{z-index:60}.kt-q-sticky[data-over]::before{content:"";position:absolute;inset:-1px -1rem 0;z-index:-1;background:#fff}}
@media (max-height:480px){.kt-q-sticky{position:static}}
`;

export default function QuoteView({ number, from, access, user, navigate }: QuoteViewProps) {
  const store = useMemo(() => getPickStore(user, number), [user, number]);
  const s = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const data = s.data;
  const quote = data?.quote ?? null;
  const [err, setErr] = useState<QuoteError | null>(null);
  const [live, setLive] = useState<"loading" | "ok" | "failed">("loading");
  const [liveErr, setLiveErr] = useState<QuoteError | null>(null);
  const [correctable, setCorrectable] = useState<{ ok: boolean; reason: string | null } | null>(null);
  const [dropped, setDropped] = useState<Mark[]>([]);
  const [camera, setCamera] = useState(false);
  const [scanMsg, setScanMsg] = useState<ScanMsg | null>(null);
  const [onlyOpen, setOnlyOpen] = useState(false);
  const wedge = useRef<WedgeHandle | null>(null);
  const bar = useRef<HTMLDivElement | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { store.setCanPick(access.pick); }, [store, access.pick]);

  // The saved copy opens at once; Rivhit's own copy follows.
  const loadLive = useCallback(async () => {
    const since = store.beginFetch();
    const r = await fetchDetails(number);
    if (!alive.current) return;
    if (!r.ok) { setLive("failed"); setLiveErr(r.err); return; }
    store.setServer(r.data.quote, since);
    setLive("ok");
    setLiveErr(null);
    setErr(null);
    setCorrectable(r.data.correctable ?? null);
    if (r.data.dropped_marks?.length) setDropped((d) => [...d, ...r.data.dropped_marks]);
  }, [store, number]);
  useEffect(() => {
    let on = true;
    void store.refresh().then((r) => { if (on && !r.ok) setErr(r.err); });
    void Promise.resolve().then(() => { if (on) void loadLive(); });
    return () => { on = false; };
  }, [store, loadLive]);
  useEffect(() => {
    const again = () => { if (document.visibilityState === "visible") { void store.refresh(); store.kick(); } };
    const t = setInterval(again, POLL_MS);
    window.addEventListener("focus", again);
    return () => { clearInterval(t); window.removeEventListener("focus", again); };
  }, [store]);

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
  useEffect(() => { if (replacedBy && replacedBy !== number && replacedBy !== from) navigate({ q: replacedBy, from: number }); }, [replacedBy, number, from, navigate]);

  const goTo = useCallback((line: number) => {
    const move = () => {
      const el = document.getElementById(lineDomId(line));
      const b = bar.current?.getBoundingClientRect();
      if (!el || !b) return;
      const stuck = getComputedStyle(bar.current!).position === "sticky";
      const headerH = window.innerWidth < 760 ? 0 : parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--kt-header-h")) || 96;
      window.scrollBy({ top: el.getBoundingClientRect().top - (stuck ? headerH + b.height : 0) - 10, behavior: "instant" });
    };
    requestAnimationFrame(() => {
      move();
      // The lines above got their real height only now.
      requestAnimationFrame(move);
    });
  }, []);

  const say = useCallback((o: ScanOutcome) => {
    const show = (tone: ScanMsg["tone"], text: string) => setScanMsg((m) => ({ tone, text, no: (m?.no ?? 0) + 1 }));
    switch (o.kind) {
      case "invalid": feedback("bad"); show("bad", o.error); return;
      case "blocked": feedback("bad"); show("bad", "אי אפשר לסמן בהצעה הזאת עכשיו. הסריקה לא נספרה."); return;
      case "none": feedback("bad"); show("bad", `הפריט לא בהצעה (${o.code})`); return;
      case "full": feedback("bad"); show("bad", `השורה כבר לוקטה במלואה: ${o.line.description}`); setOnlyOpen(false); goTo(o.line.line); return;
      case "choose": feedback("ok"); show("warn", "הפריט נמצא בכמה שורות. בחרו שורה."); return;
      case "counted":
        if (o.extra > 0) { feedback("bad"); show("bad", `${o.line.description}: השורה מלאה. ${o.extra} סריקות לא נספרו.`); }
        else { feedback(o.done ? "done" : "ok"); show("ok", `${o.done ? "✓ " : ""}${formatQty(o.picked)} מתוך ${formatQty(o.line.quantity)} · ${o.line.description}`); }
        goTo(o.line.line);
    }
  }, [goTo]);
  const onScan = useCallback((code: string) => { say(store.scan(code)); }, [store, say]);

  // Stable for the whole life of the screen, so PickLine's memo holds.
  const actions = useMemo<LineActions>(() => {
    const back = () => { if (window.matchMedia("(pointer: fine)").matches) wedge.current?.focus(); };
    return {
      mark: (line, state, qty, note) => { store.mark(line, state, qty, note); back(); },
      add: (line, units) => { store.addUnits(line, units); back(); },
      toggle: (line) => store.setActive(store.getSnapshot().active === line ? null : line),
      resolve: (line, choice) => store.resolve(line, choice),
      scan: onScan,
      scanField: (text) => say(store.scanFromField(text)),
    };
  }, [store, onScan, say]);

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
  const canPick = access.pick && !quote.is_cancelled && !quote.replaced_by;
  const c = data.correction;
  const missing = [...s.views.values()].filter((v) => v.state === "missing").length;
  const shown = onlyOpen && lines ? lines.filter((l) => { const v = s.views.get(l.line); return v && (v.state === null || v.state === "partial" || v.conflict || s.active === l.line); }) : lines;

  return (
    <div style={stack("0.75rem")}>
      <style>{CSS}</style>
      {from && <MovedNotice user={user} from={from} to={number} />}
      <header style={{ ...card, padding: "0.8rem", ...stack("0.4rem") }}>
        <h1 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.3rem", color: tokens.text, margin: 0, overflowWrap: "anywhere" }}>{quote.customer_name || "ללא שם"}</h1>
        <span style={muted}>הצעה {quote.number} · {formatQuoteDate(quote.doc_date)} {quote.doc_time?.slice(0, 5)} · <strong>{quote.amount === null ? "" : ils(quote.amount)}</strong></span>
        {quote.phone && <a href={`tel:${quote.phone}`} style={{ color: tokens.accent, fontFamily: tokens.assistant, minHeight: 44, display: "inline-flex", alignItems: "center", width: "fit-content" }}><bdi dir="ltr">{quote.phone}</bdi></a>}
        {quote.comments && <p style={{ ...muted, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{quote.comments}</p>}
        <div style={{ ...row, gap: "0.35rem" }}>
          <PickPill status={quote.pick_status} />
          {quote.is_cancelled && <Pill tone="bad">בוטלה</Pill>}
          {quote.is_closed && <Pill tone="neutral">סגורה</Pill>}
          {quote.lock_name && <Pill tone="warn">בעריכה אצל {quote.lock_name}</Pill>}
        </div>
        {quote.replaces && <span style={muted}>מחליפה את הצעה {quote.replaces}.</span>}
        {quote.replaced_by && <Notice tone="info">ההצעה הוחלפה ב-{quote.replaced_by}. <button type="button" onClick={() => navigate({ q: quote.replaced_by })} style={smallBtn}>להצעה {quote.replaced_by}</button></Notice>}
        {live === "loading" && <p role="status" style={muted}>בודק מול רווחית…</p>}
        {live === "failed" && liveErr && (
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
        {access.correct && !quote.is_cancelled && !quote.replaced_by && (
          <>
            <button type="button" data-testid="q-edit" disabled={correctable?.ok === false} onClick={() => navigate({ q: number, view: "edit", c: c?.status === "draft" ? c.id : null })}
              style={{ ...choiceBtn(false), minHeight: 50, color: tokens.accent, opacity: correctable?.ok === false ? 0.5 : 1 }}>תיקון ההצעה</button>
            {correctable?.ok === false && <p style={{ ...muted, color: TONE.warn.fg }}>אי אפשר לתקן כאן: {correctable.reason || "ההצעה לא מתאימה לתיקון."}</p>}
          </>
        )}
      </header>

      {data.alerts.map((a) => <Notice key={a.id} tone="bad" alert>{a.message}</Notice>)}
      <DroppedMarks marks={dropped} products={data.products} onDismiss={() => setDropped([])} />
      <FailedMarks failed={s.failed} onDismiss={() => store.dismissFailed()} />
      {s.unsaved && <Notice tone="bad" alert>הדפדפן לא שומר סימונים במכשיר. אל תסגרו את הדף עד שהכול נשלח.</Notice>}

      <div className="kt-q-sticky" ref={bar} style={{ background: "#fff", border: `1px solid ${tokens.border}`, borderRadius: 14, padding: "0.55rem 0.6rem", boxShadow: "0 6px 16px rgba(26,23,48,0.10)", ...stack("0.4rem") }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.6rem" }}>
          <strong data-testid="q-progress" aria-label={`טופלו ${s.handled} מתוך ${s.total} שורות`} style={{ fontFamily: tokens.rubik, fontSize: "1.15rem", color: tokens.text }}><bdi dir="ltr">{s.handled}/{s.total}</bdi></strong>
          <div aria-hidden="true" style={{ flex: 1, height: 8, borderRadius: 99, background: tokens.surface, overflow: "hidden" }}>
            <div style={{ width: `${s.total ? (s.handled / s.total) * 100 : 0}%`, height: "100%", background: TONE.ok.fg }} />
          </div>
          {missing > 0 && <span style={{ ...muted, color: TONE.bad.fg, fontWeight: 700 }}>{missing === 1 ? "שורה אחת חסרה" : `${missing} חסרים`}</span>}
        </div>
        {s.waiting > 0 && (
          <div role="status" data-testid="q-waiting" style={{ ...muted, color: s.conflicts || s.stuck ? TONE.bad.fg : TONE.warn.fg, fontWeight: 700 }}>
            {s.waiting - s.conflicts > 0 && `${countHe(s.waiting - s.conflicts, "סימון אחד ממתין", "סימונים ממתינים")} לשליחה${s.stuck ? " (אין חיבור, ננסה שוב לבד)" : ""}`}
            {s.conflicts > 0 && `${s.waiting > s.conflicts ? ". " : ""}${countHe(s.conflicts, "סימון אחד מחכה", "סימונים מחכים")} להחלטה שלך`}
          </div>
        )}
        {canPick && lines && (
          <>
            <div style={{ display: "flex", gap: "0.45rem", alignItems: "end" }}>
              <div className="kt-q-scan" style={{ flex: 1, minWidth: 0 }}><WedgeInput ref={wedge} onScan={onScan} listenGlobally={!camera} /></div>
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
      </div>

      {s.choices[0] && lines && (
        <Chooser code={s.choices[0].code} count={s.choices[0].count} options={s.choices[0].lines.map((n) => lines.find((l) => l.line === n)).filter((l): l is QuoteLine => !!l)}
          store={store} onDone={say} />
      )}
      {camera && (
        <Scanner onDetected={(code) => { setCamera(false); onScan(code); }}
          onClose={(e) => { setCamera(false); if (e) setScanMsg((m) => ({ tone: "warn", text: e, no: (m?.no ?? 0) + 1 })); }} />
      )}

      {!lines ? (
        live === "failed" ? <ErrorBox text="שורות ההצעה עוד לא נטענו מרווחית." onRetry={() => { setLive("loading"); void loadLive(); }} /> : <p role="status" style={muted}>טוען את השורות…</p>
      ) : (
        <>
          <button type="button" aria-pressed={onlyOpen} onClick={() => setOnlyOpen(!onlyOpen)} style={{ ...choiceBtn(onlyOpen), minHeight: 44 }}>{onlyOpen ? "להציג את כל השורות" : "רק מה שנשאר"}</button>
          <ul data-testid="q-lines" style={{ ...stack("0.55rem"), margin: 0, padding: 0 }}>
            {shown!.map((l) => (
              <PickLine key={l.line} l={l} product={data.products[String(l.item_id)]} view={s.views.get(l.line) ?? UNMARKED} active={s.active === l.line} canPick={canPick} actions={actions} />
            ))}
          </ul>
          {onlyOpen && !shown!.length && <p style={muted}>כל השורות טופלו.</p>}
        </>
      )}

      {access.pick && <QuoteNote store={store} text={s.note.text} pending={s.note.pending} theirs={s.note.conflict?.theirs.note ?? null} canEdit={canPick} />}
      {canPick && <StatusButtons store={store} number={number} status={quote.pick_status} left={s.total - s.handled} />}
      <History events={data.events} />
    </div>
  );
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
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 900, background: "rgba(10,8,20,0.45)", display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
      <div role="dialog" aria-modal="true" aria-label="בחירת שורה" data-testid="q-chooser" style={{ width: "min(100%, 600px)", maxHeight: "75vh", overflowY: "auto", background: "#fff", borderRadius: "18px 18px 0 0", padding: "1rem", boxSizing: "border-box", ...stack("0.55rem") }}>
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

function QuoteNote({ store, text, pending, theirs, canEdit }: { store: PickStore; text: string; pending: boolean; theirs: string | null; canEdit: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <section aria-label="הערה להצעה" style={{ ...card, padding: "0.8rem", ...stack("0.5rem") }}>
      <h2 style={h2}>הערה להצעה</h2>
      {theirs !== null && (
        <div role="alert" style={{ ...toneBox("warn"), ...stack("0.4rem") }}>
          <strong>מישהו שינה את ההערה בינתיים.</strong>
          <span style={{ whiteSpace: "pre-wrap" }}>אצלך: {text || "ריק"}</span>
          <span style={{ whiteSpace: "pre-wrap" }}>בשרת: {theirs || "ריק"}</span>
          <div style={row}>
            <button type="button" onClick={() => store.resolve(NOTE_LINE, "mine")} style={smallBtn}>לשמור את שלי</button>
            <button type="button" onClick={() => store.resolve(NOTE_LINE, "theirs")} style={smallBtn}>להשאיר את שבשרת</button>
          </div>
        </div>
      )}
      {draft === null ? (
        <>
          {text && <p style={{ ...muted, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{text}</p>}
          {pending && <p style={{ ...muted, color: TONE.warn.fg }}>ממתין לשליחה</p>}
          {canEdit && <button type="button" onClick={() => setDraft(text)} style={{ ...smallBtn, justifySelf: "start" }}>{text ? "עריכת ההערה" : "הוספת הערה"}</button>}
        </>
      ) : (
        <>
          <textarea data-testid="q-note" aria-label="הערה להצעה" value={draft} onChange={(e) => setDraft(e.target.value)} rows={3} maxLength={10000} style={{ ...field, resize: "vertical" }} />
          <div style={row}>
            <button type="button" onClick={() => { if (normText(draft) !== normText(text)) store.setNote(draft); setDraft(null); }} style={smallBtn}>שמירה</button>
            <button type="button" onClick={() => setDraft(null)} style={smallBtn}>ביטול</button>
          </div>
        </>
      )}
    </section>
  );
}

function StatusButtons({ store, number, status, left }: { store: PickStore; number: number; status: PickStatus; left: number }) {
  const [busy, setBusy] = useState<PickStatus | null>(null);
  const [err, setErr] = useState("");
  const set = async (next: PickStatus) => {
    if (busy || next === status) return;
    if (next !== "new" && next !== "picking" && left > 0 && !window.confirm(`${left === 1 ? "נשארה שורה אחת שלא סומנה" : `נשארו ${left} שורות שלא סומנו`}. לשנות ל"${PICK_LABEL[next]}"?`)) return;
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
          <button key={p} type="button" aria-pressed={status === p} disabled={busy !== null} onClick={() => void set(p)} style={choiceBtn(status === p, "ok")}>{busy === p ? "שומר…" : PICK_LABEL[p]}</button>
        ))}
      </div>
      {err && <p role="alert" style={toneBox("bad")}>{err}</p>}
    </section>
  );
}

const EVENT_HE: Record<string, string> = {
  line_marked: "שורה סומנה", line_cleared: "סימון נוקה", marks_dropped: "סימונים נמחקו כי ההצעה השתנתה", return_to_shelf: "להחזיר למדף", pick_status: "שינוי מצב", note: "ההערה שונתה",
  created: "תיקון נפתח", saved: "תיקון נשמר", rebased: "התיקון הועבר לגרסה החדשה", submitted: "נשלח לאישור", approved: "אושר", rejected: "הוחזר לתיקון", reopened: "נפתח שוב לעריכה",
  approval_withdrawn: "האישור בוטל", cancelled: "התיקון בוטל", retried: "ניסיון נוסף", sending: "נשלח לרווחית", status_changed: "מצב התיקון השתנה", done: "הושלם", alert_raised: "התראה", alert_resolved: "ההתראה טופלה",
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
