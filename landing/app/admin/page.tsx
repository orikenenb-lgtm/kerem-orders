"use client";

import { memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import SiteHeader from "../components/SiteHeader";
import SiteFooter from "../components/SiteFooter";
import ProductImage from "../components/ProductImage";
import { StatusBadge, standing } from "../components/StatusBadge";
import { supabase } from "../../lib/supabaseClient";
import { useAuth } from "../../lib/auth";
import { tokens, ils, discountPct, num } from "../../lib/ui";
import { featureFlags } from "../../lib/featureFlags";
import { readLast, saveLast } from "../../lib/lastAnswer";
import { isPhoneLoginEmail } from "../../lib/phoneLogin";
import { stepOf } from "../../lib/quantity";
import { pendingCount } from "../../lib/quotes";
import { sanitizeQuery } from "../../lib/searchRank";
import { FreshList } from "./components/freshList";
import { askSoon, lastSoon, openedAt } from "./components/headStart";
import { keptPlace } from "./components/keptPlace";
import { cardsFor, finder, howMany, inHebrew, percentOf, sureOfDiscount } from "./components/people";
import BackupButton from "./components/BackupButton";
import MirrorCard from "./components/MirrorCard";
import OrderPush, { isWaiting, OrderAnswer, type Chosen, type PushFields } from "./components/OrderPush";
import RivhitDown from "./components/RivhitDown";
import StickyAnswer from "./components/StickyAnswer";
import Tiles from "./components/Tiles";
import PhoneBar from "../components/PhoneBar";
import { twinOf } from "../../lib/twinOrder";
import { toLogin } from "../../lib/wanted";
import { askWaiting } from "../../lib/waiting";

type OrderItem = { id: string; product_id?: string | null; product_name: string; product_sku: string; unit_price: number; quantity: number };
type Order = {
  id: string;
  status: string;
  total: number;
  note: string;
  created_at: string;
  contact_name: string;
  contact_phone: string;
  contact_email: string;
  business_name: string;
  rivhit_doc_id: number | null;
  rivhit_doc_link: string | null;
  rivhit_error: string | null;
  order_items: OrderItem[];
} & PushFields;

const ffFast = featureFlags.ff_staff_fast;

const STATUSES = ["new", "processing", "done", "cancelled"] as const;
const STATUS_HE: Record<string, string> = { new: "התקבלה", processing: "בטיפול", done: "הושלמה", cancelled: "בוטלה" };

// Which tab is open stands in the address, so the way back from another screen, a refresh and "עדכון תוכנה" end where he
// was. No new entry in the history: "back" still leaves the page.
type Tab = "orders" | "products" | "customers";
const TAB_EVT = "kt-admin-tab";
const onTab = (cb: () => void) => { window.addEventListener(TAB_EVT, cb); return () => window.removeEventListener(TAB_EVT, cb); };
/** null for a moment: on the way from another screen Next draws this one before it changes the address. The orders are
 *  not asked for when it is not they that he comes back to. */
function tabNow(): Tab | null {
  if (!/\/admin(\/(index\.html)?)?$/.test(window.location.pathname)) return null;
  const t = new URLSearchParams(window.location.search).get("tab");
  return t === "products" || t === "customers" ? t : "orders";
}
const firstTab = (): Tab => "orders";
function setTab(t: Tab) {
  window.history.replaceState(null, "", t === "orders" ? window.location.pathname : `?tab=${t}`);
  window.dispatchEvent(new Event(TAB_EVT));
}
/** The site menu ("ניהול") changes the address through Next, which tells nobody here. */
function MenuNavigation() {
  const params = useSearchParams();
  useEffect(() => { window.dispatchEvent(new Event(TAB_EVT)); }, [params]);
  return null;
}

export default function AdminPage() {
  const router = useRouter();
  const { session, isManager, loading, confirmed } = useAuth();
  const tab = useSyncExternalStore(onTab, tabNow, firstTab);

  useEffect(() => {
    if (loading) return;
    if (!session) toLogin(router);
    // Whoever was not a manager on his last visit may be one now: only the server's answer sends him away.
    else if (!isManager && confirmed) router.replace("/catalog");
  }, [loading, session, isManager, confirmed, router]);

  const ready = !loading && !!session && isManager;
  if (!ready && !ffFast) {
    return (
      <>
        <SiteHeader />
        <main id="main-content" tabIndex={-1} style={{ minHeight: "60vh", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: tokens.assistant, color: tokens.dim }}>
          טוען…
        </main>
        <SiteFooter />
      </>
    );
  }

  return (
    <>
      <SiteHeader />
      <Suspense fallback={null}><MenuNavigation /></Suspense>
      <main id="main-content" tabIndex={-1} style={{ maxWidth: 1100, margin: "0 auto", padding: "clamp(1.5rem,4vw,3rem) clamp(1rem,4vw,2.5rem) 5rem" }}>
        <h1 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "clamp(1.8rem,4vw,2.6rem)", color: tokens.text, marginBottom: "1.2rem" }}>
          ניהול
        </h1>

        {ready && <RivhitDown />}
        {ready && featureFlags.ff_quotes && <QuotesWaiting />}

        {ready && tab === "orders" && <Tiles />}

        <div style={{ display: "flex", gap: "0.5rem", marginBottom: "2rem", flexWrap: "wrap" }}>
          {/* They are in the HTML, so they are on the screen before anything listens to a finger: until then they are off. */}
          <TabBtn ready={ready} active={tab === "orders"} onClick={() => setTab("orders")}>הזמנות</TabBtn>
          <TabBtn ready={ready} active={tab === "products"} onClick={() => setTab("products")}>קטלוג</TabBtn>
          <TabBtn ready={ready} active={tab === "customers"} onClick={() => setTab("customers")}>לקוחות</TabBtn>
        </div>

        {!ready || !tab ? <p role="status" style={{ fontFamily: tokens.assistant, color: tokens.dim }}>טוען…</p>
          : tab === "orders" ? <OrdersTab /> : tab === "products" ? <ProductsTab /> : <CustomersTab />}
      </main>
      <PhoneBar />
    </>
  );
}

const waitingPlace = keptPlace("admin-quotes", false);

/** Price-quote corrections that wait for a manager. Nothing is shown when there are none, or when the list cannot be read. */
function QuotesWaiting() {
  const [n, setN] = useState<{ all: number; urgent: number; pairs: number } | null>(null);
  const [keepPlace] = useState(() => ffFast && waitingPlace.was());
  useEffect(() => {
    let live = true;
    const ask = () => {
      if (document.visibilityState !== "visible") return;
      void Promise.resolve(supabase.rpc("quotes_pending")).then(({ data }) => {
        const d = data as Parameters<typeof pendingCount>[0];
        if (!live || !d || !Array.isArray(d.corrections) || !Array.isArray(d.alerts)) return;
        const c = pendingCount(d);
        setN({ all: c.all, urgent: c.urgent, pairs: c.pairs.length });
        waitingPlace.note(c.all > 0);
      }, () => undefined);
    };
    // The orders are asked for first.
    const first = setTimeout(ask, 0);
    const t = setInterval(ask, 60_000);
    window.addEventListener("focus", ask);
    return () => { live = false; clearTimeout(first); clearInterval(t); window.removeEventListener("focus", ask); };
  }, []);
  if (n ? !n.all : !keepPlace) return null;
  const { all, urgent, pairs } = n ?? { all: 1, urgent: 0, pairs: 0 };
  const bad = urgent > 0;
  return (
    <Link href="/admin/quotes/?view=approvals" data-testid={n ? "admin-quotes-waiting" : undefined} aria-hidden={!n || undefined} style={{
      visibility: n ? undefined : "hidden",
      display: "flex", gap: "0.6rem", alignItems: "center", flexWrap: "wrap", minHeight: 44, padding: "0.6rem 0.9rem", marginBottom: "1.2rem", borderRadius: 12, textDecoration: "none",
      fontFamily: tokens.assistant, fontWeight: 700, border: `1px solid ${bad ? "#F3B4C2" : "#F0D9A8"}`, background: bad ? "#FFF1F4" : "#FFF9EC", color: bad ? "#A10F33" : "#8A4B00",
    }}>
      <span>
        הצעות מחיר: {all === 1 ? "אחת מחכה לטיפול שלכם" : `${all} מחכות לטיפול שלכם`}
        {pairs > 0 && `. ${pairs === 1 ? "ללקוח אחד יש שתי הצעות פתוחות" : `ל-${pairs} לקוחות יש שתי הצעות פתוחות`}`}
      </span>
      <span style={{ textDecoration: "underline" }}>לטיפול ←</span>
    </Link>
  );
}

function TabBtn({ active, ready, onClick, children }: { active: boolean; ready: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      disabled={!ready}
      onClick={onClick}
      aria-pressed={active}
      style={{
        fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.95rem", minHeight: 44, padding: "0.6rem 1.15rem", borderRadius: 999,
        border: `1px solid ${active ? "transparent" : tokens.border}`,
        background: active ? tokens.accent : "#fff", color: active ? "#fff" : tokens.body, cursor: "pointer",
      }}
    >
      {children}
    </button>
  );
}

/* ---------------- Orders ---------------- */
/** The newest orders, under this name, for the next visit (lib/lastAnswer.ts, which drops what is longer than 300,000). */
const LAST_ORDERS = "admin-orders";
const KEEP_ORDERS = 20;
const KEEP_LENGTH = 250_000;
/** A long list is drawn in pieces: first what a screen can hold, so it is there at once and a finger is answered in between. */
const FIRST_ORDERS = 3;
const DRAW_ORDERS = 8;
const soon = lastSoon<Order[]>(LAST_ORDERS);
const askOrders = async () => {
  const { data, error } = await supabase
    .from("orders")
    .select("*, order_items(*)")
    .order("created_at", { ascending: false });
  return { ok: !error, rows: (data as Order[] | null) ?? [] };
};
/** On the first visit too, while the phone still asks who he is: the database gives everybody only what he may see. */
const opening = askSoon((who) => (who.phase === "new" || who.profile?.role === "manager") && openedAt("/admin", /[?&]tab=/), askOrders);

const ANSWER_WHY: Record<string, string> = {
  ORDER_ANSWERED: "כבר ענו על ההזמנה הזאת.",
  ORDER_CHANGED: "ההזמנה או הלקוח שלה השתנו בינתיים. בדקו אותה ואשרו שוב.",
  ORDER_CANCELLED: "ההזמנה בוטלה, ולכן אי אפשר לאשר אותה.",
  ORDER_NO_CARD: "לחשבון הזה אין כרטיס פעיל ברווחית. בחרו לאיזה לקוח ההזמנה, ואשרו שוב.",
};

function OrdersTab() {
  const [orders, setOrders] = useState<Order[]>(() => soon.list() ?? []);
  const [busy, setBusy] = useState(true);
  /** From the last visit: to read. Whatever changes an order waits for the server's answer. */
  const [old, setOld] = useState(() => !!soon.list()?.length);
  const [filter, setFilter] = useState<string>("all");
  const [err, setErr] = useState("");
  const answered = useRef(false);
  const shownOrders = useRef(orders);
  useEffect(() => { shownOrders.current = orders; });

  const load = useCallback(async (ask = askOrders) => {
    setBusy(true);
    setErr("");
    const { ok, rows } = await ask();
    if (!ok) {
      // Keep whatever orders are already on screen — a failed refresh must not
      // blank the list (matches ProductsTab / CustomersTab behaviour).
      setErr("טעינת ההזמנות נכשלה.");
      setBusy(false);
      return;
    }
    answered.current = true;
    // An order that did not change stays the same object, so its card is not drawn again.
    setOrders((now) => {
      const had = new Map(now.map((o) => [o.id, o]));
      return rows.map((o) => { const h = had.get(o.id); return h && JSON.stringify(h) === JSON.stringify(o) ? h : o; });
    });
    setOld(false);
    setBusy(false);
    soon.over();
  }, []);

  useEffect(() => {
    if (!ffFast) { void load(); return; }
    void load(opening.take);
    if (soon.list()) return;
    let live = true;
    void readLast<Order[]>(LAST_ORDERS).then((x) => {
      if (!live || answered.current || !x?.data.length) return;
      setOrders(x.data);
      setOld(true);
    });
    return () => { live = false; };
  }, [load]);

  const [saving, setSaving] = useState(0);
  const updateStatus = useCallback(async (o: Order, status: string) => {
    setErr("");
    setSaving((n) => n + 1);
    setOrders((os) => os.map((x) => (x.id === o.id ? { ...x, status } : x)));
    const { error } = await supabase.from("orders").update({ status }).eq("id", o.id);
    setSaving((n) => n - 1);
    if (error) {
      // roll the optimistic change back and tell the manager
      setOrders((os) => os.map((x) => (x.id === o.id ? { ...x, status: o.status } : x)));
      setErr("עדכון הסטטוס נכשל, נסו שוב.");
    }
  }, []);

  // For the next visit: the list as the server confirmed it, with what he changed since.
  useEffect(() => {
    if (!answered.current || busy || old || saving > 0) return;
    let length = 0;
    saveLast(LAST_ORDERS, orders.slice(0, KEEP_ORDERS).filter((o) => (length += JSON.stringify(o).length) < KEEP_LENGTH));
  }, [orders, busy, old, saving]);

  /** What the sending wrote on this order: the number and the link of the document, or why it failed. One row only, the
   *  list stays as it is. Never lets an older row take away a number that is known: the button to send would come back. */
  const readBack = useCallback(async (id: string) => {
    const { data: row } = await supabase
      .from("orders")
      .select("rivhit_doc_id,rivhit_doc_link,rivhit_error,rivhit_customer_id,new_customer,customer_name,push_state,push_note")
      .eq("id", id)
      .maybeSingle();
    if (row) setOrders((os) => os.map((o) => (o.id === id ? { ...o, ...row, rivhit_doc_id: row.rivhit_doc_id ?? o.rivhit_doc_id } : o)));
    return row;
  }, []);

  const [pushingId, setPushingId] = useState<string | null>(null);
  const pushToRivhit = useCallback(async (id: string) => {
    setPushingId(id);
    setErr("");
    /** Says it, and the card gets its own word. Not waited for: he may try again meanwhile. */
    const failed = (msg: string) => {
      setErr(msg);
      // Only the answer was lost, and the document is there: then nothing has failed.
      void readBack(id).then((row) => { if (row?.rivhit_doc_id) setErr((now) => (now === msg ? "" : now)); }, () => undefined);
    };
    try {
      const { data, error } = await supabase.functions.invoke("rivhit-push", {
        body: { action: "push_order", order_id: id },
      });
      if (error) {
        let msg = "השליחה לרווחית נכשלה. בדקו את החיבור ונסו שוב בעוד דקה.";
        try {
          const ctx = (error as { context?: Response }).context;
          if (ctx && typeof ctx.json === "function") {
            msg = "השליחה לרווחית נכשלה. נסו שוב בעוד דקה.";
            const b = await ctx.json();
            msg = inHebrew(b?.error, msg);
          }
        } catch { /* ignore */ }
        failed(msg);
        return;
      }
      const docId = (data as { doc_id?: number })?.doc_id ?? null;
      setOrders((os) => os.map((o) => (o.id === id ? { ...o, rivhit_doc_id: docId ?? o.rivhit_doc_id } : o)));
      // Pick up the persisted doc link too, so "צפייה במסמך" appears immediately
      // without a manual refresh.
      const row = await readBack(id);
      // It waits on the server and goes by itself: the card says so. Nothing for him to do.
      if (!docId && !row?.rivhit_doc_id && !(data as { waiting?: boolean } | null)?.waiting) setErr("רווחית לא אישרה את השליחה. ההזמנה שמורה, ואפשר לנסות שוב בעוד כמה דקות.");
    } catch {
      failed("השליחה לרווחית נכשלה. בדקו את החיבור ונסו שוב בעוד דקה.");
    } finally {
      setPushingId(null);
    }
  }, [readBack]);

  const [answering, setAnswering] = useState<string | null>(null);
  /** Answered since he came: they stay in their place, or the second tap of a quick finger would answer the next one. */
  const [done, setDone] = useState<readonly string[]>([]);
  /** He approves what he saw, the lines, the sum and for whom, and only then it goes to Rivhit. */
  const answer = useCallback(async (id: string, yes: boolean) => {
    const o = shownOrders.current.find((x) => x.id === id);
    if (!o) return;
    setAnswering(id);
    setErr("");
    const { data, error } = await supabase.rpc("order_approve", { p_order: id, p_yes: yes, p_lines: o.order_items.length, p_total: o.total,
      p_for: { card: o.rivhit_customer_id ?? null, new: o.new_customer ?? null, name: o.customer_name ?? null } });
    setAnswering(null);
    if (error) {
      const why = ANSWER_WHY[error.message];
      setErr(why ?? "התשובה לא נשמרה. בדקו את החיבור ונסו שוב.");
      // Somebody was faster, or it is another order by now: he has to see that.
      if (why) void load().then(() => {
        setErr(why);
        // The card was closed after the order was made: its name is no choice any more.
        if (error.message === "ORDER_NO_CARD") setOrders((os) => os.map((x) => (x.id === id ? { ...x, customer_name: null } : x)));
      });
      return;
    }
    void askWaiting();
    setDone((ids) => [...ids, id]);
    setOrders((os) => os.map((x) => (x.id === id ? { ...x, approval: data as string, ...(yes ? {} : { status: "cancelled" }) } : x)));
    if (yes) void pushToRivhit(id);
  }, [load, pushToRivhit]);

  const setCustomer = useCallback((id: string, c: Chosen) => {
    setOrders((os) => os.map((o) => (o.id === id ? { ...o, rivhit_customer_id: c.rivhit_id, new_customer: c.added ?? null, customer_name: c.name } : o)));
    void readBack(id);
  }, [readBack]);

  // Those that wait for him come first.
  const shown = useMemo(() => {
    const some = filter === "all" ? orders : orders.filter((o) => o.status === filter);
    const top = (o: Order) => isWaiting(o) || done.includes(o.id);
    return some.some(top) ? [...some.filter(top), ...some.filter((o) => !top(o))] : some;
  }, [orders, filter, done]);
  const toAnswer = orders.filter((o) => isWaiting(o) && o.order_items?.length).length;
  const newCount = orders.filter((o) => o.status === "new").length;
  /** In words, so that a card whose twin did not change is not drawn again. */
  const twins = useMemo(() => new Map(orders.filter((o) => !o.rivhit_doc_id).flatMap((o) => {
    const t = twinOf(o, orders);
    return t ? [[o.id, `${t.order.customer_name || t.order.business_name || "בלי שם"}, ${dateTimeHe(t.order.created_at)}, ${ils(t.order.total)} (${num(t.same)} מתוך ${num(t.lines)} המוצרים זהים)`] as const] : [];
  })), [orders]);
  const [drawn, setDrawn] = useState(FIRST_ORDERS);
  useEffect(() => {
    if (!ffFast || drawn >= shown.length) return;
    const t = setTimeout(() => setDrawn((n) => n + DRAW_ORDERS), 30);
    return () => clearTimeout(t);
  }, [drawn, shown.length]);
  // While the list is on its way nothing is changed, and while a change is on its way no list is asked for: an
  // answer that is older than the change would cover it.
  const locked = busy || old;

  if (busy && !(ffFast && orders.length)) return <p style={{ fontFamily: tokens.assistant, color: tokens.dim }}>טוען הזמנות…</p>;

  return (
    <>
      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginBottom: "1.5rem", alignItems: "center" }}>
        <span role="status" style={{ fontFamily: tokens.assistant, color: tokens.body, fontSize: "0.9rem" }}>
          {busy ? "טוען הזמנות…" : old || (err && !orders.length) ? "" : howMany(orders.length, "הזמנה אחת", "הזמנות") + (newCount ? ` · ${howMany(newCount, "אחת התקבלה", "התקבלו")}` : "") + (toAnswer ? ` · ${howMany(toAnswer, "אחת מחכה", "מחכות")} לאישור שלכם` : "")}
        </span>
        <span style={{ flex: 1 }} />
        <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="סינון הזמנות לפי סטטוס" style={selStyle}>
          <option value="all">הכול</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>{STATUS_HE[s]}</option>
          ))}
        </select>
        <button onClick={() => void load()} disabled={busy || saving > 0 || pushingId !== null} style={ghostBtn}>רענון</button>
      </div>

      {/* As long as the list is not the server's, it says why: then there is no ✕. */}
      {err && <StickyAnswer text={err} onClose={orders.length && !old ? () => setErr("") : undefined} />}

      {shown.length === 0 ? (
        // Nothing was loaded, so nobody knows whether there are any.
        !(err && !orders.length) && <p style={{ fontFamily: tokens.assistant, color: tokens.dim }}>אין הזמנות להצגה.</p>
      ) : (
        <fieldset disabled={locked} style={{ border: "none", margin: 0, padding: 0, minWidth: 0, opacity: locked ? 0.6 : 1 }}>
          <div style={{ display: "grid", gap: "1rem" }}>
            {(ffFast ? shown.slice(0, drawn) : shown).map((o) => (
              <OrderCard key={o.id} o={o} twin={twins.get(o.id)} pushing={pushingId === o.id} answering={answering === o.id} onAnswer={answer} onStatus={updateStatus} onPush={pushToRivhit} onCustomer={setCustomer} />
            ))}
          </div>
        </fieldset>
      )}
    </>
  );
}

const OrderCard = memo(function OrderCard({ o, twin, pushing, answering, onAnswer, onStatus, onPush, onCustomer }: {
  o: Order; twin?: string; pushing: boolean; answering: boolean; onAnswer: (id: string, yes: boolean) => void; onStatus: (o: Order, status: string) => void; onPush: (id: string) => void; onCustomer: (id: string, c: Chosen) => void;
}) {
  return (
    <div style={{ border: `1px solid ${tokens.border}`, borderRadius: 16, padding: "1.2rem", background: "#fff" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: "0.6rem", marginBottom: "0.8rem" }}>
        <div>
          <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.05rem", color: tokens.text }}>
            {o.customer_name || o.business_name || "—"}
          </div>
          <div style={{ fontFamily: tokens.assistant, color: tokens.body, fontSize: "0.85rem", overflowWrap: "anywhere" }}>
            {o.contact_name}{" "}
            {o.contact_phone && (
              <a href={`tel:${o.contact_phone}`} style={contactLink} dir="ltr">
                {o.contact_phone}
              </a>
            )}{" "}
            {o.contact_email && (
              <a href={`mailto:${o.contact_email}`} style={contactLink} dir="ltr">
                {o.contact_email}
              </a>
            )}
          </div>
          <div style={{ fontFamily: tokens.assistant, color: tokens.dim, fontSize: "0.8rem" }}>
            <span dir="ltr">#{o.id.slice(0, 8)}</span> · {dateTimeHe(o.created_at)}
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "0.5rem", marginInlineStart: "auto" }}>
          <StatusBadge status={standing(o.status, o.approval)} />
          <select value={o.status} onChange={(e) => onStatus(o, e.target.value)} aria-label={`סטטוס הזמנה ${o.id.slice(0, 8)}`} style={selStyle}>
            {STATUSES.map((s) => (
              <option key={s} value={s}>{STATUS_HE[s]}</option>
            ))}
          </select>
          {o.rivhit_doc_id ? (
            <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "0.25rem" }}>
              <span style={{ fontFamily: tokens.assistant, fontSize: "0.78rem", color: "#1A7A4D", fontWeight: 700 }}>
                ✓ ברווחית — מסמך <span dir="ltr">#{o.rivhit_doc_id}</span>
              </span>
              {/^https:\/\//i.test(o.rivhit_doc_link ?? "") && (
                <a href={o.rivhit_doc_link!} target="_blank" rel="noreferrer"
                  style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.78rem", color: "#fff", background: tokens.accent, display: "inline-flex", alignItems: "center", minHeight: 44, padding: "0 1rem", borderRadius: 999, textDecoration: "none" }}>
                  📄 צפייה במסמך
                </a>
              )}
            </span>
          ) : null}
        </div>
      </div>

      {!!o.order_items?.length && isWaiting(o) && <OrderAnswer o={o} twin={twin} busy={answering} onAnswer={onAnswer} onCustomer={onCustomer} />}
      {!o.rivhit_doc_id && !!o.order_items?.length && o.approval !== "waiting" && <OrderPush o={o} twin={twin} pushing={pushing} onPush={onPush} onCustomer={onCustomer} />}
      {o.rivhit_doc_id && o.push_note && <p role="note" style={{ fontFamily: tokens.assistant, fontSize: "0.88rem", color: "#A10F33", marginBottom: "0.6rem" }}>⚠ {o.push_note}</p>}

      <div style={{ display: "grid", gap: "0.3rem", marginBottom: "0.6rem" }}>
        {/* The order is written before its lines: when the customer's line broke in between, he was told that it failed. */}
        {!o.order_items?.length && <p style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: "#B45309" }}>אין מוצרים בהזמנה הזאת. כנראה השליחה נקטעה באמצע: כדאי לבדוק עם הלקוח אם הזמין שוב.</p>}
        {o.order_items?.map((it) => (
          <div key={it.id} style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem", fontFamily: tokens.assistant, fontSize: "0.9rem", color: tokens.body }}>
            <span>
              {/* bdi: after a name that ends in Latin letters ("מוצר A02") the quantity jumped into the middle of it. */}
              <bdi>{it.product_name}</bdi>{" "}
              <span style={{ color: tokens.dim, display: "inline-block" }}>
                <span style={{ whiteSpace: "nowrap" }}>× {num(it.quantity)}</span>
                {it.product_sku && <>{" "}<span style={{ whiteSpace: "nowrap" }}>· קוד <span dir="ltr">{it.product_sku}</span></span></>}
              </span>
            </span>
            <span style={{ whiteSpace: "nowrap" }}>{ils(it.unit_price * it.quantity)}</span>
          </div>
        ))}
      </div>
      {o.note && <p style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, marginBottom: "0.5rem", whiteSpace: "pre-line" }}>הערה: {o.note}</p>}
      <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.6rem", display: "flex", justifyContent: "space-between", fontFamily: tokens.rubik, fontWeight: 800, color: tokens.text }}>
        <span>סה״כ</span>
        <span>{ils(o.total)}</span>
      </div>
      {!!o.order_items?.length && (
        <Link href={`/admin/print/?order=${o.id}`} prefetch={false} aria-label={`הדפסת הזמנה ${o.id.slice(0, 8)}`} style={{ ...ghostBtn, display: "inline-flex", alignItems: "center", minHeight: 44, marginTop: "0.7rem", textDecoration: "none" }}>🖨 הדפסה</Link>
      )}
      {!!o.rivhit_doc_id && (
        <Link href={`/admin/documents/?new=invoice&from=6-${o.rivhit_doc_id}`} prefetch={false} aria-label={`חשבונית מההזמנה ${o.id.slice(0, 8)}`} style={{ ...ghostBtn, display: "inline-flex", alignItems: "center", minHeight: 44, marginTop: "0.7rem", marginInlineStart: "0.5rem", textDecoration: "none" }}>🧾 חשבונית</Link>
      )}
    </div>
  );
});

/* ---------------- Catalog (Rivhit-synced) ---------------- */
// Shape of the summary jsonb a sync run stores — only the numbers the log
// line renders. Anything else in the blob is ignored.
type SyncSummary = {
  products?: { synced?: number | null; from_rivhit?: number | null } | null;
  customers?: { synced?: number | null } | null;
} | null;

type SyncRun = {
  id: string;
  status: string;
  mode: string | null;
  what: string | null;
  summary: SyncSummary;
  error: string | null;
  created_at: string;
  finished_at: string | null;
};

// Relative time in plain Hebrew: "לפני 5 דקות", "לפני שעתיים", "לפני יומיים".
function dateTimeHe(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.toLocaleDateString("he-IL")} ${d.toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" })}`;
}

/** One readable line from the watchdog's summary. Deliberately names the three
 *  kinds of drift separately: "missing" and "extra" mean the catalogue is the
 *  wrong SIZE, while a field difference means a product is on the site with the
 *  wrong price or name — a different problem with a different urgency. */
function auditLine(sum: Record<string, unknown> | null | undefined): string {
  if (!sum) return "";
  if (typeof sum.error === "string") return inHebrew(sum.error, "רווחית לא ענתה. הבדיקה תרוץ שוב לבד.").slice(0, 140);
  const n = (k: string) => Number(sum[k] ?? 0) || 0;
  const hid = (sum.hidden_on_purpose ?? {}) as Record<string, number>;
  const hidden = (Number(hid.by_product) || 0) + (Number(hid.by_group) || 0);
  const head = `${howMany(n("rivhit_sellable"), "פריט אחד", "פריטים")} למכירה ברווחית · ${num(n("site_active"))} באתר`;
  const tail = hidden > 0 ? ` · ${howMany(hidden, "אחד הוסתר", "הוסתרו")} על ידכם` : "";
  if (sum.in_sync === true) return head + tail;
  return `${head}${tail} · חסרים ${n("missing").toLocaleString("he-IL")}, עודפים ${n("extra").toLocaleString("he-IL")}, שדות שונים ${n("field_diffs").toLocaleString("he-IL")}`;
}

function heAgo(iso: string, now: number): string {
  const min = Math.floor(Math.max(0, now - new Date(iso).getTime()) / 60000);
  if (min < 1) return "לפני פחות מדקה";
  if (min === 1) return "לפני דקה";
  if (min === 2) return "לפני שתי דקות";
  if (min < 60) return `לפני ${min} דקות`;
  const hr = Math.floor(min / 60);
  if (hr === 1) return "לפני שעה";
  if (hr === 2) return "לפני שעתיים";
  if (hr < 24) return `לפני ${hr} שעות`;
  const d = Math.floor(hr / 24);
  if (d === 1) return "לפני יום";
  if (d === 2) return "לפני יומיים";
  return `לפני ${d} ימים`;
}

// Owner-friendly Hebrew for the runs log — no technical values on screen.
const SYNC_WHAT_HE: Record<string, string> = { full: "מלא", both: "מלא", products: "מוצרים", customers: "לקוחות" };
const SYNC_MODE_HE: Record<string, string> = { sync: "עדכון", dry: "בדיקה", dryrun: "בדיקה", test: "בדיקה", check: "בדיקה" };
const SYNC_STATUS_HE: Record<string, { word: string; color: string }> = {
  done: { word: "הצליח", color: "#1A7A4D" },
  error: { word: "נכשל", color: "#C0143C" },
  running: { word: "רץ עכשיו…", color: "#2563EB" },
};
const syncModeHe = (m: string | null) => (m ? SYNC_MODE_HE[m] ?? m : "עדכון");
const syncWhatHe = (w: string | null) => (w ? SYNC_WHAT_HE[w] ?? w : "");

// "עודכנו 915 מוצרים (מתוך 8,790 ברווחית) · 12 לקוחות" from the summary jsonb.
function syncNumbers(summary: SyncSummary): string {
  const parts: string[] = [];
  const p = summary?.products;
  if (p?.synced != null) {
    const n = Number(p.synced);
    let t = `${n === 1 ? "עודכן" : "עודכנו"} ${howMany(n, "מוצר אחד", "מוצרים")}`;
    if (p.from_rivhit != null) t += ` (מתוך ${num(Number(p.from_rivhit))} ברווחית)`;
    parts.push(t);
  }
  const c = summary?.customers;
  if (c?.synced != null) {
    const n = Number(c.synced);
    const t = howMany(n, "לקוח אחד", "לקוחות");
    parts.push(parts.length > 0 ? t : `${n === 1 ? "עודכן" : "עודכנו"} ${t}`);
  }
  return parts.join(" · ");
}

// Wave 3: the packaging (מארז/מגש) fields a manager can edit per product.
// Only the columns the editor actually shows/saves are selected — plus
// min_order_qty/order_step which feed the live preview via stepOf().
type ProductRow = {
  id: string;
  name: string;
  price: number;
  sku: string | null;
  picture_link: string | null;
  stock_quantity: number | null;
  rotation_override: number | null;
  display_qty: number | null;
  display_name: string | null;
  carton_qty: number | null;
  min_order_qty: number | null;
  order_step: number | null;
  sell_by: string | null;
};

// The pack-name presets offered in the editor (free text is also allowed).
const PACK_NAMES: string[] = ["מגש", "מארז", "דיספליי", "קרטונית"];

// One-line human summary of how a product is packaged/sold, for the list row.
// e.g. "מגש = 12 יח׳ · קרטון 144"  /  "נמכר ביחידות"
function packagingSummary(p: ProductRow): { text: string; packSold: boolean } {
  const dq = Math.floor(Number(p.display_qty) || 1);
  const packSold = (p.sell_by === "display" || p.sell_by === "carton") && dq > 1;
  const name = (p.display_name || "מארז").trim() || "מארז";
  const parts = packSold ? [`${name} = ${dq} יח׳`] : ["נמכר ביחידות"];
  const cq = Math.floor(Number(p.carton_qty) || 0);
  if (cq > 0) parts.push(`קרטון ${cq}`);
  return { text: parts.join(" · "), packSold };
}

function ProductsTab() {
  const { staff } = useAuth();
  /** What is in the search field, and what the server is asked for: after a pause in the typing. */
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQuery(typed), ffFast ? 250 : 0);
    return () => clearTimeout(t);
  }, [typed]);
  const [items, setItems] = useState<ProductRow[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** How many fit the search, and how many there are at all. null = nobody has said it yet. */
  const [count, setCount] = useState(0);
  const [total, setTotal] = useState<number | null>(null);
  const [busy, setBusy] = useState(true);
  const [syncing, setSyncing] = useState(false);
  // The watchdog's verdict. The sync reporting "done" only means it finished;
  // this is the separate check that the SITE actually equals Rivhit, field by
  // field, and it is the number worth putting on screen.
  const [audit, setAudit] = useState<{ checked_at: string; status: string; differences: number | null; summary: Record<string, unknown> } | null>(null);
  const [auditing, setAuditing] = useState(false);
  const [runs, setRuns] = useState<SyncRun[]>([]);
  const [runsState, setRunsState] = useState<"wait" | "ok" | "failed">("wait");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // Load errors get their own state (separate from sync messages) so a stale
  // "load failed" never lingers after a later successful load — and vice versa.
  const [loadErr, setLoadErr] = useState("");

  // A once-a-minute tick: relative times ("לפני X דקות") stay fresh, and the
  // runs list refreshes so server-side (cron) syncs show up while the tab is open.
  const [now, setNow] = useState(() => Date.now());

  // The groups the SITE hides while Rivhit still sells them. This is the one
  // reason a category the owner's father ticks in Rivhit "does not sync": the
  // API never reports Rivhit's ticks, so the site's own list decides, and a
  // group hidden here stays hidden through every update — by design, at the
  // owner's request. It has to be visible on the dashboard, not two clicks
  // away, or it reads as a broken sync.
  type HiddenGroup = { group_id: number; name: string; products: number; active: number; hidden: boolean };
  const [hiddenGroups, setHiddenGroups] = useState<HiddenGroup[]>([]);
  const [unhiding, setUnhiding] = useState<number | null>(null);
  const loadHiddenGroups = useCallback(async () => {
    const { data } = await supabase.rpc("catalog_groups");
    const rows = ((data ?? []) as HiddenGroup[]).filter((g) => g.hidden && g.products > 0);
    // Rivhit's own housekeeping groups (999 = "ניגמרים", 9999 = "לא פעילים")
    // are hidden on purpose and never something the father would tick.
    setHiddenGroups(rows.filter((g) => g.group_id !== 999 && g.group_id !== 9999));
  }, []);
  // Group moves the sync recognised in Rivhit (rivhit_moves, written by the
  // trg_log_rivhit_move trigger when rivhit-sync v21+ records an item's real
  // group). Above all: items the owner's father moved to "ניגמרים" — the site
  // hides them within one sync run, and this is where he can SEE that it did.
  // The one-time catch-up of older moves is flagged `initial` and not shown.
  type Move = { name: string | null; from_group: number | null; from_category: string | null; to_group: number | null; to_category: string | null; detected_at: string };
  const [moves, setMoves] = useState<Move[]>([]);
  const [movesOpen, setMovesOpen] = useState(false);
  const loadMoves = useCallback(async () => {
    const since = new Date(Date.now() - 14 * 86400000).toISOString();
    const { data } = await supabase
      .from("rivhit_moves")
      .select("name,from_group,from_category,to_group,to_category,detected_at")
      .eq("initial", false)
      .gte("detected_at", since)
      .order("detected_at", { ascending: false })
      .limit(200);
    setMoves((data as Move[]) ?? []);
  }, []);

  // Loaded together with the audit verdict: the three answer the same question
  // ("does the site show what Rivhit sells?") and refresh together.
  const loadAudit = useCallback(async () => {
    loadHiddenGroups();
    loadMoves();
    const { data } = await supabase.rpc("latest_sync_audit");
    const row = Array.isArray(data) ? data[0] : data;
    if (row) setAudit(row);
  }, [loadHiddenGroups, loadMoves]);

  const showGroup = async (g: HiddenGroup) => {
    if (unhiding) return;
    if (!window.confirm(`להציג באתר את הקבוצה ״${g.name}״ (${howMany(g.products, "מוצר אחד", "מוצרים")})? המוצרים שלה יופיעו ללקוחות בעדכון הבא, תוך 15 דקות לכל היותר.`)) return;
    setUnhiding(g.group_id);
    setMsg(null);
    const { error } = await supabase.rpc("set_group_hidden", { p_group: g.group_id, p_hidden: false });
    setUnhiding(null);
    if (error) { setMsg({ ok: false, text: `הצגת הקבוצה ״${g.name}״ נכשלה — לא השתנה כלום.` }); return; }
    setMsg({ ok: true, text: `הקבוצה ״${g.name}״ חזרה לאתר.` });
    loadHiddenGroups();
  };

  const runAudit = async () => {
    setAuditing(true);
    setMsg(null);
    // The old verdict stays on the screen, so it has to be said when nothing was checked.
    const { error } = await supabase.functions.invoke("rivhit-audit", { body: {} });
    if (error) setMsg({ ok: false, text: "הבדיקה נכשלה. נסו שוב בעוד דקה." });
    await loadAudit();
    setAuditing(false);
  };

  const loadRuns = useCallback(async () => {
    const { data, error } = await supabase.from("rivhit_sync_runs").select("*").order("created_at", { ascending: false }).limit(5);
    // No answer is not "never updated": what is known stays.
    if (error) { setRunsState((s) => (s === "ok" ? s : "failed")); return []; }
    const rows = (data as SyncRun[]) ?? [];
    setRuns(rows);
    setRunsState("ok");
    return rows;
  }, []);

  useEffect(() => {
    const t = setInterval(() => {
      setNow(Date.now());
      loadRuns();
    }, 60000);
    return () => clearInterval(t);
  }, [loadRuns]);

  /** Only the newest question may fill the list: a slow answer to the first letters must not replace the last one. */
  const loadNo = useRef(0);
  /** A pack size saved while the list is on its way is put on top of it (freshList.ts). */
  const list = useRef(new FreshList<ProductRow>());
  const load = useCallback(async () => {
    const no = ++loadNo.current;
    const read = list.current.begin();
    setBusy(true);
    // One condition for every word, in any order. As one piece of text a product was not found by its own name: Rivhit
    // writes two spaces in every tenth name, and the screen shows one. "_" = any one character, for the quotation marks
    // of a phone (Rivhit has only ' and ").
    const words = sanitizeQuery(query).split(" ").filter(Boolean).map((w) => w.replace(/[`´‘’“”׳״\\]/g, "_"));
    let q = supabase.from("products").select("id,name,price,sku,picture_link,stock_quantity,rotation_override,display_qty,display_name,carton_qty,min_order_qty,order_step,sell_by", { count: "exact" }).eq("is_active", true);
    for (const w of words) q = q.or(`name.ilike.%${w}%,sku.ilike.%${w}%,barcode.ilike.%${w}%`);
    const { data, count, error } = await q.order("name").range(0, 49);
    // Also when he typed on meanwhile: how many there are at all does not depend on it.
    if (!error && !words.length) setTotal(count ?? 0);
    if (no !== loadNo.current) return;
    if (error) {
      // Don't render a fake "0 מוצרים" on a failed fetch — keep what we have.
      setLoadErr("טעינת הקטלוג נכשלה.");
      setBusy(false);
      return;
    }
    setLoadErr("");
    setItems(list.current.take(read, (data as ProductRow[]) ?? []) ?? []); setCount(count ?? 0); setBusy(false);
  }, [query]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { loadRuns(); }, [loadRuns]);
  useEffect(() => { loadAudit(); }, [loadAudit]);

  // ---- packaging editor helpers ----
  const toggleSelect = useCallback((id: string) => {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  // Merge saved packaging fields back into the visible list, so the row
  // summary refreshes instantly without a refetch.
  const mergeRows = useCallback((ids: string[], patch: Partial<ProductRow>) => {
    const idSet = new Set(ids);
    const change = (xs: ProductRow[]) => xs.map((x) => (idSet.has(x.id) ? { ...x, ...patch } : x));
    list.current.confirm(change);
    setItems(change);
  }, []);

  const selectedIds = useMemo(() => Array.from(selected), [selected]);

  const runSync = async (accept = false) => {
    setSyncing(true); setMsg(null);
    try {
      const { data, error } = await supabase.functions.invoke("rivhit-sync", { body: { mode: "sync", what: "both", ...(accept ? { accept: true } : {}) } });
      if (error) throw error;
      const runId = (data as { run_id?: string } | null)?.run_id;
      // Show the fresh "running" row right away (headline flips to
      // "מתעדכן עכשיו…"), then poll every ~3s up to ~60s. Each poll reloads
      // the runs list, so the headline and the log update live.
      setNow(Date.now());
      await loadRuns();
      let finished = false;
      for (let i = 0; i < 20 && runId; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        setNow(Date.now());
        const rows = await loadRuns();
        const row = rows.find((x) => x.id === runId);
        if (row && row.status !== "running") {
          finished = true;
          break;
        }
      }
      if (runId && !finished) {
        // Polling window elapsed while the sync is still running — say so
        // instead of silently re-enabling the button with no result.
        setMsg({ ok: true, text: "העדכון נמשך ברקע — הכותרת למעלה תתעדכן לבד כשהוא יסתיים." });
      }
      await load();
    } catch {
      setMsg({ ok: false, text: "העדכון לא יצא לדרך. בדקו את החיבור ונסו שוב בעוד דקה." });
    } finally {
      setSyncing(false);
    }
  };

  // ---- status headline, computed from the freshest run ----
  const latest = runs[0];
  let headText = runsState === "wait" ? "בודקים מתי היה העדכון האחרון…"
    : runsState === "failed" ? "לא הצלחנו לבדוק מתי היה העדכון האחרון."
      : "עוד לא בוצע עדכון — הוא יתחיל אוטומטית בקרוב";
  let headColor: string = tokens.dim;
  if (latest) {
    if (latest.status === "done") {
      // Staleness watchdog: the products cron runs every 15 min, so if the
      // newest successful run is much older than that the sync itself has
      // stopped — a plain green "succeeded 3h ago" would hide a real outage.
      const ageMin = Math.floor(Math.max(0, now - new Date(latest.finished_at ?? latest.created_at).getTime()) / 60000);
      if (ageMin > 40) {
        headText = `⚠ הסנכרון האחרון היה ${heAgo(latest.finished_at ?? latest.created_at, now)}, והוא אמור לרוץ כל 15 דקות. לחצו על ״עדכון עכשיו״.`;
        headColor = "#C0143C";
      } else {
        headText = `✓ הסנכרון תקין — עודכן ${heAgo(latest.finished_at ?? latest.created_at, now)}`;
        headColor = "#1A7A4D";
      }
    } else if (latest.status === "error") {
      headText = `⚠ בעיה בעדכון האחרון — ${heAgo(latest.finished_at ?? latest.created_at, now)}`;
      headColor = "#C0143C";
    } else {
      const runMin = Math.floor(Math.max(0, now - new Date(latest.created_at).getTime()) / 60000);
      if (runMin >= 10) {
        headText = `עדכון תקוע? רץ כבר ${runMin} דקות`;
        headColor = "#B45309";
      } else {
        headText = "מתעדכן עכשיו…";
        headColor = "#2563EB";
      }
    }
  }
  const shortList = latest?.status === "error" && !!latest.error?.startsWith("SHORT_LIST:");
  // Numbers from the freshest run that actually finished successfully.
  const lastDone = runs.find((r) => r.status === "done");
  const lastNumbers = lastDone ? syncNumbers(lastDone.summary) : "";

  return (
    <>
      <div style={{ background: tokens.surface, border: `1px solid ${tokens.border}`, borderRadius: 14, padding: "1.1rem 1.2rem", marginBottom: "1.25rem", display: "grid", gap: "0.7rem" }}>
        <div>
          <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.25rem", color: headColor, lineHeight: 1.4 }}>{headText}</div>
          {latest?.status === "error" && latest.error && (
            <div style={{ fontFamily: tokens.assistant, fontSize: "0.82rem", color: "#C0143C", marginTop: "0.2rem", lineHeight: 1.5 }}>{inHebrew(latest.error, "רווחית לא ענתה. העדכון ינסה שוב לבד.")}</div>
          )}
          {/* Rivhit named only a part of what the site shows (supabase/functions/rivhit-sync/guard.ts). */}
          {shortList && (
            <div style={{ display: "grid", justifyItems: "start", gap: "0.5rem", marginTop: "0.5rem" }}>
              <div style={{ fontFamily: tokens.assistant, fontSize: "0.88rem", color: tokens.body, lineHeight: 1.5 }}>האתר ממשיך עם הרשימה הקודמת ובודק שוב לבד. אם נכנסתם לרווחית וראיתם שבאמת נשארו שם רק אלה, אפשר לעדכן בכל זאת.</div>
              <button onClick={() => { if (window.confirm("בדקתם ברווחית שהרשימה שם מלאה? מה שחסר בה ירד מהאתר מיד.")) void runSync(true); }} disabled={syncing} style={ghostBtn}>בדקתי ברווחית, לעדכן בכל זאת</button>
            </div>
          )}
          <div style={{ fontFamily: tokens.assistant, fontSize: "0.8rem", color: tokens.dim, marginTop: "0.3rem" }}>
            עדכון אוטומטי: מלאי ומחירים כל 15 דקות · קטלוג ולקוחות: פעם ביום, לפנות בוקר
          </div>
        </div>
        {lastNumbers && (
          <div style={{ fontFamily: tokens.assistant, fontSize: "0.92rem", color: tokens.body }}>{lastNumbers}</div>
        )}
        <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          <div>
            <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>{total === null ? "… מוצרים פעילים" : howMany(total, "מוצר פעיל אחד", "מוצרים פעילים")}</div>
            <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>מסונכרן מרווחית (קריאה בלבד) — לא משנה דבר ברווחית.</div>
          </div>
          <button onClick={() => void runSync()} disabled={syncing} style={solidBtnA(syncing)}>{syncing ? "מעדכן…" : "עדכון עכשיו"}</button>
        </div>
        {/* Sync HEALTH, which is a different question from "did the sync run".
            Every hour a watchdog compares all ~8,950 Rivhit items against the
            site field by field — name, price, מק״ט, ברקוד, קטגוריה, קבוצה,
            מלאי — and this is its verdict. Products the owner hid on purpose
            are not counted as drift. */}
        <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          <div style={{ minWidth: 200, flex: 1 }}>
            <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: audit?.status === "in_sync" ? "#1A7A4D" : audit?.status === "drift" ? "#C0143C" : tokens.text }}>
              {audit?.status === "in_sync" && "✓ האתר תואם לרווחית ב-100%"}
              {audit?.status === "drift" && `⚠ ${howMany(Number(audit.differences ?? 0), "הבדל אחד", "הבדלים")} בין רווחית לאתר`}
              {audit?.status === "error" && "⚠ בדיקת ההתאמה נכשלה"}
              {!audit && "בדיקת ההתאמה לרווחית"}
            </div>
            <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>
              {audit
                ? `נבדק ${dateTimeHe(audit.checked_at)} · ${auditLine(audit.summary)}`
                : "משווה כל פריט ברווחית מול האתר — שם, מחיר, מק״ט, ברקוד, קטגוריה ומלאי. רץ אוטומטית כל שעה."}
            </div>
          </div>
          <button onClick={runAudit} disabled={auditing} style={{ ...ghostBtn, whiteSpace: "nowrap" }}>
            {auditing ? "בודק…" : "בדיקה עכשיו"}
          </button>
        </div>
        {(() => {
          // 999 = "ניגמרים" in Rivhit. Into it = hidden from customers; out of
          // it into a sold group = back on sale.
          const out = moves.filter((m) => m.to_group === 999);
          const back = moves.filter((m) => m.from_group === 999 && m.to_group !== 999);
          return (
            <div role="region" aria-label="מוצרים שהועברו לניגמרים ברווחית" style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem" }}>
              <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.05rem", color: tokens.text }}>
                {out.length > 0
                  ? out.length === 1 ? "✓ זוהה מוצר אחד שהועבר ל״ניגמרים״ ברווחית — הוסתר מהאתר" : `✓ זוהו ${num(out.length)} מוצרים שהועברו ל״ניגמרים״ ברווחית — הוסתרו מהאתר`
                  : "✓ העברה ל״ניגמרים״ ברווחית מזוהה אוטומטית"}
              </div>
              <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body, lineHeight: 1.6 }}>
                {out.length > 0 ? "ב-14 הימים האחרונים. " : "ב-14 הימים האחרונים לא הועבר מוצר. "}
                מוצר שמועבר ל״ניגמרים״ ברווחית יורד מהאתר בעדכון הבא — תוך 15 דקות, או מיד עם ״עדכון עכשיו״ — ומופיע כאן.
                {back.length > 0 ? ` ${howMany(back.length, "מוצר אחד חזר", "מוצרים חזרו")} מ״ניגמרים״ למכירה.` : ""}
                {" "}שכחו להעביר מוצר? <Link href="/admin/finished" style={{ color: tokens.accent, display: "inline-block", padding: "0.7rem 0", margin: "-0.7rem 0" }}>מעבירים אותו מכאן</Link>.
              </div>
              {moves.length > 0 && (
                <>
                  <button onClick={() => setMovesOpen((v) => !v)} aria-expanded={movesOpen} style={{ ...ghostBtn, marginTop: "0.5rem" }}>
                    {movesOpen ? "הסתרת הרשימה" : `הצגת הרשימה (${moves.length.toLocaleString("he-IL")})`}
                  </button>
                  {movesOpen && (
                    <div style={{ display: "grid", gap: "0.3rem", marginTop: "0.5rem", maxHeight: 360, overflowY: "auto" }}>
                      {moves.map((m, i) => {
                        const gone = m.to_group === 999;
                        const returned = m.from_group === 999 && !gone;
                        return (
                          <div key={i} style={{ display: "flex", alignItems: "baseline", gap: "0.5rem", flexWrap: "wrap", border: `1px solid ${tokens.border}`, borderRadius: 8, padding: "0.35rem 0.6rem", background: "#fff" }}>
                            <span style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "0.72rem", whiteSpace: "nowrap", padding: "0.1rem 0.45rem", borderRadius: 999, color: gone ? "#C0143C" : returned ? "#1A7A4D" : tokens.body, background: gone ? "rgba(192,20,60,0.08)" : returned ? "rgba(37,199,126,0.12)" : tokens.surface }}>
                              {gone ? "ירד מהאתר" : returned ? "חזר למכירה" : "עבר קטגוריה"}
                            </span>
                            <span style={{ flex: 1, minWidth: 140, fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.text }}>{m.name}</span>
                            <span style={{ fontFamily: tokens.assistant, fontSize: "0.75rem", color: tokens.dim }}>
                              {(m.from_category || "—")} ← {(m.to_category || "—")} · {dateTimeHe(m.detected_at)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })()}
        {hiddenGroups.length > 0 && (
          <div role="region" aria-label="קבוצות שרווחית מוכרת והאתר מסתיר" style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem" }}>
            <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.05rem", color: "#B45309" }}>
              {hiddenGroups.length === 1 ? "קבוצה אחת" : `${hiddenGroups.length.toLocaleString("he-IL")} קבוצות`} שרווחית מוכרת והאתר מסתיר לפי בקשתכם
            </div>
            <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body, lineHeight: 1.6, maxWidth: 720 }}>
              רווחית לא מוסרת לאתר את הסימון (״וי״) של הקבוצות, ולכן <strong>סימון ברווחית לא מחזיר קבוצה שהוסתרה כאן</strong> — גם אחרי ״עדכון עכשיו״.
              כדי שקבוצה כזאת תופיע, לוחצים ״להציג״ כאן פעם אחת. מוצרים חדשים בקבוצה מוצגת מגיעים לבד תוך 15 דקות.
            </div>
            <div style={{ display: "grid", gap: "0.4rem", marginTop: "0.6rem" }}>
              {hiddenGroups.map((g) => (
                <div key={g.group_id} style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap", border: "1px solid rgba(180,83,9,0.35)", background: "rgba(180,83,9,0.06)", borderRadius: 10, padding: "0.5rem 0.7rem" }}>
                  <div style={{ flex: 1, minWidth: 160, fontFamily: tokens.assistant, fontSize: "0.9rem", color: tokens.text }}>
                    <strong>{g.name}</strong> <span style={{ color: tokens.dim }}>· קבוצה {g.group_id} · {howMany(g.products, "מוצר אחד", "מוצרים")} ברווחית, 0 באתר</span>
                  </div>
                  <button onClick={() => showGroup(g)} disabled={unhiding !== null} aria-label={`להציג את הקבוצה ${g.name} באתר`} style={{ ...ghostBtn, whiteSpace: "nowrap", opacity: unhiding !== null ? 0.6 : 1 }}>
                    {unhiding === g.group_id ? "מציג…" : "להציג באתר"}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
        <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          <div>
            <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>מוצרים שנגמרו</div>
            <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>מוצר נגמר ועדיין מופיע באתר? מוצאים אותו כאן ולוחצים ״נגמר״: הוא עובר ל״ניגמרים״ ברווחית ויורד מהאתר. אפשר להחזיר בלחיצה.</div>
          </div>
          <Link href="/admin/finished" style={{ ...ghostBtn, textDecoration: "none", whiteSpace: "nowrap" }}>מוצרים שנגמרו ←</Link>
        </div>
        <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          <div>
            <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>הסתרה מהאתר</div>
            <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>מוצר או קטגוריה שנמחקו ברווחית ועדיין מופיעים? מסתירים כאן, וההסתרה גוברת על העדכון — הם לא יחזרו. שום דבר לא נמחק, אפשר להחזיר בלחיצה.</div>
          </div>
          <Link href="/admin/hidden" style={{ ...ghostBtn, textDecoration: "none", whiteSpace: "nowrap" }}>הסתרה מהאתר ←</Link>
        </div>
        {featureFlags.ff_inventory_count && (
          <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
            <div>
              <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>ספירת מלאי</div>
              <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>סורקים ברקוד, מזינים כמה יש על המדף ושומרים. בסוף רואים את ההפרשים מול רווחית ומאשרים פעם אחת — רק הפריטים שנספרו מתעדכנים.</div>
            </div>
            <Link href="/admin/inventory" style={{ ...ghostBtn, textDecoration: "none", whiteSpace: "nowrap" }}>פתיחת ספירת מלאי ←</Link>
          </div>
        )}
        {featureFlags.ff_quotes && (
          <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
            <div>
              <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>הצעות מחיר</div>
              <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>מחפשים הצעה מרווחית, מלקטים אותה בסריקה, מתקנים כמויות ושולחים לאישור. כאן גם מאשרים את התיקונים של העובדים.</div>
            </div>
            <Link href="/admin/quotes" style={{ ...ghostBtn, textDecoration: "none", whiteSpace: "nowrap" }}>פתיחת הצעות המחיר ←</Link>
          </div>
        )}
        {staff?.owner && (
          <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
            <div>
              <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>ניהול הרשאות</div>
              <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>מי בצוות רואה מה: בעלים, מנהלים, ספירת מלאי וצפייה בלבד. רק בעלים רואים את המסך הזה.</div>
            </div>
            <Link href="/admin/team" style={{ ...ghostBtn, textDecoration: "none", whiteSpace: "nowrap" }}>ניהול הרשאות ←</Link>
          </div>
        )}
        <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          <div>
            <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>גבייה</div>
            <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>מי חייב, כמה וכמה זמן, עם החשבוניות הפתוחות, טלפון ותזכורת בוואטסאפ. לכל לקוח יש כרטיס: מה קנה, מתי ובכמה.</div>
          </div>
          <Link href="/admin/collect" style={{ ...ghostBtn, textDecoration: "none", whiteSpace: "nowrap" }}>מי חייב ←</Link>
        </div>
        <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          <div>
            <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>דוחות</div>
            <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>מכירות לפי חודש, הלקוחות הגדולים והמוצרים הנמכרים, לפי החשבוניות ברווחית.</div>
          </div>
          <Link href="/admin/reports" style={{ ...ghostBtn, textDecoration: "none", whiteSpace: "nowrap" }}>פתיחת הדוחות ←</Link>
        </div>
        <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          <div>
            <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>לקוחות</div>
            <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>כל מי שרשום במערכת — חיפוש לפי שם עסק, איש קשר, טלפון, אימייל או ח״פ, עם כתובת המשלוח וההזמנות של כל אחד.</div>
          </div>
          <Link href="/admin/customers" style={{ ...ghostBtn, textDecoration: "none", whiteSpace: "nowrap" }}>רשימת הלקוחות ←</Link>
        </div>
        <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          <div>
            <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>גיבוי</div>
            <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>הזמנות, לקוחות, מוצרים עם מחירים ומלאי, והצעות מחיר, בקובץ אקסל אחד. עובד גם כשרווחית לא עונה.</div>
          </div>
          <BackupButton style={ghostBtn} />
        </div>
        <MirrorCard />
        {featureFlags.ff_agent_customers && (
          <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
            <div>
              <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>סוכנים</div>
              <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>פתיחת סוכן חדש — חשבון מוכן להתחברות, תקרת הנחה ומספר הסוכן ברווחית — ורשימת הסוכנים עם הלקוחות של כל אחד.</div>
            </div>
            <Link href="/admin/agents" style={{ ...ghostBtn, textDecoration: "none", whiteSpace: "nowrap" }}>יצירת סוכן ←</Link>
          </div>
        )}
        <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          <div>
            <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>שינוי מחירים</div>
            <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>מחיר לכל הלקוחות או ללקוחות מסוימים — נשמר בנפרד ממחיר רווחית, הסנכרון לא מוחק אותו.</div>
          </div>
          <Link href="/admin/prices" style={{ ...ghostBtn, textDecoration: "none", whiteSpace: "nowrap" }}>ניהול המחירים ←</Link>
        </div>
        <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          <div>
            <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>קטלוגים מותאמים ללקוחות</div>
            <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>בוחרים מוצרים ללקוח מסוים (למשל רשת) ושולחים לו קישור שמציג רק אותם.</div>
          </div>
          <Link href="/admin/collections" style={{ ...ghostBtn, textDecoration: "none", whiteSpace: "nowrap" }}>ניהול הקטלוגים ←</Link>
        </div>
        <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          <div>
            <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>יישור תמונות</div>
            <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>תמונה שצולמה עקום? עוברים עליהן ומסובבים בלחיצה.</div>
          </div>
          <Link href="/admin/images-review" style={{ ...ghostBtn, textDecoration: "none", whiteSpace: "nowrap" }}>פתיחת מסך היישור ←</Link>
        </div>
        {/* The free-angle screen got six PRs of work but no navigation link —
            it was unreachable except by typing the URL. */}
        <div style={{ borderTop: `1px solid ${tokens.border}`, paddingTop: "0.8rem", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          <div>
            <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.1rem", color: tokens.text }}>תיקון תמונות — זווית חופשית</div>
            <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>סרגל לכל זווית (0–359°), גלילה אינסופית, ומעקב אילו תמונות כבר נבדקו.</div>
          </div>
          <Link href="/admin/fix-images" style={{ ...ghostBtn, textDecoration: "none", whiteSpace: "nowrap" }}>פתיחת מסך התיקון ←</Link>
        </div>
      </div>
      {msg && <StickyAnswer text={msg.text} ok={msg.ok} onClose={() => setMsg(null)} />}
      {loadErr && (
        <StickyAnswer text={loadErr}>
          <button onClick={() => void load()} style={ghostBtn}>נסו שוב</button>
        </StickyAnswer>
      )}

      {runs.length > 0 && (
        <div style={{ marginBottom: "1.25rem" }}>
          <div style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.8rem", color: tokens.dim, marginBottom: "0.4rem" }}>עדכונים אחרונים</div>
          {runs.map((r) => {
            const st = SYNC_STATUS_HE[r.status] ?? { word: r.status, color: tokens.dim };
            const what = syncWhatHe(r.what);
            const nums = syncNumbers(r.summary);
            return (
              <div key={r.id} style={{ fontFamily: tokens.assistant, fontSize: "0.8rem", color: tokens.body, display: "flex", gap: "0.6rem", padding: "0.15rem 0", flexWrap: "wrap" }}>
                <span style={{ color: tokens.dim }}>{heAgo(r.created_at, now)}</span>
                <span>{syncModeHe(r.mode)}{what ? ` ${what}` : ""}</span>
                <span style={{ fontWeight: 700, color: st.color }}>{st.word}</span>
                {nums && <span>· {nums}</span>}
                {r.status === "error" && inHebrew(r.error) && <span style={{ color: "#C0143C" }}>· {inHebrew(r.error)}</span>}
              </div>
            );
          })}
        </div>
      )}

      {!featureFlags.ff_display_quantities && (
        <p style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body, background: tokens.surface, border: `1px dashed ${tokens.border}`, borderRadius: 10, padding: "0.55rem 0.9rem", marginBottom: "1rem", lineHeight: 1.6 }}>
          💡 שינויים במארזים נשמרים כאן מיד, אבל באתר הלקוחות המכירה במארזים שלמים תופעל רק כשנדליק את האפשרות — עד אז הלקוחות ממשיכים להזמין כרגיל.
        </p>
      )}

      <input aria-label="חיפוש מוצר לפי שם או קוד" placeholder="🔍 חיפוש מוצר / קוד…" value={typed} onChange={(e) => setTyped(e.target.value)} style={{ width: "100%", minHeight: 44, fontFamily: tokens.assistant, fontSize: "0.95rem", padding: "0.6rem 0.9rem", borderRadius: 12, border: `1px solid ${tokens.border}`, background: "#fff", color: tokens.text, marginBottom: "0.5rem" }} />
      <p style={{ fontFamily: tokens.assistant, fontSize: "0.8rem", color: tokens.dim, marginBottom: "0.8rem" }}>
        לחצו על מוצר כדי לערוך את המארז שלו · סמנו ✓ כמה מוצרים יחד לעדכון קבוצתי
      </p>

      {selectedIds.length > 0 && (
        <BulkBar
          ids={selectedIds}
          onApplied={mergeRows}
          onClear={() => setSelected(new Set())}
        />
      )}

      {busy && !(ffFast && items.length) ? (
        <p style={{ fontFamily: tokens.assistant, color: tokens.dim }}>טוען…</p>
      ) : (
        <div aria-busy={busy} style={{ display: "grid", gap: "0.4rem", opacity: busy ? 0.6 : 1 }}>
          {items.map((p) => {
            const isOpen = expandedId === p.id;
            const sum = packagingSummary(p);
            return (
              <div key={p.id} style={{ border: `1px solid ${isOpen ? tokens.accent : tokens.border}`, borderRadius: 10, background: "#fff", overflow: "hidden" }}>
                {/* On a phone the code and the price stand in a second line: in one they were pushed out of the card. */}
                <div
                  onClick={() => setExpandedId(isOpen ? null : p.id)}
                  style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.2rem 0.8rem", padding: "0.5rem 0.9rem", cursor: "pointer" }}
                >
                  {/* As big as a finger, up to the edge of the card: a tap beside the box opened the editor. */}
                  <label onClick={(e) => e.stopPropagation()} style={{ display: "grid", placeItems: "center", width: 44, height: 44, margin: "-0.5rem -0.9rem -0.5rem -0.4rem", flexShrink: 0, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={selected.has(p.id)}
                      onChange={() => toggleSelect(p.id)}
                      aria-label={`סימון ${p.name} לעדכון קבוצתי`}
                      style={{ width: 20, height: 20, accentColor: tokens.accent, cursor: "pointer" }}
                    />
                  </label>
                  <span style={{ width: 40, height: 40, flexShrink: 0, borderRadius: 8, border: `1px solid ${tokens.border}`, overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "1.3rem" }}>
                    <ProductImage pictureLink={p.picture_link} name={p.name} rotation={p.rotation_override ?? 0} />
                  </span>
                  <span style={{ flex: 1, minWidth: 160 }}>
                    <span style={{ display: "block", fontFamily: tokens.assistant, fontSize: "0.9rem", color: tokens.text }}>{p.name}</span>
                    <span style={{ display: "block", fontFamily: tokens.assistant, fontSize: "0.76rem", fontWeight: sum.packSold ? 700 : 400, color: sum.packSold ? "#1A7A4D" : tokens.dim }}>
                      📦 {sum.text}
                    </span>
                  </span>
                  <span style={{ fontFamily: tokens.assistant, fontSize: "0.78rem", color: tokens.dim, marginInlineStart: "auto" }} dir="ltr">{p.sku}</span>
                  <span style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.95rem", color: tokens.text, minWidth: 64, textAlign: "left" }}>{ils(p.price)}</span>
                  {/* For the keyboard. Its click goes on to the row, which opens. */}
                  <button type="button" aria-expanded={isOpen} aria-label={`עריכת המארז של ${p.name}`}
                    style={{ width: 44, height: 44, margin: "-0.6rem -0.4rem -0.6rem -0.9rem", flexShrink: 0, background: "none", border: "none", fontFamily: tokens.assistant, fontSize: "0.7rem", color: tokens.dim, cursor: "pointer" }}>{isOpen ? "▲" : "▼"}</button>
                </div>
                {isOpen && <PackagingEditor key={p.id} p={p} onSaved={(patch) => mergeRows([p.id], patch)} />}
              </div>
            );
          })}
          {count > items.length && <p style={{ fontFamily: tokens.assistant, color: tokens.dim, fontSize: "0.82rem", textAlign: "center", marginTop: "0.5rem" }}>מוצגים {items.length} הראשונים · השתמשו בחיפוש למציאת מוצר</p>}
          {!busy && !loadErr && items.length === 0 && <p style={{ fontFamily: tokens.assistant, color: tokens.dim }}>{query.trim() ? `לא נמצא מוצר עבור ״${query.trim()}״.` : "אין מוצרים פעילים."}</p>}
        </div>
      )}
    </>
  );
}

function solidBtnA(busy: boolean): React.CSSProperties {
  return { fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.9rem", color: "#fff", background: tokens.accent, border: "none", minHeight: 44, padding: "0.7rem 1.4rem", borderRadius: 999, cursor: busy ? "default" : "pointer", opacity: busy ? 0.7 : 1 };
}

/* --------- Wave 3: per-product packaging (מארז) editor --------- */

const fieldLabel: React.CSSProperties = { fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.8rem", color: tokens.text };
const fieldHint: React.CSSProperties = { fontFamily: tokens.assistant, fontSize: "0.75rem", color: tokens.dim, lineHeight: 1.5 };
// Validation notes are warm amber, not alarm-red — the manager just needs a nudge.
const softWarn: React.CSSProperties = { fontFamily: tokens.assistant, fontSize: "0.78rem", color: "#B45309", lineHeight: 1.5 };
const editInput: React.CSSProperties = {
  fontFamily: tokens.assistant, fontSize: "0.9rem", minHeight: 44, padding: "0.5rem 0.7rem", borderRadius: 10,
  border: `1px solid ${tokens.border}`, background: "#fff", color: tokens.text, width: "100%",
};

function ToggleChip({ active, disabled, onClick, children }: { active: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      style={{
        fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.8rem", minHeight: 44, padding: "0.45rem 1rem", borderRadius: 999,
        border: `1px solid ${active ? "transparent" : tokens.border}`,
        background: active ? tokens.accent : "#fff", color: active ? "#fff" : tokens.body,
        cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.6 : 1,
      }}
    >
      {children}
    </button>
  );
}

function PackagingEditor({ p, onSaved }: { p: ProductRow; onSaved: (patch: Partial<ProductRow>) => void }) {
  const initName = (p.display_name || "מארז").trim() || "מארז";
  const initIsPreset = PACK_NAMES.includes(initName);
  const [qtyStr, setQtyStr] = useState(String(Math.floor(Number(p.display_qty) || 1)));
  const [nameChoice, setNameChoice] = useState<string>(initIsPreset ? initName : "custom");
  const [customName, setCustomName] = useState(initIsPreset ? "" : initName);
  const [cartonStr, setCartonStr] = useState(p.carton_qty ? String(Math.floor(Number(p.carton_qty))) : "");
  const [sellBy, setSellBy] = useState<"unit" | "display">(p.sell_by === "display" || p.sell_by === "carton" ? "display" : "unit");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState("");

  // Any edit clears the "✓ נשמר" mark and stale errors (runs once on mount too — harmless).
  useEffect(() => { setSaved(false); setErr(""); }, [qtyStr, nameChoice, customName, cartonStr, sellBy]);

  const packName = (nameChoice === "custom" ? customName : nameChoice).trim() || "מארז";

  const qtyNum = Number(qtyStr);
  const qtyOk = qtyStr.trim() !== "" && Number.isInteger(qtyNum) && qtyNum >= 1 && qtyNum <= 1000;
  const cartonEmpty = cartonStr.trim() === "";
  const cartonNum = Number(cartonStr);
  const cartonIsInt = Number.isInteger(cartonNum) && cartonNum >= 1;
  const cartonOk = cartonEmpty || (cartonIsInt && (!qtyOk || cartonNum >= qtyNum));

  const qtyWarn = qtyOk ? "" : "כמות היחידות במארז צריכה להיות מספר שלם בין 1 ל־1000.";
  const cartonWarn = cartonOk
    ? ""
    : cartonIsInt
      ? `קרטון שלם מכיל לפחות מארז אחד — הזינו ${qtyNum} או יותר (או השאירו ריק).`
      : "כמות היחידות בקרטון צריכה להיות מספר שלם — או להישאר ריקה.";

  // Live preview: exactly what the customer will experience, from the DRAFT values.
  const packSold = sellBy === "display" && qtyOk && qtyNum > 1;
  let preview = "";
  if (qtyOk) {
    if (packSold) {
      preview = `${packName} = ${qtyNum} יחידות · כל לחיצה על + מוסיפה עוד ${packName} (${qtyNum} יח׳)`;
    } else {
      const step = stepOf({ price: p.price, display_qty: qtyNum, sell_by: sellBy, order_step: p.order_step, min_order_qty: p.min_order_qty });
      const stepTxt = step > 1 ? `כל לחיצה על + מוסיפה ${step} יח׳` : "כל לחיצה על + מוסיפה יחידה אחת";
      preview = sellBy === "display" && qtyNum === 1
        ? `נמכר ביחידות (כי במארז יש רק יחידה אחת) · ${stepTxt}`
        : `נמכר ביחידות · ${stepTxt}`;
    }
    if (cartonOk && !cartonEmpty) {
      preview += packSold && cartonNum % qtyNum === 0
        ? ` · קרטון שלם = ${cartonNum} יח׳ (${cartonNum / qtyNum} × ${packName})`
        : ` · קרטון שלם = ${cartonNum} יח׳`;
    }
  }

  const canSave = qtyOk && cartonOk && !saving;
  const save = async () => {
    if (!canSave) return;
    setSaving(true); setErr(""); setSaved(false);
    const patch: Partial<ProductRow> = {
      display_qty: qtyNum,
      display_name: packName,
      carton_qty: cartonEmpty ? null : cartonNum,
      sell_by: sellBy,
    };
    const { data, error } = await supabase.from("products").update(patch).eq("id", p.id).select("id");
    if (error || !data || data.length === 0) {
      setErr("השמירה נכשלה. נסו שוב.");
    } else {
      onSaved(patch);
      setSaved(true);
    }
    setSaving(false);
  };

  return (
    <div style={{ borderTop: `1px solid ${tokens.border}`, background: tokens.surface, padding: "1rem 0.9rem", display: "grid", gap: "0.9rem" }}>
      <div style={{ display: "grid", gap: "0.35rem" }}>
        <span style={fieldLabel}>איך המוצר נמכר ללקוח?</span>
        <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
          <ToggleChip active={sellBy === "unit"} disabled={saving} onClick={() => setSellBy("unit")}>נמכר ביחידות</ToggleChip>
          <ToggleChip active={sellBy === "display"} disabled={saving} onClick={() => setSellBy("display")}>נמכר במארזים שלמים</ToggleChip>
        </div>
      </div>

      <div style={{ display: "grid", gap: "0.9rem", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
        <label style={{ display: "grid", gap: "0.3rem", alignContent: "start" }}>
          <span style={fieldLabel}>כמה יחידות במארז?</span>
          <input
            value={qtyStr}
            onChange={(e) => setQtyStr(e.target.value.replace(/\D/g, ""))}
            disabled={saving}
            inputMode="numeric"
            style={editInput}
          />
          <span style={fieldHint}>1 = נמכר ביחידות</span>
          {qtyWarn && <span style={softWarn}>{qtyWarn}</span>}
        </label>

        <label style={{ display: "grid", gap: "0.3rem", alignContent: "start" }}>
          <span style={fieldLabel}>איך קוראים למארז?</span>
          <select value={nameChoice} onChange={(e) => setNameChoice(e.target.value)} disabled={saving} aria-label="שם המארז" style={{ ...selStyle, width: "100%" }}>
            {PACK_NAMES.map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
            <option value="custom">שם אחר…</option>
          </select>
          {nameChoice === "custom" && (
            <input
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              disabled={saving}
              placeholder="למשל: שרוול, חבילה…"
              style={editInput}
            />
          )}
          <span style={fieldHint}>השם שהלקוח יראה ליד הכמות (מגש, מארז, דיספליי…)</span>
        </label>

        <label style={{ display: "grid", gap: "0.3rem", alignContent: "start" }}>
          <span style={fieldLabel}>כמה יחידות בקרטון שלם?</span>
          <input
            value={cartonStr}
            onChange={(e) => setCartonStr(e.target.value.replace(/\D/g, ""))}
            disabled={saving}
            inputMode="numeric"
            placeholder="לא חובה"
            style={editInput}
          />
          <span style={fieldHint}>לא חובה — אפשר להשאיר ריק</span>
          {cartonWarn && <span style={softWarn}>{cartonWarn}</span>}
        </label>
      </div>

      {preview && (
        <div style={{ fontFamily: tokens.assistant, fontSize: "0.88rem", color: tokens.text, background: "rgba(37,199,126,0.10)", border: "1px solid rgba(37,199,126,0.35)", borderRadius: 10, padding: "0.6rem 0.9rem", lineHeight: 1.6 }}>
          👁 מה הלקוח יראה: <strong>{preview}</strong>
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: "0.7rem", flexWrap: "wrap" }}>
        <button onClick={save} disabled={!canSave} style={{ ...solidBtnA(saving), padding: "0.55rem 1.4rem", fontSize: "0.85rem", opacity: canSave ? 1 : 0.6 }}>
          {saving ? "שומר…" : "שמירה"}
        </button>
        {saved && <span role="status" style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: "#1A7A4D", fontWeight: 700 }}>✓ נשמר</span>}
        {err && <span role="alert" style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: "#C0143C" }}>{err}</span>}
      </div>
    </div>
  );
}

// Bulk bar: set the same units-per-pack for every checked product in one update.
function BulkBar({ ids, onApplied, onClear }: {
  ids: string[];
  onApplied: (ids: string[], patch: Partial<ProductRow>) => void;
  onClear: () => void;
}) {
  const [val, setVal] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [isErr, setIsErr] = useState(false);

  // A stale "✓ עודכנו…" must not survive a change in what's selected.
  useEffect(() => { setMsg(""); setIsErr(false); }, [ids.length]);

  const n = Number(val);
  const valid = val.trim() !== "" && Number.isInteger(n) && n >= 1 && n <= 1000;

  const apply = async () => {
    if (!valid || saving) return;
    setSaving(true); setMsg(""); setIsErr(false);
    // One update for all: units-per-pack, and the matching sale mode —
    // more than one unit per pack means "sold in whole packs".
    const patch: Partial<ProductRow> = { display_qty: n, sell_by: n > 1 ? "display" : "unit" };
    const { data, error } = await supabase.from("products").update(patch).in("id", ids).select("id");
    if (error) {
      setMsg("העדכון הקבוצתי נכשל. נסו שוב.");
      setIsErr(true);
    } else {
      const updated = ((data as { id: string }[]) ?? []).map((r) => r.id);
      onApplied(updated, patch);
      // Report the ACTUAL count the DB confirmed — if fewer rows came back
      // than were selected, say so instead of claiming full success.
      const some = updated.length < ids.length;
      setIsErr(some);
      setMsg(!updated.length ? "לא עודכן אף מוצר. נסו שוב."
        : some ? `${updated.length === 1 ? "עודכן רק מוצר אחד" : `עודכנו רק ${updated.length}`} מתוך ${ids.length}. נסו שוב.`
          : updated.length === 1 ? "✓ עודכן מוצר אחד" : `✓ עודכנו ${updated.length} מוצרים`);
    }
    setSaving(false);
  };

  return (
    // It stays in the window: he ticks products far down in the list, and the field to fill in is up here.
    <div style={{ position: "sticky", top: "calc(var(--kt-header-h, 96px) + 6px)", zIndex: 29, boxShadow: "0 6px 18px rgba(0,0,0,0.12)", background: "#fff", border: `1px solid ${tokens.accent}`, borderRadius: 12, padding: "0.8rem 1rem", marginBottom: "1rem", display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap" }}>
      <span style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.85rem", color: tokens.text }}>
        עדכון קבוצתי · {howMany(ids.length, "מוצר אחד מסומן", "מסומנים")}
      </span>
      <span style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>לכל המסומנים: יחידות במארז =</span>
      <input
        value={val}
        onChange={(e) => setVal(e.target.value.replace(/\D/g, ""))}
        disabled={saving}
        inputMode="numeric"
        aria-label="יחידות במארז לכל המסומנים"
        style={{ ...editInput, width: 72, textAlign: "center", fontFamily: tokens.rubik, fontWeight: 700 }}
      />
      <button onClick={apply} disabled={!valid || saving} style={{ ...solidBtnA(saving), padding: "0.5rem 1.2rem", fontSize: "0.8rem", opacity: valid && !saving ? 1 : 0.6 }}>
        {saving ? "מעדכן…" : "עדכון"}
      </button>
      <button onClick={onClear} disabled={saving} style={{ ...ghostBtn, padding: "0.5rem 1rem", fontSize: "0.8rem" }}>ניקוי הבחירה</button>
      {msg && <span role={isErr ? "alert" : "status"} style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", fontWeight: 700, color: isErr ? "#C0143C" : "#1A7A4D" }}>{msg}</span>}
      {!valid && val.trim() !== "" && <span style={softWarn}>כמות היחידות צריכה להיות מספר שלם בין 1 ל־1000.</span>}
      <span style={{ ...fieldHint, flexBasis: "100%" }}>
        1 = נמכר ביחידות, יותר מ־1 = במארזים שלמים. שם המארז והקרטון לא משתנים.
      </span>
    </div>
  );
}

/* ---------------- Customers (site accounts ↔ Rivhit) ---------------- */
type SiteProfile = {
  id: string;
  email: string | null;
  full_name: string;
  business_name: string;
  phone: string;
  role: string;
  rivhit_customer_id: number | null;
  // Optional: column may not exist until discount-setup.sql is applied.
  discount_percent?: number | null;
  vat_number?: string | null;
  // His agent, and how he got him: "rivhit" = with the card (supabase/2026-10-agent-customers.sql).
  agent_user_id?: string | null;
  agent_source?: string | null;
};
type RivhitCustomer = { rivhit_id: number; name: string; city: string; phone: string; email: string };

const digits = (s: string) => (s || "").replace(/\D/g, "");

// Everyone who opened his own account through "לקוח קיים" (ff_rivhit_express)
// — the owner asked to see each one. Read through the rivhit-express function
// (manager JWT), because the record lives where only the server can write it:
// a customer cannot take himself off this list by editing his own profile.
// The account was linked to a Rivhit card because the ח״פ or phone typed
// matched that card; "ניתוק מהכרטיס" takes the card away — link, discount,
// agent and the copied business name — and refuses that card at this door
// from then on (it can still be linked by hand below).
type ExpressRow = {
  id: string; full_name: string; business_name: string; phone: string;
  linked_to: number | null; card: number; card_name: string; at: string; revoked: boolean;
};

async function expressCall(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.functions.invoke("rivhit-express", { body });
  if (!error) return (data as Record<string, unknown>) ?? {};
  try {
    const j = await (error as { context?: Response }).context?.json();
    if (j && typeof j === "object") return j as Record<string, unknown>;
  } catch { /* fall through */ }
  return { error: "הפעולה נכשלה. נסו שוב." };
}

function ExpressSignups({ onChanged }: { onChanged: () => void }) {
  const [rows, setRows] = useState<ExpressRow[] | null>(null);
  const [err, setErr] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  // "סיסמה חדשה": a phone account has no mailbox for a reset link, so the
  // owner sets one here and tells the customer.
  const [pwFor, setPwFor] = useState<string | null>(null);
  const [pwVal, setPwVal] = useState("");
  const [rowMsg, setRowMsg] = useState<{ id: string; ok: boolean; text: string; password?: string } | null>(null);
  // Taken once per mount — render itself must stay pure.
  const [recent] = useState(() => Date.now() - 30 * 86_400_000);

  useEffect(() => {
    let live = true;
    void expressCall({ action: "admin_list" }).then((r) => {
      if (!live) return;
      if (Array.isArray(r.rows)) { setRows(r.rows as ExpressRow[]); setErr(""); }
      else setErr("טעינת הרשימה נכשלה.");
    });
    return () => { live = false; };
  }, [reloadKey]);

  const revoke = async (row: ExpressRow) => {
    if (!window.confirm(`לנתק את ${row.full_name || "החשבון"} מכרטיס ${row.card}? ההנחה, הסוכן והמחירים של הכרטיס יוסרו מהחשבון, והכרטיס לא יוכל להיכנס שוב דרך ״לקוח קיים״.`)) return;
    setBusyId(row.id);
    setRowMsg(null);
    const r = await expressCall({ action: "admin_revoke", user_id: row.id });
    setBusyId(null);
    if (r.ok === true) { setReloadKey((n) => n + 1); onChanged(); }
    // In his row: above a long list nobody read it, and a stranger kept the card.
    else setRowMsg({ id: row.id, ok: false, text: inHebrew(r.error, "הניתוק נכשל. נסו שוב.") });
  };

  const savePassword = async (row: ExpressRow) => {
    // What is saved is what he reads out: a phone's keyboard likes to put a space after a word, and nobody sees it.
    const password = pwVal.trim();
    if (password.length < 6) { setRowMsg({ id: row.id, ok: false, text: "לפחות 6 תווים." }); return; }
    setBusyId(row.id);
    const r = await expressCall({ action: "admin_set_password", user_id: row.id, password });
    setBusyId(null);
    if (r.ok === true) {
      setRowMsg({ id: row.id, ok: true, text: "", password });
      setPwFor(null); setPwVal("");
    } else setRowMsg({ id: row.id, ok: false, text: inHebrew(r.error, "השמירה נכשלה. נסו שוב.") });
  };

  const n = rows?.length ?? 0;
  return (
    <section aria-label="נרשמו לבד דרך לקוח קיים" style={{ border: "1px solid rgba(37,199,126,0.35)", background: "rgba(37,199,126,0.06)", borderRadius: 14, padding: "0.9rem 1.1rem", marginBottom: "1.25rem" }}>
      <h3 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.02rem", color: tokens.text, margin: 0 }}>
        נכנסו לבד דרך ״לקוח קיים״ {rows ? `(${n.toLocaleString("he-IL")})` : ""}
      </h3>
      <p style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body, margin: "0.3rem 0 0.6rem", lineHeight: 1.5 }}>
        כל אחד הקליד ח״פ או טלפון שרשום בכרטיס שלו ברווחית, והחשבון חובר לכרטיס אוטומטית עם המחירים שלו. לא מכירים מישהו? ״ניתוק מהכרטיס״.
      </p>
      {err && (
        <p role="alert" style={{ fontFamily: tokens.assistant, fontSize: "0.9rem", color: "#C0143C", margin: "0 0 0.5rem" }}>
          {err}{" "}
          <button type="button" onClick={() => { setErr(""); setReloadKey((n) => n + 1); }} style={ghostBtn}>נסו שוב</button>
        </p>
      )}
      {rows === null && !err && <p style={{ fontFamily: tokens.assistant, fontSize: "0.9rem", color: tokens.dim, margin: 0 }}>טוען…</p>}
      {rows !== null && n === 0 && <p style={{ fontFamily: tokens.assistant, fontSize: "0.9rem", color: tokens.dim, margin: 0 }}>עוד אף אחד.</p>}
      {rows !== null && n > 0 && (
        <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: "0.45rem" }}>
          {rows.map((p) => (
            <li key={p.id} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.4rem 0.8rem", background: "#fff", border: `1px solid ${tokens.border}`, borderRadius: 10, padding: "0.55rem 0.8rem" }}>
              {Date.parse(p.at) >= recent && !p.revoked && (
                <span style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.72rem", color: "#fff", background: "#1A7A4D", borderRadius: 999, padding: "0.1rem 0.5rem" }}>חדש</span>
              )}
              <span style={{ fontFamily: tokens.rubik, fontWeight: 700, color: tokens.text }}>{p.card_name || p.business_name || "—"}</span>
              <span style={{ fontFamily: tokens.assistant, fontSize: "0.88rem", color: tokens.body }}>
                {p.full_name}{p.phone ? <> · <span dir="ltr">{p.phone}</span></> : null}
                {" · "}{new Date(p.at).toLocaleDateString("he-IL")}
              </span>
              <span style={{ fontFamily: tokens.assistant, fontSize: "0.82rem", color: p.revoked ? "#C0143C" : "#1A7A4D" }}>
                {p.revoked ? `נותק מכרטיס ${p.card}` : p.linked_to != null ? `מחובר לכרטיס ${p.linked_to}` : `כרטיס ${p.card}`}
              </span>
              <span style={{ marginInlineStart: "auto", display: "inline-flex", gap: "0.4rem", flexWrap: "wrap" }}>
                <button onClick={() => { setPwFor(pwFor === p.id ? null : p.id); setPwVal(""); setRowMsg(null); }} disabled={busyId === p.id}
                  style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.82rem", minHeight: 44, padding: "0.35rem 0.8rem", borderRadius: 999, border: `1px solid ${tokens.border}`, background: "#fff", color: tokens.text, cursor: "pointer" }}>
                  סיסמה חדשה
                </button>
                {!p.revoked && (
                  <button onClick={() => void revoke(p)} disabled={busyId === p.id}
                    style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.82rem", minHeight: 44, padding: "0.35rem 0.8rem", borderRadius: 999, border: "1px solid rgba(192,20,60,0.4)", background: "#fff", color: "#C0143C", cursor: "pointer" }}>
                    {busyId === p.id ? "רגע…" : "ניתוק מהכרטיס"}
                  </button>
                )}
              </span>
              {pwFor === p.id && (
                <span style={{ flexBasis: "100%", display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
                  <input value={pwVal} onChange={(e) => setPwVal(e.target.value)} dir="ltr" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-label={`סיסמה חדשה ל${p.full_name || "לקוח"}`} placeholder="סיסמה חדשה (לפחות 6 תווים)"
                    style={{ flex: "1 1 180px", minHeight: 44, fontFamily: tokens.assistant, fontSize: "0.95rem", padding: "0.4rem 0.7rem", borderRadius: 10, border: `1px solid ${tokens.border}` }} />
                  <button onClick={() => void savePassword(p)} disabled={busyId === p.id}
                    style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.85rem", minHeight: 44, padding: "0.4rem 1rem", borderRadius: 999, border: "none", background: tokens.accent, color: "#fff", cursor: "pointer" }}>
                    {busyId === p.id ? "שומר…" : "שמירה"}
                  </button>
                </span>
              )}
              {rowMsg?.id === p.id && (
                // It is written nowhere else: while it stands here the page does not load itself again (components/AutoUpdate.tsx).
                <span role={rowMsg.ok ? "status" : "alert"} data-autoupdate={rowMsg.password ? "wait" : undefined} style={{ flexBasis: "100%", fontFamily: tokens.assistant, fontSize: "0.88rem", color: rowMsg.ok ? "#1A7A4D" : "#C0143C" }}>
                  {/* Each of the two on its own, from the left: "Kerem2026!" was read out as "!Kerem2026". */}
                  {rowMsg.password ? <>נשמר. מסרו ל{p.full_name || "לקוח"}: טלפון <bdi dir="ltr">{p.phone || "—"}</bdi> והסיסמה <bdi dir="ltr" style={{ fontWeight: 700 }}>{rowMsg.password}</bdi></> : rowMsg.text}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function CustomersTab() {
  const [profiles, setProfiles] = useState<SiteProfile[]>([]);
  const [rivhit, setRivhit] = useState<RivhitCustomer[]>([]);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; onlyHere?: boolean } | null>(null);
  const [loadErr, setLoadErr] = useState("");

  const load = useCallback(async () => {
    setBusy(true);
    const [ps, cs] = await Promise.all([
      // select("*") on purpose: an explicit column list would 400 if
      // discount_percent doesn't exist in the DB yet; "*" degrades gracefully.
      supabase.from("profiles").select("*").order("created_at", { ascending: false }),
      supabase.from("customers").select("rivhit_id,name,city,phone,email").eq("is_active", true).order("name"),
    ]);
    if (ps.error || cs.error) {
      // A failed fetch is not "0 לקוחות" — surface it and keep existing data.
      setLoadErr("טעינת הלקוחות נכשלה.");
      setBusy(false);
      return;
    }
    setLoadErr("");
    setProfiles((ps.data as SiteProfile[]) ?? []);
    setRivhit((cs.data as RivhitCustomer[]) ?? []);
    setBusy(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  // The first card of each number, phone (its last 9 digits) and email. One pass over the cards, instead of one
  // for every account at every letter that is typed.
  const cards = useMemo(() => {
    const byId = new Map<number, RivhitCustomer>();
    const byPhone = new Map<string, RivhitCustomer>();
    const byEmail = new Map<string, RivhitCustomer>();
    for (const c of rivhit) {
      if (!byId.has(c.rivhit_id)) byId.set(c.rivhit_id, c);
      const phone = digits(c.phone).slice(-9);
      const email = (c.email || "").toLowerCase();
      if (!byPhone.has(phone)) byPhone.set(phone, c);
      if (!byEmail.has(email)) byEmail.set(email, c);
    }
    return { byId, byPhone, byEmail };
  }, [rivhit]);
  const cardOf = (p: SiteProfile) => (p.rivhit_customer_id != null ? cards.byId.get(p.rivhit_customer_id) : undefined);
  const suggestion = (p: SiteProfile): RivhitCustomer | undefined => {
    const ph = digits(p.phone);
    return (ph.length >= 9 ? cards.byPhone.get(ph.slice(-9)) : undefined) ?? (p.email ? cards.byEmail.get(p.email.toLowerCase()) : undefined);
  };

  /** The discount that an account had before it was linked on this screen. */
  const beforeLink = useRef(new Map<string, number>());
  const link = async (p: SiteProfile, rivhitId: number | null) => {
    setSavingId(p.id);
    setMsg(null);
    // The answer is the row as it is now: in the same moment the database gave the account the discount of the card
    // (trg_pull_discount_on_link), and that is the one the customer pays with.
    const { data, error } = await supabase.from("profiles").update({ rivhit_customer_id: rivhitId }).eq("id", p.id).select("*").maybeSingle();
    const row = data as SiteProfile | null;
    if (error || !row) setMsg({ ok: false, text: rivhitId === null ? "הניתוק נכשל. נסו שוב." : "שמירת הקישור נכשלה. נסו שוב." });
    else {
      setProfiles((ps) => ps.map((x) => (x.id === p.id ? { ...x, ...row } : x)));
      // The card puts its discount over the one he had, also 0 over 12, and gives him its agent. Neither goes away with
      // the card. Whoever linked the wrong one has to know, with the old number: it is written nowhere else.
      const has = discountPct(row.discount_percent);
      if (rivhitId !== null) beforeLink.current.set(p.id, discountPct(p.discount_percent));
      const had = beforeLink.current.get(p.id) ?? has;
      const agent = rivhitId === null && row.agent_source === "rivhit" ? profiles.find((x) => x.id === row.agent_user_id) : undefined;
      const changed = had !== has && `ההנחה הקבועה שלו היא עכשיו ${has}%, ולפני הקישור הייתה ${had}%.`;
      const stayed = [
        changed || (has > 0 && `ההנחה הקבועה שלו, ${has}%, נשארה.`),
        (changed || has > 0) && "אפשר לשנות אותה כאן.",
        agent && `הסוכן שבא עם הכרטיס, ${nameOf(agent)}, נשאר. אפשר לשנות אותו ברשימת הלקוחות.`,
      ].filter(Boolean);
      const text = rivhitId === null ? stayed.length && [`״${nameOf(p)}״ נותק מהכרטיס.`, ...stayed].join(" ")
        : had > 0 && changed && `״${nameOf(p)}״ קושר לכרטיס. ${changed} אפשר לשנות אותה כאן.`;
      if (text) setMsg({ ok: true, onlyHere: !!changed, text });
    }
    setSavingId(null);
  };

  // The same way as in /admin/customers: the function checks the number again and writes the change into the log. Only
  // customers have a fixed discount; one that is left on another account can still be changed here, as before.
  const saveDiscount = async (p: SiteProfile, percent: number) => {
    setSavingId(p.id);
    setMsg(null);
    const { error } = p.role === "customer"
      ? await supabase.rpc("set_customer_discount", { p_customer: p.id, p_percent: percent })
      : await supabase.from("profiles").update({ discount_percent: percent }).eq("id", p.id);
    if (error) setMsg({ ok: false, text: inHebrew(error.message, "שמירת ההנחה נכשלה. נסו שוב.") });
    else setProfiles((ps) => ps.map((x) => (x.id === p.id ? { ...x, discount_percent: percent } : x)));
    setSavingId(null);
  };

  // Search over everything the manager knows a customer by — business name,
  // contact name, email, phone, ח״פ — AND the name of the linked Rivhit card, so
  // typing the name as it appears in Rivhit finds the site account too. The
  // same rules as in /admin/customers (components/people.ts).
  const shown = useMemo(() => {
    const fits = finder(query);
    if (!fits) return profiles;
    return profiles.filter((p) => {
      const linked = p.rivhit_customer_id != null ? cards.byId.get(p.rivhit_customer_id) : undefined;
      return fits([p.business_name, p.full_name, p.email, linked?.name, p.rivhit_customer_id], [p.phone, p.vat_number]);
    });
  }, [profiles, cards, query]);

  if (busy && !(ffFast && profiles.length)) return <p style={{ fontFamily: tokens.assistant, color: tokens.dim }}>טוען לקוחות…</p>;

  return (
    <>
      <div style={{ background: tokens.surface, border: `1px solid ${tokens.border}`, borderRadius: 14, padding: "1rem 1.2rem", marginBottom: "1.25rem" }}>
        <p style={{ fontFamily: tokens.assistant, color: tokens.body, fontSize: "0.9rem", lineHeight: 1.6 }}>
          {(!loadErr || profiles.length > 0) && `${howMany(profiles.length, "חשבון אחד", "חשבונות")} באתר · ${howMany(rivhit.length, "לקוח אחד", "לקוחות")} ברווחית. `}קשרו כל חשבון לכרטיס
          הלקוח שלו ברווחית — כך נזהה אוטומטית כל הזמנה, ובעתיד גם מחירון אישי. (קריאה בלבד — לא משנה כלום ברווחית.)
        </p>
      </div>
      {msg && <StickyAnswer text={msg.text} ok={msg.ok} onlyHere={msg.onlyHere} onClose={() => setMsg(null)} />}
      {loadErr && (
        <StickyAnswer text={loadErr}>
          <button onClick={() => void load()} style={ghostBtn}>נסו שוב</button>
        </StickyAnswer>
      )}

      {featureFlags.ff_rivhit_express && (
        <ExpressSignups onChanged={() => void load()} />
      )}

      <input
        type="search"
        aria-label="חיפוש לקוח לפי שם, טלפון או אימייל"
        placeholder="🔍 חיפוש לקוח…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        style={{ width: "100%", fontFamily: tokens.assistant, fontSize: "1rem", padding: "0.8rem 1rem", borderRadius: 12, border: `1px solid ${tokens.border}`, background: tokens.surface, color: tokens.text, marginBottom: "0.9rem" }}
      />
      {query.trim() !== "" && (
        <p style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, marginBottom: "0.8rem" }}>
          {shown.length === 0
            ? "לא נמצא לקוח שמתאים לחיפוש — בודקים איות, או מחפשים לפי הטלפון."
            : `${shown.length === 1 ? "נמצא אחד" : `נמצאו ${num(shown.length)}`} מתוך ${num(profiles.length)}`}
        </p>
      )}

      {/* While the accounts are read again nothing here can be changed: a discount may not be the one on the screen. */}
      <div inert={busy} style={{ display: "grid", gap: "0.8rem", opacity: busy ? 0.6 : 1 }}>
        {shown.map((p) => {
          const linked = cardOf(p);
          const sug = !p.rivhit_customer_id ? suggestion(p) : undefined;
          return (
            <div key={p.id} style={{ border: `1px solid ${tokens.border}`, borderRadius: 14, padding: "1rem 1.2rem", background: "#fff" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: "0.8rem", flexWrap: "wrap", alignItems: "center" }}>
                <div>
                  <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1rem", color: tokens.text, overflowWrap: "anywhere" }}>
                    <bdi>{nameOf(p)}</bdi>{" "}
                    {(p.role === "manager" || p.role === "agent") && <span style={{ marginInlineStart: 8, fontFamily: tokens.rubik, fontSize: "0.68rem", color: "#fff", background: tokens.accent, padding: "0.15rem 0.6rem", borderRadius: 999 }}>{p.role === "manager" ? "מנהל" : "סוכן"}</span>}
                  </div>
                  <div style={{ fontFamily: tokens.assistant, fontSize: "0.82rem", color: tokens.body, overflowWrap: "anywhere" }}>
                    {/* A phone account has no e-mail, and some have no name: a dot only between two things. */}
                    {[p.full_name, p.email && !isPhoneLoginEmail(p.email) && <span dir="ltr">{p.email}</span>, p.phone && <span dir="ltr" style={{ display: "inline-block" }}>{p.phone}</span>]
                      .filter(Boolean).map((x, i) => <span key={i}>{i > 0 && " · "}{x}</span>)}
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
                  {linked ? (
                    <>
                      <span style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: "#1A7A4D", fontWeight: 700 }}>
                        ✓ מקושר: <bdi>{linked.name}</bdi> <span dir="ltr">#{linked.rivhit_id}</span>
                      </span>
                      <button onClick={() => link(p, null)} disabled={savingId === p.id} style={{ ...ghostBtn, padding: "0.4rem 0.9rem", fontSize: "0.78rem" }}>ניתוק</button>
                    </>
                  ) : (
                    <LinkPicker rivhit={rivhit} suggestion={sug} saving={savingId === p.id} onPick={(id) => link(p, id)} />
                  )}
                </div>
              </div>
              {(p.role === "customer" || discountPct(p.discount_percent) > 0) && (
                <DiscountEditor
                  name={nameOf(p)}
                  current={discountPct(p.discount_percent)}
                  saving={savingId === p.id}
                  onSave={(n) => saveDiscount(p, n)}
                />
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

const nameOf = (p: SiteProfile) => p.business_name || p.full_name || (isPhoneLoginEmail(p.email) ? "" : p.email) || "לקוח";

// Inline editor for a customer's fixed discount, shown on every customer's row.
function DiscountEditor({ name, current, saving, onSave }: { name: string; current: number; saving: boolean; onSave: (n: number) => void }) {
  const [val, setVal] = useState(String(current || 0));
  useEffect(() => { setVal(String(current || 0)); }, [current]);
  // What is no discount (an emptied field, "7..5", 150) can not be saved, and never becomes another number.
  const n = percentOf(val, 99);
  const empty = val.trim() === "";
  const dirty = n !== null && n !== current;
  const save = () => { if (n !== null && sureOfDiscount(n, name)) onSave(n); };
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginTop: "0.7rem", paddingTop: "0.7rem", borderTop: `1px dashed ${tokens.border}`, flexWrap: "wrap" }}>
      <span style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: current > 0 ? "#1A7A4D" : tokens.body, fontWeight: current > 0 ? 700 : 400 }}>
        🎁 הנחה קבועה:
      </span>
      <input
        value={val}
        onChange={(e) => setVal(e.target.value)}
        // What he types takes the place of the old number: with the cursor before a 0, a 5 became 50.
        onFocus={(e) => e.currentTarget.select()}
        // Left empty, it shows again what he really has.
        onBlur={() => { if (empty) setVal(String(current || 0)); }}
        onKeyDown={(e) => { if (e.key === "Enter" && dirty && !saving) save(); }}
        disabled={saving}
        inputMode="decimal"
        autoComplete="off"
        dir="ltr"
        aria-label="אחוז הנחה קבועה"
        aria-invalid={(n === null && !empty) || undefined}
        // A stored number is not something that he is just typing (components/AutoUpdate.tsx).
        data-autoupdate={val === String(current || 0) ? "ignore" : undefined}
        style={{ width: 64, minHeight: 44, fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.9rem", padding: "0.35rem 0.5rem", borderRadius: 8, border: `1px solid ${n === null && !empty ? "#B45309" : tokens.border}`, background: "#fff", color: tokens.text, textAlign: "center" }}
      />
      <span style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim }}>%</span>
      {dirty && (
        <button onClick={save} disabled={saving}
          style={{ ...ghostBtn, padding: "0.35rem 0.9rem", fontSize: "0.78rem", opacity: saving ? 0.6 : 1 }}>
          {saving ? "שומר…" : "שמירה"}
        </button>
      )}
      {n === null && !empty && <span role="alert" style={softWarn}>הנחה היא מספר בין 0 ל־99.</span>}
      {current > 0 && (n === current || empty) && (
        <span style={{ fontFamily: tokens.assistant, fontSize: "0.78rem", color: tokens.dim }}>
          הלקוח רואה את כל המחירים אחרי {current}% הנחה
        </span>
      )}
    </div>
  );
}

function LinkPicker({ rivhit, suggestion, saving, onPick }: {
  rivhit: RivhitCustomer[];
  suggestion?: RivhitCustomer;
  saving: boolean;
  onPick: (rivhitId: number) => void;
}) {
  const [q, setQ] = useState("");
  const found = useMemo(() => cardsFor(rivhit, q), [rivhit, q]);
  const matches = found.slice(0, 6);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem", minWidth: 240 }}>
      {suggestion && (
        <button onClick={() => onPick(suggestion.rivhit_id)} disabled={saving}
          style={{ fontFamily: tokens.assistant, fontSize: "0.82rem", color: "#1A1730", background: "rgba(37,199,126,0.12)", border: "1px solid rgba(37,199,126,0.4)", borderRadius: 10, minHeight: 44, padding: "0.45rem 0.7rem", cursor: "pointer", textAlign: "right" }}>
          💡 הצעה: <bdi>{suggestion.name}</bdi>{suggestion.city && ` (${suggestion.city})`} — לחצו לקישור
        </button>
      )}
      <input value={q} onChange={(e) => setQ(e.target.value)} aria-label="חיפוש לקוח רווחית לפי שם או טלפון" placeholder="🔍 חיפוש לקוח רווחית לפי שם/טלפון…"
        style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", minHeight: 44, padding: "0.45rem 0.7rem", borderRadius: 10, border: `1px solid ${tokens.border}`, background: "#fff", color: tokens.text }} />
      {matches.map((c) => (
        <button key={c.rivhit_id} onClick={() => onPick(c.rivhit_id)} disabled={saving}
          style={{ fontFamily: tokens.assistant, fontSize: "0.82rem", color: tokens.text, background: tokens.surface, border: `1px solid ${tokens.border}`, borderRadius: 10, minHeight: 44, padding: "0.45rem 0.7rem", cursor: "pointer", textAlign: "right" }}>
          <bdi>{c.name}</bdi>{c.city && ` · ${c.city}`}{c.phone && <> · <span dir="ltr">{c.phone}</span></>}
        </button>
      ))}
      {found.length > matches.length && <span style={fieldHint}>ועוד {num(found.length - matches.length)}. כדאי להקליד עוד.</span>}
      {q.trim() !== "" && !found.length && <span role="status" style={fieldHint}>לא נמצא כרטיס כזה ברווחית.</span>}
    </div>
  );
}

const ghostBtn: React.CSSProperties = {
  fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.9rem", color: tokens.accent, display: "inline-flex", alignItems: "center", justifyContent: "center",
  background: "#fff", border: `1px solid ${tokens.border}`, minHeight: 44, padding: "0.6rem 1.2rem", borderRadius: 999, cursor: "pointer",
};
const selStyle: React.CSSProperties = {
  fontFamily: tokens.assistant, fontSize: "0.9rem", minHeight: 44, padding: "0.5rem 0.8rem", borderRadius: 10,
  border: `1px solid ${tokens.border}`, background: "#fff", color: tokens.text,
};
/** The phone and the e-mail in an order: two links side by side, each as high as a finger. (marginLeft: the links themselves are ltr.) */
const contactLink: React.CSSProperties = { color: tokens.accent, display: "inline-flex", alignItems: "center", minHeight: 44, marginLeft: "0.8rem" };
