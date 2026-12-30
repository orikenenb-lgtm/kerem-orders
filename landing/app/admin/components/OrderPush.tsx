"use client";

// An order that is not in Rivhit yet: where it stands, for which customer it is, and what a manager can do about it.

import { useState } from "react";
import { CustomerSearch } from "../../catalog/OrderForBox";
import type { CustomerCard } from "../../../lib/orderFor";
import { supabase } from "../../../lib/supabaseClient";
import { tokens } from "../../../lib/ui";
import { inHebrew } from "./people";

export type PushFields = { rivhit_doc_id: number | null; rivhit_error: string | null; rivhit_customer_id?: number | null; customer_name?: string | null; push_state?: string | null; push_note?: string | null };
type Row = PushFields & { id: string; status: string };

const line: React.CSSProperties = { fontFamily: tokens.assistant, fontSize: "0.88rem", lineHeight: 1.45, margin: 0 };
const btn: React.CSSProperties = { fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.9rem", minHeight: 44, padding: "0 1.1rem", borderRadius: 999, border: `1px solid ${tokens.border}`, background: "#fff", color: tokens.text, cursor: "pointer" };

/** The state in words, and whether it needs somebody. */
export function pushWords(o: PushFields): { text: string; tone: "wait" | "bad" } {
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
};

export default function OrderPush({ o, twin, pushing, onPush, onCustomer }: { o: Row; /** The order that looks like this one, in words (lib/twinOrder.ts). */ twin?: string; pushing: boolean; onPush: (id: string) => void; onCustomer: (id: string, c: CustomerCard) => void }) {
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
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
        <button type="button" onClick={send} disabled={pushing || busy} style={{ ...btn, opacity: pushing ? 0.6 : 1 }}>{pushing ? "בודק ושולח…" : o.push_state || !o.rivhit_error ? "שליחה עכשיו" : "בדיקה ושליחה"}</button>
        <button type="button" onClick={() => setOpen((x) => !x)} aria-expanded={open} disabled={pushing} style={btn}>{open ? "סגירה" : o.rivhit_customer_id ? "החלפת לקוח" : "בחירת לקוח"}</button>
      </div>
      {!o.rivhit_customer_id && <p style={line}>לא נבחר לקוח, ולכן היא תירשם על הלקוח שמקושר לחשבון ששלח אותה.</p>}
      {open && <div style={{ color: tokens.text }}><CustomerSearch onPick={(c) => void pick(c)} busy={busy} /><p style={{ ...line, color: tokens.dim, marginTop: "0.4rem" }}>המחירים נשארים כמו שהוזמנו.</p></div>}
      {err && <p role="alert" style={line}>{err}</p>}
    </div>
  );
}
