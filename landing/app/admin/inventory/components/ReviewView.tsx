"use client";

// סיכום ואישור: the differences against Rivhit, ONE approve, then the sync and
// its per-line outcome. Approval is double-click safe three times over: a ref
// guard here, the disabled button, and the server (inv_approve only moves a
// draft at the expected version; anything else raises INV_CONFLICT).

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { tokens } from "../../../../lib/ui";
import { featureFlags } from "../../../../lib/featureFlags";
import {
  canSkipLine, countStatusLabel, itemsHe, rivhitDiff, SKIP_WARNING, UNVERIFIED_DRAFT_TEXT, UNVERIFIED_REVIEW_TEXT, validateSkipNote, diffTone, formatSigned, isHighlighted, lineAttention, lineStatusLabel,
  lineCategory, loadPending, rpcErrorText, sortByCategory, summarizeDiffs,
} from "../../../../lib/inventory";
import ExportButton from "./ExportButton";
import { CategoryTag } from "./ItemCard";
import Said from "./Said";
import { SCAN_MISSED, useWedge } from "./WedgeInput";
import { syncGate } from "../syncRunner";
import { approveCount, captureBaseline, reopenCount, cancelCount, invokeSync, resolveLine, type Count, type Line, type Settings, type SyncResult } from "./api";
import { bigBtn, card, ERR, field, h2, note, OK, pill, secondaryBtn, WARN } from "./styles";

const POLL_MS = 4000;

export default function ReviewView({ count, lines, settings, simulation, onReload, onRecount, onCancelled, onReopened, onScan, canApprove = true, mayReopen = true, canCount = true, canExport = true }: {
  count: Count;
  lines: Line[];
  settings: Settings;
  simulation: boolean;
  onReload: () => Promise<unknown>;
  onRecount: (productId: string) => void;
  onCancelled: () => void;
  /** The count was reopened for more items: go back to the scan screen. */
  onReopened?: () => void;
  /** Goes to the count screen with a scanned item, or answers why not. */
  onScan: (code: string) => string | null;
  /** staff.approve — approve / cancel / skip / continue the Rivhit update. */
  canApprove?: boolean;
  /** false = this count was made in the other mode of the server. */
  mayReopen?: boolean;
  /** staff.count — "ספור מחדש". */
  canCount?: boolean;
  /** staff.report — Excel exports. */
  canExport?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  /** `lineId`: the answer to a button beside an item stands beside it, the others above the big buttons. */
  const [msg, setMsg] = useState<{ ok: boolean; text: string; retry?: boolean; lineId?: string } | null>(null);
  const approvingRef = useRef(false);
  const [skip, setSkip] = useState<{ lineId: string; note: string } | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);

  const draft = count.status === "draft";
  const threshold = settings.highlight_abs_diff;
  // The difference shown is the one the approval SENDS: counted − Rivhit's
  // quantity captured right after the count. Lines never verified against
  // Rivhit have no difference; they are listed apart and left out of totals.
  // Both groups are ordered by category, then product name (the owner's order).
  const [verified, unverified] = useMemo(() => {
    const sort = (ls: Line[]) => sortByCategory(ls, (l) => lineCategory(l), (l) => l.product_name);
    return [sort(lines.filter((l) => rivhitDiff(l) !== null)), sort(lines.filter((l) => rivhitDiff(l) === null))];
  }, [lines]);
  const sum = summarizeDiffs(lines, threshold);
  const open = lines.some((l) => ["pending", "in_progress", "sent"].includes(l.sync_status));
  const hasUnknown = lines.some((l) => l.sync_status === "unknown");
  const hasFailed = lines.some((l) => l.sync_status === "failed");
  const hasSkipped = lines.some((l) => l.sync_status === "skipped");
  const countLabel = countStatusLabel(count.status, hasSkipped);
  const canSync = !draft && ["approved", "syncing", "needs_attention"].includes(count.status);
  // Also with nothing left to send: the last run stopped before it wrote that the count is done.
  const goOn = open || count.status === "approved" || count.status === "syncing";
  // Keep counting in this same count: only when nothing is still waiting for / in the Rivhit update.
  const hasWaiting = lines.some((l) => ["pending", "in_progress", "sent", "unknown"].includes(l.sync_status));
  const canReopen = !draft && canApprove && mayReopen && (count.status === "done" || count.status === "needs_attention") && !hasWaiting;
  // After a reopen, the draft holds lines already sent: show their status; "approve" sends only the new ones.
  const pendingN = lines.filter((l) => l.sync_status === "pending").length;
  // Opened again and nothing was added: it can be closed again, and nothing is sent. (Cancelled it cannot be: inv_cancel refuses.)
  const nothingNew = draft && lines.length > 0 && pendingN === 0;
  const canCancel = !lines.some((l) => ["done", "no_change", "sent", "in_progress", "unknown", "skipped"].includes(l.sync_status));
  const showStatus = !draft || lines.some((l) => l.sync_status !== "pending");

  // R4: render from a fresh read of the count (its version) and its lines.
  useEffect(() => { void onReload(); }, [onReload]);

  // While the count is being synced (by us or another manager), refresh.
  // Keeps refreshing as long as anything is still on its way to Rivhit (the
  // background runner may be sending for many minutes), not just for a while.
  const pollRef = useRef(0);
  const inFlight = count.status !== "draft" && lines.some((l) => ["pending", "sent", "in_progress"].includes(l.sync_status));
  useEffect(() => {
    if (busy || !(count.status === "approved" || count.status === "syncing" || inFlight)) return;
    const t = setInterval(() => {
      pollRef.current += 1;
      void onReload();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [busy, count.status, inFlight, onReload]);

  // A scan here never presses the button that he tapped last.
  useWedge((code) => { const no = busy ? SCAN_MISSED : onScan(code); if (no) setMsg({ ok: false, text: no }); }, () => setMsg({ ok: false, text: SCAN_MISSED }));

  const runSync = async (opts: { includeUnknown?: boolean; retryFailed?: boolean; closing?: boolean; lineId?: string } = {}) => {
    const say = (m: { ok: boolean; text: string; retry?: boolean }) => setMsg({ ...m, lineId: opts.lineId });
    setBusy(true);
    setMsg(null);
    pollRef.current = 0;
    const body: Record<string, unknown> = { action: "sync_count", count_id: count.id };
    if (opts.includeUnknown) body.include_unknown = true;
    if (opts.retryFailed) body.retry_failed = true;
    syncGate.busy = true;
    const r = await invokeSync<SyncResult>(body).finally(() => { syncGate.busy = false; });
    await onReload();
    if (!mountedRef.current) return;
    setBusy(false);
    if (!r.ok) {
      say({ ok: false, retry: true, text: opts.closing
        ? `הספירה עוד לא נסגרה. ${r.err.kind === "network" ? "לחצו ״נסו שוב״." : rpcErrorText(r.err)}`
        : r.err.kind === "network"
        ? "העדכון לרווחית לא התחיל — אין חיבור לשירות. הספירה שמורה ומאושרת; לחצו ״המשך עדכון״."
        : `העדכון לרווחית נעצר: ${rpcErrorText(r.err)}` });
      return;
    }
    const st = r.data.count_status;
    if (r.data.stopped === "rate_limited") say({ ok: false, retry: true, text: "רווחית ביקשה להאט (עומס). חלק מהפריטים עוד ממתינים — לחצו ״המשך עדכון״ בעוד דקה." });
    else if (r.data.stopped === "network") say({ ok: false, retry: true, text: "החיבור לרווחית נקטע. פריטים שלא עודכנו ממתינים — לחצו ״המשך עדכון״." });
    else if (r.data.stopped) say({ ok: false, retry: true, text: "חלק מהפריטים עוד ממתינים לעדכון — לחצו ״המשך עדכון״." });
    else if (st === "done" && opts.closing) say({ ok: true, text: "הספירה נסגרה. שום דבר לא נשלח לרווחית." });
    else if (st === "done") say({ ok: true, text: simulation ? "הושלם (סימולציה — שום דבר לא נכתב ברווחית)." : "הושלם: כל הפריטים שנספרו עודכנו ברווחית." });
    else if (st === "needs_attention") say({ ok: false, text: "חלק מהפריטים דורשים טיפול — ראו את הסיבה ליד כל פריט." });
    else say({ ok: true, text: "העדכון רץ…" });
  };

  const approve = async () => {
    if (approvingRef.current || busy || !draft || lines.length === 0) return;
    // Numbers that only this phone has: after the approval nobody can save them any more.
    let waits = 0;
    try { waits = loadPending(window.localStorage, count.id).length; } catch { /* storage blocked: nothing waits here */ }
    if (waits > 0) {
      setMsg({ ok: false, text: `${waits === 1 ? "כמות אחת שמורה רק במכשיר הזה ועוד לא נשמרה בשרת" : `${waits} כמויות שמורות רק במכשיר הזה ועוד לא נשמרו בשרת`}. חזרו למסך ״ספירה״, לחצו ״נסו שוב״ או ״ביטול״, ואז אשרו.` });
      return;
    }
    approvingRef.current = true;
    // Every pending line needs Rivhit's quantity captured at count time, or the
    // sync would only mark it "recount". Capture the missing ones first.
    const missing = lines.filter((l) => l.sync_status === "pending" && (l.rivhit_baseline_qty === null || l.rivhit_baseline_qty === undefined));
    if (missing.length > 0) {
      setBusy(true);
      setMsg({ ok: true, text: `מאמת ${itemsHe(missing.length)} מול רווחית לפני האישור…` });
      let failed = 0;
      const next = missing.values();
      const check = async () => { for (const l of next) if (!(await captureBaseline(l.id, l.version)).ok) failed += 1; };
      // Two at a time: every check is one question to Rivhit, which answers up to 200 a minute.
      await Promise.all(featureFlags.ff_staff_fast ? [check(), check()] : [check()]);
      await onReload();
      if (!mountedRef.current) return;
      setBusy(false);
      approvingRef.current = false;
      setMsg(failed > 0
        ? { ok: false, text: `${itemsHe(failed)} ${failed === 1 ? "לא אומת" : "לא אומתו"} מול רווחית (אין חיבור?). נסו שוב בעוד רגע — שום דבר לא נשלח.` }
        : { ok: true, text: "כל הפריטים אומתו מול רווחית. לחצו ״אישור הספירה״ שוב כדי לשלוח." });
      return;
    }
    const changedN = lines.filter((l) => l.sync_status === "changed").length;
    const changedNote = changedN === 0 ? "" : changedN === 1
      ? "\n\nשימו לב: פריט אחד מסומן ״ספור מחדש״ ולא יישלח. כדי לכלול אותו — סרקו וספרו אותו שוב לפני האישור."
      : `\n\nשימו לב: ${changedN} פריטים מסומנים ״ספור מחדש״ ולא יישלחו. כדי לכלול אותם — סרקו וספרו אותם שוב לפני האישור.`;
    const newHe = pendingN === lines.length ? itemsHe(pendingN) : pendingN === 1 ? "פריט חדש אחד" : `${pendingN} פריטים חדשים`;
    const ok = window.confirm((nothingNew
      ? "אין בספירה פריטים חדשים לשליחה. לסגור אותה שוב?\nשום דבר לא יישלח לרווחית."
      : simulation
      ? `לאשר את הספירה (${newHe})?\nמצב סימולציה: שום דבר לא ייכתב ברווחית.\nאחרי האישור אי אפשר לשנות כמויות.`
      : `לאשר את הספירה (${newHe})?\nההפרשים יעודכנו ברווחית (מסמכי כניסה/יציאה למלאי).\nאחרי האישור אי אפשר לשנות כמויות.`) + changedNote);
    if (!ok) { approvingRef.current = false; return; }
    setBusy(true);
    setMsg(null);
    // R4: the version of the count AS RENDERED. Every line save/delete bumps it,
    // so approving a list other than the one on screen is refused.
    const renderedVersion = count.version;
    const r = await approveCount(count.id, renderedVersion);
    if (!mountedRef.current) return;
    if (!r.ok) {
      await onReload();
      if (!mountedRef.current) return;
      setBusy(false);
      approvingRef.current = false;
      setMsg({ ok: false, text: r.err.kind !== "conflict"
        ? rpcErrorText(r.err)
        : r.err.status === "draft" || r.err.status === null
          ? "הרשימה השתנתה מאז שנפתח המסך (מישהו שמר או מחק פריט). הטבלה רועננה — בדקו אותה ואשרו שוב."
          : `הספירה כבר לא בטיוטה (${countStatusLabel(r.err.status)}) — כנראה אושרה כבר, בלחיצה קודמת או ע״י מנהל אחר. לא נשלח כלום פעמיים.` });
      return;
    }
    setMsg({ ok: true, text: nothingNew ? "סוגרים את הספירה…" : "הספירה אושרה. מעדכנים את רווחית…" });
    await runSync({ closing: nothingNew });
  };

  const reopen = async () => {
    if (busy || !canReopen) return;
    if (!window.confirm("להמשיך את הספירה הזאת ולהוסיף לה פריטים?\nפריטים שכבר נשלחו לרווחית לא ישתנו ולא יישלחו שוב.\nכשתסיימו — תאשרו שוב, ורק הפריטים החדשים יישלחו.")) return;
    setBusy(true);
    setMsg(null);
    const r = await reopenCount(count.id, count.version);
    await onReload();
    if (!mountedRef.current) return;
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: rpcErrorText(r.err) }); return; }
    onReopened?.();
  };

  const cancel = async () => {
    if (busy || !draft) return;
    if (!window.confirm("לבטל את הספירה? הכמויות שנספרו לא יישלחו לרווחית. אי אפשר לבטל את הביטול.")) return;
    setBusy(true);
    const r = await cancelCount(count.id, count.version);
    if (!mountedRef.current) return;
    setBusy(false);
    if (!r.ok) { await onReload(); setMsg({ ok: false, text: rpcErrorText(r.err) }); return; }
    onCancelled();
  };

  /** R2: close a stuck line with a written reason. */
  const doSkip = async (lineId: string) => {
    if (!skip || busy) return;
    const v = validateSkipNote(skip.note);
    if (!v.ok) { setMsg({ ok: false, text: v.error, lineId }); return; }
    setBusy(true);
    setMsg(null);
    const r = await resolveLine(lineId, v.note);
    await onReload();
    if (!mountedRef.current) return;
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: `הדילוג נכשל: ${rpcErrorText(r.err)}`, lineId }); return; }
    setSkip(null);
    setMsg({ ok: true, text: r.data === "done" ? "הפריט דולג. הספירה הושלמה (עם פריטים שדולגו)." : "הפריט דולג. נשארו פריטים שדורשים טיפול.", lineId });
  };

  const recheck = (lineId?: string) => {
    if (busy) return;
    if (!window.confirm("בדיקה חוזרת קוראת את הכמות ברווחית ובודקת אם העדכון כבר נקלט.\nזה בטוח: רווחית חוסמת מסמך כפול לאותה שורה, כך שהמלאי לא יעודכן פעמיים.\nלהמשיך?")) return;
    void runSync({ includeUnknown: true, lineId });
  };

  const retryFailed = () => {
    if (busy) return;
    if (!window.confirm("רווחית דחתה את העדכון של חלק מהפריטים ולא נוצר מסמך. לנסות לשלוח אותם שוב?")) return;
    void runSync({ retryFailed: true });
  };

  const said = (m: NonNullable<typeof msg>) => (
    <Said m={m}>
      {m.retry && canSync && canApprove && <button type="button" onClick={() => void runSync()} disabled={busy} style={{ ...secondaryBtn, minHeight: 44 }}>נסו שוב</button>}
    </Said>
  );
  const unverifiedText = draft ? UNVERIFIED_DRAFT_TEXT : UNVERIFIED_REVIEW_TEXT;
  const th: React.CSSProperties = { fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.8rem", color: tokens.dim, textAlign: "right", padding: "0.45rem 0.35rem", borderBottom: `1px solid ${tokens.border}` };
  const td: React.CSSProperties = { fontFamily: tokens.assistant, fontSize: "0.9rem", color: tokens.text, padding: "0.5rem 0.35rem", borderBottom: `1px solid ${tokens.border}`, verticalAlign: "top" };
  const num: React.CSSProperties = { ...td, textAlign: "center", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" };

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      <section aria-label="סיכום" style={{ ...card, display: "grid", gap: "0.5rem" }}>
        <h2 style={h2}>סיכום ההפרשים</h2>
        <div style={{ fontFamily: tokens.assistant, fontSize: "0.95rem", color: tokens.text }}>
          <span data-testid="inv-review-summary">
            {itemsHe(sum.lines)} {sum.lines === 1 ? "נספר" : "נספרו"} · <span style={{ color: OK }}>{sum.up} עודף</span> · <span style={{ color: ERR }}>{sum.down} חוסר</span> · {sum.same} בלי הפרש
            {sum.highlighted > 0 && <> · <strong style={{ color: WARN }}>{sum.highlighted === 1 ? "פריט אחד מודגש" : `${sum.highlighted} מודגשים`}</strong> (הפרש של {threshold} ומעלה)</>}
            {sum.unverified > 0 && <> · <strong style={{ color: WARN }}>{sum.unverified === 1 ? "פריט אחד לא אומת מול רווחית" : `${sum.unverified} לא אומתו מול רווחית`}</strong></>}
          </span>
        </div>
        <p role="note" style={{ ...note, color: tokens.body, fontSize: "0.9rem" }}>
          <strong>פריטים שלא נספרו לא משתנים.</strong> רק הפריטים שבטבלה מתעדכנים ברווחית — כל אחד לכמות שנספרה.
          ״כמות ברווחית״ = הכמות שנקראה מרווחית מיד אחרי שהפריט נספר, וההפרש הוא בדיוק מה שיישלח. אם המלאי ברווחית השתנה מאז —
          הפריט ייעצר, יסומן ״ספור מחדש״ ולא יעודכן. {draft
            ? "פריט שלא אומת מול רווחית ייבדק בלחיצה הראשונה על ״אישור הספירה״."
            : "פריט שלא אומת מול רווחית לא מקבל הפרש ולא יעודכן עד שייספר מחדש."}
        </p>
        {!draft && (
          <div style={{ fontFamily: tokens.assistant, fontSize: "0.95rem" }}>
            מצב הספירה: <span data-testid="inv-count-status" style={pill(countLabel)}>{countLabel}</span>
            {count.mode === "simulation" && <span style={{ ...pill("טיוטה"), marginInlineStart: "0.4rem" }}>סימולציה</span>}
          </div>
        )}
        {canExport && lines.length > 0 && <ExportButton kind="count" countId={count.id} />}
      </section>

      {lines.length === 0 ? (
        <p style={note}>עוד לא נספר אף פריט.</p>
      ) : (
        <div style={{ ...card, padding: "0.4rem", overflowX: "auto" }}>
          <table data-testid="inv-review-table" style={{ width: "100%", borderCollapse: "collapse", tableLayout: "auto" }}>
            <thead>
              <tr>
                <th scope="col" style={{ ...th, minWidth: 100 }}>פריט</th>
                <th scope="col" style={{ ...th, textAlign: "center" }}>כמות ברווחית בזמן הספירה</th>
                <th scope="col" style={{ ...th, textAlign: "center" }}>נספר</th>
                <th scope="col" style={{ ...th, textAlign: "center" }}>הפרש</th>
              </tr>
            </thead>
            <tbody>
              {[...verified, ...unverified].map((l, i) => {
                const d = rivhitDiff(l);
                const hi = d !== null && isHighlighted(d, threshold);
                const groupHead = i === verified.length && unverified.length > 0;
                const tone = d === null ? "zero" : diffTone(d);
                const att = !draft ? lineAttention(l.sync_status, l.last_error) : null;
                const label = lineStatusLabel(l.sync_status, count.status);
                const under = !!att || msg?.lineId === l.id;
                const line = under ? { borderBottom: "none" } : null; // it stands below the second row
                const background = hi ? "rgba(255,196,0,0.16)" : undefined;
                return (
                  <Fragment key={l.id}>
                  {groupHead && (
                    <tr>
                      <th scope="rowgroup" colSpan={4} data-testid="inv-unverified-head"
                        style={{ ...th, color: WARN, background: "rgba(180,83,9,0.06)", fontSize: "0.85rem", whiteSpace: "normal" }}>
                        {unverifiedText}
                      </th>
                    </tr>
                  )}
                  <tr data-highlight={hi ? "1" : undefined} data-unverified={d === null ? "1" : undefined} style={{ background }}>
                    <td style={{ ...td, ...line, overflowWrap: "anywhere", minWidth: 100 }}>
                      {l.product_name}
                      <div style={{ marginTop: "0.2rem" }}><CategoryTag category={lineCategory(l)} hidden={l.products?.is_active === false} /></div>
                      {/* Not a column of its own: on a phone it stood outside the card, and nobody saw it. */}
                      {showStatus && (
                        <div style={{ marginTop: "0.3rem" }}>
                          <span style={pill(label)}>{label}</span>
                          {l.rivhit_after_qty != null && (l.sync_status === "done" || l.sync_status === "no_change") && (
                            <div data-testid="inv-rivhit-result" style={{ fontSize: "0.78rem", color: tokens.body, marginTop: "0.25rem" }}>
                              ברווחית עכשיו: <strong dir="ltr">{Number(l.rivhit_after_qty).toLocaleString("he-IL")}</strong>
                              {l.rivhit_doc_number ? <> · מסמך <span dir="ltr" style={{ whiteSpace: "nowrap" }}>{l.rivhit_doc_number}</span></> : null}
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td style={{ ...num, ...line }}>
                      {l.rivhit_baseline_qty !== null && l.rivhit_baseline_qty !== undefined ? l.rivhit_baseline_qty.toLocaleString("he-IL") : "—"}
                      {l.baseline_qty !== l.rivhit_baseline_qty && (
                        <div style={{ fontSize: "0.72rem", color: tokens.dim }}>באתר: {l.baseline_qty.toLocaleString("he-IL")}</div>
                      )}
                    </td>
                    <td style={{ ...num, ...line }}>{l.counted_qty.toLocaleString("he-IL")}</td>
                    <td style={{ ...num, ...line, fontWeight: hi ? 800 : 600, color: tone === "pos" ? OK : tone === "neg" ? ERR : tokens.dim }}>
                      {d === null ? <span title={unverifiedText}>—</span> : <span dir="ltr">{formatSigned(d)}</span>}
                    </td>
                  </tr>
                  {/* Why it needs care and what can be done, across the whole table: in the column of the name it was one word in a line. */}
                  {under && (
                    <tr style={{ background }}>
                      <td colSpan={4} style={{ ...td, paddingTop: 0, overflowWrap: "anywhere" }}>
                        {att && (
                          <div style={{ display: "grid", gap: "0.4rem" }}>
                            <span style={{ fontSize: "0.85rem", color: ERR }}>{att.reason}</span>
                            <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                              {canCount && att.action === "recount" && count.status === "needs_attention" && (
                                <button type="button" onClick={() => onRecount(l.product_id)} disabled={busy} style={{ ...secondaryBtn, minHeight: 44 }}>ספור מחדש</button>
                              )}
                              {canApprove && att.action === "recheck" && (
                                <button type="button" onClick={() => recheck(l.id)} disabled={busy} style={{ ...secondaryBtn, minHeight: 44 }}>בדיקה חוזרת</button>
                              )}
                              {canApprove && canSkipLine(l.sync_status, count.status) && skip?.lineId !== l.id && (
                                <button type="button" onClick={() => { setSkip({ lineId: l.id, note: "" }); setMsg(null); }} disabled={busy}
                                  style={{ ...secondaryBtn, minHeight: 44, color: tokens.body }}>דלג על הפריט</button>
                              )}
                            </div>
                            {skip?.lineId === l.id && (
                              <div role="group" aria-label={`דילוג על ${l.product_name}`} style={{ display: "grid", gap: "0.4rem", border: "1px solid rgba(180,83,9,0.4)", background: "rgba(180,83,9,0.06)", borderRadius: 12, padding: "0.6rem" }}>
                                <p role="note" style={{ ...note, color: WARN, fontSize: "0.88rem" }}>{SKIP_WARNING}</p>
                                {l.sync_status === "unknown" && (
                                  <p style={{ ...note, color: ERR, fontSize: "0.88rem", fontWeight: 700 }}>
                                    שימו לב: לפריט הזה לא ידוע אם העדכון נקלט — ייתכן שתעודה כבר נוצרה ברווחית
                                    {l.rivhit_doc_number ? ` (מספר ${l.rivhit_doc_number})` : ""}. בדקו ברווחית לפני הדילוג.
                                  </p>
                                )}
                                <label style={{ display: "grid", gap: "0.25rem", fontSize: "0.85rem", color: tokens.body }}>
                                  סיבה (חובה, 3–500 תווים)
                                  <textarea value={skip.note} onChange={(e) => setSkip({ lineId: l.id, note: e.target.value })} maxLength={500} rows={2}
                                    style={{ ...field, minHeight: 64, fontSize: "0.95rem", resize: "vertical" }} />
                                </label>
                                <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                                  <button type="button" onClick={() => void doSkip(l.id)} disabled={busy || !validateSkipNote(skip.note).ok}
                                    style={{ ...secondaryBtn, minHeight: 44, color: ERR, opacity: busy || !validateSkipNote(skip.note).ok ? 0.55 : 1 }}>אישור הדילוג</button>
                                  <button type="button" onClick={() => setSkip(null)} disabled={busy} style={{ ...secondaryBtn, minHeight: 44, color: tokens.body }}>ביטול</button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                        {msg?.lineId === l.id && <div style={{ marginTop: "0.35rem" }}>{said(msg)}</div>}
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Beside the buttons that it answers: above the table it was thousands of pixels away from them. */}
      {msg && !lines.some((l) => l.id === msg.lineId) && said(msg)}

      {draft && !canApprove && lines.length > 0 && <p style={{ ...note, color: tokens.body, fontSize: "0.92rem" }}>הספירה שמורה. מנהל יבדוק ויאשר אותה.</p>}
      {draft && canApprove && (
        <div style={{ display: "grid", gap: "0.5rem" }}>
          <button type="button" data-testid="inv-approve" onClick={() => void approve()} disabled={busy || lines.length === 0} style={bigBtn(busy || lines.length === 0)}>
            {nothingNew ? (busy ? "סוגר…" : "סגירת הספירה") : busy ? "מאשר…" : "אישור הספירה"}
          </button>
          <p style={note}>
            {nothingNew ? "אין בספירה פריטים חדשים לשליחה: מה שנשלח לרווחית נשאר כמו שהוא."
              : simulation ? "מצב סימולציה: האישור לא כותב כלום ברווחית — רק מראה מה היה קורה." : "האישור שולח את ההפרשים לרווחית. אחריו אי אפשר לשנות כמויות."}
          </p>
          {canCancel && <button type="button" onClick={() => void cancel()} disabled={busy} style={{ ...secondaryBtn, color: ERR, justifySelf: "start" }}>ביטול הספירה</button>}
        </div>
      )}

      {canReopen && (
        <div style={{ display: "grid", gap: "0.4rem" }}>
          <button type="button" data-testid="inv-reopen" onClick={() => void reopen()} disabled={busy} style={bigBtn(busy)}>
            {busy ? "פותח…" : "המשך ספירה — הוספת פריטים לאותה ספירה"}
          </button>
          <p style={note}>פריטים שכבר נשלחו לרווחית לא ישתנו ולא יישלחו שוב. כשתסיימו להוסיף — תאשרו שוב, ורק הפריטים החדשים יישלחו.</p>
        </div>
      )}

      {canApprove && canSync && (goOn || hasUnknown || hasFailed) && (
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          {goOn && <button type="button" onClick={() => void runSync()} disabled={busy} style={{ ...bigBtn(busy), width: "auto", flex: "1 1 150px" }}>{busy ? "מעדכן…" : "המשך עדכון"}</button>}
          {hasUnknown && <button type="button" onClick={() => recheck()} disabled={busy} style={{ ...secondaryBtn, flex: "1 1 150px" }}>בדיקה חוזרת</button>}
          {hasFailed && <button type="button" onClick={retryFailed} disabled={busy} style={{ ...secondaryBtn, flex: "1 1 150px" }}>שליחה חוזרת של מה שנדחה</button>}
        </div>
      )}
    </div>
  );
}
