"use client";

// Manager screen: sales by month, the best customers and the best products, by Rivhit's invoices (lib/collect.ts).
// Income and expenses are Rivhit's yearly report as it stands there: which sign means income is not documented, so
// nothing is worked out from it.

import { useState } from "react";
import Link from "next/link";
import ProductImage from "../../components/ProductImage";
import { AsOf, MoneyPage, Title, Waiting, button, card, h2, mainButton, small, useAsk } from "../components/collectParts";
import { PERIODS, monthName, periodDays, qty, todayIL, type Period, type Reports } from "../../../lib/collect";
import { countHe, ils, tokens } from "../../../lib/ui";
import { whenHe } from "../../../lib/finished";

export default function ReportsPage() {
  return <MoneyPage title="דוחות"><Title>דוחות</Title><Screen /></MoneyPage>;
}

function Screen() {
  const [period, setPeriod] = useState<Period>("12");
  const [today] = useState(() => todayIL());
  const a = useAsk<Reports>("collect_reports", periodDays(period, today));
  const d = a.data, read = d?.months.filter((m) => m.amount !== null) ?? [], unread = (d?.months.length ?? 0) - read.length;
  return (
    <>
      <div role="group" aria-label="תקופה" style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "0.5rem", marginBottom: "0.9rem" }}>
        {PERIODS.map(([p, name]) => <button key={p} type="button" aria-pressed={period === p} onClick={() => setPeriod(p)} style={period === p ? mainButton : button}>{name}</button>)}
      </div>
      <Waiting a={a} again={a.again} />
      {d && <AsOf s={d.state} part="docs" again={a.again} />}
      {d && d.total !== null && (
        <>
          <div style={card}>
            <div style={small}>מכירות, כולל מע״מ ואחרי זיכויים</div>
            <div data-testid="sales" style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.9rem", lineHeight: 1.25, color: tokens.text }}>{ils(d.total)}</div>
            {unread > 0 && <div style={small}>בלי {countHe(unread, "חודש אחד שעוד לא נקרא", "חודשים שעוד לא נקראו")}.</div>}
          </div>
          <h2 style={h2}>מכירות לפי חודש</h2>
          <Bars rows={[...d.months].reverse().map((m) => ({ key: m.month, name: monthName(m.month), amount: m.amount, more: m.docs === null ? "עוד לא נקרא" : countHe(m.docs, "חשבונית אחת", "חשבוניות") }))} />
          <h2 style={h2}>הלקוחות הגדולים</h2>
          <Bars rows={d.customers.map((c) => ({ key: String(c.id), name: c.name || `לקוח ${c.id}`, amount: c.amount, more: countHe(c.docs, "חשבונית אחת", "חשבוניות"), href: `/admin/customer/?id=${c.id}` }))} />
          <h2 style={h2}>המוצרים הנמכרים</h2>
          {d.missing_lines > 0 && <p style={{ ...small, margin: "0 0 0.5rem" }}>בלי {countHe(d.missing_lines, "חשבונית אחת שהפירוט שלה", "חשבוניות שהפירוט שלהן")} עוד לא נקרא.</p>}
          <Bars rows={d.products.map((p) => ({ key: String(p.item), name: p.name, amount: p.amount, more: `${qty(p.units)} יח׳ · ${countHe(p.customers, "לקוח אחד", "לקוחות")}`, picture: [p.picture_link, p.rotation_override] }))} />
        </>
      )}
      {d?.pnl?.map((y) => (
        <section key={y.year} aria-label={`הכנסות והוצאות ${y.year}`}>
          <h2 style={h2}>הכנסות והוצאות {y.year}</h2>
          <p style={{ ...small, margin: "0 0 0.5rem" }}>דוח רווח והפסד כמו שהוא רשום ברווחית, נכון ל: {whenHe(d.state.parts.pnl.ok_at)}. הוצאה שלא נרשמה שם לא מופיעה.</p>
          <ul style={{ ...card, listStyle: "none", margin: 0, padding: "0 1rem" }}>
            {y.groups.map((g, i) => <li key={g.code} style={{ ...small, display: "flex", justifyContent: "space-between", gap: "0.8rem", padding: "0.7rem 0", borderTop: i ? `1px solid ${tokens.border}` : undefined }}><span>{g.name || `קבוצה ${g.code}`}</span><strong style={{ color: tokens.text, whiteSpace: "nowrap" }}>{ils(g.balance)}</strong></li>)}
          </ul>
        </section>
      ))}
    </>
  );
}

type Bar = { key: string; name: string; amount: number | null; more: string; href?: string; picture?: [string | null, number | null] };
/** A list whose every row has its number; the bar under it only shows the relation. */
function Bars({ rows }: { rows: Bar[] }) {
  const top = Math.max(1, ...rows.map((r) => Number(r.amount ?? 0)));
  if (rows.length === 0) return <p style={small}>אין מכירות בתקופה הזאת.</p>;
  return (
    <ul style={{ ...card, listStyle: "none", margin: 0, padding: "0.3rem 1rem" }}>
      {rows.map((r) => {
        const inside = (
          <>
            {r.picture && <span style={{ width: 44, height: 44, flexShrink: 0, borderRadius: 10, overflow: "hidden", display: "grid", placeItems: "center", background: tokens.surface }}><ProductImage pictureLink={r.picture[0]} name={r.name} rotation={r.picture[1]} placeholderStyle={{ fontSize: "0.65rem" }} /></span>}
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "flex", justifyContent: "space-between", gap: "0.8rem", color: tokens.text }}><strong style={{ minWidth: 0, overflowWrap: "anywhere", color: r.href ? tokens.accent : undefined }}>{r.name}</strong><strong style={{ whiteSpace: "nowrap" }}>{r.amount === null ? "—" : ils(r.amount)}</strong></span>
              <span style={{ display: "block" }}>{r.more}</span>
              {r.amount !== null && <span aria-hidden="true" style={{ display: "block", height: 6, marginTop: 4, width: `${Math.max(0, (Number(r.amount) / top) * 100)}%`, background: tokens.accent, borderStartEndRadius: 4, borderEndEndRadius: 4 }} />}
            </span>
          </>
        );
        const line = { ...small, display: "flex", alignItems: "center", gap: "0.7rem", padding: "0.6rem 0", textDecoration: "none" } as const;
        return <li key={r.key} style={{ borderBottom: `1px solid ${tokens.border}` }}>{r.href ? <Link href={r.href} style={line}>{inside}</Link> : <div style={line}>{inside}</div>}</li>;
      })}
    </ul>
  );
}
