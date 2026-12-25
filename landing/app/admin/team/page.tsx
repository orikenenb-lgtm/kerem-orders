"use client";

// Owner screen: ניהול הרשאות — who in the team may do what
// (supabase/2026-11-staff-access.sql). Only owners see it; the real guard is
// the database: team_list() and set_staff_level() raise 'לבעלים בלבד' for
// anyone else, and the last owner can never be removed (STAFF_LAST_OWNER).
//
// Price quotes have a level of their own, given on the quotes settings screen.
// It is shown here too, and can be taken away here: when someone leaves, this is
// the screen the owner opens.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import SiteHeader from "../../components/SiteHeader";
import AdminFrame, { crumbLink } from "../components/AdminFrame";
import { intoView } from "../components/StickyAnswer";
import SiteFooter from "../../components/SiteFooter";
import { supabase } from "../../../lib/supabaseClient";
import { useAuth } from "../../../lib/auth";
import { tokens } from "../../../lib/ui";
import { normalizeHe } from "../../../lib/searchRank";
import { featureFlags } from "../../../lib/featureFlags";
import { isMissingBackend } from "../../../lib/inventory";
import { isPhoneLoginEmail } from "../../../lib/phoneLogin";
import {
  confirmText, LEVEL_DESC, LEVEL_HE, levelLabel, needsConfirm, quotesLevelText, STAFF_LEVELS, staffErrorText, type QuotesLevel, type StaffChoice,
} from "../../../lib/staffAccess";
import { card, field, h2, msgStyle, note, secondaryBtn, selStyle } from "../inventory/components/styles";
import { toLogin } from "../../../lib/wanted";

type Member = {
  user_id: string;
  full_name: string | null;
  business_name: string | null;
  email: string | null;
  role: string | null;
  level: string | null;
};

const CHOICES: StaffChoice[] = [...STAFF_LEVELS, "none"];
/** His e-mail, for a reader. Whoever signs in with his phone has only an inner address of the system. */
const mailOf = (m: Member) => (isPhoneLoginEmail(m.email) ? null : m.email);

export default function TeamPage() {
  const router = useRouter();
  const { session, isManager, staff, loading, confirmed } = useAuth();
  const isOwner = !!staff?.owner;
  const allowed = !loading && !!session && isOwner;

  useEffect(() => {
    if (loading) return;
    if (!session) toLogin(router);
    // Whoever may not be here is sent away by the server's answer, not by the memory of his last visit.
    else if (!isOwner && confirmed) router.replace(isManager ? "/admin" : "/catalog");
  }, [loading, session, isOwner, isManager, confirmed, router]);

  const [rows, setRows] = useState<Member[] | null>(null);
  const [err, setErr] = useState("");
  const [input, setInput] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!allowed) return;
    let live = true;
    // staffErrorText speaks of a save that failed. Here only its answer about the rights fits.
    const failed = (why = "") => { if (live) { setErr(why.includes("לבעלים בלבד") ? staffErrorText(why) : "טעינת הרשימה נכשלה. בדקו את החיבור."); setRows([]); } };
    void Promise.resolve(supabase.rpc("team_list")).then(({ data, error }) => {
      if (error) { failed(error.message); return; }
      if (!live) return;
      setErr("");
      setRows((data ?? []) as Member[]);
    }, () => failed());
    return () => { live = false; };
  }, [allowed, reload]);

  // Who has the price quotes. A change of the staff level can end it, so it is read again after every save.
  const [quotes, setQuotes] = useState<Record<string, QuotesLevel>>({});
  const [quotesErr, setQuotesErr] = useState(false);
  const [quotesNo, setQuotesNo] = useState(0);
  useEffect(() => {
    if (!allowed || !featureFlags.ff_quotes) return;
    let live = true;
    void Promise.resolve(supabase.rpc("quotes_access_list")).then(({ data, error }) => {
      if (!live) return;
      // Not installed yet = nobody has it.
      setQuotesErr(!!error && !isMissingBackend(error));
      if (!error) setQuotes(Object.fromEntries(((data ?? []) as { user_id: string; level: QuotesLevel }[]).map((x) => [x.user_id, x.level])));
    }, () => { if (live) setQuotesErr(true); });
    return () => { live = false; };
  }, [allowed, reload, quotesNo]);

  const shown = useMemo(() => {
    const words = normalizeHe(input).split(" ").filter(Boolean);
    const list = rows ?? [];
    const has = (m: Member) => !!m.level || !!quotes[m.user_id];
    // Staff always; other accounts only up to a page (search finds the rest),
    // so a long customer list never makes the screen heavy on a phone.
    if (!words.length) return [...list.filter(has), ...list.filter((m) => !has(m)).slice(0, 40)];
    return list.filter((m) => {
      const q = quotes[m.user_id];
      const h = normalizeHe([m.full_name, m.business_name, mailOf(m), levelLabel(m.level), q && quotesLevelText(q)].filter(Boolean).join(" "));
      return words.every((w) => h.includes(w));
    }).slice(0, 100);
  }, [rows, input, quotes]);

  const onSaved = useCallback((userId: string, level: string | null) => {
    setRows((rs) => (rs ?? []).map((r) => (r.user_id === userId ? { ...r, level } : r)));
    setQuotesNo((n) => n + 1);
  }, []);
  const onQuotesEnded = useCallback(() => setQuotesNo((n) => n + 1), []);

  if (!allowed) return <AdminFrame title="ניהול הרשאות" crumb="ניהול הרשאות" width={1000} />;

  const staffCount = (rows ?? []).filter((r) => r.level || quotes[r.user_id]).length;

  return (
    <>
      <SiteHeader />
      <main id="main-content" tabIndex={-1} style={{ maxWidth: 1000, margin: "0 auto", padding: "clamp(1.25rem,4vw,2.5rem) clamp(1rem,4vw,2.5rem) 5rem", boxSizing: "border-box" }}>
        <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, marginBottom: "0.8rem" }}>
          <Link href="/admin/?tab=products" style={crumbLink}>ניהול</Link> · ניהול הרשאות
        </div>
        <h1 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "clamp(1.5rem,4vw,2.2rem)", color: tokens.text, margin: 0 }}>ניהול הרשאות</h1>
        <p style={{ fontFamily: tokens.assistant, color: tokens.body, marginTop: "0.4rem", maxWidth: 720 }}>
          בוחרים לכל אדם בצוות מה מותר לו. רק בעלים רואים את המסך הזה ויכולים לשנות הרשאות. לקוחות לא רואים אף פעם מחיר עלות.
        </p>

        <section aria-label="רמות ההרשאה" style={{ ...card, display: "grid", gap: "0.45rem", marginTop: "1rem" }}>
          <h2 style={h2}>מה כל רמה יכולה</h2>
          <dl style={{ margin: 0, display: "grid", gap: "0.35rem" }}>
            {CHOICES.map((c) => (
              <div key={c} style={{ fontFamily: tokens.assistant, fontSize: "0.9rem", color: tokens.body, lineHeight: 1.5 }}>
                <dt style={{ display: "inline", fontWeight: 800, color: tokens.text }}>{LEVEL_HE[c]}: </dt>
                <dd style={{ display: "inline", margin: 0 }}>{LEVEL_DESC[c]}</dd>
              </div>
            ))}
          </dl>
        </section>

        <div style={{ marginTop: "1rem", display: "grid", gap: "0.4rem" }}>
          <input
            type="search"
            aria-label="חיפוש לפי שם, עסק או אימייל"
            placeholder="🔍 חיפוש לפי שם, עסק או אימייל…"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            style={{ ...field, background: tokens.surface }}
          />
          <p style={note}>
            {rows === null ? "טוען…" : err ? "" : input.trim()
              ? `${shown.length.toLocaleString("he-IL")} מתוך ${rows.length.toLocaleString("he-IL")}`
              : `${staffCount.toLocaleString("he-IL")} עם הרשאה · ${rows.length.toLocaleString("he-IL")} רשומים`}
          </p>
        </div>

        {err && (
          <div role="alert" style={{ ...msgStyle(false), display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap", marginTop: "0.8rem" }}>
            <span style={{ flex: 1 }}>{err}</span>
            <button type="button" onClick={() => { setRows(null); setReload((n) => n + 1); }} style={{ ...secondaryBtn, minHeight: 44 }}>נסו שוב</button>
          </div>
        )}
        {rows && !err && quotesErr && (
          <div role="alert" data-testid="team-quotes-error" style={{ ...msgStyle(false), display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap", marginTop: "0.8rem" }}>
            <span style={{ flex: "1 1 200px" }}>לא הצלחנו לבדוק למי יש גישה להצעות המחיר, ולכן היא לא מוצגת כאן.</span>
            <button type="button" onClick={onQuotesEnded} style={{ ...secondaryBtn, minHeight: 44 }}>נסו שוב</button>
          </div>
        )}
        {rows && !err && shown.length === 0 && <p style={{ ...note, marginTop: "1rem" }}>לא נמצא אף אחד.</p>}

        <div style={{ display: "grid", gap: "0.6rem", marginTop: "0.8rem" }}>
          {shown.map((m) => <MemberRow key={m.user_id} m={m} quotes={quotes[m.user_id] ?? null} onSaved={onSaved} onQuotesEnded={onQuotesEnded} />)}
        </div>
      </main>
      <SiteFooter />
    </>
  );
}

function MemberRow({ m, quotes, onSaved, onQuotesEnded }: {
  m: Member; quotes: QuotesLevel | null; onSaved: (userId: string, level: string | null) => void; onQuotesEnded: () => void;
}) {
  const current: StaffChoice = (m.level && (CHOICES as string[]).includes(m.level) ? m.level : "none") as StaffChoice;
  const [choice, setChoice] = useState<StaffChoice>(current);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);

  const name = m.full_name || m.business_name || mailOf(m) || "משתמש";
  const changed = choice !== current;

  const save = async () => {
    if (busy || !changed) return;
    if (needsConfirm(m.level, choice) && !window.confirm(confirmText(name, m.level, choice, quotes))) return;
    setBusy(true);
    setMsg(null);
    let res: { data: unknown; error: { message?: string } | null };
    try {
      res = await supabase.rpc("set_staff_level", { p_user_id: m.user_id, p_level: choice });
    } catch {
      res = { data: null, error: { message: "network" } };
    }
    if (!mountedRef.current) return;
    setBusy(false);
    if (res.error) {
      setMsg({ ok: false, text: staffErrorText(res.error.message) });
      setChoice(current);
      return;
    }
    const level = typeof res.data === "string" && res.data ? res.data : null;
    onSaved(m.user_id, level);
    setChoice((level ?? "none") as StaffChoice);
    setMsg({ ok: true, text: `נשמר: ${levelLabel(level)}` });
  };

  const endQuotes = async () => {
    if (busy || !window.confirm(`להסיר את הגישה של ${name} להצעות המחיר?`)) return;
    setBusy(true);
    setMsg(null);
    const error = await Promise.resolve(supabase.rpc("quotes_set_access", { p_user_id: m.user_id, p_level: "none" })).then((r) => r.error, () => ({ message: "network" }));
    if (!mountedRef.current) return;
    setBusy(false);
    setMsg(error ? { ok: false, text: staffErrorText(error.message) } : { ok: true, text: "הגישה להצעות המחיר הוסרה." });
    if (!error) onQuotesEnded();
  };

  return (
    <div data-testid="team-row" style={{ ...card, padding: "0.8rem 0.95rem", display: "grid", gap: "0.5rem" }}>
      <div style={{ display: "flex", gap: "0.6rem", alignItems: "baseline", flexWrap: "wrap" }}>
        <strong style={{ flex: 1, minWidth: 160, fontFamily: tokens.rubik, color: tokens.text, overflowWrap: "anywhere" }}>{name}</strong>
        <span data-testid="team-level" style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.85rem", color: m.level ? tokens.accent : tokens.dim }}>
          {levelLabel(m.level)}
        </span>
      </div>
      <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body, overflowWrap: "anywhere" }}>
        {m.business_name && m.business_name !== name ? <span>{m.business_name} · </span> : null}
        {mailOf(m) ? <span dir="ltr">{m.email}</span> : <span style={{ color: tokens.dim }}>{m.email ? "נכנס עם מספר טלפון" : "בלי אימייל"}</span>}
      </div>
      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
        <select aria-label={`הרשאה של ${name}`} value={choice} onChange={(e) => { setChoice(e.target.value as StaffChoice); setMsg(null); }} disabled={busy}
          style={{ ...selStyle, minHeight: 44, flex: "1 1 180px" }}>
          {CHOICES.map((c) => <option key={c} value={c}>{LEVEL_HE[c]}</option>)}
        </select>
        <button type="button" onClick={() => void save()} disabled={busy || !changed}
          style={{ ...secondaryBtn, minHeight: 44, opacity: busy || !changed ? 0.55 : 1 }}>
          {busy ? "שומר…" : "שמירה"}
        </button>
      </div>
      {quotes && (
        <div data-testid="team-quotes" style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", fontFamily: tokens.assistant, fontSize: "0.9rem", color: tokens.text }}>
          <strong>{quotesLevelText(quotes)}</strong>
          <button type="button" onClick={() => void endQuotes()} disabled={busy} style={{ ...secondaryBtn, minHeight: 44 }}>הסרת הגישה להצעות</button>
        </div>
      )}
      {msg && <p ref={intoView} role={msg.ok ? "status" : "alert"} style={{ ...msgStyle(msg.ok), scrollMarginBottom: 72 }}>{msg.text}</p>}
    </div>
  );
}
