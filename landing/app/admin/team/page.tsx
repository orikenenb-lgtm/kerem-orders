"use client";

// Owner screen: ניהול הרשאות — who in the team may do what
// (supabase/2026-11-staff-access.sql). Only owners see it; the real guard is
// the database: team_list() and set_staff_level() raise 'לבעלים בלבד' for
// anyone else, and the last owner can never be removed (STAFF_LAST_OWNER).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import SiteHeader from "../../components/SiteHeader";
import SiteFooter from "../../components/SiteFooter";
import { supabase } from "../../../lib/supabaseClient";
import { useAuth } from "../../../lib/auth";
import { tokens } from "../../../lib/ui";
import { normalizeHe } from "../../../lib/searchRank";
import {
  confirmText, LEVEL_DESC, LEVEL_HE, levelLabel, needsConfirm, STAFF_LEVELS, staffErrorText, type StaffChoice,
} from "../../../lib/staffAccess";
import { card, field, h2, msgStyle, note, secondaryBtn, selStyle } from "../inventory/components/styles";

type Member = {
  user_id: string;
  full_name: string | null;
  business_name: string | null;
  email: string | null;
  role: string | null;
  level: string | null;
};

const CHOICES: StaffChoice[] = [...STAFF_LEVELS, "none"];

export default function TeamPage() {
  const router = useRouter();
  const { session, isManager, staff, loading } = useAuth();
  const isOwner = !!staff?.owner;
  const allowed = !loading && !!session && isOwner;

  useEffect(() => {
    if (loading) return;
    if (!session) router.replace("/login");
    else if (!isOwner) router.replace(isManager ? "/admin" : "/catalog");
  }, [loading, session, isOwner, isManager, router]);

  const [rows, setRows] = useState<Member[] | null>(null);
  const [err, setErr] = useState("");
  const [input, setInput] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!allowed) return;
    let live = true;
    void Promise.resolve(supabase.rpc("team_list")).then(({ data, error }) => {
      if (!live) return;
      if (error) { setErr(staffErrorText(error.message)); setRows([]); return; }
      setErr("");
      setRows((data ?? []) as Member[]);
    }, () => { if (live) { setErr(staffErrorText("network")); setRows([]); } });
    return () => { live = false; };
  }, [allowed, reload]);

  const shown = useMemo(() => {
    const words = normalizeHe(input).split(" ").filter(Boolean);
    const list = rows ?? [];
    // Staff always; other accounts only up to a page (search finds the rest),
    // so a long customer list never makes the screen heavy on a phone.
    if (!words.length) return [...list.filter((m) => m.level), ...list.filter((m) => !m.level).slice(0, 40)];
    return list.filter((m) => {
      const h = normalizeHe([m.full_name, m.business_name, m.email, levelLabel(m.level)].filter(Boolean).join(" "));
      return words.every((w) => h.includes(w));
    }).slice(0, 100);
  }, [rows, input]);

  const onSaved = useCallback((userId: string, level: string | null) => {
    setRows((rs) => (rs ?? []).map((r) => (r.user_id === userId ? { ...r, level } : r)));
  }, []);

  if (!allowed) return null;

  const staffCount = (rows ?? []).filter((r) => r.level).length;

  return (
    <>
      <SiteHeader />
      <main id="main-content" tabIndex={-1} style={{ maxWidth: 1000, margin: "0 auto", padding: "clamp(1.25rem,4vw,2.5rem) clamp(1rem,4vw,2.5rem) 5rem", boxSizing: "border-box" }}>
        <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, marginBottom: "0.8rem" }}>
          <Link href="/admin" style={{ color: tokens.accent, textDecoration: "none" }}>ניהול</Link> · ניהול הרשאות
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
            {rows === null ? "טוען…" : input.trim()
              ? `${shown.length.toLocaleString("he-IL")} מתוך ${rows.length.toLocaleString("he-IL")}`
              : `${staffCount.toLocaleString("he-IL")} עם הרשאה · ${rows.length.toLocaleString("he-IL")} רשומים`}
          </p>
        </div>

        {err && (
          <div role="alert" style={{ ...msgStyle(false), display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap", marginTop: "0.8rem" }}>
            <span style={{ flex: 1 }}>טעינת הרשימה נכשלה. {err}</span>
            <button type="button" onClick={() => { setRows(null); setReload((n) => n + 1); }} style={{ ...secondaryBtn, minHeight: 44 }}>נסו שוב</button>
          </div>
        )}
        {rows && !err && shown.length === 0 && <p style={{ ...note, marginTop: "1rem" }}>לא נמצא אף אחד.</p>}

        <div style={{ display: "grid", gap: "0.6rem", marginTop: "0.8rem" }}>
          {shown.map((m) => <MemberRow key={m.user_id} m={m} onSaved={onSaved} />)}
        </div>
      </main>
      <SiteFooter />
    </>
  );
}

function MemberRow({ m, onSaved }: { m: Member; onSaved: (userId: string, level: string | null) => void }) {
  const current: StaffChoice = (m.level && (CHOICES as string[]).includes(m.level) ? m.level : "none") as StaffChoice;
  const [choice, setChoice] = useState<StaffChoice>(current);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);

  const name = m.full_name || m.business_name || m.email || "משתמש";
  const changed = choice !== current;

  const save = async () => {
    if (busy || !changed) return;
    if (needsConfirm(m.level, choice) && !window.confirm(confirmText(name, m.level, choice))) return;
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
        {m.email ? <span dir="ltr">{m.email}</span> : <span style={{ color: tokens.dim }}>בלי אימייל</span>}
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
      {msg && <p role={msg.ok ? "status" : "alert"} style={msgStyle(msg.ok)}>{msg.text}</p>}
    </div>
  );
}
