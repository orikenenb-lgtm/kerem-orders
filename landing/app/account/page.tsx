"use client";

import { useCallback, useDeferredValue, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import SiteHeader from "../components/SiteHeader";
import SiteFooter from "../components/SiteFooter";
import { StatusBadge } from "../components/StatusBadge";
import { askSoon, lastSoon, openedAt } from "../admin/components/headStart";
import { supabase } from "../../lib/supabaseClient";
import { useAuth } from "../../lib/auth";
import { day, ils, discountPct } from "../../lib/ui";
import { updateCart, type Cart } from "../../lib/cartStore";
import { readLast, saveLast } from "../../lib/lastAnswer";
import { buildPriceMap, resolvePrice, type PriceOverrideRow } from "../../lib/pricing";
import { resolveQuantity } from "../../lib/quantity";
import { featureFlags } from "../../lib/featureFlags";
import s from "./account.module.css";

const ffReorder = featureFlags.ff_reorder;
const ffQty = featureFlags.ff_display_quantities;

type OrderItem = { id: string; product_id: string | null; product_name: string; unit_price: number; quantity: number };
type Order = {
  id: string;
  status: string;
  total: number;
  note: string;
  created_at: string;
  order_items: OrderItem[];
};

const askOrders = async () => await supabase.from("orders").select("*, order_items(*)").order("created_at", { ascending: false });
/** What this phone keeps of the last answer (lib/lastAnswer.ts). */
const LAST = "orders";
// Both begin while the code of this page is still starting.
const last = lastSoon<Order[]>(LAST);
const first = askSoon(() => openedAt("/account"), askOrders);

export default function AccountPage() {
  const router = useRouter();
  const { session, profile, loading } = useAuth();

  useEffect(() => {
    if (!loading && !session) router.replace("/login");
  }, [loading, session, router]);

  return (
    <>
      <SiteHeader />
      <main id="main-content" tabIndex={-1} className={s.main}>
        <header className={s.head}>
          <h1 className={s.title}>
            ההזמנות שלי
          </h1>
          <p className={s.sub}>
            {profile?.business_name ? `${profile.business_name} · ` : ""}היסטוריית ההזמנות שלכם.
          </p>
        </header>
        {/* The key: whoever signs in next on this phone starts with an empty list. */}
        {session ? <Orders key={session.user.id} userId={session.user.id} /> : <Loading />}
      </main>
      <SiteFooter />
    </>
  );
}

function Loading() {
  return (
    <div className={s.loading}>
      <p className={s.loadingText}>טוען…</p>
      <div className={s.skeleton} aria-hidden="true" />
      <div className={s.skeleton} aria-hidden="true" />
    </div>
  );
}

/** The list of the last visit at once, and the fresh one as soon as it is here. */
function Orders({ userId }: { userId: string }) {
  const router = useRouter();
  const { profile, loading } = useAuth();
  // null = nothing is known yet.
  const [orders, setOrders] = useState<Order[] | null>(last.list);
  const [err, setErr] = useState(false);

  /** The number of the last question: only its answer counts. 0 = he left. */
  const asked = useRef(0);
  const load = useCallback((answer = askOrders()) => {
    const no = ++asked.current;
    void answer.then(({ data, error }) => {
      if (no !== asked.current) return;
      // A fetch failure is NOT an empty history — show an error + retry
      // instead of "עוד לא ביצעתם הזמנות".
      setErr(!!error);
      if (error) return;
      const fresh = (data as Order[] | null) ?? [];
      last.over();
      // The same list is not drawn again.
      setOrders((now) => (JSON.stringify(now) === JSON.stringify(fresh) ? now : fresh));
      // "No orders yet" is never said from memory: it may have been true yesterday.
      saveLast(LAST, fresh.length ? fresh : undefined);
    });
  }, []);
  useEffect(() => {
    void readLast<Order[]>(LAST).then((kept) => { if (Array.isArray(kept?.data)) setOrders((now) => now ?? kept.data); });
    load(first.take());
    // Back on the tab: an order may have moved on meanwhile.
    const back = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", back);
    return () => { asked.current = 0; document.removeEventListener("visibilitychange", back); };
  }, [load]);

  // "הזמן שוב" (ff_reorder): refill the cart from a past order.
  //
  // The stored order line's unit_price is deliberately IGNORED — a price from
  // weeks ago is not this customer's price today. Every line is re-resolved
  // through the same resolvePrice() the catalogue uses (per-customer override →
  // global override + discount → list price + discount), quantities are
  // re-normalised to whole packs, and anything no longer active is skipped and
  // named rather than silently dropped. Checkout still re-fetches and validates
  // every line, so even a stale write here cannot become a mispriced order.
  const [reorderingId, setReorderingId] = useState<string | null>(null);
  const [reorderMsg, setReorderMsg] = useState("");
  // true when the reorder finished but something was unavailable, so we stayed
  // on the page and offer an explicit way to the cart instead of redirecting.
  const [reorderCta, setReorderCta] = useState(false);

  const reorder = async (o: Order) => {
    setReorderingId(o.id);
    setReorderMsg("");
    setReorderCta(false);
    try {
      const items = o.order_items ?? [];
      const ids = Array.from(new Set(items.map((it) => it.product_id).filter((x): x is string => !!x)));
      if (ids.length === 0) {
        setReorderMsg("אין בהזמנה הזאת מוצרים שאפשר להזמין שוב.");
        return;
      }
      const [{ data: prods, error: pErr }, { data: ovr, error: oErr }] = await Promise.all([
        supabase
          .from("products")
          .select("id,name,price,sku,picture_link,display_qty,display_name,min_order_qty,order_step,sell_by")
          .in("id", ids)
          .eq("is_active", true),
        supabase.from("price_overrides").select("product_id,user_id,price").in("product_id", ids),
      ]);
      // Without his special prices the cart would show the list price as his.
      if (pErr || oErr) throw pErr ?? oErr;

      const priceMap = buildPriceMap((ovr ?? []) as PriceOverrideRow[], userId);
      const d = discountPct(profile?.discount_percent);
      type Prod = { id: string; name: string; price: number | string; sku: string | null; picture_link: string | null;
        display_qty: number | null; display_name: string | null; min_order_qty: number | null;
        order_step: number | null; sell_by: string | null };
      const byId = new Map(((prods ?? []) as Prod[]).map((p) => [p.id, p]));

      const next: Cart = {};
      const gone: string[] = [];
      let added = 0;
      for (const it of items) {
        const p = it.product_id ? byId.get(it.product_id) : undefined;
        if (!p) { gone.push(it.product_name); continue; }
        // postgres numerics can arrive as strings — coerce before the quantity
        // resolver, which expects a real number.
        const units = ffQty
          ? resolveQuantity({ ...p, price: Number(p.price) || 0 }, it.quantity).units
          : Math.max(1, it.quantity);
        next[p.id] = {
          qty: units,
          name: p.name,
          price: resolvePrice(p.id, Number(p.price) || 0, priceMap, d),
          sku: p.sku ?? null,
          picture_link: p.picture_link ?? "",
          display_qty: p.display_qty ?? null,
          display_name: p.display_name ?? null,
        };
        added++;
      }
      if (added === 0) {
        setReorderMsg("כל המוצרים בהזמנה הזאת כבר לא זמינים.");
        return;
      }
      updateCart((cart) => ({ ...cart, ...next }));
      if (gone.length > 0) {
        // Something is missing, so DO NOT navigate. An auto-redirect gave the
        // customer about a second and a half to read a Hebrew sentence naming
        // products — not enough, and the catalogue cannot explain an absence
        // once they are there. Show it and let them move on when they have read
        // it.
        setReorderMsg(`נוספו ${added} מוצרים לעגלה. לא זמינים יותר: ${gone.join(", ")}`);
        setReorderCta(true);
        return;
      }
      router.push("/catalog");
    } catch {
      setReorderMsg("ההזמנה החוזרת נכשלה. נסו שוב בעוד רגע.");
    } finally {
      setReorderingId(null);
    }
  };

  if (!orders || (err && !orders.length)) {
    if (!err) return <Loading />;
    return (
      <div className={s.empty}>
        <p className={s.errorText}>טעינת ההזמנות נכשלה. בדקו את החיבור ונסו שוב.</p>
        <button onClick={() => { setErr(false); setOrders(null); load(); }} className={s.primary}>
          נסו שוב
        </button>
      </div>
    );
  }
  if (orders.length === 0) {
    return (
      <div className={s.empty}>
        <span className={s.emptyIcon} aria-hidden="true">🧸</span>
        <p className={s.emptyText}>עוד לא ביצעתם הזמנות.</p>
        <Link href="/catalog" className={s.primary}>
          לקטלוג
        </Link>
      </div>
    );
  }
  return (
    <div className={s.list}>
      {err && (
        // The list below is from the last visit.
        <div role="alert" className={s.notice}>
          <p className={s.errorText}>טעינת ההזמנות נכשלה. בדקו את החיבור ונסו שוב.</p>
          <div className={s.noticeCta}>
            <button onClick={() => { setErr(false); load(); }} className={s.secondary}>נסו שוב</button>
          </div>
        </div>
      )}
      {ffReorder && reorderMsg && (
        <div role="status" className={s.notice}>
          {reorderMsg}
          {reorderCta && (
            <div className={s.noticeCta}>
              <Link href="/catalog" className={s.primary}>
                מעבר לעגלה
              </Link>
            </div>
          )}
        </div>
      )}
      <History orders={orders} waiting={loading} reorderingId={reorderingId} onReorder={reorder} />
    </div>
  );
}

/** A long history is hundreds of lines: the orders of the first screen are drawn first.
 *  waiting: his discount is not known yet, and "order again" fills the cart with his prices. */
function History({ orders, waiting, reorderingId, onReorder }: { orders: Order[]; waiting: boolean; reorderingId: string | null; onReorder: (o: Order) => void }) {
  const shown = useDeferredValue(orders, orders.slice(0, 4));
  return shown.map((o) => (
    <div key={o.id} className={s.card}>
      <div className={s.cardHead}>
        <div className={s.meta}>
          <span dir="ltr" className={s.orderNo}>#{o.id.slice(0, 8)}</span> · {day(o.created_at)}
        </div>
        <StatusBadge status={o.status} />
      </div>
      <div className={s.items}>
        {o.order_items?.map((it) => (
          <div key={it.id} className={s.item}>
            <span className={s.itemName}>{it.product_name} × {it.quantity}</span>
            <span className={s.price}>{ils(it.unit_price * it.quantity)}</span>
          </div>
        ))}
      </div>
      {o.note && <p className={s.note}>הערה: {o.note}</p>}
      <div className={s.total}>
        <span>סה״כ</span>
        <span className={s.totalAmount}>{ils(o.total)}</span>
      </div>
      {ffReorder && (
        <div className={s.reorderRow}>
          <button
            onClick={() => onReorder(o)}
            disabled={waiting || reorderingId === o.id}
            className={s.secondary}
          >
            {reorderingId === o.id ? "מוסיף לעגלה…" : "🔁 הזמן שוב"}
          </button>
        </div>
      )}
    </div>
  ));
}
