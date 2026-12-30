"use client";

// "דיבור או הדבקה": what a manager says, dictates or pastes becomes lines of the order he is writing. One field, the microphone, what
// was understood, and one button. A line that is not certain waits for him and does not go in (lib/orderWords.ts, D-050).
// Loaded only for managers (managerKit.ts).

import { memo, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ProductImage from "../components/ProductImage";
import { putInCart, useCartQty } from "../../lib/cartStore";
import { runQuery, whenIdle } from "../../lib/catalogQuery";
import type { Catalog, CatalogRow } from "../../lib/catalogStore";
import { useBought } from "../../lib/lastBought";
import { canListen, listen, type Ended } from "../../lib/listen";
import { useShopCatalog } from "../../lib/orderFor";
import { understand, unitsOf, wordIndex, type Said, type SaidLine, type WordIndex } from "../../lib/orderWords";
import { resolveQuantity, roundedNote, stepOf } from "../../lib/quantity";
import { countLabel, holdPage, ils, num } from "../../lib/ui";
import { priceOf } from "./price";
import Stepper from "./Stepper";
import css from "./sayOrder.module.css";

/** What he did to a line: another product, his own number, out of the list, or it is in the order already. */
type Fix = { id?: string; units?: number; gone?: boolean };
type Row = { key: string; line: SaidLine; row: CatalogRow | null; /** 0 = not known. */ units: number };

const names = new WeakMap<readonly CatalogRow[], WordIndex>();
function namesOf(rows: readonly CatalogRow[]): WordIndex {
  let x = names.get(rows);
  if (!x) names.set(rows, (x = wordIndex(rows as readonly Said[])));
  return x;
}
const asSaid = (p: CatalogRow): Said => ({ ...p, price: p.price ?? 0 });

const HEARD_BY = "kt_voice_told";
const KEYBOARD = "אפשר ללחוץ על המיקרופון שבמקלדת, ולדבר לתוך השדה.";
const WHY: Record<Exclude<Ended, "done">, string> = {
  refused: `הדפדפן לא נתן להשתמש במיקרופון. ${KEYBOARD}`,
  network: `אין חיבור לשירות הדיבור. ${KEYBOARD}`,
  missing: `הדיבור לא עובד במכשיר הזה. ${KEYBOARD}`,
};

export default function SayOrder() {
  const [open, setOpen] = useState(false);
  // Closed by mistake: what he wrote is still there. It ends with the order, like everything of it.
  const [text, setText] = useState("");
  const [fixes, setFixes] = useState<Record<string, Fix>>({});
  const [added, setAdded] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); setTimeout(() => button.current?.focus({ preventScroll: true }), 0); };
  return (
    <div className={css.place} data-autoupdate={text.trim() ? "wait" : undefined}>
      <button ref={button} type="button" aria-haspopup="dialog" onClick={() => { setAdded(0); setOpen(true); }} className={css.open}><Mic /><span>דיבור או הדבקה</span></button>
      <span role="status" className={css.added}>{!open && added > 0 ? `✓ ${added === 1 ? "נוסף" : "נוספו"} ${countLabel(added)}` : ""}</span>
      {open && <Sheet text={text} setText={setText} fixes={fixes} setFixes={setFixes} onClose={close} onAdded={(n, all) => { setAdded((x) => x + n); if (all) { setText(""); setFixes({}); close(); } }} />}
    </div>
  );
}

const Mic = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
    <rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" />
  </svg>
);

function Sheet({ text, setText, fixes, setFixes, onClose, onAdded }: {
  text: string; setText: (t: string) => void; fixes: Record<string, Fix>; setFixes: (f: (was: Record<string, Fix>) => Record<string, Fix>) => void; onClose: () => void;
  /** `all`: nothing waits for him any more. */
  onAdded: (count: number, all: boolean) => void;
}) {
  const id = useId();
  const c = useShopCatalog(), bought = useBought();
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [listening, setListening] = useState(false);
  const [why, setWhy] = useState("");
  const [mic, setMic] = useState(canListen);
  const [tell] = useState(() => { try { return !window.localStorage.getItem(HEARD_BY); } catch { return true; } });
  const [said, setSaid] = useState("");
  const ear = useRef<ReturnType<typeof listen> | null>(null);

  // Like the open cart (CartDrawer.tsx): a step in the history, so that "back" closes it, and Tab stays inside.
  const leave = useRef(onClose);
  useEffect(() => { leave.current = onClose; });
  useEffect(() => {
    const letGo = holdPage(), close = () => leave.current(), step = () => (window.history.state as { ktSay?: boolean } | null)?.ktSay;
    if (!step()) window.history.pushState({ ...window.history.state, ktSay: true }, "");
    window.addEventListener("popstate", close);
    // With a finger the field would bring up the keyboard at once, over what he came for.
    (window.matchMedia("(pointer: coarse)").matches ? box : field).current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { close(); return; }
      if (e.key !== "Tab" || !box.current) return;
      const all = [...box.current.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), textarea")], first = all[0], end = all[all.length - 1], at = document.activeElement;
      if (e.shiftKey ? at === first || at === box.current : at === end || !box.current.contains(at)) { e.preventDefault(); (e.shiftKey ? end : first)?.focus(); }
    };
    document.addEventListener("keydown", onKey);
    const away = () => { if (document.visibilityState === "hidden") ear.current?.stop(); };
    document.addEventListener("visibilitychange", away);
    return () => {
      ear.current?.drop();
      window.removeEventListener("popstate", close);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("visibilitychange", away);
      if (step()) window.history.back();
      letGo();
    };
  }, []);

  // The names are read before the first letter comes, or that letter would wait for them.
  useEffect(() => { whenIdle(() => { namesOf(c.rows); }); }, [c.rows]);

  const speak = () => {
    const before = text.replace(/\s+$/, "");
    setWhy(""); setSaid(""); setListening(true);
    try { window.localStorage.setItem(HEARD_BY, "1"); } catch { /* then it is said again */ }
    ear.current = listen({
      heard: (t) => setText(before ? `${before}\n${t}` : t),
      ended: (how) => { ear.current = null; setListening(false); if (how !== "done") { setWhy(WHY[how]); if (how !== "network") setMic(false); } },
    });
  };
  const write = (t: string) => {
    if (ear.current) { ear.current.drop(); ear.current = null; setListening(false); }
    setSaid(""); setText(t);
  };

  // The letter is drawn at once, the lines follow.
  const late = useDeferredValue(text);
  const got = useMemo(() => (late.trim() && c.rows.length ? understand(late, namesOf(c.rows), { bought: (p) => !!bought?.[p], live: listening }) : null), [late, c.rows, bought, listening]);
  const rows = useMemo(() => {
    const times = new Map<string, number>();
    return (got?.lines ?? []).map((line): Row => {
      const nth = times.get(line.said) ?? 0;
      times.set(line.said, nth + 1);
      const key = `${line.said}#${nth}`, fix = fixes[key];
      const row = c.byId.get(fix?.id ?? (line.one ? line.options[0].id : "")) ?? null;
      const sure = line.sure || (!!row && !line.twice);
      return { key, line, row, units: fix?.units ?? (row && sure && line.amount ? unitsOf(line.amount, asSaid(row)) ?? 0 : 0) };
    }).filter((r) => !fixes[r.key]?.gone);
  }, [got, fixes, c.byId]);
  const ready = rows.filter((r) => r.row && r.units > 0), wait = rows.length - ready.length;
  const fix = useCallback((key: string, f: Fix) => setFixes((was) => ({ ...was, [key]: { ...was[key], ...f } })), [setFixes]);

  const add = () => {
    // What is on the screen is what goes in.
    if (listening || late !== text) return;
    for (const r of ready) putInCart(r.row!, priceOf(r.row!, c).pays, (have) => have + r.units);
    if (wait) { setSaid(`✓ ${ready.length === 1 ? "נוסף" : "נוספו"} ${countLabel(ready.length)}. ${wait === 1 ? "שורה אחת עוד מחכה" : `${num(wait)} שורות עוד מחכות`} לכם.`); setFixes((was) => ({ ...was, ...Object.fromEntries(ready.map((r) => [r.key, { gone: true }])) })); }
    onAdded(ready.length, !wait);
  };

  return createPortal(
    <div className={css.overlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby={`${id}t`} tabIndex={-1} className={css.sheet}>
        <div className={css.head}>
          <h2 id={`${id}t`} className={css.title}>דיבור או הדבקה</h2>
          <button type="button" onClick={onClose} aria-label="סגירה" className={css.close}>×</button>
        </div>
        <div className={css.body}>
          <label htmlFor={id} className={css.label}>מוצרים וכמויות</label>
          <textarea ref={field} id={id} value={text} onChange={(e) => write(e.target.value)} rows={4} dir="rtl" autoComplete="off" spellCheck={false} placeholder={"לדוגמה: נדו ענבים 60\nאו הדבקה של הודעה מווטסאפ"} className={css.text} />
          {mic && (
            <button type="button" onClick={listening ? () => ear.current?.stop() : speak} data-on={listening ? "" : undefined} className={css.mic}><Mic /> {listening ? "מקשיב. לחצו לסיום" : "לחצו ודברו"}</button>
          )}
          {mic && tell && <p className={css.say}>את הקול שומע שירות הדיבור של הדפדפן, והוא כותב אותו כאן.</p>}
          {why && <p role="alert" className={css.bad}>{why}</p>}
          <p role="status" className={css.good}>{said}</p>
          {late.trim() && !c.rows.length ? <p role="status" className={css.say}>המוצרים עוד נטענים…</p> : null}
          {rows.length > 0 && (
            <ul aria-label="מה הבנו" className={css.lines}>
              {rows.map((r) => <Line key={r.key} r={r} c={c} onFix={fix} />)}
            </ul>
          )}
          {got && got.skipped.length > 0 && <p className={css.say}>לא מצאנו מוצר במילים: {got.skipped.map((s) => `״${s}״`).join(", ")}</p>}
        </div>
        {rows.length > 0 && (
          <div className={css.foot}>
            {wait > 0 && !listening && <p className={css.wait}>{wait === 1 ? "שורה אחת מחכה" : `${num(wait)} שורות מחכות`} לתשובה שלכם, ולא תיכנס להזמנה עד אז.</p>}
            <button type="button" onClick={listening ? () => ear.current?.stop() : add} disabled={!listening && !ready.length} className={css.add}>{listening ? "סיימתי לדבר" : ready.length ? `הוספת ${countLabel(ready.length)} להזמנה` : "אין עדיין מה להוסיף"}</button>
          </div>
        )}
      </div>
    </div>, document.body);
}

/** He writes the sixtieth line: the other fifty-nine are not drawn again. */
const same = (a: { r: Row; c: Catalog }, b: { r: Row; c: Catalog }): boolean => a.c === b.c && a.r.key === b.r.key && a.r.row === b.r.row && a.r.units === b.r.units && (a.r.line === b.r.line || JSON.stringify(a.r.line) === JSON.stringify(b.r.line));
const Line = memo(function Line({ r: { key, line, row, units }, c, onFix }: { r: Row; c: Catalog; onFix: (key: string, f: Fix) => void }) {
  const [other, setOther] = useState(false);
  const fix = (f: Fix) => onFix(key, f);
  const have = useCartQty(row?.id ?? "");
  const p = row && { ...row, price: row.price ?? 0 };
  const whole = p && units ? resolveQuantity(p, units) : null, pays = row ? priceOf(row, c).pays : null;
  const name = row?.name ?? line.said;
  const pick = (id: string) => { setOther(false); fix({ id }); };
  return (
    <li data-pad-off className={css.line} data-asks={row && units ? undefined : ""}>
      <div className={css.top}>
        {row && <span className={css.photo}><ProductImage pictureLink={row.picture_link} name="" rotation={row.rotation_override ?? 0} /></span>}
        <div className={css.what}>
          <span className={css.said}>״{line.said}״</span>
          {row ? <b className={css.name}>{row.name}</b> : <b className={css.ask}>{line.options.length ? "איזה מוצר?" : "לא מצאנו את המוצר"}</b>}
          {row && <span className={css.price}>{pays === null ? "המחיר לא ידוע" : `${ils(pays)} ליחידה`}</span>}
        </div>
        <button type="button" onClick={() => fix({ gone: true })} aria-label={`הסרה — ${name}`} className={css.out}>×</button>
      </div>
      {row && p && !other && (
        <>
          {!units && <b className={css.ask}>{line.twice ? "המוצר הזה כבר ברשימה. להוסיף גם את זה?" : "כמה?"}</b>}
          <div className={css.many}>
            <Stepper qty={whole?.units ?? 0} onChange={(q) => fix({ units: Math.max(0, q) })} accent="#6D28D9" step={stepOf(p)} label={row.name} typing onCommitTyped={(q) => fix({ units: q })} />
            {!units && [...new Set([...(line.quantity ? [line.quantity] : []), ...line.heard])].map((h) => <button key={h} type="button" onClick={() => fix({ units: h })} className={css.pill}>{num(h)}</button>)}
            <button type="button" onClick={() => setOther(true)} aria-label={`מוצר אחר במקום ${row.name}`} className={css.link}>מוצר אחר</button>
          </div>
          {whole?.wasAdjusted && <p className={css.say}>{roundedNote(p, whole.units)}</p>}
          {have > 0 && whole && <p className={css.say}>כבר יש בהזמנה {num(have)}. ביחד יהיו {num(have + whole.units)}.</p>}
        </>
      )}
      {(!row || other) && <Choice line={line} c={c} not={row?.id} onPick={pick} />}
    </li>
  );
}, same);

/** So many answers are shown at once: more of them push the next line off a phone. */
const FIRST = 4;
/** The products it may be, and a search for all the others. */
function Choice({ line, c, not, onPick }: { line: SaidLine; c: Catalog; /** This one it is not. */ not?: string; onPick: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [all, setAll] = useState(false);
  const found = useMemo(() => {
    if (q.trim().length > 1) return runQuery(c, { text: q, category: "all", sort: "name" }, "member").rows.slice(0, 8);
    return line.options.flatMap((o) => (o.id === not ? [] : c.byId.get(o.id) ?? []));
  }, [q, c, line, not]);
  return (
    <div className={css.choice}>
      {found.length > 0 && (
        <ul className={css.options}>
          {found.slice(0, all ? undefined : FIRST).map((p) => {
            const { pays } = priceOf(p, c);
            return (
              <li key={p.id}>
                <button type="button" onClick={() => onPick(p.id)} className={css.option}>
                  <span className={css.photo}><ProductImage pictureLink={p.picture_link} name="" rotation={p.rotation_override ?? 0} /></span>
                  <span className={css.what}><b className={css.name}>{p.name}</b>{pays !== null && <span className={css.price}>{ils(pays)} ליחידה</span>}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {!all && found.length > FIRST && <button type="button" onClick={() => setAll(true)} className={css.link}>עוד {num(found.length - FIRST)}</button>}
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label={`חיפוש מוצר במקום ״${line.said}״`} placeholder="חיפוש מוצר אחר" autoComplete="off" enterKeyHint="search" data-autoupdate="ignore" className={css.search} />
      {q.trim().length > 1 && !found.length && <p role="status" className={css.say}>לא נמצא מוצר כזה.</p>}
    </div>
  );
}
