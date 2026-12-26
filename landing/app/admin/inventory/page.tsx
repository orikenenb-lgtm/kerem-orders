"use client";

// Manager screen: ספירת מלאי (stock count). Contract: docs/inventory/CONTRACT.md.
//
// One static route, /admin/inventory/, with its views in the query string:
//   (none)                       start: new count / continue / previous counts
//   ?count=<id>&view=count       scan → quantity → save and continue
//   ?count=<id>&view=items       the counted lines (edit / delete while draft)
//   ?count=<id>&view=review      differences, approve once, sync status
//   ?count=<id>&view=history     inventory_events for the count
// The query is read with useSyncExternalStore (no Suspense, no setState in an
// effect) and changed with history.pushState, so the back button works.
//
// Access: the guard below opens the screen to every staff level with `view`
// (supabase/2026-11-staff-access.sql) and hides each action the level may not
// use, but what really protects the data is the database: SELECT on every
// inventory table needs inv_can('view') and every write is an inv_can()-checked
// RPC or the inventory-sync function.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import SiteHeader from "../../components/SiteHeader";
import { useAuth } from "../../../lib/auth";
import { tokens } from "../../../lib/ui";
import { featureFlags } from "../../../lib/featureFlags";
import { countedHe, countStatusLabel, formatWhen, normalizeCode, rpcErrorText, type RpcError } from "../../../lib/inventory";
import { FreshList } from "../components/freshList";
import { startSyncRunner } from "./syncRunner";
import { fetchCount, fetchLines, fetchSettings, infoOf, infoStore, invokeSync, type Count, type Line, type Settings, type SyncInfo } from "./components/api";
import StartView from "./components/StartView";
import BackendMissing from "./components/BackendMissing";
import CountView from "./components/CountView";
import ItemsView from "./components/ItemsView";
import ReviewView from "./components/ReviewView";
import HistoryView from "./components/HistoryView";
import { SCAN_MISSED, useWedge } from "./components/WedgeInput";
import { msgStyle, note, pill, secondaryBtn, WARN } from "./components/styles";
import { toLogin } from "../../../lib/wanted";

const ff = featureFlags.ff_inventory_count;
const ffFast = featureFlags.ff_staff_fast;
const NAV_EVT = "kt-inv-nav";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VIEWS = ["count", "items", "review", "history"] as const;
type View = (typeof VIEWS)[number];

function subscribe(cb: () => void) {
  window.addEventListener("popstate", cb);
  window.addEventListener(NAV_EVT, cb);
  return () => {
    window.removeEventListener("popstate", cb);
    window.removeEventListener(NAV_EVT, cb);
  };
}
const getSearch = () => window.location.search;
const getServerSearch = () => "";

function navigate(p: { count?: string | null; view?: View | null; product?: string | null; scan?: string | null }) {
  const qs = new URLSearchParams();
  if (p.count) qs.set("count", p.count);
  if (p.count && p.view) qs.set("view", p.view);
  if (p.count && p.product) qs.set("product", p.product);
  if (p.count && p.scan) qs.set("scan", p.scan);
  const s = qs.toString();
  window.history.pushState(null, "", s ? `?${s}` : window.location.pathname);
  window.dispatchEvent(new Event(NAV_EVT));
  window.scrollTo({ top: 0 });
}
/** The item or the code in the address was used: a refresh of the page does not open it again. */
const forgetArrival = (count: string) => window.history.replaceState(null, "", `?count=${count}&view=count`);

/** The last answer of `status`: which mode the server is in changes once in months, not between two screens. */
let status: { info: SyncInfo; at: number } | null = null;
const STATUS_MS = 5 * 60_000;
const knownStatus = () => (ffFast && status && performance.now() - status.at < STATUS_MS ? status.info : null);

export default function InventoryPage() {
  const router = useRouter();
  const { session, isManager, staff, loading, confirmed } = useAuth();
  // Every staff level may open the screen (view); what each one may DO is
  // mirrored per button below. The database checks the same (inv_can()).
  const canView = !!staff?.view;
  const allowed = !loading && !!session && canView && ff;

  useEffect(() => {
    if (loading) return;
    if (!session) toLogin(router);
    // Whoever had no access on his last visit may have it now: he is sent away only by the server's answer.
    else if ((!canView && confirmed) || !ff) router.replace(isManager ? "/admin" : "/catalog");
  }, [loading, session, isManager, canView, confirmed, router]);

  const search = useSyncExternalStore(subscribe, getSearch, getServerSearch);
  const params = new URLSearchParams(search);
  const rawCount = params.get("count");
  const countId = rawCount && UUID.test(rawCount) ? rawCount : null;
  const rawView = params.get("view") as View | null;
  const view: View = rawView && (VIEWS as readonly string[]).includes(rawView) ? rawView : "count";
  const rawProduct = params.get("product");
  const productParam = rawProduct && UUID.test(rawProduct) ? rawProduct : null;
  const rawScan = params.get("scan");
  const scanParam = rawScan && /^[0-9A-Za-z-]{1,32}$/.test(rawScan) ? rawScan : null;

  // Finish the Rivhit update of approved counts in the background (people with approve access only).
  const canSyncInBackground = allowed && !!staff?.approve;
  useEffect(() => {
    if (!canSyncInBackground) return;
    return startSyncRunner();
  }, [canSyncInBackground]);

  const [sync, setSync] = useState<SyncInfo | null>(knownStatus);
  const [syncState, setSyncState] = useState<"loading" | "ok" | "unknown" | "missing">(() => (knownStatus() ? "ok" : "loading"));
  useEffect(() => {
    if (!allowed || knownStatus()) return;
    let live = true;
    const ask = () => void invokeSync<SyncInfo>({ action: "status" }).then((r) => {
      if (r.ok && r.data && Array.isArray(r.data.storages)) status = { info: r.data, at: performance.now() };
      if (!live) return;
      if (r.ok && r.data && Array.isArray(r.data.storages)) { setSync(r.data); setSyncState("ok"); }
      else setSyncState(!r.ok && r.err.kind === "missing_backend" ? "missing" : "unknown");
    });
    // The list is asked for first: the first request of a page is the fastest one.
    const t = ffFast ? setTimeout(ask, 0) : ask();
    return () => { live = false; if (t) clearTimeout(t); };
  }, [allowed]);

  /** What the count that was just opened by a scan in another one says first. */
  const [hello, setHello] = useState<Hello>(null);

  if (!allowed && !(ffFast && ff)) return null;
  const access: Access | null = allowed && staff ? { count: staff.count, approve: staff.approve, manage: staff.manage, cost: staff.cost, report: staff.report } : null;

  return (
    <>
      <SiteHeader />
      <main id="main-content" tabIndex={-1} style={{ maxWidth: 1000, margin: "0 auto", padding: "clamp(1rem,4vw,2.5rem) clamp(0.9rem,4vw,2.5rem) 5rem", boxSizing: "border-box", overflowX: "clip" }}>
        {/* On the first screen of a worker it would only say the title twice. */}
        {(isManager || countId) && (
          <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, display: "flex", alignItems: "center", gap: "0.3rem", marginTop: "-0.8rem" }}>
            {isManager && <><Link href="/admin/?tab=products" style={crumb}>ניהול</Link><span aria-hidden="true">·</span></>}
            {countId ? (
              <a href="?" onClick={(e) => { e.preventDefault(); navigate({}); }} style={crumb}>ספירת מלאי</a>
            ) : "ספירת מלאי"}
          </div>
        )}
        <h1 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "clamp(1.5rem,4vw,2.2rem)", color: tokens.text, margin: "0 0 0.6rem" }}>ספירת מלאי</h1>

        {syncState === "ok" && sync?.mode === "simulation" && (
          <p role="note" data-testid="inv-sim-banner" style={{ ...msgStyle(true), color: WARN, background: "rgba(180,83,9,0.07)", borderColor: "rgba(180,83,9,0.35)", marginBottom: "0.9rem" }}>
            <strong>מצב סימולציה</strong> — אפשר לספור ולאשר, אבל שום דבר לא נכתב ברווחית (לא מסמכים ולא מלאי).
          </p>
        )}
        {syncState === "ok" && sync?.mode === "live" && (
          <p role="note" style={{ ...note, marginBottom: "0.9rem", color: tokens.body }}>
            {LIVE_TEXT}
          </p>
        )}
        {/* Its place is kept, so the list does not jump when the answer comes. */}
        {ffFast && syncState === "loading" && <p aria-hidden="true" style={{ ...note, marginBottom: "0.9rem", visibility: "hidden" }}>{LIVE_TEXT}</p>}

        {access && !access.count && (
          <p role="note" data-testid="inv-readonly" style={{ ...note, marginBottom: "0.9rem", color: tokens.body }}>
            צפייה בלבד: אפשר לראות ספירות, רשימות והיסטוריה — בלי לשנות כלום.
          </p>
        )}

        {!access ? <p role="status" style={note}>טוען…</p> : countId ? (
          <Workspace key={countId} countId={countId} view={view} productParam={productParam} scanParam={scanParam} access={access}
            hello={hello?.count === countId ? hello : null} onHello={setHello}
            simulationHint={syncState === "ok" ? sync?.mode === "simulation" : null} syncUnknown={syncState === "unknown" || syncState === "missing"} />
        ) : (
          <StartView sync={sync} syncState={syncState} onOpen={(id, at) => navigate({ count: id, view: at ?? "count" })}
            canOpen={access.count} canExport={access.report} />
        )}
      </main>
    </>
  );
}

/** A finger high. */
const crumb: React.CSSProperties = { color: tokens.accent, textDecoration: "none", display: "inline-flex", alignItems: "center", minHeight: 44, paddingInline: "0.25rem", marginInline: "-0.25rem" };
const LIVE_TEXT = "מצב אמת: אישור ספירה מעדכן את המלאי ברווחית — רק לפריטים שנספרו.";

type Hello = { count: string; ok: boolean; text: string } | null;
/** What the signed-in staff member may do here (from my_staff_access). */
type Access = { count: boolean; approve: boolean; manage: boolean; cost: boolean; report: boolean };

function Workspace({ countId, view, productParam, scanParam, simulationHint, syncUnknown, access, hello, onHello }: {
  access: Access;
  hello: Hello;
  onHello: (h: Hello) => void;
  countId: string;
  view: View;
  productParam: string | null;
  scanParam: string | null;
  simulationHint: boolean | null;
  syncUnknown: boolean;
}) {
  const [count, setCount] = useState<Count | null>(null);
  const [rows, setRows] = useState<Line[]>([]);
  const [settings, setSettings] = useState<Settings>({ highlight_abs_diff: 20, rivhit_writes_enabled: false });
  const [state, setState] = useState<"loading" | "ok" | "missing" | "error" | "nobackend">("loading");
  const [err, setErr] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const [list] = useState(() => new FreshList<Line>());

  // The lines come first and their categories follow; what is not known yet stays undefined.
  const infoNo = useSyncExternalStore(infoStore.subscribe, infoStore.no, infoStore.no);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- infoNo stands for what infoOf() answers
  const lines = useMemo(() => (ffFast ? rows.map((l) => ({ ...l, products: infoOf(l.product_id) })) : rows), [rows, infoNo]);

  useEffect(() => {
    let live = true;
    const no = list.begin();
    void Promise.all([fetchCount(countId), fetchLines(countId, false), fetchSettings()]).then(([c, l, s]) => {
      if (!live) return;
      setSettings(s);
      if (!c.ok || !l.ok) {
        const e: RpcError = !c.ok ? c.err : (l as { ok: false; err: RpcError }).err;
        if (e.kind === "missing_backend") { setState("nobackend"); return; }
        setErr(rpcErrorText(e));
        setState("error");
        return;
      }
      if (!c.data) { setState("missing"); return; }
      setCount(c.data);
      setRows(list.take(no, l.data) ?? l.data);
      setState("ok");
    });
    return () => { live = false; };
  }, [countId, reloadKey, list]);

  /** Refresh the count and its lines (or take lines just fetched). Returns the lines. */
  const reload = useCallback(async (fresh?: Line[], countFirst = false): Promise<Line[] | null> => {
    const no = list.begin();
    const version = fetchCount(countId);
    // Before an approval the lines are asked for after the version: read side by side, or once more by the library, it can be newer than they are (R4).
    if (countFirst) await version;
    const [c, l] = await Promise.all([version, fresh ? Promise.resolve({ ok: true as const, data: fresh }) : fetchLines(countId)]);
    if (!mountedRef.current) return null;
    const data = !l.ok ? null : ffFast ? list.take(no, l.data) : l.data;
    if (l.ok && !data) return null; // a later read is already on the screen
    // The version that he approves belongs to the lines on the screen: without them it does not move (R4).
    if (c.ok && c.data && l.ok) setCount(c.data);
    if (data) setRows(data);
    return data;
  }, [countId, list]);
  const reloadToApprove = useCallback(() => reload(undefined, true), [reload]);
  /** The server confirmed this change of the lines: show it now, the whole list is read again behind. */
  const confirm = useCallback((change: (all: Line[]) => Line[]) => { list.confirm(change); setRows(change); }, [list]);

  // He has pressed "המשך ספירה" and pulls the trigger at once: the code waits in the address until the count is here.
  const again = () => { if (!hello?.text.includes(SCAN_MISSED)) onHello({ count: countId, ok: false, text: `${hello?.text ?? ""} ${SCAN_MISSED}`.trim() }); };
  useWedge((raw) => {
    const code = normalizeCode(raw);
    if (code.ok && code.code === scanParam) return;
    // No code, or another item is on its way already: this box he scans again.
    if (!code.ok || productParam || scanParam) { again(); return; }
    window.history.replaceState(null, "", `?count=${countId}&view=count&scan=${code.code}`);
    window.dispatchEvent(new Event(NAV_EVT));
  }, again, state === "loading" && view === "count");

  if (state === "loading") return <p role="status" style={note}>טוען את הספירה…</p>;
  if (state === "nobackend") return <BackendMissing />;
  if (state === "missing") {
    return (
      <div role="alert" style={msgStyle(false)}>
        הספירה לא נמצאה. <a href="?" onClick={(e) => { e.preventDefault(); navigate({}); }} style={{ color: tokens.accent }}>חזרה לספירת מלאי</a>
      </div>
    );
  }
  if (state === "error" || !count) {
    return (
      <div role="alert" style={{ ...msgStyle(false), display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ flex: 1 }}>טעינת הספירה נכשלה. {err}</span>
        <button type="button" onClick={() => { setState("loading"); setReloadKey((n) => n + 1); }} style={{ ...secondaryBtn, minHeight: 44 }}>נסו שוב</button>
      </div>
    );
  }

  const named = !ffFast || lines.every((l) => l.products !== undefined);
  const simulation = count.mode ? count.mode === "simulation" : !!simulationHint;
  // Counted while the server was in the other mode (simulation / live): it never goes on (INV_MODE_MISMATCH), so nothing opens it again.
  const otherMode = !!count.mode && simulationHint !== null && (count.mode === "simulation") !== simulationHint;
  const status = countStatusLabel(count.status, lines.some((l) => l.sync_status === "skipped"));
  const tabs: { v: View; label: string }[] = [
    { v: "count", label: "ספירה" },
    { v: "items", label: `רשימה (${lines.length.toLocaleString("he-IL")})` },
    { v: "review", label: count.status !== "draft" ? "סיכום ומצב" : access.approve ? "סיכום ואישור" : "סיכום" },
    { v: "history", label: "היסטוריה" },
  ];
  /** A scan outside the count screen: its item opens there. Otherwise the answer is why not: a count that was approved is not opened again by the way. */
  const scanTo = (raw: string): string | null => {
    if (!access.count) return "אין לכם הרשאה לספור.";
    if (count.status === "cancelled") return "הספירה הזאת בוטלה. כדי לספור פותחים ספירה חדשה.";
    if (count.status !== "draft") return "הספירה הזאת כבר לא פתוחה. כדי לספור עוד פריט עברו למסך ״ספירה״ וסרקו שם.";
    const code = normalizeCode(raw);
    if (!code.ok) return code.error;
    navigate({ count: countId, view: "count", scan: code.code });
    return null;
  };

  return (
    <div style={{ display: "grid", gap: "0.9rem" }}>
      <div style={{ display: "flex", gap: "0.5rem", alignItems: "baseline", flexWrap: "wrap", fontFamily: tokens.assistant, fontSize: "0.9rem", color: tokens.body }}>
        <span data-testid="inv-status" style={pill(status)}>{status}</span>
        {count.mode === "simulation" && <span style={pill("טיוטה")}>סימולציה</span>}
        {/* One text: a dot never begins a line, and a long word breaks. */}
        <span style={{ flex: "1 1 200px", minWidth: 0, overflowWrap: "anywhere" }}>{[`נפתחה ${formatWhen(count.created_at)}`, count.storage_name, count.note].filter(Boolean).join("\u00A0· ")}</span>
      </div>
      <div data-testid="inv-counter" aria-live="polite" style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>
        {countedHe(lines.length)}
      </div>
      {syncUnknown && <p role="note" style={note}>מצב העדכון לרווחית לא ידוע כרגע (השירות לא ענה). אפשר להמשיך לספור.</p>}

      <nav aria-label="מסכי הספירה" style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: "0.35rem" }}>
        {tabs.map((t) => (
          <button key={t.v} type="button" aria-current={view === t.v ? "page" : undefined} onClick={() => navigate({ count: countId, view: t.v })}
            style={{
              minHeight: 48, borderRadius: 12, padding: "0.3rem 0.25rem", cursor: "pointer", fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.86rem", lineHeight: 1.2,
              border: view === t.v ? `2px solid ${tokens.accent}` : `1px solid ${tokens.border}`,
              background: view === t.v ? "rgba(198,75,0,0.08)" : "#fff", color: view === t.v ? tokens.accent : tokens.body,
            }}>
            {t.label}
          </button>
        ))}
      </nav>

      {view === "count" && (
        <CountView count={count} lines={lines} simulation={simulation} onLinesChanged={reload} onConfirmed={confirm} initialProductId={productParam}
          initialScan={scanParam} hello={hello} onArrived={() => { forgetArrival(countId); onHello(null); }} canReopen={access.approve && !otherMode}
          onNewCount={(id, next, said) => { onHello({ count: id, ...said }); navigate({ count: id, view: "count", ...next }); }}
          canWrite={access.count} canManage={access.manage} showCost={access.cost} />
      )}
      {/* Both are in the order of the categories. */}
      {(view === "items" || view === "review") && !named && <p role="status" style={note}>טוען את הספירה…</p>}
      {view === "items" && named && <ItemsView count={count} lines={lines} onReload={reload} onConfirmed={confirm} onScan={scanTo} canWrite={access.count} canExport={access.report} />}
      {view === "review" && named && (
        <ReviewView count={count} lines={lines} settings={settings} simulation={simulation} onReload={reloadToApprove}
          onRecount={(pid) => navigate({ count: countId, view: "count", product: pid })}
          onReopened={() => navigate({ count: countId, view: "count" })}
          onCancelled={() => navigate({})} onScan={scanTo}
          canApprove={access.approve} mayReopen={!otherMode} canCount={access.count} canExport={access.report} />
      )}
      {view === "history" && <HistoryView countId={countId} lines={lines} onScan={scanTo} />}
    </div>
  );
}
