"use client";

// Manager screen: browse the WHOLE catalogue exactly like the customer sees it
// (grid, categories, search, infinite scroll) and change the price of any
// product — for everyone, or for chosen customers.
//
// Why prices are not edited on the product row: the Rivhit sync upserts
// products.price from Item.List every 15 minutes, so a manual edit there is
// silently reverted. Everything here writes to price_overrides, which the sync
// never touches. The resolution rules (a customer price beats the global one
// and is final — the fixed discount is NOT added on top) live in
// lib/pricing.ts and, identically, in the validate_order_item DB trigger.

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import SiteHeader from "../../components/SiteHeader";
import { usePreview } from "../../components/usePreview";
import SiteFooter from "../../components/SiteFooter";
import AdminFrame from "../components/AdminFrame";
import AdminProductBrowser, { type BrowserProduct } from "../components/AdminProductBrowser";
import Answer, { intoView, type Said } from "../components/Answer";
import { countHe, priceAsTyped, tooLow } from "../../../lib/adminLists";
import { supabase } from "../../../lib/supabaseClient";
import { useAuth } from "../../../lib/auth";
import { tokens, ils, num } from "../../../lib/ui";
import { toLogin } from "../../../lib/wanted";

type ProductRow = BrowserProduct;

type OverrideRow = {
  id: string;
  product_id: string;
  user_id: string | null;
  price: number;
};

type CustomerRow = {
  id: string;
  full_name: string | null;
  business_name: string | null;
  discount_percent: number | string | null;
};

/** What is set for one product: a price for everybody, and the prices of single customers. */
type Prices = { global?: OverrideRow; customers: OverrideRow[] };
const NONE: Prices = { customers: [] };

/** Does set_price_override leave the prices of all other customers alone? It does since supabase/2026-12-walk-lists.sql;
 *  the function before it deletes them. Asked with an empty list, both refuse before they touch anything, and the new
 *  one says so in its hint. A yes is remembered. */
let leavesOthers = false;
async function touchesOnlyThese(productId: string): Promise<boolean> {
  if (!leavesOthers) {
    const { error } = await supabase.rpc("set_price_override", { p_product_id: productId, p_price: 0, p_user_ids: [] });
    leavesOthers = error?.hint === "only_these_customers";
  }
  return leavesOthers;
}

/** One price for these customers. Every other customer keeps the price that was agreed with him. */
async function setPriceFor(product_id: string, price: number, ids: string[]) {
  if (await touchesOnlyThese(product_id)) return supabase.rpc("set_price_override", { p_product_id: product_id, p_price: price, p_user_ids: ids });
  // The function of before: their own rows and no others. Two steps, but nothing is deleted, and a second try does the rest.
  const by = { price, updated_by: (await supabase.auth.getSession()).data.session?.user.id };
  const had = await supabase.from("price_overrides").update(by).eq("product_id", product_id).in("user_id", ids).select("user_id");
  if (had.error) return had;
  const fresh = ids.filter((id) => !had.data.some((o) => o.user_id === id));
  return fresh.length ? supabase.from("price_overrides").insert(fresh.map((user_id) => ({ product_id, user_id, ...by }))) : had;
}

export default function PricesAdminPage() {
  const router = useRouter();
  const { session, isManager, loading, confirmed } = useAuth();

  // ── prices ──
  const [ovMap, setOvMap] = useState<Map<string, Prices>>(new Map());
  /** Are the special prices here? "Not read" must never look like "none". */
  const [ovState, setOvState] = useState<"loading" | "ok" | "failed">("loading");
  /** null = on their way. */
  const [customers, setCustomers] = useState<CustomerRow[] | "failed" | null>(null);
  /** The phone's back button closes the window too. The same functions every time: with a new one the dialog put the cursor on its ✕ again whenever an answer came, in the middle of the price. */
  const [editing, openEditor, closeEditor] = usePreview<ProductRow>();
  const [total, setTotal] = useState<number | null>(null);
  const [answer, setAnswer] = useState<Said | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (loading) return;
    if (!session) toLogin(router);
    // Whoever may not be here is sent away by the server's answer, not by the memory of his last visit.
    else if (!isManager && confirmed) router.replace("/catalog");
  }, [loading, session, isManager, confirmed, router]);

  const loadCustomers = useCallback(async () => {
    const { data, error } = await supabase
      .from("profiles")
      .select("id,full_name,business_name,discount_percent")
      .eq("role", "customer")
      .order("business_name");
    if (mountedRef.current) setCustomers(error ? "failed" : (data as CustomerRow[]) ?? []);
  }, []);

  // Every override in one read, indexed by product — the grid needs to badge
  // any card that already has a price, not just the one being edited.
  const loadNo = useRef(0);
  const loadOverrides = useCallback(async () => {
    const no = ++loadNo.current;
    const STEP = 1000; // the most rows in one answer
    const rows: OverrideRow[] = [];
    for (let from = 0; rows.length === from; from += STEP) {
      const { data, error } = await supabase
        .from("price_overrides")
        .select("id,product_id,user_id,price")
        .order("id")
        .range(from, from + STEP - 1);
      // An older answer must not cover the one that knows the last price.
      if (!mountedRef.current || no !== loadNo.current) return;
      if (error) { setOvState("failed"); return; }
      rows.push(...((data as OverrideRow[]) ?? []));
    }
    const m = new Map<string, Prices>();
    for (const o of rows) {
      const e = m.get(o.product_id) ?? { customers: [] };
      if (o.user_id === null) e.global = o;
      else e.customers.push(o);
      m.set(o.product_id, e);
    }
    setOvMap(m);
    setOvState("ok");
  }, []);

  useEffect(() => { if (isManager) { loadCustomers(); loadOverrides(); } }, [isManager, loadCustomers, loadOverrides]);

  const customerName = useCallback((id: string) => {
    const c = Array.isArray(customers) ? customers.find((x) => x.id === id) : undefined;
    return c?.business_name || c?.full_name || "לקוח";
  }, [customers]);

  if (loading || !isManager) return <AdminFrame title="שינוי מחירים" crumb="מחירים" width={1280} />;

  const pricedCount = ovMap.size;
  const counts = [
    total !== null && countHe(total, "מוצר אחד", "מוצרים"),
    pricedCount > 0 && `בכל הקטלוג יש ${countHe(pricedCount, "מוצר אחד", "מוצרים")} עם מחיר מיוחד`,
  ].filter(Boolean).join(" · ");

  return (
    <>
      <SiteHeader />
      <main id="main-content" tabIndex={-1} style={{ maxWidth: 1280, margin: "0 auto", padding: "clamp(1.25rem,4vw,2.5rem) clamp(1rem,4vw,2.5rem) 5rem" }}>
        <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, marginBottom: "0.8rem" }}>
          <Link href="/admin/?tab=products" style={crumbLink}>ניהול</Link> · מחירים
        </div>
        <h1 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "clamp(1.5rem,4vw,2.2rem)", color: tokens.text }}>
          שינוי מחירים
        </h1>
        <p style={{ fontFamily: tokens.assistant, color: tokens.body, marginTop: "0.4rem", maxWidth: 720 }}>
          כל המוצרים באתר. לוחצים ״שינוי מחיר״ על מוצר, קובעים מחיר, ובוחרים אם הוא חל{" "}
          <strong>על כל הלקוחות</strong> או <strong>על לקוחות מסוימים</strong>.
          המחיר נשמר בנפרד ממחיר רווחית, כך שהסנכרון האוטומטי לא מוחק אותו.
        </p>
        <p style={{ fontFamily: tokens.assistant, color: tokens.dim, fontSize: "0.88rem", marginTop: "0.3rem" }}>
          {counts || "\u00a0"}
        </p>

        {ovState === "failed" && (
          <p role="alert" style={{ fontFamily: tokens.assistant, color: "#C0143C", marginTop: "0.5rem" }}>
            המחירים המיוחדים לא נטענו, ומה שמופיע על המוצרים אולי לא מעודכן. <button onClick={loadOverrides} style={miniBtn}>נסו שוב</button>
          </p>
        )}
        <AdminProductBrowser
          searchLabel="חיפוש מוצר (שם / קוד / ברקוד)"
          onTotal={setTotal}
          highlight={(p) => ovMap.has(p.id)}
          renderAction={(p) => {
            const ov = ovMap.get(p.id);
            return (
              <>
                {ov?.global ? (
                  <div style={{ display: "flex", alignItems: "baseline", gap: "0.4rem", flexWrap: "wrap" }}>
                    <span style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.05rem", color: "#1A7A4D" }}>{ils(ov.global.price)}</span>
                    <s style={{ fontFamily: tokens.assistant, fontSize: "0.8rem", color: tokens.dim }}>{ils(p.price)}</s>
                    <span style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.65rem", color: "#fff", background: "#1A7A4D", padding: "0.12rem 0.45rem", borderRadius: 999 }}>לכולם</span>
                  </div>
                ) : (
                  <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.05rem", color: tokens.text }}>{ils(p.price)}</div>
                )}
                {ov && ov.customers.length > 0 && (
                  <div style={{ fontFamily: tokens.assistant, fontSize: "0.75rem", color: "#1A7A4D" }}>
                    {ov.customers.length === 1 ? "מחיר מיוחד ללקוח אחד" : `מחיר מיוחד ל־${num(ov.customers.length)} לקוחות`}
                  </div>
                )}
                <button
                  onClick={(e) => { openEditor(p, e.currentTarget); setAnswer(null); }}
                  style={{ marginTop: "auto", minHeight: 44, fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.85rem", color: "#fff", background: tokens.accent, border: "none", padding: "0.55rem 0.9rem", borderRadius: 12, cursor: "pointer", width: "100%" }}
                >
                  שינוי מחיר
                </button>
              </>
            );
          }}
        />
      </main>

      {editing && (
        <PriceEditor
          product={editing}
          existing={ovMap.get(editing.id) ?? NONE}
          known={ovState}
          customers={customers}
          customerName={customerName}
          onClose={closeEditor}
          say={setAnswer}
          readAgain={loadOverrides}
          readCustomers={() => { setCustomers(null); loadCustomers(); }}
        />
      )}
      <Answer said={answer} say={setAnswer} />
      <SiteFooter />
    </>
  );
}

// Focused editor dialog: price + who it applies to + the prices already set.
// `managerId` used to be threaded in so the client could stamp updated_by.
// set_price_override records auth.uid() server-side instead, which the caller
// cannot misreport, so the prop is gone.
function PriceEditor({ product, existing, known, customers, customerName, onClose, say, readAgain, readCustomers }: {
  product: ProductRow;
  existing: Prices;
  /** Whether `existing` could be read. */
  known: "loading" | "ok" | "failed";
  customers: CustomerRow[] | "failed" | null;
  customerName: (id: string) => string;
  onClose: () => void;
  /** On the page, not in the dialog. */
  say: (said: Said) => void;
  readAgain: () => void;
  readCustomers: () => void;
}) {
  const [scope, setScope] = useState<"all" | "some">("all");
  const [newPrice, setNewPrice] = useState("");
  // Nobody is ticked at the start: whoever is ticked gets this price, and the
  // others keep what was agreed with them. Those who have a price of their own
  // stand first in the list, with it.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<"" | "save" | "delete">("");
  const [localErr, setLocalErr] = useState("");
  const [confirmFree, setConfirmFree] = useState(false);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { onClose(); return; }
      if (e.key === "Tab" && panelRef.current) {
        const f = panelRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled])'
        );
        if (f.length === 0) return;
        const first = f[0], last = f[f.length - 1], active = document.activeElement;
        if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
        else if (!panelRef.current.contains(active)) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [onClose]);

  // On a slow line he may have closed this dialog before the answer comes, and opened another one: that one stays open, and a failure is said on the page.
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const done = (text: string) => { say({ text: `${product.name}: ${text}`, bad: false }); readAgain(); if (here.current) onClose(); };
  const failed = (text: string) => { if (here.current) setLocalErr(text); else say({ text: `${product.name}: ${text}`, bad: true }); readAgain(); };

  const priceNum = Number(newPrice);
  const priceValid = newPrice.trim() !== "" && Number.isFinite(priceNum) && priceNum >= 0;
  // A price of 0 makes the product free, and the order trigger accepts it, so
  // nothing downstream would catch a slip. Anything under an agora rounds to 0
  // too. Both need the manager to say so out loud.
  const wouldBeFree = priceValid && Math.round(priceNum * 100) / 100 === 0;
  // A price wildly above the Rivhit list price is almost always a typo (a
  // missing decimal point). Warn, but never block — a real repricing is legal.
  const listPrice = Number(product.price) || 0;
  const suspiciouslyHigh = priceValid && listPrice > 0 && priceNum > listPrice * 5;
  // The other way round it costs money at once, so the save asks as well.
  const suspiciouslyLow = priceValid && tooLow(priceNum, listPrice);

  const save = async () => {
    if (!priceValid || busy) return;
    if (wouldBeFree && !confirmFree) {
      setLocalErr("מחיר 0 יהפוך את המוצר לחינם. סמנו את האישור אם זו הכוונה.");
      return;
    }
    if (scope === "some" && picked.size === 0) {
      setLocalErr("בחרו לפחות לקוח אחד, או עברו ל״כל הלקוחות״.");
      return;
    }
    const rounded = Math.round(priceNum * 100) / 100;
    if (suspiciouslyLow && !window.confirm(`${ils(rounded)} הוא עשירית מהמחיר ברווחית (${ils(listPrice)}) או פחות. לשמור את המחיר בכל זאת?`)) return;
    setBusy("save");
    setLocalErr("");
    // One RPC, one transaction. This used to be a DELETE round trip followed by
    // an INSERT round trip: in between, the product had no override at all, and
    // if the INSERT failed — dropped connection, a customer id that no longer
    // existed, the tab closed — the old price was gone with nothing put back
    // and the screen could only apologise afterwards. set_price_override still
    // replaces rather than upserts (the unique indexes are partial, one WHERE
    // user_id IS NULL and one WHERE it is not, which ON CONFLICT cannot
    // target), but both statements now succeed or fail together.
    //
    // The manager check lives inside the function, which is SECURITY DEFINER —
    // it is the gate, not the RLS policy.
    const ids = [...picked];
    const { error } = scope === "all"
      ? await supabase.rpc("set_price_override", { p_product_id: product.id, p_price: rounded, p_user_ids: null })
      : await setPriceFor(product.id, rounded, ids);
    setBusy("");
    // No answer is not a no: it may be saved. The prices that are set are read again and stand in the dialog.
    if (error) { failed("השמירה נכשלה. בדקו את החיבור ונסו שוב."); return; }
    done(`${ils(rounded)} ${scope === "all" ? "לכל הלקוחות" : ids.length === 1 ? `ללקוח ${customerName(ids[0])}` : `ל־${num(ids.length)} לקוחות`}.`);
  };

  const cancelOverride = async (o: OverrideRow) => {
    if (busy) return;
    const who = o.user_id === null ? null : customerName(o.user_id);
    if (!window.confirm(who === null ? `למחוק את המחיר ${ils(o.price)} שנקבע לכל הלקוחות?` : `למחוק את המחיר המיוחד של ${who} (${ils(o.price)})?`)) return;
    setBusy("delete");
    setLocalErr("");
    const { data, error } = await supabase.from("price_overrides").delete().eq("id", o.id).select("id");
    setBusy("");
    if (error) { failed("המחיר לא נמחק. בדקו את החיבור ונסו שוב."); return; }
    // A price that was set again meanwhile (another tab, another manager) is another row, and it is still in force.
    if (!data?.length) { failed("המחיר הזה השתנה בינתיים. עכשיו מופיע כאן מה שקבוע."); return; }
    done(who === null ? "המחיר לכל הלקוחות נמחק — חזרה למחיר מרווחית."
      : existing.global ? `המחיר של ${who} נמחק. עכשיו חל עליו המחיר לכל הלקוחות, ${ils(existing.global.price)}.`
      : `המחיר של ${who} נמחק — חזרה למחיר מרווחית.`);
  };

  const special = new Map(existing.customers.map((o) => [o.user_id, o.price]));

  return (
    <div
      onClick={onClose}
      style={{ position: "fixed", inset: 0, zIndex: 100, background: "rgba(20,16,32,0.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: "1rem" }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`שינוי מחיר: ${product.name}`}
        onClick={(e) => e.stopPropagation()}
        style={{ background: "#fff", width: "100%", maxWidth: 520, maxHeight: "92dvh", overflowY: "auto", borderRadius: 20, padding: "1rem 1.1rem 1.4rem", display: "flex", flexDirection: "column", gap: "0.8rem" }}
      >
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "0.8rem" }}>
          <div>
            <div style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "1.05rem", color: tokens.text }}>{product.name}</div>
            <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.body, marginTop: "0.2rem" }}>
              מחיר רווחית: <strong>{ils(product.price)}</strong>
            </div>
          </div>
          <button ref={closeRef} onClick={onClose} aria-label="סגירה" style={{ width: 44, height: 44, flexShrink: 0, borderRadius: 12, border: `1px solid ${tokens.border}`, background: "#fff", color: tokens.text, fontSize: "1.2rem", lineHeight: 1, cursor: "pointer" }}>✕</button>
        </div>

        {/* what is already set */}
        {known !== "ok" && (
          <p role="status" style={{ fontFamily: tokens.assistant, fontSize: "0.86rem", color: tokens.body, margin: 0 }}>
            {known === "loading" ? "בודק אילו מחירים כבר נקבעו למוצר…" : "לא הצלחנו לבדוק אילו מחירים כבר נקבעו למוצר."}
          </p>
        )}
        {(existing.global || existing.customers.length > 0) && (
          <div style={{ display: "grid", gap: "0.4rem" }}>
            {existing.global && (
              <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", background: "rgba(37,199,126,0.10)", border: "1px solid rgba(37,199,126,0.4)", borderRadius: 10, padding: "0.5rem 0.7rem" }}>
                <span style={{ flex: 1, fontFamily: tokens.assistant, fontSize: "0.86rem", color: tokens.text }}>
                  לכל הלקוחות: <strong>{ils(existing.global.price)}</strong>{" "}
                  <span style={{ color: tokens.dim }}>(ההנחה הקבועה עדיין חלה על זה)</span>
                </span>
                <button onClick={() => cancelOverride(existing.global!)} disabled={!!busy} style={miniBtn}>מחיקת המחיר</button>
              </div>
            )}
            {existing.customers.map((o) => (
              <div key={o.id} style={{ display: "flex", alignItems: "center", gap: "0.6rem", border: `1px solid ${tokens.border}`, borderRadius: 10, padding: "0.5rem 0.7rem" }}>
                <span style={{ flex: 1, fontFamily: tokens.assistant, fontSize: "0.86rem", color: tokens.text }}>
                  {customerName(o.user_id!)}: <strong>{ils(o.price)}</strong>{" "}
                  <span style={{ color: tokens.dim }}>(מחיר סופי)</span>
                </span>
                <button onClick={() => cancelOverride(o)} disabled={!!busy} style={miniBtn}>מחיקת המחיר</button>
              </div>
            ))}
          </div>
        )}

        <label style={{ display: "grid", gap: "0.3rem", maxWidth: 220 }}>
          <span style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.85rem", color: tokens.text }}>מחיר חדש (₪)</span>
          <input
            value={newPrice}
            // Another number: what was said about the last one, and a yes to ₪0, are not about it.
            onChange={(e) => { setNewPrice(priceAsTyped(e.target.value)); setLocalErr(""); setConfirmFree(false); }}
            // On to the next question, "for whom". Not a save: the dialog opens with "all customers", and on a phone this is the key that puts the keyboard away.
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); panelRef.current?.querySelector<HTMLElement>("[name=scope]:checked")?.focus(); } }}
            dir="ltr"
            inputMode="decimal"
            placeholder="לדוגמה: 12.50"
            style={{ fontFamily: tokens.assistant, fontSize: "1rem", padding: "0.65rem 0.8rem", borderRadius: 10, border: `1px solid ${tokens.border}`, background: tokens.surface, color: tokens.text }}
          />
        </label>

        {wouldBeFree && (
          <label style={{ ...tickRow, fontSize: "0.9rem", color: "#8A4A00" }}>
            <input type="checkbox" checked={confirmFree} onChange={(e) => { setConfirmFree(e.target.checked); setLocalErr(""); }} style={tick} />
            אני מאשר/ת שהמוצר יהיה חינם (₪0) עבור מי שנבחר.
          </label>
        )}
        {suspiciouslyHigh && (
          <p role="status" style={{ fontFamily: tokens.assistant, fontSize: "0.88rem", color: "#8A4A00", margin: 0 }}>
            ⚠ המחיר גבוה פי {Math.round(priceNum / listPrice)} מהמחיר ברווחית ({ils(listPrice)}). בדקו שלא חסרה נקודה עשרונית.
          </p>
        )}
        {suspiciouslyLow && (
          <p role="status" style={{ fontFamily: tokens.assistant, fontSize: "0.88rem", color: "#8A4A00", margin: 0 }}>
            ⚠ המחיר הוא עשירית מהמחיר ברווחית ({ils(listPrice)}) או פחות. בדקו שלא חסרה ספרה.
          </p>
        )}

        <fieldset style={{ border: "none", padding: 0, margin: 0, display: "grid" }}>
          <legend style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.85rem", color: tokens.text, padding: 0 }}>על מי המחיר חל?</legend>
          <label style={{ ...tickRow, fontSize: "0.92rem", color: tokens.body }}>
            <input type="radio" name="scope" checked={scope === "all"} onChange={() => { setScope("all"); setLocalErr(""); }} style={tick} />
            על כל הלקוחות
          </label>
          <label style={{ ...tickRow, fontSize: "0.92rem", color: tokens.body }}>
            <input type="radio" name="scope" checked={scope === "some"} onChange={() => { setScope("some"); setLocalErr(""); }} style={tick} />
            על לקוחות מסוימים
          </label>
        </fieldset>

        {scope === "some" && (
          // It never gives up its height: on a small phone, or below a few prices, no customer at all was left in it. The dialog scrolls.
          <div style={{ flexShrink: 0, border: `1px solid ${tokens.border}`, borderRadius: 12, padding: "0.3rem 0.8rem", maxHeight: 240, overflowY: "auto", display: "grid" }}>
            {customers === null ? (
              <span role="status" style={listNote}>טוען…</span>
            ) : customers === "failed" ? (
              <span role="alert" style={{ ...listNote, color: "#C0143C" }}>רשימת הלקוחות לא נטענה. <button onClick={readCustomers} style={miniBtn}>נסו שוב</button></span>
            ) : customers.length === 0 ? (
              <span style={listNote}>אין עדיין לקוחות רשומים.</span>
            ) : [...customers].sort((a, b) => Number(special.has(b.id)) - Number(special.has(a.id))).map((c) => (
              <label key={c.id} style={{ ...tickRow, fontSize: "0.88rem", color: tokens.text }}>
                <input
                  type="checkbox"
                  checked={picked.has(c.id)}
                  onChange={(e) => {
                    const on = e.target.checked;
                    setLocalErr("");
                    setPicked((s) => {
                      const n = new Set(s);
                      if (on) n.add(c.id); else n.delete(c.id);
                      return n;
                    });
                  }}
                  style={tick}
                />
                <span>{c.business_name || c.full_name || "לקוח"}</span>
                {special.has(c.id) ? (
                  <span style={{ fontSize: "0.78rem", color: "#1A7A4D" }}>· היום {ils(special.get(c.id)!)}</span>
                ) : Number(c.discount_percent) > 0 && (
                  <span style={{ fontSize: "0.72rem", color: tokens.dim }}>· הנחה {Number(c.discount_percent)}% (לא תתווסף)</span>
                )}
              </label>
            ))}
          </div>
        )}
        {existing.customers.length > 0 && (
          <p style={{ fontFamily: tokens.assistant, fontSize: "0.82rem", color: tokens.body, margin: 0 }}>
            {scope === "some" ? "מי שלא מסומן נשאר עם המחיר שלו." : "לקוח שיש לו מחיר מיוחד משלו נשאר איתו."}
          </p>
        )}

        {/* On a small phone the dialog is longer than the screen, and he may have pressed a button at its top. */}
        {localErr && <p ref={intoView} role="alert" style={{ fontFamily: tokens.assistant, color: "#C0143C", fontSize: "0.9rem", margin: 0 }}>{localErr}</p>}

        <button
          onClick={save}
          disabled={!priceValid || !!busy}
          style={{ fontFamily: tokens.rubik, fontWeight: 700, fontSize: "0.92rem", color: "#fff", background: tokens.accent, border: "none", minHeight: 44, padding: "0.75rem 1.6rem", borderRadius: 999, cursor: "pointer", opacity: !priceValid || busy ? 0.6 : 1 }}
        >
          {busy === "save" ? "שומר…" : "שמירת המחיר"}
        </button>
      </div>
    </div>
  );
}

const miniBtn: React.CSSProperties = {
  fontFamily: tokens.rubik,
  fontWeight: 700,
  fontSize: "0.8rem",
  color: "#C0143C",
  background: "#fff",
  border: `1px solid ${tokens.border}`,
  padding: "0.35rem 0.8rem",
  minHeight: 44,
  borderRadius: 999,
  cursor: "pointer",
};
const tickRow: React.CSSProperties = { display: "flex", alignItems: "center", gap: "0.5rem", minHeight: 44, fontFamily: tokens.assistant, cursor: "pointer" };
const tick: React.CSSProperties = { width: 20, height: 20, flexShrink: 0, accentColor: tokens.accent };
const listNote: React.CSSProperties = { fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, padding: "0.5rem 0" };
/** As big as a finger, in the same place as before. */
const crumbLink: React.CSSProperties = { color: tokens.accent, textDecoration: "none", display: "inline-block", padding: "0.8rem 0.6rem", margin: "-0.8rem -0.6rem" };
