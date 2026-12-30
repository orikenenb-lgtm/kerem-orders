"use client";

// Manager screen: every person registered in the system, searchable.
//
// There was no way to see the customer list at all. The price screen loads
// customers, but only inside its own dialog and only to tick boxes — the owner
// could not answer "who is registered?", "what is this shop's phone number?" or
// "has this customer ever ordered?" without opening the Supabase dashboard.
//
// Read-only on purpose. Editing a customer's discount, role or address changes
// what he is charged and what he can see, so it stays out of a browse screen
// until it is asked for deliberately.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import SiteHeader from "../../components/SiteHeader";
import SiteFooter from "../../components/SiteFooter";
import { StatusBadge } from "../../components/StatusBadge";
import AdminFrame, { crumbLink } from "../components/AdminFrame";
import { finder, howMany, inHebrew, percentOf, sureOfDiscount } from "../components/people";
import { intoView } from "../components/StickyAnswer";
import { supabase } from "../../../lib/supabaseClient";
import { useAuth } from "../../../lib/auth";
import { tokens, ils, num } from "../../../lib/ui";
import { featureFlags } from "../../../lib/featureFlags";
import { isPhoneLoginEmail } from "../../../lib/phoneLogin";
import { toLogin } from "../../../lib/wanted";

type Person = {
  id: string;
  email: string | null;
  full_name: string | null;
  business_name: string | null;
  phone: string | null;
  role: string | null;
  created_at: string;
  vat_number: string | null;
  discount_percent: number | string | null;
  max_discount_percent?: number | string | null;
  city: string | null;
  street: string | null;
  house_number: string | null;
  zip_code: string | null;
  delivery_notes: string | null;
  rivhit_customer_id: number | null;
  // ff_agent_customers — present only when the flag is on (see COLS).
  rivhit_agent_id?: number | null;
  agent_user_id?: string | null;
  agent_source?: "rivhit" | "pulled" | "manager" | null;
};

type OrderStat = { orders: number; total: number; last: string | null };

type OrderLine = {
  id: string;
  product_name: string | null;
  product_sku: string | null;
  quantity: number | string | null;
  unit_price: number | string | null;
};

type CustomerOrder = {
  id: string;
  created_at: string;
  status: string | null;
  total: number | string | null;
  note: string | null;
  rivhit_doc_id: number | null;
  order_items: OrderLine[] | null;
};

const ffFast = featureFlags.ff_staff_fast;
const ffAdminOrders = featureFlags.ff_admin_customer_orders;
const ffAgentDiscounts = featureFlags.ff_agent_discounts;
const ffAgentCustomers = featureFlags.ff_agent_customers;

const SOURCE_HE: Record<string, string> = {
  rivhit: "לפי כרטיס הלקוח ברווחית",
  pulled: "הסוכן משך אליו",
  manager: "נקבע ידנית על ידי המנהל",
};

/** One page of a customer's history. 9 orders exist in the whole system today,
 *  but this screen must not become the reason the manager waits when that is
 *  900 — so it is capped and says so rather than silently truncating. */
const ORDER_PAGE = 50;

/** The answer to a save, and the box of the card where it was pressed: there it is shown. */
type Said = { at: "discount" | "role" | "agent"; ok: boolean; text: string };

function dateTimeHe(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.toLocaleDateString("he-IL")} ${d.toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" })}`;
}

/** What this customer buys most, by units, across the orders shown. The owner's
 *  question is "what do they order?" — nine separate order cards answer it only
 *  after he reads all nine and adds up in his head. */
function topProducts(orders: CustomerOrder[], take = 5) {
  const m = new Map<string, { name: string; qty: number; spend: number }>();
  for (const o of orders) {
    if (o.status === "cancelled") continue;
    for (const it of o.order_items ?? []) {
      const name = (it.product_name || "").trim() || "מוצר ללא שם";
      const qty = Number(it.quantity) || 0;
      const price = Number(it.unit_price) || 0;
      const prev = m.get(name) ?? { name, qty: 0, spend: 0 };
      m.set(name, { name, qty: prev.qty + qty, spend: prev.spend + qty * price });
    }
  }
  return [...m.values()].sort((a, b) => b.qty - a.qty).slice(0, take);
}

const COLS =
  "id,email,full_name,business_name,phone,role,created_at,vat_number,discount_percent,max_discount_percent,city,street,house_number,zip_code,delivery_notes,rivhit_customer_id" +
  // The agent columns exist only once the migration is applied; with the flag
  // off the select is byte-for-byte what it was.
  (ffAgentCustomers ? ",rivhit_agent_id,agent_user_id,agent_source" : "");

/** His e-mail, for a reader. Whoever signs in with his phone has only an inner address of the system. */
const mailOf = (p: Person) => (isPhoneLoginEmail(p.email) ? null : p.email);

function addressOf(p: Person): string {
  const line = [p.street, p.house_number].filter(Boolean).join(" ");
  return [line, p.city, p.zip_code].filter(Boolean).join(", ");
}

function dateHe(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("he-IL");
}

export default function CustomersAdminPage() {
  const router = useRouter();
  const { session, profile, isManager, isAgent, loading, confirmed } = useAuth();
  // An agent may open this screen, but sees a strictly smaller version of it:
  // no order history, no contact panel, just the customers and the one dial
  // they are allowed to turn. RLS backs this up — profiles_select only exposes
  // customer rows to an agent, so a hand-written query gets the same answer.
  // With ff_agent_customers an agent sees his OWN customers in full — contact
  // details and orders. RLS (profiles_select / orders_select) returns only
  // customers assigned to him, so this widens nothing beyond his own book.
  const canSeeOrders = isManager || (ffAgentCustomers && isAgent);
  const myCap = Number(profile?.max_discount_percent ?? 0) || 0;

  const [people, setPeople] = useState<Person[]>([]);
  const [stats, setStats] = useState<Map<string, OrderStat>>(new Map());
  // Whether the order history came back at all. Without this the screen has no
  // way to tell "this customer has never ordered" from "the orders query
  // failed", and it showed the first for both — which is a lie about the
  // business, on the screen the owner would use to decide who to call.
  const [statsFailed, setStatsFailed] = useState(false);
  /** False = nobody answered yet, so nothing is said about who has ordered. */
  const [statsKnown, setStatsKnown] = useState(false);
  const [busy, setBusy] = useState(true);
  const [err, setErr] = useState("");
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  // Per-customer order history, fetched only when that customer is opened.
  // Loading every order with its lines up front would make this list pay for
  // data the manager may never look at; today that is 36 rows, but the screen
  // should not need rewriting the first busy month.
  const [ordersByUser, setOrdersByUser] = useState<Map<string, CustomerOrder[]>>(new Map());
  const [ordersBusyFor, setOrdersBusyFor] = useState<string | null>(null);
  const [ordersErrFor, setOrdersErrFor] = useState<Map<string, string>>(new Map());
  const [savingFor, setSavingFor] = useState<string | null>(null);
  const [saveMsg, setSaveMsg] = useState<Map<string, Said>>(new Map());
  const say = useCallback((id: string, said: Said | null) => setSaveMsg((m) => {
    const next = new Map(m);
    if (said) next.set(id, said); else next.delete(id);
    return next;
  }), []);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // The ONLY write this screen performs. It goes through the RPC, never a
  // direct UPDATE, because the RPC is where the ceiling and the audit row live
  // — a direct write would be silently reverted by the profiles trigger anyway.
  const saveDiscount = useCallback(async (customerId: string, percent: number) => {
    setSavingFor(customerId);
    say(customerId, null);
    const { error } = await supabase.rpc("set_customer_discount", { p_customer: customerId, p_percent: percent });
    if (!mountedRef.current) return;
    setSavingFor(null);
    if (error) {
      // The database speaks Hebrew here on purpose: "ההנחה המקסימלית שלך היא
      // 15 אחוז" is the actual server refusal, not a guess made in the browser.
      say(customerId, { at: "discount", ok: false, text: inHebrew(error.message, "שמירת ההנחה נכשלה. נסו שוב.") });
      return;
    }
    setPeople((ps) => ps.map((x) => (x.id === customerId ? { ...x, discount_percent: percent } : x)));
    say(customerId, { at: "discount", ok: true, text: `נשמר: ${percent}% הנחה` });
  }, [say]);

  // Manager-only: promote/demote an agent and set their ceiling.
  const saveAgent = useCallback(async (userId: string, role: string, cap: number) => {
    setSavingFor(userId);
    say(userId, null);
    // Whoever is no agent any more gives his Rivhit number back. It stayed with him, and the next agent could not get
    // it: "מספר הסוכן כבר משויך למשתמש אחר", with no field left to take it away.
    const change = { role, max_discount_percent: cap, ...(ffAgentCustomers && role !== "agent" ? { rivhit_agent_id: null } : {}) };
    // The row that comes back decides: a rule of the database may leave it as it was, without an error.
    const { data, error } = await supabase.from("profiles").update(change).eq("id", userId).select("role").maybeSingle();
    if (!mountedRef.current) return;
    setSavingFor(null);
    if (error || data?.role !== role) { say(userId, { at: "role", ok: false, text: inHebrew(error?.message, "השמירה נכשלה. נסו שוב.") }); return; }
    setPeople((ps) => ps.map((x) => (x.id === userId ? { ...x, ...change } : x)));
    say(userId, { at: "role", ok: true, text: role === "agent" ? `נשמר: סוכן עד ${cap}%` : "נשמר: לקוח רגיל" });
  }, [say]);

  // ---- ff_agent_customers ------------------------------------------------
  // Which agent number each Rivhit card carries (manager only — RLS gives the
  // manager every card; an agent never needs this map). null = not known.
  const [cardAgent, setCardAgent] = useState<Map<number, number | null> | null>(null);
  // "all" | "none" | <agent profile id>
  const [agentFilter, setAgentFilter] = useState<string>("all");
  const [claimInput, setClaimInput] = useState("");
  const [claimBusy, setClaimBusy] = useState(false);
  const [claimMsg, setClaimMsg] = useState<{ ok: boolean; text: string } | null>(null);


  useEffect(() => {
    if (loading) return;
    if (!session) toLogin(router);
    // Whoever may not be here is sent away by the server's answer, not by the memory of his last visit.
    else if (!isManager && !(ffAgentDiscounts && isAgent) && confirmed) router.replace("/catalog");
  }, [loading, session, isManager, isAgent, confirmed, router]);

  // Debounced so typing does not re-filter on every keystroke once the list is
  // long — same 350ms the catalogue uses.
  useEffect(() => {
    const t = setTimeout(() => setQuery(input), 350);
    return () => clearTimeout(t);
  }, [input]);

  const loadPeople = useCallback(async (): Promise<boolean> => {
    const { data, error } = await supabase
      .from("profiles")
      .select(COLS)
      .order("business_name", { nullsFirst: false });
    if (!mountedRef.current) return false;
    if (error) { setErr("טעינת הלקוחות נכשלה. בדקו את החיבור."); setBusy(false); return false; }
    setErr("");
    setPeople((data as unknown as Person[]) ?? []);
    if (ffFast) setBusy(false);
    return true;
  }, []);

  const loadCards = useCallback(async () => {
    const { data: cards, error } = await supabase.from("customers").select("rivhit_id,agent_id");
    if (!mountedRef.current || error) return;
    setCardAgent(new Map(((cards ?? []) as { rivhit_id: number; agent_id: number | null }[]).map((c) => [c.rivhit_id, c.agent_id])));
  }, []);

  // Order history per person. The manager can already read every order on
  // /admin, so this adds no access — it just saves him from cross-checking
  // two screens to answer "did this customer ever order?".
  const loadStats = useCallback(async () => {
    const { data: orders, error: ordersErr } = await supabase
      .from("orders")
      .select("user_id,total,created_at,status");
    if (!mountedRef.current) return;
    setStatsKnown(true);
    if (ordersErr) {
      // The customer list itself loaded, so keep showing it — just stop
      // claiming anything about who has ordered.
      setStatsFailed(true);
      setStats(new Map());
      return;
    }
    setStatsFailed(false);
    const m = new Map<string, OrderStat>();
    for (const o of ((orders ?? []) as { user_id: string | null; total: number | string | null; created_at: string; status: string | null }[])) {
      if (!o.user_id) continue;
      // A cancelled order is not business done — count it in neither.
      if (o.status === "cancelled") continue;
      const prev = m.get(o.user_id) ?? { orders: 0, total: 0, last: null };
      m.set(o.user_id, {
        orders: prev.orders + 1,
        total: prev.total + (Number(o.total) || 0),
        last: !prev.last || o.created_at > prev.last ? o.created_at : prev.last,
      });
    }
    setStats(m);
  }, []);

  const load = useCallback(async () => {
    if (!isManager && !isAgent) return;
    setBusy(true);
    const cards = ffAgentCustomers && isManager;
    // None of the three depends on another. Each one is shown when it comes.
    if (ffFast) await Promise.all([loadPeople(), cards && loadCards(), loadStats()]);
    else if (await loadPeople()) { if (cards) await loadCards(); await loadStats(); }
    if (mountedRef.current) setBusy(false);
  }, [isManager, isAgent, loadPeople, loadCards, loadStats]);

  useEffect(() => { load(); }, [load]);

  // Manager: fix a customer's agent by hand (null = none). Rivhit never
  // overrides a manual choice until it is released below.
  const setCustomerAgent = useCallback(async (customerId: string, agentId: string | null) => {
    setSavingFor(customerId);
    say(customerId, null);
    const { error } = await supabase.rpc("set_customer_agent", { p_customer: customerId, p_agent: agentId });
    if (!mountedRef.current) return;
    setSavingFor(null);
    if (error) { say(customerId, { at: "agent", ok: false, text: inHebrew(error.message, "השמירה נכשלה. נסו שוב.") }); return; }
    setPeople((ps) => ps.map((x) => (x.id === customerId ? { ...x, agent_user_id: agentId, agent_source: "manager" } : x)));
    say(customerId, { at: "agent", ok: true, text: agentId ? "נשמר: הסוכן נקבע ידנית" : "נשמר: ללא סוכן" });
  }, [say]);

  // Manager: drop the manual choice and go back to the Rivhit card's agent.
  const releaseCustomerAgent = useCallback(async (customerId: string) => {
    setSavingFor(customerId);
    say(customerId, null);
    const { data, error } = await supabase.rpc("release_customer_agent", { p_customer: customerId });
    if (!mountedRef.current) return;
    setSavingFor(null);
    if (error) { say(customerId, { at: "agent", ok: false, text: inHebrew(error.message, "השמירה נכשלה. נסו שוב.") }); return; }
    const agentId = (data as string | null) ?? null;
    setPeople((ps) => ps.map((x) => (x.id === customerId ? { ...x, agent_user_id: agentId, agent_source: agentId ? "rivhit" : null } : x)));
    say(customerId, { at: "agent", ok: true, text: "נשמר: השיוך חזר להיות לפי רווחית" });
  }, [say]);

  // Manager: "Rivhit agent N = this account". Returns how many customers moved.
  const saveAgentNumber = useCallback(async (userId: string, n: number | null) => {
    setSavingFor(userId);
    say(userId, null);
    const { data, error } = await supabase.rpc("set_agent_rivhit_number", { p_agent: userId, p_number: n });
    if (!mountedRef.current) return;
    setSavingFor(null);
    if (error) { say(userId, { at: "agent", ok: false, text: inHebrew(error.message, "השמירה נכשלה. נסו שוב.") }); return; }
    const moved = Number(data) || 0;
    say(userId, { at: "agent", ok: true, text: n
      ? `נשמר: מספר סוכן ${n} ברווחית${moved > 0 ? ` · ${howMany(moved, "לקוח אחד שויך", "לקוחות שויכו")} אליו` : ""}`
      : "נשמר: בלי מספר סוכן" });
    // Assignments may have changed for many rows — reload the list.
    void load();
  }, [load, say]);

  // Agent: pull a customer with no agent, by exact phone or ח.פ. The server
  // refuses anyone else's customer and anything ambiguous, in Hebrew.
  const claim = useCallback(async () => {
    const q = claimInput.trim();
    if (!q || claimBusy) return;
    if (q.replace(/\D/g, "").length < 8) { setClaimMsg({ ok: false, text: "הקלידו טלפון מלא או ח״פ (לפחות 8 ספרות)." }); return; }
    setClaimBusy(true);
    setClaimMsg(null);
    const { data, error } = await supabase.rpc("claim_customer", { p_query: q });
    if (!mountedRef.current) return;
    setClaimBusy(false);
    if (error) { setClaimMsg({ ok: false, text: inHebrew(error.message, "המשיכה נכשלה. נסו שוב.") }); return; }
    setClaimMsg({ ok: true, text: data ? `הלקוח ״${String(data)}״ משויך אליכם עכשיו.` : "הלקוח משויך אליכם עכשיו." });
    setClaimInput("");
    void load();
  }, [claimInput, claimBusy, load]);

  // One round trip per customer: the orders plus their lines, newest first.
  // RLS already lets a manager read every order and every order_item
  // (orders_select / order_items_select both fall back to is_manager()), so
  // this grants no access the account did not already have — it just puts the
  // answer on the screen the question is asked on.
  const loadOrders = useCallback(async (userId: string) => {
    if (!ffAdminOrders || !canSeeOrders) return;
    setOrdersBusyFor(userId);
    const { data, error } = await supabase
      .from("orders")
      .select("id,created_at,status,total,note,rivhit_doc_id,order_items(id,product_name,product_sku,quantity,unit_price)")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(ORDER_PAGE);
    if (!mountedRef.current) return;
    setOrdersBusyFor(null);
    if (error) {
      // Never leave a blank panel that reads like "this customer never ordered".
      setOrdersErrFor((m) => new Map(m).set(userId, "טעינת ההזמנות נכשלה. נסו שוב."));
      return;
    }
    setOrdersErrFor((m) => { const n = new Map(m); n.delete(userId); return n; });
    setOrdersByUser((m) => new Map(m).set(userId, (data as CustomerOrder[]) ?? []));
  }, [canSeeOrders]);

  const toggleCustomer = useCallback((id: string) => {
    say(id, null); // an old answer does not belong to this press
    setOpenId((cur) => {
      const next = cur === id ? null : id;
      if (next && ffAdminOrders && !ordersByUser.has(next)) void loadOrders(next);
      return next;
    });
  }, [ordersByUser, loadOrders, say]);

  // The people an agent can be assigned to: agents and the manager himself.
  const agents = useMemo(() => people.filter((p) => p.role === "agent" || p.role === "manager"), [people]);
  /** Nobody, or somebody whose right was taken away: his name stays written on the customer until another one is chosen. */
  const noAgent = useCallback((p: Person) => !agents.some((a) => a.id === p.agent_user_id), [agents]);
  const agentName = useCallback((id: string | null | undefined) => {
    if (!id) return null;
    const a = people.find((x) => x.id === id);
    return a ? (a.full_name || a.business_name || mailOf(a) || "סוכן") : "סוכן";
  }, [people]);
  const filter = agentFilter === "none" || agents.some((a) => a.id === agentFilter) ? agentFilter : "all";

  // An agent's own profile comes back from RLS (id = auth.uid()) but is not
  // one of his customers — keep it out of his list and his count.
  const everyone = useMemo(() => (ffAgentCustomers && !isManager ? people.filter((p) => p.role === "customer") : people), [people, isManager]);
  const shown = useMemo(() => {
    let list = everyone;
    if (ffAgentCustomers && isManager && filter !== "all") {
      list = list.filter((p) => p.role === "customer" && (filter === "none" ? noAgent(p) : p.agent_user_id === filter));
    }
    const fits = finder(query);
    return fits ? list.filter((p) => fits([p.business_name, p.full_name, mailOf(p), p.city, p.street, p.rivhit_customer_id], [p.phone, p.vat_number])) : list;
  }, [everyone, query, filter, isManager, noAgent]);

  const customerCount = everyone.filter((p) => p.role === "customer").length;

  if (loading || !(isManager || (ffAgentDiscounts && isAgent))) return <AdminFrame title="לקוחות" crumb="לקוחות" width={1100} />;

  return (
    <>
      <SiteHeader />
      <main id="main-content" tabIndex={-1} style={{ maxWidth: 1100, margin: "0 auto", padding: "clamp(1.25rem,4vw,2.5rem) clamp(1rem,4vw,2.5rem) 5rem" }}>
        {/* An agent has no /admin, so do not offer them a crumb that bounces
            them straight back to the catalogue. */}
        {isManager ? (
          <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, marginBottom: "0.8rem" }}>
            <Link href="/admin/?tab=products" style={crumbLink}>ניהול</Link> · לקוחות
          </div>
        ) : (
          <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, marginBottom: "0.8rem" }}>סוכן · לקוחות</div>
        )}
        <h1 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "clamp(1.5rem,4vw,2.2rem)", color: tokens.text }}>
          לקוחות
        </h1>
        <p style={{ fontFamily: tokens.assistant, color: tokens.body, marginTop: "0.4rem", maxWidth: 720 }}>
          {isManager
            ? "כל מי שרשום במערכת. אפשר לחפש לפי שם העסק, שם איש הקשר, אימייל, טלפון, ח״פ או עיר — ולפתוח כרטיס לקוח כדי לראות את כתובת המשלוח, ההנחה הקבועה, וכל ההזמנות שלו: מה בדיוק הזמין בכל הזמנה, באיזו כמות, באיזה מחיר, וכמה הוציא בסך הכול."
            : ffAgentCustomers
              ? `הלקוחות שמשויכים אליכם — לפי כרטיס הלקוח ברווחית, או שמשכתם אליכם. פתחו כרטיס כדי לראות פרטים והזמנות ולקבוע הנחה קבועה — עד ${myCap}% לפי ההרשאה שלכם. כל שינוי נרשם ביומן עם השם שלכם.`
              : `הלקוחות שלכם. פתחו כרטיס כדי לקבוע ללקוח הנחה קבועה — עד ${myCap}% לפי ההרשאה שלכם. כל שינוי נרשם ביומן עם השם שלכם.`}
        </p>

        {ffAgentCustomers && isAgent && !isManager && (
          <section aria-label="משיכת לקוח אליי" style={{ marginTop: "1rem", border: `1px solid ${tokens.border}`, borderRadius: 14, background: tokens.surface, padding: "0.9rem 1rem" }}>
            <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1rem", color: tokens.text }}>משיכת לקוח אליי</div>
            <p style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body, margin: "0.25rem 0 0.6rem" }}>
              לקוח שנרשם לאתר ועוד אין לו סוכן — מקלידים את הטלפון או הח״פ שלו, והוא עובר אליכם. לקוח של סוכן אחר רק המנהל מעביר.
            </p>
            <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
              <input
                inputMode="numeric"
                aria-label="טלפון או ח״פ של הלקוח"
                placeholder="טלפון או ח״פ"
                value={claimInput}
                onChange={(e) => setClaimInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void claim(); }}
                dir="ltr"
                style={{ flex: 1, minWidth: 180, minHeight: 44, fontFamily: tokens.assistant, fontSize: "1rem", padding: "0.5rem 0.8rem", borderRadius: 10, border: `1px solid ${tokens.border}`, background: "#fff", color: tokens.text }}
              />
              <button onClick={() => void claim()} disabled={claimBusy || !claimInput.trim()} style={{ ...miniBtn, fontWeight: 800, background: claimBusy || !claimInput.trim() ? "#fff" : tokens.accent, color: claimBusy || !claimInput.trim() ? tokens.dim : "#fff" }}>
                {claimBusy ? "מושך…" : "משיכה אליי"}
              </button>
            </div>
            {claimMsg && (
              <p role={claimMsg.ok ? "status" : "alert"} style={{ fontFamily: tokens.assistant, fontSize: "0.88rem", color: claimMsg.ok ? "#1A7A4D" : "#C0143C", margin: "0.5rem 0 0" }}>{claimMsg.text}</p>
            )}
          </section>
        )}

        <div style={{ position: "sticky", top: "var(--kt-header-h, 96px)", zIndex: 40, background: "rgba(255,255,255,0.94)", backdropFilter: "blur(8px)", padding: "1rem 0", marginTop: "0.5rem" }}>
          <input
            type="search"
            aria-label="חיפוש לקוח (שם עסק / איש קשר / אימייל / טלפון / ח״פ / עיר)"
            placeholder="🔍 חיפוש לקוח…"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            style={{ width: "100%", fontFamily: tokens.assistant, fontSize: "1rem", padding: "0.85rem 1rem", borderRadius: 14, border: `1px solid ${tokens.border}`, background: tokens.surface, color: tokens.text }}
          />
          <p style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, marginTop: "0.5rem" }}>
            {busy
              ? "טוען…"
              : err && !people.length
                ? ""
                : query.trim()
                  ? `${num(shown.length)} מתוך ${num(everyone.length)}`
                  : everyone.length === customerCount
                    ? howMany(customerCount, "לקוח רשום אחד", "לקוחות רשומים")
                    : `${num(everyone.length)} רשומים, מהם ${howMany(customerCount, "לקוח אחד", "לקוחות")}`}
          </p>
          {ffAgentCustomers && isManager && people.length > 0 && (
            <div role="group" aria-label="סינון לפי סוכן" style={{ display: "flex", gap: "0.4rem", overflowX: "auto", paddingBottom: "0.2rem", marginTop: "0.4rem" }}>
              {[
                { key: "all", label: "כולם", n: people.length },
                { key: "none", label: "ללא סוכן", n: people.filter((p) => p.role === "customer" && noAgent(p)).length },
                ...agents.map((a) => ({ key: a.id, label: agentName(a.id) + (a.rivhit_agent_id ? ` · ${a.rivhit_agent_id}` : ""), n: people.filter((p) => p.role === "customer" && p.agent_user_id === a.id).length })),
              ].map((c) => (
                <button key={c.key} onClick={() => setAgentFilter(c.key)} aria-pressed={filter === c.key}
                  style={{ ...miniBtn, whiteSpace: "nowrap", background: filter === c.key ? tokens.accent : "#fff", color: filter === c.key ? "#fff" : tokens.body, borderColor: filter === c.key ? "transparent" : tokens.border }}>
                  {c.label} ({num(c.n)})
                </button>
              ))}
            </div>
          )}
        </div>

        {err && (
          <div style={{ marginTop: "1rem" }}>
            <p role="alert" style={{ fontFamily: tokens.assistant, color: "#C0143C", marginBottom: "0.6rem" }}>{err}</p>
            <button onClick={load} style={miniBtn}>נסו שוב</button>
          </div>
        )}

        {!busy && !err && shown.length === 0 && (
          <p style={{ fontFamily: tokens.assistant, color: tokens.dim, marginTop: "1.5rem" }}>
            {query.trim() ? `לא נמצא לקוח עבור ״${query.trim()}״.` : filter !== "all" ? "אין לקוחות בסינון הזה." : "עוד לא נרשם אף לקוח."}
          </p>
        )}

        <div style={{ display: "grid", gap: "0.7rem", marginTop: "1rem" }}>
          {shown.map((p) => {
            const st = stats.get(p.id);
            const discount = Number(p.discount_percent) || 0;
            const open = openId === p.id;
            const title = p.business_name || p.full_name || mailOf(p) || "לקוח";
            const said = saveMsg.get(p.id);
            return (
              <div key={p.id} style={{ border: `1px solid ${open ? tokens.accent : tokens.border}`, borderRadius: 16, background: "#fff", padding: "0.9rem 1rem" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "0.7rem", flexWrap: "wrap" }}>
                  <div style={{ flex: 1, minWidth: 190 }}>
                    <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1rem", color: tokens.text, overflowWrap: "anywhere" }}>
                      <bdi>{title}</bdi>{" "}
                      {(p.role === "manager" || p.role === "agent") && (
                        <span style={{ marginInlineStart: "0.5rem", fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.65rem", color: "#fff", background: tokens.accent, padding: "0.12rem 0.45rem", borderRadius: 999 }}>{p.role === "manager" ? "מנהל" : "סוכן"}</span>
                      )}
                    </div>
                    <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim }}>
                      {p.business_name && p.full_name ? `${p.full_name} · ` : ""}
                      <span dir="ltr">{p.phone || "בלי טלפון"}</span>
                    </div>
                  </div>
                  {ffAgentCustomers && isManager && p.role === "customer" && (
                    <span style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.75rem", color: p.agent_user_id ? tokens.body : tokens.dim, background: tokens.surface, border: `1px solid ${tokens.border}`, borderRadius: 999, padding: "0.2rem 0.6rem", whiteSpace: "nowrap" }}>
                      {!p.agent_user_id ? "ללא סוכן" : noAgent(p) ? `${agentName(p.agent_user_id)} (כבר לא סוכן)` : `סוכן: ${agentName(p.agent_user_id)}`}
                    </span>
                  )}
                  {discount > 0 && (
                    <span style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.75rem", color: "#1A7A4D", background: "rgba(37,199,126,0.12)", border: "1px solid rgba(37,199,126,0.4)", borderRadius: 999, padding: "0.2rem 0.6rem" }}>
                      הנחה קבועה {discount}%
                    </span>
                  )}
                  <span style={{ fontFamily: tokens.assistant, fontSize: "0.82rem", color: tokens.dim, whiteSpace: "nowrap" }}>
                    {!statsKnown
                      ? "…"
                      : statsFailed
                      ? "היסטוריית ההזמנות לא נטענה"
                      : st
                        ? `${howMany(st.orders, "הזמנה אחת", "הזמנות")} · ${ils(st.total)}`
                        : p.role === "customer" ? "עוד לא הזמין" : ""}
                  </span>
                  <button
                    onClick={() => toggleCustomer(p.id)}
                    aria-expanded={open}
                    style={{ ...miniBtn, background: open ? tokens.accent : "#fff", color: open ? "#fff" : tokens.text }}
                  >
                    {open ? "סגירה" : "פרטים"}
                  </button>
                </div>

                {open && canSeeOrders && (
                  <dl style={{ borderTop: `1px solid ${tokens.border}`, marginTop: "0.8rem", paddingTop: "0.8rem", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: "0.7rem 1.2rem" }}>
                    <Row label="אימייל" value={mailOf(p)} ltr />
                    <Row label="טלפון" value={p.phone} ltr />
                    <Row label="ח״פ / ע״מ" value={p.vat_number} ltr />
                    <Row label="כתובת למשלוח" value={addressOf(p) || null} />
                    <Row label="הערות למשלוח" value={p.delivery_notes} />
                    <Row label="נרשם בתאריך" value={dateHe(p.created_at)} />
                    <Row label="הזמנה אחרונה" value={st?.last ? dateHe(st.last) : "—"} />
                    <Row label="מספר לקוח ברווחית" value={p.rivhit_customer_id ? String(p.rivhit_customer_id) : "לא מקושר"} ltr={!!p.rivhit_customer_id} />
                  </dl>
                )}

                {open && ffAgentCustomers && isManager && (
                  <AgentPanel
                    person={p}
                    agents={agents}
                    leftName={p.agent_user_id && noAgent(p) ? agentName(p.agent_user_id) : null}
                    cardAgentNumber={p.rivhit_customer_id != null ? cardAgent && (cardAgent.get(p.rivhit_customer_id) ?? 0) : 0}
                    busy={savingFor === p.id}
                    said={said?.at === "agent" ? said : undefined}
                    onSetAgent={(agentId) => setCustomerAgent(p.id, agentId)}
                    onRelease={() => releaseCustomerAgent(p.id)}
                    onSaveNumber={(n) => saveAgentNumber(p.id, n)}
                  />
                )}

                {open && ffAgentDiscounts && (
                  <DiscountEditor
                    person={p}
                    isManager={isManager}
                    myCap={isManager ? 99 : myCap}
                    busy={savingFor === p.id}
                    said={said}
                    onSaveDiscount={(pct) => saveDiscount(p.id, pct)}
                    onSaveAgent={(role, cap) => saveAgent(p.id, role, cap)}
                  />
                )}

                {open && ffAdminOrders && canSeeOrders && (
                  <CustomerOrders
                    busy={ordersBusyFor === p.id}
                    err={ordersErrFor.get(p.id)}
                    orders={ordersByUser.get(p.id)}
                    onRetry={() => loadOrders(p.id)}
                  />
                )}
              </div>
            );
          })}
        </div>
      </main>
      <SiteFooter />
    </>
  );
}

/** The one control an agent is allowed to touch, and the manager's controls for
 *  appointing agents. Every write goes through set_customer_discount(), whose
 *  ceiling lives in the database — the numbers below are a courtesy, not the
 *  protection. */
function DiscountEditor({
  person, isManager, myCap, busy, said, onSaveDiscount, onSaveAgent,
}: {
  person: Person;
  isManager: boolean;
  myCap: number;
  busy: boolean;
  said: Said | undefined;
  onSaveDiscount: (pct: number) => void;
  onSaveAgent: (role: string, cap: number) => void;
}) {
  const current = Number(person.discount_percent) || 0;
  const [pct, setPct] = useState(String(current));
  // It was changed some other way while the card is open (the list was read again): the field follows.
  useEffect(() => { setPct(String(current)); }, [current]);
  // The ceiling he really has, also when it is 0. 15 is only what a new agent is offered.
  const [cap, setCap] = useState(String(person.role === "agent" ? Number(person.max_discount_percent) || 0 : 15));
  const isCustomer = person.role === "customer";
  const name = person.business_name || person.full_name || "הלקוח";
  // What is no discount can not be saved: an emptied field took the customer's discount away. And no alarm about the
  // number that he found here: it may be above an agent's ceiling, from Rivhit or from the manager.
  const asked = percentOf(pct, 99);
  const same = asked === current || pct === String(current);
  const overCap = !same && asked !== null && asked > myCap;
  const bad = !same && asked === null;
  const off = busy || bad || overCap || same;
  const save = () => { if (asked !== null && !off && sureOfDiscount(asked, name)) onSaveDiscount(asked); };
  const capAsked = percentOf(cap, 100);
  const capOff = busy || capAsked === null;

  return (
    <div style={{ borderTop: `1px solid ${tokens.border}`, marginTop: "0.8rem", paddingTop: "0.8rem", display: "grid", gap: "0.7rem" }}>
      {isCustomer ? (
        <div>
          <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "0.95rem", color: tokens.text, marginBottom: "0.4rem" }}>
            הנחה קבועה ללקוח
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
            <input
              type="text" inputMode="decimal" autoComplete="off" dir="ltr"
              value={pct} onChange={(e) => setPct(e.target.value)}
              // What he types takes the place of the old number: with the cursor before a 0, a 5 became 50.
              onFocus={(e) => e.currentTarget.select()}
              // Left empty, it shows again what the customer really has.
              onBlur={() => { if (!pct.trim()) setPct(String(current)); }}
              onKeyDown={(e) => { if (e.key === "Enter") save(); }}
              aria-label={`אחוז הנחה עבור ${name}`}
              aria-invalid={overCap || (bad && !!pct.trim()) || undefined}
              style={{ width: 96, minHeight: 44, fontFamily: tokens.assistant, fontSize: "1rem", textAlign: "center", padding: "0.5rem", borderRadius: 10, border: `1px solid ${overCap || (bad && pct.trim()) ? "#C0143C" : tokens.border}`, background: "#fff", color: tokens.text }}
            />
            <span style={{ fontFamily: tokens.assistant, color: tokens.body }}>%</span>
            <button
              onClick={save}
              disabled={off}
              style={{ ...miniBtn, fontWeight: 800, background: off ? "#fff" : tokens.accent, color: off ? tokens.dim : "#fff", cursor: off ? "not-allowed" : "pointer" }}
            >
              {busy ? "שומר…" : "שמירת ההנחה"}
            </button>
            <span style={{ fontFamily: tokens.assistant, fontSize: "0.8rem", color: tokens.dim }}>
              {isManager ? "בין 0 ל־99" : `המקסימום שלכם: ${myCap}%`}
            </span>
          </div>
          {(overCap || (bad && pct.trim() !== "")) && (
            <p role="alert" style={{ fontFamily: tokens.assistant, fontSize: "0.82rem", color: "#C0143C", marginTop: "0.35rem" }}>
              {overCap ? `מעל התקרה שלכם (${myCap}%).` : `הנחה היא מספר בין 0 ל־${isManager ? 99 : myCap}.`}
            </p>
          )}
          {said?.at === "discount" && <SaidLine said={said} />}
          <p style={{ fontFamily: tokens.assistant, fontSize: "0.8rem", color: tokens.dim, marginTop: "0.35rem" }}>
            כרגע: {current}% · ההנחה חלה על כל הקטלוג ונרשמת ביומן עם השם שלכם.{person.rivhit_customer_id ? " אם ההנחה בכרטיס הלקוח ברווחית תשתנה, היא תחליף את זו בעדכון הבא." : ""}
          </p>
        </div>
      ) : (
        <p style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim }}>
          {person.role === "manager" ? "מנהל — אין הנחה קבועה." : "סוכן — אין הנחה קבועה."}
        </p>
      )}

      {isManager && person.role !== "manager" && (
        <div style={{ background: tokens.surface, border: `1px solid ${tokens.border}`, borderRadius: 12, padding: "0.7rem 0.9rem" }}>
          <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "0.9rem", color: tokens.text, marginBottom: "0.4rem" }}>
            הרשאת סוכן
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
            {person.role === "agent" ? (
              <>
                <span style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>מקסימום הנחה שהוא יכול לתת:</span>
                <CapField value={cap} onChange={setCap} />
                <button onClick={() => { if (capAsked !== null) onSaveAgent("agent", capAsked); }} disabled={capOff} style={{ ...miniBtn, fontWeight: 800, color: capOff ? tokens.dim : tokens.text }}>
                  שמירת התקרה
                </button>
                <button disabled={busy} style={{ ...miniBtn, color: "#C0143C", borderColor: "rgba(192,20,60,0.35)" }}
                  onClick={() => {
                    const number = ffAgentCustomers && person.rivhit_agent_id ? ` מספר הסוכן שלו ברווחית (${person.rivhit_agent_id}) יתפנה לסוכן אחר.` : "";
                    if (window.confirm(`לבטל ל${person.full_name || "סוכן הזה"} את הרשאת הסוכן?${number}`)) onSaveAgent("customer", Number(person.max_discount_percent) || 0);
                  }}>
                  ביטול הרשאת סוכן
                </button>
              </>
            ) : (
              <>
                <span style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>הפיכה לסוכן עם תקרה של</span>
                <CapField value={cap} onChange={setCap} />
                <button disabled={capOff} style={{ ...miniBtn, fontWeight: 800, background: capOff ? "#fff" : tokens.accent, color: capOff ? tokens.dim : "#fff" }}
                  onClick={() => { if (capAsked !== null && window.confirm(`להפוך את ${person.full_name || name} לסוכן? הוא יוכל לתת הנחות עד ${capAsked}% ללקוחות שישויכו אליו.`)) onSaveAgent("agent", capAsked); }}>
                  הפיכה לסוכן
                </button>
              </>
            )}
          </div>
          {capAsked === null && cap.trim() !== "" && (
            <p role="alert" style={{ fontFamily: tokens.assistant, fontSize: "0.82rem", color: "#C0143C", marginTop: "0.35rem" }}>תקרה היא מספר בין 0 ל־100.</p>
          )}
          {said?.at === "role" && <SaidLine said={said} />}
        </div>
      )}
    </div>
  );
}

function CapField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <>
      <input
        type="text" inputMode="decimal" autoComplete="off" dir="ltr"
        value={value} onChange={(e) => onChange(e.target.value)} onFocus={(e) => e.currentTarget.select()}
        aria-label="תקרת ההנחה של הסוכן"
        style={{ width: 90, minHeight: 44, fontFamily: tokens.assistant, fontSize: "1rem", textAlign: "center", padding: "0.5rem", borderRadius: 10, border: `1px solid ${tokens.border}`, background: "#fff", color: tokens.text }}
      />
      <span style={{ fontFamily: tokens.assistant, color: tokens.body }}>%</span>
    </>
  );
}

/** The answer to a save, right under what was pressed. */
function SaidLine({ said }: { said: Said }) {
  return <p ref={intoView} role={said.ok ? "status" : "alert"} style={{ fontFamily: tokens.assistant, fontSize: "0.88rem", fontWeight: 700, color: said.ok ? "#1A7A4D" : "#C0143C", margin: "0.4rem 0 0", scrollMarginBottom: 72 }}>{said.text}</p>;
}

/** A customer's order history: what they bought, how much of it, and for how
 *  much. Manager-only, read-only, behind ff_admin_customer_orders. */
function CustomerOrders({
  busy, err, orders, onRetry,
}: {
  busy: boolean;
  err: string | undefined;
  orders: CustomerOrder[] | undefined;
  onRetry: () => void;
}) {
  const [openOrder, setOpenOrder] = useState<string | null>(null);

  if (busy) {
    return (
      <p style={{ fontFamily: tokens.assistant, fontSize: "0.9rem", color: tokens.dim, borderTop: `1px solid ${tokens.border}`, marginTop: "0.8rem", paddingTop: "0.8rem" }}>
        טוען את ההזמנות…
      </p>
    );
  }
  if (err) {
    return (
      <div style={{ borderTop: `1px solid ${tokens.border}`, marginTop: "0.8rem", paddingTop: "0.8rem" }}>
        <p role="alert" style={{ fontFamily: tokens.assistant, fontSize: "0.9rem", color: "#C0143C", marginBottom: "0.5rem" }}>{err}</p>
        <button onClick={onRetry} style={miniBtn}>נסו שוב</button>
      </div>
    );
  }
  if (!orders) return null;
  if (orders.length === 0) {
    return (
      <p style={{ fontFamily: tokens.assistant, fontSize: "0.9rem", color: tokens.dim, borderTop: `1px solid ${tokens.border}`, marginTop: "0.8rem", paddingTop: "0.8rem" }}>
        הלקוח עוד לא ביצע הזמנה.
      </p>
    );
  }

  const live = orders.filter((o) => o.status !== "cancelled");
  const spend = live.reduce((sum, o) => sum + (Number(o.total) || 0), 0);
  const units = live.reduce(
    (sum, o) => sum + (o.order_items ?? []).reduce((n, it) => n + (Number(it.quantity) || 0), 0),
    0
  );
  const top = topProducts(orders);

  return (
    <div style={{ borderTop: `1px solid ${tokens.border}`, marginTop: "0.8rem", paddingTop: "0.8rem" }}>
      <h3 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "0.95rem", color: tokens.text, marginBottom: "0.5rem" }}>
        ההזמנות של הלקוח
      </h3>
      <p style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body, marginBottom: "0.7rem" }}>
        {howMany(live.length, "הזמנה אחת", "הזמנות")} · {howMany(units, "יחידה אחת", "יחידות")} · {ils(spend)}
        {orders.length !== live.length ? ` · ${howMany(orders.length - live.length, "אחת בוטלה", "בוטלו")}` : ""}
        {orders.length >= ORDER_PAGE ? ` · מוצגות ${ORDER_PAGE} האחרונות` : ""}
      </p>

      {top.length > 0 && (
        <div style={{ background: tokens.surface, border: `1px solid ${tokens.border}`, borderRadius: 12, padding: "0.7rem 0.9rem", marginBottom: "0.8rem" }}>
          <div style={{ fontFamily: tokens.assistant, fontSize: "0.75rem", color: tokens.dim, marginBottom: "0.35rem" }}>מה הוא מזמין הכי הרבה</div>
          <ol style={{ margin: 0, paddingInlineStart: "1.1rem", display: "grid", gap: "0.2rem" }}>
            {top.map((t) => (
              <li key={t.name} style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.text }}>
                <bdi>{t.name}</bdi> — <strong>{num(t.qty)} יח׳</strong> · {ils(t.spend)}
              </li>
            ))}
          </ol>
        </div>
      )}

      <div style={{ display: "grid", gap: "0.5rem" }}>
        {orders.map((o) => {
          const lines = o.order_items ?? [];
          const isOpen = openOrder === o.id;
          const cancelled = o.status === "cancelled";
          const lineSum = lines.reduce((n, it) => n + (Number(it.quantity) || 0) * (Number(it.unit_price) || 0), 0);
          const stored = Number(o.total) || 0;
          // The stored total is what the customer was actually charged. If the
          // lines no longer add up to it, say so instead of quietly showing two
          // numbers and letting the owner trust the wrong one.
          const mismatch = lines.length > 0 && Math.abs(lineSum - stored) >= 0.01;
          return (
            <div key={o.id} style={{ border: `1px solid ${isOpen ? tokens.accent : tokens.border}`, borderRadius: 12, padding: "0.6rem 0.8rem", background: cancelled ? "rgba(0,0,0,0.02)" : "#fff" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap" }}>
                <span style={{ fontFamily: tokens.assistant, fontSize: "0.82rem", color: tokens.dim, whiteSpace: "nowrap" }}>
                  {dateTimeHe(o.created_at)}
                </span>
                <StatusBadge status={o.status || "—"} />
                <span style={{ flex: 1 }} />
                <span style={{ fontFamily: tokens.assistant, fontSize: "0.82rem", color: tokens.dim, whiteSpace: "nowrap" }}>
                  {howMany(lines.length, "שורה אחת", "שורות")}
                </span>
                <strong style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "0.95rem", color: tokens.text, whiteSpace: "nowrap" }}>
                  {ils(stored)}
                </strong>
                <button
                  onClick={() => setOpenOrder(isOpen ? null : o.id)}
                  aria-expanded={isOpen}
                  style={{ ...miniBtn, fontSize: "0.78rem", background: isOpen ? tokens.accent : "#fff", color: isOpen ? "#fff" : tokens.text }}
                >
                  {isOpen ? "סגירה" : "מה הזמין"}
                </button>
              </div>

              {/* Deliberately NOT a table and NOT a sideways scroller. The first
                  version was a 5-column table with minWidth 420 inside an
                  overflow-x box: on a 390px phone that made the CARD wider than
                  the screen, so product names were clipped on one side and the
                  whole סה״כ column fell off the other — the owner saw "half and
                  half". Stacked blocks cannot be cut at any width. */}
              {isOpen && (
                <div style={{ marginTop: "0.6rem" }}>
                  {lines.length === 0 ? (
                    <p style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, margin: 0 }}>
                      אין שורות שמורות להזמנה הזו.
                    </p>
                  ) : (
                    <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "0.45rem" }}>
                        {lines.map((it) => {
                          const q = Number(it.quantity) || 0;
                          const u = Number(it.unit_price) || 0;
                          return (
                            <li key={it.id} style={{ border: `1px solid ${tokens.border}`, borderRadius: 10, padding: "0.5rem 0.6rem", background: tokens.surface }}>
                              <div style={{ fontFamily: tokens.assistant, fontWeight: 700, fontSize: "0.88rem", color: tokens.text, lineHeight: 1.3, overflowWrap: "anywhere" }}>
                                {it.product_name || "—"}
                              </div>
                              {it.product_sku && (
                                <div style={{ fontFamily: tokens.assistant, fontSize: "0.75rem", color: tokens.dim, marginTop: "0.15rem" }}>
                                  קוד <span dir="ltr">{it.product_sku}</span>
                                </div>
                              )}
                              <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: "0.6rem", flexWrap: "wrap", marginTop: "0.3rem" }}>
                                <span style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body }}>
                                  {q.toLocaleString("he-IL")} יח׳ × {ils(u)}
                                </span>
                                <strong style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "0.9rem", color: tokens.text }}>
                                  {ils(q * u)}
                                </strong>
                              </div>
                            </li>
                          );
                        })}
                        <li style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: "0.6rem", flexWrap: "wrap", borderTop: `2px solid ${tokens.border}`, paddingTop: "0.5rem", marginTop: "0.15rem" }}>
                          <span style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "0.9rem", color: tokens.text }}>סה״כ ההזמנה</span>
                          <strong style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1rem", color: tokens.text }}>{ils(stored)}</strong>
                        </li>
                    </ul>
                  )}
                  {mismatch && (
                    <p style={{ fontFamily: tokens.assistant, fontSize: "0.8rem", color: "#C0143C", marginTop: "0.5rem" }}>
                      שימו לב: סכום השורות ({ils(lineSum)}) שונה מהסכום השמור בהזמנה ({ils(stored)}).
                    </p>
                  )}
                  {o.note && (
                    <p style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body, marginTop: "0.5rem", whiteSpace: "pre-line" }}>
                      הערת הלקוח: {o.note}
                    </p>
                  )}
                  {o.rivhit_doc_id ? (
                    <p style={{ fontFamily: tokens.assistant, fontSize: "0.8rem", color: tokens.dim, marginTop: "0.35rem" }}>
                      מסמך ברווחית: <span dir="ltr">{o.rivhit_doc_id}</span>
                    </p>
                  ) : null}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Manager-only: who this customer belongs to, and — on an agent's or the
 *  manager's own card — which Rivhit agent number is theirs. Every write is an
 *  RPC whose rules live in the database (supabase/2026-10-agent-customers.sql). */
function AgentPanel({
  person, agents, leftName, cardAgentNumber, busy, said, onSetAgent, onRelease, onSaveNumber,
}: {
  person: Person;
  agents: Person[];
  /** The name of the one who is written there, if he is no agent any more. */
  leftName: string | null;
  /** The agent on his Rivhit card. 0 = none, null = the cards could not be read. */
  cardAgentNumber: number | null;
  busy: boolean;
  said: Said | undefined;
  onSetAgent: (agentId: string | null) => void;
  onRelease: () => void;
  onSaveNumber: (n: number | null) => void;
}) {
  const [number, setNumber] = useState(person.rivhit_agent_id ? String(person.rivhit_agent_id) : "");
  const box: React.CSSProperties = { borderTop: `1px solid ${tokens.border}`, marginTop: "0.8rem", paddingTop: "0.8rem" };
  const h: React.CSSProperties = { fontFamily: tokens.rubik, fontWeight: 800, fontSize: "0.95rem", color: tokens.text, marginBottom: "0.4rem" };
  const note: React.CSSProperties = { fontFamily: tokens.assistant, fontSize: "0.8rem", color: tokens.dim, marginTop: "0.35rem" };

  if (person.role === "agent" || person.role === "manager") {
    // An emptied field takes the number away. What is no number does nothing.
    const parsed = number.trim() === "" ? null : Number(number);
    const bad = parsed !== null && !(/^\d{1,9}$/.test(number.trim()) && parsed > 0);
    const same = (parsed ?? null) === (person.rivhit_agent_id ?? null);
    return (
      <div style={box}>
        <div style={h}>מספר סוכן ברווחית</div>
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
          <input type="text" inputMode="numeric" autoComplete="off" dir="ltr" value={number} onChange={(e) => setNumber(e.target.value)}
            aria-label="מספר הסוכן ברווחית" placeholder="למשל 548"
            style={{ width: 110, minHeight: 44, fontFamily: tokens.assistant, fontSize: "1rem", textAlign: "center", padding: "0.5rem", borderRadius: 10, border: `1px solid ${bad ? "#C0143C" : tokens.border}`, background: "#fff", color: tokens.text }} />
          <button onClick={() => onSaveNumber(parsed)} disabled={busy || bad || same}
            style={{ ...miniBtn, fontWeight: 800, background: busy || bad || same ? "#fff" : tokens.accent, color: busy || bad || same ? tokens.dim : "#fff" }}>
            {busy ? "שומר…" : "שמירה"}
          </button>
        </div>
        {said && <SaidLine said={said} />}
        <p style={note}>
          כל לקוח שבכרטיס שלו ברווחית רשום המספר הזה ישויך {person.role === "manager" ? "למנהל הזה" : "לסוכן הזה"} אוטומטית — עכשיו, וגם מי שיקושר לרווחית בהמשך. לקוח שקבעתם לו סוכן ידנית לא יזוז.
        </p>
      </div>
    );
  }

  // "ניתוק" of a card leaves its agent here: then "by the card" and "he has no card" stood side by side.
  const source = person.agent_source === "rivhit" && person.rivhit_customer_id == null && person.agent_user_id ? "הסוכן נשאר מכרטיס שכבר לא מקושר"
    : person.agent_source ? SOURCE_HE[person.agent_source] : null;
  // Without an agent of ours on the card there is nothing to go back to: the server leaves the same one there.
  const cardAgent = cardAgentNumber ? agents.find((a) => a.rivhit_agent_id === cardAgentNumber) : undefined;
  return (
    <div style={box}>
      <div style={h}>סוכן אחראי</div>
      <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
        <select value={person.agent_user_id ?? ""} disabled={busy} onChange={(e) => onSetAgent(e.target.value || null)}
          aria-label="הסוכן האחראי על הלקוח"
          style={{ minHeight: 44, minWidth: 180, fontFamily: tokens.assistant, fontSize: "0.95rem", padding: "0.4rem 0.6rem", borderRadius: 10, border: `1px solid ${tokens.border}`, background: "#fff", color: tokens.text }}>
          <option value="">ללא סוכן</option>
          {leftName && person.agent_user_id && <option value={person.agent_user_id}>{leftName} (כבר לא סוכן)</option>}
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {(a.full_name || a.business_name || mailOf(a) || "סוכן") + (a.role === "manager" ? " (מנהל)" : "") + (a.rivhit_agent_id ? ` · ${a.rivhit_agent_id}` : "")}
            </option>
          ))}
        </select>
        {person.agent_source === "manager" && cardAgent && (
          <button onClick={onRelease} disabled={busy} style={miniBtn}>חזרה לשיוך לפי רווחית</button>
        )}
      </div>
      {said && <SaidLine said={said} />}
      <p style={note}>
        {source ? `${source}. ` : ""}
        {person.rivhit_customer_id == null
          ? "הלקוח לא מקושר לכרטיס ברווחית."
          : cardAgentNumber
            ? `בכרטיס ברווחית: סוכן ${cardAgentNumber}.`
            : cardAgentNumber === 0 ? "בכרטיס ברווחית לא רשום סוכן." : ""}
        {" "}בחירה כאן נשמרת כשיוך ידני, ורווחית לא תשנה אותה.
      </p>
    </div>
  );
}

function Row({ label, value, ltr }: { label: string; value: string | null | undefined; ltr?: boolean }) {
  return (
    <div>
      <dt style={{ fontFamily: tokens.assistant, fontSize: "0.75rem", color: tokens.dim }}>{label}</dt>
      <dd
        {...(ltr && value ? { dir: "ltr" as const } : {})}
        style={{ fontFamily: tokens.assistant, fontSize: "0.9rem", color: value ? tokens.text : tokens.dim, margin: 0, wordBreak: "break-word", textAlign: ltr && value ? "right" : undefined }}
      >
        {value || "—"}
      </dd>
    </div>
  );
}

const miniBtn: React.CSSProperties = {
  fontFamily: tokens.rubik,
  fontWeight: 700,
  fontSize: "0.85rem",
  color: tokens.text,
  background: "#fff",
  border: `1px solid ${tokens.border}`,
  minHeight: 44,
  padding: "0.5rem 1rem",
  borderRadius: 999,
  cursor: "pointer",
};
