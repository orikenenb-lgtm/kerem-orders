"use client";

// One quote line on the picking screen. Memoised: with 163 lines on a phone, a
// scan redraws only the lines it touched.

import { memo, useEffect, useRef, useState } from "react";
import type FinishedButton from "../../components/FinishedButton";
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
  /** What is typed at the open line and not saved. */
  typed: (ask: AskTyped | null) => void;
  /** False = the quote changed in Rivhit, and another product or quantity stands on this line now. */
  isStill: (l: QuoteLine) => boolean;
  /** This product (products.id) was moved to "finished" from here, or back. */
  retired: (id: string, back: boolean) => void;
};
/**
 * "scan": a scan leads to another line. "leave": his finger does, or he is finished here: a number that fits is what he took,
 * and is saved. "drop": he said it with a button instead. A text = something is still typed there: he stays, and why.
 */
export type AskTyped = (why: "scan" | "leave" | "drop") => string | null;

const TONE_OF: Record<MarkState, Tone> = { picked: "ok", partial: "warn", missing: "bad" };
const BIG_QTY = { fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.35rem", color: tokens.text } as const;

export const lineDomId = (line: number) => `q-line-${line}`;

function PickLine({ l, product, view, active, canPick, actions, slim = false, Retire = null, moved = false }: {
  l: QuoteLine;
  product: ProductInfo | undefined;
  view: LineView;
  active: boolean;
  canPick: boolean;
  actions: LineActions;
  /** It was dealt with: one row that cannot be taken for something that is still to be done. A tap opens it. */
  slim?: boolean;
  /** The button "finished": a manager is picking. */
  Retire?: typeof FinishedButton | null;
  /** He moved it from here. What came of it, and the way back, stay before his eyes also when the list knows that the product is gone. */
  moved?: boolean;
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
  // Whoever stands before the empty shelf knows best that it will not come back.
  const id = product?.id;
  const gone = Retire && view.state === "missing" && id && (product.is_active || moved) && (
    <div role="group" aria-label={`${product.name}: להנהלה`} style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "0.2rem 0.7rem", minHeight: 44, borderTop: `1px dashed ${TONE.bad.line}`, paddingTop: "0.35rem", fontFamily: tokens.assistant, fontSize: "0.9rem", color: tokens.body }}>
      {!moved && <span>לא יחזור למלאי?</span>}
      <Retire product={{ id, name: product.name }} onMoved={(back) => actions.retired(id, back)} />
    </div>
  );
  const tone = view.state ? TONE_OF[view.state] : null;
  const many = l.quantity > 1;
  const marked = !!view.state || view.pending;
  if (slim && view.state && !active) {
    const { fg, bg, line } = TONE[TONE_OF[view.state]];
    const is = view.state === "partial" ? `לוקטו ${formatQty(view.picked_qty)} מתוך ${formatQty(l.quantity)}` : MARK_LABEL[view.state];
    return (
      <li id={lineDomId(l.line)} data-line={l.line} className="kt-q-line kt-q-slim" data-testid={`q-line-${l.line}`} data-state={view.state} data-slim="" data-pending={view.pending || undefined}
        style={{ ...shell, borderColor: line, background: bg, padding: "0.35rem 0.6rem" }}>
        <button type="button" onClick={() => actions.toggle(l.line)} aria-expanded={false} style={{ ...bodyBtn, minHeight: 48 }}
          aria-label={[l.description, is, view.marked_name, view.pending && "ממתין לשליחה", view.note, `כמות ${formatQty(l.quantity)}`].filter(Boolean).join(", ")}>
          <Tick state={view.state} />
          <span style={{ width: 44, height: 44, flex: "0 0 auto", borderRadius: 8, overflow: "hidden", background: "#fff", display: "block" }}>
            <ProductImage pictureLink={product?.picture_link} name={l.description} width={480} rotation={product?.rotation_override}
              imgStyle={{ width: "100%", height: "100%", objectFit: "contain" }} placeholderStyle={{ width: "100%", height: "100%", fontSize: 0, gap: 0, textAlign: "center" }} />
          </span>
          <span style={{ flex: 1, minWidth: 0, textAlign: "start", fontFamily: tokens.assistant, fontSize: "0.95rem", color: tokens.text, lineHeight: 1.3, overflowWrap: "anywhere" }}>
            {l.description}
            <span style={{ display: "block", fontSize: "0.82rem", fontWeight: 700, color: fg }}>{is}{view.pending ? " · ממתין לשליחה" : ""}{view.marked_name ? ` · ${view.marked_name}` : ""}</span>
            {view.note && <span style={{ display: "block", fontSize: "0.88rem", color: fg, whiteSpace: "pre-wrap" }}>{view.note}</span>}
          </span>
          <span style={{ flex: "0 0 auto", minWidth: 36, textAlign: "center", fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.05rem", color: tokens.text }}>{formatQty(l.quantity)}</span>
        </button>
        {gone}
      </li>
    );
  }
  return (
    <li id={lineDomId(l.line)} data-line={l.line} className="kt-q-line" data-testid={`q-line-${l.line}`} data-state={view.state ?? "none"} data-pending={view.pending || undefined}
      style={{ ...shell, borderColor: active ? tokens.accent : tone ? TONE[tone].line : tokens.border, boxShadow: active ? "0 0 0 2px rgba(198,75,0,0.25)" : "none", background: tone ? TONE[tone].bg : "#fff" }}>
      <button type="button" onClick={() => actions.toggle(l.line)} aria-expanded={active} aria-label={`${l.description}, כמות ${formatQty(l.quantity)}`} style={bodyBtn}>
        <span style={{ position: "relative", flex: "0 0 auto" }}>
          <span style={{ width: 56, height: 56, borderRadius: 10, overflow: "hidden", background: "#fff", display: "block" }}>
            <ProductImage pictureLink={product?.picture_link} name={l.description} width={480} rotation={product?.rotation_override}
              imgStyle={{ width: "100%", height: "100%", objectFit: "contain" }} placeholderStyle={{ width: "100%", height: "100%", fontSize: "0.6rem" }} />
          </span>
          {(view.state === "picked" || view.state === "missing") && <span style={{ position: "absolute", insetInlineStart: -6, bottom: -6, display: "block", borderRadius: 99, boxShadow: "0 0 0 2px #fff" }}><Tick state={view.state} /></span>}
        </span>
        <span style={{ flex: 1, minWidth: 0, display: "grid", gap: "0.15rem", textAlign: "start" }}>
          <span style={{ fontFamily: tokens.assistant, fontWeight: 700, fontSize: "1rem", color: tokens.text, overflowWrap: "anywhere", lineHeight: 1.3 }}>{l.description}</span>
          <span style={{ ...muted, fontSize: "0.84rem" }}>שורה {l.line} · <bdi dir="ltr">{code || "ללא קוד"}</bdi></span>
          {/* The mark stands over the price, which nobody needs then. With a line more or less, everything below would slide under his finger. */}
          <span style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)" }}>
            <span style={{ ...muted, fontSize: "0.84rem", gridArea: "1 / 1", visibility: marked ? "hidden" : undefined }}>{ils(l.price_nis)} ליח׳ · סה״כ {ils(l.total_line)}</span>
            {marked && (
              <span style={{ ...muted, gridArea: "1 / 1", fontSize: "0.9rem", lineHeight: 1.3, fontWeight: 700, color: tone ? TONE[tone].fg : tokens.body, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {view.state === "partial" ? `לוקטו ${formatQty(view.picked_qty)} מתוך ${formatQty(l.quantity)}` : view.state ? MARK_LABEL[view.state] : "הסימון נוקה"}
                {view.pending ? " · ממתין לשליחה" : ""}{view.marked_name ? ` · ${view.marked_name}` : ""}
              </span>
            )}
          </span>
        </span>
        <span style={{ flex: "0 0 auto", display: "grid", justifyItems: "center", minWidth: 44 }}>
          <span style={BIG_QTY}>{formatQty(l.quantity)}</span>
          <span style={{ ...muted, fontSize: "0.75rem" }}>יח׳</span>
        </span>
      </button>

      {view.state && view.note && <span style={{ ...muted, color: tone ? TONE[tone].fg : tokens.body, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{view.note}</span>}

      {view.conflict && <Conflict l={l} view={view} onChoose={(c) => actions.resolve(l.line, c)} />}

      {canPick && (
        <div role="group" aria-label={`סימון ${l.description}`} style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "0.4rem" }}>
          <button type="button" aria-pressed={view.state === "picked"} onClick={() => actions.mark(l.line, "picked")} style={choiceBtn(view.state === "picked", "ok")}>לוקט</button>
          <button type="button" aria-pressed={view.state === "partial"} disabled={!many} onClick={() => { if (!active) actions.toggle(l.line); }}
            style={{ ...choiceBtn(view.state === "partial", "warn"), opacity: many ? 1 : 0.4 }}>חלקי</button>
          <button type="button" aria-pressed={view.state === "missing"} onClick={() => actions.mark(l.line, "missing")} style={choiceBtn(view.state === "missing", "bad")}>חסר</button>
        </div>
      )}
      {gone}
      {active && canPick && <Panel key={`${l.item_id}|${l.quantity}`} l={l} view={view} many={many} actions={actions} />}
    </li>
  );
}
export default memo(PickLine);

/** Dealt with: seen from an arm's length, and without the colour too. */
const TICK: Record<MarkState, string> = { picked: "✓", partial: "½", missing: "✕" };
const Tick = ({ state }: { state: MarkState }) => (
  <span aria-hidden="true" style={{ width: 28, height: 28, flex: "0 0 auto", borderRadius: 99, background: TONE[TONE_OF[state]].fg, color: "#fff", display: "grid", placeItems: "center", fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1rem", lineHeight: 1 }}>{TICK[state]}</span>
);

function Panel({ l, view, many, actions }: { l: QuoteLine; view: LineView; many: boolean; actions: LineActions }) {
  const [qty, setQty] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState("");
  /** The two fields as they are now: a scan does not wait for the next render. */
  const now = useRef<{ qty: string; note: string | null }>({ qty: "", note: null });
  const typeQty = (v: string) => { now.current.qty = v; setQty(v); setErr(""); };
  const typeNote = (v: string | null) => { now.current.note = v; setNote(v); };
  const saveNote = () => { const v = now.current.note; typeNote(null); if (v !== null && normText(v) !== normText(view.note)) actions.note(l.line, v); };
  const ask: AskTyped = (why) => {
    if (why === "drop" || !actions.isStill(l)) { typeQty(""); return null; }
    saveNote();
    const n = now.current.qty.trim(), p = parseQuantity(n);
    if (!n) return null;
    // A scanner may have left the half of a code there: after a scan nothing is guessed.
    if (why === "leave" && p.ok && p.value <= l.quantity) { typeQty(""); actions.mark(l.line, "partial", p.value); return null; }
    return `בשורה ${l.line} יש כמות שלא נשמרה (${n}). שמרו או מחקו אותה${why === "scan" ? ", ואז סרקו שוב" : ""}.`;
  };
  const askNow = useRef(ask);
  useEffect(() => { askNow.current = ask; actions.typed(ask); });
  useEffect(() => () => { askNow.current("leave"); actions.typed(null); }, [actions]); // the whole screen is left
  const save = () => {
    if (!qty.trim()) return;
    if (/^0+$/.test(qty.trim())) { setErr('לא נכנס כלום? לוחצים למעלה על "חסר".'); return; }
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
  /** The number that is written takes the place of the one before, it is not added to it. */
  const already = view.state === "partial" ? "כמה יש בסך הכול" : "כמה לוקטו";
  return (
    <div data-testid="q-panel" style={{ ...stack("0.55rem"), borderTop: `1px solid ${tokens.border}`, paddingTop: "0.6rem" }}>
      {many && (
        <>
          <div aria-live="polite" style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>
            לוקטו {formatQty(view.picked_qty)} מתוך {formatQty(l.quantity)}
          </div>
          {view.state === "picked" ? <span style={muted}>לקחתם פחות? כותבים כאן כמה.</span> : (
            <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 2fr) minmax(0, 1fr)", gap: "0.45rem" }}>
              <button type="button" onClick={() => actions.mark(l.line, "picked")} style={{ ...choiceBtn(false), minHeight: 52, background: TONE.ok.fg, color: "#fff", border: "none" }}>כל הכמות ({formatQty(l.quantity)})</button>
              <button type="button" onClick={() => actions.add(l.line, 1)} style={{ ...choiceBtn(false), minHeight: 52, fontSize: "1.15rem" }}><bdi dir="ltr">+1</bdi></button>
            </div>
          )}
          <div style={{ display: "flex", gap: "0.45rem" }}>
            <input value={qty} onChange={(e) => typeQty(e.target.value)} onKeyDown={onKeyDown} inputMode="decimal" dir="ltr" autoComplete="off"
              aria-label={already} placeholder={already} data-testid="q-qty" style={{ ...field, flex: 1, minWidth: 0, textAlign: "center" }} />
            <button type="button" onClick={save} disabled={!qty.trim()} style={{ ...smallBtn, minHeight: 48, opacity: qty.trim() ? 1 : 0.5 }}>שמירה</button>
          </div>
          {err && <p role="alert" style={{ ...muted, color: TONE.bad.fg }}>{err}</p>}
        </>
      )}
      {/* The mark took its place on the card. Down here: with a line more above it, "+1" would slide away between two taps. */}
      {view.state && <span style={{ ...muted, fontSize: "0.84rem" }}>{ils(l.price_nis)} ליח׳ · סה״כ {ils(l.total_line)}</span>}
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
