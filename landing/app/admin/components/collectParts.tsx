"use client";

// What the three screens about money share: גבייה, כרטיס לקוח, דוחות. The door (managers only), the question to the
// database, the lines that say from when the numbers are, and "עדכון עכשיו". The words are in lib/collect.ts.

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import SiteFooter from "../../components/SiteFooter";
import SiteHeader from "../../components/SiteHeader";
import AdminFrame, { crumbLink } from "./AdminFrame";
import { useAuth } from "../../../lib/auth";
import { notes, type CollectState, type OpenDoc, bookDay, lateHe } from "../../../lib/collect";
import { isMissingBackend } from "../../../lib/inventory";
import { supabase } from "../../../lib/supabaseClient";
import { SUPABASE_REGION } from "../../../lib/supabaseUrl";
import { ils, num, tokens } from "../../../lib/ui";
import { toLogin } from "../../../lib/wanted";

export const RED = "#B00020";
export const button: CSSProperties = {
  fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.92rem", color: tokens.accent, background: "#fff", border: `1px solid ${tokens.border}`, borderRadius: 999, minHeight: 44,
  padding: "0.5rem 1rem", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "0.35rem", cursor: "pointer", textDecoration: "none", whiteSpace: "nowrap",
};
export const mainButton: CSSProperties = { ...button, color: "#fff", background: tokens.accent, borderColor: "transparent" };
export const card: CSSProperties = { background: "#fff", border: `1px solid ${tokens.border}`, borderRadius: 16, padding: "0.9rem 1rem" };
export const small: CSSProperties = { fontFamily: tokens.assistant, fontSize: "0.88rem", lineHeight: 1.5, color: tokens.body };
export const h2: CSSProperties = { fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.15rem", color: tokens.text, margin: "1.6rem 0 0.6rem" };
const tones = { plain: { color: tokens.body }, warn: { color: "#7A4200", background: "#FFF9EC", border: "1px solid #F0D9A8", borderRadius: 12, padding: "0.6rem 0.9rem" }, bad: { color: RED, background: "#FFF1F4", border: "1px solid #F3B4C2", borderRadius: 12, padding: "0.6rem 0.9rem" } } as const;

/** Managers only. Whoever may not be here is sent away by the server's answer, not by the memory of his last visit. */
export function MoneyPage({ title, up, children }: { title: string; up?: { href: string; name: string }; children: ReactNode }) {
  const router = useRouter();
  const { session, isManager, loading, confirmed } = useAuth();
  useEffect(() => {
    if (loading) return;
    if (!session) toLogin(router);
    else if (!isManager && confirmed) router.replace("/catalog");
  }, [loading, session, isManager, confirmed, router]);
  if (loading || !isManager) return <AdminFrame title={title} crumb={title} width={760} />;
  return (
    <>
      <SiteHeader />
      <main id="main-content" tabIndex={-1} style={{ maxWidth: 760, margin: "0 auto", padding: "clamp(1.25rem,4vw,2.5rem) clamp(1rem,4vw,2.5rem) 5rem" }}>
        <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, marginBottom: "0.8rem" }}>
          <Link href="/admin/?tab=products" style={crumbLink}>ניהול</Link> · {up && <><Link href={up.href} style={crumbLink}>{up.name}</Link> · </>}{title}
        </div>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
export const Title = ({ children }: { children: ReactNode }) => <h1 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "clamp(1.5rem,4vw,2.2rem)", color: tokens.text, margin: "0 0 0.6rem", overflowWrap: "anywhere" }}>{children}</h1>;

/** Bought, paid, left: the three numbers in one row. Without the first two as long as an invoice may be missing in them. */
export function Three({ bought, paid, before, left, late }: { bought: number | null | undefined; paid: number | null | undefined; before?: number | null; left: number; late?: boolean }) {
  const known = typeof bought === "number" && typeof paid === "number";
  const cell = (name: string, id: string, n: number, color: string) => (
    <div style={{ minWidth: 0, flex: "1 1 7.5rem" }}>
      <div style={small}>{name}</div>
      <div data-testid={id} style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.35rem", lineHeight: 1.25, color, whiteSpace: "nowrap" }}>{ils(n)}</div>
    </div>
  );
  return (
    <>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem 1rem" }}>
        {known && cell("סה״כ קנה", "bought", bought, tokens.text)}
        {known && cell("שילם", "paid", paid, "#1A7A4D")}
        {cell(left < 0 ? "לזכותו" : "נשאר לשלם", "debt", Math.abs(left), left > 0 ? (late ? RED : "#8A4B00") : tokens.text)}
      </div>
      {!known && <p style={{ ...small, margin: "0.4rem 0 0" }}>כמה קנה וכמה שילם יופיע אחרי שכל החשבוניות ייקראו מרווחית.</p>}
      {known && <p style={{ ...small, margin: "0.4rem 0 0" }}>מאז ינואר 2025, אחרי זיכויים.{Math.abs(before ?? 0) > 1 && (before! > 0 ? ` לפני כן כבר היה חייב ${ils(before!)}.` : ` לפני כן הייתה לזכותו יתרה של ${ils(-before!)}.`)}</p>}
    </>
  );
}

export type Asked<T> = { state: "wait" | "ok" | "failed" | "missing"; data: T | null };
/** One question to the database, asked again with `again()`. An answer that comes after a newer question is dropped, and an
 *  answer to other `args` is never shown: the sales of last year must not stand under "this month".
 *  An answer that is neither nothing, nor a list, nor has the state of the data in it is no answer. */
export function useAsk<T>(name: string, args: Record<string, unknown>, list = false): Asked<T> & { again: () => Promise<void> } {
  const key = JSON.stringify(args);
  const [a, setA] = useState<Asked<T> & { key: string }>({ key, state: "wait", data: null });
  const last = useRef({ no: 0 });
  const again = useCallback(async () => {
    const mine = ++last.current.no, stop = new AbortController(), t = setTimeout(() => stop.abort(), 20_000);
    let next: Asked<T>;
    try {
      const { data, error, status } = await supabase.rpc(name, JSON.parse(key)).abortSignal(stop.signal);
      next = error ? { state: isMissingBackend({ ...error, status }) ? "missing" : "failed", data: null }
        : data === null || (list ? Array.isArray(data) : !!(data as { state?: unknown }).state) ? { state: "ok", data: data as T } : { state: "failed", data: null };
    } catch { next = { state: "failed", data: null }; } finally { clearTimeout(t); }
    // What is on the screen stays there when the same question gets no answer the next time.
    if (mine === last.current.no) setA((was) => ({ key, ...(next.state === "failed" && was.key === key && was.data ? { state: "failed" as const, data: was.data } : next) }));
  }, [name, key, list]);
  useEffect(() => { const counter = last.current, t = setTimeout(() => void again(), 0); return () => { clearTimeout(t); counter.no++; }; }, [again]);
  return a.key === key ? { state: a.state, data: a.data, again } : { state: "wait", data: null, again };
}

/** The page while there is nothing to show. null = there is. */
export function Waiting({ a, again }: { a: Asked<unknown>; again: () => Promise<void> }) {
  if (a.state === "missing") return <p role="status" style={{ ...small, ...tones.warn }}>המסך הזה עוד לא הופעל בשרת.</p>;
  if (a.state === "failed") return (
    <div role="alert" style={{ ...small, ...tones.bad, display: "flex", alignItems: "center", gap: "0.8rem", flexWrap: "wrap" }}>
      <span style={{ flex: 1 }}>{a.data ? "הרענון לא הצליח. מוצג מה שנטען קודם." : "הנתונים לא נטענו. בדקו את החיבור."}</span>
      <button type="button" onClick={() => void again()} style={button}>נסו שוב</button>
    </div>
  );
  return a.data ? null : <p role="status" style={{ ...small, color: tokens.dim }}>טוען…</p>;
}

type Refreshed = { outcome?: string; failed?: Record<string, string>; error?: string };
/** From when the numbers are, what is wrong with them, and the button that reads them again (with `again`). */
export function AsOf({ s, part, again }: { s: CollectState; part: "debts" | "docs"; again?: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");
  const held = part === "debts" ? s.parts.debts.held : null;
  async function read(mode: "refresh" | "accept") {
    if (busy) return;
    setBusy(true); setSaid("");
    let r: Refreshed | null = null;
    try { r = (await supabase.functions.invoke("collect-sync", { body: { mode }, timeout: 100_000, region: SUPABASE_REGION })).data as Refreshed | null; } catch { /* no answer */ }
    await again?.();
    setBusy(false);
    const bad = r?.failed?.[part];
    setSaid(!r || r.error ? "העדכון לא הצליח. המספרים שכאן לא השתנו." : r.outcome === "busy" ? "עדכון כבר רץ עכשיו. נסו שוב בעוד דקה." : r.outcome === "off" ? "הקריאה מרווחית עוד לא הופעלה."
      : bad === "HELD" ? "רווחית החזירה הרבה פחות מקודם. המספרים הישנים נשארו." : bad ? "רווחית לא נתנה תשובה טובה. המספרים שכאן לא השתנו." : r.outcome === "down" ? "רווחית לא עונה. המספרים שכאן לא השתנו." : "עודכן עכשיו.");
  }
  return (
    <section aria-label="מצב הנתונים" style={{ display: "grid", gap: "0.5rem", marginBottom: "1rem" }}>
      {notes(s, part).map((n) => <p key={n.text} style={{ ...small, margin: 0, ...tones[n.tone] }}>{n.text}</p>)}
      {held && (
        <div role="alert" style={{ ...small, ...tones.bad }}>
          <strong>רווחית החזירה ב־{bookDay(held.at.slice(0, 10))} {held.count === 0 ? "אפס מסמכים פתוחים" : `רק ${num(held.count)} מסמכים פתוחים, בסך ${ils(held.sum)}`}</strong>
          {held.before_count > 0 && <> במקום {num(held.before_count)}, בסך {ils(held.before_sum)}</>}. זה נראה כמו תשובה חלקית, ולכן {held.before_count > 0 ? "המספרים הישנים נשארו" : "זה לא נקלט"}. בדקו במסך של רווחית.
          <div style={{ marginTop: "0.5rem" }}><button type="button" disabled={busy} onClick={() => { if (window.confirm("בדקתם ברווחית, והמספר החדש נכון?")) void read("accept"); }} style={button}>בדקתי, המספר החדש נכון</button></div>
        </div>
      )}
      {s.enabled && again && (
        <div style={{ display: "flex", alignItems: "center", gap: "0.7rem", flexWrap: "wrap" }}>
          <button type="button" onClick={() => void read("refresh")} disabled={busy} style={{ ...button, opacity: busy ? 0.6 : 1 }}>{busy ? "קורא מרווחית…" : "עדכון עכשיו"}</button>
          <span role="status" style={small}>{said}</span>
        </div>
      )}
    </section>
  );
}

/** Open documents, one under the other. */
export function OpenDocs({ docs }: { docs: OpenDoc[] }) {
  if (docs.length === 0) return <p style={{ ...small, margin: 0 }}>אין מסמכים פתוחים.</p>;
  return (
    <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
      {docs.map((d) => (
        <li key={`${d.type}/${d.number}/${d.due}/${d.balance}`} style={{ ...small, display: "flex", justifyContent: "space-between", gap: "0.8rem", padding: "0.55rem 0", borderTop: `1px solid ${tokens.border}` }}>
          <span style={{ minWidth: 0 }}>
            <strong style={{ color: tokens.text }}>{d.type_name ?? "מסמך"} {d.number}</strong>
            <span style={{ display: "block" }}>{d.issued && `מ־${bookDay(d.issued)}`}{d.due && d.balance > 0 && ` · לתשלום עד ${bookDay(d.due)}`}</span>
            {d.late_days !== null && <span style={{ color: RED, fontWeight: 700 }}>{lateHe(d.late_days)}</span>}
            {d.balance > 0 && Number(d.paid) !== 0 && <span style={{ display: "block" }}>שולמו {ils(d.paid)} מתוך {ils(d.total)}</span>}
          </span>
          <strong style={{ whiteSpace: "nowrap", color: d.late_days !== null ? RED : tokens.text }}>{ils(d.balance)}</strong>
        </li>
      ))}
    </ul>
  );
}
