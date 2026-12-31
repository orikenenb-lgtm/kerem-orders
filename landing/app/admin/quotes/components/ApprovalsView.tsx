"use client";

// For whoever approves: what waits, what is on its way to Rivhit, what went
// wrong, and the red button that stops all sending.
//
// Opening an item reads its source from Rivhit first, so a quote that changed
// meanwhile is seen before the approval and not after it.

import { useCallback, useEffect, useRef, useState } from "react";
import { ils, tokens } from "../../../../lib/ui";
import { featureFlags } from "../../../../lib/featureFlags";
import { formatWhen } from "../../../../lib/inventory";
import {
  correctionStatusLabel, openPairText, quoteErrorText, SENDING_OFF_TEXT,
  type Correction, type CorrectionGet, type CorrectionStatus, type LiveQuote, type QuoteAlert, type QuoteError, type QuoteEvent, type QuoteResult, type Tone,
} from "../../../../lib/quotes";
import {
  approveCorrection, cancelCorrection, fetchCorrection, fetchDetails, fetchPending, fetchQuote, rejectCorrection, reopenCorrection, resolveAlert, resolveCorrection, retryCorrection, sendCorrection, stopSending,
  type ApprovalsViewProps, type Navigate, type NavTarget, type PendingList, type ResolveOutcome, type SendAnswer, type SendingStatus, type ViewProps,
} from "./api";
import DiffTable, { CommentsDiff, ReviewWarnings } from "./DiffTable";
import { approvedBy, CorrectionPill, ErrorBox, notAllowedText, Notice, Pill } from "./StatusBits";
import { bigBtn, card, field, h2, labelStyle, muted, row, smallBtn, stack, TONE } from "./styles";

const ffFast = featureFlags.ff_staff_fast;
const POLL_MS = 20_000;

/** The engine's codes, for people. Text after the colon is Rivhit's or ours. `isNew` = a new quote, which corrects nothing. */
export function lastErrorText(raw: string | null | undefined, isNew = false): string | null {
  if (!raw) return null;
  const at = raw.indexOf(":");
  const code = at < 0 ? raw : raw.slice(0, at);
  const rest = at < 0 ? "" : raw.slice(at + 1).trim();
  const more = rest ? ` ${rest}` : "";
  switch (code) {
    case "SENDING_OFF": return `השליחה לרווחית כבויה, או שהלקוח לא ברשימת הלקוחות המותרים. ${isNew ? "ההצעה ממתינה" : "התיקון ממתין"}.`;
    case "RIVHIT_UNREACHABLE": return "רווחית לא ענתה.";
    case "RIVHIT_REFUSED": return `רווחית סירבה ליצור את ההצעה.${more}`;
    case "PREFLIGHT": return `אי אפשר להעתיק את ההצעה הזאת.${more}`;
    case "CUSTOMER_MISMATCH": return "הלקוח בתיקון שונה מהלקוח בהצעה.";
    case "TOO_LARGE": return "ההצעה גדולה מדי לשליחה אחת.";
    case "TOTAL_MISMATCH": return "הסכום שחושב לא שווה לסכום שאושר, ולכן לא נשלח כלום.";
    case "SOURCE_CHANGED": return "ההצעה השתנתה ברווחית אחרי שהתיקון הוכן.";
    case "SOURCE_CLOSED": return "ההצעה נסגרה ברווחית.";
    case "SOURCE_CANCELLED": return "ההצעה בוטלה ברווחית.";
    case "SOURCE_UNFINISHED": return "ההצעה הזאת נוצרה מתיקון אחר שעוד לא הסתיים. קודם מסיימים אותו, ואז מנסים שוב.";
    case "NEW_CHANGED": return "ההצעה הישנה כבר בוטלה, אבל ההצעה החדשה ברווחית לא זהה למה שאושר. מישהו שינה או ביטל אותה. בדקו אותה ברווחית.";
    case "NEW_TIMEOUT": return "לא התקבלה תשובה מרווחית, ולא ברור אם ההצעה החדשה נוצרה.";
    case "DUPLICATE_REF": return "רווחית אומרת שההצעה כבר נשלחה, אבל היא לא נמצאה בחיפוש.";
    case "SEVERAL_FOUND": return isNew ? "ההצעה החדשה נמצאה ברווחית כמה פעמים." : "נמצאו ברווחית כמה הצעות מאותו תיקון.";
    case "COMPARE_DIFF": return `ההצעה החדשה ברווחית לא זהה למה שאושר${isNew ? "" : ", ולכן ההצעה הישנה לא בוטלה"}.`;
    case "PROOF_MISMATCH": return "חסרים נתוני השליחה, ולכן המערכת לא ממשיכה לבד.";
    case "CANCEL_REFUSED": return `רווחית סירבה לבטל את ההצעה הישנה.${more}`;
    case "CANCEL_FAILED": return "רווחית לא אישרה שההצעה הישנה בוטלה.";
    case "CANCEL_WAIT": return "ביקשנו מרווחית לבטל את ההצעה הישנה, ועוד לא ברור אם זה קרה. מחכים 2 דקות ובודקים שוב, כדי לא לבטל פעמיים.";
    default: return "השליחה נתקלה בבעיה.";
  }
}
const isSourceError = (e: string | null) => /^SOURCE_/.test(e ?? "");
const isOff = (s: SendingStatus) => !s.writes_enabled || s.env_off;
const lacksPrice = (c: Correction) => c.lines.some((l) => l.price_source === "missing");
const isNewQuote = (c: Correction) => c.kind === "new";
/** Approved, sending is on, and it still waits: the customer is not on the list of the pilot. */
const waitsForList = (c: Correction, sending: SendingStatus | null) => c.status === "approved" && c.customer_allowed === false && !(sending && isOff(sending));
/** The engine's reason in words. SENDING_OFF has two causes: where this screen knows which one it is, it says that one. */
function whyText(raw: string | null | undefined, c: Correction, sending: SendingStatus | null): string | null {
  if (raw === "SENDING_OFF" && sending && isOff(sending)) return `${SENDING_OFF_TEXT}.`;
  if (raw === "SENDING_OFF" && c.customer_allowed === false) return notAllowedText(isNewQuote(c));
  return lastErrorText(raw, isNewQuote(c));
}

/** Why the source can no longer be corrected at all. Then updating the correction cannot help. */
function deadSource(d: LiveQuote): { text: string; go?: { label: string; to: NavTarget } } | null {
  const q = d.quote.quote;
  if (q.replaced_by) return { text: `הצעה ${q.number} כבר הוחלפה בהצעה ${q.replaced_by}.`, go: { label: `להצעה ${q.replaced_by}`, to: { q: q.replaced_by } } };
  if (q.is_cancelled) return { text: `הצעה ${q.number} בוטלה ברווחית.` };
  if (q.is_closed) return { text: `הצעה ${q.number} נסגרה ברווחית.` };
  if (q.made_by) return { text: openPairText(q) ?? "", go: { label: "לתיקון שיצר אותה", to: { view: "approvals", c: q.made_by.id } } };
  return d.correctable?.ok === false ? { text: `אי אפשר לתקן את הצעה ${q.number}: ${d.correctable.reason ?? "היא לא מתאימה לתיקון"}.` } : null;
}

const GROUPS: { id: string; title: string; has: CorrectionStatus[] }[] = [
  { id: "waiting", title: "ממתינים לאישור", has: ["submitted"] },
  { id: "problems", title: "דורשים טיפול", has: ["needs_attention", "created", "failed"] },
  { id: "sending", title: "בדרך לרווחית", has: ["approved", "sending", "unknown"] },
];

const nameOf = (c: Correction) => (isNewQuote(c) ? "הצעה חדשה" : `תיקון להצעה ${c.source_number}`);

export default function ApprovalsView({ correctionId, onPending, ...common }: ApprovalsViewProps) {
  if (correctionId) return <Item key={correctionId} id={correctionId} {...common} onPending={onPending} />;
  return <Pending {...common} onPending={onPending} />;
}

// ---------------------------------------------------------------- the list --

function Pending({ access, navigate, sending, refreshSending, onPending }: ViewProps & Pick<ApprovalsViewProps, "onPending">) {
  const [data, setData] = useState<PendingList | null>(null);
  const [err, setErr] = useState<QuoteError | null>(null);
  const [no, setNo] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () => {
      void fetchPending().then((r) => { if (!live) return; if (r.ok) { setData(r.data); onPending(r.data); setErr(null); } else setErr(r.err); });
      // The red button depends on it, and someone else may turn the sending on at any moment. Second in line: until it is known the button is there.
      setTimeout(() => void refreshSending(), 0);
    };
    load();
    const again = () => { if (document.visibilityState === "visible") load(); };
    const t = setInterval(again, POLL_MS);
    window.addEventListener("focus", again);
    return () => { live = false; clearInterval(t); window.removeEventListener("focus", again); };
  }, [no, refreshSending, onPending]);
  const reload = () => setNo((n) => n + 1);

  return (
    <div style={stack("0.9rem")} data-testid="q-approvals">
      {/* Hidden only when a fresh answer says that nothing is sent. Not known = shown. */}
      {access.stop && <StopAll on={!sending || !isOff(sending)} onStopped={reload} />}
      {err && <ErrorBox text={quoteErrorText(err)} onRetry={reload} />}
      {!data && !err && <p role="status" style={muted}>טוען…</p>}
      {data && data.alerts.length > 0 && (
        <section aria-label="התראות" style={stack("0.5rem")}>
          <h2 style={h2}>התראות ({data.alerts.length})</h2>
          {data.alerts.map((a) => <Alert key={a.id} a={a} navigate={navigate} onDone={reload} />)}
        </section>
      )}
      {data && GROUPS.map((g) => {
        // Two open quotes first: every hour they stay open someone may deliver both.
        const rows = data.corrections.filter((c) => g.has.includes(c.status)).sort((a, b) => Number(b.two_open) - Number(a.two_open));
        if (!rows.length && g.id !== "waiting") return null;
        return (
          <section key={g.id} aria-label={g.title} data-testid={`q-group-${g.id}`} style={stack("0.5rem")}>
            <h2 style={h2}>{g.title} ({rows.length})</h2>
            {!rows.length && <p style={muted}>אין תיקונים שממתינים לאישור.</p>}
            {rows.map((c) => (
              <a key={c.id} href={`?view=approvals&c=${c.id}`} data-testid={`q-pending-${c.id}`} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); navigate({ view: "approvals", c: c.id }); }}
                style={{ ...card, padding: "0.75rem 0.85rem", textDecoration: "none", color: tokens.text, ...(c.two_open ? { border: `1px solid ${TONE.bad.fg}`, background: TONE.bad.bg } : {}), ...stack("0.3rem") }}>
                <span style={{ ...row, justifyContent: "space-between" }}>
                  <strong style={{ fontFamily: tokens.rubik }}>{nameOf(c)}</strong>
                  <span style={{ fontFamily: tokens.rubik, fontWeight: 700 }}>{c.total_nis === null ? "" : ils(c.total_nis)}</span>
                </span>
                <span style={{ ...muted, overflowWrap: "anywhere" }}>{c.customer_name} · {c.created_name || "ללא שם"} · {formatWhen(c.submitted_at ?? c.created_at)}</span>
                <span style={{ ...row, gap: "0.35rem" }}>
                  <CorrectionPill status={c.status} />
                  {c.two_open && <Pill tone="bad">שתי הצעות פתוחות{c.source_number ? `: ${c.source_number} ו-${c.new_number}` : ""}</Pill>}
                  {lacksPrice(c) && <Pill tone="warn">חסר מחיר</Pill>}
                </span>
                {waitsForList(c, sending) ? <span style={muted}>{notAllowedText(isNewQuote(c))}</span>
                  : c.last_error && c.status !== "submitted" && <span style={{ ...muted, color: g.id === "problems" ? TONE.bad.fg : tokens.body }}>{whyText(c.last_error, c, sending)}</span>}
              </a>
            ))}
          </section>
        );
      })}
    </div>
  );
}

function StopAll({ on, onStopped }: { on: boolean; onStopped: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (!on) return null; // already off: the page says so at the top
  const stop = async () => {
    setBusy(true);
    setErr("");
    const r = await stopSending(reason.trim() || "עצירה ממסך האישורים");
    setBusy(false);
    if (!r.ok) { setErr(`השליחה לא נעצרה. ${quoteErrorText(r.err)}`); return; }
    setOpen(false);
    onStopped();
  };
  const red = { ...smallBtn, minHeight: 52, background: TONE.bad.fg, color: "#fff", border: "none" };
  return open ? (
    <section aria-label="עצירת כל השליחות" style={{ ...card, borderColor: TONE.bad.fg, padding: "0.8rem", ...stack("0.5rem") }}>
      <p style={{ ...muted, color: tokens.text }}>שום הצעה לא תישלח ולא תבוטל ברווחית עד שהבעלים ידליק את השליחה שוב. התיקונים נשמרים.</p>
      <label style={labelStyle}>למה עוצרים? (לא חובה)<input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} style={field} /></label>
      {err && <Notice tone="bad" alert>{err}</Notice>}
      <div style={row}>
        <button type="button" data-testid="q-stop-confirm" disabled={busy} onClick={() => void stop()} style={red}>{busy ? "עוצר…" : "כן, לעצור עכשיו"}</button>
        <button type="button" disabled={busy} onClick={() => setOpen(false)} style={{ ...smallBtn, minHeight: 52 }}>חזרה</button>
      </div>
    </section>
  ) : <button type="button" data-testid="q-stop-all" onClick={() => setOpen(true)} style={red}>עצירת כל השליחות</button>;
}

function Alert({ a, navigate, onDone }: { a: QuoteAlert; navigate: Navigate; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const done = async () => {
    setBusy(true);
    setErr("");
    const r = await resolveAlert(a.id, note.trim());
    setBusy(false);
    if (r.ok) onDone(); else setErr(quoteErrorText(r.err));
  };
  return (
    <div data-testid={`q-alert-${a.id}`} style={{ ...card, padding: "0.75rem 0.85rem", borderColor: TONE.bad.line, background: TONE.bad.bg, ...stack("0.5rem") }}>
      <strong style={{ fontFamily: tokens.assistant, color: TONE.bad.fg, overflowWrap: "anywhere" }}>{a.message}</strong>
      <span style={muted}>{formatWhen(a.at)}</span>
      <Diffs detail={a.detail} was={a.kind === "source_changed_late" ? "היה" : "אושר"} />
      <label style={labelStyle}>מה עשיתם? (לא חובה)<input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} style={field} /></label>
      {err && <Notice tone="bad" alert>{err}</Notice>}
      <div style={row}>
        <button type="button" disabled={busy} onClick={() => void done()} style={smallBtn}>{busy ? "שומר…" : "טופל"}</button>
        {a.quote_number && <button type="button" onClick={() => navigate({ q: a.quote_number, old: true })} style={smallBtn}>להצעה {a.quote_number}</button>}
        {a.correction_id && <button type="button" onClick={() => navigate({ view: "approvals", c: a.correction_id })} style={smallBtn}>לתיקון</button>}
      </div>
    </div>
  );
}

const FIELD: Record<string, string> = {
  customer_id: "לקוח", customer_name: "שם הלקוח", agent_id: "סוכן", sort_code: "קוד מיון", price_include_vat: "כולל מע״מ", comments: "הערות", order: "מספר הזמנה", document_total: "סה״כ", line_count: "מספר השורות",
  item_id: "פריט", quantity: "כמות", price_nis: "מחיר", bruto_price_nis: "מחיר לפני הנחה", description: "תיאור", storage_id: "מחסן", total_line: "סה״כ לשורה", is_cancelled: "מבוטלת", is_closed: "סגורה", document_number: "מספר הצעה",
};
const plain = (v: unknown, field = "") => (v === "true" || v === true ? "כן" : v === "false" || v === false ? "לא" : v === "" || v === null || v === undefined ? "ריק"
  : /_nis$|total/.test(field) && Number.isFinite(Number(v)) ? ils(Number(v)) : String(v));

/** What differs between the approved content (or what it was before) and the document in Rivhit. */
function Diffs({ detail, was = "אושר" }: { detail: Record<string, unknown> | null; was?: string }) {
  const diffs = Array.isArray(detail?.diffs) ? (detail.diffs as { field?: string; line?: number; expected?: unknown; actual?: unknown }[]) : [];
  if (!diffs.length) return null;
  const count = Number(detail?.count) || diffs.length;
  return (
    <details>
      <summary style={{ ...muted, minHeight: 44, lineHeight: "44px", cursor: "pointer", fontWeight: 700 }}>מה שונה ({count})</summary>
      <ul style={{ margin: 0, paddingInlineStart: "1.1rem" }}>
        {diffs.map((d, i) => <li key={i} style={{ ...muted, overflowWrap: "anywhere" }}>{d.line ? `שורה ${d.line}, ` : ""}{FIELD[d.field ?? ""] ?? d.field}: {was} {plain(d.expected, d.field)}, ברווחית {plain(d.actual, d.field)}</li>)}
      </ul>
    </details>
  );
}

// ----------------------------------------------------------------- one item --

/** `why` = the engine's reason. It is said once, here or in the box above. */
type Said = { tone: Tone; text: string; why?: string | null };
type Busy = "" | "approve" | "send" | "reject" | "withdraw" | "cancel" | "retry" | "resolve" | "reopen";

function Item({ id, navigate, sending, refreshSending, onPending }: ViewProps & Pick<ApprovalsViewProps, "onPending"> & { id: string }) {
  const [g, setG] = useState<CorrectionGet | null>(null);
  const [err, setErr] = useState<QuoteError | null>(null);
  /** The source as Rivhit has it now, or why it could not be read. */
  const [src, setSrc] = useState<{ live: LiveQuote | null; err: QuoteError | null } | null>(null);
  const [diff, setDiff] = useState<QuoteEvent | null>(null);
  const [busy, setBusy] = useState<Busy>("");
  const [said, setSaid] = useState<Said | null>(null);
  const [panel, setPanel] = useState<"" | "reject" | "resolve">("");
  /** Rivhit says the new quote exists and we did not find it: only a person who looked there may close this. */
  const [askSearched, setAskSearched] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // The page changes its height with every answer, so the message is brought into view.
  const answer = useRef<HTMLDivElement>(null);
  const sendingNow = busy === "send";
  useEffect(() => { if (said || sendingNow) answer.current?.scrollIntoView({ block: "nearest" }); }, [said, sendingNow]);

  const load = useCallback(async (live: boolean) => {
    setTimeout(() => void refreshSending(), 0); // second in line
    const r = await fetchCorrection(id);
    if (!alive.current) return;
    if (!r.ok) { setErr(r.err); return; }
    const c = r.data.correction;
    let fresh = r.data;
    if (live && c.source_number !== null && !["done", "cancelled"].includes(c.status)) {
      // He reads it while Rivhit is being asked. The buttons appear only after the check: nothing moves under his finger.
      if (ffFast) setG(r.data);
      const d = await fetchDetails(c.source_number);
      if (!alive.current) return;
      // The answer above may have been given before the cache learned of a change.
      const again = await fetchCorrection(id);
      if (!alive.current) return;
      if (again.ok) fresh = again.data;
      setSrc(d.ok ? { live: d.data, err: null } : { live: null, err: d.err });
    } else if (live) setSrc({ live: null, err: null });
    setErr(null);
    setG(fresh);
    // The number on the tab follows at once what is known here, without another question to the server.
    onPending((old) => (old?.corrections.some((x) => x.id === id && x.version < fresh.correction.version)
      ? { ...old, corrections: old.corrections.map((x) => (x.id === id ? fresh.correction : x)) } : old));
    if (["COMPARE_DIFF", "NEW_CHANGED"].includes(fresh.correction.last_error ?? "") && fresh.correction.new_number) {
      const q = await fetchQuote(fresh.correction.new_number);
      if (alive.current && q.ok) setDiff(q.data.events.find((e) => e.kind === "compare_diff" && e.correction_id === id) ?? null);
    }
  }, [id, refreshSending, onPending]);
  useEffect(() => { void Promise.resolve().then(() => load(true)); }, [load]);

  // While the server works on it, show how it goes on.
  const st = g?.correction.status;
  const moving = st === "sending" || st === "approved" || st === "unknown" || st === "created";
  useEffect(() => {
    if (!moving || busy) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(false); }, 10_000);
    return () => clearInterval(t);
  }, [moving, busy, load]);

  if (!g) return err ? <ErrorBox text={quoteErrorText(err)} onRetry={() => { setErr(null); void load(true); }} /> : <p role="status" style={muted}>טוען ובודק מול רווחית…</p>;
  const c = g.correction;
  const isNew = isNewQuote(c);
  const off = !!sending && isOff(sending);
  const missing = lacksPrice(c);
  const hasDoc = ["unknown", "created", "needs_attention"].includes(c.status);
  const dead = src?.live && ["draft", "submitted", "failed", "rejected"].includes(c.status) ? deadSource(src.live) : null;
  /** The quote moved on, but the correction can still be brought up to date. */
  const changed = !!src && g.source_changed && !dead;

  const act = async (what: Busy, fn: () => Promise<Said | null>) => {
    if (busy) return;
    setBusy(what);
    setSaid(null);
    const s = await fn();
    if (!alive.current) return;
    await load(false);
    if (!alive.current) return;
    if (s) setSaid(s);
    setBusy("");
  };
  const simple = (what: Busy, call: () => Promise<QuoteResult<unknown>>, ok: string) => act(what, async () => {
    const r = await call();
    if (r.ok) { setPanel(""); return { tone: "ok", text: ok }; }
    return { tone: "bad", text: quoteErrorText(r.err) };
  });

  const sent = (r: QuoteResult<SendAnswer>): Said => {
    if (!r.ok) {
      return r.err.code === "NETWORK" || r.err.code === "SERVER"
        ? { tone: "warn", text: "לא קיבלנו תשובה, אבל המערכת ממשיכה לשלוח לבד. המצב מתעדכן כאן." } : { tone: "bad", text: quoteErrorText(r.err) };
    }
    const why = whyText(r.data.last_error, c, sending);
    switch (r.data.status) {
      case "done": return { tone: "ok", text: isNew ? `✓ ההצעה נוצרה ברווחית. המספר: ${r.data.new_number}.` : `✓ הושלם. ההצעה החדשה ברווחית: ${r.data.new_number}. הישנה בוטלה.` };
      case "approved": return { tone: "warn", text: "האישור שמור.", why: why ?? (off ? `${SENDING_OFF_TEXT}.` : null) };
      case "failed": return { tone: "bad", text: "השליחה נכשלה ולא נוצר מסמך.", why };
      // Nobody has to do anything yet: the next run goes on by itself. Told to "take care of it", he would cancel by hand, and we would cancel a second time.
      case "created": return { tone: "warn", text: isNew ? "ההצעה החדשה קיימת ברווחית, והבדיקה שלה עוד לא הסתיימה." : "ההצעה החדשה קיימת, והישנה עוד פתוחה.", why };
      case "needs_attention": return { tone: "bad", text: "ההצעה דורשת טיפול.", why };
      default: return { tone: "warn", text: "השליחה עוד בדרך. המצב מתעדכן כאן.", why };
    }
  };
  const approve = () => act("approve", async () => {
    if (off) {
      // The button said "will be sent later". When that is not true any more, he decides again.
      const now = await refreshSending();
      if (!now) return { tone: "bad", text: "לא הצלחנו לבדוק אם השליחה לרווחית דולקת. נסו שוב." };
      if (!isOff(now)) return { tone: "warn", text: "עוד לא אושר: השליחה לרווחית הודלקה בינתיים. לחיצה נוספת תאשר ותשלח מיד." };
    }
    const r = await approveCorrection(c.id, c.version);
    if (!r.ok) return { tone: "bad", text: quoteErrorText(r.err) };
    if (alive.current) setBusy("send");
    return sent(await sendCorrection(c.id));
  });
  const retry = () => act("retry", async () => {
    const r = await retryCorrection(c.id, c.version);
    if (!r.ok) return { tone: "bad", text: quoteErrorText(r.err) };
    if (alive.current) setBusy("send");
    return sent(await sendCorrection(c.id));
  });
  const openEdit = () => navigate(isNew ? { view: "new", c: c.id } : { q: c.source_number, view: "edit", c: c.id });

  const cancel = () => {
    if (window.confirm("לבטל לגמרי? אי אפשר להחזיר אחרי ביטול.")) void simple("cancel", () => cancelCorrection(c.id, c.version), isNew ? "ההצעה בוטלה." : "בוטל.");
  };

  const isSource = isSourceError(c.last_error);
  const whyNow = c.status === "submitted" || c.status === "done" ? null : waitsForList(c, sending) ? notAllowedText(isNew) : whyText(c.last_error, c, sending);
  const again = c.attempts > 0 && c.status !== "needs_attention" && c.status !== "failed" ? ` ניסיון ${c.attempts} מתוך 5. ננסה שוב לבד.` : "";
  // Our cancel may still arrive. Rivhit takes a second one too, and then the old quote is cancelled twice.
  const handsOff = c.status === "created" && /^CANCEL_/.test(c.last_error ?? "") ? " בינתיים לא לבטל אותה ביד." : "";
  // The box stays when it says more than the answer below it.
  const errorBox = !!whyNow && (said?.why !== whyNow || !!again || !!handsOff || !!diff);
  const saidText = said && [said.text, errorBox && said.why === whyNow ? "" : said.why].filter(Boolean).join(" ");
  return (
    <div style={stack("0.75rem")} data-testid="q-item">
      <button type="button" onClick={() => navigate({ view: "approvals" })} style={{ ...smallBtn, justifySelf: "start" }}>לכל האישורים</button>
      <header style={{ ...card, padding: "0.8rem", ...stack("0.35rem") }}>
        <span style={{ ...row, justifyContent: "space-between" }}>
          <h2 style={h2}>{nameOf(c)}</h2>
          <CorrectionPill status={c.status} />
        </span>
        <strong style={{ fontFamily: tokens.assistant, color: tokens.text, overflowWrap: "anywhere" }}>{c.customer_name}</strong>
        <span style={muted}>הוכן על ידי: {c.created_name || "ללא שם"} · {formatWhen(c.submitted_at ?? c.created_at)}</span>
        {c.approved_name && <span style={muted}>{approvedBy(c.approved_name)} · {formatWhen(c.approved_at)}</span>}
        {c.reason && <span style={{ ...muted, color: tokens.text, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{isNew ? "הערה" : "סיבה"}: {c.reason}</span>}
        {c.reject_reason && c.status === "rejected" && <span style={muted}>סיבת ההחזרה: {c.reject_reason}</span>}
        {c.resolve_note && <span style={muted}>איך טופל: {c.resolve_note}</span>}
        <span style={row}>
          {c.source_number && <button type="button" onClick={() => navigate({ q: c.source_number, old: true })} style={smallBtn}>להצעה {c.source_number}</button>}
          {c.new_number && <button type="button" onClick={() => navigate({ q: c.new_number })} style={smallBtn}>להצעה החדשה {c.new_number}</button>}
        </span>
      </header>

      {c.two_open && !isNew && <Notice tone="bad" alert testId="q-two-open"><strong>שתי הצעות פתוחות: {c.source_number} ו-{c.new_number}.</strong> אל תספקו את שתיהן.</Notice>}
      {!hasDoc && src?.err && c.status === "submitted" && <Notice tone="warn">לא הצלחנו לבדוק את ההצעה מול רווחית עכשיו. {quoteErrorText(src.err)} לפני השליחה המערכת תבדוק שוב.</Notice>}
      {!hasDoc && src?.live?.stale && c.status === "submitted" && <Notice tone="warn">רווחית לא עונה עכשיו. אפשר לאשר כרגיל: לפני השליחה המערכת תבדוק שוב, וזה ייצא לבד כשהיא תחזור.</Notice>}
      {dead && (
        <Notice tone="bad" alert testId="q-source-dead">
          <strong>{dead.text}</strong> {src?.live?.quote.quote.made_by ? "אי אפשר לאשר את התיקון הזה לפני שההוא מסתיים." : "אין מה לשלוח, ולכן צריך לבטל את התיקון."}
          <span style={{ ...row, marginTop: "0.4rem" }}>
            {!src?.live?.quote.quote.made_by && <Act busy={busy} what="cancel" label="ביטול התיקון" testId="q-cancel-dead" onClick={cancel} />}
            {dead.go && <button type="button" onClick={() => navigate(dead.go!.to)} style={smallBtn}>{dead.go.label}</button>}
          </span>
        </Notice>
      )}
      {changed && ["submitted", "failed", "rejected"].includes(c.status) && (
        <Notice tone="bad" alert testId="q-source-changed">
          <strong>ההצעה השתנתה ברווחית.</strong> אי אפשר לאשר את התיקון כמו שהוא.
          <span style={{ ...row, marginTop: "0.4rem" }}><button type="button" onClick={openEdit} style={smallBtn}>עדכון התיקון לפי ההצעה המעודכנת</button></span>
        </Notice>
      )}
      {errorBox && !(dead && isSource) && (
        <Notice tone={hasDoc || c.status === "failed" ? "bad" : "warn"} testId="q-last-error">
          {whyNow}{again}{handsOff}
          <Diffs detail={hasDoc ? diff?.detail ?? null : null} />
        </Notice>
      )}
      {c.status === "unknown" && !c.last_error && <Notice tone="warn">{correctionStatusLabel(c.status)}. לא ברור עדיין אם ההצעה החדשה נוצרה.</Notice>}
      {off && c.status === "submitted" && !dead && <p style={muted}>השליחה כבויה: אחרי האישור {isNew ? "ההצעה תמתין" : "התיקון ימתין"} עד שידליקו אותה.</p>}

      {(c.status === "submitted" || c.status === "approved") && (
        <ReviewWarnings customer={g.customer} duplicateOf={g.duplicate_of} lines={c.lines} canPrice onOpenDuplicate={g.duplicate_of ? () => navigate({ view: "approvals", c: g.duplicate_of }) : undefined} />
      )}
      <DiffTable kind={c.kind} base={g.base_lines ?? []} lines={c.lines} products={g.products} />
      {src && <CommentsDiff kind={c.kind} before={!isNew && !g.source_changed && src.live ? String((src.live.quote.details as { comments?: unknown } | null)?.comments ?? src.live.quote.quote.comments ?? "") : null} after={c.comments} done={c.status === "done"} />}

      {/* Next to the buttons: after a long list of changes nobody sees the top of the page. */}
      <div ref={answer} style={{ ...stack("0.5rem"), scrollMargin: "110px 0 16px" }}>
        {said && <div role={said.tone === "bad" ? "alert" : "status"} data-testid="q-item-msg"><Notice tone={said.tone}>{saidText}</Notice></div>}
        {busy === "send" && <Notice tone="info">שולח לרווחית… זה יכול לקחת עד שתי דקות. אפשר לצאת מהמסך, השליחה תמשיך לבד.</Notice>}
      </div>
      {!src && <p role="status" style={muted}>טוען ובודק מול רווחית…</p>}
      {src && c.status === "submitted" && !changed && !dead && missing && (
        <button type="button" data-testid="q-set-price" disabled={!!busy} onClick={openEdit} style={bigBtn(!!busy)}>לקביעת המחיר החסר</button>
      )}
      {src && c.status === "submitted" && !changed && !dead && !missing && (
        <button type="button" data-testid="q-approve" disabled={!!busy} onClick={() => void approve()} style={bigBtn(!!busy)}>
          {busy === "approve" ? "מאשר…" : busy === "send" ? "שולח…" : off ? "אישור (יישלח כשהשליחה תודלק)" : "אישור ושליחה לרווחית"}
        </button>
      )}
      {src && <div style={row}>
        {c.status === "submitted" && (
          <>
            {!changed && !dead && !missing && <Act busy={busy} label="תיקון לפני האישור" onClick={openEdit} />}
            <Act busy={busy} label="החזרה לעובד" testId="q-reject-open" onClick={() => setPanel(panel === "reject" ? "" : "reject")} />
          </>
        )}
        {(c.status === "draft" || c.status === "rejected") && !changed && !dead && <Act busy={busy} label={isNew ? "פתיחת ההצעה" : "פתיחת התיקון"} testId="q-open-draft" onClick={openEdit} />}
        {(c.status === "approved" || c.status === "unknown" || c.status === "created") && (
          <Act busy={busy} what="send" label={c.status === "approved" ? "לשלוח עכשיו" : "לבדוק שוב עכשיו"} testId="q-send-now" onClick={() => void act("send", async () => sent(await sendCorrection(c.id)))} />
        )}
        {c.status === "approved" && (
          <Act busy={busy} what="withdraw" label="ביטול האישור" testId="q-withdraw" onClick={() => {
            if (window.confirm(`לבטל את האישור? ${isNew ? "ההצעה תחזור" : "התיקון יחזור"} להמתין לאישור.`)) void simple("withdraw", () => reopenCorrection(c.id, c.version), `האישור בוטל. ${isNew ? "ההצעה שוב ממתינה" : "התיקון שוב ממתין"} לאישור.`);
          }} />
        )}
        {/* A changed source with a document already made: trying again cannot help. */}
        {((c.status === "needs_attention" && !isSource) || (c.status === "failed" && !g.source_changed && !dead)) && <Act busy={busy} what="retry" label="לנסות שוב" testId="q-retry" onClick={() => void retry()} />}
        {c.status === "failed" && !g.source_changed && !dead && (
          <Act busy={busy} what="reopen" label="פתיחה לתיקון" testId="q-reopen-failed" onClick={() => void act("reopen", async () => {
            const r = await reopenCorrection(c.id, c.version);
            if (!r.ok) return { tone: "bad", text: quoteErrorText(r.err) };
            openEdit();
            return null;
          })} />
        )}
        {hasDoc && <Act busy={busy} label="טיפלתי ברווחית" testId="q-resolve-open" onClick={() => setPanel(panel === "resolve" ? "" : "resolve")} />}
        {["draft", "submitted", "approved", "failed", "rejected"].includes(c.status) && (
          <Act busy={busy} what="cancel" label={isNew ? "ביטול ההצעה" : "ביטול התיקון"} testId="q-cancel" onClick={cancel} />
        )}
      </div>}
      {panel === "reject" && c.status === "submitted" && <Reject busy={!!busy} onSend={(reason) => void simple("reject", () => rejectCorrection(c.id, reason, c.version), isNew ? "ההצעה הוחזרה לעובד." : "הוחזר לעובד.")} />}
      {panel === "resolve" && hasDoc && (
        <Resolve c={c} busy={busy === "resolve"} askSearched={askSearched} onSend={(outcome, text, searched) => void act("resolve", async () => {
          const r = await resolveCorrection(c.id, outcome, text, c.version, searched);
          if (!r.ok && r.err.detail?.confirm === "searched") setAskSearched(true);
          if (r.ok) { setPanel(""); return { tone: "ok", text: r.data.status === "done" ? "✓ נסגר. ההצעה החדשה היא התקפה." : outcome === "keep_old" ? "✓ נסגר. ההצעה הישנה היא התקפה." : isNew ? "✓ נסגר. אין הצעה חדשה." : "✓ נסגר. שתי ההצעות מבוטלות." }; }
          const side = (x: unknown) => { const s = x as { number?: number; live?: boolean } | null | undefined; return s?.number ? `הצעה ${s.number} ${s.live ? "פתוחה" : "מבוטלת"} ברווחית.` : ""; };
          return { tone: "bad", text: [quoteErrorText(r.err), r.err.code === "QUOTE_RESOLVE_MISMATCH" ? [side(r.err.detail?.source), side(r.err.detail?.new)].filter(Boolean).join(" ") : ""].filter(Boolean).join(" · ") };
        })} />
      )}
    </div>
  );
}

function Act({ busy, what = "", label, testId, onClick }: { busy: Busy; what?: Busy; label: string; testId?: string; onClick: () => void }) {
  return <button type="button" data-testid={testId} disabled={!!busy} onClick={onClick} style={{ ...smallBtn, opacity: busy ? 0.6 : 1 }}>{what && busy === what ? "רגע…" : label}</button>;
}

function Reject({ busy, onSend }: { busy: boolean; onSend: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  return (
    <section aria-label="החזרה לעובד" style={{ ...card, padding: "0.8rem", ...stack("0.5rem") }}>
      <label style={labelStyle}>מה צריך לתקן?<textarea data-testid="q-reject-reason" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} style={{ ...field, resize: "vertical" }} /></label>
      <button type="button" data-testid="q-reject-send" disabled={busy || !reason.trim()} onClick={() => onSend(reason.trim())} style={{ ...smallBtn, minHeight: 50, opacity: busy || !reason.trim() ? 0.5 : 1 }}>החזרה לעובד עם ההסבר</button>
    </section>
  );
}

function Resolve({ c, busy, askSearched, onSend }: { c: Correction; busy: boolean; askSearched: boolean; onSend: (outcome: ResolveOutcome, note: string, searched: boolean) => void }) {
  const [outcome, setOutcome] = useState<ResolveOutcome | "">("");
  const [text, setText] = useState("");
  const [searched, setSearched] = useState(false);
  const isNew = c.kind === "new";
  const newName = c.new_number ? `ההצעה החדשה (${c.new_number})` : "ההצעה החדשה";
  const options: { v: ResolveOutcome; label: string; help: string }[] = isNew ? [
    { v: "keep_new", label: `${newName} נשארת`, help: "היא קיימת ברווחית והיא תקינה." },
    { v: "none", label: "אין הצעה חדשה", help: "היא לא נוצרה, או שביטלתם אותה ברווחית." },
  ] : [
    { v: "keep_new", label: `${newName} נשארת`, help: `קודם מבטלים ברווחית את הצעה ${c.source_number}.` },
    { v: "keep_old", label: `ההצעה הישנה (${c.source_number}) נשארת`, help: "קודם מבטלים ברווחית את ההצעה החדשה, אם היא נוצרה." },
    { v: "none", label: "אף אחת לא נשארת", help: "שתיהן מבוטלות ברווחית. אם הלקוח צריך הצעה, עושים חדשה." },
  ];
  const needSearch = askSearched && !c.new_number && outcome !== "" && outcome !== "keep_new";
  const ready = outcome !== "" && text.trim() !== "" && !busy && (!needSearch || searched);
  return (
    <section aria-label="טיפול ידני" data-testid="q-resolve" style={{ ...card, padding: "0.8rem", ...stack("0.6rem") }}>
      <h2 style={h2}>איזו הצעה נשארת?</h2>
      <p style={muted}>קודם מסדרים ברווחית, ואז מסמנים כאן. המערכת בודקת שזה באמת המצב, ולא משנה כלום ברווחית.</p>
      {options.map((o) => (
        <label key={o.v} style={{ display: "flex", gap: "0.6rem", alignItems: "center", minHeight: 48, fontFamily: tokens.assistant, color: tokens.text, cursor: "pointer" }}>
          <input type="radio" name="q-resolve" checked={outcome === o.v} onChange={() => setOutcome(o.v)} style={{ width: 22, height: 22, flex: "0 0 auto" }} />
          <span><strong>{o.label}</strong><span style={{ ...muted, display: "block" }}>{o.help}</span></span>
        </label>
      ))}
      {needSearch && (
        <label data-testid="q-resolve-searched" style={{ display: "flex", gap: "0.6rem", alignItems: "center", minHeight: 48, fontFamily: tokens.assistant, color: TONE.bad.fg, fontWeight: 700, cursor: "pointer" }}>
          <input type="checkbox" checked={searched} onChange={(e) => setSearched(e.target.checked)} style={{ width: 22, height: 22, flex: "0 0 auto" }} />
          <span>חיפשתי ברווחית, גם אצל לקוחות אחרים, ואין שם הצעה חדשה פתוחה {isNew ? "כזאת" : "מהתיקון הזה"}.</span>
        </label>
      )}
      <label style={labelStyle}>מה עשיתם?<textarea data-testid="q-resolve-note" rows={2} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} style={{ ...field, resize: "vertical" }} /></label>
      <button type="button" data-testid="q-resolve-send" disabled={!ready} onClick={() => { if (outcome) onSend(outcome, text.trim(), needSearch && searched); }} style={{ ...bigBtn(!ready), minHeight: 50 }}>{busy ? "בודק ברווחית…" : "בדיקה וסימון שטופל"}</button>
    </section>
  );
}
