"use client";

// On every product of a manager's order: when this customer bought it last, how many and at what price. A tap opens his last five
// times, each with a button that gives this order the same price, and everybody else who bought the product.
// Loaded only for managers (managerKit.ts). What is bought and what is only ordered: supabase/2026-12-last-bought.sql.

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cancelChoice, chooseCustomer, setPrice, useComing, useOrderFor, type CustomerCard } from "../../lib/orderFor";
import { bookDay } from "../../lib/collect";
import { closedUnder } from "../../lib/pad";
import { askAgain, many, shortDay, useBefore, verb, whoBought, type Before, type Buyer } from "../../lib/lastBought";
import { ils } from "../../lib/ui";
import { useBackCloses } from "../admin/components/backCloses";
import { CustomerSearch } from "./OrderForBox";
import css from "./boughtBefore.module.css";
import ask from "./orderFor.module.css";

const WORDS: Record<Exclude<Before, unknown[]>, [string, string]> = {
  nobody: ["מה קנה קודם?", "בחירת לקוח"], wait: ["קנייה קודמת", "טוען…"], failed: ["הקניות לא נטענו", "ניסיון נוסף"],
  never: ["לא קנה את זה", "אין קנייה קודמת"], unknown: ["קנייה קודמת", "אין עדיין נתון"],
};

/** `inLine`: on a line of the cart, where there is less room. */
export default function BoughtBefore({ id, name, price, inLine }: { id: string; name: string; /** What it costs in this order now. */ price: number | null; inLine?: boolean }) {
  const before = useBefore(id);
  const [open, setOpen] = useState(false);
  const known = typeof before !== "string", last = known ? before[0] : null;
  const [top, under] = last ? [`${verb(last[0])} ${shortDay(last[1])}`, many(last[2], last[3])] : WORDS[before as Exclude<Before, unknown[]>];
  // In the cart the customer is chosen right under the lines, and "unknown" beside sixty of them says nothing.
  if (inLine && !last) return null;
  return (
    <>
      <button type="button" aria-haspopup="dialog" onClick={() => (before === "failed" ? askAgain() : setOpen(true))} aria-label={`${top}, ${under} — ${name}`} className={inLine ? css.inLine : css.tile} data-known={last ? "" : undefined}>
        <span>{top}</span><b>{under}</b>
      </button>
      {open && <Times id={id} name={name} price={price} before={before} onClose={() => setOpen(false)} />}
    </>
  );
}

function Times({ id, name, price: now, before, onClose }: { id: string; name: string; price: number | null; before: Before; onClose: () => void }) {
  const f = useOrderFor(), coming = useComing();
  const box = useRef<HTMLDialogElement>(null);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    const d = box.current;
    if (d && !d.open) d.showModal();
  }, []);
  useBackCloses(() => box.current?.close());
  const pick = async (c: CustomerCard) => {
    setBad(false);
    const got = await chooseCustomer(c);
    if (got === "chosen") closedUnder(); // the list is gone, and his purchases stand there
    setBad(got === "failed");
  };
  return createPortal(
    // The cart listens to the keys of the whole page; what is pressed in here is not for it.
    <dialog ref={box} aria-label={`קניות קודמות — ${name}`} onClose={() => { cancelChoice(); onClose(); }} onKeyDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); if (e.target === box.current) box.current.close(); }} className={f ? css.dialog : `${css.dialog} ${ask.high}`}>
      <div className={css.inside}>
        <div className={css.head}>
          <h2 className={css.title}>{name}</h2>
          <button type="button" onClick={() => box.current?.close()} aria-label="סגירה" className={css.close}>×</button>
        </div>
        {!f ? (
          <>
            <p className={css.say}>בחרו את הלקוח של ההזמנה, ועל כל מוצר יופיע מתי קנה אותו, כמה ובאיזה מחיר. גם המחירים יהיו שלו.</p>
            <CustomerSearch onPick={(c) => void pick(c)} coming={coming} />
            {bad && <p role="alert" className={css.bad}>המחירים של הלקוח לא נטענו, ולכן הוא לא נבחר. נסו שוב.</p>}
          </>
        ) : (
          <section aria-label="הקניות שלו">
            <h3 className={css.who}>{f.name}</h3>
            {typeof before === "string" ? (
              <p role="status" className={css.say}>{before === "wait" ? "טוען…" : before === "never" ? (f.added ? "לקוח חדש, עוד אין לו קניות." : "לא קנה את המוצר הזה מאז ינואר 2025.") : before === "failed" ? "הקניות לא נטענו. בדקו את החיבור." : "לא מצאנו קנייה של המוצר הזה, אבל לא כל החשבוניות שלו נקראו מרווחית. ייתכן שקנה."}</p>
            ) : (
              <ul className={css.rows}>
                {before.map(([kind, day, quantity, price], i) => (
                  <li key={i} className={css.row}>
                    <span className={css.when}><b>{bookDay(day)}</b><small>{kind === "invoice" ? "חשבונית" : kind === "quote" ? "הצעת מחיר" : "הזמנה מהאתר"}</small></span>
                    <span className={css.what}>{many(quantity, price)}</span>
                    {now === price ? <span className={css.on}>✓ המחיר עכשיו</span>
                      : <button type="button" onClick={() => setPrice(id, price)} aria-label={`לתת עכשיו את המחיר ${ils(price)}`} className={css.take}>לתת מחיר זה</button>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        <Others id={id} />
      </div>
    </dialog>, document.body);
}

/** Everybody who bought it, one line for each. Asked for only when he wants to see it. */
function Others({ id }: { id: string }) {
  const [rows, setRows] = useState<Buyer[] | "wait" | "failed" | null>(null);
  const load = () => { setRows("wait"); void whoBought(id).then((x) => setRows(x ?? "failed"), () => setRows("failed")); };
  if (rows === null) return <button type="button" onClick={load} className={css.all}>כל הלקוחות שקנו את המוצר</button>;
  return (
    <section aria-label="כל הלקוחות שקנו את המוצר">
      <h3 className={css.who}>כל הלקוחות שקנו</h3>
      {rows === "wait" ? <p role="status" className={css.say}>טוען…</p>
        : rows === "failed" ? <p role="alert" className={css.bad}>הרשימה לא נטענה. <button type="button" onClick={load} className={css.again}>נסו שוב</button></p>
        : rows.length === 0 ? <p role="status" className={css.say}>עוד אין אצלנו קניות של המוצר הזה.</p> : (
          <ul className={css.rows}>
            {rows.map((r) => (
              <li key={r.customer} className={css.row}>
                <span className={css.when}><b>{r.name}</b><small>{verb(r.kind)} {bookDay(r.day)}</small></span>
                <span className={css.what}>{many(r.quantity, r.price)}</span>
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}
