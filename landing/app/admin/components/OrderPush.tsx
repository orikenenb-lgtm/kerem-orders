"use client";

// An order that is not in Rivhit yet: where it stands, for which customer it is, and what a manager can do about it.

import { useState } from "react";
import { CustomerSearch, NewCustomerForm } from "../../catalog/OrderForBox";
import type { CustomerCard, NewCustomer } from "../../../lib/orderFor";
import { supabase } from "../../../lib/supabaseClient";
import { tokens } from "../../../lib/ui";
import { inHebrew } from "./people";

export type PushFields = { rivhit_doc_id: number | null; rivhit_error: string | null; rivhit_customer_id?: number | null; /** He gets a card on the way to Rivhit. */ new_customer?: NewCustomer | null; customer_name?: string | null; push_state?: string | null; push_note?: string | null; /** Of a customer who ordered by himself: waiting, approved, declined. Before it is approved nothing sends it. */ approval?: string | null };
/** Whom a manager put on the order: a card, or somebody who has none yet. */
export type Chosen = { rivhit_id: number | null; name: string; added?: NewCustomer };
type Row = PushFields & { id: string; status: string };

/** He ordered by himself, and nobody answered yet. */
export const isWaiting = (o: Pick<Row, "approval" | "status">): boolean => o.approval === "waiting" && o.status !== "cancelled";

const line: React.CSSProperties = { fontFamily: tokens.assistant, fontSize: "0.88rem", lineHeight: 1.45, margin: 0 };
const btn: React.CSSProperties = { fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.9rem", minHeight: 44, padding: "0 1.1rem", borderRadius: 999, border: `1px solid ${tokens.border}`, background: "#fff", color: tokens.text, cursor: "pointer" };

/** An order that a customer made himself: a manager looks at it, and presses one of two buttons. When his account has no card (the
 *  database gives the name only from a card), the manager says first for whom it is: what the customer wrote may be somebody else. */
export function OrderAnswer({ o, twin, busy: answering, onAnswer, onCustomer }: { o: Row; twin?: string; busy: boolean; onAnswer: (id: string, yes: boolean) => void; onCustomer: (id: string, c: Chosen) => void }) {
  const [open, setOpen] = useState<"" | "find" | "new">("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const busy = answering || saving;
  const name = o.customer_name || "הלקוח";
  /** Chosen here, and not from his account: a slip of the finger can be put right. */
  const chosen = !!o.customer_name && (!!o.rivhit_customer_id || !!o.new_customer);
  const save = async (c: Chosen) => {
    setSaving(true);
    setErr("");
    const { error } = await (c.added ? supabase.rpc("order_set_new_customer", { p_order: o.id, p_new: c.added }) : supabase.rpc("order_set_customer", { p_order: o.id, p_customer: c.rivhit_id }));
    setSaving(false);
    if (error?.message === "ORDER_CARD_EXISTS") {
      setErr(`יש כבר לקוח עם הפרטים האלה: ${error.details}. אם זה הוא, בחרו אותו בחיפוש. אם לא, בדקו את הטלפון ואת מספר העוסק.`);
      return;
    }
    if (error) { setErr(WHY[error.message] ?? "הלקוח לא נשמר. נסו שוב."); return; }
    setOpen("");
    onCustomer(o.id, c);
  };
  const choice = (which: "find" | "new", label: string) => (
    <button type="button" aria-expanded={open === which} onClick={() => { setErr(""); setOpen(open === which ? "" : which); }} disabled={busy} style={{ ...btn, minHeight: 52 }}>{open === which ? "סגירה" : label}</button>
  );
  const no = () => { if (window.confirm(`לא לאשר את ההזמנה של ${name}? הוא יראה שהיא לא אושרה, ואי אפשר לחזור מזה.`)) onAnswer(o.id, false); };
  const yes = () => { if (!twin || window.confirm(`יש כבר הזמנה דומה מאוד: ${twin}. לאשר גם את זאת?`)) onAnswer(o.id, true); };
  return (
    <section aria-label={`אישור ההזמנה של ${name}`} data-testid={`answer-${o.id.slice(0, 8)}`} style={{ display: "grid", gap: "0.6rem", padding: "0.8rem", marginBottom: "0.8rem", borderRadius: 12, background: "#FFF9EC", color: "#7A4200" }}>
      <p style={line}><strong>הלקוח הזמין בעצמו, וההזמנה מחכה לאישור שלכם.</strong></p>
      {!o.customer_name && <p role="note" style={{ ...line, color: "#A10F33" }}>החשבון הזה לא מקושר לכרטיס ברווחית, והשם הוא מה שהלקוח כתב. בחרו לאיזה לקוח ההזמנה, ואז אפשר לאשר. כדי לא לבחור בכל פעם, קשרו את החשבון בלשונית ״לקוחות״.</p>}
      {twin && <p role="note" style={{ ...line, color: "#A10F33" }}>⚠ יש הזמנה דומה מאוד: {twin}.</p>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.6rem" }}>
        {o.customer_name
          ? <button type="button" onClick={yes} disabled={busy} style={{ ...btn, minHeight: 52, padding: "0 2rem", fontSize: "1rem", color: "#fff", background: "#1A7A4D", borderColor: "transparent", opacity: busy ? 0.6 : 1 }}>{busy ? "רגע…" : "✓ אישור"}</button>
          : <>{choice("find", "בחירת לקוח")}{choice("new", "לקוח חדש")}</>}
        <button type="button" onClick={no} disabled={busy} style={{ ...btn, minHeight: 52 }}>לא לאשר</button>
        {chosen && choice("find", "החלפת לקוח")}
      </div>
      {err && <p role="alert" style={{ ...line, color: "#A10F33" }}>{err}</p>}
      {open && <div style={{ color: tokens.text }}>
        {open === "find" ? <CustomerSearch onPick={(c) => void save(c)} busy={busy} /> : <NewCustomerForm onDone={(added) => void save({ rivhit_id: null, name: added.name, added })} />}
        <p style={{ ...line, color: tokens.dim, marginTop: "0.4rem" }}>המחירים נשארים כמו שהוזמנו.</p>
      </div>}
    </section>
  );
}

/** The state in words, and whether it needs somebody. */
export function pushWords(o: PushFields): { text: string; tone: "wait" | "bad" } {
  if (o.approval === "declined") return { text: "לא אושרה, ולכן לא תיכנס לרווחית.", tone: "wait" };
  if (o.push_state === "waiting") return { text: "⏳ שמורה, ותיכנס לרווחית לבד.", tone: "wait" };
  if (o.push_state === "unsure") return { text: "⏳ רווחית לא אישרה. האתר בודק אם ההזמנה נקלטה שם, ושולח שוב רק אם לא. אין צורך להקליד אותה שוב.", tone: "wait" };
  if (o.push_state === "refused" || o.push_state === "stuck") return { text: `⚠ ${inHebrew(o.rivhit_error, "רווחית לא קיבלה את ההזמנה.")}`, tone: "bad" };
  // From before the queue.
  return { text: o.rivhit_error ? "⚠ אין אישור מרווחית. לחצו ״בדיקה ושליחה״: האתר מחפש אותה קודם שם, ושולח רק אם היא חסרה." : "לא נשלחה לרווחית.", tone: o.rivhit_error ? "bad" : "wait" };
}

const WHY: Record<string, string> = {
  ORDER_IN_RIVHIT: "ההזמנה כבר ברווחית, ולכן הלקוח משתנה רק שם.",
  ORDER_SENDING: "ההזמנה נשלחת עכשיו. נסו שוב בעוד כמה דקות.",
  ORDER_NO_CUSTOMER: "הכרטיס של הלקוח הזה לא פעיל.",
  ORDER_ANSWERED: "כבר ענו על ההזמנה הזאת. רעננו את הרשימה.",
};

export default function OrderPush({ o, twin, pushing, onPush, onCustomer }: { o: Row; /** The order that looks like this one, in words (lib/twinOrder.ts). */ twin?: string; pushing: boolean; onPush: (id: string) => void; onCustomer: (id: string, c: Chosen) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const { text, tone } = pushWords(o);
  const pick = async (c: CustomerCard) => {
    setBusy(true);
    setErr("");
    const { error } = await supabase.rpc("order_set_customer", { p_order: o.id, p_customer: c.rivhit_id });
    setBusy(false);
    if (error) { setErr(WHY[error.message] ?? "הלקוח לא נשמר. נסו שוב."); return; }
    setOpen(false);
    onCustomer(o.id, c);
  };
  // A document for an order that was cancelled is never made by one slip of the finger.
  const send = () => {
    if (o.status === "cancelled" && !window.confirm("ההזמנה הזאת בוטלה. לשלוח אותה לרווחית בכל זאת?")) return;
    if (twin && !window.confirm(`יש כבר הזמנה דומה מאוד: ${twin}. אם זו אותה הזמנה, היא תירשם ברווחית פעמיים. לשלוח גם את זאת?`)) return;
    onPush(o.id);
  };
  return (
    <div data-testid={`push-${o.id.slice(0, 8)}`} style={{ display: "grid", gap: "0.5rem", padding: "0.7rem 0.8rem", marginBottom: "0.8rem", borderRadius: 12, background: tone === "bad" ? "#FFF1F4" : "#FFF9EC", color: tone === "bad" ? "#A10F33" : "#7A4200" }}>
      <p style={line}>{text}</p>
      {twin && <p role="note" style={{ ...line, color: "#A10F33" }}><strong>⚠ אולי ההזמנה הזאת הוקלדה פעמיים.</strong> יש הזמנה דומה מאוד: {twin}. אם זו אותה הזמנה, אל תשלחו את זאת, ושנו את המצב שלה ל״בוטלה״.</p>}
      {o.approval !== "declined" && <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
        <button type="button" onClick={send} disabled={pushing || busy} style={{ ...btn, opacity: pushing ? 0.6 : 1 }}>{pushing ? "בודק ושולח…" : o.push_state || !o.rivhit_error ? "שליחה עכשיו" : "בדיקה ושליחה"}</button>
        <button type="button" onClick={() => setOpen((x) => !x)} aria-expanded={open} disabled={pushing} style={btn}>{open ? "סגירה" : o.rivhit_customer_id ? "החלפת לקוח" : "בחירת לקוח"}</button>
      </div>}
      {!o.rivhit_customer_id && !o.approval && <p style={line}>לא נבחר לקוח, ולכן היא תירשם על הלקוח שמקושר לחשבון ששלח אותה.</p>}
      {open && <div style={{ color: tokens.text }}><CustomerSearch onPick={(c) => void pick(c)} busy={busy} /><p style={{ ...line, color: tokens.dim, marginTop: "0.4rem" }}>המחירים נשארים כמו שהוזמנו.</p></div>}
      {err && <p role="alert" style={line}>{err}</p>}
    </div>
  );
}
