"use client";

// The prices of the order a manager is making (lib/orderTerms.ts): a percentage for all of it, and the price of one product, on
// its page and in the cart. Loaded only for managers (managerKit.ts).

import { useId, useRef, useState, type ReactNode } from "react";
import { setPercent, setPrice, useTerms } from "../../lib/orderFor";
import { typedPercent, typedPrice } from "../../lib/orderTerms";
import { usePad } from "../../lib/pad";
import { ils } from "../../lib/ui";
import css from "./orderPrice.module.css";

/** A number he types. It counts when he leaves the field; an empty field gives back what stood there. */
function NumberField({ label, id, shown, read, onSet, wrong, auto, onDone }: {
  label?: string; id?: string; shown: string; read: (text: string) => number | null; onSet: (n: number) => void; wrong: (yes: boolean) => void; auto?: boolean; onDone?: () => void;
}) {
  const pad = usePad(true);
  const [draft, setDraft] = useState<string | null>(null);
  const leave = () => {
    const text = draft?.trim();
    setDraft(null);
    if (text && text !== shown) { const n = read(text); wrong(n === null); if (n !== null) onSet(n); }
    onDone?.();
  };
  return (
    <input id={id} aria-label={label} value={draft ?? shown} dir="ltr" {...pad} autoComplete="off" enterKeyHint="done" autoFocus={auto} maxLength={12}
      // What is set is stored, so a new build of the site may load at any time (AutoUpdate).
      data-autoupdate={draft === null ? "ignore" : undefined}
      onFocus={(e) => e.currentTarget.select()} onChange={(e) => { wrong(false); setDraft(e.target.value); }} onBlur={leave}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} className={css.field} />
  );
}
const Wrong = ({ children }: { children: ReactNode }) => <p role="alert" className={css.wrong}>{children}</p>;
const NO_PRICE = "זה לא מחיר. כתבו מספר, למשל 12.50.";

/** One closed line. Open: the percentage of the whole order. */
export function OrderPercent({ top }: { /** Above the list. */ top?: boolean }) {
  const { pct } = useTerms();
  const [open, setOpen] = useState(false);
  const [bad, setBad] = useState(false);
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); setBad(false); setTimeout(() => button.current?.focus({ preventScroll: true }), 0); };
  return (
    <section aria-label="מחיר ההזמנה" className={top ? `${css.box} ${css.top}` : css.box} data-on={pct > 0 ? "" : undefined} data-open={open ? "" : undefined}>
      <button ref={button} type="button" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))} className={css.head}>
        <span>מחיר</span><b>{pct > 0 ? `הנחה של ${pct}% לכל ההזמנה` : "רגיל"}</b><span aria-hidden="true">{open ? "✕" : "✎"}</span>
      </button>
      {open && (
        <div className={css.body}>
          <div className={css.row}>
            <label htmlFor={id} className={css.label}>הנחה לכל ההזמנה</label>
            <NumberField id={id} shown={pct ? String(pct) : ""} read={typedPercent} onSet={setPercent} wrong={setBad} auto />
            <span aria-hidden="true">%</span>
            {/* The number is in as soon as he leaves the field; the button is for whoever looks for one. */}
            <button type="button" onClick={() => { if (!bad) close(); }} className={css.ok}>אישור</button>
          </div>
          {bad && <Wrong>כתבו אחוז בין 0 ל־100, למשל 7.5.</Wrong>}
          <p className={css.say}>במקום ההנחה הקבועה של הלקוח. מחיר שקבעתם ידנית למוצר לא משתנה.</p>
          {pct > 0 && <button type="button" onClick={() => { setPercent(0); close(); }} className={css.link}>ביטול ההנחה</button>}
        </div>
      )}
    </section>
  );
}

type OneProduct = { id: string; /** What stands on the screen now. */ price: number | null; /** Without the price that was set by hand. */ regular: number | null; byHand: boolean };
const Back = ({ id, regular, name }: { id: string; regular: number | null; name?: string }) => (
  <button type="button" onClick={() => setPrice(id, null)} aria-label={name && `החזרת המחיר הרגיל — ${name}`} className={css.link}>החזרה{regular === null ? " למחיר הרגיל" : ` ל־${ils(regular)}`}</button>
);

/** At the top of a product. */
export function UnitPrice({ id, price, regular, byHand }: OneProduct) {
  const [bad, setBad] = useState(false);
  const field = useId();
  return (
    <section aria-label="מחיר בהזמנה הזאת" className={css.box} data-on={byHand ? "" : undefined}>
      <div className={css.row}>
        <label htmlFor={field} className={css.label}>מחיר ליחידה</label>
        <NumberField id={field} shown={price === null ? "" : price.toFixed(2)} read={typedPrice} onSet={(n) => setPrice(id, n)} wrong={setBad} />
        <span aria-hidden="true">₪</span>
        {byHand ? <><span className={css.mark}>מחיר ידני</span><Back id={id} regular={regular} /></> : <span className={css.say}>להזמנה הזאת בלבד</span>}
      </div>
      {bad && <Wrong>{NO_PRICE}</Wrong>}
    </section>
  );
}

/** On a line of the cart: the price, and a tap on it changes it. */
export function LinePrice({ id, name, price, regular, byHand }: OneProduct & { name: string; price: number }) {
  const [open, setOpen] = useState(false);
  const [bad, setBad] = useState(false);
  return (
    <div className={css.line}>
      {open ? (
        <span className={css.row}>
          <NumberField label={`מחיר ליחידה — ${name}`} shown={price.toFixed(2)} read={typedPrice} onSet={(n) => setPrice(id, n)} wrong={setBad} auto onDone={() => setOpen(false)} />
          <span aria-hidden="true">₪ ליח׳</span>
        </span>
      ) : (
        <button type="button" onClick={() => { setBad(false); setOpen(true); }} aria-label={`שינוי המחיר, ${ils(price)} ליחידה — ${name}`} className={css.price}>{ils(price)} ליח׳ <span aria-hidden="true">✎</span></button>
      )}
      {byHand && !open && <><span className={css.mark}>מחיר ידני</span><Back id={id} regular={regular} name={name} /></>}
      {bad && <Wrong>{NO_PRICE}</Wrong>}
    </div>
  );
}

/** On a card of the list: the price is a button, and he types another one in its place. */
export function CardPrice({ id, name, price, regular, byHand, list, discount, special }: OneProduct & { name: string; price: number; list: number | null; discount: number; special: boolean }) {
  const [open, setOpen] = useState(false);
  const [bad, setBad] = useState(false);
  return (
    <div className={css.card}>
      {open ? (
        <span className={css.row}>
          <NumberField label={`מחיר ליחידה — ${name}`} shown={price.toFixed(2)} read={typedPrice} onSet={(n) => setPrice(id, n)} wrong={setBad} auto onDone={() => setOpen(false)} />
          <span aria-hidden="true">₪</span>
        </span>
      ) : (
        <button type="button" onClick={() => { setBad(false); setOpen(true); }} aria-label={`שינוי המחיר, ${ils(price)} ליחידה — ${name}`} className={css.big} data-low={byHand || special || discount > 0 ? "" : undefined}>{ils(price)}<span aria-hidden="true" className={css.pen}>✎</span></button>
      )}
      {!open && byHand && <><span className={css.mark}>מחיר ידני</span><Back id={id} regular={regular} name={name} /></>}
      {!open && !byHand && special && <span className={css.good}>מחיר מיוחד</span>}
      {!open && !byHand && !special && discount > 0 && <><s className={css.was}>{ils(list ?? 0)}</s><span className={css.good}>‎-{discount}%</span></>}
      {bad && <Wrong>{NO_PRICE}</Wrong>}
    </div>
  );
}
