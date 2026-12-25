"use client";

// One quote line on the picking screen. Memoised: with 163 lines on a phone, a
// scan redraws only the lines it touched.

import { memo, useEffect, useRef, useState } from "react";
import ProductImage from "../../../components/ProductImage";
import { ils, tokens } from "../../../../lib/ui";
import { formatQty, isItemLine, isWholeBarcode, MARK_LABEL, normText, parseQuantity, type LineView, type MarkState, type ProductInfo, type QuoteLine, type Tone } from "../../../../lib/quotes";
import { useQtyBurstGuard } from "../../inventory/components/WedgeInput";
import { useNoteScan } from "./noteScan";
import { choiceBtn, field, muted, row, smallBtn, stack, TONE, toneBox } from "./styles";

/** Stable functions: they must not change between renders, or memo is useless. */
export type LineActions = {
  mark: (line: number, state: MarkState | null, qty?: number, note?: string) => void;
  add: (line: number, units: number) => void;
  toggle: (line: number) => void;
  /** Only the note of a line that is marked. */
  note: (line: number, text: string) => void;
  resolve: (line: number, choice: "mine" | "theirs") => void;
  /** A scanner burst that landed in the number field. */
  scan: (code: string) => void;
  /** The same, from a phone too slow for the burst to be recognised. */
  scanField: (text: string) => void;
  /** A code with a pause in it landed in the number field, and it is not a whole one: nothing was counted. */
  missed: () => void;
  /** Asked before a scan leads to another line. A text = the scan is not counted, and why. */
  beforeScan: (ask: (() => string | null) | null) => void;
};

const TONE_OF: Record<MarkState, Tone> = { picked: "ok", partial: "warn", missing: "bad" };
const BIG_QTY = { fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.35rem", color: tokens.text } as const;

export const lineDomId = (line: number) => `q-line-${line}`;

function PickLine({ l, product, view, active, canPick, actions }: {
  l: QuoteLine;
  product: ProductInfo | undefined;
  view: LineView;
  active: boolean;
  canPick: boolean;
  actions: LineActions;
}) {
  if (!isItemLine(l)) {
    return (
      <li id={lineDomId(l.line)} className="kt-q-line" style={{ ...shell, background: tokens.surface, padding: "0.6rem 0.8rem" }}>
        <span style={{ ...muted, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{l.description}</span>
        {l.quantity !== 0 && l.price_nis !== 0 && <span style={muted}>{formatQty(l.quantity)} × {ils(l.price_nis)} = {ils(l.total_line)}</span>}
      </li>
    );
  }
  const code = l.catalog_number || product?.sku || product?.barcode || "";
  const tone = view.state ? TONE_OF[view.state] : null;
  const many = l.quantity > 1;
  return (
    <li id={lineDomId(l.line)} className="kt-q-line" data-testid={`q-line-${l.line}`} data-state={view.state ?? "none"} data-pending={view.pending || undefined}
      style={{ ...shell, borderColor: active ? tokens.accent : tone ? TONE[tone].line : tokens.border, boxShadow: active ? "0 0 0 2px rgba(198,75,0,0.25)" : "none", background: tone ? TONE[tone].bg : "#fff" }}>
      <button type="button" onClick={() => actions.toggle(l.line)} aria-expanded={active} aria-label={`${l.description}, כמות ${formatQty(l.quantity)}`} style={bodyBtn}>
        <span style={{ width: 56, height: 56, flex: "0 0 auto", borderRadius: 10, overflow: "hidden", background: "#fff", display: "block" }}>
          <ProductImage pictureLink={product?.picture_link} name={l.description} width={480} rotation={product?.rotation_override}
            imgStyle={{ width: "100%", height: "100%", objectFit: "contain" }} placeholderStyle={{ width: "100%", height: "100%", fontSize: "0.6rem" }} />
        </span>
        <span style={{ flex: 1, minWidth: 0, display: "grid", gap: "0.15rem", textAlign: "start" }}>
          <span style={{ fontFamily: tokens.assistant, fontWeight: 700, fontSize: "1rem", color: tokens.text, overflowWrap: "anywhere", lineHeight: 1.3 }}>{l.description}</span>
          <span style={{ ...muted, fontSize: "0.84rem" }}>שורה {l.line} · <bdi dir="ltr">{code || "ללא קוד"}</bdi></span>
          <span style={{ ...muted, fontSize: "0.84rem" }}>{ils(l.price_nis)} ליח׳ · סה״כ {ils(l.total_line)}</span>
        </span>
        <span style={{ flex: "0 0 auto", display: "grid", justifyItems: "center", minWidth: 44 }}>
          <span style={BIG_QTY}>{formatQty(l.quantity)}</span>
          <span style={{ ...muted, fontSize: "0.75rem" }}>יח׳</span>
        </span>
      </button>

      {(view.state || view.pending) && (
        <span style={{ fontFamily: tokens.assistant, fontSize: "0.88rem", fontWeight: 700, color: tone ? TONE[tone].fg : tokens.body, overflowWrap: "anywhere" }}>
          {view.state === "partial" ? `לוקטו ${formatQty(view.picked_qty)} מתוך ${formatQty(l.quantity)}` : view.state ? MARK_LABEL[view.state] : "הסימון נוקה"}
          {view.marked_name ? ` · ${view.marked_name}` : ""}{view.pending ? " · ממתין לשליחה" : ""}
          {view.note && <span style={{ display: "block", fontWeight: 400, whiteSpace: "pre-wrap" }}>{view.note}</span>}
        </span>
      )}

      {view.conflict && <Conflict l={l} view={view} onChoose={(c) => actions.resolve(l.line, c)} />}

      {canPick && (
        <div role="group" aria-label={`סימון ${l.description}`} style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "0.4rem" }}>
          <button type="button" aria-pressed={view.state === "picked"} onClick={() => actions.mark(l.line, "picked")} style={choiceBtn(view.state === "picked", "ok")}>לוקט</button>
          <button type="button" aria-pressed={view.state === "partial"} disabled={!many} onClick={() => { if (!active) actions.toggle(l.line); }}
            style={{ ...choiceBtn(view.state === "partial", "warn"), opacity: many ? 1 : 0.4 }}>חלקי</button>
          <button type="button" aria-pressed={view.state === "missing"} onClick={() => actions.mark(l.line, "missing")} style={choiceBtn(view.state === "missing", "bad")}>חסר</button>
        </div>
      )}
      {active && canPick && <Panel l={l} view={view} many={many} actions={actions} />}
    </li>
  );
}
export default memo(PickLine);

function Panel({ l, view, many, actions }: { l: QuoteLine; view: LineView; many: boolean; actions: LineActions }) {
  const [qty, setQty] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState("");
  /** The two fields as they are now: a scan does not wait for the next render. */
  const now = useRef<{ qty: string; note: string | null }>({ qty: "", note: null });
  const typeQty = (v: string) => { now.current.qty = v; setQty(v); setErr(""); };
  const typeNote = (v: string | null) => { now.current.note = v; setNote(v); };
  const saveNote = () => { const v = now.current.note; typeNote(null); if (v !== null && normText(v) !== normText(view.note)) actions.note(l.line, v); };
  useEffect(() => {
    // The scan opens another line and closes this panel. A note is saved; a number is not guessed.
    actions.beforeScan(() => {
      saveNote();
      const n = now.current.qty.trim();
      return n ? `בשורה ${l.line} יש כמות שלא נשמרה (${n}). שמרו או מחקו אותה, ואז סרקו שוב.` : null;
    });
    return () => actions.beforeScan(null);
  });
  const save = () => {
    if (!qty.trim()) return;
    if (/^\d{8,}$/.test(qty.trim())) { typeQty(""); actions.scanField(qty); return; }
    const p = parseQuantity(qty);
    if (!p.ok) { setErr(p.error); return; }
    if (p.value > l.quantity) { setErr(`בהצעה יש רק ${formatQty(l.quantity)}.`); return; }
    typeQty("");
    actions.mark(l.line, "partial", p.value);
  };
  const onKeyDown = useQtyBurstGuard({
    getValue: () => now.current.qty, setValue: typeQty, onBurst: (code) => actions.scan(code), onEnter: save,
    // A code with a pause in it: its end is not the code of another line, and its beginning no number. All of it together may
    // still be a whole barcode: then nothing is missing. The answer stands in the bar, as after every scan.
    onMissed: (all) => (all.length <= 13 && isWholeBarcode(all) ? actions.scan(all) : actions.missed()),
  });
  const noteScan = useNoteScan({ getValue: () => now.current.note ?? "", setValue: typeNote, onScan: (code) => actions.scan(code) });
  return (
    <div data-testid="q-panel" style={{ ...stack("0.55rem"), borderTop: `1px solid ${tokens.border}`, paddingTop: "0.6rem" }}>
      {many && (
        <>
          <div aria-live="polite" style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>
            לוקטו {formatQty(view.picked_qty)} מתוך {formatQty(l.quantity)}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 2fr) minmax(0, 1fr)", gap: "0.45rem" }}>
            <button type="button" onClick={() => actions.mark(l.line, "picked")} style={{ ...choiceBtn(false), minHeight: 52, background: TONE.ok.fg, color: "#fff", border: "none" }}>כל הכמות ({formatQty(l.quantity)})</button>
            <button type="button" onClick={() => actions.add(l.line, 1)} disabled={view.state === "picked"} style={{ ...choiceBtn(false), minHeight: 52, fontSize: "1.15rem", opacity: view.state === "picked" ? 0.45 : 1 }}><bdi dir="ltr">+1</bdi></button>
          </div>
          <div style={{ display: "flex", gap: "0.45rem" }}>
            <input value={qty} onChange={(e) => typeQty(e.target.value)} onKeyDown={onKeyDown} inputMode="decimal" dir="ltr" autoComplete="off"
              aria-label="כמה לוקטו" placeholder="כמה לוקטו" data-testid="q-qty" style={{ ...field, flex: 1, minWidth: 0, textAlign: "center" }} />
            <button type="button" onClick={save} disabled={!qty.trim()} style={{ ...smallBtn, minHeight: 48, opacity: qty.trim() ? 1 : 0.5 }}>שמירה</button>
          </div>
          {err && <p role="alert" style={{ ...muted, color: TONE.bad.fg }}>{err}</p>}
        </>
      )}
      {view.state && (note === null ? (
        <div style={row}>
          <button type="button" onClick={() => typeNote(view.note)} style={smallBtn}>{view.note ? "עריכת הערה" : "הוספת הערה"}</button>
          <button type="button" onClick={() => actions.mark(l.line, null)} style={smallBtn}>ניקוי הסימון</button>
        </div>
      ) : (
        <div style={stack("0.4rem")}>
          <textarea value={note} onChange={(e) => typeNote(e.target.value)} onKeyDown={noteScan} rows={2} maxLength={500} aria-label="הערה לשורה" style={{ ...field, resize: "vertical" }} />
          <div style={row}>
            <button type="button" onClick={saveNote} style={smallBtn}>שמירת ההערה</button>
            <button type="button" onClick={() => typeNote(null)} style={smallBtn}>ביטול</button>
          </div>
        </div>
      ))}
    </div>
  );
}

function Conflict({ l, view, onChoose }: { l: QuoteLine; view: LineView; onChoose: (c: "mine" | "theirs") => void }) {
  const t = (s: MarkState | null, q: number) => (s === null ? "ללא סימון" : s === "partial" ? `${formatQty(q)} מתוך ${formatQty(l.quantity)}` : MARK_LABEL[s]);
  const c = view.conflict!;
  const who = c.name || "עובד אחר";
  return (
    <div role="alert" data-testid="q-conflict" style={{ ...toneBox("warn"), display: "grid", gap: "0.45rem" }}>
      <span><strong>בינתיים יש לשורה הזאת גם סימון של {who}. מה נכון?</strong></span>
      <span>הסימון שלכם: {t(view.state, view.picked_qty)}{view.note ? ` (${view.note})` : ""}</span>
      <span>הסימון של {who}: {t(c.theirs.state, c.theirs.picked_qty)}{c.theirs.note ? ` (${c.theirs.note})` : ""}</span>
      <div style={row}>
        <button type="button" onClick={() => onChoose("mine")} style={smallBtn}>הסימון שלי נכון</button>
        <button type="button" onClick={() => onChoose("theirs")} style={smallBtn}>הסימון של {who} נכון</button>
      </div>
    </div>
  );
}

const shell = {
  listStyle: "none", border: `1px solid ${tokens.border}`, borderRadius: 14, padding: "0.6rem", display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: "0.5rem", minWidth: 0, boxSizing: "border-box",
} as const;
const bodyBtn = {
  display: "flex", gap: "0.6rem", alignItems: "center", width: "100%", minHeight: 56, border: "none", background: "transparent", padding: 0, cursor: "pointer", font: "inherit", color: "inherit",
} as const;
