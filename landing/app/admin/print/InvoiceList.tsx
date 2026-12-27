"use client";

// All tax invoices that the site issued, the newest first: what still has to be entered in Rivhit stands out.

import { useEffect, useState } from "react";
import Link from "next/link";
import AdminFrame from "../components/AdminFrame";
import SiteHeader from "../../components/SiteHeader";
import { countHe, ils } from "../../../lib/ui";
import { allInvoices, markInvoice, type InvoiceRow } from "./invoice";
import css from "./print.module.css";

export default function InvoiceList() {
  const [rows, setRows] = useState<InvoiceRow[] | null>(null);
  const [say, setSay] = useState("");
  const [tryNo, setTryNo] = useState(0);
  useEffect(() => {
    let live = true;
    allInvoices().then((a) => { if (!live) return; if (a.ok) setRows(a.data); else setSay(a.say); }, () => { if (live) setSay("אין תשובה מהשרת. בדקו את החיבור ונסו שוב."); });
    return () => { live = false; };
  }, [tryNo]);
  if (!rows && !say) return <AdminFrame title="חשבוניות מהאתר" crumb="חשבוניות" width={820} />;
  const waiting = (rows ?? []).filter((x) => !x.booked_at && !x.cancelled_at).length;
  const mark = async (x: InvoiceRow) => {
    const a = await markInvoice(x.id, x.booked_at ? "unbooked" : "booked").catch(() => null);
    if (a?.ok) setRows((r) => r && r.map((y) => (y.id === x.id ? a.data : y))); else setSay(a && !a.ok ? a.say : "לא נשמר. בדקו את החיבור ונסו שוב.");
  };
  return (
    <>
      <SiteHeader />
      <main id="main-content" tabIndex={-1} className={css.page}>
        <h1>חשבוניות מהאתר</h1>
        {say && <p role="alert" className={css.panel}>{say} <button type="button" className={css.quiet} onClick={() => { setSay(""); setTryNo((n) => n + 1); }}>נסו שוב</button></p>}
        {rows && <p>{!rows.length ? "עוד לא יצאה חשבונית מהאתר. מוציאים אותה מהמסך של הזמנה או הצעת מחיר: הדפסה, ואז „חשבונית מס”." : waiting ? `${countHe(waiting, "חשבונית אחת מחכה", "חשבוניות מחכות")} להכנסה לרווחית.` : "הכול הוכנס לרווחית."}</p>}
        <ul className={css.list}>
          {rows?.map((x) => (
            <li key={x.id}>
              <span>
                <strong><bdi dir="ltr">{x.number}</bdi> · {x.customer_name}</strong>
                <small>{new Date(x.issued_at).toLocaleDateString("he-IL")} · {ils(x.total)}{x.cancelled_at ? ` · מבוטלת: ${x.cancel_reason}` : ""}</small>
              </span>
              <span className={css.ask}>
                <Link href={`/admin/print/?${x.order_id ? `order=${x.order_id}` : `quote=${x.quote_number}`}&as=invoice`} prefetch={false} onClick={(e) => { e.preventDefault(); window.location.href = e.currentTarget.href; /* the same page: only its address changes */ }} className={css.back}>פתיחה</Link>
                {!x.cancelled_at && <button type="button" className={css.quiet} aria-pressed={!!x.booked_at} onClick={() => void mark(x)}>{x.booked_at ? "✓ הוכנסה לרווחית" : "הוכנסה לרווחית?"}</button>}
              </span>
            </li>
          ))}
        </ul>
        <Link href="/admin" className={css.back}>להזמנות</Link>
      </main>
    </>
  );
}
