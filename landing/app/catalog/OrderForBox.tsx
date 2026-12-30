"use client";

// For whom is this order? A customer Rivhit knows, or a new one. Asked when an order begins (WhoFirst, one step that can be skipped:
// without him nobody knows what he bought before), and at its end, in the cart. Between the two only a mark says that he was chosen,
// and not his name (D-035). Only managers see it, and it is loaded only for them (managerKit.ts).

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { addCustomer, chooseCustomer, clearCustomer, findCustomers, useOrderFor, useTerms, type CustomerCard, type NewCustomer, type OrderFor } from "../../lib/orderFor";
import { askForWhom, asked } from "../../lib/newOrder";
import win from "./boughtBefore.module.css";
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

/** A customer nobody in Rivhit knows yet. It is stored with the order, so it works while Rivhit is down. Also on an order that waits for
 *  a manager (app/admin). */
export function NewCustomerForm({ was, onDone }: { was?: NewCustomer; onDone: (c: NewCustomer) => void }) {
  const id = useId();
  const [c, setC] = useState<NewCustomer>(was ?? { name: "", phone: "", city: "", vat_number: "" });
  const [err, setErr] = useState("");
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { first.current?.focus({ preventScroll: true }); }, []);
  const save = (e: FormEvent) => {
    e.preventDefault();
    const x: NewCustomer = { name: c.name.trim(), phone: c.phone.trim(), city: c.city.trim(), vat_number: c.vat_number.replace(/\D/g, "") };
    if (!x.name) { setErr("כתבו את שם הלקוח."); first.current?.focus(); return; }
    // An old number of a person may come without the zero in front of it.
    if (c.vat_number.trim() && !/^\d{8,9}$/.test(x.vat_number)) { setErr("מספר עוסק או ח.פ. הוא 9 ספרות. בדקו אותו, או השאירו ריק."); return; }
    onDone(x);
  };
  const field = (key: keyof NewCustomer, label: string, more: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div className={css.pair}>
      <label htmlFor={id + key} className={css.label}>{label}</label>
      <input ref={key === "name" ? first : undefined} id={id + key} value={c[key]} onChange={(e) => { setErr(""); setC({ ...c, [key]: e.target.value }); }} autoComplete="off" maxLength={80} className={css.field} {...more} />
    </div>
  );
  return (
    <form onSubmit={save} noValidate aria-label="לקוח חדש" className={css.search}>
      {field("name", "שם הלקוח או העסק (חובה)", { "aria-required": true })}
      {field("phone", "טלפון", { inputMode: "tel", dir: "ltr", style: { textAlign: "right" }, maxLength: 20 })}
      {field("city", "עיר")}
      {field("vat_number", "מספר עוסק או ח.פ.", { inputMode: "numeric", dir: "ltr", style: { textAlign: "right" }, maxLength: 12 })}
      {err && <p role="alert" className={css.wrong}>{err}</p>}
      <button type="submit" className={css.save}>שמירת הלקוח</button>
    </form>
  );
}

/** What his prices did to the order, in one line. */
function pricesNote(f: OrderFor, pct: number): string {
  const his = f.discount_percent;
  if (pct > 0) return `המחירים נשארו לפי ההנחה של ${pct}% שקבעתם להזמנה${his > 0 ? `, במקום ההנחה הקבועה של ${f.name} (${his}%)` : ""}.`;
  if (his > 0) return `המחירים עודכנו לפי ההנחה של ${f.name} (${his}%).`;
  return f.overrides.length ? `המחירים עודכנו לפי המחירים המיוחדים של ${f.name}.` : "";
}

export default function OrderForBox() {
  const f = useOrderFor(), { pct } = useTerms();
  const [open, setOpen] = useState<"" | "find" | "new">("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(""); setErr(""); setTimeout(() => button.current?.focus({ preventScroll: true }), 0); };
  const pick = async (c: CustomerCard) => {
    setBusy(true);
    const ok = await chooseCustomer(c).catch(() => false);
    setBusy(false);
    if (ok) close(); else setErr("המחירים של הלקוח לא נטענו, ולכן הוא לא נבחר. נסו שוב.");
  };
  const note = f && pricesNote(f, pct);
  return (
    <section aria-label="לקוח ההזמנה" className={css.box} data-chosen={f ? "" : undefined} data-ask={f ? undefined : ""}>
      <div className={css.who}>
        <span className={css.small}>{f ? "הזמנה עבור" : "הזמנה ללקוח"}</span>
        <strong className={css.title}>{f ? f.name : "לאיזה לקוח ההזמנה?"}</strong>
        {f && <span className={css.meta}>{f.added ? [f.city, "לקוח חדש, הכרטיס שלו ברווחית ייפתח עם ההזמנה"].filter(Boolean).join(" · ") : where(f)}</span>}
      </div>
      <p role="status" className={css.note}>{note}</p>
      <div className={css.head}>
        <button ref={button} type="button" aria-expanded={open === "find"} onClick={() => (open === "find" ? close() : setOpen("find"))} className={css.change}>{open === "find" ? "סגירה" : f ? "החלפה" : "בחירת לקוח"}</button>
        <button type="button" aria-expanded={open === "new"} onClick={() => (open === "new" ? close() : setOpen("new"))} className={css.change}>{open === "new" ? "סגירה" : f?.added ? "תיקון הפרטים" : "לקוח חדש"}</button>
      </div>
      {open === "find" && <CustomerSearch onPick={(c) => void pick(c)} busy={busy} />}
      {open === "new" && <NewCustomerForm was={f?.added} onDone={(c) => { addCustomer(c); close(); }} />}
      {open && f && <button type="button" onClick={() => { clearCustomer(); close(); }} className={css.link}>ביטול הבחירה</button>}
      {err && <p role="alert" className={css.say}>{err}</p>}
    </section>
  );
}

/** The mark over the products: chosen or not. Whoever wants to see him, or another one, presses it. */
export function WhoMark() {
  const f = useOrderFor();
  return (
    <button type="button" aria-haspopup="dialog" onClick={askForWhom} className={css.mark} data-chosen={f ? "" : undefined}>
      <span aria-hidden="true">👤</span>{f ? <>הלקוח נבחר <span aria-hidden="true">✓</span></> : "לאיזה לקוח?"}
    </button>
  );
}

/** The first step of an order. */
export function WhoFirst() {
  const f = useOrderFor();
  const box = useRef<HTMLDialogElement>(null);
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    const d = box.current;
    if (!d || d.open) return;
    d.showModal();
    // With a finger the last customers are right here, and the keyboard would cover them.
    if (window.matchMedia("(pointer: fine)").matches) d.querySelector("input")?.focus();
  }, []);
  const close = () => box.current?.close();
  const pick = async (c: CustomerCard) => {
    setBusy(true); setBad(false);
    const ok = await chooseCustomer(c).catch(() => false);
    setBusy(false); setBad(!ok);
    if (ok) close();
  };
  return createPortal(
    // The cart listens to the keys of the whole page; what is pressed in here is not for it.
    <dialog ref={box} aria-label="לאיזה לקוח ההזמנה?" onClose={asked} onKeyDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); if (e.target === box.current) close(); }} className={win.dialog}>
      <div className={win.inside}>
        <div className={win.head}>
          <h2 className={win.title}>לאיזה לקוח ההזמנה?</h2>
          <button type="button" onClick={close} aria-label="סגירה" className={win.close}>×</button>
        </div>
        {f && !fresh && <button type="button" onClick={close} className={css.keep}>להמשיך עם {f.name}</button>}
        {fresh ? <NewCustomerForm was={f?.added} onDone={(c) => { addCustomer(c); close(); }} /> : <CustomerSearch onPick={(c) => void pick(c)} busy={busy} />}
        {bad && <p role="alert" className={win.bad}>המחירים של הלקוח לא נטענו, ולכן הוא לא נבחר. נסו שוב.</p>}
        <div className={css.head}>
          <button type="button" onClick={() => { setBad(false); setFresh(!fresh); }} className={win.all}>{fresh ? "חזרה לחיפוש" : "לקוח חדש"}</button>
          <button type="button" onClick={() => { clearCustomer(); close(); }} className={win.all}>בלי לקוח בינתיים</button>
        </div>
      </div>
    </dialog>, document.body);
}
