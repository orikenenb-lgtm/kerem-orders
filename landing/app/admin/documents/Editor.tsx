"use client";

// Writing an invoice, a credit note, or the corrected invoice in place of one that went out. What he writes stays on this device until
// it is issued, and so does its id: after a lost answer or a closed page the same press is found again, and never made twice.

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import CustomerPicker from "../quotes/components/CustomerPicker";
import ProductPicker, { useProductScan, type Said } from "../quotes/components/ProductPicker";
import { searchCustomers } from "../quotes/components/api";
import { Title, button, card, h2, mainButton, small } from "../components/collectParts";
import { VAT_RATE } from "../../../lib/config";
import { bookDay, qty } from "../../../lib/collect";
import {
  CREDIT, INVOICE, QUOTE, TYPE_NAME, issue, issuedOf, openDocument, readRows, rowTotal, rowsOf, withDiscount,
  type DocLine, type Fault, type Issued, type Kind, type OpenDoc, type Row,
} from "../../../lib/documents";
import { hasEmoji, cleanComments, newUuid, round2, type ProductInfo } from "../../../lib/quotes";
import { useAuth } from "../../../lib/auth";
import { usePad } from "../../../lib/pad";
import { supabase } from "../../../lib/supabaseClient";
import { ils, tokens } from "../../../lib/ui";
import { Result } from "./Sheet";
import { Problem, field } from "./parts";

type Who = { id: number; name: string };
type Draft = { id: string; at: number; who: Who | null; rows: Row[]; comments: string; hash: string | null };
type EditKind = Exclude<Kind, "cancel">;
const DAY = 86_400_000;
const NAME: Record<EditKind, string> = { invoice: "חשבונית חדשה", credit: "זיכוי חדש", fix: "תיקון חשבונית" };
/** What the family writes on its credit notes and invoices that is no product. */
const QUICK: Record<EditKind, { name: string; minus: boolean }[]> = {
  credit: [{ name: "חזרות", minus: false }, { name: "הנחת מזומן", minus: false }, { name: "חוסרים", minus: false }, { name: "", minus: false }],
  invoice: [{ name: "הנחה", minus: true }, { name: "", minus: false }], fix: [{ name: "הנחה", minus: true }, { name: "", minus: false }],
};

const readDraft = (key: string): Draft | null => {
  try { const d = JSON.parse(localStorage.getItem(key) ?? "null") as Draft | null; return d && Array.isArray(d.rows) && typeof d.id === "string" && Date.now() - d.at < DAY ? d : null; } catch { return null; }
};
const keepDraft = (key: string, d: Draft | null): void => { try { if (d) localStorage.setItem(key, JSON.stringify(d)); else localStorage.removeItem(key); } catch { /* a full or closed storage: it is only on the screen then */ } };

export default function Editor({ kind, from, customer }: { kind: EditKind; from: [type: number, number: number] | null; customer: number | null }) {
  const { session } = useAuth();
  const key = `kt-doc:${session?.user.id ?? ""}:${kind}:${from ? from.join("-") : customer ?? ""}`;
  const [open, setOpen] = useState<{ doc: OpenDoc | null; draft: Draft; kept: boolean; before: Issued | null } | null>(null);
  const [bad, setBad] = useState("");
  const [no, setNo] = useState(0);
  const [type, number] = from ?? [0, 0];
  useEffect(() => {
    let live = true;
    void (async () => {
      const was = readDraft(key);
      const [doc, sent, him] = await Promise.all([
        number ? openDocument(type, number) : null, was ? issuedOf(was.id) : null, customer && !number ? searchCustomers(String(customer)) : null,
      ]);
      if (!live) return;
      if (sent?.ok && sent.data && sent.data.status !== "failed") { keepDraft(key, null); setOpen({ doc: null, draft: was!, kept: true, before: sent.data }); return; }
      if (doc && !doc.ok) { setBad(doc.fault.text); return; }
      const d = doc?.ok ? doc.data : null, found = him?.ok ? him.data.find((c) => c.rivhit_id === customer) : null;
      const why = !d ? "" : d.other ?? (d.reversal ? "זה מסמך של ביטול, ואי אפשר להתחיל ממנו." : type === QUOTE && d.cancelled ? "ההצעה הזאת בוטלה או הוחלפה. פתחו את ההצעה החדשה." : kind === "fix" && !d.fixable?.ok ? d.fixable?.reason ?? "אי אפשר לתקן את החשבונית הזאת." : "");
      if (why) { setBad(why); return; }
      const fresh: Draft = {
        id: newUuid(), at: Date.now(), who: d ? { id: d.customer_id, name: d.customer_name } : found ? { id: found.rivhit_id, name: found.name } : null,
        rows: d ? rowsOf(withDiscount(d), kind === "credit" && type === INVOICE) : [], comments: d && kind === "fix" ? d.comments : "", hash: d?.hash ?? null,
      };
      // The invoice changed in Rivhit since he began: what he wrote was about another one.
      const kept = !!was && (was.rows.length > 0 || !!was.who) && was.hash === fresh.hash;
      setOpen({ doc: d, draft: kept ? { ...was, id: sent?.ok && sent.data ? newUuid() : was.id } : fresh, kept, before: null });
    })();
    return () => { live = false; };
  }, [key, type, number, customer, kind, no]);
  const again = useCallback(() => { keepDraft(key, null); setBad(""); setOpen(null); setNo((n) => n + 1); }, [key]);
  if (open?.before) return <Result id={open.before.id} first={open.before} />;
  if (!open) return <><Title>{NAME[kind]}</Title>{bad ? <Problem tone="bad" again={again}>{bad}</Problem> : <p role="status" style={small}>טוען…</p>}<Link href="/admin/documents/" prefetch={false} style={button}>לכל המסמכים</Link></>;
  return <Write key={open.draft.id} kind={kind} from={from} doc={open.doc} first={open.draft} kept={open.kept} store={key} onReset={again} />;
}

function Write({ kind, from, doc, first, kept, store, onReset }: { kind: EditKind; from: [number, number] | null; doc: OpenDoc | null; first: Draft; kept: boolean; store: string; onReset: () => void }) {
  const [d, setD] = useState(first);
  const [step, setStep] = useState<{ s: "write" } | { s: "check"; lines: DocLine[]; total: number } | { s: "sent"; first: Issued | null }>({ s: "write" });
  const [bad, setBad] = useState<{ key: number | null; text: string } | null>(null);
  const nextKey = useRef(Math.max(0, ...first.rows.map((r) => r.key)) + 1);
  const touched = useRef(kept);
  const put = useCallback((f: (d: Draft) => Draft) => { touched.current = true; setBad(null); setD(f); }, []);
  useEffect(() => { if (touched.current && step.s !== "sent") keepDraft(store, d); }, [d, store, step.s]);
  const about = kind === "credit" && from?.[0] === INVOICE ? from[1] : null, partly = d.rows.some((r) => r.most !== null);

  const add = useCallback((p: ProductInfo, _by: "scan" | "tap", n = 1) => {
    put((was) => {
      const same = was.rows.find((r) => r.item_id === p.rivhit_id);
      const more = (q: string) => String(round2((Number(q.replace(",", ".")) || 0) + n));
      if (same) return { ...was, rows: was.rows.map((r) => (r === same ? { ...r, quantity: more(r.quantity) } : r)) };
      return { ...was, rows: [...was.rows, { key: nextKey.current++, item_id: p.rivhit_id, catalog_number: p.sku ?? "", description: p.name, quantity: String(n), price: p.price ? String(round2(p.price)) : "", storage_id: 1, full: null, most: null, minus: false, pid: p.id }] };
    });
  }, [put]);
  const quick = (name: string, minus: boolean) => put((was) => ({ ...was, rows: [...was.rows, { key: nextKey.current++, item_id: 0, catalog_number: "", description: name, quantity: "1", price: "", storage_id: 1, full: null, most: null, minus }] }));
  const change = (key: number, x: Partial<Row>) => put((was) => ({ ...was, rows: was.rows.map((r) => (r.key === key ? { ...r, ...x } : r)) }));

  const goOn = () => {
    if (!d.who) { setBad({ key: null, text: "עוד לא נבחר לקוח." }); return; }
    if (hasEmoji(d.comments) || d.rows.some((r) => hasEmoji(r.description))) { setBad({ key: null, text: "אי אפשר לשים סמיילי במסמך." }); return; }
    const r = readRows(d.rows, kind);
    if (!r.ok) { setBad(r); document.getElementById(`doc-row-${r.key}`)?.scrollIntoView({ block: "center" }); return; }
    setBad(null); setStep({ s: "check", lines: r.lines, total: r.total }); window.scrollTo(0, 0);
  };
  const total = round2(d.rows.reduce((s, r) => s + rowTotal(r), 0));

  if (step.s === "sent") return <Result id={d.id} first={step.first} onBack={() => { setD((x) => ({ ...x, id: newUuid() })); setStep({ s: "write" }); }} />;
  if (step.s === "check") {
    return <Check kind={kind} who={d.who!} lines={step.lines} total={step.total} comments={cleanComments(d.comments)} doc={doc} about={about}
      onBack={() => setStep({ s: "write" })} onSent={(x) => { keepDraft(store, null); touched.current = false; setStep({ s: "sent", first: x }); window.scrollTo(0, 0); }}
      press={(sure) => issue({ id: d.id, kind, customer_id: d.who!.id, lines: step.lines, comments: cleanComments(d.comments), total: step.total, source_number: kind === "fix" ? from![1] : about, base_hash: kind === "fix" ? doc!.hash : null, quote_number: from?.[0] === QUOTE ? from[1] : null, sure })}
      isThere={() => issuedOf(d.id)} />;
  }
  return (
    <>
      <Title>{kind === "fix" ? `תיקון חשבונית ${from![1]}` : about ? `זיכוי על חשבונית ${about}` : NAME[kind]}</Title>
      {kind === "fix" && <p style={{ ...small, marginTop: 0 }}>משנים כאן מה שצריך. בסוף תצא חשבונית חדשה, והישנה תבוטל לבד.</p>}
      {from?.[0] === QUOTE && <p style={{ ...small, marginTop: 0 }}>המוצרים והמחירים נלקחו מהצעת מחיר {from[1]}.</p>}
      {about && <p style={{ ...small, marginTop: 0 }}>כתבו כמה חזר מכל מוצר. מה שנשאר 0 לא ייכנס לזיכוי.</p>}
      {kept && <Problem tone="ok">המשכנו ממה שהתחלתם. <button type="button" onClick={onReset} style={button}>להתחיל מחדש</button></Problem>}

      <section aria-label="לקוח" style={{ ...card, marginBottom: "0.9rem" }}>
        {d.who ? (
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.8rem" }}>
            <span style={{ minWidth: 0, fontFamily: tokens.assistant }}><span style={{ ...small, display: "block" }}>לקוח {d.who.id}</span><strong data-testid="doc-who" style={{ color: tokens.text, fontSize: "1.05rem", overflowWrap: "anywhere" }}>{d.who.name}</strong></span>
            {!doc && <button type="button" onClick={() => put((x) => ({ ...x, who: null }))} style={button}>החלפה</button>}
          </div>
        ) : <CustomerPicker label="לאיזה לקוח?" onPick={(c) => put((x) => ({ ...x, who: { id: c.rivhit_id, name: c.name } }))} />}
      </section>

      {partly && <div style={{ marginBottom: "0.6rem" }}><button type="button" onClick={() => put((x) => ({ ...x, rows: x.rows.map((r) => (r.most === null ? r : { ...r, quantity: String(r.most) })) }))} style={button}>הכול חזר</button></div>}
      <Rows rows={d.rows} bad={bad?.key ?? null} customer={d.who?.id ?? null} onChange={change} onDrop={(key) => put((x) => ({ ...x, rows: x.rows.filter((r) => r.key !== key) }))} />

      <section aria-label="הוספת שורה" style={{ ...card, display: "grid", gap: "0.8rem", margin: "0.9rem 0" }}>
        <Add onPick={add} />
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          {QUICK[kind].map((x) => <button key={x.name} type="button" onClick={() => quick(x.name, x.minus)} style={button}>+ {x.name || "שורה אחרת"}</button>)}
        </div>
      </section>

      <label style={{ ...small, display: "block" }}>הערה על המסמך (לא חובה)
        <textarea id="doc-comments" value={d.comments} onChange={(e) => { const v = e.target.value; put((x) => ({ ...x, comments: v })); }} rows={2} maxLength={400} style={{ ...field, resize: "vertical" }} />
      </label>

      <div style={{ ...card, margin: "0.9rem 0", display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "1rem" }}>
        <span style={small}>סה״כ כולל מע״מ{kind === "credit" ? ", לזכות הלקוח" : ""}</span>
        <strong data-testid="doc-total" style={{ fontFamily: tokens.rubik, fontSize: "1.45rem", color: tokens.text, whiteSpace: "nowrap" }}>{ils(total)}</strong>
      </div>
      {bad && <Problem tone="bad">{bad.text}</Problem>}
      <button type="button" data-testid="doc-next" onClick={goOn} style={{ ...mainButton, width: "100%", minHeight: 54, fontSize: "1.05rem" }}>המשך לבדיקה</button>
      <p style={{ marginTop: "0.9rem" }}><Link href={from && from[0] !== QUOTE ? `/admin/documents/?doc=${from.join("-")}` : "/admin/documents/"} prefetch={false} style={button}>יציאה בלי להוציא</Link></p>
    </>
  );
}

type Last = [kind: string, day: string, quantity: number, price: number];
/** What this customer paid the last time, by products.id. */
function useLastPrices(customer: number | null): Record<string, Last[]> {
  const [got, setGot] = useState<{ customer: number; products: Record<string, Last[]> } | null>(null);
  useEffect(() => {
    if (!customer) return;
    let live = true;
    void Promise.resolve(supabase.rpc("bought_before", { p_customer: customer })).then(({ data }) => { if (live && data?.products) setGot({ customer, products: data.products as Record<string, Last[]> }); }, () => { /* only a help */ });
    return () => { live = false; };
  }, [customer]);
  return got && got.customer === customer ? got.products : NONE;
}
const NONE: Record<string, Last[]> = {};

function Rows({ rows, bad, customer, onChange, onDrop }: { rows: Row[]; bad: number | null; customer: number | null; onChange: (key: number, x: Partial<Row>) => void; onDrop: (key: number) => void }) {
  const pad = usePad(true), last = useLastPrices(customer);
  if (!rows.length) return null;
  const box = { ...field, minHeight: 46, padding: "0.4rem 0.6rem", textAlign: "center" as const, fontWeight: 700 };
  return (
    <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "0.5rem" }}>
      {rows.map((r) => {
        const name = r.description || "שורה", before = r.pid ? last[r.pid]?.[0] : undefined;
        return (
          <li key={r.key} id={`doc-row-${r.key}`} data-pid={r.item_id || undefined} data-testid="doc-row" style={{ ...card, padding: "0.7rem 0.8rem", display: "grid", gap: "0.45rem", borderColor: bad === r.key ? "#B00020" : tokens.border }}>
            <div style={{ display: "flex", gap: "0.6rem", alignItems: "start" }}>
              {r.item_id ? <strong style={{ flex: 1, minWidth: 0, fontFamily: tokens.assistant, color: tokens.text, overflowWrap: "anywhere" }}>{r.description}</strong>
                : <input value={r.description} onChange={(e) => onChange(r.key, { description: e.target.value })} aria-label="מה לכתוב בשורה" placeholder="מה לכתוב בשורה" maxLength={200} style={{ ...field, flex: 1, minHeight: 46 }} />}
              <button type="button" onClick={() => onDrop(r.key)} aria-label={`מחיקת השורה: ${name}`} style={{ ...button, minWidth: 44, padding: "0 0.7rem" }}>✕</button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) minmax(0,1fr) auto", gap: "0.5rem", alignItems: "end" }}>
              <label style={small}>כמות{r.most !== null && ` (מתוך ${qty(r.most)})`}<input {...pad} value={r.quantity} onChange={(e) => onChange(r.key, { quantity: e.target.value })} onFocus={(e) => e.currentTarget.select()} aria-label={`כמות: ${name}`} autoComplete="off" dir="ltr" style={box} /></label>
              <label style={small}>{r.minus ? "סכום להורדה" : "מחיר"}<input {...pad} value={r.price} onChange={(e) => onChange(r.key, { price: e.target.value })} onFocus={(e) => e.currentTarget.select()} aria-label={`מחיר: ${name}`} autoComplete="off" dir="ltr" style={box} /></label>
              <strong style={{ fontFamily: tokens.rubik, color: tokens.text, whiteSpace: "nowrap", minHeight: 46, display: "flex", alignItems: "center" }}>{ils(rowTotal(r))}</strong>
            </div>
            {before && String(round2(before[3])) !== r.price && r.most === null && (
              <button type="button" onClick={() => onChange(r.key, { price: String(round2(before[3])) })} style={{ ...small, color: tokens.accent, background: "none", border: "none", padding: "0.3rem 0", minHeight: 36, textAlign: "start", cursor: "pointer" }}>
                {before[0] === "invoice" ? "קנה" : "הזמין"} ב־{ils(before[3])} ({bookDay(before[1])}). לשים את המחיר הזה
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Add({ onPick }: { onPick: (p: ProductInfo, by: "scan" | "tap", n?: number) => void }) {
  const [said, setSaid] = useState<Said | null>(null);
  const [several, setSeveral] = useState<{ code: string; rows: ProductInfo[]; n: number } | null>(null);
  const pick = (p: ProductInfo, by: "scan" | "tap", n = 1) => { setSaid({ tone: "ok", text: `נוסף: ${p.name}` }); onPick(p, by, n); };
  const scan = useProductScan({ known: NOTHING, onPick: pick, say: setSaid, onSeveral: (code, rows) => setSeveral((was) => ({ code, rows, n: was?.code === code ? was.n + 1 : 1 })), onLook: () => undefined });
  return (
    <>
      <h2 style={{ ...h2, margin: 0 }}>הוספת מוצר</h2>
      <ProductPicker scan={scan} missed={() => setSaid({ tone: "bad", text: "הסריקה לא נקלטה. סרקו שוב." })} several={several} onClearSeveral={() => setSeveral(null)} onPick={pick} />
      {said && <p role="status" style={{ ...small, margin: 0, color: said.tone === "ok" ? "#14603C" : "#B00020" }}>{said.text}</p>}
    </>
  );
}
const NOTHING = {};

/** The last look before it goes out. */
function Check({ kind, who, lines, total, comments, doc, about, press, isThere, onBack, onSent }: {
  kind: EditKind; who: Who; lines: DocLine[]; total: number; comments: string; doc: OpenDoc | null; about: number | null;
  press: (sure: boolean) => ReturnType<typeof issue>; isThere: () => ReturnType<typeof issuedOf>; onBack: () => void; onSent: (x: Issued | null) => void;
}) {
  // The first tap of a double one brought him here. The second must not issue it.
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState<Fault | null>(null);
  useEffect(() => { const t = setTimeout(() => setReady(true), 700); return () => clearTimeout(t); }, []);
  const go = async (sure: boolean) => {
    if (busy || !ready) return;
    setBusy(true); setBad(null);
    const r = await press(sure);
    if (r.ok) { onSent(r.data); return; }
    if (r.fault.code === "NETWORK") { const x = await isThere(); if (x.ok && x.data) { onSent(x.data); return; } }
    setBusy(false); setBad(r.fault);
  };
  const like = bad?.code === "DOCUMENT_SIMILAR", vat = round2(total - total / (1 + VAT_RATE));
  const what = kind === "credit" ? "זיכוי" : "חשבונית";
  return (
    <>
      <Title>בדיקה לפני שיוצא</Title>
      <div style={{ ...card, marginBottom: "0.9rem" }}>
        <div style={small}>{kind === "fix" ? `חשבונית חדשה במקום ${doc!.number}` : kind === "credit" ? (about ? `זיכוי על חשבונית ${about}` : "זיכוי") : "חשבונית מס"}</div>
        <strong style={{ display: "block", fontFamily: tokens.assistant, fontSize: "1.1rem", color: tokens.text, overflowWrap: "anywhere" }}>{who.name}</strong>
        <div data-testid="doc-check-total" style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.7rem", color: kind === "credit" ? "#1A7A4D" : tokens.text }}>{ils(total)}</div>
        <div style={small}>מזה מע״מ {ils(vat)}</div>
        {kind === "fix" && <div style={{ ...small, marginTop: "0.4rem" }}>בישנה היה {ils(doc!.total)}. היא תבוטל בזיכוי מלא, אחרי שהחדשה יוצאת.</div>}
      </div>
      <ul style={{ ...card, listStyle: "none", margin: "0 0 0.9rem", padding: "0 1rem" }}>
        {lines.map((l, i) => (
          <li key={i} style={{ ...small, display: "flex", justifyContent: "space-between", gap: "0.8rem", padding: "0.55rem 0", borderTop: i ? `1px solid ${tokens.border}` : undefined }}>
            <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{l.description}<span style={{ display: "block" }}>{qty(l.quantity)} × {ils(l.price_nis)}</span></span>
            <strong style={{ color: tokens.text, whiteSpace: "nowrap" }}>{ils(round2(l.quantity * l.price_nis))}</strong>
          </li>
        ))}
      </ul>
      {comments && <p style={{ ...small, whiteSpace: "pre-line" }}>הערה: {comments}</p>}
      <p style={small}>{kind === "credit" ? "זיכוי שיצא אי אפשר למחוק." : "חשבונית שיצאה אי אפשר למחוק. אם יש טעות, מתקנים אותה מכאן."}{lines.some((l) => l.item_id > 0) && (kind === "credit" ? " המוצרים חוזרים למלאי." : " המוצרים יורדים מהמלאי.")}</p>
      {bad && !like && <Problem tone="bad">{bad.text}</Problem>}
      {like && <Problem tone="warn">{bad.text}{bad.like ? `: ${TYPE_NAME[kind === "credit" ? CREDIT : INVOICE]} ${bad.like}` : ""}. להוציא עוד {kind === "credit" ? "אחד" : "אחת"}?</Problem>}
      <div style={{ display: "grid", gap: "0.6rem" }}>
        <button type="button" data-testid="doc-issue" disabled={busy || !ready} onClick={() => void go(like)} style={{ ...mainButton, minHeight: 56, fontSize: "1.08rem", opacity: busy ? 0.6 : 1 }}>
          {busy ? "מוציא…" : like ? `כן, להוציא עוד ${what}` : kind === "fix" ? "להוציא את החשבונית המתוקנת" : `להוציא ${what} על ${ils(total)}`}
        </button>
        <button type="button" disabled={busy} onClick={onBack} style={button}>חזרה לעריכה</button>
      </div>
      {busy && <p role="status" style={small}>זה לוקח כמה שניות. אפשר לחכות כאן.</p>}
    </>
  );
}
