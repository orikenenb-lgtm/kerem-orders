"use client";

// Manager screen: who owes, how much, and for how long already. The highest debt first; a tap opens the invoices, and
// from there he calls, or opens WhatsApp with a text that he reads and sends himself. Nothing is sent from here.
// The numbers are Rivhit's (lib/collect.ts).

import { useDeferredValue, useMemo, useState } from "react";
import Link from "next/link";
import { finder } from "../components/people";
import { AsOf, MoneyPage, OpenDocs, RED, Title, Waiting, button, card, mainButton, small, useAsk } from "../components/collectParts";
import { differs, lateHe, mobileOf, phoneOf, reminder, whatsapp, type CollectState, type Debtor, type Debts, type OpenDoc } from "../../../lib/collect";
import { countHe, ils, tokens } from "../../../lib/ui";

const FIRST = 40;

export default function CollectPage() {
  return <MoneyPage title="גבייה"><Title>גבייה</Title><Screen /></MoneyPage>;
}

function Screen() {
  const a = useAsk<Debts>("collect_debts", {});
  const [typed, setTyped] = useState("");
  const [lateOnly, setLateOnly] = useState(false);
  const [more, setMore] = useState(FIRST);
  const [opened, setOpened] = useState<number | null>(null);
  const q = useDeferredValue(typed), d = a.data;
  const shown = useMemo(() => {
    const hit = finder(q);
    return (d?.customers ?? []).filter((c) => (!lateOnly || c.late > 0) && (!hit || hit([c.name, c.city, c.customer_id], [c.phone])));
  }, [d, q, lateOnly]);
  return (
    <>
      <Waiting a={a} again={a.again} />
      {d && <AsOf s={d.state} part="debts" again={a.again} />}
      {d && <p style={{ margin: "0 0 0.9rem" }}><Link href="/admin/customer/" style={button}>כרטיס של כל לקוח, גם בלי חוב</Link></p>}
      {d?.customers && d.total !== null && (
        <>
          <div style={{ ...card, display: "flex", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap", marginBottom: "0.9rem" }}>
            <div>
              <div style={small}>חייבים לנו בסך הכול</div>
              <div data-testid="total" style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.45rem", lineHeight: 1.2, color: tokens.text }}>{ils(d.total)}</div>
              <div style={small}>{countHe(d.customers.length, "לקוח אחד", "לקוחות")}</div>
            </div>
            <div>
              <div style={small}>מזה פתוח מעל 60 יום</div>
              <div data-testid="late" style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.45rem", lineHeight: 1.2, color: Number(d.late) > 0 ? RED : tokens.text }}>{ils(d.late ?? 0)}</div>
            </div>
            {typeof d.bought === "number" && typeof d.paid === "number" && <div style={{ ...small, flexBasis: "100%" }}>החייבים קנו מאז ינואר 2025 ב־<strong data-testid="all-bought" style={{ color: tokens.text }}>{ils(d.bought)}</strong>, ושילמו מזה <strong data-testid="all-paid" style={{ color: "#1A7A4D" }}>{ils(d.paid)}</strong>.</div>}
            {!!d.old?.count && <div style={{ ...small, flexBasis: "100%" }}>ועוד {ils(d.old.sum)} אצל {countHe(d.old.count, "לקוח אחד שמסומן", "לקוחות שמסומנים")} ברווחית כלא פעילים. לא נספר בסכום.</div>}
            {!!d.in_credit?.count && <div style={{ ...small, flexBasis: "100%" }}>{countHe(d.in_credit.count, "לקוח אחד בזכות", "לקוחות בזכות")}, {ils(d.in_credit.sum)}. לא נספר בסכום.</div>}
          </div>
          <input type="search" value={typed} onChange={(e) => { setTyped(e.target.value); setMore(FIRST); }} aria-label="חיפוש לקוח" placeholder="חיפוש: שם, עיר, טלפון או מספר" enterKeyHint="search"
            style={{ width: "100%", minHeight: 48, padding: "0.6rem 1rem", fontSize: "1rem", fontFamily: tokens.assistant, color: tokens.text, background: "#fff", border: `1px solid ${tokens.dim}`, borderRadius: 12 }} />
          <div role="group" aria-label="סינון" style={{ display: "flex", gap: "0.5rem", margin: "0.7rem 0" }}>
            {([[false, "כל החובות"], [true, "רק מעל 60 יום"]] as const).map(([v, name]) => (
              <button key={name} type="button" aria-pressed={lateOnly === v} onClick={() => { setLateOnly(v); setMore(FIRST); }} style={lateOnly === v ? mainButton : button}>{name}</button>
            ))}
          </div>
          {shown.length === 0 && <p role="status" style={small}>{d.customers.length === 0 ? "אין לקוחות עם חוב פתוח." : "לא נמצא לקוח כזה בין החייבים."}</p>}
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "0.6rem" }}>
            {shown.slice(0, more).map((c) => <Row key={c.customer_id} c={c} s={d.state} open={opened === c.customer_id} toggle={() => setOpened((x) => (x === c.customer_id ? null : c.customer_id))} />)}
          </ul>
          {shown.length > more && <button type="button" onClick={() => setMore((n) => n + 100)} style={{ ...button, width: "100%", marginTop: "0.8rem" }}>עוד {countHe(shown.length - more, "לקוח אחד", "לקוחות")}</button>}
        </>
      )}
    </>
  );
}

function Row({ c, s, open, toggle }: { c: Debtor; s: CollectState; open: boolean; toggle: () => void }) {
  return (
    <li data-testid={`debtor-${c.customer_id}`} style={{ ...card, padding: 0, borderInlineStart: c.late > 0 ? `4px solid ${RED}` : card.border as string }}>
      <button type="button" onClick={toggle} aria-expanded={open} style={{ width: "100%", minHeight: 64, display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.8rem", padding: "0.8rem 1rem", background: "none", border: "none", textAlign: "start", cursor: "pointer", fontFamily: tokens.assistant, color: tokens.text }}>
        <span style={{ minWidth: 0 }}>
          <span style={{ display: "block", fontWeight: 700, fontSize: "1.02rem", lineHeight: 1.3, overflowWrap: "anywhere" }}>{c.name || `לקוח ${c.customer_id}`}</span>
          <span style={small}>{[c.city, countHe(c.docs, "מסמך פתוח אחד", "מסמכים פתוחים")].filter(Boolean).join(" · ")}</span>
          {typeof c.bought === "number" && typeof c.paid === "number" && <span style={{ ...small, display: "block" }}>קנה {ils(c.bought)} · שילם {ils(c.paid)}</span>}
          {c.late > 0 && c.late_days !== null && <span style={{ display: "block", fontSize: "0.9rem", fontWeight: 700, color: RED }}>{lateHe(c.late_days)}{c.late < c.debt ? `: ${ils(c.late)}` : ""}</span>}
        </span>
        <span style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", whiteSpace: "nowrap" }}>{ils(c.debt)}<span aria-hidden="true" style={{ color: tokens.dim, fontSize: "0.8rem" }}>{open ? "▲" : "▼"}</span></span>
      </button>
      {open && <Inside c={c} s={s} />}
    </li>
  );
}

function Inside({ c, s }: { c: Debtor; s: CollectState }) {
  const a = useAsk<OpenDoc[]>("collect_open_docs", { p_customer: c.customer_id }, true);
  const phone = phoneOf(c.phone), mobile = mobileOf(c.phone);
  return (
    <div style={{ padding: "0 1rem 1rem", display: "grid", gap: "0.7rem" }}>
      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
        {(mobile ?? phone) && <a href={`tel:${mobile ?? phone}`} style={button}>📞 שיחה</a>}
        {/* A demand for money goes out only with numbers that somebody has compared. */}
        {mobile && s.checked && <a href={whatsapp(mobile, reminder(c, s.parts.debts.ok_at))} target="_blank" rel="noreferrer" style={button}>💬 וואטסאפ</a>}
        <Link href={`/admin/customer/?id=${c.customer_id}`} style={button}>כרטיס לקוח</Link>
      </div>
      {!phone && <p style={{ ...small, margin: 0 }}>אין מספר טלפון בכרטיס הלקוח ברווחית.</p>}
      {mobile && !s.checked && <p style={{ ...small, margin: 0 }}>תזכורת בוואטסאפ תיפתח אחרי שהמספרים יושוו לרווחית.</p>}
      {differs(c.debt, c.card_balance) && <p style={{ ...small, margin: 0, color: "#7A4200" }}>לבדוק לפני שפונים: בכרטיס שלו ברווחית רשומה יתרה של {ils(c.card_balance ?? 0)}. אולי יש תשלום שלא שויך לחשבונית.</p>}
      <Waiting a={a} again={a.again} />
      {a.data && <OpenDocs docs={a.data} />}
    </div>
  );
}
