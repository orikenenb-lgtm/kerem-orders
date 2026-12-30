"use client";

// For whom is this order? A customer Rivhit knows, or a new one. Asked when an order begins (WhoFirst, one step that can be skipped:
// without him nobody knows what he bought before), and at its end, in the cart. Between the two only a mark says that he was chosen,
// and not his name (D-035). Only managers see it, and it is loaded only for them (managerKit.ts).

import { useEffect, useId, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { addCustomer, cancelChoice, chooseCustomer, clearCustomer, customerIsOld, findCustomers, keepCustomer, useComing, useOrderFor, useTerms, type CustomerCard, type NewCustomer, type OrderFor } from "../../lib/orderFor";
import { askForWhom, asked } from "../../lib/newOrder";
import { closedUnder } from "../../lib/pad";
import { useBackCloses } from "../admin/components/backCloses";
import win from "./boughtBefore.module.css";
import css from "./orderFor.module.css";

const where = (c: { city: string | null; rivhit_id: number }) => [c.city?.trim(), `לקוח ${c.rivhit_id}`].filter(Boolean).join(" · ");

/** So long without an answer: he is told that it takes time. */
const SLOW_MS = 3000;
/** So long after another customer came to the place of a row it cannot be pressed: his finger was on its way to the one before. */
const REST_MS = 350;
const firstMoved = (was: CustomerCard[] | null | undefined, now: CustomerCard[] | null) => {
  const i = (was ?? []).findIndex((c, i) => c.rivhit_id !== now?.[i]?.rivhit_id);
  return i < 0 ? Infinity : i;
};

/** The search and what it found. Also on the order that has not gone to Rivhit yet (app/admin). `coming`: the one he pressed, whose
 *  prices are on their way. He can still press another one. */
export function CustomerSearch({ onPick, busy, coming = null }: { onPick: (c: CustomerCard) => void; busy?: boolean; coming?: number | null }) {
  const id = useId();
  const [q, setQ] = useState("");
  const [answer, setAnswer] = useState<{ q: string; rows: CustomerCard[] | null; restsFrom: number } | null>(null);
  const [slow, setSlow] = useState(false);
  const [again, setAgain] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const term = q.trim();
  /** On whom his finger went down ("" = on nobody). The answer may come while it is down, and the browser would give the press to
   *  whoever stands there now: another customer, and the order goes to him. */
  const down = useRef<string | null>(null);
  useEffect(() => {
    field.current?.focus({ preventScroll: true });
    const on = (e: PointerEvent) => { down.current = (e.target as Element).closest?.("[data-card]")?.getAttribute("data-card") ?? ""; };
    window.addEventListener("pointerdown", on, true);
    return () => window.removeEventListener("pointerdown", on, true);
  }, []);
  useEffect(() => {
    if (!answer || answer.restsFrom === Infinity) return;
    const t = setTimeout(() => setAnswer({ ...answer, restsFrom: Infinity }), REST_MS);
    return () => clearTimeout(t);
  }, [answer]);
  useEffect(() => {
    let live = true;
    const got = (rows: CustomerCard[] | null) => { if (!live) return; clearTimeout(late); setSlow(false); setAnswer((was) => ({ q: term, rows, restsFrom: Math.min(firstMoved(was?.rows, rows), was?.restsFrom ?? Infinity) })); };
    const t = setTimeout(() => { void findCustomers(term).then(got, () => got(null)); }, term ? 250 : 0), late = setTimeout(setSlow, SLOW_MS, true);
    return () => { live = false; clearTimeout(t); clearTimeout(late); setSlow(false); };
  }, [term, again]);
  /** What he sees is the answer to what he wrote. Until that is here the rows of before stay, so nothing jumps under his fingers. */
  const ready = answer?.q === term, rows = answer?.rows ?? null, failed = ready && rows === null;
  const chosen = rows?.find((c) => c.rivhit_id === coming);
  const restsFrom = answer?.restsFrom ?? Infinity;
  const press = (e: MouseEvent, c: CustomerCard, i: number) => {
    // detail 0: with the keys, or a screen reader.
    if (i >= restsFrom || c === chosen || (e.detail > 0 && down.current !== null && down.current !== String(c.rivhit_id))) return;
    onPick(c);
  };
  return (
    <div className={css.search}>
      <label htmlFor={id} className={css.label}>חיפוש לקוח</label>
      <input ref={field} id={id} type="search" value={q} onChange={(e) => { setQ(e.target.value); if (coming !== null) cancelChoice(); }} autoComplete="off" enterKeyHint="search"
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
        placeholder="שם, עיר, טלפון או מספר לקוח" data-autoupdate="ignore" className={css.field} />
      <p role="status" className={css.say}>
        {chosen ? `טוען את המחירים של ${chosen.name}…` : failed ? "" : !ready ? (slow ? "החיבור איטי, עוד רגע…" : term ? "מחפש…" : "טוען את הלקוחות האחרונים…") : !term ? (rows?.length ? "לקוחות אחרונים שהזמנתם להם:" : "כל הלקוחות מרווחית כאן, גם מי שעוד לא נרשם לאתר.") : rows?.length ? "הלקוחות שנמצאו:" : "לא נמצא לקוח כזה. נסו חלק מהשם או מספר טלפון."}
      </p>
      {failed && <p role="alert" className={css.say}>{term ? "החיפוש לא הצליח." : "רשימת הלקוחות לא נטענה."} <button type="button" onClick={() => { setAnswer(null); setAgain((n) => n + 1); }} className={css.link}>נסו שוב</button></p>}
      {!!rows?.length && (
        <ul className={css.rows} aria-busy={!ready}>
          {rows.map((c, i) => (
            <li key={c.rivhit_id}>
              <button type="button" data-card={c.rivhit_id} disabled={busy} aria-disabled={i >= restsFrom || undefined} onClick={(e) => press(e, c, i)} aria-busy={c === chosen || undefined} className={css.row}>
                <span className={css.name}>{c.name}</span>
                <span className={css.meta}>{where(c)}{c.phone ? <> · <bdi dir="ltr">{c.phone}</bdi></> : null}</span>
                {c === chosen ? <span className={css.pill}>טוען…</span> : c.discount_percent > 0 && <span className={css.pill}>הנחה {c.discount_percent}%</span>}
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
  useEffect(() => { first.current?.focus({ preventScroll: true }); first.current?.form?.scrollIntoView({ block: "start" }); }, []);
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
    <form onSubmit={save} noValidate aria-label="לקוח חדש" className={css.fresh}>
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

const NO_PRICES = "המחירים של הלקוח לא נטענו, ולכן הוא לא נבחר. נסו שוב.";

export default function OrderForBox() {
  const f = useOrderFor(), { pct } = useTerms(), coming = useComing();
  const [open, setOpen] = useState<"" | "find" | "new">("");
  const [err, setErr] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  /** Also from one to the other: whoever is still on his way does not come any more. */
  const show = (what: "" | "find" | "new") => { cancelChoice(); setErr(""); setOpen(what); };
  const close = () => { closedUnder(); show(""); setTimeout(() => button.current?.focus({ preventScroll: true }), 0); };
  const pick = async (c: CustomerCard) => {
    setErr("");
    const got = await chooseCustomer(c);
    if (got === "chosen") close();
    // He closed the cart meanwhile, and would not see that it is still the one before.
    else if (got === "failed") { if (button.current) setErr(NO_PRICES); else askForWhom(); }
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
        <button ref={button} type="button" aria-expanded={open === "find"} onClick={() => (open === "find" ? close() : show("find"))} className={css.change}>{open === "find" ? "סגירה" : f ? "החלפה" : "בחירת לקוח"}</button>
        <button type="button" aria-expanded={open === "new"} onClick={() => (open === "new" ? close() : show("new"))} className={css.change}>{open === "new" ? "סגירה" : f?.added ? "תיקון הפרטים" : "לקוח חדש"}</button>
      </div>
      {open === "find" && <CustomerSearch onPick={(c) => void pick(c)} coming={coming} />}
      {open === "new" && <NewCustomerForm was={f?.added} onDone={(c) => { addCustomer(c); close(); }} />}
      {open && f && <button type="button" onClick={() => { clearCustomer(); close(); }} className={css.link}>ביטול הבחירה</button>}
      {err && <p role="alert" className={css.say}>{err}</p>}
    </section>
  );
}

/** The mark over the products: chosen or not. Whoever wants to see him, or another one, presses it. */
export function WhoMark() {
  const f = useOrderFor(), coming = useComing();
  return (
    <button type="button" aria-haspopup="dialog" onClick={askForWhom} className={css.mark} data-chosen={f ? "" : undefined}>
      <span aria-hidden="true">👤</span>{coming !== null ? "טוען את הלקוח…" : f ? <>הלקוח נבחר <span aria-hidden="true">✓</span></> : "לאיזה לקוח?"}
    </button>
  );
}

/** The first step of an order. */
export function WhoFirst() {
  const f = useOrderFor(), coming = useComing();
  const box = useRef<HTMLDialogElement>(null);
  const [fresh, setFresh] = useState(false);
  const [bad, setBad] = useState(false);
  const [old] = useState(customerIsOld);
  useEffect(() => {
    const d = box.current;
    if (!d || d.open) return;
    d.showModal();
    // With a finger the last customers are right here, and the keyboard would cover them.
    if (window.matchMedia("(pointer: fine)").matches) d.querySelector("input")?.focus();
  }, []);
  const close = () => { closedUnder(); cancelChoice(); box.current?.close(); };
  useBackCloses(close);
  /** In whatever way it was closed. A customer of yesterday stays only with "להמשיך עם" (lib/newOrder.ts). */
  const closed = () => { cancelChoice(); if (customerIsOld()) clearCustomer(); asked(); };
  const pick = async (c: CustomerCard) => {
    setBad(false);
    const got = await chooseCustomer(c);
    if (got === "chosen") close(); else setBad(got === "failed");
  };
  return createPortal(
    // The cart listens to the keys of the whole page; what is pressed in here is not for it.
    <dialog ref={box} aria-label="לאיזה לקוח ההזמנה?" onClose={closed} onKeyDown={(e) => e.stopPropagation()}
      // A tap beside it closes the question, but does not throw away a customer who is half written.
      onClick={(e) => { e.stopPropagation(); if (e.target === box.current && !fresh) close(); }} className={`${win.dialog} ${css.high}`}>
      <div className={win.inside}>
        <div className={win.head}>
          <h2 className={win.title}>לאיזה לקוח ההזמנה?</h2>
          <button type="button" onClick={close} aria-label="סגירה" className={win.close}>×</button>
        </div>
        {f && !fresh && <button type="button" onClick={() => { keepCustomer(); close(); }} className={css.keep}>להמשיך עם {f.name}{old ? "?" : ""}</button>}
        {f && !fresh && old && <p className={win.say}>הלקוח נבחר לפני יותר מ־12 שעות, והעגלה עוד פתוחה.</p>}
        {fresh ? <NewCustomerForm was={f?.added} onDone={(c) => { addCustomer(c); close(); }} /> : <CustomerSearch onPick={(c) => void pick(c)} coming={coming} />}
        {bad && <p role="alert" className={win.bad}>{NO_PRICES}</p>}
        <div className={css.head}>
          <button type="button" onClick={() => { cancelChoice(); setBad(false); setFresh(!fresh); }} className={win.all}>{fresh ? "חזרה לחיפוש" : "לקוח חדש"}</button>
          <button type="button" onClick={() => { clearCustomer(); close(); }} className={win.all}>בלי לקוח בינתיים</button>
        </div>
      </div>
    </dialog>, document.body);
}
