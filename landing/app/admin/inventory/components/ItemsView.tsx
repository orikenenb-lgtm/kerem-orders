"use client";

// The counted lines. While the count is a draft each line can be changed
// (a new TOTAL, replace semantics, stated as such) or deleted.

import { useEffect, useRef, useState } from "react";
import { tokens } from "../../../../lib/ui";
import { featureFlags } from "../../../../lib/featureFlags";
import { formatWhen, groupByCategory, IMPLAUSIBLE_YES, implausibleText, isImplausibleCount, lineCategory, lineStatusLabel, NOT_VERIFIED_TEXT, nowMs, VERIFIED_TEXT, parseCount, putPending, removePending, rpcErrorText, withSavedLine, type PendingEntry } from "../../../../lib/inventory";
import { deleteLine, saveLine, type Count, type Line } from "./api";
import { card, field, note, pill, secondaryBtn, ERR } from "./styles";
import ExportButton from "./ExportButton";
import { CategoryTag } from "./ItemCard";
import Said from "./Said";
import { QTY_MISSED, SCAN_MISSED, useQtyBurstGuard, useWedge } from "./WedgeInput";

const ffFast = featureFlags.ff_staff_fast;
const store = (): Storage | null => {
  try { return window.localStorage; } catch { return null; }
};

export default function ItemsView({ count, lines, onReload, onConfirmed, onScan, canWrite = true, canExport = true }: {
  count: Count;
  lines: Line[];
  onReload: () => Promise<unknown>;
  /** The server confirmed this change of the lines (it is shown before the list is read again). */
  onConfirmed: (change: (all: Line[]) => Line[]) => void;
  /** Goes to the count screen with a scanned item, or answers why not. */
  onScan: (code: string) => string | null;
  /** staff.count — change / delete lines. Without it the list is read-only. */
  canWrite?: boolean;
  /** staff.report — Excel export of this count. */
  canExport?: boolean;
}) {
  const draft = count.status === "draft";
  const editable = draft && canWrite;
  // A reopened count holds lines already sent to Rivhit: those cannot be changed or deleted.
  const lineEditable = (l: Line) => ["pending", "changed", "failed", "done", "no_change", "skipped"].includes(l.sync_status);
  const lineDeletable = (l: Line) => ["pending", "changed", "failed"].includes(l.sync_status);
  /** The line as he saw it when he pressed "שינוי": he replaces that one, not a newer one that the list brought meanwhile. */
  const [editing, setEditing] = useState<Line | null>(null);
  const [val, setVal] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  /** `lineId` = said in the card of that item. `sure` = asks whether this high number is right. */
  const [msg, setMsg] = useState<{ ok: boolean; text: string; lineId?: string; sure?: number } | null>(null);
  const fieldRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);

  /** A box that he scanned while a number was being saved. The answer to the save takes the place of what was said about it, so it says it once more. */
  const lost = useRef(false);
  const answer = (ok: boolean, text: string, lineId?: string) => {
    setMsg(lost.current ? { ok: false, text: `${text} ${SCAN_MISSED}`, lineId } : { ok, text, lineId });
    lost.current = false;
  };

  const saveEdit = async (l: Line, sure?: number) => {
    // Enter pressed twice: one save only. `busy` is of the last drawing: after the answer the field is on the screen for one more moment.
    if (busy || busyRef.current) return;
    const say = (ok: boolean, text: string) => answer(ok, text, l.id);
    const p = parseCount(val);
    if (!p.ok) { say(false, p.error); return; }
    if (isImplausibleCount(p.value, l.baseline_qty) && sure !== p.value) {
      setMsg({ ok: false, text: implausibleText(p.value, l.baseline_qty), lineId: l.id, sure: p.value });
      return;
    }
    busyRef.current = true; setBusy(true); setMsg(null);
    const entry: PendingEntry = { countId: count.id, productId: l.product_id, name: l.product_name, qty: p.value, expectedVersion: l.version, code: null, at: nowMs() };
    putPending(store(), entry);
    const r = await saveLine(count.id, l.product_id, p.value, l.version, null);
    if (r.ok || r.err.kind !== "network") removePending(store(), count.id, l.product_id, entry.at);
    if (r.ok && ffFast) onConfirmed((all) => withSavedLine(all, entry, r.data));
    if (!mountedRef.current) return;
    if (r.ok && ffFast) void onReload();
    else await onReload();
    if (!mountedRef.current) return;
    busyRef.current = false; setBusy(false);
    // The same quantity, one version later: our own earlier try, only its answer was lost (like in the count screen).
    const ours = !r.ok && r.err.kind === "conflict" && r.err.qty === p.value && r.err.version === l.version + 1;
    if (r.ok || ours) {
      setEditing(null);
      say(true, `נשמר: ${l.product_name} — ${p.value.toLocaleString("he-IL")} יח׳.`);
    } else if (r.err.kind === "network") {
      say(false, "השמירה נכשלה — הערך נשמר במכשיר. אפשר לנסות שוב כאן או במסך הספירה.");
    } else if (r.err.kind === "conflict") {
      setEditing(null);
      say(false, `${rpcErrorText(r.err)} הרשימה רועננה — בדקו ונסו שוב.`);
    } else {
      say(false, rpcErrorText(r.err));
    }
  };

  const missed = (text: string) => { lost.current = busy || busyRef.current; setMsg({ ok: false, text, lineId: editing?.id }); };
  /** A scan is for the next item: it opens in the count screen. A number that he typed here first is not thrown away. */
  const scan = (code: string, typed: string = val) => {
    if (busy || busyRef.current) { missed(SCAN_MISSED); return; }
    if (editing && typed.trim() !== String(editing.counted_qty)) {
      setMsg({ ok: false, text: `יש כמות שלא נשמרה ל״${editing.product_name}״. שמרו אותה או לחצו ״ביטול״, ואז סרקו שוב.`, lineId: editing.id });
      return;
    }
    const no = onScan(code);
    if (no) missed(no);
  };
  useWedge(scan, () => missed(SCAN_MISSED));
  const onFieldKey = useQtyBurstGuard({
    getValue: () => fieldRef.current?.value ?? val, setValue: setVal, onBurst: scan, onMissed: () => missed(QTY_MISSED), onEnter: () => { if (editing) void saveEdit(editing); },
  });

  const remove = async (l: Line) => {
    if (!window.confirm(`למחוק את ״${l.product_name}״ מהספירה? הפריט לא יעודכן ברווחית.`)) return;
    setBusy(true); setMsg(null);
    const r = await deleteLine(count.id, l.product_id, l.version);
    if (r.ok && ffFast) { onConfirmed((all) => all.filter((x) => x.id !== l.id || x.version > l.version)); void onReload(); }
    else await onReload();
    if (!mountedRef.current) return;
    setBusy(false);
    if (r.ok) answer(true, `״${l.product_name}״ נמחק מהספירה.`); else answer(false, rpcErrorText(r.err), l.id);
  };

  return (
    <div style={{ display: "grid", gap: "0.7rem" }}>
      {msg && !lines.some((l) => l.id === msg.lineId) && <Said m={msg} />}
      {lines.length === 0 && <p style={note}>עוד לא נספר אף פריט.</p>}
      {lines.length > 0 && canExport && <ExportButton kind="count" countId={count.id} />}
      {groupByCategory(lines, (l) => lineCategory(l), (l) => l.product_name).map((g) => (
        <section key={g.category} aria-label={`קטגוריה: ${g.category}`} data-testid="inv-items-group" style={{ display: "grid", gap: "0.5rem" }}>
          <h3 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1rem", color: tokens.text, margin: "0.4rem 0 0" }}>
            {g.category} <span style={{ fontWeight: 400, color: tokens.dim, fontSize: "0.85rem" }}>({g.items.length.toLocaleString("he-IL")})</span>
          </h3>
      {g.items.map((l) => {
        const label = lineStatusLabel(l.sync_status, count.status);
        return (
          <div key={l.id} style={{ ...card, padding: "0.75rem 0.9rem", display: "grid", gap: "0.45rem" }}>
            <div style={{ display: "flex", gap: "0.6rem", alignItems: "baseline", flexWrap: "wrap" }}>
              <strong style={{ flex: 1, minWidth: 160, fontFamily: tokens.rubik, color: tokens.text, overflowWrap: "anywhere" }}>{l.product_name}</strong>
              <span style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.15rem", color: tokens.text }}>{l.counted_qty.toLocaleString("he-IL")}</span>
            </div>
            <div style={{ fontFamily: tokens.assistant, fontSize: "0.82rem", color: tokens.dim, display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
              <CategoryTag category={lineCategory(l)} hidden={l.products?.is_active === false} />
              {l.code_scanned && <span>קוד <span dir="ltr">{l.code_scanned}</span></span>}
              <span>{formatWhen(l.counted_at)}</span>
              <span style={pill(label)}>{label}</span>
              {draft && l.rivhit_baseline_qty !== undefined && (
                <span style={{ color: l.rivhit_baseline_qty !== null ? "#1A7A4D" : tokens.dim }}>
                  {l.rivhit_baseline_qty !== null ? VERIFIED_TEXT : NOT_VERIFIED_TEXT}
                </span>
              )}
            </div>
            {editable && lineEditable(l) && editing?.id === l.id ? (
              <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
                <label style={{ fontFamily: tokens.assistant, fontSize: "0.88rem", color: tokens.body, flex: "1 1 160px", display: "grid", gap: "0.25rem" }}>
                  כמות חדשה (מחליפה את {editing.counted_qty.toLocaleString("he-IL")})
                  <input ref={fieldRef} value={val} onChange={(e) => { setVal(e.target.value); if (msg && !msg.ok) setMsg(null); }} inputMode="numeric" pattern="[0-9]*" dir="ltr" autoComplete="off" autoFocus
                    onFocus={(e) => e.currentTarget.select()} onKeyDown={onFieldKey}
                    style={{ ...field, textAlign: "center", fontWeight: 700 }} />
                </label>
                <button type="button" onClick={() => void saveEdit(editing)} disabled={busy} style={{ ...secondaryBtn, alignSelf: "end" }}>שמירה</button>
                <button type="button" onClick={() => { setEditing(null); setMsg(null); }} disabled={busy} style={{ ...secondaryBtn, color: tokens.body, alignSelf: "end" }}>ביטול</button>
              </div>
            ) : editable && lineEditable(l) ? (
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <button type="button" onClick={() => { setEditing(l); setVal(String(l.counted_qty)); setMsg(null); }} disabled={busy} style={{ ...secondaryBtn, minHeight: 44 }} aria-label={`שינוי הכמות של ${l.product_name}`}>שינוי</button>
                {lineDeletable(l) && <button type="button" onClick={() => void remove(l)} disabled={busy} style={{ ...secondaryBtn, minHeight: 44, color: ERR }} aria-label={`מחיקת ${l.product_name} מהספירה`}>מחיקה</button>}
              </div>
            ) : null}
            {msg?.lineId === l.id && (
              <Said m={msg}>
                {msg.sure !== undefined && editing?.id === l.id && <button type="button" onClick={() => void saveEdit(editing, msg.sure)} disabled={busy} style={{ ...secondaryBtn, minHeight: 44 }}>{IMPLAUSIBLE_YES}</button>}
              </Said>
            )}
          </div>
        );
      })}
        </section>
      ))}
    </div>
  );
}
