"use client";

// An order or a price quote on paper, one to one as Rivhit prints it (Paper.tsx). An order also as a price quote, or for whoever
// packs it (without prices). ?order=<id> · ?quote=<number>
// On a day without Rivhit also: ?doc=<type>-<number>, our copy of an invoice or a credit note; and what waits for Rivhit and has no number
// yet: ?document=<id>, ?correction=<id>. An invoice that waits is printed as what it is until then, and never as a tax invoice.
//
// Everything comes from this site's own database, so it prints also while Rivhit does not answer. Only the lines of a quote that
// nobody has opened here yet are fetched from there. A tax invoice is something else: it is issued once,
// with a number of its own, and the server keeps it (invoice.ts). Without a number in the address: the list of all of them.

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import AdminFrame from "../components/AdminFrame";
import { useAuth } from "../../../lib/auth";
import { BUSINESS_LEGAL_NAME, VAT_RATE } from "../../../lib/config";
import { CREDIT, INVOICE, openDocument, paperOfOurs, type DocLine } from "../../../lib/documents";
import { formatQuoteDate, lineTotal, quoteErrorText, type CorrectionGet, type QuoteGet } from "../../../lib/quotes";
import { supabase } from "../../../lib/supabaseClient";
import { num } from "../../../lib/ui";
import { toLogin } from "../../../lib/wanted";
import InvoiceBox from "./InvoiceBox";
import InvoiceList from "./InvoiceList";
import { invoiceOf, invoicePaper, markInvoice, type Invoice } from "./invoice";
import Paper, { type Head, type PaperDoc } from "./Paper";
import css from "./print.module.css";

type Line = { id: string; product_name: string; product_sku: string | null; unit_price: number; quantity: number; products: { barcode: string | null; category: string | null; display_qty: number | null; display_name: string | null; price: number | null } | null };
type Order = { id: string; created_at: string; note: string | null; business_name: string | null; customer_name: string | null; contact_name: string | null; contact_phone: string | null; rivhit_doc_id: number | null; rivhit_customer_id: number | null; order_items: Line[] };

type SheetLine = { key: string; name: string; code: string; quantity: number; price: number; /** before the discount of the line */ full: number; total: number; category: string; packs: string };
type Sheet = {
  kind: "order" | "quote" | "paper"; /** of a "paper" */ title?: string; id: string; number: string; day: string; name: string; contact: string; phone: string; place: string; note: string; cancelled: boolean;
  /** What only Rivhit's paper has. */
  docNo: string; stamp: string; time: string; payDay: string; agent: string; ref: string; customer: number | null; discountPercent: number; discount: number;
  lines: SheetLine[]; /** agorot */ sum: number; beforeVat: number; vat: number; vatPercent: number;
};
type Kind = "order" | "quote" | "pick" | "invoice" | "paper";
const TITLE: Record<Kind, string> = { paper: "", order: "הזמנה", quote: "הצעת מחיר", pick: "דף ליקוט", invoice: "חשבונית מס" };

const text = (s: unknown) => (typeof s === "string" ? s : "").trim();
const byName = (a: string, b: string) => a.localeCompare(b, "he", { numeric: true });
const cents = (n: unknown) => Math.round(Number(n) * 100) || 0;

const slashes = (d: Date) => d.toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" });
/** Kind 06 = price quote, as Rivhit writes it. */
const docNo = (n: number, type = 6) => `0${type}/${String(n).padStart(6, "0")}`;

function fromOrder(o: Order): Sheet {
  const lines = o.order_items.map((l): SheetLine => {
    const n = Number(l.products?.display_qty) || 0, quantity = Number(l.quantity);
    return {
      key: l.id, name: l.product_name, code: text(l.product_sku) || text(l.products?.barcode) || "—", quantity, price: Number(l.unit_price), full: Number(l.products?.price) || Number(l.unit_price),
      total: cents(Number(l.unit_price) * quantity), category: text(l.products?.category),
      // How many whole packs, when it is sold in packs.
      packs: n > 1 && quantity % n === 0 ? `${num(quantity / n)} × ${text(l.products?.display_name) || "מארז"} של ${num(n)}` : "",
    };
  }).sort((a, b) => byName(a.name, b.name) || (a.key < b.key ? -1 : 1));
  const sum = lines.reduce((s, l) => s + l.total, 0), beforeVat = Math.round(sum / (1 + VAT_RATE));
  const name = text(o.customer_name) || text(o.business_name) || text(o.contact_name) || "לקוח";
  return {
    kind: "order", id: o.id, number: o.rivhit_doc_id ? String(o.rivhit_doc_id) : o.id.slice(0, 8), day: new Date(o.created_at).toLocaleDateString("he-IL", { day: "2-digit", month: "2-digit", year: "numeric" }),
    docNo: o.rivhit_doc_id ? docNo(o.rivhit_doc_id) : o.id.slice(0, 8), stamp: o.rivhit_doc_id ? "העתק" : "מקור", payDay: slashes(new Date(o.created_at)), agent: "", ref: "", customer: o.rivhit_customer_id, discountPercent: 0, discount: 0,
    time: new Date(o.created_at).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" }),
    name, contact: text(o.contact_name) === name ? "" : text(o.contact_name), phone: text(o.contact_phone), place: "", note: text(o.note), cancelled: false,
    lines, sum, beforeVat, vat: sum - beforeVat, vatPercent: Math.round(VAT_RATE * 100),
  };
}
/** null = its lines are not here. The sums are those of Rivhit: a second calculation could be an agora beside them. */
function fromQuote(q: QuoteGet): Sheet | null {
  if (!q.lines?.length) return null;
  const d = q.details ?? {}, row = q.quote;
  const lines = q.lines.map((l): SheetLine => ({
    key: String(l.line), name: l.description, code: text(l.catalog_number) || "—", quantity: Number(l.quantity), price: Number(l.price_nis), full: Number(l.bruto_price_nis) || Number(l.price_nis),
    total: cents(l.total_line), category: "", packs: "",
  }));
  const sum = cents(d.document_total ?? row.amount) || lines.reduce((s, l) => s + l.total, 0);
  const beforeVat = cents(d.total_without_vat) || Math.round(sum / (1 + VAT_RATE)), vat = d.total_without_vat && d.total_vat ? cents(d.total_vat) : sum - beforeVat;
  return {
    docNo: text(d.document_number) || docNo(row.number), stamp: "העתק", time: (row.doc_time ?? "").slice(0, 5), payDay: text(d.document_due_date) || slashes(row.doc_date ? new Date(row.doc_date) : new Date()),
    agent: Number(d.agent_id) ? String(d.agent_id) : "", ref: Number(d.reference) ? String(d.reference).padStart(5, "0") : "", customer: row.customer_id,
    discountPercent: Number(d.discount_percent) || 0, discount: cents(d.discount_amount),
    kind: "quote", id: "", number: String(row.number), day: formatQuoteDate(row.doc_date), name: text(row.customer_name) || "לקוח", contact: "", phone: text(row.phone), place: text(d.customer_city), note: text(row.comments),
    cancelled: !!row.is_cancelled, lines, sum, beforeVat, vat, vatPercent: parseFloat(text(d.vat_percent)) || Math.round(VAT_RATE * 100),
  };
}

/** A document with a title of its own: a copy of one that Rivhit made, or one that is still on its way there. */
function plain(x: { title: string; number: string; stamp: string; day: string; time?: string; customer: number; name: string | null; note?: string | null; total: number; beforeVat?: number | null; discount?: number; cancelled?: boolean; lines: Pick<DocLine, "catalog_number" | "description" | "quantity" | "price_nis" | "bruto_price_nis">[] }): Sheet {
  const lines = x.lines.map((l, i): SheetLine => ({
    key: String(i), name: l.description, code: text(l.catalog_number) || "—", quantity: Number(l.quantity), price: Number(l.price_nis), full: Number(l.bruto_price_nis) || Number(l.price_nis), total: cents(lineTotal(Number(l.quantity), Number(l.price_nis))), category: "", packs: "",
  }));
  const sum = cents(x.total) || lines.reduce((s, l) => s + l.total, 0), beforeVat = cents(x.beforeVat) || Math.round(sum / (1 + VAT_RATE));
  return {
    kind: "paper", title: x.title, id: "", number: x.number, docNo: x.number, stamp: x.stamp, day: x.day, time: x.time ?? "", payDay: x.day, agent: "", ref: "", customer: x.customer, discountPercent: 0, discount: cents(x.discount),
    name: text(x.name) || "לקוח", contact: "", phone: "", place: "", note: text(x.note), cancelled: !!x.cancelled, lines, sum, beforeVat, vat: sum - beforeVat, vatPercent: Math.round(VAT_RATE * 100),
  };
}
/** Until it has a number. Digits only: letters between them turn around in a Hebrew line. */
const forNow = (id: string) => `זמני ${parseInt(id.slice(0, 6), 16) % 100_000}`;
const clock = (iso: string) => new Date(iso).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });

type Card = { address?: string | null; city?: string | null; phone?: string | null; vat?: string | null; agent?: string | null };
type HeadCard = { head: Head; card: Card; invoices: { open: boolean; next: number | null; prefix: string } | null };
/** Of the business and of the customer, for the head of the paper. Without them it prints too: a line is just missing. */
async function readHead(quote: number | null, customer: number | null): Promise<HeadCard> {
  const { data } = await supabase.rpc("paper_head", { p_quote: quote, p_customer: customer });
  const x = (data ?? {}) as { email?: string; motto?: string; card?: Card; invoices?: HeadCard["invoices"] };
  return { head: { email: text(x.email), motto: text(x.motto) }, card: x.card ?? {}, invoices: x.invoices ?? null };
}
function onPaper(o: Sheet, title: string, card: Card, maker: string): PaperDoc {
  return {
    title, number: o.docNo, stamp: o.cancelled ? "מבוטלת" : o.stamp, name: o.name, address: text(card.address), city: o.place || text(card.city), agent: text(card.agent) || o.agent, phone: o.phone || text(card.phone), vatId: text(card.vat),
    ref: o.ref, day: o.day.replaceAll(".", "/"), time: o.time, balance: "", payDay: o.payDay, note: o.note, maker, allocation: "",
    lines: o.lines.map((l) => ({ key: l.key, code: l.code, name: l.name, quantity: l.quantity, gross: l.full, discount: l.full ? (1 - l.price / l.full) * 100 : 0, net: l.price, total: l.total })),
    sum: o.sum + o.discount, discountPercent: o.discountPercent, discount: o.discount, pay: o.sum, beforeVat: o.beforeVat, vat: o.vat, vatPercent: o.vatPercent,
  };
}

type Got = Sheet | { none: string; again: boolean };
async function readOrder(id: string): Promise<Got> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { none: "ההזמנה לא נמצאה.", again: false };
  const { data, error } = await supabase.from("orders").select("*, order_items(*, products(barcode,category,display_qty,display_name,price))").eq("id", id).maybeSingle();
  if (error) return { none: "ההזמנה לא נטענה. בדקו את החיבור ונסו שוב.", again: true };
  return data ? fromOrder(data as Order) : { none: "ההזמנה לא נמצאה.", again: false };
}
async function readQuote(number: number): Promise<Got> {
  const { data, error } = await supabase.rpc("quote_get", { p_number: number });
  if (error) {
    const known = /QUOTE_FORBIDDEN|QUOTE_NOT_FOUND/.exec(error.message)?.[0];
    return known ? { none: known === "QUOTE_NOT_FOUND" ? "ההצעה לא נמצאה." : quoteErrorText({ code: "QUOTE_FORBIDDEN" } as Parameters<typeof quoteErrorText>[0]), again: false } : { none: "ההצעה לא נטענה. בדקו את החיבור ונסו שוב.", again: true };
  }
  const here = fromQuote(data as QuoteGet);
  if (here) return here;
  const { fetchDetails } = await import("../quotes/components/api");
  const live = await fetchDetails(number);
  return (live.ok && fromQuote(live.data.quote)) || { none: "המוצרים של ההצעה הזאת נמצאים רק ברווחית, והיא לא עונה כרגע. הצעה שפתחתם פעם באתר אפשר להדפיס גם בלי רווחית.", again: true };
}

const NO_LINE = "המסמך לא נטען. בדקו את החיבור ונסו שוב.";
async function readDoc(type: number, number: number): Promise<Got> {
  const r = await openDocument(type, number);
  if (!r.ok) return { none: r.fault.code === "DOCUMENT_RIVHIT_ERROR" ? "רווחית לא עונה עכשיו, והמסמך הזה עוד לא הועתק לאתר. נסו שוב בעוד כמה דקות." : r.fault.text, again: true };
  const d = r.data;
  return plain({
    title: type === INVOICE ? "חשבונית מס" : type === CREDIT ? "חשבונית מס זיכוי" : TITLE.quote, number: docNo(number, type), stamp: "העתק", day: d.date ?? "", customer: d.customer_id, name: d.customer_name,
    note: [d.comments, d.allocation ? `מספר הקצאה: ${d.allocation}` : ""].filter(Boolean).join(" · "), total: d.total, beforeVat: d.before_vat, discount: d.discount, cancelled: d.cancelled, lines: d.lines,
  });
}
/** Made here, and maybe not in Rivhit yet. The law wants a tax invoice to have a number of its series, so until then it is another paper. */
async function readOurs(id: string): Promise<Got> {
  const r = await paperOfOurs(id);
  if (!r.ok) return { none: NO_LINE, again: true };
  const d = r.data;
  if (!d?.lines?.length) return { none: "אין מה להדפיס במסמך הזה.", again: false };
  const credit = d.kind === "credit", at = d.created_at ?? new Date().toISOString();
  const out = d.new_number ? { title: credit ? "חשבונית מס זיכוי" : "חשבונית מס", number: docNo(d.new_number, credit ? CREDIT : INVOICE), stamp: "העתק", note: d.comments }
    : { title: credit ? "אישור על זיכוי" : "חשבון עסקה", number: forNow(id), stamp: "לא חשבונית מס", note: [d.comments, credit ? "חשבונית זיכוי תישלח בהמשך." : "חשבונית מס תישלח בהמשך."].filter(Boolean).join(" · ") };
  return plain({ ...out, day: slashes(new Date(at)), time: clock(at), customer: d.customer_id, name: d.customer_name, total: d.total, lines: d.lines });
}
async function readCorrection(id: string): Promise<Got> {
  const { data, error } = await supabase.rpc("quote_correction_get", { p_id: id });
  if (error) return { none: /QUOTE_(FORBIDDEN|NOT_FOUND)/.test(error.message) ? "ההצעה לא נמצאה." : NO_LINE, again: true };
  const g = data as CorrectionGet, c = g.correction, at = c.approved_at ?? c.created_at, byItem = new Map(Object.values(g.products ?? {}).map((p) => [p.rivhit_id, p]));
  if (!c.lines?.length) return { none: "אין מה להדפיס בהצעה הזאת.", again: false };
  return plain({
    title: TITLE.quote, number: c.new_number ? docNo(c.new_number) : c.source_number ? `${docNo(c.source_number)} מתוקנת` : forNow(id), stamp: "מקור", day: slashes(new Date(at)), time: clock(at),
    customer: c.customer_id, name: c.customer_name, note: c.comments, total: Number(c.total_nis) || 0,
    lines: c.lines.map((l) => ({ catalog_number: byItem.get(l.item_id)?.sku ?? "", description: l.description, quantity: l.quantity, price_nis: Number(l.price_nis) || 0, bruto_price_nis: Number(l.price_nis) || 0 })),
  });
}
const ID = /^[0-9a-f-]{36}$/i;

export default function PrintPage() {
  const router = useRouter();
  const { session, profile, isManager, loading, confirmed } = useAuth();
  const uid = session?.user.id;
  const [got, setGot] = useState<Got | null>(null);
  const [head, setHead] = useState<HeadCard>({ head: { email: "", motto: "" }, card: {}, invoices: null });
  /** undefined = not asked yet */
  const [invoice, setInvoice] = useState<Invoice | null | undefined>(undefined);
  const [list, setList] = useState(false);
  const [asked, setAsked] = useState(false);
  const [kind, setKind] = useState<Kind | null>(null);
  const [back, setBack] = useState("/admin");
  const [tryNo, setTryNo] = useState(0);

  useEffect(() => {
    if (loading) return;
    if (!uid) { toLogin(router); return; }
    const p = new URLSearchParams(window.location.search), q = p.get("quote") ?? "", fix = p.get("correction") ?? "", ours = p.get("document") ?? "", doc = /^([136])-(\d{1,8})$/.exec(p.get("doc") ?? "");
    // Quotes are for workers too: the database knows for whom. Orders are for managers.
    if (!q && !fix && !isManager) { if (confirmed) router.replace("/catalog"); return; }
    if (!q && !fix && !ours && !doc && !p.get("order")) { void Promise.resolve().then(() => setList(true)); return; }
    let live = true;
    const here = (x: Got) => { if (!live) return; setGot(x); if (p.get("as") === "invoice") setKind("invoice"); setBack(q ? `/admin/quotes/?q=${q}` : fix ? `/admin/quotes/?view=approvals&c=${fix}` : ours ? `/admin/documents/?id=${ours}` : doc ? `/admin/documents/?doc=${doc[0]}` : "/admin"); };
    const number = /^\d{1,9}$/.test(q) ? Number(q) : 0;
    void (fix || ours ? (!ID.test(fix || ours) ? Promise.resolve<Got>({ none: "המסמך לא נמצא.", again: false }) : fix ? readCorrection(fix) : readOurs(ours)) : doc ? readDoc(Number(doc[1]), Number(doc[2])) : q ? (number ? readQuote(number) : Promise.resolve<Got>({ none: "ההצעה לא נמצאה.", again: false })) : readOrder(p.get("order") ?? ""))
      .then(here, () => here({ none: "הדף לא נטען. בדקו את החיבור ונסו שוב.", again: true }));
    return () => { live = false; };
  }, [loading, uid, isManager, confirmed, router, tryNo]);

  const o = got && "lines" in got ? got : null;
  const as: Kind = kind ?? o?.kind ?? "order", pick = as === "pick";
  useEffect(() => { if (o) document.title = `${pick ? "ליקוט" : o.title ?? TITLE[as]} ${as === "invoice" && invoice ? invoice.number : o.number} ${o.name}`; }, [o, pick, as, invoice]);

  const quote = o?.kind === "quote" ? Number(o.number) : null, customer = o?.customer ?? null;
  useEffect(() => {
    if (!o) return;
    let live = true;
    readHead(quote, customer).then((x) => { if (live) setHead(x); }, () => { /* it prints without them */ });
    return () => { live = false; };
  }, [o, quote, customer]);
  // The invoice of this order, if there is one: only managers may ask.
  const order = o?.kind === "order" ? o.id : null;
  useEffect(() => {
    if (!o || !isManager || o.kind === "paper") return;
    let live = true;
    void invoiceOf(order, quote).then((a) => { if (live && a.ok) setInvoice(a.data); }, () => { /* no tab for it then */ });
    return () => { live = false; };
  }, [o, isManager, order, quote]);
  const maker = profile?.full_name ?? "";
  const paper = useMemo(() => (!o || pick ? null : as !== "invoice" ? onPaper(o, o.title ?? TITLE[as], head.card, maker) : invoice ? invoicePaper(invoice) : null), [o, pick, as, head.card, maker, invoice]);

  // Whoever packs walks along the shelves: by category. The customer reads by name, and a quote as it was written.
  const lines = useMemo(() => (o ? (pick ? [...o.lines].sort((a, b) => byName(a.category, b.category)) : o.lines) : []), [o, pick]);

  if (list) return <InvoiceList />;
  if (!got) return <AdminFrame title="הדפסה" crumb="הדפסה" width={820} />;
  if (!o) {
    const { none, again } = got as { none: string; again: boolean };
    return (
      <main id="main-content" tabIndex={-1} className={css.page}>
        <p role="alert">{none}</p>
        <div className={css.tools}>
          {again && <button type="button" onClick={() => { setGot(null); setTryNo((n) => n + 1); }} className={css.main}>נסו שוב</button>}
          <Link href={back} className={css.back}>חזרה</Link>
        </div>
      </main>
    );
  }

  const units = lines.reduce((s, l) => s + l.quantity, 0);
  const kinds: [Kind, string][] = [...(o.kind === "order" ? [["order", "הזמנה"]] as [Kind, string][] : []), ["quote", "הצעת מחיר"], ["pick", "ליקוט, בלי מחירים"],
    ...(head.invoices && invoice !== undefined && (invoice || !o.cancelled) ? [["invoice", "חשבונית מס"]] as [Kind, string][] : [])];
  const tax = as === "invoice", dead = !!invoice?.cancelled_at;
  const print = () => {
    window.print();
    // The first print is the original, every later one a copy. The browser does not tell whether he printed or went back: he is asked.
    if (tax && invoice && !invoice.printed_at) setAsked(true);
  };

  return (
    <main id="main-content" tabIndex={-1} className={css.page}>
      <div className={css.tools}>
        {(!tax || invoice) && <button type="button" onClick={print} className={css.main}>🖨 הדפסה או שמירה כ־PDF</button>}
        {o.kind !== "paper" && <div role="group" aria-label="מה להדפיס" className={css.kinds}>
          {kinds.map(([k, label]) => <button key={k} type="button" aria-pressed={as === k} onClick={() => setKind(k)}>{label}</button>)}
        </div>}
        <Link href={back} className={css.back}>חזרה</Link>
      </div>

      {tax && head.invoices && (
        <InvoiceBox key={dead ? "new" : "one"} order={order} quote={quote} total={o.sum / 100} beforeVat={o.beforeVat / 100} series={head.invoices} invoice={invoice ?? null} onInvoice={setInvoice}
          buyer={{ name: o.name, address: text(head.card.address), city: o.place || text(head.card.city), phone: o.phone || text(head.card.phone), vat: text(head.card.vat) }}
          onOpened={() => { void readHead(quote, customer).then(setHead); }} />
      )}
      {tax && asked && invoice && !invoice.printed_at && (
        <div role="group" aria-label="המקור" className={css.panel}>
          <strong>המקור הודפס או נשמר?</strong>
          <div className={css.ask}>
            <button type="button" className={css.main} onClick={() => { setAsked(false); void markInvoice(invoice.id, "printed").then((a) => { if (a.ok) setInvoice({ ...invoice, ...a.data }); }, () => setAsked(true)); }}>כן</button>
            <button type="button" className={css.quiet} onClick={() => setAsked(false)}>לא, אדפיס שוב</button>
          </div>
        </div>
      )}
      {dead && tax && <div className={css.tools}><button type="button" className={css.quiet} onClick={() => setInvoice(null)}>חשבונית חדשה במקומה</button></div>}
      {tax ? paper && <Paper d={paper} head={head.head} /> : paper ? <Paper d={paper} head={head.head} /> : (
        <article className={css.sheet}>
          <header className={css.head}>
            <div>
              <h1>{TITLE.pick} <bdi dir="ltr">{o.number}</bdi></h1>
              <p>{BUSINESS_LEGAL_NAME} · {o.day}</p>
            </div>
            <div>
              <p><strong>{o.name}</strong></p>
              {o.phone && <p><bdi dir="ltr">{o.phone}</bdi></p>}
            </div>
          </header>
          {o.note && <p className={css.note}><strong>הערה:</strong> {o.note}</p>}
          <table className={css.table}>
            <thead><tr><th scope="col">✓</th><th scope="col">#</th><th scope="col" className={css.wide}>קוד פריט</th><th scope="col">תיאור</th><th scope="col">כמות</th></tr></thead>
            <tbody>
              {lines.map((l, i) => {
                const more = [l.category, l.packs].filter(Boolean).join(" · ");
                return (
                  <tr key={l.key}>
                    <td><span className={css.tick} /></td>
                    <td>{i + 1}</td>
                    <td className={css.wide}><bdi dir="ltr" className={css.code}>{l.code}</bdi></td>
                    <td className={css.name}><bdi>{l.name}</bdi><small className={css.narrow} dir="ltr">{l.code}</small>{more ? <small>{more}</small> : null}</td>
                    <td className={css.qty}>{num(l.quantity)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className={css.end}>
            <p>{lines.length === 1 ? "מוצר אחד" : `${num(lines.length)} מוצרים`} · {num(units)} יחידות</p>
            <p className={css.sign}>לוקט על ידי: ________________ &nbsp; קרטונים: ______</p>
          </div>
        </article>
      )}
    </main>
  );
}
