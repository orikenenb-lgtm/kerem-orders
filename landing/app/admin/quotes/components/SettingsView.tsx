"use client";

// Owner only: sending on / off, approval, allowed customers, who has access.
//
// Whatever makes waiting corrections go out (turning sending on, allowing more
// customers) first shows exactly which ones, and asks.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ils, tokens } from "../../../../lib/ui";
import { isPhoneLoginEmail } from "../../../../lib/phoneLogin";
import { normalizeHe } from "../../../../lib/searchRank";
import { quoteErrorText, type Correction, type QuoteError, type QuoteSettings } from "../../../../lib/quotes";
import { fetchAccessList, fetchPending, fetchTeam, saveSettings, searchCustomers, setAccess, type SettingsViewProps, type TeamRow } from "./api";
import CustomerPicker from "./CustomerPicker";
import { approvedBy, ErrorBox, Notice, Pill } from "./StatusBits";
import { card, choiceBtn, field, h2, muted, row, smallBtn, stack, TONE } from "./styles";

type Level = "worker" | "approver" | "none";
const LEVEL_HE: Record<Level, string> = { worker: "עובד", approver: "מאשר", none: "ללא גישה" };
const isManagerTier = (l: string | null) => l === "owner" || l === "manager_full" || l === "manager";

type Change = { title: string; confirm: string; next: QuoteSettings; args: Parameters<typeof saveSettings>[0] };

/** What the server will send by itself once these settings are saved. */
const goesOut = (c: Correction, s: QuoteSettings) =>
  s.writes_enabled && ["approved", "unknown", "created"].includes(c.status) && (s.allowed_customer_ids === null || s.allowed_customer_ids.includes(c.customer_id));

export default function SettingsView({ sending, refreshSending }: SettingsViewProps) {
  const [s, setS] = useState<QuoteSettings | null>(null);
  const [err, setErr] = useState<QuoteError | null>(null);
  const [no, setNo] = useState(0);
  const [ask, setAsk] = useState<{ change: Change; out: Correction[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const [names, setNames] = useState<Record<number, string>>({});
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useEffect(() => {
    let live = true;
    // Nothing but nulls changes nothing: the RPC answers with the settings.
    void saveSettings({}).then((r) => { if (!live) return; if (r.ok) { setS(r.data); setErr(null); } else setErr(r.err); });
    return () => { live = false; };
  }, [no]);

  // The question and the answer are at the top; the button may be far below.
  const top = useRef<HTMLDivElement | null>(null);
  useEffect(() => { if (ask || said) top.current?.scrollIntoView({ block: "center" }); }, [ask, said]);

  const asked = useRef(new Set<number>());
  const ids = s?.allowed_customer_ids ?? null;
  useEffect(() => {
    for (const id of (ids ?? []).slice(0, 30)) {
      if (asked.current.has(id)) continue;
      asked.current.add(id);
      void searchCustomers(String(id)).then((r) => {
        const c = r.ok ? r.data.find((x) => x.rivhit_id === id) : undefined;
        if (alive.current && c) setNames((n) => ({ ...n, [id]: c.name }));
      });
    }
  }, [ids]);

  const save = async (c: Change) => {
    setBusy(true);
    setSaid(null);
    const r = await saveSettings(c.args);
    if (!alive.current) return;
    setBusy(false);
    setAsk(null);
    if (r.ok) { setS(r.data); setSaid({ ok: true, text: "נשמר." }); void refreshSending(); } else setSaid({ ok: false, text: `לא נשמר. ${quoteErrorText(r.err)}` });
  };
  /** Changes that open something ask first; the rest are saved at once. */
  const change = async (c: Change, opens: boolean) => {
    if (busy || !s) return;
    if (!opens) { void save(c); return; }
    setBusy(true);
    setSaid(null);
    const p = await fetchPending();
    if (!alive.current) return;
    setBusy(false);
    // Without the list the owner would not know what he releases.
    if (!p.ok) { setSaid({ ok: false, text: `לא הצלחנו לבדוק מה יישלח, ולכן לא שינינו כלום. ${quoteErrorText(p.err)}` }); return; }
    setAsk({ change: c, out: p.data.corrections.filter((x) => goesOut(x, c.next) && !goesOut(x, s)) });
  };

  if (!s) return err ? <ErrorBox text={quoteErrorText(err)} onRetry={() => { setErr(null); setNo((n) => n + 1); }} /> : <p role="status" style={muted}>טוען…</p>;
  const all = s.allowed_customer_ids === null;
  const setIds = (next: number[], opens: boolean, title: string) => void change({ title, confirm: "כן, לשמור", next: { ...s, allowed_customer_ids: next }, args: { allowed_customer_ids: next } }, opens);

  return (
    <div style={stack("0.9rem")} data-testid="q-settings">
      <div ref={top} style={{ ...stack("0.6rem"), display: ask || said ? "grid" : "none" }}>
      {said && <Notice tone={said.ok ? "ok" : "bad"} alert={!said.ok} testId="q-settings-msg">{said.text}</Notice>}
      {ask && (
        <section aria-label={ask.change.title} role="alertdialog" data-testid="q-settings-confirm" style={{ ...card, borderColor: TONE.warn.fg, background: TONE.warn.bg, padding: "0.8rem", ...stack("0.6rem") }}>
          <h2 style={h2}>{ask.change.title}</h2>
          {ask.out.length ? (
            <>
              <p style={{ ...muted, color: tokens.text }}><strong>{ask.out.length === 1 ? "תיקון אחד שמחכה יישלח" : `${ask.out.length} תיקונים שמחכים יישלחו`} לרווחית בדקות הקרובות:</strong></p>
              <ul style={{ margin: 0, paddingInlineStart: "1.1rem", maxHeight: 260, overflowY: "auto" }}>
                {ask.out.map((c) => <li key={c.id} style={{ ...muted, overflowWrap: "anywhere" }}>{c.kind === "new" ? "הצעה חדשה" : `תיקון להצעה ${c.source_number}`} · {c.customer_name} · {c.total_nis === null ? "" : ils(c.total_nis)} · {approvedBy(c.approved_name)}</li>)}
              </ul>
            </>
          ) : <p style={{ ...muted, color: tokens.text }}>אין תיקונים מחכים שיישלחו בגלל השינוי הזה.</p>}
          <div style={row}>
            <button type="button" data-testid="q-settings-yes" disabled={busy} onClick={() => void save(ask.change)} style={{ ...smallBtn, minHeight: 50, background: TONE.warn.fg, color: "#fff", border: "none" }}>{busy ? "שומר…" : ask.change.confirm}</button>
            <button type="button" disabled={busy} onClick={() => setAsk(null)} style={{ ...smallBtn, minHeight: 50 }}>לא לשנות</button>
          </div>
        </section>
      )}
      </div>

      <section aria-label="שליחה לרווחית" style={{ ...card, padding: "0.8rem", ...stack("0.6rem") }}>
        <h2 style={h2}>שליחה לרווחית</h2>
        <span style={row}><Pill tone={s.writes_enabled ? "ok" : "warn"}>{s.writes_enabled ? "דולקת" : "כבויה"}</Pill></span>
        {sending?.env_off && <Notice tone="warn">השליחה כבויה גם במתג של השרת. כל עוד הוא כבוי, שום דבר לא יישלח.</Notice>}
        <p style={muted}>כשהשליחה דולקת, תיקון מאושר יוצר ברווחית הצעה חדשה ומבטל את הישנה.</p>
        {s.writes_enabled
          ? <button type="button" data-testid="q-writes-off" disabled={busy} onClick={() => void change({ title: "", confirm: "", next: { ...s, writes_enabled: false }, args: { writes_enabled: false } }, false)} style={{ ...smallBtn, minHeight: 50, background: TONE.bad.fg, color: "#fff", border: "none" }}>כיבוי השליחה</button>
          : <button type="button" data-testid="q-writes-on" disabled={busy} onClick={() => void change({ title: "להדליק את השליחה לרווחית?", confirm: "כן, להדליק", next: { ...s, writes_enabled: true }, args: { writes_enabled: true } }, true)} style={{ ...smallBtn, minHeight: 50 }}>הדלקת השליחה</button>}
      </section>

      <section aria-label="אישור מנהל" style={{ ...card, padding: "0.8rem", ...stack("0.6rem") }}>
        <h2 style={h2}>אישור מנהל</h2>
        <div role="group" aria-label="אישור מנהל" style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "0.4rem" }}>
          <button type="button" data-testid="q-approval-on" aria-pressed={s.approval_required} disabled={busy} onClick={() => { if (!s.approval_required) void change({ title: "", confirm: "", next: { ...s, approval_required: true }, args: { approval_required: true } }, false); }} style={choiceBtn(s.approval_required, "ok")}>צריך אישור</button>
          <button type="button" data-testid="q-approval-off" aria-pressed={!s.approval_required} disabled={busy} onClick={() => {
            if (s.approval_required && window.confirm("בלי אישור, כל תיקון שעובד שולח יעבור ישר לרווחית. לבטל את הצורך באישור?")) void change({ title: "", confirm: "", next: { ...s, approval_required: false }, args: { approval_required: false } }, false);
          }} style={choiceBtn(!s.approval_required, "warn")}>בלי אישור</button>
        </div>
      </section>

      <section aria-label="לקוחות מותרים" style={{ ...card, padding: "0.8rem", ...stack("0.6rem") }}>
        <h2 style={h2}>לאילו לקוחות מותר לשלוח</h2>
        <div role="group" aria-label="לקוחות מותרים" style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "0.4rem" }}>
          <button type="button" data-testid="q-allow-list" aria-pressed={!all} disabled={busy} onClick={() => { if (all && window.confirm("לעבור לרשימה? עד שתוסיפו לקוחות, לא יישלח כלום.")) setIds([], false, ""); }} style={choiceBtn(!all)}>רק מהרשימה</button>
          <button type="button" data-testid="q-allow-all" aria-pressed={all} disabled={busy} onClick={() => { if (!all) void change({ title: "לאפשר שליחה לכל הלקוחות?", confirm: "כן, לכל הלקוחות", next: { ...s, allowed_customer_ids: null }, args: { allow_all: true } }, true); }} style={choiceBtn(all, "warn")}>כל הלקוחות</button>
        </div>
        {!all && (
          <>
            {!s.allowed_customer_ids!.length && <Notice tone="warn">הרשימה ריקה, ולכן לא נשלח כלום.</Notice>}
            <ul style={{ ...stack("0.4rem"), margin: 0, padding: 0 }}>
              {s.allowed_customer_ids!.map((id) => (
                <li key={id} data-testid={`q-allowed-${id}`} style={{ ...row, listStyle: "none", justifyContent: "space-between", flexWrap: "nowrap" }}>
                  <span style={{ ...muted, color: tokens.text, minWidth: 0, overflowWrap: "anywhere" }}>{names[id] ? `${names[id]} · ` : ""}לקוח {id}</span>
                  <button type="button" disabled={busy} aria-label={`הסרת לקוח ${id}`} onClick={() => setIds(s.allowed_customer_ids!.filter((x) => x !== id), false, "")} style={{ ...smallBtn, flex: "0 0 auto" }}>הסרה</button>
                </li>
              ))}
            </ul>
            <CustomerPicker label="הוספת לקוח לרשימה" exclude={s.allowed_customer_ids!} onPick={(c) => {
              setNames((n) => ({ ...n, [c.rivhit_id]: c.name }));
              setIds([...s.allowed_customer_ids!, c.rivhit_id], true, `לאפשר שליחה ל${c.name}?`);
            }} />
          </>
        )}
      </section>

      <Access />
    </div>
  );
}

/** How the person signs in. An account opened by phone has an address made up by the site, which nobody may see: t501234567@… */
const loginOf = (m: TeamRow) => (m.email && isPhoneLoginEmail(m.email) ? `0${m.email.slice(1).split("@")[0]}` : m.email);

function Access() {
  const [team, setTeam] = useState<TeamRow[] | null>(null);
  /** name: how the person is written in approvals and in the history. Undefined = just changed here. */
  const [levels, setLevels] = useState<Record<string, { level: "worker" | "approver"; name?: string | null } | undefined>>({});
  const [err, setErr] = useState("");
  const [no, setNo] = useState(0);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState("");
  const [said, setSaid] = useState<{ ok: boolean; text: string; link?: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.all([fetchTeam(), fetchAccessList()]).then(([t, a]) => {
      if (!live) return;
      const bad = !t.ok ? t.err : !a.ok ? a.err : null;
      if (bad || !t.ok || !a.ok) { setErr(quoteErrorText(bad!)); return; }
      setErr("");
      setTeam(t.data);
      setLevels(Object.fromEntries(a.data.map((x) => [x.user_id, { level: x.level, name: x.name }])));
    });
    return () => { live = false; };
  }, [no]);

  const words = useMemo(() => normalizeHe(q).split(" ").filter(Boolean), [q]);
  const nameOf = (m: TeamRow) => m.full_name || m.business_name || loginOf(m) || "ללא שם";
  // Customers are in this list too: they show up only in a search, never by themselves.
  const shown = (team ?? []).filter((m) => {
    if (!words.length) return !!levels[m.user_id] || !!m.level;
    const h = normalizeHe([m.full_name, m.business_name, loginOf(m)].filter(Boolean).join(" "));
    return words.every((w) => h.includes(w));
  }).slice(0, 50);

  const link = useCallback(() => `${window.location.origin}${window.location.pathname}`, []);
  const set = async (m: TeamRow, level: Level) => {
    const was: Level = levels[m.user_id]?.level ?? "none";
    if (busy || was === level) return;
    const isNewPerson = was === "none", to = nameOf(m).replace(/^(?=\d)/, "-"); // "לדנה", "ל-0501234567"
    const text = level === "none" ? (isManagerTier(m.level) ? `להסיר את ההרשאה האישית של ${nameOf(m)}? הרשאת המנהל נשארת, ולכן ההצעות ימשיכו להופיע.` : `להסיר את הגישה של ${nameOf(m)} להצעות המחיר?`)
      : level === "approver" ? `לתת ל${to} הרשאת מאשר? ההרשאה מאפשרת לאשר תיקונים, לשנות מחירים ולעצור את השליחה.`
      : `לתת ל${to} גישת עובד? הגישה מראה את הצעות המחיר של כל הלקוחות, כולל המחירים.`;
    if (!window.confirm(text)) return;
    setBusy(m.user_id);
    setSaid(null);
    const r = await setAccess(m.user_id, level);
    setBusy("");
    if (!r.ok) { setSaid({ ok: false, text: `לא נשמר. ${quoteErrorText(r.err)}` }); return; }
    setLevels((o) => { const n = { ...o }; if (level === "none") delete n[m.user_id]; else n[m.user_id] = { level }; return n; });
    setSaid({ ok: true, text: level === "none" ? (isManagerTier(m.level) ? `ההרשאה האישית של ${nameOf(m)} הוסרה.` : `הגישה של ${nameOf(m)} הוסרה.`) : `${nameOf(m)}: ${LEVEL_HE[level]}.`, link: isNewPerson });
  };
  const [copied, setCopied] = useState(false);
  // The answer stands above the list, and the person may be far down in it.
  const answer = useRef<HTMLDivElement | null>(null);
  useEffect(() => { if (said) answer.current?.scrollIntoView({ block: "nearest" }); }, [said]);

  return (
    <section aria-label="מי יכול להיכנס" data-testid="q-access" style={{ ...card, padding: "0.8rem", ...stack("0.6rem") }}>
      <h2 style={h2}>מי יכול להיכנס</h2>
      <p style={muted}><strong>עובד:</strong> רואה הצעות, מלקט ומכין תיקונים. <strong>מאשר:</strong> גם מאשר, משנה מחירים ועוצר שליחה. מנהלים יכולים הכול, חוץ מההגדרות.</p>
      <input type="search" data-testid="q-access-search" aria-label="חיפוש אדם" value={q} onChange={(e) => setQ(e.target.value)} placeholder="חיפוש לפי שם או אימייל" autoComplete="off" style={field} />
      {err && <ErrorBox text={err} onRetry={() => { setErr(""); setNo((n) => n + 1); }} />}
      {said && <div ref={answer} style={{ scrollMargin: "110px 0 16px" }}>
        <Notice tone={said.ok ? "ok" : "bad"} alert={!said.ok}>
          {said.text}
          {said.link && (
            <span style={{ display: "grid", gap: "0.35rem", marginTop: "0.35rem", color: tokens.text }}>
              <span>&quot;הצעות מחיר&quot; יופיע בתפריט אחרי סגירה ופתיחה של האתר. אפשר גם לשלוח את הקישור הזה.</span>
              <bdi dir="ltr" style={{ overflowWrap: "anywhere" }}>{link()}</bdi>
              <button type="button" onClick={() => { void navigator.clipboard?.writeText(link()).then(() => setCopied(true), () => undefined); }} style={{ ...smallBtn, justifySelf: "start" }}>{copied ? "הועתק" : "העתקת הקישור"}</button>
            </span>
          )}
        </Notice>
      </div>}
      {!team && !err && <p role="status" style={muted}>טוען…</p>}
      {team && !shown.length && <p style={muted}>{words.length ? "לא נמצא אף אחד." : "עוד אין מי שקיבל גישה. חפשו אדם כדי להוסיף."}</p>}
      <ul style={{ ...stack("0.5rem"), margin: 0, padding: 0 }}>
        {shown.map((m) => {
          const own = levels[m.user_id];
          const now: Level = own?.level ?? "none";
          const shownAs = own && own.name !== undefined && normalizeHe(own.name ?? "") !== normalizeHe(m.full_name || m.business_name || "") ? own.name || "ללא שם" : null;
          return (
            <li key={m.user_id} data-testid={`q-person-${m.user_id}`} style={{ listStyle: "none", border: `1px solid ${tokens.border}`, borderRadius: 12, padding: "0.6rem 0.7rem", ...stack("0.4rem") }}>
              <span style={{ minWidth: 0 }}>
                <strong style={{ fontFamily: tokens.assistant, color: tokens.text, overflowWrap: "anywhere" }}>{nameOf(m)}</strong>
                {loginOf(m) && <span style={{ ...muted, display: "block", overflowWrap: "anywhere" }}><bdi dir="ltr">{loginOf(m)}</bdi></span>}
                {shownAs && <span style={{ ...muted, display: "block", overflowWrap: "anywhere" }}>השם באישורים ובהיסטוריה: <strong>{shownAs}</strong></span>}
              </span>
              {isManagerTier(m.level) ? (
                <span style={row}>
                  <Pill tone="ok">{m.level === "owner" ? "בעלים: הכול" : "מנהל: הכול חוץ מהגדרות"}</Pill>
                  {now !== "none" && <button type="button" data-testid="q-own-level" disabled={busy !== ""} onClick={() => void set(m, "none")} style={smallBtn}>הסרת הרשאה אישית: {LEVEL_HE[now]}</button>}
                </span>
              ) : (
                <div role="group" aria-label={`גישה של ${nameOf(m)}`} style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "0.35rem" }}>
                  {(["worker", "approver", "none"] as const).map((l) => (
                    <button key={l} type="button" aria-pressed={now === l} disabled={busy !== ""} onClick={() => void set(m, l)} style={choiceBtn(now === l, l === "none" ? "neutral" : "ok")}>{busy === m.user_id ? "…" : LEVEL_HE[l]}</button>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
