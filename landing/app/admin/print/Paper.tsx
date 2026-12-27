"use client";

// A paper of the bookkeeping, one to one: every place, size and column is measured on a tax invoice that Rivhit made (points on A4).
// Its pages are cut here and not by the browser, because each of them says "page 1 of 2".

import { useLayoutEffect, useRef, useState } from "react";
import { BUSINESS_ADDRESS, BUSINESS_ID, BUSINESS_LEGAL_NAME, PHONE_TEL } from "../../../lib/config";
import { paperFonts } from "./paperFonts";
import css from "./paper.module.css";

export type PaperLine = { key: string; code: string; name: string; quantity: number; /** before the discount */ gross: number; discount: number; net: number; /** agorot */ total: number };
export type PaperDoc = {
  title: string; number: string; stamp: string; name: string; address: string; city: string; agent: string; phone: string; vatId: string; ref: string;
  day: string; time: string; balance: string; lines: PaperLine[];
  /** agorot */ sum: number; discountPercent: number; discount: number; pay: number; beforeVat: number; vat: number; vatPercent: number;
  payDay: string; note: string; maker: string; allocation: string;
};
export type Head = { email: string; motto: string };

const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cents = (n: number) => money(n / 100);
/** Rivhit writes a price above the list as a discount in brackets. */
const off = (n: number) => (n < 0 ? `(${money(-n)})` : money(n));
/** What fits between the heads and the foot of a page, in points. */
const FIRST = 459, NEXT = 494;

function Row({ l, i }: { l: PaperLine; i: number }) {
  return (
    <div className={css.row} data-row>
      <span className={css.no}>{i + 1}</span><span className={css.code}><bdi dir="ltr">{l.code}</bdi></span><span className={css.name}>{l.name}</span><span className={css.qty}>{money(l.quantity)}</span>
      <span className={css.gross}>{money(l.gross)}</span><span className={css.off}>{off(l.discount)}</span><span className={css.net}>{money(l.net)}</span><span className={css.sum}>{cents(l.total)}</span>
    </div>
  );
}

function End({ d }: { d: PaperDoc }) {
  return (
    <div className={css.end} data-end>
      <span className={css.pieces}>{money(d.lines.reduce((s, l) => s + l.quantity, 0))}</span>
      <div className={css.sums}>
        <p><b>סה&quot;כ כולל מע&quot;מ:</b><b>{cents(d.sum)}</b></p>
        <p><b>הנחה % {money(d.discountPercent)}</b><b>{cents(d.discount)}</b></p>
        <p className={css.pay}><b>סה&quot;כ לתשלום:</b><b>{cents(d.pay)}</b></p>
      </div>
      <p className={css.partsHead}>פרוט התשלום</p>
      <div className={css.parts}>
        <p><b>סה&quot;כ ללא מע&quot;מ:</b><b>{cents(d.beforeVat)}</b></p>
        <p><b>הנחה:</b><b>0.00</b></p>
        <p><b>מע&quot;מ {money(d.vatPercent)}%</b><b>{cents(d.vat)}</b></p>
      </div>
      {d.note && <p className={css.note}><b>הערות:</b> {d.note}</p>}
      <p className={css.payDay}>תאריך תשלום <bdi dir="ltr">{d.payDay}</bdi></p>
      <div className={css.sign}>
        <div><p>מפיק המסמך: {d.maker}</p><p>{BUSINESS_LEGAL_NAME}_____________</p></div>
        <p>שם המקבל_____________חתימה_________תאריך_________</p>
      </div>
    </div>
  );
}

function Top({ d, head, page, of }: { d: PaperDoc; head: Head; page: number; of: number }) {
  return (
    <>
      <div className={css.box}>
        <div className={css.firm}><p>{BUSINESS_LEGAL_NAME.replace(" ", "\u00a0")}</p><p>{BUSINESS_ADDRESS}</p><p>טלפון: <bdi dir="ltr">{PHONE_TEL}</bdi></p></div>
        <img src={`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/paper-logo.jpg`} alt="" className={css.logo} />
        <div className={css.firm}>{head.motto && <p>{head.motto}</p>}{head.email && <p dir="ltr" className={css.mail}>{head.email}</p>}<p>עוסק מורשה <bdi dir="ltr">{BUSINESS_ID}</bdi></p></div>
      </div>
      <div className={css.title}><h1>{d.title}</h1><p>מספר: <bdi dir="ltr">{d.number}</bdi></p><p>{d.stamp}</p></div>
      <div className={css.info}>
        <div className={css.to}><p><b>לכבוד:</b></p><p>{d.name}</p><p>{d.address}</p><p>{d.city}</p></div>
        {d.ref && <p className={css.ref}>מספרכם: <bdi dir="ltr">{d.ref}</bdi></p>}
        <div className={css.mid}>
          {d.agent && <p>סוכן: {d.agent}</p>}{d.phone && <p>טלפון: <bdi dir="ltr">{d.phone}</bdi></p>}{d.vatId && <p>ע-מ/ת-ז: <bdi dir="ltr">{d.vatId}</bdi></p>}
          {d.allocation && <p>מספר הקצאה: <bdi dir="ltr">{d.allocation}</bdi></p>}
        </div>
        <div className={css.when}>
          <p><b>תאריך: <bdi dir="ltr">{d.day}</bdi></b></p>{d.time && <p><b>שעה: <bdi dir="ltr">{d.time}</bdi></b></p>}<p>דף {page} מתוך {of}&nbsp;&nbsp; <bdi dir="ltr">{d.day}</bdi></p>
          {d.balance && <p>יתרה: <bdi dir="ltr">{d.balance}</bdi></p>}
        </div>
      </div>
    </>
  );
}

const Heads = () => (
  <div className={css.heads}>
    <span className={css.no}>#</span><span className={css.code}>מס&apos; פריט</span><span className={css.name}>תאור פריט</span><span className={css.qty}>כמות</span>
    <span className={css.gross}>ברוטו/לצרכן כולל מע&quot;מ ליחידה</span><span className={css.off}>%הנחה</span><span className={css.net}>נטו כולל מע&quot;מ</span><span className={css.sum}>סה&quot;כ כולל מע&quot;מ</span>
  </div>
);

/** The lines of each page: [from, to), and at the end one page for the sums if they do not fit any more. */
export function cut(rows: number[], end: number): [number, number][] {
  const pages: [number, number][] = [];
  let from = 0, used = 0;
  rows.forEach((h, i) => {
    if (used + h > (pages.length ? NEXT : FIRST) && i > from) { pages.push([from, i]); from = i; used = 0; }
    used += h;
  });
  pages.push([from, rows.length]);
  if (used + end > (pages.length > 1 ? NEXT : FIRST)) pages.push([rows.length, rows.length]);
  return pages;
}

export default function Paper({ d, head }: { d: PaperDoc; head: Head }) {
  const all = useRef<HTMLDivElement>(null), wrap = useRef<HTMLDivElement>(null);
  const [pages, setPages] = useState<[number, number][] | null>(null);
  const [zoom, setZoom] = useState(1);
  useLayoutEffect(() => {
    let on = true;
    const measure = () => {
      const el = all.current;
      if (!on || !el) return;
      const pt = (e: Element) => (e as HTMLElement).offsetHeight * 0.75;
      setPages(cut([...el.querySelectorAll("[data-row]")].map(pt), pt(el.querySelector("[data-end]")!)));
    };
    measure();
    // The names break into lines with the letters of the paper, and those come after the page.
    void document.fonts.ready.then(measure);
    return () => { on = false; };
  }, [d]);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const fit = () => setZoom(Math.min(1, el.clientWidth / (595 / 0.75)));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={wrap} className={`${paperFonts} ${css.wrap}`}>
      <div ref={all} aria-hidden="true" className={css.measure}>{d.lines.map((l, i) => <Row key={l.key} l={l} i={i} />)}<End d={d} /></div>
      <article className={css.pages} style={{ "--zoom": zoom } as React.CSSProperties}>
        {pages?.map(([from, to], p) => (
          <section key={p} className={css.page} aria-label={`דף ${p + 1} מתוך ${pages.length}`}>
            <Top d={d} head={head} page={p + 1} of={pages.length} />
            <div className={p ? css.bodyNext : css.body}>
              {!p && <Heads />}
              {d.lines.slice(from, to).map((l, i) => <Row key={l.key} l={l} i={from + i} />)}
              {p === pages.length - 1 && <End d={d} />}
            </div>
            <footer className={css.foot}>{head.email && <p dir="ltr">{head.email}</p>}<p>דף {p + 1} מתוך {pages.length}</p></footer>
          </section>
        ))}
      </article>
    </div>
  );
}
