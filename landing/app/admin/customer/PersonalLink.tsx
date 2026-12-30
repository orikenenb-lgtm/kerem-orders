"use client";

// "קישור אישי להזמנה" on the card of a customer: one press makes a link, the second sends it by WhatsApp or copies it. And the way to
// end all of them. What a link is: lib/customerLink.ts.

import { useCallback, useState } from "react";
import { RED, button, card, mainButton, small } from "../components/collectParts";
import { mobileOf, whatsapp } from "../../../lib/collect";
import { linkOf, linkText } from "../../../lib/customerLink";
import { supabase } from "../../../lib/supabaseClient";
import { tokens } from "../../../lib/ui";

const WHY: Record<string, string> = {
  LINK_NO_CUSTOMER: "הכרטיס כבר לא פעיל ברווחית, ולכן אין לו קישור.",
  LINK_TOO_MANY: "יש ללקוח הזה יותר מדי קישורים. בטלו את כולם, ואז צרו אחד חדש.",
};

export default function PersonalLink({ id, name, phone }: { id: number; name: string; phone: string | null }) {
  const [link, setLink] = useState("");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);
  const [byHand, setByHand] = useState(false);
  const mobile = mobileOf(phone), text = link && linkText(name, link);

  /** The button that he pressed is gone, and this is the next step. */
  const first = useCallback((el: HTMLAnchorElement | null) => { el?.focus({ preventScroll: true }); }, []);

  async function make() {
    setBusy(true); setSaid(null); setLink(""); setByHand(false); setOpen(true);
    const { data, error } = await supabase.rpc("customer_link_new", { p_customer: id });
    setBusy(false);
    if (error || typeof data !== "string") setSaid({ text: WHY[error?.message ?? ""] ?? "הקישור לא נוצר. בדקו את החיבור ונסו שוב.", bad: true });
    else setLink(linkOf(data));
  }
  async function copy() {
    try { await navigator.clipboard.writeText(link); setSaid({ text: "הקישור הועתק." }); } catch { setByHand(true); setSaid({ text: "סמנו את הקישור והעתיקו אותו." }); }
  }
  async function cancel() {
    if (!window.confirm(`לבטל את כל הקישורים של ${name}? מי שנכנס עם קישור ינותק, ויצטרך קישור חדש.`)) return;
    setBusy(true); setSaid(null);
    const { data, error } = await supabase.rpc("customer_link_cancel", { p_customer: id });
    setBusy(false);
    if (error) { setSaid({ text: "הקישורים לא בוטלו. בדקו את החיבור ונסו שוב.", bad: true }); return; }
    setLink(""); setByHand(false);
    setSaid({ text: `כל הקישורים של ${name} בוטלו.${data === "password" ? " פרטי הכניסה שלו שונו בזמן שהקישור היה פעיל, ולכן גם הסיסמה בוטלה. הוא צריך לבחור סיסמה חדשה." : ""}` });
  }

  return (
    <>
      {!link && <button type="button" onClick={() => void make()} disabled={busy} style={{ ...button, opacity: busy ? 0.6 : 1 }}>{busy ? "רגע…" : "🔗 קישור אישי להזמנה"}</button>}
      {open && (
        <section aria-label="קישור אישי להזמנה" style={{ ...card, flexBasis: "100%", minWidth: 0, display: "grid", gap: "0.6rem" }}>
          {link && (
            <>
              <p style={{ ...small, margin: 0 }}>הקישור מוכן. מי שפותח אותו מזמין בשם <strong style={{ color: tokens.text }}>{name}</strong>, במחירים שלו, וההזמנה מחכה לאישור שלכם.</p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
                <a href={mobile ? whatsapp(mobile, text) : `https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer" ref={first} style={mainButton}>💬 שליחה בוואטסאפ</a>
                <button type="button" onClick={() => void copy()} style={button}>העתקה</button>
              </div>
              {byHand && <input readOnly value={link} dir="ltr" aria-label="הקישור" onFocus={(e) => e.target.select()} style={{ width: "100%", minHeight: 44, fontSize: "1rem", padding: "0 0.7rem", border: `1px solid ${tokens.dim}`, borderRadius: 10, color: tokens.text, background: "#fff" }} />}
            </>
          )}
          {said && <p role={said.bad ? "alert" : "status"} style={{ ...small, margin: 0, color: said.bad ? RED : tokens.text }}>{said.text}</p>}
          <button type="button" onClick={() => void cancel()} disabled={busy} style={{ ...button, justifySelf: "start", color: RED }}>ביטול כל הקישורים</button>
        </section>
      )}
    </>
  );
}
