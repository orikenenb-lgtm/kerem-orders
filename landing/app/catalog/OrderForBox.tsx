"use client";

// For whom is this order? Only managers see it, above the list and in the cart. Loaded only for them (Browse, CartDrawer).

import { useEffect, useId, useRef, useState } from "react";
import { chooseCustomer, clearCustomer, findCustomers, useOrderFor, type CustomerCard } from "../../lib/orderFor";
import css from "./orderFor.module.css";

const where = (c: { city: string | null; rivhit_id: number }) => [c.city?.trim(), `לקוח ${c.rivhit_id}`].filter(Boolean).join(" · ");

/** The search and what it found. Also on the order that has not gone to Rivhit yet (app/admin). */
export function CustomerSearch({ onPick, busy }: { onPick: (c: CustomerCard) => void; busy?: boolean }) {
  const id = useId();
  const [q, setQ] = useState("");
  const [answer, setAnswer] = useState<{ q: string; rows: CustomerCard[] | null } | null>(null);
  const [again, setAgain] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const term = q.trim();
  useEffect(() => { field.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => { void findCustomers(term).then((rows) => { if (live) setAnswer({ q: term, rows }); }, () => { if (live) setAnswer({ q: term, rows: null }); }); }, term ? 250 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [term, again]);
  const shown = answer?.q === term ? answer : null;
  return (
    <div className={css.search}>
      <label htmlFor={id} className={css.label}>חיפוש לקוח</label>
      <input ref={field} id={id} type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" enterKeyHint="search"
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
        placeholder="שם, עיר, טלפון או מספר לקוח" data-autoupdate="ignore" className={css.field} />
      <p role="status" className={css.say}>
        {!shown ? (term ? "מחפש…" : "") : shown.rows === null ? "" : !term ? (shown.rows.length ? "לקוחות אחרונים שהזמנתם להם:" : "כל הלקוחות מרווחית כאן, גם מי שעוד לא נרשם לאתר.") : shown.rows.length ? "" : "לא נמצא לקוח כזה. נסו חלק מהשם או מספר טלפון."}
      </p>
      {shown?.rows === null && <p role="alert" className={css.say}>החיפוש לא הצליח. <button type="button" onClick={() => { setAnswer(null); setAgain((n) => n + 1); }} className={css.link}>נסו שוב</button></p>}
      {!!shown?.rows?.length && (
        <ul className={css.rows}>
          {shown.rows.map((c) => (
            <li key={c.rivhit_id}>
              <button type="button" disabled={busy} onClick={() => onPick(c)} className={css.row}>
                <span className={css.name}>{c.name}</span>
                <span className={css.meta}>{where(c)}{c.phone ? <> · <bdi dir="ltr">{c.phone}</bdi></> : null}</span>
                {c.discount_percent > 0 && <span className={css.pill}>הנחה {c.discount_percent}%</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function OrderForBox({ ask = false }: { /** The cart: the order cannot go without him. */ ask?: boolean }) {
  const f = useOrderFor();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); setErr(""); setTimeout(() => button.current?.focus({ preventScroll: true }), 0); };
  const pick = async (c: CustomerCard) => {
    setBusy(true);
    const ok = await chooseCustomer(c).catch(() => false);
    setBusy(false);
    if (ok) close(); else setErr("המחירים של הלקוח לא נטענו, ולכן הוא לא נבחר. נסו שוב.");
  };
  return (
    <section aria-label="לקוח ההזמנה" className={css.box} data-chosen={f ? "" : undefined} data-ask={ask && !f ? "" : undefined}>
      <div className={css.head}>
        <div className={css.who}>
          <span className={css.small}>{f ? "הזמנה עבור" : "הזמנה ללקוח"}</span>
          <strong className={css.title}>{f ? f.name : ask ? "לאיזה לקוח ההזמנה?" : "עוד לא נבחר לקוח"}</strong>
          {f && <span className={css.meta}>{where(f)}{f.discount_percent > 0 ? ` · המחירים אחרי הנחה של ${f.discount_percent}%` : ""}</span>}
        </div>
        <button ref={button} type="button" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))} className={css.change}>{open ? "סגירה" : f ? "החלפה" : "בחירת לקוח"}</button>
      </div>
      {open && <CustomerSearch onPick={(c) => void pick(c)} busy={busy} />}
      {open && f && <button type="button" onClick={() => { clearCustomer(); close(); }} className={css.link}>ביטול הבחירה</button>}
      {err && <p role="alert" className={css.say}>{err}</p>}
    </section>
  );
}
