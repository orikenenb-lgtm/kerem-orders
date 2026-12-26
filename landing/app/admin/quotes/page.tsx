"use client";

// Price quotes for workers (הצעות מחיר). Contract: docs/quotes/CONTRACT.md.
//
// One static route, /admin/quotes/, with its views in the query string:
//   (none)                       search and list
//   ?q=<number>                  one quote: pick it (&old=1: stay on a replaced one)
//   ?q=<number>&view=edit        correct it
//   ?view=new                    a new quote
//   ?view=mine                   my corrections
//   ?view=approvals              waiting for approval, problems, alerts
//   ?view=settings               owner only
// `&c=<correction id>` opens one correction.
//
// The screens hide what a level may not do, but the protection is in the
// database: every RPC checks quotes_can() and the tables are closed.

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import SiteHeader from "../../components/SiteHeader";
import { useAuth } from "../../../lib/auth";
import { tokens } from "../../../lib/ui";
import { featureFlags } from "../../../lib/featureFlags";
import { listQueues, parseQuoteAccess, pendingCount, quoteErrorText, SENDING_OFF_TEXT, type Correction, type QuoteAccess, type QuoteError } from "../../../lib/quotes";
import { keptPlace } from "../components/keptPlace";
import {
  browserStorage, dropOtherStores, fetchAccess, fetchMine, fetchPending, fetchSending, getPickStore, kickAllStores, openMine, syncStoreFromStorage,
  type NavTarget, type PendingList, type QuotesView, type SendingStatus,
} from "./components/api";
import ListView, { MineView } from "./components/ListView";
import QuoteView from "./components/QuoteView";
import EditView from "./components/EditView";
import NewView from "./components/NewView";
import { ErrorBox, Notice, SendingNotice } from "./components/StatusBits";
import { onWindowStep } from "../components/backCloses";
import { choiceBtn, note, row, smallBtn, stack } from "./components/styles";
import { toLogin } from "../../../lib/wanted";

// Few people need these two, so their code is not a part of the page. For them it comes right after the list.
const loadApprovals = () => import("./components/ApprovalsView");
const loadSettings = () => import("./components/SettingsView");
const ApprovalsView = lazy(loadApprovals);
const SettingsView = lazy(loadSettings);

const ff = featureFlags.ff_quotes;
const ffFast = featureFlags.ff_staff_fast;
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
  if (to.old) qs.set("old", "1");
  const s = qs.toString();
  return s ? `?${s}` : window.location.pathname;
}
function navigate(to: NavTarget): void {
  // A replaced quote leaves no entry behind: "back" must not bounce forward again. Neither does a window that led here.
  if (to.from || onWindowStep()) window.history.replaceState(null, "", hrefOf(to));
  else window.history.pushState(null, "", hrefOf(to));
  window.dispatchEvent(new Event(NAV_EVT));
  window.scrollTo({ top: 0 });
}
const positiveInt = (s: string | null): number | null => (s && /^\d{1,9}$/.test(s) && Number(s) > 0 ? Number(s) : null);

/** The site menu changes the address through Next, which sends neither of the two events above. */
function MenuNavigation() {
  const params = useSearchParams();
  useEffect(() => { window.dispatchEvent(new Event(NAV_EVT)); }, [params]);
  return null;
}

type Route = { view: QuotesView | "list"; q: number | null; c: string | null; from: number | null; old: boolean };
function parseRoute(search: string): Route {
  const p = new URLSearchParams(search);
  const q = positiveInt(p.get("q"));
  const raw = p.get("view");
  const c = p.get("c");
  const view: Route["view"] = raw === "new" || raw === "mine" || raw === "approvals" || raw === "settings" ? raw
    : q ? (raw === "edit" ? "edit" : "quote") : "list";
  return { view, q, c: c && UUID.test(c) ? c : null, from: positiveInt(p.get("from")), old: p.get("old") === "1" };
}

const ACCESS_RETRY_MS = 30_000;
const SENDING_FRESH_MS = 20_000;
/** The sending is off until the owner turns it on, so a new phone keeps the place too. */
const offPlace = keptPlace("quotes-off", true);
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
  const { session, profile, isManager, loading, confirmed, quotesRaw } = useAuth();
  const uid = session?.user?.id ?? null;
  const [answer, setAnswer] = useState<{ uid: string; access: QuoteAccess | null; err: QuoteError | null } | null>(null);
  const [tryNo, setTryNo] = useState(0);
  // The sign-in already knows who may come in. A yes opens the screens at once and a confirmed no closes them;
  // whoever was not let in the last time is asked about here, because the owner may have just let him in.
  const known = ffFast && uid && quotesRaw && typeof quotesRaw === "object" ? parseQuoteAccess(quotesRaw) : null;
  const sure = known && (known.view || confirmed) ? known : null;
  const ask = !sure;

  useEffect(() => {
    if (loading) return;
    if (!uid) { toLogin(router); return; }
    if (!ff) { router.replace("/catalog"); return; }
    if (!ask) return;
    let live = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    const retry = () => setTryNo((n) => n + 1);
    window.addEventListener("online", retry);
    void fetchAccess().then((r) => {
      if (r.ok) rememberAccess(uid, r.data);
      if (!live) return;
      // Without the server, whoever was let in before still reaches his saved
      // marks and drafts. It opens screens only: every answer still comes from the server.
      const access = r.ok ? r.data : r.err.retryable ? lastAccess(uid) : null;
      setAnswer(r.ok || access ? { uid, access, err: null } : { uid, access: null, err: r.err });
      if (!r.ok && access) again = setTimeout(retry, ACCESS_RETRY_MS);
    });
    return () => { live = false; clearTimeout(again); window.removeEventListener("online", retry); };
  }, [loading, uid, router, tryNo, ask]);

  const mine = answer && answer.uid === uid ? answer : null;
  const text = JSON.stringify(sure ?? mine?.access ?? null);
  // The same rights stay the same object: the editor opens anew when it changes.
  const access = useMemo(() => JSON.parse(text) as QuoteAccess | null, [text]);
  useEffect(() => { if (uid && !ask && confirmed && access) rememberAccess(uid, access); }, [uid, ask, confirmed, access]);
  const refused = !!access && !access.view;
  useEffect(() => { if (refused) router.replace(isManager ? "/admin" : "/catalog"); }, [refused, isManager, router]);

  if (!ff) return null;
  const waiting = <div style={column}>{ffFast && <><div style={path}>הצעות מחיר</div><Title /></>}<p role="status" style={note}>טוען…</p></div>;
  if (loading || !uid || refused) return ffFast ? <Frame>{waiting}</Frame> : null;
  return (
    <Frame>
      {access ? (
        <Screens key={uid} access={access} userId={uid} userName={profile?.full_name || profile?.business_name || ""} isManager={isManager} />
      ) : mine?.err ? (
        <ErrorBox text={quoteErrorText(mine.err)} onRetry={() => { setAnswer(null); setTryNo((n) => n + 1); }} />
      ) : waiting}
    </Frame>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <Suspense fallback={null}><MenuNavigation /></Suspense>
      <main id="main-content" tabIndex={-1} style={{ maxWidth: 900, margin: "0 auto", padding: "clamp(0.8rem,3vw,2rem) clamp(0.7rem,3vw,2rem) 6rem", boxSizing: "border-box", overflowX: "clip", minHeight: "70vh" }}>{children}</main>
    </>
  );
}
const Title = () => <h1 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "clamp(1.4rem,4vw,2rem)", color: tokens.text, margin: 0 }}>הצעות מחיר</h1>;

/** Runs now, when `on` changes, every `ms` while the page is on the screen, and when the user comes back to it.
 *  `moved` = only `on` changed. */
function useAgain(run: (moved: boolean) => void, ms: number, on: unknown): void {
  useEffect(() => {
    // What the screen itself shows is asked for first: the first request of a page is the fastest one.
    let first: ReturnType<typeof setTimeout> | undefined;
    if (ffFast) first = setTimeout(() => run(true), 0); else run(true);
    let last = -Infinity;
    const again = () => {
      if (document.visibilityState !== "visible") return;
      // Coming back to the tab is two events, one right after the other.
      if (ffFast && performance.now() - last < 1_000) return;
      last = performance.now();
      run(false);
    };
    const t = setInterval(again, ms);
    window.addEventListener("focus", again);
    window.addEventListener("online", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      clearTimeout(first);
      clearInterval(t);
      window.removeEventListener("focus", again);
      window.removeEventListener("online", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [run, ms, on]);
}

function Screens({ access, userId, userName, isManager }: { access: QuoteAccess; userId: string; userName: string; isManager: boolean }) {
  const search = useSyncExternalStore(subscribe, getSearch, getServerSearch);
  const r = parseRoute(search);
  const user = useMemo(() => ({ id: userId, name: userName }), [userId, userName]);

  // Someone else may turn the sending on or off at any moment. Whoever may stop
  // it gets a fresh answer all the time; when none comes, the old one is
  // forgotten, so the screen never says "off" (and hides the red button) from memory.
  const [sending, setSending] = useState<SendingStatus | null>(null);
  const mayStop = access.stop || access.approve;
  const asked = useRef({ no: 0, shown: 0, at: -Infinity, answeredAt: -Infinity });
  const refreshSending = useCallback(async () => {
    const a = asked.current;
    const no = ++a.no;
    a.at = performance.now();
    const x = await fetchSending();
    if (!x.ok) return null;
    a.answeredAt = performance.now();
    // An answer that was overtaken by a later one tells how things were.
    if (no > a.shown) { a.shown = no; setSending(x.data); }
    return x.data;
  }, []);
  // The approvals ask by themselves when they open, and going from screen to screen changes nothing.
  const askSending = useCallback((moved: boolean) => {
    const now = performance.now();
    if (ffFast && (now - asked.current.at < 1_000 || (moved && now - asked.current.answeredAt < SENDING_FRESH_MS))) return;
    void refreshSending();
  }, [refreshSending]);
  useAgain(askSending, mayStop ? 30_000 : 300_000, r.view);
  const [keepPlace] = useState(() => ffFast && offPlace.was());
  useEffect(() => { if (sending) offPlace.note(!sending.writes_enabled || sending.env_off); }, [sending]);
  useEffect(() => {
    if (!sending || !mayStop) return;
    const t = setTimeout(() => setSending(null), 75_000);
    return () => clearTimeout(t);
  }, [sending, mayStop]);

  useEffect(() => {
    const t = setTimeout(() => {
      if (access.approve) loadApprovals().catch(() => undefined);
      if (access.settings) loadSettings().catch(() => undefined);
    }, 1_500);
    return () => clearTimeout(t);
  }, [access]);

  // Marks that were waiting when the page was last closed go out from any view.
  useEffect(() => {
    dropOtherStores(user.id);
    for (const q of listQueues(browserStorage(), user.id)) if (q.waiting > q.conflicts) getPickStore(user, q.number).kick();
    const onOnline = () => kickAllStores();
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
  }, [user]);

  // My corrections: how many wait for me, and which I started and did not send.
  const [mineRows, setMineRows] = useState<Correction[] | null>(null);
  const todo = (mineRows ?? []).filter((c) => ["rejected", "failed", "needs_attention"].includes(c.status)).length;
  const onMain = r.view === "list" || r.view === "mine";
  useEffect(() => {
    if (!access.correct || !onMain) return;
    let live = true;
    void (ffFast ? openMine() : fetchMine()).then((x) => { if (live && x.ok) setMineRows(x.data); });
    return () => { live = false; };
  }, [access.correct, onMain]);

  // What waits for whoever approves. The approvals list itself asks more often and passes its answer on.
  const [pending, setPending] = useState<PendingList | null>(null);
  const listOpen = r.view === "approvals" && !r.c;
  const askPending = useCallback(() => {
    if (access.approve && !listOpen) void fetchPending().then((x) => { if (x.ok) setPending(x.data); });
  }, [access.approve, listOpen]);
  useAgain(askPending, 60_000, search);
  const waiting = pendingCount(access.approve ? pending : null);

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
    <div style={column}>
      <div style={{ fontFamily: tokens.assistant, fontSize: "0.88rem", color: tokens.dim, display: "flex", alignItems: "center", gap: "0.35rem", flexWrap: "wrap" }}>
        {isManager && <><Link href="/admin/?tab=products" style={crumb}>ניהול</Link><span aria-hidden="true">·</span></>}
        {view === "list" ? <span>הצעות מחיר</span> : (
          <a href="?" onClick={(e) => { e.preventDefault(); navigate({}); }} style={crumb}>הצעות מחיר</a>
        )}
        {inQuote && <><span aria-hidden="true">·</span><span>הצעה {r.q}</span></>}
      </div>
      {!inQuote && <Title />}
      {!inQuote && tabs.length > 1 && (
        <nav aria-label="מסכי הצעות המחיר" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(98px, 1fr))", gap: "0.35rem" }}>
          {tabs.map((t) => (
            <button key={t.label} type="button" aria-current={t.on ? "page" : undefined} onClick={() => navigate({ view: t.v })} style={{ ...choiceBtn(t.on), position: "relative", fontSize: "0.9rem" }}>
              {t.label}
              {t.v === "mine" && todo > 0 && <span data-testid="q-mine-badge" aria-label={`${todo} לטיפול`} style={badge}>{todo}</span>}
              {t.v === "approvals" && waiting.all > 0 && (
                <span data-testid="q-approvals-badge" data-urgent={waiting.urgent > 0 || undefined} aria-label={`${waiting.all} לטיפול`} style={{ ...badge, ...(waiting.urgent ? {} : { background: "#B45309" }) }}>{waiting.all}</span>
              )}
            </button>
          ))}
        </nav>
      )}
      {sending || !keepPlace ? <SendingNotice sending={sending} /> : <div aria-hidden="true" style={{ visibility: "hidden" }}><Notice tone="warn">{SENDING_OFF_TEXT}</Notice></div>}

      {view === "list" && access.approve && waiting.pairs.map((c) => (
        <Notice key={c.id} tone="bad" alert testId="q-two-open-first">
          <span style={row}>
            <span style={{ flex: "1 1 180px", minWidth: 0 }}><strong>שתי הצעות פתוחות לאותו לקוח: {c.source_number} ו-{c.new_number}.</strong> {c.customer_name}</span>
            <button type="button" onClick={() => navigate({ view: "approvals", c: c.id })} style={smallBtn}>לטיפול</button>
          </span>
        </Notice>
      ))}
      {view === "list" && <ListView {...common} mine={mineRows} />}
      {view === "quote" && r.q && <QuoteView key={`${r.q}:${r.old}`} {...common} number={r.q} from={r.from} old={r.old} />}
      {view === "edit" && r.q && <EditView key={`${r.q}:${r.c ?? ""}`} {...common} number={r.q} correctionId={r.c} />}
      {view === "new" && <NewView key={r.c ?? "new"} {...common} correctionId={r.c} />}
      {view === "mine" && <MineView {...common} onRows={setMineRows} />}
      <Suspense fallback={<p role="status" style={note}>טוען…</p>}>
        {view === "approvals" && <ApprovalsView {...common} correctionId={r.c} onPending={setPending} />}
        {view === "settings" && <SettingsView {...common} />}
      </Suspense>
    </div>
  );
}

/** The first row is the path, as high without a link in it as with one: what stands under it stays where it is, when the page opens and when he
 *  goes from one button to the other. */
const column = { ...stack("0.75rem"), gridTemplateRows: "minmax(44px, auto)" } as const;
const path = { fontFamily: tokens.assistant, fontSize: "0.88rem", color: tokens.dim, display: "flex", alignItems: "center" } as const;
/** Wider to the finger than to the eye: the dot beside it keeps the same distance on both sides. */
const crumb = { color: tokens.accent, textDecoration: "none", minHeight: 44, padding: "0 10px", margin: "0 -10px", display: "inline-flex", alignItems: "center" } as const;
/** On the corner of the button: beside the words it fell to a second line on a phone. */
const badge = { position: "absolute", top: -7, insetInlineEnd: 4, minWidth: 20, padding: "1px 5px", borderRadius: 999, background: "#C0143C", color: "#fff", fontSize: "0.78rem", textAlign: "center" } as const;
