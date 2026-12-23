"use client";

// Find a customer by name, city, phone or number.

import { useEffect, useState } from "react";
import { tokens } from "../../../../lib/ui";
import { formatQty, quoteErrorText, type QuoteCustomer, type QuoteError } from "../../../../lib/quotes";
import { searchCustomers } from "./api";
import { ErrorBox, Pill } from "./StatusBits";
import { choiceBtn, field, labelStyle, muted, row, stack } from "./styles";

export default function CustomerPicker({ onPick, label = "לקוח", exclude = [] }: { onPick: (c: QuoteCustomer) => void; label?: string; exclude?: readonly number[] }) {
  const [q, setQ] = useState("");
  const [answer, setAnswer] = useState<{ q: string; rows: QuoteCustomer[]; err: QuoteError | null } | null>(null);
  const [tryNo, setTryNo] = useState(0);
  const term = q.trim();

  useEffect(() => {
    if (!term) return;
    let live = true;
    const t = setTimeout(() => {
      void searchCustomers(term).then((r) => { if (live) setAnswer(r.ok ? { q: term, rows: r.data, err: null } : { q: term, rows: [], err: r.err }); });
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [term, tryNo]);

  const now = term && answer?.q === term ? answer : null;
  const rows = now?.rows.filter((c) => !exclude.includes(c.rivhit_id)) ?? [];
  return (
    <div style={stack("0.5rem")}>
      <label style={labelStyle}>{label}
        <input data-testid="q-customer-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" enterKeyHint="search" placeholder="שם, עיר, טלפון או מספר לקוח" style={field} />
      </label>
      {term && !now && <p role="status" style={muted}>מחפש…</p>}
      {now?.err && <ErrorBox text={quoteErrorText(now.err)} onRetry={() => { setAnswer(null); setTryNo((n) => n + 1); }} />}
      {now && !now.err && !rows.length && <p role="status" style={muted}>לא נמצא לקוח פעיל.</p>}
      {rows.length > 0 && (
        <ul style={{ ...stack("0.4rem"), margin: 0, padding: 0 }}>
          {rows.map((c) => (
            <li key={c.rivhit_id} style={{ listStyle: "none" }}>
              <button type="button" data-testid={`q-customer-${c.rivhit_id}`} onClick={() => { setQ(""); onPick(c); }} style={{ ...choiceBtn(false), width: "100%", minHeight: 58, textAlign: "start", padding: "0.5rem 0.8rem" }}>
                <span style={{ color: tokens.text, overflowWrap: "anywhere" }}>{c.name}</span>
                <span style={{ ...muted, display: "block", fontWeight: 400 }}>{[c.city, `לקוח ${c.rivhit_id}`].filter(Boolean).join(" · ")}{c.phone && <> · <bdi dir="ltr">{c.phone}</bdi></>}</span>
                <CustomerTermsPills c={c} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function CustomerTermsPills({ c }: { c: Pick<QuoteCustomer, "discount_percent" | "price_list_id"> }) {
  const d = Number(c.discount_percent ?? 0);
  if (!(d > 0) && !c.price_list_id) return null;
  return <span style={{ ...row, gap: "0.35rem", marginTop: "0.25rem" }}>{d > 0 && <Pill tone="info">הנחה {formatQty(d)}%</Pill>}{!!c.price_list_id && <Pill tone="info">מחירון משלו</Pill>}</span>;
}
