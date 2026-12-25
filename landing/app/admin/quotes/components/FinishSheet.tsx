"use client";

// "The order is finished": before that, what is not in it. Every product by name
// and picture, with the buttons to deal with it here, so nothing is left behind
// because it stood somewhere in a list of 70.

import { useEffect, useRef, useState } from "react";
import ProductImage from "../../../components/ProductImage";
import { tokens } from "../../../../lib/ui";
import { countHe, formatQty, isItemLine, PICK_LABEL, UNMARKED, type LineView, type MarkState, type PickStatus, type Products, type QuoteLine } from "../../../../lib/quotes";
import { useBackCloses } from "../../components/backCloses";
import { bigBtn, choiceBtn, h2, muted, row, smallBtn, stack, TONE, toneBox } from "./styles";
import { useTapGuard } from "./tapGuard";

type Props = {
  next: PickStatus;
  lines: readonly QuoteLine[];
  views: ReadonlyMap<number, LineView>;
  products: Products;
  me: string;
  /** Two open quotes of one customer: said before everything else. */
  pair: string | null;
  /** The answer to the last scan. The bar that shows it lies under this window. */
  said: { tone: "ok" | "warn" | "bad"; text: string; no: number } | null;
  /** The question "which line" lies over this window: Escape answers that one. */
  covered: boolean;
  busy: boolean;
  err: string;
  /** null = nothing may be marked now. */
  onMark: ((line: number, state: MarkState | null, qty?: number) => void) | null;
  /** Back to the list, to this product. `write` = its field is open, for the number. */
  onBack: (line: number | null, write?: boolean) => void;
  onFinish: () => void;
  /** null = this quote cannot be corrected here, or its correction is on its way already. It is finished with that too. */
  correct: { label: string; go: () => void } | null;
};

const nowMs = () => performance.now();

export default function FinishSheet({ next, lines, views, products, me, pair, said, covered, busy, err, onMark, onBack, onFinish, correct }: Props) {
  const view = (l: QuoteLine) => views.get(l.line) ?? UNMARKED;
  const isOpen = (l: QuoteLine) => { const v = view(l); return v.state === null || !!v.conflict; };
  const items = lines.filter(isItemLine);
  const open = items.filter(isOpen), part = items.filter((l) => !isOpen(l) && view(l).state === "partial"), missing = items.filter((l) => !isOpen(l) && view(l).state === "missing");
  const short = part.length + missing.length > 0;
  // What was not finished when this opened stays in its place while it is dealt with: nothing jumps under the finger.
  const [first] = useState(() => [...open, ...part].map((l) => l.line));
  const inPlace = [...first.flatMap((n) => items.find((l) => l.line === n) ?? []), ...[...open, ...part].filter((l) => !first.includes(l.line))];
  // Nothing is open any more, and now it speaks of what did not get in: that stands on top, and not somewhere among 40 green ones.
  const listed = open.length ? inPlace : [...inPlace.filter((l) => view(l).state !== "picked"), ...inPlace.filter((l) => view(l).state === "picked")];
  const gone = missing.filter((l) => !listed.includes(l));
  const [before] = useState(said?.no); // what was scanned before this opened is no news here
  const news = said && said.no !== before ? said : null;
  // It comes up under the finger that pressed "finish". The second half of a double tap would finish the order, and he never saw what is not in it.
  const guard = useTapGuard(`${news?.no}|${open.length ? "open" : short ? "short" : "all"}`, 700);
  const finish = next === "picked" ? "לסיים את ההזמנה" : `לסמן "${PICK_LABEL[next]}"`;
  const title = open.length === 1 ? "רגע, נשאר מוצר אחד שלא סומן" : open.length ? `רגע, נשארו ${open.length} מוצרים שלא סומנו` : short ? "לא הכול נכנס להזמנה" : "✓ הכול סומן";

  /** Since when each mark stands before his eyes. */
  const since = useRef(new Map<number, { state: MarkState | null; when: number }>());
  useEffect(() => {
    for (const l of items) {
      const { state } = view(l), was = since.current.get(l.line);
      if (!was || was.state !== state) since.current.set(l.line, { state, when: was ? nowMs() : -Infinity });
    }
  });
  /** So many were in before he pressed "all of it" here. */
  const parts = useRef(new Map<number, number>());
  /**
   * The chosen button pressed again: it was a mistake, and what was there before comes back. Not in the first second: that is the second half
   * of a double tap. And only his own mark: what a colleague put in is in, and he presses because he has the same product in his hand.
   */
  const press = (l: QuoteLine, state: MarkState) => {
    const v = view(l);
    if (v.state !== state) {
      if (v.state === "partial") parts.current.set(l.line, v.picked_qty);
      onMark?.(l.line, state);
      return;
    }
    if (nowMs() - (since.current.get(l.line)?.when ?? 0) < 1_000 || (v.marked_name !== me && !v.pending)) return;
    const part = parts.current.get(l.line);
    if (part === undefined) onMark?.(l.line, null); else onMark?.(l.line, "partial", part);
  };
  const list = useRef<HTMLDivElement | null>(null);
  const allSaid = !open.length;
  useEffect(() => { if (allSaid) list.current?.scrollTo({ top: 0 }); }, [allSaid]);

  useBackCloses(() => onBack(null));
  // The window itself takes the focus and none of its buttons, so the Enter of a scanner presses nothing.
  const box = useRef<HTMLDivElement | null>(null);
  const back = useRef(onBack), under = useRef(covered);
  useEffect(() => { back.current = onBack; under.current = covered; });
  useEffect(() => {
    const was = document.activeElement;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !under.current) back.current(null); };
    box.current?.focus({ preventScroll: true });
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("keydown", esc);
      if (was instanceof HTMLElement && was !== document.body) was.focus({ preventScroll: true });
    };
  }, []);

  return (
    // A thumb that pulls at the title or beside the window would scroll the list behind it away.
    <div onClickCapture={guard.onClickCapture} style={{ position: "fixed", inset: 0, zIndex: 890, background: "rgba(10,8,20,0.45)", display: "flex", alignItems: "flex-end", justifyContent: "center", touchAction: "none" }}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} data-testid="q-status-ask"
        style={{ outline: "none", width: "min(100%, 640px)", maxHeight: "92dvh", display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gridTemplateRows: "auto minmax(0, 1fr) auto", background: "#fff", borderRadius: "18px 18px 0 0", boxSizing: "border-box", overflow: "hidden" }}>
        <div style={{ padding: "0.9rem 1rem 0.6rem", ...stack("0.45rem") }}>
          <h2 style={{ ...h2, fontSize: "1.2rem", color: open.length ? TONE.bad.fg : undefined }}>{title}</h2>
          {pair && <span style={{ ...toneBox("bad"), padding: "0.45rem 0.7rem" }}>{pair}</span>}
          {news && <span role={news.tone === "bad" ? "alert" : "status"} style={{ ...toneBox(news.tone), padding: "0.45rem 0.7rem", fontWeight: 700 }}>{news.text}</span>}
        </div>
        <div ref={list} style={{ overflowY: "auto", overscrollBehavior: "contain", touchAction: "pan-y", padding: "0 1rem", ...stack("0.5rem"), alignContent: "start" }}>
          {listed.length > 0 && (
            <ul style={{ ...stack("0.5rem"), margin: 0, padding: 0 }}>
              {listed.map((l) => {
                const v = view(l), partial = v.state === "partial", tone = v.state === "picked" ? "ok" : v.state === "missing" ? "bad" : partial ? "warn" : null;
                return (
                  <li key={l.line} data-testid={`q-left-${l.line}`} data-state={v.state ?? "none"}
                    style={{ listStyle: "none", border: `1px solid ${tone ? TONE[tone].line : tokens.border}`, background: tone ? TONE[tone].bg : "#fff", borderRadius: 14, padding: "0.5rem", ...stack("0.4rem") }}>
                    <Product l={l} product={products[String(l.item_id)]} text={partial ? `לוקטו ${formatQty(v.picked_qty)} מתוך ${formatQty(l.quantity)}` : null} by={v.state && v.marked_name !== me ? v.marked_name : null} />
                    {v.conflict ? <button type="button" onClick={() => onBack(l.line)} style={choiceBtn(false)}>יש כאן שני סימונים שונים. לבחור מה נכון</button> : onMark && (
                      <div role="group" aria-label={`סימון ${l.description}`} style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "0.4rem" }}>
                        <button type="button" aria-pressed={v.state === "picked"} onClick={() => press(l, "picked")} style={choiceBtn(v.state === "picked", "ok")}>{partial ? `לוקטו כל ה־${formatQty(l.quantity)}` : "לוקט"}</button>
                        {/* No "missing" for a part: he would mean the rest, and the 8 that are in would be gone. */}
                        {partial ? <button type="button" onClick={() => onBack(l.line, true)} style={choiceBtn(false)}>לשנות כמות</button>
                          : <button type="button" aria-pressed={v.state === "missing"} onClick={() => press(l, "missing")} style={choiceBtn(v.state === "missing", "bad")}>חסר</button>}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {gone.length > 0 && (
            <section aria-label="חסרים" style={{ ...toneBox("bad"), ...stack("0.35rem") }}>
              <strong>{countHe(gone.length, "מוצר אחד סומן כחסר", "מוצרים סומנו כחסרים")}</strong>
              {gone.map((l) => <span key={l.line} style={{ color: tokens.text }}>{l.description} · {formatQty(l.quantity)} יח׳</span>)}
            </section>
          )}
          {!open.length && short && correct && <p style={muted}>ברווחית ההצעה עדיין בכמויות המלאות. כדי שהלקוח לא יחויב על מה שלא קיבל, מתקנים אותה.</p>}
        </div>
        <div style={{ padding: "0.7rem 1rem calc(0.9rem + env(safe-area-inset-bottom, 0px))", borderTop: `1px solid ${tokens.border}`, ...stack("0.5rem") }}>
          {err && <p role="alert" style={toneBox("bad")}>{err}</p>}
          {open.length > 0 ? (
            <>
              <button type="button" onClick={() => onBack(open[0].line)} style={bigBtn()}>להמשיך ללקט</button>
              <button type="button" onClick={onFinish} disabled={busy} style={{ ...smallBtn, justifySelf: "center" }}>{busy ? "שומר…" : `${finish} בכל זאת`}</button>
            </>
          ) : short && correct ? (
            <>
              <button type="button" onClick={correct.go} disabled={busy} style={bigBtn(busy)}>{busy ? "שומר…" : correct.label}</button>
              <div style={{ ...row, justifyContent: "center" }}>
                <button type="button" onClick={onFinish} disabled={busy} style={smallBtn}>{finish} בלי לתקן</button>
                <button type="button" onClick={() => onBack(null)} style={smallBtn}>חזרה</button>
              </div>
            </>
          ) : (
            <>
              <button type="button" onClick={onFinish} disabled={busy} style={bigBtn(busy)}>{busy ? "שומר…" : finish}</button>
              <button type="button" onClick={() => onBack(null)} style={{ ...smallBtn, justifySelf: "center" }}>חזרה</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Product({ l, product, text, by }: { l: QuoteLine; product: Products[string] | undefined; text: string | null; by: string | null }) {
  return (
    <div style={{ display: "flex", gap: "0.6rem", alignItems: "center", minWidth: 0 }}>
      <span style={{ width: 48, height: 48, flex: "0 0 auto", borderRadius: 10, overflow: "hidden", background: "#fff", display: "block" }}>
        <ProductImage pictureLink={product?.picture_link} name={l.description} width={480} rotation={product?.rotation_override}
          imgStyle={{ width: "100%", height: "100%", objectFit: "contain" }} placeholderStyle={{ width: "100%", height: "100%", fontSize: "0.55rem" }} />
      </span>
      <span style={{ flex: 1, minWidth: 0, display: "grid", gap: "0.1rem" }}>
        <span style={{ fontFamily: tokens.assistant, fontWeight: 700, color: tokens.text, overflowWrap: "anywhere", lineHeight: 1.3 }}>{l.description}</span>
        <span style={{ ...muted, fontSize: "0.84rem" }}>שורה {l.line} · {text ?? <bdi dir="ltr">{l.catalog_number || product?.sku || product?.barcode || "ללא קוד"}</bdi>}{by ? ` · ${by}` : ""}</span>
      </span>
      <span style={{ flex: "0 0 auto", minWidth: 44, display: "grid", justifyItems: "center", fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.2rem", color: tokens.text }}>
        {formatQty(l.quantity)}<span style={{ ...muted, fontSize: "0.72rem", fontWeight: 400 }}>יח׳</span>
      </span>
    </div>
  );
}
