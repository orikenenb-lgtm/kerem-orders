"use client";

// Start screen: "ספירה חדשה" / "המשך ספירה" / previous counts.
// The warehouse choice appears ONLY when inventory-sync reports more than one
// storage. If the function is unreachable the count opens with no storage
// (null) and a small note says the sync status is unknown.

import { useEffect, useRef, useState } from "react";
import { tokens } from "../../../../lib/ui";
import { featureFlags } from "../../../../lib/featureFlags";
import { readLast, saveLast } from "../../../../lib/lastAnswer";
import { BACKEND_MISSING_TEXT, countStatusLabel, formatWhen, isActiveCount, rpcErrorText, shortId } from "../../../../lib/inventory";
import { parseStaffAccess } from "../../../../lib/staffAccess";
import { askSoon, lastSoon, openedAt } from "../../components/headStart";
import BackendMissing from "./BackendMissing";
import ExportButton from "./ExportButton";
import Said from "./Said";
import { SCAN_MISSED, useQtyBurstGuard, useWedge } from "./WedgeInput";
import { COUNTS_MAX, fetchCounts, openCount, type Count, type SyncInfo } from "./api";
import { bigBtn, card, field, h2, labelStyle, msgStyle, note, pill, secondaryBtn, selStyle, summaryRow } from "./styles";

const ffFast = featureFlags.ff_staff_fast;
const LAST = "inventory-counts";
const soon = lastSoon<Count[]>(LAST);
/** On the first visit too, while the phone still asks who he is: the database gives the list only to the staff. */
const opening = askSoon(
  (who) => (who.phase === "new" || !!parseStaffAccess(who.staff, who.profile?.role === "manager")?.view) && openedAt("/admin/inventory", /[?&]count=/),
  fetchCounts);

export default function StartView({ sync, syncState, onOpen, canOpen = true, canExport = true }: {
  sync: SyncInfo | null;
  syncState: "loading" | "ok" | "unknown" | "missing";
  onOpen: (countId: string, at?: "review") => void;
  /** staff.count — open a new count / continue counting. */
  canOpen?: boolean;
  /** staff.report — Excel exports. */
  canExport?: boolean;
}) {
  const [counts, setCounts] = useState<Count[] | null>(soon.list);
  /** The list is from the last visit: to go on with a count. A new one waits for the server's answer. */
  const [old, setOld] = useState(() => !!soon.list());
  const [loadErr, setLoadErr] = useState("");
  const [noBackend, setNoBackend] = useState(false);
  const [reload, setReload] = useState(0);
  const [storageIdx, setStorageIdx] = useState<string>("");
  const [noteText, setNoteText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; openId?: string } | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  // A scan here never presses the button that he tapped last.
  const [scanned, setScanned] = useState<{ ok: boolean; text: string } | null>(null);
  const openFirst = () => setScanned({ ok: false, text: canOpen ? "כדי לסרוק פתחו קודם ספירה: ״המשך ספירה״ או ״ספירה חדשה״." : "אין לכם הרשאה לספור." });
  useWedge(openFirst, () => setScanned({ ok: false, text: SCAN_MISSED }));
  const noteRef = useRef<HTMLInputElement | null>(null);
  // Nor does it become a part of the note.
  const onNoteKey = useQtyBurstGuard({ getValue: () => noteRef.current?.value ?? noteText, setValue: setNoteText, onBurst: openFirst, onMissed: openFirst, onEnter: () => undefined });

  useEffect(() => {
    let live = true;
    let answered = false;
    void (ffFast && reload === 0 ? opening.take() : fetchCounts()).then((r) => {
      if (!live) return;
      answered = r.ok;
      if (!r.ok && r.err.kind === "missing_backend") { setNoBackend(true); setCounts([]); return; }
      if (!r.ok) { setLoadErr(rpcErrorText(r.err)); setCounts((now) => (ffFast && now) || []); return; }
      setLoadErr("");
      setOld(false);
      setCounts(r.data);
      soon.over();
      saveLast(LAST, r.data.map((c) => ({ ...c, version: 0 })));
    });
    if (ffFast && reload === 0 && !soon.list()) {
      void readLast<Count[]>(LAST).then((x) => { if (live && !answered && x) { setCounts(x.data); setOld(true); } });
    }
    return () => { live = false; };
  }, [reload]);

  const storages = syncState === "ok" ? sync?.storages ?? [] : [];
  const multi = storages.length > 1;
  const chosen = multi ? (storageIdx === "" ? null : storages[Number(storageIdx)] ?? null) : storages[0] ?? null;
  const storageId = chosen?.storage_id ?? null;
  const storageName = chosen?.storage_name ?? null;
  const active = (counts ?? []).filter((c) => isActiveCount(c.status));
  // Only a draft blocks a new count: a count that is being sent to Rivhit keeps updating beside it.
  const blocking = active.find((c) => c.status === "draft" && (c.storage_id ?? 0) === (storageId ?? 0));
  const past = (counts ?? []).filter((c) => !isActiveCount(c.status));

  const start = async () => {
    if (busy || (multi && !chosen)) return;
    setBusy(true);
    setMsg(null);
    const r = await openCount(storageId, storageName, noteText.trim() || null);
    if (!mountedRef.current) return;
    setBusy(false);
    if (r.ok) { onOpen(r.data); return; }
    if (r.err.kind === "active_exists") {
      setMsg({ text: "כבר יש ספירה פתוחה למחסן הזה — ממשיכים אותה במקום לפתוח חדשה.", openId: r.err.countId });
      setReload((n) => n + 1);
      return;
    }
    setMsg({ text: rpcErrorText(r.err) });
  };

  if (noBackend) return <BackendMissing />;
  // Everything here moves down when an open count appears above it: so nothing is drawn before the list.
  if (ffFast && counts === null) return <p role="status" style={note}>טוען…</p>;
  const waiting = counts === null || (old && !loadErr);
  const dim = old ? { opacity: 0.6 } : null;

  return (
    <div style={{ display: "grid", gap: "1.1rem" }}>
      {scanned && <Said m={scanned} />}
      {active.length > 0 && (
        <section aria-label="ספירות פתוחות" style={{ display: "grid", gap: "0.6rem", ...dim }}>
          {active.map((c) => (
            <div key={c.id} style={{ ...card, borderColor: "rgba(198,75,0,0.35)", display: "grid", gap: "0.5rem", minWidth: 0 }}>
              <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
                <strong style={{ fontFamily: tokens.rubik, fontSize: "1.05rem", color: tokens.text }}>{c.status === "draft" ? "ספירה פתוחה" : "ספירה שאושרה"}</strong>
                <span style={pill(countStatusLabel(c.status))}>{countStatusLabel(c.status)}</span>
                {c.mode === "simulation" && <span style={pill("טיוטה")}>סימולציה</span>}
              </div>
              <div style={{ fontFamily: tokens.assistant, fontSize: "0.88rem", color: tokens.body, overflowWrap: "anywhere", minWidth: 0 }}>
                נפתחה {formatWhen(c.created_at)}{c.storage_name ? ` · ${c.storage_name}` : ""}{c.note ? ` · ${c.note}` : ""}
              </div>
              {c.status === "draft"
                ? <button type="button" onClick={() => onOpen(c.id)} style={bigBtn(false)}>{canOpen ? "המשך ספירה" : "צפייה בספירה"}</button>
                : <button type="button" onClick={() => onOpen(c.id, "review")} style={bigBtn(false)}>למצב הספירה</button>}
              {canExport && <ExportButton kind="count" countId={c.id} label="ייצוא הספירה הזאת לאקסל (רק מה שנספר)" />}
            </div>
          ))}
        </section>
      )}

      {canOpen && (
      <section aria-label="ספירה חדשה" style={{ ...card, display: "grid", gap: "0.75rem" }}>
        <h2 style={h2}>ספירה חדשה</h2>
        {syncState === "missing" && (
          <p role="note" style={note}>{BACKEND_MISSING_TEXT} (שירות העדכון לרווחית). אפשר לספור; האישור והעדכון לרווחית יחכו עד שהשירות יותקן.</p>
        )}
        {syncState === "unknown" && (
          <p role="note" style={note}>מצב העדכון לרווחית לא ידוע כרגע (השירות לא ענה). אפשר לספור כרגיל; האישור והעדכון לרווחית יחכו עד שהשירות יחזור.</p>
        )}
        {multi && (
          <label style={labelStyle}>מחסן
            <select value={storageIdx} onChange={(e) => setStorageIdx(e.target.value)} style={{ ...selStyle, minHeight: 48, fontSize: "1rem" }}>
              <option value="">בחרו מחסן…</option>
              {storages.map((s, i) => <option key={`${s.storage_id}-${i}`} value={String(i)}>{s.storage_name}</option>)}
            </select>
          </label>
        )}
        {blocking ? (
          <p style={note}>יש כבר ספירה פתוחה{chosen?.storage_name && multi ? ` ל${chosen.storage_name}` : ""} — ממשיכים אותה (למעלה). אפשר ספירה פתוחה אחת לכל מחסן.</p>
        ) : (
          <>
            <label style={labelStyle}>הערה (לא חובה)
              <input ref={noteRef} value={noteText} onChange={(e) => setNoteText(e.target.value)} onKeyDown={onNoteKey} maxLength={500} autoComplete="off" placeholder="למשל: מדפים 1–4" style={field} />
            </label>
            <button type="button" onClick={() => void start()} disabled={busy || waiting || (multi && !chosen)} style={bigBtn(busy || waiting || (multi && !chosen))}>
              {busy ? "פותח…" : "ספירה חדשה"}
            </button>
          </>
        )}
        {msg && (
          <div role="alert" style={{ ...msgStyle(false), display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ flex: 1, minWidth: 160 }}>{msg.text}</span>
            {msg.openId && <button type="button" onClick={() => onOpen(msg.openId!)} style={{ ...secondaryBtn, minHeight: 44 }}>המשך ספירה</button>}
          </div>
        )}
      </section>
      )}

      {canExport && (
        <section aria-label="ייצוא מלאי" style={{ ...card, display: "grid", gap: "0.5rem" }}>
          <h2 style={h2}>ייצוא לאקסל</h2>
          <p style={note}>
            אקסל של <strong>מה שספרתם</strong> בלבד: {active.length > 0
              ? "בכפתור ״ייצוא הספירה הזאת״ בספירה הפתוחה למעלה, או בתוך הספירה"
              : "פותחים ספירה, מכניסים פריטים, ואז מייצאים מתוך הספירה"} (מסך ״רשימה״ או ״סיכום״). לספירה קודמת — פותחים אותה מהרשימה למטה.
          </p>
          <details>
            <summary data-testid="inv-export-stock-toggle" style={{ ...summaryRow, fontFamily: tokens.assistant, color: tokens.body }}>
              דוח כל המלאי מרווחית (כל המוצרים, לא קשור לספירה)
            </summary>
            <div style={{ display: "grid", gap: "0.4rem", marginTop: "0.4rem" }}>
              <p style={note}>זה דוח של כל המוצרים שיש ברווחית (אלפי שורות), לפי קטגוריה — לא רק מה שספרתם.</p>
              <ExportButton kind="stock" label="ייצוא כל המלאי מרווחית (כל המוצרים)" />
            </div>
          </details>
        </section>
      )}

      <section aria-label="ספירות קודמות" style={{ display: "grid", gap: "0.5rem" }}>
        <h2 style={h2}>ספירות קודמות{old && waiting && <span role="status" style={{ ...note, fontWeight: 400 }}> טוען…</span>}</h2>
        {loadErr && (
          <div role="alert" style={{ ...msgStyle(false), display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ flex: 1 }}>טעינת הספירות נכשלה. {loadErr}</span>
            <button type="button" onClick={() => setReload((n) => n + 1)} style={{ ...secondaryBtn, minHeight: 44 }}>נסו שוב</button>
          </div>
        )}
        {counts === null && <p role="status" style={note}>טוען…</p>}
        {counts && past.length === 0 && !loadErr && <p style={note}>אין עדיין ספירות קודמות.</p>}
        {past.map((c) => (
          <button key={c.id} type="button" onClick={() => onOpen(c.id)}
            style={{ ...card, padding: "0.7rem 0.9rem", minHeight: 56, display: "flex", gap: "0.6rem", alignItems: "center", flexWrap: "wrap", cursor: "pointer", textAlign: "right", width: "100%", ...dim }}>
            <span style={{ flex: 1, minWidth: 150, fontFamily: tokens.assistant, fontSize: "0.92rem", color: tokens.text, overflowWrap: "anywhere" }}>
              {formatWhen(c.created_at)}{c.storage_name ? ` · ${c.storage_name}` : ""}{c.note ? ` · ${c.note}` : ""} <span style={{ color: tokens.dim }} dir="ltr">#{shortId(c.id)}</span>
            </span>
            {c.mode === "simulation" && <span style={pill("טיוטה")}>סימולציה</span>}
            <span style={pill(countStatusLabel(c.status))}>{countStatusLabel(c.status)}</span>
          </button>
        ))}
        {counts?.length === COUNTS_MAX && <p style={note}>מוצגות {COUNTS_MAX} הספירות האחרונות.</p>}
      </section>
    </div>
  );
}
