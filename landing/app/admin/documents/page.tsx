"use client";

// Tax invoices and credit notes, managers only: to issue one, to correct one that went out, and to cancel one. Everything is made in
// Rivhit and gets its number there (docs/DECISIONS.md D-052). One route, and what is open stands in the address:
//   (nothing)                          all of them, the newest first, and what is still on its way
//   ?doc=1-4581                        one document, as Rivhit has it now (1 invoice, 3 credit note)
//   ?new=invoice|credit                a new one; with &from=6-7780 the lines of a document, with &customer=367 for him
//   ?fix=4581                          a corrected invoice in place of this one
//   ?id=<uuid>                         one press: what came out of it

import { Suspense, useDeferredValue, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { MoneyPage, Title, button, card, mainButton, small } from "../components/collectParts";
import { bookDay } from "../../../lib/collect";
import { CREDIT, INVOICE, KIND_NAME, QUOTE, TYPE_NAME, listDocuments, outcomeText, type DocList } from "../../../lib/documents";
import { ils, tokens } from "../../../lib/ui";
import Editor from "./Editor";
import { Result, Sheet } from "./Sheet";
import { Problem, field } from "./parts";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const NAME = "חשבוניות וזיכויים";

export default function DocumentsPage() {
  return <MoneyPage title={NAME}><Suspense fallback={<p role="status" style={small}>טוען…</p>}><Which /></Suspense></MoneyPage>;
}

/** "1-4581" */
const refOf = (s: string | null): [type: number, number: number] | null => { const m = /^([136])-(\d{1,8})$/.exec(s ?? ""); return m && Number(m[2]) > 0 ? [Number(m[1]), Number(m[2])] : null; };

function Which() {
  const p = useSearchParams(), key = p.toString();
  const doc = refOf(p.get("doc")), from = refOf(p.get("from")), kind = p.get("new"), fix = refOf(`${INVOICE}-${p.get("fix")}`), id = p.get("id") ?? "", customer = Number(p.get("customer")) || null;
  if (UUID.test(id)) return <Result key={key} id={id} />;
  if (doc && doc[0] !== QUOTE) return <Sheet key={key} type={doc[0]} number={doc[1]} />;
  if (fix) return <Editor key={key} kind="fix" from={fix} customer={null} />;
  if (kind === "invoice" || kind === "credit") return <Editor key={key} kind={kind} from={from} customer={customer} />;
  return <List />;
}

function List() {
  const [typed, setTyped] = useState("");
  const [type, setType] = useState<number | null>(null);
  const [tryNo, setTryNo] = useState(0);
  const [got, setGot] = useState<{ key: string; list: DocList | null; bad: string } | null>(null);
  const q = useDeferredValue(typed.trim()), key = `${type}/${q}`;
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      void listDocuments(q, type).then((r) => { if (live) setGot((was) => (r.ok && r.data ? { key, list: r.data, bad: "" } : { key, list: was?.key === key ? was.list : null, bad: r.ok ? "אין הרשאה למסך הזה." : r.fault.text })); });
    }, q ? 300 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [q, type, key, tryNo]);
  // What is on its way moves by itself.
  const waiting = got?.list?.waiting ?? [], moves = waiting.length > 0;
  useEffect(() => { if (!moves) return; const t = setInterval(() => { if (document.visibilityState === "visible") setTryNo((n) => n + 1); }, 20_000); return () => clearInterval(t); }, [moves]);
  const list = got?.list ?? null, now = got?.key === key;
  return (
    <>
      <Title>{NAME}</Title>
      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginBottom: "0.9rem" }}>
        <Link href="/admin/documents/?new=invoice" prefetch={false} style={mainButton}>+ חשבונית</Link>
        <Link href="/admin/documents/?new=credit" prefetch={false} style={mainButton}>+ זיכוי</Link>
        <Link href="/admin/quotes/?view=new" prefetch={false} style={button}>+ הצעת מחיר</Link>
        <Link href="/admin/quotes/" prefetch={false} style={button}>שינוי הצעת מחיר</Link>
      </div>
      {list && !list.on && <Problem tone="warn">ההוצאה מהאתר כבויה עכשיו. אפשר לראות מסמכים, ואי אפשר להוציא.</Problem>}
      {waiting.length > 0 && (
        <section aria-label="עוד לא הסתיים" style={{ display: "grid", gap: "0.5rem", margin: "0.6rem 0 1rem" }}>
          {waiting.map((x) => { const o = outcomeText(x); return (
            <Link key={x.id} href={`/admin/documents/?id=${x.id}`} prefetch={false} style={{ ...card, display: "block", textDecoration: "none", background: o.tone === "bad" ? "#FFF1F4" : "#FFF9EC", ...small }}>
              <strong style={{ color: tokens.text }}>{KIND_NAME[x.kind]} · {x.customer_name} · {ils(x.total)}</strong><span style={{ display: "block" }}>{o.text}</span>
            </Link>
          ); })}
        </section>
      )}
      <input id="doc-search" type="search" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="חיפוש מסמך" placeholder="שם לקוח, או מספר של חשבונית או לקוח" enterKeyHint="search" style={field} />
      <div role="group" aria-label="סינון" style={{ display: "flex", gap: "0.5rem", margin: "0.7rem 0" }}>
        {([[null, "הכול"], [INVOICE, "חשבוניות"], [CREDIT, "זיכויים"]] as const).map(([v, name]) => <button key={name} type="button" aria-pressed={type === v} onClick={() => setType(v)} style={type === v ? mainButton : button}>{name}</button>)}
      </div>
      {got?.bad && now && <Problem tone="bad" again={() => { setGot(null); setTryNo((n) => n + 1); }}>{got.bad}</Problem>}
      {!list && !(got?.bad && now) && <p role="status" style={small}>טוען…</p>}
      {list && !list.rows.length && now && <p role="status" style={small}>לא נמצא מסמך כזה.</p>}
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "0.5rem", opacity: now ? 1 : 0.6 }}>
        {list?.rows.map((x) => (
          <li key={`${x.type}-${x.number}`}>
            <Link href={`/admin/documents/?doc=${x.type}-${x.number}`} prefetch={false} data-testid={`doc-${x.type}-${x.number}`} style={{ ...card, display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.8rem", minHeight: 60, textDecoration: "none", ...small }}>
              <span style={{ minWidth: 0 }}>
                <strong style={{ color: tokens.text, display: "block", overflowWrap: "anywhere" }}>{x.customer_name || `לקוח ${x.customer_id}`}</strong>
                {TYPE_NAME[x.type]} {x.number} · {bookDay(x.date)}{x.cancelled && <strong style={{ color: "#7A4200" }}> · {x.replaced_by ? `תוקנה בחשבונית ${x.replaced_by}` : "בוטלה"}</strong>}
              </span>
              <strong style={{ fontFamily: tokens.rubik, color: x.type === CREDIT ? "#1A7A4D" : tokens.text, whiteSpace: "nowrap", textDecoration: x.cancelled ? "line-through" : undefined }}>{x.type === CREDIT ? "−" : ""}{ils(x.amount)}</strong>
            </Link>
          </li>
        ))}
      </ul>
      {list && list.rows.length >= 60 && <p style={small}>מוצגים 60 האחרונים. לישנים יותר: חיפוש.</p>}
      <p style={{ ...small, marginTop: "1.4rem" }}><Link href="/admin/print/" prefetch={false} style={{ color: tokens.accent }}>חשבוניות חירום, לזמן שרווחית לא עובדת</Link></p>
    </>
  );
}
