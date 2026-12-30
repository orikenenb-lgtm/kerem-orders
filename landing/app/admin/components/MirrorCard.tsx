"use client";

// What of Rivhit stands in our own database, and from when: on a day without Rivhit the site works on with this
// (supabase/2026-12-mirror.sql). An answer that did not come shows nothing: "everything is saved" is only said when it is so.

import { useEffect, useState } from "react";
import { whenHe } from "../../../lib/finished";
import { supabase } from "../../../lib/supabaseClient";
import { num, tokens } from "../../../lib/ui";

type Part = { key: string; at: string | null; have: number; all: number | null };
type Mirror = { parts: Part[]; waiting: number };
const NAMES: Record<string, string> = { products: "מוצרים, מחירים ומלאי", customers: "לקוחות", quotes: "הצעות מחיר עם השורות", invoices: "חשבוניות עם השורות", debts: "חובות", receipts: "קבלות" };
/** Copied every 15 minutes or every hour. Older than this, something does not work. */
const OLD_MS = 3 * 3_600_000;

export default function MirrorCard() {
  const [m, setM] = useState<Mirror | null>(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
    let live = true;
    const ask = () => {
      if (document.visibilityState !== "visible") return;
      void Promise.resolve(supabase.rpc("mirror_state")).then(({ data }) => { const d = data as Mirror | null; if (live && Array.isArray(d?.parts)) { setM(d); setNow(Date.now()); } }, () => undefined);
    };
    const first = setTimeout(ask, 0), t = setInterval(ask, 60_000);
    return () => { live = false; clearTimeout(first); clearInterval(t); };
  }, []);
  if (!m) return null;
  const parts = m.parts.filter((p) => NAMES[p.key]);
  const old = (p: Part) => !p.at || now - Date.parse(p.at) > OLD_MS, partly = (p: Part) => p.all !== null && p.have < p.all;
  const late = parts.some(old), still = parts.some(partly);
  return (
    <section aria-label="עותק של רווחית" style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem", fontFamily: tokens.assistant }}>
      <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>העותק שלנו של רווחית</div>
      <p style={{ margin: "0.1rem 0 0.5rem", fontSize: "0.9rem", lineHeight: 1.5, color: late ? "#7A4200" : still ? tokens.body : "#1A7A4D" }}>
        {late ? "חלק מהעותק לא התעדכן בשעות האחרונות. האתר עובד עם מה שנשמר, וההעתקה ממשיכה לבד." : still ? "ההעתקה הראשונה של הפרטים הישנים עוד רצה לבד. כל השאר כבר שמור אצלנו." : "הכול שמור אצלנו ומתעדכן לבד. גם אם רווחית נופלת, ממשיכים לעבוד."}
      </p>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {parts.map((p) => (
          <li key={p.key} data-testid={`mirror-${p.key}`} style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: "0 0.8rem", padding: "0.35rem 0", borderTop: `1px solid ${tokens.border}`, fontSize: "0.92rem", color: tokens.body }}>
            <span><span aria-hidden="true">{old(p) ? "⚠️" : partly(p) ? "⏳" : "✅"}</span> <strong style={{ color: tokens.text }}>{NAMES[p.key]}</strong> · {partly(p) ? `${num(p.have)} מתוך ${num(p.all!)}` : num(p.have)}</span>
            <span>{p.at ? whenHe(p.at) : "עוד לא נקרא"}</span>
          </li>
        ))}
      </ul>
      {m.waiting > 0 && <p style={{ margin: "0.5rem 0 0", fontSize: "0.92rem", color: tokens.text }}>{m.waiting === 1 ? "הזמנה אחת שמורה ותיכנס" : `${num(m.waiting)} הזמנות שמורות וייכנסו`} לרווחית לבד.</p>}
    </section>
  );
}
