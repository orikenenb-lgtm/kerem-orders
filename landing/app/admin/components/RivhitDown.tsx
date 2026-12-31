"use client";

// "Rivhit does not answer": said once at the top of the management screen, so that nobody types an order twice or
// thinks that the site is broken. rivhit_state() reads it from the stock sync, which asks Rivhit every 15 minutes.

import { useEffect, useState } from "react";
import { supabase } from "../../../lib/supabaseClient";
import { num, tokens } from "../../../lib/ui";

type State = { down: boolean; down_since: string | null; waiting: number; /** Everything: orders, quotes, invoices, changes of items. */ things?: number };
const when = (iso: string | null) => {
  const d = new Date(iso ?? "");
  if (Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? ` משעה ${time}` : ` מאז ${d.toLocaleDateString("he-IL", { day: "numeric", month: "numeric" })} בשעה ${time}`;
};

export default function RivhitDown() {
  const [s, setS] = useState<State | null>(null);
  useEffect(() => {
    let live = true;
    const ask = () => {
      if (document.visibilityState !== "visible") return;
      void Promise.resolve(supabase.rpc("rivhit_state")).then(({ data }) => { const d = data as State | null; if (live && d && typeof d.down === "boolean") setS(d); }, () => undefined);
    };
    const first = setTimeout(ask, 0), t = setInterval(ask, 60_000);
    window.addEventListener("focus", ask);
    return () => { live = false; clearTimeout(first); clearInterval(t); window.removeEventListener("focus", ask); };
  }, []);
  if (!s?.down) return null;
  const all = s.things ?? s.waiting, orders = all === s.waiting;
  return (
    <div role="status" data-testid="rivhit-down" style={{ fontFamily: tokens.assistant, lineHeight: 1.5, padding: "0.7rem 0.9rem", marginBottom: "1.2rem", borderRadius: 12, border: "1px solid #F0D9A8", background: "#FFF9EC", color: "#7A4200" }}>
      <strong>רווחית לא עונה{when(s.down_since)}.</strong> האתר ממשיך לעבוד עם הנתונים האחרונים.
      {all > 0 ? ` ${all === 1 ? (orders ? "הזמנה אחת שמורה ותיכנס" : "דבר אחד שמור וייכנס") : `${num(all)} ${orders ? "הזמנות שמורות" : "דברים שמורים"} וייכנסו`} לשם לבד. אין צורך להקליד שוב.` : " הזמנות, הצעות מחיר, חשבוניות ושינויי מוצרים נשמרים, ונכנסים לשם לבד כשהיא חוזרת."}
    </div>
  );
}
