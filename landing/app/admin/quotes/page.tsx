"use client";

// Price quotes for workers (הצעות מחיר). Contract: docs/quotes/CONTRACT.md.
//
// One static route, /admin/quotes/, with its views in the query string:
//   (none)                       search and list
//   ?q=<number>                  one quote: pick it
//   ?q=<number>&view=edit        correct it
//   ?view=new                    a new quote
//   ?view=mine                   my corrections
//   ?view=approvals              waiting for approval, problems, alerts
//   ?view=settings               owner only
// `&c=<correction id>` opens one correction.
//
// The screens hide what a level may not do, but the protection is in the
// database: every RPC checks quotes_can() and the tables are closed.

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import SiteHeader from "../../components/SiteHeader";
import { useAuth } from "../../../lib/auth";
import { tokens } from "../../../lib/ui";
import { featureFlags } from "../../../lib/featureFlags";
import { listQueues, parseQuoteAccess, quoteErrorText, type QuoteAccess, type QuoteError } from "../../../lib/quotes";
import {
  browserStorage, dropOtherStores, fetchAccess, fetchMine, fetchSending, getPickStore, kickAllStores, syncStoreFromStorage,
  type NavTarget, type QuotesView, type SendingStatus,
} from "./components/api";
import ListView, { MineView } from "./components/ListView";
import QuoteView from "./components/QuoteView";
import EditView from "./components/EditView";
import NewView from "./components/NewView";
import ApprovalsView from "./components/ApprovalsView";
import SettingsView from "./components/SettingsView";
import { ErrorBox, SendingNotice } from "./components/StatusBits";
import { choiceBtn, note, stack } from "./components/styles";

const ff = featureFlags.ff_quotes;
const NAV_EVT = "kt-quotes-nav";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

function hrefOf(to: NavTarget): string {
  const qs = new URLSearchParams();
  if (to.q) qs.set("q", String(to.q));
  if (to.view && to.view !== "quote") qs.set("view", to.view);
  if (to.c) qs.set("c", to.c);
  if (to.from) qs.set("from", String(to.from));
  const s = qs.toString();
  return s ? `?${s}` : window.location.pathname;
}
function navigate(to: NavTarget): void {
  // A replaced quote leaves no entry behind: "back" must not bounce forward again.
  if (to.from) window.history.replaceState(null, "", hrefOf(to));
  else window.history.pushState(null, "", hrefOf(to));
  window.dispatchEvent(new Event(NAV_EVT));
  window.scrollTo({ top: 0 });
}
const positiveInt = (s: string | null): number | null => (s && /^\d{1,9}$/.test(s) && Number(s) > 0 ? Number(s) : null);

type Route = { view: QuotesView | "list"; q: number | null; c: string | null; from: number | null };
function parseRoute(search: string): Route {
  const p = new URLSearchParams(search);
  const q = positiveInt(p.get("q"));
  const raw = p.get("view");
  const c = p.get("c");
  const view: Route["view"] = raw === "new" || raw === "mine" || raw === "approvals" || raw === "settings" ? raw
    : q ? (raw === "edit" ? "edit" : "quote") : "list";
  return { view, q, c: c && UUID.test(c) ? c : null, from: positiveInt(p.get("from")) };
}

const ACCESS_RETRY_MS = 30_000;
const accessKey = (uid: string) => `kt_quotes_access:${uid}`;
function rememberAccess(uid: string, a: QuoteAccess): void {
  try { if (a.view) window.localStorage.setItem(accessKey(uid), JSON.stringify(a)); else window.localStorage.removeItem(accessKey(uid)); } catch { /* storage blocked */ }
}
function lastAccess(uid: string): QuoteAccess | null {
  try {
    const a = parseQuoteAccess(JSON.parse(window.localStorage.getItem(accessKey(uid)) ?? "null"));
    return a.view ? a : null;
  } catch { return null; }
}

export default function QuotesPage() {
  const router = useRouter();
  const { session, profile, isManager, loading } = useAuth();
  const uid = session?.user?.id ?? null;
  const [answer, setAnswer] = useState<{ uid: string; access: QuoteAccess | null; err: QuoteError | null } | null>(null);
  const [tryNo, setTryNo] = useState(0);

  useEffect(() => {
    if (loading) return;
    if (!uid) { router.replace("/login"); return; }
    if (!ff) { router.replace("/catalog"); return; }
    let live = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    const ask = () => setTryNo((n) => n + 1);
    window.addEventListener("online", ask);
    void fetchAccess().then((r) => {
      if (r.ok) rememberAccess(uid, r.data);
      if (!live) return;
      // Without the server, whoever was let in before still reaches his saved
      // marks and drafts. It opens screens only: every answer still comes from the server.
      const access = r.ok ? r.data : r.err.retryable ? lastAccess(uid) : null;
      setAnswer(r.ok || access ? { uid, access, err: null } : { uid, access: null, err: r.err });
      if (!r.ok && access) again = setTimeout(ask, ACCESS_RETRY_MS);
    });
    return () => { live = false; clearTimeout(again); window.removeEventListener("online", ask); };
  }, [loading, uid, router, tryNo]);

  const mine = answer && answer.uid === uid ? answer : null;
  const refused = !!mine?.access && !mine.access.view;
  useEffect(() => { if (refused) router.replace(isManager ? "/admin" : "/catalog"); }, [refused, isManager, router]);

  if (!ff || loading || !uid || refused) return null;
  return (
    <>
      <SiteHeader />
      <main id="main-content" tabIndex={-1} style={{ maxWidth: 900, margin: "0 auto", padding: "clamp(0.8rem,3vw,2rem) clamp(0.7rem,3vw,2rem) 6rem", boxSizing: "border-box", overflowX: "clip", minHeight: "70vh" }}>
        {mine?.access ? (
          <Screens key={uid} access={mine.access} userId={uid} userName={profile?.full_name || profile?.business_name || ""} isManager={isManager} />
        ) : mine?.err ? (
          <ErrorBox text={quoteErrorText(mine.err)} onRetry={() => { setAnswer(null); setTryNo((n) => n + 1); }} />
        ) : (
          <p role="status" style={note}>טוען…</p>
        )}
      </main>
    </>
  );
}

function Screens({ access, userId, userName, isManager }: { access: QuoteAccess; userId: string; userName: string; isManager: boolean }) {
  const search = useSyncExternalStore(subscribe, getSearch, getServerSearch);
  const r = parseRoute(search);
  const user = useMemo(() => ({ id: userId, name: userName }), [userId, userName]);

  const [sending, setSending] = useState<SendingStatus | null>(null);
  const [sendingNo, setSendingNo] = useState(0);
  const refreshSending = useCallback(() => setSendingNo((n) => n + 1), []);
  useEffect(() => {
    let live = true;
    void fetchSending().then((x) => { if (live && x.ok) setSending(x.data); });
    return () => { live = false; };
  }, [sendingNo]);

  // Marks that were waiting when the page was last closed go out from any view.
  useEffect(() => {
    dropOtherStores(user.id);
    for (const q of listQueues(browserStorage(), user.id)) if (q.waiting > q.conflicts) getPickStore(user, q.number).kick();
    const onOnline = () => { kickAllStores(); refreshSending(); };
    const onVisible = () => { if (document.visibilityState === "visible") kickAllStores(); };
    const onStorage = (e: StorageEvent) => syncStoreFromStorage(e.key);
    window.addEventListener("online", onOnline);
    window.addEventListener("storage", onStorage);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [user, refreshSending]);

  // How many of my corrections wait for me.
  const [todo, setTodo] = useState(0);
  const onMain = r.view === "list" || r.view === "mine";
  useEffect(() => {
    if (!access.correct || !onMain) return;
    let live = true;
    void fetchMine().then((x) => { if (live && x.ok) setTodo(x.data.filter((c) => ["rejected", "failed", "needs_attention"].includes(c.status)).length); });
    return () => { live = false; };
  }, [access.correct, onMain]);

  const allowed: Record<Route["view"], boolean> = {
    list: true, quote: true, edit: access.correct, new: access.correct, mine: access.correct, approvals: access.approve, settings: access.settings,
  };
  const view = allowed[r.view] ? r.view : r.q ? "quote" : "list";
  const common = { access, user, navigate, sending, refreshSending };
  const tabs = ([
    { v: null, on: view === "list", label: "הצעות", show: true },
    { v: "new", on: view === "new", label: "הצעה חדשה", show: access.correct },
    { v: "mine", on: view === "mine", label: "התיקונים שלי", show: access.correct },
    { v: "approvals", on: view === "approvals", label: "אישורים", show: access.approve },
    { v: "settings", on: view === "settings", label: "הגדרות", show: access.settings },
  ] as const).filter((t) => t.show);
  const inQuote = view === "quote" || view === "edit";

  return (
    <div style={stack("0.75rem")}>
      <div style={{ fontFamily: tokens.assistant, fontSize: "0.88rem", color: tokens.dim, display: "flex", alignItems: "center", gap: "0.35rem", flexWrap: "wrap" }}>
        {isManager && <><Link href="/admin" style={crumb}>ניהול</Link><span aria-hidden="true">·</span></>}
        {view === "list" ? <span>הצעות מחיר</span> : (
          <a href="?" onClick={(e) => { e.preventDefault(); navigate({}); }} style={crumb}>הצעות מחיר</a>
        )}
        {inQuote && <><span aria-hidden="true">·</span><span>הצעה {r.q}</span></>}
      </div>
      {!inQuote && <h1 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "clamp(1.4rem,4vw,2rem)", color: tokens.text, margin: 0 }}>הצעות מחיר</h1>}
      {!inQuote && tabs.length > 1 && (
        <nav aria-label="מסכי הצעות המחיר" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(98px, 1fr))", gap: "0.35rem" }}>
          {tabs.map((t) => (
            <button key={t.label} type="button" aria-current={t.on ? "page" : undefined} onClick={() => navigate({ view: t.v })} style={{ ...choiceBtn(t.on), fontSize: "0.9rem" }}>
              {t.label}
              {t.v === "mine" && todo > 0 && <span data-testid="q-mine-badge" aria-label={`${todo} לטיפול`} style={badge}>{todo}</span>}
            </button>
          ))}
        </nav>
      )}
      <SendingNotice sending={sending} />

      {view === "list" && <ListView {...common} />}
      {view === "quote" && r.q && <QuoteView key={r.q} {...common} number={r.q} from={r.from} />}
      {view === "edit" && r.q && <EditView key={`${r.q}:${r.c ?? ""}`} {...common} number={r.q} correctionId={r.c} />}
      {view === "new" && <NewView key={r.c ?? "new"} {...common} correctionId={r.c} />}
      {view === "mine" && <MineView {...common} />}
      {view === "approvals" && <ApprovalsView {...common} correctionId={r.c} />}
      {view === "settings" && <SettingsView {...common} />}
    </div>
  );
}

const crumb = { color: tokens.accent, textDecoration: "none", minHeight: 44, minWidth: 44, display: "inline-flex", alignItems: "center" } as const;
const badge = { display: "inline-block", minWidth: 20, marginInlineStart: 5, padding: "1px 5px", borderRadius: 999, background: "#C0143C", color: "#fff", fontSize: "0.78rem", textAlign: "center" } as const;
