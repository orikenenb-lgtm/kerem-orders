"use client";

// One order on paper: for the customer, or for whoever packs it (without prices).
//
// Everything comes from this site's own database, so it prints also while Rivhit does not answer. It is an order and
// says so: a tax invoice or a receipt comes only out of the bookkeeping.

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import AdminFrame from "../components/AdminFrame";
import { useAuth } from "../../../lib/auth";
import { BUSINESS_NAME, BUSINESS_TAGLINE, PHONE_DISPLAY, VAT_RATE } from "../../../lib/config";
import { supabase } from "../../../lib/supabaseClient";
import { ils, num } from "../../../lib/ui";
import { toLogin } from "../../../lib/wanted";
import css from "./print.module.css";

type Line = { id: string; product_name: string; product_sku: string | null; unit_price: number; quantity: number; products: { barcode: string | null; category: string | null; display_qty: number | null; display_name: string | null } | null };
type Order = { id: string; created_at: string; note: string | null; business_name: string | null; customer_name: string | null; contact_name: string | null; contact_phone: string | null; rivhit_doc_id: number | null; order_items: Line[] };

const agorot = (l: Line) => Math.round(Number(l.unit_price) * Number(l.quantity) * 100) || 0;
const text = (s: string | null | undefined) => (s ?? "").trim();
const code = (l: Line) => text(l.product_sku) || text(l.products?.barcode) || "—";
const byName = (a: string, b: string) => a.localeCompare(b, "he", { numeric: true });

export default function PrintPage() {
  const router = useRouter();
  const { session, isManager, loading, confirmed } = useAuth();
  const uid = session?.user.id;
  const [order, setOrder] = useState<Order | "none" | "failed" | null>(null);
  const [pick, setPick] = useState(false);
  const [tryNo, setTryNo] = useState(0);

  useEffect(() => {
    if (loading) return;
    if (!uid) toLogin(router);
    else if (!isManager && confirmed) router.replace("/catalog");
  }, [loading, uid, isManager, confirmed, router]);

  useEffect(() => {
    if (!uid || !isManager) return;
    let live = true;
    const id = new URLSearchParams(window.location.search).get("order") ?? "";
    const ask = /^[0-9a-f-]{36}$/i.test(id)
      ? supabase.from("orders").select("*, order_items(*, products(barcode,category,display_qty,display_name))").eq("id", id).maybeSingle()
      : Promise.resolve({ data: null, error: null });
    void Promise.resolve(ask).then(({ data, error }) => { if (live) setOrder(error ? "failed" : (data as Order | null) ?? "none"); }, () => { if (live) setOrder("failed"); });
    return () => { live = false; };
  }, [uid, isManager, tryNo]);

  const o = order && typeof order === "object" ? order : null;
  const name = o ? text(o.customer_name) || text(o.business_name) || text(o.contact_name) || "לקוח" : "";
  const number = o ? (o.rivhit_doc_id ? String(o.rivhit_doc_id) : o.id.slice(0, 8)) : "";
  useEffect(() => { if (o) document.title = `${pick ? "ליקוט" : "הזמנה"} ${number} ${name}`; }, [o, pick, number, name]);

  // Whoever packs walks along the shelves: by category. The customer reads by name.
  const lines = useMemo(() => [...(o?.order_items ?? [])].sort((a, b) =>
    (pick ? byName(text(a.products?.category), text(b.products?.category)) : 0) || byName(a.product_name, b.product_name) || (a.id < b.id ? -1 : 1)), [o, pick]);

  if (loading || !isManager || order === null) return <AdminFrame title="הדפסת הזמנה" crumb="הדפסה" width={820} />;
  if (!o) {
    return (
      <main id="main-content" tabIndex={-1} className={css.page}>
        <p role="alert">{order === "failed" ? "ההזמנה לא נטענה. בדקו את החיבור ונסו שוב." : "ההזמנה לא נמצאה."}</p>
        <div className={css.tools}>
          {order === "failed" && <button type="button" onClick={() => { setOrder(null); setTryNo((n) => n + 1); }} className={css.main}>נסו שוב</button>}
          <Link href="/admin" className={css.back}>להזמנות</Link>
        </div>
      </main>
    );
  }

  const sum = lines.reduce((s, l) => s + agorot(l), 0), beforeVat = Math.round(sum / (1 + VAT_RATE));
  const units = lines.reduce((s, l) => s + Number(l.quantity), 0);
  const day = new Date(o.created_at).toLocaleDateString("he-IL", { day: "2-digit", month: "2-digit", year: "numeric" });
  /** How many whole packs, when it is sold in packs. */
  const packs = (l: Line) => { const n = Number(l.products?.display_qty) || 0; return n > 1 && l.quantity % n === 0 ? `${num(l.quantity / n)} × ${text(l.products?.display_name) || "מארז"} של ${num(n)}` : ""; };

  return (
    <main id="main-content" tabIndex={-1} className={css.page}>
      <div className={css.tools}>
        <button type="button" onClick={() => window.print()} className={css.main}>🖨 הדפסה או שמירה כ־PDF</button>
        <div role="group" aria-label="מה להדפיס" className={css.kinds}>
          <button type="button" aria-pressed={!pick} onClick={() => setPick(false)}>ללקוח</button>
          <button type="button" aria-pressed={pick} onClick={() => setPick(true)}>ליקוט, בלי מחירים</button>
        </div>
        <Link href="/admin" className={css.back}>חזרה להזמנות</Link>
      </div>

      <article className={css.sheet}>
        <header className={css.head}>
          <div>
            <p className={css.brand}>{BUSINESS_NAME}</p>
            <p>{BUSINESS_TAGLINE} · <bdi dir="ltr" className={css.phone}>{PHONE_DISPLAY}</bdi></p>
          </div>
          <div className={css.number}>
            <h1>{pick ? "דף ליקוט" : "הזמנה"} <bdi dir="ltr">{number}</bdi></h1>
            <p>{day}</p>
          </div>
        </header>
        <div className={css.who}>
          <p><strong>לכבוד: {name}</strong></p>
          {text(o.contact_name) && text(o.contact_name) !== name && <p>איש קשר: {o.contact_name}</p>}
          {text(o.contact_phone) && <p>טלפון: <bdi dir="ltr">{o.contact_phone}</bdi></p>}
        </div>
        {text(o.note) && <p className={css.note}><strong>הערה:</strong> {o.note}</p>}

        <table className={css.table}>
          <thead><tr>{pick && <th scope="col">✓</th>}<th scope="col">#</th><th scope="col">מוצר</th><th scope="col" className={css.wide}>קוד</th><th scope="col">כמות</th>{!pick && <><th scope="col">מחיר</th><th scope="col">סה״כ</th></>}</tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.id}>
                {pick && <td><span className={css.tick} /></td>}
                <td>{i + 1}</td>
                <td className={css.name}><bdi>{l.product_name}</bdi><small className={css.narrow} dir="ltr">{code(l)}</small>{(pick && text(l.products?.category)) || packs(l) ? <small>{[pick && text(l.products?.category), packs(l)].filter(Boolean).join(" · ")}</small> : null}</td>
                <td className={css.wide}><bdi dir="ltr" className={css.code}>{code(l)}</bdi></td>
                <td className={css.qty}>{num(l.quantity)}</td>
                {!pick && <><td>{ils(l.unit_price)}</td><td>{ils(agorot(l) / 100)}</td></>}
              </tr>
            ))}
          </tbody>
        </table>

        <div className={css.end}>
          <p>{lines.length === 1 ? "מוצר אחד" : `${num(lines.length)} מוצרים`} · {num(units)} יחידות</p>
          {!pick && (
            <dl>
              <div><dt>לפני מע״מ</dt><dd>{ils(beforeVat / 100)}</dd></div>
              <div><dt>מע״מ {Math.round(VAT_RATE * 100)}%</dt><dd>{ils((sum - beforeVat) / 100)}</dd></div>
              <div className={css.total}><dt>סה״כ</dt><dd>{ils(sum / 100)}</dd></div>
            </dl>
          )}
          {pick && <p className={css.sign}>לוקט על ידי: ________________ &nbsp; קרטונים: ______</p>}
        </div>
        {!pick && <p className={css.law}>מסמך זה הוא הזמנה. הוא אינו חשבונית מס ואינו קבלה.</p>}
      </article>
    </main>
  );
}
