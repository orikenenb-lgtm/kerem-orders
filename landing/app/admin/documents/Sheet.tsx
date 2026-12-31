"use client";

// One document that is in Rivhit already, with what can be done about it; and the answer to one press.

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Title, button, card, mainButton, small } from "../components/collectParts";
import { qty } from "../../../lib/collect";
import { CREDIT, INVOICE, TYPE_NAME, closeByHand, isMoving, issue, issuedOf, lookAgain, openDocument, ourPaper, outcomeText, paperOf, type Issued, type OpenDoc } from "../../../lib/documents";
import { lineTotal, newUuid } from "../../../lib/quotes";
import { ils, tokens } from "../../../lib/ui";
import { Problem, field } from "./parts";

const TO_LIST = <Link href="/admin/documents/" prefetch={false} style={button}>לכל המסמכים</Link>;
const rowStyle = { display: "flex", gap: "0.5rem", flexWrap: "wrap", margin: "0.9rem 0" } as const;

/** Rivhit's own paper: to look at, to print, and to send with whatever the phone has. */
function Papers({ link, name }: { link: string; name: string }) {
  const share = typeof navigator !== "undefined" && typeof navigator.share === "function";
  return (
    <>
      <a href={link} target="_blank" rel="noopener noreferrer" data-testid="doc-paper" style={mainButton}>🖨 פתיחה והדפסה</a>
      {share && <button type="button" onClick={() => { void navigator.share({ title: name, url: link }).catch(() => { /* he closed it */ }); }} style={button}>שליחה ללקוח</button>}
    </>
  );
}

export function Sheet({ type, number }: { type: number; number: number }) {
  const [d, setD] = useState<OpenDoc | null>(null);
  /** null = Rivhit did not hand one out: then our own paper. */
  const [link, setLink] = useState<string | null | undefined>(undefined);
  const [bad, setBad] = useState("");
  const [tryNo, setTryNo] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  useEffect(() => {
    let live = true;
    void openDocument(type, number).then((r) => { if (!live) return; if (r.ok) setD(r.data); else setBad(r.fault.text); });
    // Asked for now: a window that opens only after an answer came is stopped by the phone.
    void paperOf(type, number).then((r) => { if (live) setLink(r.ok ? r.data.link : null); });
    return () => { live = false; };
  }, [type, number, tryNo]);
  const name = `${TYPE_NAME[type]} ${number}`;
  if (!d) return <><Title>{name}</Title>{bad ? <Problem tone="bad" again={() => { setBad(""); setTryNo((n) => n + 1); }}>{bad}</Problem> : <p role="status" style={small}>טוען מרווחית…</p>}{TO_LIST}</>;
  const live = type === INVOICE && !d.cancelled, open = live && !d.closed;
  return (
    <>
      <Title>{name}</Title>
      <p style={{ ...small, margin: "0 0 0.6rem", fontSize: "1rem" }}><strong style={{ color: tokens.text }}>{d.customer_name}</strong> · {d.date} · <strong style={{ color: tokens.text }}>{ils(d.total)}</strong>{d.allocation ? ` · מספר הקצאה ${d.allocation}` : ""}</p>
      {d.stale && <Problem tone="warn">רווחית לא עונה עכשיו. זה העותק ששמור אצלנו, ואפשר לעבוד איתו כרגיל: מה שתוציאו יישמר וייצא לבד כשהיא תחזור.</Problem>}
      {d.cancelled && <Problem tone="warn">החשבונית הזאת בוטלה.</Problem>}
      {live && d.closed && <Problem tone="warn">החשבונית סגורה ברווחית, כי שולמה. לכן לא מתקנים אותה, אבל אפשר להוציא לה זיכוי.</Problem>}
      {open && d.fixable && !d.fixable.ok && <Problem tone="warn">אי אפשר לתקן אותה מכאן: {d.fixable.reason}</Problem>}
      <div style={rowStyle}>{link ? <Papers link={link} name={name} /> : link === null ? <Link href={ourPaper(type, number)} prefetch={false} data-testid="doc-paper" style={mainButton}>🖨 הדפסת העתק</Link> : <span role="status" style={{ ...small, minHeight: 44, display: "inline-flex", alignItems: "center" }}>מכין להדפסה…</span>}</div>
      {live && (
        <div style={rowStyle}>
          {open && d.fixable?.ok && <Link href={`/admin/documents/?fix=${number}`} prefetch={false} style={mainButton}>✏️ תיקון החשבונית</Link>}
          {!d.other && <Link href={`/admin/documents/?new=credit&from=${INVOICE}-${number}`} prefetch={false} style={button}>זיכוי על חלק</Link>}
          {open && <button type="button" onClick={() => setCancelling((x) => !x)} aria-expanded={cancelling} style={button}>ביטול מלא</button>}
        </div>
      )}
      {type === CREDIT && !d.other && <div style={rowStyle}><Link href={`/admin/documents/?new=credit&customer=${d.customer_id}`} prefetch={false} style={button}>עוד זיכוי ללקוח</Link><Link href={`/admin/documents/?new=invoice&from=${CREDIT}-${number}`} prefetch={false} style={button}>יצא בטעות? חשבונית באותו סכום</Link></div>}
      {cancelling && <Cancel d={d} />}
      <ul style={{ ...card, listStyle: "none", margin: "0 0 0.8rem", padding: "0 1rem" }}>
        {d.lines.map((l, i) => (
          <li key={i} style={{ ...small, display: "flex", justifyContent: "space-between", gap: "0.8rem", padding: "0.6rem 0", borderTop: i ? `1px solid ${tokens.border}` : undefined }}>
            <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{l.description}<span style={{ display: "block" }}>{qty(l.quantity)} × {ils(l.price_nis)}</span></span>
            <strong style={{ color: tokens.text, whiteSpace: "nowrap" }}>{ils(lineTotal(l.quantity, l.price_nis))}</strong>
          </li>
        ))}
      </ul>
      {d.comments && <p style={{ ...small, whiteSpace: "pre-line" }}>הערה: {d.comments}</p>}
      {TO_LIST}
    </>
  );
}

function Cancel({ d }: { d: OpenDoc }) {
  const router = useRouter();
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState("");
  const [id] = useState(newUuid);
  const press = async () => {
    if (busy) return;
    setBusy(true); setBad("");
    const r = await issue({ id, kind: "cancel", customer_id: d.customer_id, lines: [], comments: why, total: d.total, source_number: d.number, base_hash: d.hash, quote_number: null, sure: false });
    // No answer: the next screen asks the server what became of it.
    if (r.ok || (r.fault.code === "NETWORK" && (await issuedOf(id).then((x) => x.ok && !!x.data)))) { router.replace(`/admin/documents/?id=${id}`); return; }
    setBad(r.fault.text); setBusy(false);
  };
  return (
    <section aria-label="ביטול מלא" style={{ ...card, display: "grid", gap: "0.7rem", marginBottom: "0.9rem", borderColor: "#F3B4C2" }}>
      <p style={{ ...small, margin: 0 }}>החשבונית תבוטל, ורווחית תוציא זיכוי על כל הסכום: <strong style={{ color: tokens.text }}>{ils(d.total)}</strong>. המוצרים חוזרים למלאי. אי אפשר להחזיר אחורה.</p>
      <label style={small}>למה? (יופיע בזיכוי)<input id="cancel-why" value={why} onChange={(e) => setWhy(e.target.value)} maxLength={200} placeholder="טעות" style={field} /></label>
      {bad && <Problem tone="bad">{bad}</Problem>}
      <button type="button" disabled={busy} onClick={() => void press()} style={{ ...mainButton, background: "#B00020", opacity: busy ? 0.6 : 1 }}>{busy ? "מבטל…" : `לבטל את חשבונית ${d.number}`}</button>
    </section>
  );
}

/** What came out of one press. It goes on by itself, also when nobody looks. */
export function Result({ id, first = null, onBack }: { id: string; first?: Issued | null; onBack?: () => void }) {
  const [x, setX] = useState<Issued | null>(first);
  const [bad, setBad] = useState("");
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const ask = useCallback(async () => {
    const r = await issuedOf(id);
    if (!alive.current) return;
    if (r.ok && r.data) { setX(r.data); setBad(""); } else setBad(r.ok ? "המסמך לא נמצא." : r.fault.text);
  }, [id]);
  const moving = !x || isMoving(x.status);
  useEffect(() => {
    if (!moving) return;
    const now = setTimeout(() => void ask(), 0), t = setInterval(() => { if (document.visibilityState === "visible") void ask(); }, 5_000);
    return () => { clearTimeout(now); clearInterval(t); };
  }, [moving, ask]);
  if (!x) return <><Title>רגע…</Title>{bad ? <Problem tone="bad" again={() => { setBad(""); void ask(); }}>{bad}</Problem> : <p role="status" style={small}>טוען…</p>}{TO_LIST}</>;
  const o = outcomeText(x), type = x.kind === "credit" ? CREDIT : INVOICE;
  const act = async (what: () => Promise<{ ok: boolean; fault?: { text: string } }>) => { if (busy) return; setBusy(true); setBad(""); const r = await what(); await ask(); if (alive.current) { setBusy(false); if (!r.ok) setBad(r.fault?.text ?? ""); } };
  return (
    <>
      <Title>{o.tone === "ok" ? "✓ מוכן" : o.tone === "wait" ? "בדרך לרווחית…" : "צריך לשים לב"}</Title>
      <div data-testid="doc-result"><Problem tone={o.tone === "wait" ? "warn" : o.tone}>{o.text}</Problem></div>
      <p style={small}><strong style={{ color: tokens.text }}>{x.customer_name}</strong> · {ils(x.total)}{x.created_name ? ` · ${x.created_name}` : ""}</p>
      {bad && <Problem tone="bad">{bad}</Problem>}
      <div style={rowStyle}>
        {x.status === "done" && x.new_number && x.link && <Papers link={x.link} name={`${TYPE_NAME[type]} ${x.new_number}`} />}
        {moving && x.kind !== "cancel" && <Link href={`/admin/print/?document=${id}`} prefetch={false} data-testid="doc-paper" style={mainButton}>🖨 להדפיס בינתיים</Link>}
        {x.new_number && <Link href={`/admin/documents/?doc=${type}-${x.new_number}`} prefetch={false} style={button}>{TYPE_NAME[type]} {x.new_number}</Link>}
        {x.cancel_number && <Link href={`/admin/documents/?doc=${CREDIT}-${x.cancel_number}`} prefetch={false} style={button}>זיכוי {x.cancel_number}</Link>}
        {x.status === "needs_attention" && <button type="button" disabled={busy} onClick={() => void act(() => lookAgain(id))} style={mainButton}>{busy ? "בודק…" : "לבדוק שוב"}</button>}
        {x.status === "needs_attention" && <button type="button" disabled={busy} onClick={() => { if (window.confirm("בדקתם ברווחית, והכול בסדר שם?")) void act(() => closeByHand(id)); }} style={button}>בדקתי ברווחית, לסגור</button>}
        {x.status === "failed" && onBack && <button type="button" onClick={onBack} style={mainButton}>חזרה לעריכה</button>}
        {TO_LIST}
      </div>
      {moving && <p style={small}>אפשר לצאת מהמסך. זה ממשיך לבד.</p>}
    </>
  );
}
