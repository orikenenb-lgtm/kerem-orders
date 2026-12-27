"use client";

// What stands above a tax invoice: open the series (once), check the customer, issue. Then: mark that it was entered in Rivhit, or cancel.

import { useState } from "react";
import Link from "next/link";
import { ils } from "../../../lib/ui";
import { ALLOCATION_FROM, issue, markInvoice, openSeries, type Buyer, type Invoice } from "./invoice";
import css from "./print.module.css";

type Props = {
  order: string | null; quote: number | null; total: number; beforeVat: number; buyer: Buyer;
  series: { open: boolean; next: number | null; prefix: string }; invoice: Invoice | null;
  onOpened: () => void; onInvoice: (x: Invoice) => void;
};

export default function InvoiceBox(p: Props) {
  const [busy, setBusy] = useState(false);
  const [say, setSay] = useState("");
  const run = async (f: () => Promise<string>) => { if (busy) return; setBusy(true); setSay(""); try { setSay(await f()); } catch { setSay("אין תשובה מהשרת. בדקו את החיבור ונסו שוב."); } finally { setBusy(false); } };
  return (
    <section aria-label="חשבונית מס" className={css.panel}>
      {p.invoice ? <Issued key={p.invoice.id} x={p.invoice} busy={busy} run={run} onInvoice={p.onInvoice} /> : p.series.open ? <Issue {...p} busy={busy} run={run} /> : <Open busy={busy} run={run} onOpened={p.onOpened} />}
      {say && <p role="alert" className={css.say}>{say}</p>}
      <p><Link href="/admin/print/" prefetch={false} onClick={(e) => { e.preventDefault(); window.location.href = e.currentTarget.href; }} className={css.back}>לכל החשבוניות שיצאו מהאתר</Link></p>
    </section>
  );
}
type Run = { busy: boolean; run: (f: () => Promise<string>) => void };

function Open({ busy, run, onOpened }: Run & { onOpened: () => void }) {
  const [start, setStart] = useState("");
  const [prefix, setPrefix] = useState("");
  const [sure, setSure] = useState(false);
  const n = Number(start), good = /^\d{1,8}$/.test(start) && n > 0 && /^[0-9A-Za-z/-]{0,6}$/.test(prefix);
  return (
    <>
      <h2>פעם אחת לפני החשבונית הראשונה</h2>
      <p>רואה החשבון קובע מאיזה מספר מתחילות החשבוניות של האתר. צריכה להיות סדרה נפרדת מזו של רווחית, כדי שלא יהיו שתי חשבוניות עם אותו מספר. אחרי החשבונית הראשונה אי אפשר לשנות.</p>
      <div className={css.fields}>
        <label>המספר הראשון<input inputMode="numeric" dir="ltr" value={start} onChange={(e) => setStart(e.target.value.replace(/\D/g, ""))} /></label>
        <label>תחילית, אם רוצים (למשל 91/)<input dir="ltr" value={prefix} onChange={(e) => setPrefix(e.target.value.trim())} /></label>
      </div>
      {good && <p>החשבונית הראשונה תהיה <bdi dir="ltr"><strong>{prefix}{start.padStart(6, "0")}</strong></bdi></p>}
      <label className={css.check}><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> רואה החשבון אישר את המספר הזה, ושמוציאים חשבוניות מהאתר עד שרווחית חוזרת</label>
      <button type="button" className={css.main} disabled={busy || !good || !sure} onClick={() => run(async () => { const a = await openSeries(n, prefix); if (!a.ok) return a.say; onOpened(); return ""; })}>שמירה</button>
    </>
  );
}

function Issue({ order, quote, total, beforeVat, buyer, series, busy, run, onInvoice }: Props & Run) {
  const [b, setB] = useState(buyer);
  const [allocation, setAllocation] = useState("");
  const [without, setWithout] = useState(false);
  const [sure, setSure] = useState(false);
  const field = (key: keyof Buyer, name: string, more: object = {}) => <label>{name}<input value={b[key]} maxLength={160} onChange={(e) => setB({ ...b, [key]: e.target.value })} {...more} /></label>;
  const big = beforeVat > ALLOCATION_FROM, blocked = !b.name.trim() || (big && !allocation.trim() && !without);
  return (
    <>
      <h2>חשבונית מס <bdi dir="ltr">{series.prefix}{String(series.next ?? "").padStart(6, "0")}</bdi> על {ils(total)}</h2>
      <p>בדקו את פרטי הלקוח. אחרי שהחשבונית יוצאת אי אפשר לשנות אותה, רק לבטל.</p>
      <div className={css.fields}>
        {field("name", "שם הלקוח")}{field("vat", "ח.פ / עוסק מורשה", { dir: "ltr", inputMode: "numeric" })}{field("address", "כתובת")}{field("city", "עיר")}{field("phone", "טלפון", { dir: "ltr", inputMode: "tel" })}
        <label>מספר הקצאה{big ? "" : " (לא חייב)"}<input dir="ltr" inputMode="numeric" value={allocation} onChange={(e) => setAllocation(e.target.value.replace(/\D/g, ""))} /></label>
      </div>
      {big && (
        <>
          <p>הסכום לפני מע״מ הוא {ils(beforeVat)}. מעל {ils(ALLOCATION_FROM)} הלקוח צריך מספר הקצאה מרשות המסים, אחרת הוא לא יכול לקזז את המע״מ.</p>
          {!allocation && <label className={css.check}><input type="checkbox" checked={without} onChange={(e) => setWithout(e.target.checked)} /> להוציא בלי מספר הקצאה</label>}
        </>
      )}
      {!sure ? <button type="button" className={css.main} disabled={busy || blocked} onClick={() => setSure(true)}>הוצאת חשבונית מס</button> : (
        <div className={css.ask} role="group" aria-label="אישור החשבונית">
          <strong>להוציא חשבונית מס ל{b.name.trim()} על {ils(total)}?</strong>
          <button type="button" className={css.main} disabled={busy || blocked} onClick={() => run(async () => {
            const a = await issue(order, quote, total, b, allocation, big && without);
            if (!a.ok) { setSure(false); return a.say; }
            onInvoice(a.data);
            return "";
          })}>{busy ? "רגע…" : "כן, להוציא"}</button>
          <button type="button" className={css.quiet} disabled={busy} onClick={() => setSure(false)}>חזרה</button>
        </div>
      )}
    </>
  );
}

function Issued({ x, busy, run, onInvoice }: Run & { x: Invoice; onInvoice: (x: Invoice) => void }) {
  const [reason, setReason] = useState<string | null>(null);
  const mark = (what: "booked" | "unbooked" | "cancel", why?: string) => run(async () => { const a = await markInvoice(x.id, what, why); if (!a.ok) return a.say; onInvoice({ ...x, ...a.data }); setReason(null); return ""; });
  if (x.cancelled_at) return <><h2>חשבונית <bdi dir="ltr">{x.number}</bdi> בוטלה</h2><p>הסיבה: {x.cancel_reason}. את המקור שומרים אצלכם. אם צריך, אפשר להוציא חשבונית חדשה מהמסך הזה.</p></>;
  return (
    <>
      <h2>חשבונית מס <bdi dir="ltr">{x.number}</bdi> יצאה{x.printed_at ? "" : ". הדפסה ראשונה היא המקור"}</h2>
      <p>{x.booked_at ? "סומן שהוכנסה לרווחית." : "כשרווחית חוזרת, צריך להכניס אותה לשם ולסמן כאן."}</p>
      {reason === null ? (
        <div className={css.ask}>
          <button type="button" className={css.quiet} disabled={busy} onClick={() => mark(x.booked_at ? "unbooked" : "booked")}>{x.booked_at ? "עוד לא הוכנסה" : "הוכנסה לרווחית ✓"}</button>
          <button type="button" className={css.quiet} disabled={busy} onClick={() => setReason("")}>ביטול החשבונית</button>
        </div>
      ) : (
        <div className={css.fields}>
          <label>למה לבטל?<input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></label>
          <div className={css.ask}>
            <button type="button" className={css.main} disabled={busy || reason.trim().length < 2} onClick={() => mark("cancel", reason)}>לבטל את החשבונית</button>
            <button type="button" className={css.quiet} disabled={busy} onClick={() => setReason(null)}>חזרה</button>
          </div>
        </div>
      )}
    </>
  );
}
