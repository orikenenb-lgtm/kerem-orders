"use client";

// Before / after of a correction, for the worker who sends it and for the
// manager who approves it: only what changed, old → new, and what to check.

import { ils, tokens } from "../../../../lib/ui";
import {
  diffLines, formatQty, isItemLine, normText, otherPricesInQuote, toCents,
  type CustomerTerms, type EditLine, type LineChange, type Products, type QuoteLine, type StoredLine, type Tone, type UnmatchedEdit,
} from "../../../../lib/quotes";
import { Notice, Pill } from "./StatusBits";
import { card, muted, row, stack, TONE } from "./styles";

type AnyLine = EditLine | StoredLine;
const KIND: Record<LineChange["kind"], { label: string; tone: Tone }> = {
  added: { label: "נוסף", tone: "ok" }, removed: { label: "הוסר", tone: "bad" }, changed: { label: "שונה", tone: "warn" },
};
const num = { fontFamily: tokens.rubik, fontWeight: 700, color: tokens.text } as const;

/** old → new. The arrow is read aloud as a word. */
function Change({ from, to }: { from: string; to: string }) {
  return (
    <span style={{ display: "inline-flex", gap: "0.35rem", alignItems: "baseline", flexWrap: "wrap" }}>
      <s style={{ color: tokens.body }}>{from}</s>
      <span role="img" aria-label="השתנה ל">←</span>
      <strong style={num}>{to}</strong>
    </span>
  );
}

export default function DiffTable({ kind, base, lines, products }: { kind: "correction" | "new"; base: readonly QuoteLine[]; lines: readonly AnyLine[]; products: Products }) {
  const d = diffLines(base, lines, products);
  const isNew = kind === "new";
  return (
    <section aria-label={isNew ? "הפריטים בהצעה" : "מה משתנה"} data-testid="q-diff" style={stack("0.5rem")}>
      <div style={{ ...card, padding: "0.75rem 0.85rem", ...row, justifyContent: "space-between" }}>
        <span style={muted}>{isNew ? "סה״כ ההצעה" : "סה״כ"}</span>
        <span data-testid="q-diff-total" style={{ fontSize: "1.15rem" }}>
          {isNew || toCents(d.old_total) === toCents(d.new_total) ? <strong style={num}>{ils(d.new_total)}</strong> : <Change from={ils(d.old_total)} to={ils(d.new_total)} />}
        </span>
      </div>
      {!d.changes.length && <p style={muted}>אין שינוי בפריטים.</p>}
      <ul style={{ ...stack("0.45rem"), margin: 0, padding: 0 }}>
        {d.changes.map((c, i) => <Row key={`${c.src_line ?? "a"}-${i}`} c={c} isNew={isNew} base={base} products={products} />)}
      </ul>
      {!isNew && d.same_count > 0 && <p style={muted}>{d.same_count === 1 ? "שורה אחת" : `${d.same_count} שורות`} בלי שינוי.</p>}
    </section>
  );
}

function Row({ c, isNew, base, products }: { c: LineChange; isNew: boolean; base: readonly QuoteLine[]; products: Products }) {
  const p = products[String(c.item_id)];
  const others = c.kind === "added" ? otherPricesInQuote(c.item_id, c.new_price, base) : [];
  const k = KIND[c.kind];
  return (
    <li data-testid={`q-diff-${c.kind}`} style={{ ...card, listStyle: "none", padding: "0.6rem 0.75rem", borderInlineStart: isNew ? undefined : `5px solid ${TONE[k.tone].fg}`, ...stack("0.25rem") }}>
      <span style={{ display: "flex", gap: "0.5rem", alignItems: "flex-start", justifyContent: "space-between" }}>
        <strong style={{ fontFamily: tokens.assistant, color: tokens.text, minWidth: 0, overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>{c.description}</strong>
        {!isNew && <span style={{ flex: "0 0 auto" }}><Pill tone={k.tone}>{k.label}</Pill></span>}
      </span>
      {(c.catalog_number || p?.sku) && <span style={{ ...muted, fontSize: "0.84rem" }}><bdi dir="ltr">{c.catalog_number || p?.sku}</bdi></span>}
      {c.kind === "changed" ? (
        <span style={{ ...muted, ...row, gap: "0.2rem 1rem" }}>
          <span>כמות: {toCents(c.old_quantity) === toCents(c.new_quantity) ? formatQty(c.new_quantity ?? 0) : <Change from={formatQty(c.old_quantity ?? 0)} to={formatQty(c.new_quantity ?? 0)} />}</span>
          <span>מחיר: {toCents(c.old_price) === toCents(c.new_price) ? ils(c.new_price ?? 0) : <Change from={ils(c.old_price ?? 0)} to={ils(c.new_price ?? 0)} />}</span>
          <span>סה״כ: <Change from={ils(c.old_total)} to={ils(c.new_total)} /></span>
        </span>
      ) : c.kind === "removed" ? (
        <span style={muted}>היה: {formatQty(c.old_quantity ?? 0)} × {ils(c.old_price ?? 0)} = {ils(c.old_total)}</span>
      ) : (
        <span style={muted}>{c.new_price === null ? `כמות ${formatQty(c.new_quantity ?? 0)} · אין מחיר` : <>{formatQty(c.new_quantity ?? 0)} × {ils(c.new_price)} = <strong style={num}>{ils(c.new_total)}</strong></>}</span>
      )}
      <span style={{ ...row, gap: "0.35rem" }}>
        {c.missing_price && <Pill tone="bad">אין מחיר במחירון</Pill>}
        {c.manual_price && <Pill tone="warn">מחיר שנקבע ידנית</Pill>}
        {c.kind === "added" && !c.missing_price && !c.manual_price && <Pill tone="info">מחיר מחירון כללי</Pill>}
        {c.kind === "added" && p && !p.is_active && <Pill tone="warn">לא מוצג באתר</Pill>}
      </span>
      {others.length > 0 && <Notice tone="warn">שימו לב: אותו פריט כבר בהצעה במחיר {others.map((x) => ils(x)).join(", ")}.</Notice>}
    </li>
  );
}

/** What a person has to look at before sending or approving. */
export function ReviewWarnings({ customer, duplicateOf, lines, canPrice, onOpenDuplicate }: {
  customer: CustomerTerms | null; duplicateOf: string | null; lines: readonly StoredLine[]; canPrice: boolean; onOpenDuplicate?: () => void;
}) {
  const discount = Number(customer?.discount_percent ?? 0);
  const added = lines.some((l) => l.src_line === null && l.price_source === "catalog");
  const missing = lines.filter((l) => isItemLine(l) && l.price_source === "missing").length;
  return (
    <>
      {duplicateOf && (
        <Notice tone="bad" testId="q-duplicate">
          כבר יש הצעה חדשה ללקוח הזה מהיום האחרון, עם אותם פריטים וכמויות. בדקו שזו לא הצעה כפולה.
          {onOpenDuplicate && <> <button type="button" onClick={onOpenDuplicate} style={{ background: "none", border: "none", padding: "0.7rem 0.3rem", minHeight: 44, color: "inherit", font: "inherit", fontWeight: 700, textDecoration: "underline", cursor: "pointer" }}>להצעה השנייה</button></>}
        </Notice>
      )}
      {added && (discount > 0 || !!customer?.price_list_id) && (
        <Notice tone="warn" testId="q-customer-terms">
          ללקוח יש {[discount > 0 && `הנחה של ${formatQty(discount)}%`, !!customer?.price_list_id && "מחירון משלו"].filter(Boolean).join(" ו")}. הפריטים שנוספו הם במחיר המחירון הכללי{discount > 0 ? ", בלי ההנחה" : ""}.
        </Notice>
      )}
      {missing > 0 && <Notice tone="bad" testId="q-missing-price">{missing === 1 ? "לפריט אחד" : `ל-${missing} פריטים`} אין מחיר במחירון. {canPrice ? "קבעו מחיר, או הסירו את הפריט. בלי מחיר אי אפשר לאשר." : "אפשר לשלוח למנהל, והוא יקבע מחיר לפני האישור."}</Notice>}
    </>
  );
}

/** `before` null = not known. `after` null = the comments stay as they are. `done` = it has already happened. */
export function CommentsDiff({ kind, before, after, done = false }: { kind: "correction" | "new"; before: string | null; after: string | null; done?: boolean }) {
  if (after === null || (before !== null && normText(before) === normText(after))) return null;
  const text = { ...muted, whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as const;
  return (
    <section aria-label="הערות ההצעה" style={{ ...card, padding: "0.75rem 0.85rem", ...stack("0.3rem") }}>
      <strong style={{ ...num, fontSize: "0.95rem" }}>{kind === "new" ? "הערות" : done ? "ההערות של ההצעה השתנו" : "ההערות של ההצעה ישתנו"}</strong>
      {kind === "correction" && before !== null && <span style={text}>היה: {normText(before) || "ריק"}</span>}
      <span style={{ ...text, color: tokens.text }}>{kind === "new" ? "" : done ? "אחרי התיקון: " : "יהיה: "}{normText(after) || "ריק"}</span>
    </section>
  );
}

/** Edits whose line is no longer in the quote. A person repeats them by hand. */
export function UnmatchedList({ list }: { list: readonly UnmatchedEdit[] }) {
  if (!list.length) return null;
  return (
    <div data-testid="q-unmatched" style={{ border: `1px solid ${TONE.bad.line}`, background: TONE.bad.bg, color: TONE.bad.fg, borderRadius: 12, padding: "0.6rem 0.8rem", fontFamily: tokens.assistant, ...stack("0.35rem") }}>
      <strong>שינויים שלא עברו ({list.length})</strong>
      <span>{list.length === 1 ? "השורה הזאת השתנתה ברווחית. בדקו אותה ותקנו ידנית אם צריך." : "השורות האלה השתנו ברווחית. בדקו אותן ותקנו ידנית אם צריך."}</span>
      <ul style={{ margin: 0, paddingInlineStart: "1.1rem" }}>
        {list.map((u) => (
          <li key={u.src_line} style={{ overflowWrap: "anywhere" }}>
            {u.description}: {u.action === "removed" ? "ביקשתם להסיר" : [
              toCents(u.new_quantity) !== toCents(u.old_quantity) && `ביקשתם כמות ${formatQty(u.new_quantity ?? 0)} במקום ${formatQty(u.old_quantity)}`,
              u.new_price !== null && `ביקשתם מחיר ${ils(u.new_price)}`,
            ].filter(Boolean).join(", ")}
          </li>
        ))}
      </ul>
    </div>
  );
}
