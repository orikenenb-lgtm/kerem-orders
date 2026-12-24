"use client";

// The first screen (search and list) and "התיקונים שלי".

import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { ils, tokens } from "../../../../lib/ui";
import { featureFlags } from "../../../../lib/featureFlags";
import { formatWhen } from "../../../../lib/inventory";
import { readLast, saveLast } from "../../../../lib/lastAnswer";
import {
  countHe, formatQuoteDate, listQueues, openPairText, quoteErrorText, unsentDrafts, type Correction, type QuoteError, type QuoteFilter, type QuoteResult, type QuoteRow, type Unsent,
} from "../../../../lib/quotes";
import { draftsOnDevice, marksOnDevice } from "../../../../lib/quotesDevice";
import { seesQuotes, whenWiped } from "../../../../lib/identity";
import { askSoon, lastSoon, openedAt } from "../../components/headStart";
import {
  browserStorage, cancelCorrection, fetchCorrection, fetchDetails, fetchMine, getPickStore, MAX_ROWS, openMine, overHere, PAGE_SIZE, refreshList, reopenCorrection, searchQuotes, type Navigate, type ViewProps,
} from "./api";
import { CorrectionPill, ErrorBox, notAllowedText, Notice, PickPill, Pill } from "./StatusBits";
import { bigBtn, card, choiceBtn, field, labelStyle, muted, row, smallBtn, stack, TONE } from "./styles";

const ffFast = featureFlags.ff_staff_fast;
const FILTERS: { v: QuoteFilter; label: string }[] = [
  { v: "open", label: "פתוחות" }, { v: "picking", label: "בליקוט" }, { v: "picked", label: "לוקטו" }, { v: "cancelled", label: "בוטלו" }, { v: "all", label: "הכול" },
];
type Params = { q: string; from: string; to: string; filter: QuoteFilter };
const START: Params = { q: "", from: "", to: "", filter: "open" };
/** Kept while the page is open: "back" from a quote returns to the same list. */
let last: { params: Params; rows: QuoteRow[]; more: boolean } | null = null;
whenWiped(() => { last = null; });
const keyOf = (p: Params) => JSON.stringify([p.q.trim(), p.from, p.to, p.filter]);
/** The same list and the same corrections on the next visit, under these names (lib/lastAnswer.ts). */
const LAST_LIST = "quotes";
const LAST_MINE = "quotes-mine";
const soon = lastSoon<QuoteRow[]>(LAST_LIST);
const opening = askSoon(
  (who) => seesQuotes(who.quotes) && openedAt("/admin/quotes", /[?&](q|view)=/),
  () => searchQuotes({ ...START, offset: 0 }));
/** Drawn first when the page opens: what a phone shows without scrolling. The others come right after. */
const FIRST_CARDS = 10;

export default function ListView({ user, navigate, mine }: ViewProps & { mine: readonly Correction[] | null }) {
  const [p, setP] = useState<Params>(last?.params ?? START);
  const [rows, setRows] = useState<QuoteRow[] | null>(() => last?.rows ?? soon.list());
  const [drawAll, setDrawAll] = useState(!ffFast || !!last);
  const [more, setMore] = useState(last?.more ?? false);
  const [err, setErr] = useState<QuoteError | null>(null);
  const [shown, setShown] = useState(last ? keyOf(last.params) : "");
  const [busyMore, setBusyMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [live, setLive] = useState<{ busy: boolean; text: string } | null>(null);
  const [dates, setDates] = useState(!!(last?.params.from || last?.params.to));
  const [reload, setReload] = useState(0);
  /** The rows are from his last visit: to find a quote in and to open it. They stay dim until the server answers. */
  const [old, setOld] = useState(() => !last && !!soon.list());
  /** Only the newest request may fill the list. */
  const seq = useRef(0);

  const key = keyOf(p);
  const first = useRef(true);
  useEffect(() => {
    const my = ++seq.current;
    const opens = first.current;
    first.current = false;
    let on = true;
    // "Back" from a quote, after "עוד הצעות": as many as there were, or the place in the list is lost.
    const back = opens && last && keyOf(last.params) === key && last.rows.length > PAGE_SIZE ? last : null;
    const limit = back ? MAX_ROWS : PAGE_SIZE;
    const ask = () => {
      void (ffFast && opens && !back && key === keyOf(START) ? opening.take() : searchQuotes({ ...p, offset: 0, limit })).then((r) => {
        if (!on || my !== seq.current) return;
        setShown(key);
        if (!r.ok) {
          setErr(r.err);
          // The quotes of another filter under the pressed button would look like the answer.
          if (keyOf(last?.params ?? START) !== key) { setRows(null); setMore(false); }
          return;
        }
        // One answer brings 100 at most. What stood after the last of them stays as it was.
        const at = back && r.data.length === limit ? back.rows.findIndex((x) => x.number === r.data[limit - 1].number) : -1;
        const all = back && at >= 0 ? [...r.data, ...back.rows.slice(at + 1)] : r.data;
        const goesOn = back && at >= 0 ? back.more : r.data.length === limit;
        setErr(null);
        setOld(false);
        setRows(all);
        setMore(goesOn);
        last = { params: p, rows: all, more: goesOn };
        if (key === keyOf(START)) saveLast(LAST_LIST, r.data.slice(0, PAGE_SIZE));
      });
    };
    let t: ReturnType<typeof setTimeout> | undefined;
    if (ffFast && opens) ask(); else t = setTimeout(ask, opens ? 0 : 300);
    return () => { on = false; clearTimeout(t); };
    // `key` stands for everything in `p`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, reload]);

  useEffect(() => {
    if (!ffFast || last || soon.list()) return;
    let on = true;
    void readLast<QuoteRow[]>(LAST_LIST).then((x) => {
      if (!on || !x || last) return; // `last` = the server was faster
      setRows(x.data);
      setOld(true);
    });
    return () => { on = false; };
  }, []);
  useEffect(() => {
    if (drawAll || !rows) return;
    const t = setTimeout(() => setDrawAll(true), 0);
    return () => clearTimeout(t);
  }, [drawAll, rows]);

  const change = (d: Partial<Params>) => { setLive(null); setMsg(null); setP((o) => ({ ...o, ...d })); };
  const loadMore = async () => {
    if (!rows || busyMore) return;
    const my = seq.current;
    setBusyMore(true);
    const r = await searchQuotes({ ...p, offset: rows.length });
    setBusyMore(false);
    if (my !== seq.current) return;
    if (!r.ok) { setMsg({ ok: false, text: quoteErrorText(r.err) }); return; }
    // A quote added meanwhile shifts the pages: never show one twice.
    const have = new Set(rows.map((x) => x.number));
    const all = [...rows, ...r.data.filter((x) => !have.has(x.number))];
    setRows(all);
    setMore(r.data.length === PAGE_SIZE);
    last = { params: p, rows: all, more: r.data.length === PAGE_SIZE };
  };
  const refresh = async () => {
    setRefreshing(true);
    setMsg(null);
    const r = await refreshList();
    setRefreshing(false);
    setMsg(r.ok ? { ok: true, text: "הרשימה עודכנה מרווחית." } : { ok: false, text: quoteErrorText(r.err) });
    if (r.ok) setReload((n) => n + 1);
  };

  const term = p.q.trim();
  const asNumber = /^\d{1,9}$/.test(term) && Number(term) > 0 ? Number(term) : null;
  const loading = shown !== key;
  const offerLive = asNumber !== null && !loading && !!rows && !rows.some((x) => x.number === asNumber);
  const findLive = async (n: number) => {
    setLive({ busy: true, text: "" });
    const r = await fetchDetails(n);
    if (r.ok) { navigate({ q: n }); return; }
    setLive({ busy: false, text: r.err.code === "QUOTE_NOT_FOUND" ? `אין ברווחית הצעה ${n}.` : quoteErrorText(r.err) });
  };

  return (
    <div style={stack("0.75rem")}>
      <WaitingMarks userId={user.id} navigate={navigate} />
      <UnsentDrafts userId={user.id} mine={mine} navigate={navigate} />
      <OthersMarks userId={user.id} />
      <label style={labelStyle} htmlFor="q-search">חיפוש
        <input id="q-search" data-testid="q-search" type="search" value={p.q} onChange={(e) => change({ q: e.target.value })} enterKeyHint="search" autoComplete="off"
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
          placeholder="מספר הצעה, לקוח, טלפון או הערה" style={field} />
      </label>
      <div role="group" aria-label="סינון" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(60px, 1fr))", gap: "0.35rem" }}>
        {FILTERS.map((f) => (
          <button key={f.v} type="button" aria-pressed={p.filter === f.v} onClick={() => change({ filter: f.v })} style={{ ...choiceBtn(p.filter === f.v), fontSize: "0.88rem" }}>{f.label}</button>
        ))}
      </div>
      <div style={row}>
        <button type="button" aria-expanded={dates} onClick={() => { if (dates) change({ from: "", to: "" }); setDates(!dates); }} style={smallBtn}>{dates ? "ביטול תאריכים" : "לפי תאריך"}</button>
        <button type="button" onClick={() => void refresh()} disabled={refreshing} style={smallBtn}>{refreshing ? "מרענן…" : "רענון מרווחית"}</button>
      </div>
      {dates && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "0.5rem" }}>
          <label style={labelStyle}>מתאריך<input type="date" value={p.from} max={p.to || undefined} onChange={(e) => change({ from: e.target.value })} style={{ ...field, minWidth: 0 }} /></label>
          <label style={labelStyle}>עד תאריך<input type="date" value={p.to} min={p.from || undefined} onChange={(e) => change({ to: e.target.value })} style={{ ...field, minWidth: 0 }} /></label>
        </div>
      )}
      {msg && <Notice tone={msg.ok ? "ok" : "bad"} alert={!msg.ok}>{msg.text}</Notice>}
      {err && !loading && <ErrorBox text={quoteErrorText(err)} onRetry={() => { setShown(""); setReload((n) => n + 1); }} />}
      {offerLive && asNumber !== null && !rows?.length && (
        <div style={{ ...card, ...stack("0.5rem") }}>
          <p style={muted}>הצעה {asNumber} לא ברשימה. הצעות מלפני 2025 ומסמכי ביטול נמצאים רק לפי מספר.</p>
          <button type="button" onClick={() => void findLive(asNumber)} disabled={live?.busy} style={bigBtn(!!live?.busy)}>{live?.busy ? "מחפש ברווחית…" : "לחפש ברווחית"}</button>
          {live && !live.busy && <p role="alert" style={muted}>{live.text}</p>}
        </div>
      )}
      <p role="status" style={{ ...muted, minHeight: "1.3em" }}>
        {loading ? "טוען…" : rows && !err ? (rows.length ? (more ? `${rows.length}+ הצעות` : countHe(rows.length, "הצעה אחת", "הצעות")) : "לא נמצאו הצעות.") : ""}
      </p>
      <ul data-testid="q-list" style={{ ...stack("0.6rem"), margin: 0, padding: 0, opacity: loading || old ? 0.6 : 1 }}>
        {(drawAll ? rows : rows?.slice(0, FIRST_CARDS))?.map((x) => <QuoteCard key={x.number} x={x} me={user.name} navigate={navigate} onPress={ffFast ? () => void getPickStore(user, x.number).look() : undefined} />)}
      </ul>
      {more && rows && !loading && <button type="button" onClick={() => void loadMore()} disabled={busyMore} style={{ ...smallBtn, minHeight: 52 }}>{busyMore ? "טוען…" : "עוד הצעות"}</button>}
      {/* A number that only begins like the quotes above: they come first, and this is the way out. */}
      {offerLive && asNumber !== null && !!rows?.length && (
        <div style={stack("0.4rem")}>
          <button type="button" onClick={() => void findLive(asNumber)} disabled={live?.busy} style={{ ...smallBtn, justifySelf: "start" }}>{live?.busy ? "מחפש ברווחית…" : `לחפש ברווחית הצעה שמספרה בדיוק ${asNumber}`}</button>
          {live && !live.busy && <p role="alert" style={muted}>{live.text}</p>}
        </div>
      )}
    </div>
  );
}

/** A real link: long-press and "open in a new tab" work. */
const go = (e: MouseEvent, fn: () => void) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); fn(); };

/** `onPress`: the finger is down, and by the time it is up the quote is on its way. `me`: my own edit lock is no news to me. */
function QuoteCard({ x, me, navigate, onPress }: { x: QuoteRow; me: string; navigate: Navigate; onPress?: () => void }) {
  const pair = openPairText(x);
  return (
    <li style={{ listStyle: "none", minWidth: 0 }}>
      <a href={`?q=${x.number}`} data-testid={`q-card-${x.number}`} onPointerDown={(e) => { if (e.button === 0) onPress?.(); }} onClick={(e) => go(e, () => navigate({ q: x.number }))}
        style={{ ...card, padding: "0.75rem 0.85rem", display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: "0.35rem", textDecoration: "none", color: tokens.text, opacity: x.is_cancelled || x.replaced_by ? 0.75 : 1, ...(pair ? { border: `1px solid ${TONE.bad.fg}`, background: TONE.bad.bg } : {}) }}>
        <span style={{ display: "flex", justifyContent: "space-between", gap: "0.6rem", alignItems: "baseline" }}>
          <strong style={{ fontFamily: tokens.rubik, fontSize: "1.05rem", minWidth: 0, overflowWrap: "anywhere" }}>{x.customer_name || "ללא שם"}</strong>
          <span style={{ fontFamily: tokens.rubik, fontWeight: 700, whiteSpace: "nowrap" }}>{x.amount === null ? "" : ils(x.amount)}</span>
        </span>
        <span style={muted}>הצעה {x.number} · {formatQuoteDate(x.doc_date)}{x.line_count ? ` · ${countHe(x.line_count, "שורה אחת", "שורות")}` : ""}{x.marked_count ? ` · ${x.marked_count === 1 ? "סומנה אחת" : `סומנו ${x.marked_count}`}` : ""}</span>
        {pair && <strong data-testid="q-card-pair" style={{ ...muted, fontWeight: 700, color: TONE.bad.fg }}>{pair}</strong>}
        <span style={{ ...row, gap: "0.35rem" }}>
          <PickPill status={x.pick_status} />
          {x.missing_count > 0 && <Pill tone="bad">{x.missing_count === 1 ? "חסרה שורה אחת" : `חסרות ${x.missing_count} שורות`}</Pill>}
          {x.partial_count > 0 && <Pill tone="warn">{x.partial_count === 1 ? "שורה אחת חלקית" : `${x.partial_count} שורות חלקיות`}</Pill>}
          {x.is_cancelled && <Pill tone="bad">בוטלה</Pill>}
          {x.is_closed && <Pill tone="neutral">סגורה</Pill>}
          {x.replaced_by && <Pill tone="info">הוחלפה ב-{x.replaced_by}</Pill>}
          {x.lock_name && x.lock_name !== me && <Pill tone="warn">בעריכה אצל {x.lock_name}</Pill>}
          {x.open_correction && <Pill tone="info">תיקון פתוח{x.open_correction.created_name ? ` של ${x.open_correction.created_name}` : ""}</Pill>}
        </span>
        {x.note && <span style={{ ...muted, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{x.note}</span>}
      </a>
    </li>
  );
}

/** What the user began and did not send. A phone's "back" leaves the editor
 *  without a word, and he would believe that it went out. */
export function UnsentDrafts({ userId, mine, navigate, only, number }: { userId: string; mine: readonly Correction[] | null; navigate: Navigate; only?: "device"; number?: number }) {
  const [device] = useState(() => draftsOnDevice(browserStorage()).filter((d) => d.user === userId && (number === undefined || d.number === number)));
  const list = unsentDrafts(device, mine && mine.filter((c) => c.version > (overHere.get(c.id) ?? -1))).filter((d) => !only || device.some((x) => x.id === d.id && x.dirty));
  if (!list.length) return null;
  const to = (d: Unsent) => (d.kind === "new" ? { view: "new" as const } : { q: d.number, view: "edit" as const });
  return (
    <div data-testid="q-unsent" style={stack("0.4rem")}>
      {list.map((d) => (
        <Notice key={d.id} tone="warn">
          <span style={row}>
            <span style={{ flex: "1 1 160px", minWidth: 0 }}>
              <strong>{d.kind === "new" ? `התחלתם להכין הצעה חדשה${d.customer ? ` ל${d.customer}` : ""}, ועוד לא שלחתם אותה.` : `התחלתם לתקן את הצעה ${d.number}, ועוד לא שלחתם את התיקון.`}</strong>
            </span>
            <button type="button" onClick={() => navigate({ ...to(d), ...(mine?.some((c) => c.id === d.id) ? { c: d.id } : {}) })} style={smallBtn}>המשך</button>
          </span>
        </Notice>
      ))}
    </div>
  );
}

/** Marks of another user of this phone. They are his, and only he can send them. */
export function OthersMarks({ userId, number }: { userId: string; number?: number }) {
  const [list] = useState(() => marksOnDevice(browserStorage()).filter((m) => m.user !== userId && (number === undefined || m.number === number)));
  if (!list.length) return null;
  return (
    <div data-testid="q-others-marks" style={stack("0.4rem")}>
      {list.map((m) => (
        <Notice key={`${m.user}:${m.number}`} tone="warn">
          במכשיר הזה יש {countHe(m.waiting, "סימון אחד", "סימונים")} של {m.name || "עובד אחר"} להצעה {m.number}, ש{m.waiting === 1 ? "עוד לא נשלח" : "עוד לא נשלחו"}. כדי לשלוח צריך להתחבר כאן שוב עם המשתמש של {m.name || "אותו עובד"}.
        </Notice>
      ))}
    </div>
  );
}

/** Quotes that still hold marks on this phone, wherever the worker is now. */
function WaitingMarks({ userId, navigate }: { userId: string; navigate: Navigate }) {
  const [list, setList] = useState(() => listQueues(browserStorage(), userId));
  useEffect(() => {
    const t = setInterval(() => setList((old) => {
      const now = listQueues(browserStorage(), userId);
      return JSON.stringify(now) === JSON.stringify(old) ? old : now;
    }), 2000);
    return () => clearInterval(t);
  }, [userId]);
  if (!list.length) return null;
  return (
    <div data-testid="q-waiting-quotes" style={stack("0.4rem")}>
      {list.map((q) => (
        <Notice key={q.number} tone={q.conflicts || q.failed ? "bad" : "warn"}>
          <span style={row}>
            <span style={{ flex: "1 1 160px", minWidth: 0 }}>
              הצעה {q.number}: {[q.waiting - q.conflicts > 0 && `${countHe(q.waiting - q.conflicts, "סימון אחד ממתין", "סימונים ממתינים")} לשליחה`, q.conflicts > 0 && `${countHe(q.conflicts, "סימון אחד מחכה", "סימונים מחכים")} להחלטה שלכם`, q.failed > 0 && `${countHe(q.failed, "סימון אחד לא נשמר", "סימונים לא נשמרו")}`].filter(Boolean).join(", ")}
            </span>
            <button type="button" onClick={() => navigate({ q: q.number })} style={smallBtn}>פתיחה</button>
          </span>
        </Notice>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ mine ---

/** `onRows`: the page counts from them what waits for him, and lists what he has not sent. */
export function MineView({ user, navigate, onRows }: ViewProps & { onRows: (rows: Correction[]) => void }) {
  const [rows, setRows] = useState<Correction[] | null>(null);
  /** From his last visit: what changes something waits for the server's answer. */
  const [old, setOld] = useState(false);
  const [err, setErr] = useState<QuoteError | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ id: string; text: string } | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const take = useCallback((r: QuoteResult<Correction[]>) => {
    if (!r.ok) { setErr(r.err); return; }
    setErr(null);
    setOld(false);
    setRows(r.data);
    // Lines and versions are never shown from memory.
    saveLast(LAST_MINE, r.data.map((c) => ({ ...c, lines: [], version: 0 })));
  }, []);
  const load = useCallback(async () => {
    const r = await fetchMine();
    if (r.ok) onRows(r.data);
    if (alive.current) take(r);
  }, [take, onRows]);
  useEffect(() => {
    let live = true;
    let answered = false;
    void (ffFast ? openMine() : fetchMine()).then((r) => { if (live) { answered = r.ok; take(r); } });
    if (ffFast) void readLast<Correction[]>(LAST_MINE).then((x) => { if (live && !answered && x?.data.length) { setRows(x.data); setOld(true); } });
    return () => { live = false; };
  }, [take]);

  const open = (c: Correction) => {
    if (c.kind === "new") navigate({ view: "new", c: c.id });
    else navigate({ q: c.source_number, view: "edit", c: c.id });
  };
  const fix = async (c: Correction) => {
    setBusy(c.id);
    setMsg(null);
    const fail = (e: QuoteError) => { setBusy(null); setMsg({ id: c.id, text: quoteErrorText(e) }); void load(); };
    if (c.kind === "correction") {
      const g = await fetchCorrection(c.id);
      if (!alive.current) return;
      if (!g.ok) { fail(g.err); return; }
      // Reopening keeps the old base; the edit screen moves the lines first.
      if (g.data.source_changed) { open(c); return; }
    }
    const r = await reopenCorrection(c.id, c.version);
    if (!alive.current) return;
    if (r.ok) open(c); else fail(r.err);
  };
  const cancel = async (c: Correction) => {
    if (!window.confirm(c.kind === "new" ? "לבטל את ההצעה החדשה?" : "לבטל את התיקון?")) return;
    setBusy(c.id);
    setMsg(null);
    const r = await cancelCorrection(c.id, c.version);
    if (!alive.current) return;
    setBusy(null);
    if (!r.ok) setMsg({ id: c.id, text: quoteErrorText(r.err) });
    void load();
  };

  // What is saved on the server as a draft has its own box below; here only what the server does not have.
  const unsent = <UnsentDrafts userId={user.id} mine={old ? null : rows} navigate={navigate} only="device" />;
  if (!rows) return <div style={stack("0.7rem")}>{unsent}{err ? <ErrorBox text={quoteErrorText(err)} onRetry={() => void load()} /> : <p role="status" style={muted}>טוען…</p>}</div>;
  if (!rows.length) return <div style={stack("0.7rem")}>{unsent}<p style={muted}>אין תיקונים שנשמרו או נשלחו ב-30 הימים האחרונים.</p></div>;
  return (
    <div style={stack("0.7rem")}>
      {unsent}
      {err && <ErrorBox text={quoteErrorText(err)} onRetry={() => void load()} />}
      {rows.map((c) => (
        <section key={c.id} data-testid={`q-mine-${c.id}`} aria-label={c.kind === "new" ? "הצעה חדשה" : `תיקון להצעה ${c.source_number}`} style={{ ...card, padding: "0.8rem", ...stack("0.4rem"), opacity: old ? 0.6 : 1 }}>
          <div style={{ ...row, justifyContent: "space-between" }}>
            <strong style={{ fontFamily: tokens.rubik, color: tokens.text }}>{c.kind === "new" ? "הצעה חדשה" : `תיקון להצעה ${c.source_number}`}</strong>
            <CorrectionPill status={c.status} />
          </div>
          <span style={{ ...muted, overflowWrap: "anywhere" }}>{c.customer_name} · {c.total_nis === null ? "" : ils(c.total_nis)} · {formatWhen(c.created_at)}</span>
          {c.status === "rejected" && c.reject_reason && <Notice tone="warn">סיבת ההחזרה: {c.reject_reason}</Notice>}
          {c.two_open && <Notice tone="bad">שתי הצעות פתוחות: {c.source_number ? `${c.source_number} ו-` : ""}{c.new_number}. מנהל צריך לטפל.</Notice>}
          {c.status === "needs_attention" && !c.two_open && <Notice tone="bad">מנהל צריך לטפל {c.kind === "new" ? "בהצעה הזאת" : "בתיקון הזה"}.</Notice>}
          {c.status === "failed" && <Notice tone="bad">השליחה לרווחית נכשלה. לא נוצר מסמך.</Notice>}
          {c.status === "submitted" && c.lines.some((l) => l.price_source === "missing") && <Notice tone="info">יש פריט בלי מחיר. המנהל קובע לו מחיר לפני האישור.</Notice>}
          {c.status === "approved" && !c.customer_allowed && <Notice tone="warn">{notAllowedText(c.kind === "new")}</Notice>}
          {c.new_number && <span style={muted}>מספר ההצעה החדשה: <a href={`?q=${c.new_number}`} onClick={(e) => go(e, () => navigate({ q: c.new_number }))} style={{ color: tokens.accent, fontWeight: 700, display: "inline-flex", alignItems: "center", justifyContent: "center", minWidth: 44, minHeight: 44 }}>{c.new_number}</a></span>}
          {msg?.id === c.id && <Notice tone="bad" alert>{msg.text}</Notice>}
          <div style={row}>
            {c.status === "draft" && <button type="button" onClick={() => open(c)} style={smallBtn}>המשך עריכה</button>}
            {(c.status === "rejected" || c.status === "failed") && <button type="button" disabled={old || busy !== null} onClick={() => void fix(c)} style={smallBtn}>{busy === c.id ? "פותח…" : "לתקן ולשלוח שוב"}</button>}
            {["draft", "submitted", "rejected", "failed"].includes(c.status) && <button type="button" disabled={old || busy !== null} onClick={() => void cancel(c)} style={smallBtn}>{c.kind === "new" ? "ביטול ההצעה" : "ביטול התיקון"}</button>}
            {c.source_number && <button type="button" onClick={() => navigate({ q: c.source_number, old: c.status === "done" })} style={smallBtn}>להצעה {c.source_number}</button>}
          </div>
        </section>
      ))}
      {/* Below the list, so nothing moves when it goes. */}
      {old && !err && <p role="status" style={muted}>טוען…</p>}
    </div>
  );
}
