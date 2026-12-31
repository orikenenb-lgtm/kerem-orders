"use client";

// Manager screen: one customer. What he owes, what he bought last and before, and what every product cost him last.
// /admin/customer/?id=<number of the card in Rivhit>; without a number: a search among all cards.

import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import ProductImage from "../../components/ProductImage";
import PersonalLink from "./PersonalLink";
import { AsOf, MoneyPage, OpenDocs, RED, Three, Title, Waiting, button, card, h2, mainButton, small, useAsk } from "../components/collectParts";
import { hasWords } from "../../../lib/adminLists";
import { getCart } from "../../../lib/cartStore";
import { bookDay, differs, mobileOf, phoneOf, qty, settled, withTwins, type Bought, type CustomerSheet, type DocLine, type Purchase } from "../../../lib/collect";
import { cancelChoice, chooseCustomer, findCustomers, getOrderFor, type CustomerCard } from "../../../lib/orderFor";
import { beginOrder } from "../../../lib/newOrder";
import { countHe, ils, tokens } from "../../../lib/ui";

const UP = { href: "/admin/collect/", name: "גבייה" };
const field = { width: "100%", minHeight: 48, padding: "0.6rem 1rem", fontSize: "1rem", fontFamily: tokens.assistant, color: tokens.text, background: "#fff", border: `1px solid ${tokens.dim}`, borderRadius: 12 } as const;

export default function CustomerPage() {
  return <MoneyPage title="כרטיס לקוח" up={UP}><Suspense fallback={<p role="status" style={small}>טוען…</p>}><Which /></Suspense></MoneyPage>;
}
function Which() {
  const id = useSearchParams().get("id") ?? "";
  return /^\d{1,9}$/.test(id) ? <Sheet key={id} id={Number(id)} /> : <Search />;
}

function Search() {
  const [typed, setTyped] = useState("");
  const [found, setFound] = useState<CustomerCard[] | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => { void findCustomers(typed.trim()).then((x) => { if (live) setFound(x); }, () => { if (live) setFound(null); }); }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [typed]);
  return (
    <>
      <Title>כרטיס לקוח</Title>
      <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="חיפוש לקוח" placeholder="שם, עיר, טלפון או מספר" enterKeyHint="search" style={field} />
      {found === undefined && <p role="status" style={small}>טוען…</p>}
      {found === null && <p role="alert" style={{ ...small, color: RED }}>החיפוש לא הצליח. בדקו את החיבור.</p>}
      {found?.length === 0 && typed.trim() && <p role="status" style={small}>לא נמצא לקוח כזה.</p>}
      <ul style={{ listStyle: "none", margin: "0.8rem 0 0", padding: 0, display: "grid", gap: "0.5rem" }}>
        {found?.map((c) => (
          <li key={c.rivhit_id}>
            <Link href={`/admin/customer/?id=${c.rivhit_id}`} style={{ ...card, display: "block", textDecoration: "none", color: tokens.text, fontFamily: tokens.assistant }}>
              <strong>{c.name}</strong><span style={{ ...small, display: "block" }}>{[c.city, c.phone].filter(Boolean).join(" · ")}</span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

function Sheet({ id }: { id: number }) {
  const a = useAsk<CustomerSheet | null>("collect_customer", { p_customer: id });
  if (!a.data) return a.state === "ok" ? <><Title>כרטיס לקוח</Title><p role="status" style={small}>אין לקוח עם המספר {id}.</p><Link href="/admin/customer/" style={button}>חיפוש לקוח</Link></> : <><Title>כרטיס לקוח</Title><Waiting a={a} again={a.again} /></>;
  const d = a.data, phone = mobileOf(d.card.phone) ?? phoneOf(d.card.phone), known = !!d.state.parts.docs.ok_at;
  const last = d.purchases.find((p) => !p.cancelled && p.amount > 0), rest = d.purchases.filter((p) => p !== last);
  return (
    <>
      <Title>{d.card.name || `לקוח ${id}`}</Title>
      <p style={{ ...small, margin: "0 0 0.8rem" }}>{[d.card.city, `מספר ${id} ברווחית`].filter(Boolean).join(" · ")}</p>
      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginBottom: "1.1rem" }}>
        <StartOrder id={id} name={d.card.name} active={d.card.active} />
        {d.card.active && <Link href={`/admin/documents/?new=invoice&customer=${id}`} prefetch={false} style={button}>+ חשבונית</Link>}
        {d.card.active && <Link href={`/admin/documents/?new=credit&customer=${id}`} prefetch={false} style={button}>+ זיכוי</Link>}
        {phone && <a href={`tel:${phone}`} style={button}>📞 שיחה</a>}
        {d.card.active && <PersonalLink id={id} name={d.card.name || `לקוח ${id}`} phone={d.card.phone} />}
      </div>
      <Waiting a={a.state === "ok" ? a : { ...a, data: d }} again={a.again} />

      <h2 style={{ ...h2, marginTop: 0 }}>סה״כ, מה שילם ומה לא</h2>
      <AsOf s={d.state} part="debts" again={a.again} />
      {d.debt !== null && (
        <div style={card}>
          <Three bought={d.bought} paid={d.paid} before={d.before} left={d.debt} late={d.open?.some((o) => o.late_days !== null)} />
          {d.debt === 0 && <p style={{ ...small, margin: "0.4rem 0 0" }}>אין חוב פתוח.</p>}
          {differs(d.debt, d.card_balance) && <p style={{ ...small, color: "#7A4200" }}>בכרטיס שלו ברווחית רשומה יתרה של {ils(d.card_balance ?? 0)}. אולי יש תשלום שלא שויך לחשבונית.</p>}
          {d.exact === false && d.debt > 0 && <p style={{ ...small, margin: "0.4rem 0 0", color: "#7A4200" }}>ברווחית לא רשום על איזו חשבונית כל תשלום. לכן התשלומים מכסים כאן קודם את החשבוניות הישנות, והחדשות נשארות פתוחות.</p>}
          {!!d.open?.length && <OpenDocs docs={d.open} />}
        </div>
      )}

      <h2 style={h2}>מה הוא קנה</h2>
      <AsOf s={d.state} part="docs" />
      {known && (d.purchases.length === 0 ? <p style={small}>אין לו חשבוניות מאז ינואר 2025.</p> : (
        <>
          {last && <section aria-label="הקנייה האחרונה"><p style={{ ...small, margin: "0 0 0.3rem", fontWeight: 700 }}>הקנייה האחרונה</p><Bill p={last} big /></section>}
          <p style={{ ...small, margin: "0.8rem 0 0.3rem" }}><strong>ב־365 הימים האחרונים: {ils(d.year)}</strong></p>
          <Bills rest={rest} all={d.purchases} />
          {d.purchases_total > d.purchases.length && <p style={small}>מוצגות 100 האחרונות מתוך {d.purchases_total}.</p>}
        </>
      ))}
      {known && d.products.length > 0 && <Products all={d.products} />}

      {d.quotes.length > 0 && (
        <>
          <h2 style={h2}>הזמנות והצעות מחיר</h2>
          <p style={{ ...small, margin: "0 0 0.5rem" }}>עוד לא חשבונית, ולכן לא נספר בקניות ולא בחוב.</p>
          <ul style={{ ...card, listStyle: "none", margin: 0, padding: "0 1rem" }}>
            {withTwins(d.quotes).map((x, i) => (
              <li key={x.number ?? `o${i}`} style={{ ...small, display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.8rem", minHeight: 48, borderTop: i ? `1px solid ${tokens.border}` : undefined }}>
                <span>{x.number ? <Link href={`/admin/quotes/?q=${x.number}`} style={{ color: tokens.accent, padding: "0.8rem 0", display: "inline-block" }}>הצעה {x.number}</Link> : "הזמנה מהאתר, מחכה לרווחית"} · {bookDay(x.date)}{x.twins.length > 0 && <span style={{ display: "block", color: "#7A4200", fontWeight: 700 }}>נראה כפול ברווחית: גם {x.twins.join(", ")}, באותו יום ובאותו סכום</span>}</span>
                <strong style={{ color: tokens.text }}>{ils(x.amount)}</strong>
              </li>
            ))}
          </ul>
        </>
      )}
      {d.receipts.length > 0 && (
        <>
          <h2 style={h2}>תשלומים אחרונים</h2>
          <ul style={{ ...card, listStyle: "none", margin: 0, padding: "0 1rem" }}>
            {d.receipts.map((r, i) => <li key={r.number} style={{ ...small, display: "flex", justifyContent: "space-between", gap: "0.8rem", padding: "0.7rem 0", borderTop: i ? `1px solid ${tokens.border}` : undefined }}><span>קבלה {r.number} · {bookDay(r.date)}</span><strong style={{ color: tokens.text }}>{ils(r.amount)}</strong></li>)}
          </ul>
        </>
      )}
    </>
  );
}
function StartOrder({ id, name, active }: { id: number; name: string; active: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState("");
  /** He may go on to another screen meanwhile: then nothing begins. */
  const here = useRef(false);
  useEffect(() => { here.current = true; return () => { here.current = false; cancelChoice(); }; }, []);
  async function start() {
    const inCart = Object.keys(getCart()).length, other = getOrderFor();
    if (inCart > 0 && other?.rivhit_id !== id && !window.confirm(`בעגלה יש כבר ${countHe(inCart, "מוצר אחד", "מוצרים")}${other ? ` להזמנה של ${other.name}` : ""}. להעביר ${inCart === 1 ? "אותו" : "אותם"} להזמנה של ${name}?`)) return;
    setBusy(true); setBad("");
    const c = (await findCustomers(String(id)).catch(() => null))?.find((x) => x.rivhit_id === id);
    if (!here.current) return;
    if (c) beginOrder();
    const got = c ? await chooseCustomer(c) : "failed";
    if (got === "chosen") { router.push("/catalog"); return; }
    setBusy(false);
    if (got === "late") return;
    setBad("לא הצלחנו להתחיל הזמנה. בדקו את החיבור ונסו שוב.");
  }
  if (!active) return <p style={{ ...small, margin: 0 }}>הכרטיס לא פעיל ברווחית, ולכן אי אפשר להזמין עבורו.</p>;
  return <><button type="button" onClick={() => void start()} disabled={busy} style={{ ...mainButton, opacity: busy ? 0.6 : 1 }}>{busy ? "רגע…" : "הזמנה חדשה עבורו"}</button>{bad && <span role="alert" style={{ ...small, color: RED, flexBasis: "100%" }}>{bad}</span>}</>;
}

function Some<T>({ items, first, name, children }: { items: T[]; first: number; name: string; children: (x: T) => ReactNode }) {
  const [all, setAll] = useState(false);
  return (
    <>
      <div style={{ display: "grid", gap: "0.5rem" }}>{(all ? items : items.slice(0, first)).map(children)}</div>
      {!all && items.length > first && <button type="button" onClick={() => setAll(true)} style={{ ...button, width: "100%", marginTop: "0.6rem" }}>עוד {items.length - first} {name}</button>}
    </>
  );
}

/** All invoices, or only those that are not paid yet. */
function Bills({ rest, all }: { rest: Purchase[]; all: Purchase[] }) {
  const [due, setDue] = useState(false);
  const open = all.filter((p) => (settled(p) ?? "paid") !== "paid"), told = all.some((p) => settled(p) !== null);
  const items = due ? open : rest;
  return (
    <>
      {told && (
        <div role="group" aria-label="סינון חשבוניות" style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", margin: "0 0 0.6rem" }}>
          {([[false, "כל הקניות"], [true, `רק מה שלא שולם (${open.length})`]] as const).map(([v, name]) => (
            <button key={name} type="button" aria-pressed={due === v} onClick={() => setDue(v)} style={due === v ? mainButton : button}>{name}</button>
          ))}
        </div>
      )}
      {due && open.length === 0 && <p role="status" style={small}>הכול שולם.</p>}
      <Some key={String(due)} items={items} first={due ? 20 : 5} name={due ? "חשבוניות" : "קניות"}>{(p) => <Bill key={`${p.type}/${p.number}`} p={p} />}</Some>
    </>
  );
}
const PAID = { paid: ["שולם", "#D8F5EB", "#125C39"], part: ["שולם חלקית", "#FFF0D2", "#7A4200"], open: ["לא שולם", "#FFE3E8", "#9C001C"] } as const;

/** One invoice; a tap opens its products. */
function Bill({ p, big = false }: { p: Purchase; big?: boolean }) {
  const [open, setOpen] = useState(false), is = settled(p), tag = is && PAID[is];
  return (
    <div data-testid={`bill-${p.number}`} style={{ ...card, padding: 0 }}>
      <button type="button" onClick={() => setOpen((x) => !x)} aria-expanded={open} style={{ width: "100%", minHeight: 56, display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.8rem", padding: "0.7rem 1rem", background: "none", border: "none", textAlign: "start", cursor: "pointer", ...small }}>
        <span><strong style={{ color: tokens.text, fontSize: big ? "1.05rem" : undefined }}>{bookDay(p.date)}</strong><span style={{ display: "block" }}>{p.type_name} {p.number}{p.cancelled ? " · בוטלה" : ""}{p.lines ? ` · ${countHe(p.lines, "שורה אחת", "שורות")}` : ""}</span>{tag && <span style={{ display: "inline-block", marginTop: "0.2rem", padding: "0.1rem 0.6rem", borderRadius: 999, background: tag[1], color: tag[2], fontWeight: 700, fontSize: "0.82rem" }}>{tag[0]}{is === "part" && `, נשארו ${ils(p.left ?? 0)}`}</span>}</span>
        <strong style={{ fontFamily: tokens.rubik, fontSize: big ? "1.4rem" : "1rem", color: tokens.text, whiteSpace: "nowrap", textDecoration: p.cancelled ? "line-through" : undefined }}>{ils(p.amount)} <span aria-hidden="true" style={{ color: tokens.dim, fontSize: "0.75rem" }}>{open ? "▲" : "▼"}</span></strong>
      </button>
      {open && <Lines p={p} />}
      {open && (p.type === 1 || p.type === 3) && <p style={{ margin: 0, padding: "0 1rem 0.8rem" }}><Link href={`/admin/documents/?doc=${p.type}-${p.number}`} prefetch={false} style={button}>{p.type === 1 && !p.cancelled ? "הדפסה, תיקון או זיכוי" : "פתיחה והדפסה"}</Link></p>}
    </div>
  );
}
function Lines({ p }: { p: Purchase }) {
  const a = useAsk<DocLine[] | null>("collect_document", { p_type: p.type, p_number: p.number }, true);
  if (a.state === "ok" && !a.data) return <p style={{ ...small, margin: 0, padding: "0 1rem 1rem" }}>פירוט המוצרים של החשבונית הזאת עוד לא נקרא מרווחית.</p>;
  return (
    <div style={{ padding: "0 1rem 0.7rem" }}>
      <Waiting a={a} again={a.again} />
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {a.data?.map((l) => (
          <li key={l.line} style={{ ...small, display: "flex", justifyContent: "space-between", gap: "0.8rem", padding: "0.5rem 0", borderTop: `1px solid ${tokens.border}` }}>
            <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{l.name}{l.item > 0 && <span style={{ display: "block" }}>{qty(l.quantity)} × {ils(l.price)}</span>}</span>
            {l.item > 0 && <strong style={{ color: tokens.text, whiteSpace: "nowrap" }}>{ils(l.total)}</strong>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Products({ all }: { all: Bought[] }) {
  const [typed, setTyped] = useState("");
  const shown = useMemo(() => all.filter((b) => hasWords(`${b.name} ${b.sku}`, typed)), [all, typed]);
  return (
    <section aria-label="המוצרים שקנה">
      <h2 style={h2}>המוצרים שקנה, והמחיר האחרון</h2>
      <p style={{ ...small, margin: "0 0 0.5rem" }}>{countHe(all.length, "מוצר אחד", "מוצרים")}. המחיר ליחידה, כולל מע״מ ואחרי הנחה.</p>
      {all.length > 8 && <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="חיפוש מוצר" placeholder="חיפוש מוצר" style={{ ...field, marginBottom: "0.6rem" }} />}
      {shown.length === 0 && <p role="status" style={small}>הוא לא קנה מוצר כזה.</p>}
      <Some key={typed} items={shown} first={20} name="מוצרים">{(b) => (
        <div key={b.item} data-testid={`bought-${b.item}`} style={{ ...card, padding: "0.6rem 0.8rem", display: "flex", alignItems: "center", gap: "0.7rem" }}>
          <span style={{ width: 52, height: 52, flexShrink: 0, borderRadius: 10, overflow: "hidden", display: "grid", placeItems: "center", background: tokens.surface }}><ProductImage pictureLink={b.picture_link} name={b.name} rotation={b.rotation_override} placeholderStyle={{ fontSize: "0.7rem" }} /></span>
          <span style={{ ...small, flex: 1, minWidth: 0 }}>
            <strong style={{ display: "block", color: tokens.text, lineHeight: 1.3, overflowWrap: "anywhere" }}>{b.name}</strong>
            {bookDay(b.date)} · {qty(b.quantity)} יח׳{b.times > 1 && ` · סה״כ ${qty(b.units)} ב־${b.times} פעמים`}{!b.on_site && " · לא באתר"}
          </span>
          <strong style={{ fontFamily: tokens.rubik, color: tokens.text, whiteSpace: "nowrap" }}>{ils(b.price)}</strong>
        </div>
      )}</Some>
    </section>
  );
}
