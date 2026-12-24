"use client";

// The cart of /catalog: the floating button, the drawer, and sending the order.
//
// The lines live in lib/cartStore.ts. A line keeps the price it was filled with;
// placeOrder reads everything fresh from the database before it sends anything.

import { useEffect, useMemo, useRef, useState } from "react";
import ProductImage from "../components/ProductImage";
import { useAuth } from "../../lib/auth";
import { emptyCartOf, updateCart as changeCart, useCart, type Cart, type CartLine } from "../../lib/cartStore";
import { refreshCatalog, useCatalog } from "../../lib/catalogStore";
import { VAT_RATE } from "../../lib/config";
import { featureFlags } from "../../lib/featureFlags";
import { currentUid } from "../../lib/identity";
import { saveLast } from "../../lib/lastAnswer";
import { isPhoneLoginEmail } from "../../lib/phoneLogin";
import { buildPriceMap, resolvePrice, type PriceOverrideRow } from "../../lib/pricing";
import { describeQuantity, resolveQuantity, stepOf } from "../../lib/quantity";
import { useShopSettings } from "../../lib/siteSettings";
import { supabase } from "../../lib/supabaseClient";
import { disabledBtn, discountPct, ils, tokens } from "../../lib/ui";
import { cx } from "./ProductCard";
import Stepper from "./Stepper";
import css from "./catalog.module.css";

const ffQty = featureFlags.ff_display_quantities;
// Wave 5: minimum-order progress bar + VAT breakdown in the cart drawer.
const ffMinVat = featureFlags.ff_min_order_vat_ui;
// 3B wave 4: clearer cart lines (per-line total + explicit remove).
const ffCartV2 = featureFlags.ff_cart_v2;
// A visible, undoable delete on each cart line. See lib/featureFlags.ts.
const ffCartDelete = featureFlags.ff_cart_delete_v2;
const ffMobile = featureFlags.ff_mobile_polish;

// Wave 3: rebuild a quantity-model view of a stored cart line. Only
// display_qty/display_name are persisted; min_order_qty/order_step are not —
// the checkout reconcile re-normalizes against the fresh DB row anyway.
function lineQtyProduct(l: CartLine) {
  const dq = Math.floor(Number(l.display_qty) || 0);
  return {
    price: l.price,
    display_qty: dq > 1 ? dq : null,
    display_name: l.display_name ?? null,
    sell_by: dq > 1 ? "display" : "unit",
  };
}

/** `away`: a product is open, and a product has no cart button beside it. */
export default function CartDrawer({ away, setPlaced }: { away: boolean; setPlaced: (orderId: string) => void }) {
  const { session, profile, loading, refreshProfile } = useAuth();
  const { minOrder, vatIncluded: vatLabel } = useShopSettings();
  // The discount and the special prices are those of the prices on the screen.
  const { byId: products, discount, priceMap } = useCatalog("member");
  const cart = useCart();
  // Only his own: an order may still be on its way when somebody else signs in on this phone.
  const updateCart: typeof changeCart = (next) => { if (currentUid() === session?.user.id) changeCart(next); };
  // The last line deleted from the drawer, held so it can be put back exactly.
  // Deleting is the one cart action with no inverse — the stepper can always be
  // stepped the other way, but a removed line takes its quantity with it, and a
  // wholesale line is often 120 units typed by hand. Nothing here is persisted:
  // it lives for as long as the drawer is open.
  const [undoLine, setUndoLine] = useState<{ id: string; line: CartLine } | null>(null);
  const [note, setNote] = useState("");
  // What he typed; until then what his profile says.
  const [typedName, setContactName] = useState<string | null>(null);
  const [typedPhone, setContactPhone] = useState<string | null>(null);
  const contactName = typedName ?? profile?.full_name ?? "";
  const contactPhone = typedPhone ?? profile?.phone ?? "";
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [cartOpen, setCartOpen] = useState(false);
  /** The order of the last try, when no server said whether its lines arrived. Before the same goes out once more, we ask again. */
  const doubt = useRef<{ id: string; what: string } | null>(null);

  const lines = useMemo(
    () => Object.entries(cart).map(([id, v]) => ({ id, ...v })),
    [cart]
  );
  const cartTotal = useMemo(() => lines.reduce((s, l) => s + l.price * l.qty, 0), [lines]);
  const itemCount = useMemo(() => lines.reduce((s, l) => s + l.qty, 0), [lines]);

  // A11y for the cart drawer — the same dialog pattern the public catalogs'
  // ProductPreview already follows: Escape closes, Tab cycles inside the
  // drawer only, the page behind is scroll-locked, focus lands on the close
  // button when it opens and returns to the floating cart button on close.
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const cartCloseRef = useRef<HTMLButtonElement | null>(null);
  const cartOpenerRef = useRef<HTMLButtonElement | null>(null);
  // He presses "send" at the bottom of the cart, and the message stands at its top.
  const alertRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { if (error) alertRef.current?.scrollIntoView({ block: "center" }); }, [error]);
  useEffect(() => {
    if (!cartOpen) return;
    cartCloseRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setCartOpen(false);
        return;
      }
      if (e.key === "Tab" && drawerRef.current) {
        const focusables = drawerRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled])'
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        } else if (!drawerRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      // The floating cart button unmounts while the drawer is open and only
      // remounts after this cleanup — hand focus back on the next tick, once
      // the fresh button is in the DOM. No-op when it isn't (e.g. order sent).
      // Reading the ref LATE is the point here: the usual "copy ref.current
      // into the effect" fix would capture the unmounted node.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      setTimeout(() => cartOpenerRef.current?.focus(), 0);
    };
  }, [cartOpen]);

  /** The order is in, with all its lines. */
  const done = (uid: string, id: string) => {
    doubt.current = null;
    // Auto-push the order into Rivhit as an "הזמנה" document (only if this
    // account is linked to a Rivhit customer). Fire-and-forget: the order is
    // safely stored either way, and the manager can push it manually later.
    supabase.functions
      .invoke("rivhit-push", { body: { action: "push_order", order_id: id } })
      .catch(() => {});
    // Somebody else may have signed in here meanwhile: it is not his order.
    if (currentUid() === uid) setPlaced(id);
    emptyCartOf(uid);
    setNote("");
    setCartOpen(false);
  };

  const placeOrder = async () => {
    if (!session || lines.length === 0 || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      // Use the freshest discount straight from the DB for THIS order — a
      // discount granted or changed mid-session must not be missed. On any
      // failure we keep the session value (fail-safe: worst case is the
      // discount the customer already sees).
      let d = discount;
      try {
        const { data: prow } = await supabase
          .from("profiles")
          .select("*")
          .eq("id", session.user.id)
          .maybeSingle();
        if (prow) d = discountPct((prow as { discount_percent?: number | null }).discount_percent);
      } catch { /* keep session value */ }
      if (d !== discount) refreshProfile().catch(() => {});
      // Re-read the manager-set prices too, for the same reason the discount is
      // re-read: one that changed mid-session must be caught HERE, where the
      // customer is asked to confirm, rather than by the DB trigger rejecting
      // the order with a raw "price mismatch".
      let freshMap = priceMap;
      try {
        const { data: pov } = await supabase
          .from("price_overrides")
          .select("product_id,user_id,price");
        freshMap = buildPriceMap((pov as PriceOverrideRow[]) ?? [], session.user.id);
        void refreshCatalog("member", true);
      } catch { /* keep the map already loaded */ }
      // Reconcile the cart against the DB (the single source of truth) before
      // ordering: drop sold-out items and refresh changed prices IN THE CART.
      // If anything changed, update the cart and ask the customer to review and
      // confirm again — so an order is never placed on a stale/tampered price or
      // on an unavailable item, and the total shown always matches what is sent.
      const ids = lines.map((l) => l.id);
      // Fetch in chunks of 100 so even a huge cart never builds a query string
      // longer than the gateway allows.
      type FreshRow = {
        id: string; name: string; price: number; is_active: boolean;
        unit_name?: string | null; display_qty?: number | null; display_name?: string | null;
        carton_qty?: number | null; min_order_qty?: number | null; order_step?: number | null; sell_by?: string | null;
      };
      const byId = new Map<string, FreshRow>();
      for (let i = 0; i < ids.length; i += 100) {
        const { data: fresh, error: pErr } = await supabase
          .from("products")
          .select("id,name,price,is_active,unit_name,display_qty,display_name,carton_qty,min_order_qty,order_step,sell_by")
          .in("id", ids.slice(i, i + 100));
        if (pErr) throw pErr;
        for (const p of (fresh ?? []) as FreshRow[]) {
          byId.set(p.id, p);
        }
      }
      const removed: string[] = [];
      let priceChanged = false;
      // Wave 3: quantities are re-normalized against the FRESH row (pack sizes
      // may have changed since the line was added) — a changed quantity blocks
      // the order the same way a changed price does.
      let qtyChanged = false;
      const reconciled: Cart = {};
      for (const l of lines) {
        const p = byId.get(l.id);
        if (!p || p.is_active === false) { removed.push(l.name); continue; }
        // CRITICAL: resolve the price the SAME way as at add-to-cart time
        // (resolvePrice is shared), otherwise every discounted customer — and
        // now every customer with a manager-set price — would hit a false
        // "price changed" and have the cart rewritten to full price.
        const freshPrice = resolvePrice(p.id, Number(p.price) || 0, freshMap, d);
        if (Math.abs(freshPrice - (Number(l.price) || 0)) > 0.001) priceChanged = true;
        let qty = l.qty;
        if (ffQty) {
          const r = resolveQuantity(p, l.qty);
          if (r.units !== l.qty) qtyChanged = true;
          qty = r.units;
        }
        reconciled[l.id] = {
          qty, name: p.name ?? l.name, price: freshPrice, sku: l.sku, picture_link: l.picture_link,
          ...(ffQty ? { display_qty: p.display_qty ?? null, display_name: p.display_name ?? null } : {}),
        };
      }
      if (removed.length > 0 || priceChanged || qtyChanged) {
        updateCart(() => reconciled);
        setError(
          removed.length > 0
            ? `חלק מהמוצרים אזלו והוסרו מהעגלה: ${removed.join(", ")}. בדקו את העגלה ואשרו שוב.`
            : priceChanged
            ? "המחירים התעדכנו מאז שהוספתם לעגלה. בדקו את הסכום ואשרו שוב."
            : "כמויות בעגלה עודכנו לפי גדלי המארזים העדכניים — חלק מהמוצרים נמכרים במארזים שלמים. בדקו את העגלה ואשרו שוב."
        );
        setSubmitting(false);
        return;
      }
      const validLines = Object.entries(reconciled).map(([id, v]) => ({ id, ...v }));
      if (validLines.length === 0) {
        setError("העגלה ריקה.");
        setSubmitting(false);
        return;
      }
      const freshTotal = validLines.reduce((s, l) => s + l.price * l.qty, 0);
      if (minOrder > 0 && freshTotal < minOrder) {
        setError(`מינימום הזמנה: ${ils(minOrder)}. עדכנו את העגלה ונסו שוב.`);
        setSubmitting(false);
        return;
      }

      const linesOf = (id: string) => supabase.from("order_items").select("id", { count: "exact", head: true }).eq("order_id", id);
      // Another word in the note makes it another order: what he typed is never dropped.
      const what = JSON.stringify([validLines, note, contactName, contactPhone]);
      if (doubt.current?.what === what) {
        const { count, error: none } = await linesOf(doubt.current.id);
        if (none) throw none;
        if (count === validLines.length) { done(session.user.id, doubt.current.id); return; }
      }
      doubt.current = null;

      // Identity is guaranteed: email always comes from the session, and
      // name/business fall back to the signup metadata if the profile is empty.
      const meta = (session.user.user_metadata ?? {}) as Record<string, string>;
      const { data: order, error: oErr } = await supabase
        .from("orders")
        .insert({
          user_id: session.user.id,
          total: freshTotal,
          note,
          contact_name: contactName || profile?.full_name || meta.full_name || "",
          contact_phone: contactPhone || profile?.phone || meta.phone || "",
          // A phone account's internal sign-in address is not a mailbox.
          contact_email: isPhoneLoginEmail(session.user.email) ? "" : (session.user.email ?? ""),
          business_name: profile?.business_name || meta.business_name || "",
          status: "new",
        })
        .select("id")
        .single();
      if (oErr || !order) throw oErr ?? new Error("order failed");
      const items = validLines.map((l) => ({
        order_id: order.id,
        product_id: l.id,
        product_sku: l.sku ?? "",
        product_name: l.name,
        unit_price: l.price,
        quantity: l.qty,
      }));
      const { error: iErr } = await supabase.from("order_items").insert(items);
      if (iErr) {
        // No answer at all (a refusal has a code): the lines may be there all the same, and
        // then a second try would be a second order.
        const { count } = iErr.code ? { count: 0 } : await linesOf(order.id);
        if (count !== items.length) {
          if (!iErr.code) doubt.current = { id: order.id, what };
          // The order row was created but its lines failed — roll it back so no
          // empty "orphan" order is left behind. Best-effort: if RLS forbids the
          // delete it simply stays, exactly as it would have before this guard.
          try { await supabase.from("orders").delete().eq("id", order.id); } catch { /* ignore */ }
          throw iErr;
        }
      }
      done(session.user.id, order.id);
    } catch {
      setError("שליחת ההזמנה נכשלה. נסו שוב בעוד רגע.");
    } finally {
      setSubmitting(false);
    }
  };
  /** /account opens with the list of the last visit, and that one is out of date from here on: also when only
   *  the answer gets lost, and also when he looked at it in between. So it asks the server first. */
  const send = () => {
    const forgetList = () => saveLast("orders", undefined);
    forgetList();
    void placeOrder().then(forgetList);
  };

  return (
    <>
      {itemCount > 0 && !cartOpen && !away && (
        <button ref={cartOpenerRef} onClick={() => { setUndoLine(null); setCartOpen(true); }} aria-haspopup="dialog" className={css.fab} style={{ insetInlineStart: 20, bottom: ffMobile ? "calc(20px + env(safe-area-inset-bottom))" : 20 }}>
          🛒 העגלה ({itemCount}) · {ils(cartTotal)}
        </button>
      )}

      {cartOpen && (
        <div onClick={() => setCartOpen(false)} className={css.overlay}>
          <div ref={drawerRef} role="dialog" aria-modal="true" aria-label="עגלת הקניות" onClick={(e) => e.stopPropagation()} className={css.drawer}>
            <div className={css.drawerHead}>
              <h2 className={css.drawerTitle}><span aria-hidden="true" className={css.drawerTitleIcon}>🛒</span>העגלה ({itemCount})</h2>
              <button ref={cartCloseRef} onClick={() => setCartOpen(false)} aria-label="סגירת העגלה" className={css.closeBtn}>×</button>
            </div>
            <div className={css.drawerBody}>
            {/* The error banner lives OUTSIDE the empty/non-empty branch, so the
                "items sold out and were removed" explanation is still visible
                even when the reconcile emptied the whole cart. */}
            {error && <div ref={alertRef} role="alert" className={css.alert}>{error}</div>}
            {ffCartDelete && undoLine && (
              <div role="status" className={css.undo}>
                <span className={css.undoText}>
                  “{undoLine.line.name}” נמחק מהעגלה.
                </span>
                <button
                  onClick={() => { updateCart((c) => ({ ...c, [undoLine.id]: undoLine.line })); setUndoLine(null); }}
                  className={cx(css.btnPrimary, css.undoBtn)}
                >
                  ביטול המחיקה
                </button>
                <button onClick={() => setUndoLine(null)} aria-label="סגירת ההודעה" className={css.iconBtn}>×</button>
              </div>
            )}
            {lines.length === 0 ? (
              <div className={css.empty}>
                <span aria-hidden="true" className={css.emptyIcon}>🛒</span>
                <p className={css.emptyText}>העגלה ריקה.</p>
              </div>
            ) : (
              <>
                <div className={css.lines}>
                  {lines.map((l) => {
                    // Wave 3: the drawer is a path into the cart too — when the
                    // flag is on its stepper moves by the pack size and every
                    // change is normalized. Lines without pack fields (old
                    // carts, flag off) behave as unit products, exactly as today.
                    const lp = lineQtyProduct(l);
                    const lineStep = ffQty ? stepOf(lp) : 1;
                    // A line does not know how its photo must be turned; the catalogue does.
                    const row = products.get(l.id);
                    const changeLineQty = (n: number) => {
                      const q = ffQty ? resolveQuantity(lp, Math.min(n, 9999)).units : n;
                      updateCart((c) => {
                        const next = { ...c };
                        // Another tab may have taken the line out meanwhile.
                        if (q <= 0 || !c[l.id]) delete next[l.id]; else next[l.id] = { ...c[l.id], qty: ffQty ? q : Math.min(q, 9999) };
                        return next;
                      });
                    };
                    return (
                      <div key={l.id} className={css.line} style={{ flexWrap: ffCartDelete ? "wrap" : undefined }}>
                        <div className={css.thumb}>
                          <ProductImage pictureLink={row?.picture_link ?? l.picture_link} name={l.name} rotation={row?.rotation_override ?? 0} imgStyle={{ mixBlendMode: "multiply" }} />
                        </div>
                        <div className={css.lineInfo} style={{ minWidth: ffCartDelete ? 160 : undefined }}>
                          <div className={css.lineName}>{l.name}</div>
                          <div className={css.lineMeta}>{ils(l.price)} ליח׳</div>
                          {ffQty && lineStep > 1 && (
                            <div className={css.lineDesc}>{describeQuantity(lp, l.qty)}</div>
                          )}
                          {ffCartV2 && (
                            <div className={css.lineSum}>סה״כ: {ils(l.price * l.qty)}</div>
                          )}
                        </div>
                        <div className={css.lineCtrls} style={{ marginInlineStart: ffCartDelete ? "auto" : undefined }}>
                        <Stepper qty={l.qty} accent={tokens.accent} compact step={lineStep} label={l.name}
                          onCommitTyped={ffQty ? changeLineQty : undefined}
                          onChange={changeLineQty} />
                        {ffCartDelete ? (
                          <button
                            onClick={() => { setUndoLine({ id: l.id, line: cart[l.id] }); changeLineQty(0); }}
                            aria-label={`מחיקת ${l.name} מהעגלה`}
                            title={`מחיקת ${l.name} מהעגלה`}
                            className={css.delBtn}
                          >
                            🗑
                          </button>
                        ) : ffCartV2 ? (
                          <button onClick={() => changeLineQty(0)} aria-label={`הסרת ${l.name} מהעגלה`}
                            className={css.removeBtn}>×</button>
                        ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className={css.totals}>
                <div className={css.totalRow}>
                  <span>סה״כ</span><span>{ils(cartTotal)}</span>
                </div>
                {vatLabel && (ffMinVat ? (() => {
                  // Wave 5: the plain "המחירים כוללים מע״מ" note becomes a
                  // breakdown. Prices already include VAT, so the pre-VAT part
                  // is EXTRACTED from the total (X = Z/(1+VAT), Y = Z−X), all
                  // in whole agorot so the three lines always add up exactly.
                  const totalAg = Math.round(cartTotal * 100);
                  const preVatAg = Math.round(totalAg / (1 + VAT_RATE));
                  return (
                    <div className={css.vatBox}>
                      <div className={css.vatRow}><span>סה״כ לפני מע״מ:</span><span>{ils(preVatAg / 100)}</span></div>
                      <div className={css.vatRow}><span>מע״מ ({Math.round(VAT_RATE * 100)}%):</span><span>{ils((totalAg - preVatAg) / 100)}</span></div>
                      <div className={cx(css.vatRow, css.vatTotal)}>
                        <span>סה״כ לתשלום:</span><span>{ils(totalAg / 100)}</span>
                      </div>
                    </div>
                  );
                })() : (
                  <div className={css.vatNote}>
                    המחירים כוללים מע״מ
                  </div>
                ))}
                </div>
                <div aria-hidden="true" className={css.fieldsTitle}>פרטים להזמנה</div>
                <div className={css.fields}>
                  {/* Real programmatic names — a placeholder vanishes on input
                      and many screen readers skip it entirely. */}
                  {/* An order that was refused may need the new build of the site: then only what
                      he typed himself holds it up, not what his profile filled in (AutoUpdate). */}
                  <input aria-label="שם איש קשר" data-autoupdate={error && typedName === null ? "ignore" : undefined} autoComplete="name" placeholder="שם איש קשר" value={contactName} onChange={(e) => setContactName(e.target.value)} className={css.field} />
                  <input aria-label="טלפון" data-autoupdate={error && typedPhone === null ? "ignore" : undefined} autoComplete="tel" placeholder="טלפון" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} className={css.field} inputMode="tel" />
                  <textarea aria-label="הערה להזמנה (לא חובה)" placeholder="הערה להזמנה (לא חובה)" value={note} onChange={(e) => setNote(e.target.value)} rows={2} className={css.field} style={{ resize: "vertical" }} />
                </div>
                {/* Wave 5 (ff_min_order_vat_ui): minimum-order progress. The
                    track is a flex row, so the fill grows from the inline-start
                    (right, in RTL); capped at 100% once the minimum is met. */}
                {ffMinVat && minOrder > 0 && (
                  <div className={css.progress}>
                    <div className={css.progressLabel} style={{ color: cartTotal < minOrder ? tokens.body : "#1A7A4D" }}>
                      {cartTotal < minOrder ? `עוד ${ils(minOrder - cartTotal)} למינימום ההזמנה` : "הגעת למינימום ההזמנה 🎉"}
                    </div>
                    <div role="progressbar" aria-label="התקדמות למינימום ההזמנה" aria-valuemin={0} aria-valuemax={minOrder} aria-valuenow={Math.round(Math.min(cartTotal, minOrder))}
                      className={css.progressTrack}>
                      <div className={css.progressFill} style={{ width: `${Math.min(100, (cartTotal / minOrder) * 100)}%`, transition: "width 0.3s ease" }} />
                    </div>
                  </div>
                )}
                {minOrder > 0 && cartTotal < minOrder ? (
                  <>
                    {ffMinVat ? (
                      // Wave 5: the progress bar above carries the message —
                      // the explanation shrinks to a quiet caption beside it.
                      <div className={css.minCaption}>
                        מינימום הזמנה: {ils(minOrder)} · חסרים עוד {ils(minOrder - cartTotal)}
                      </div>
                    ) : (
                      <div className={css.minWarn}>
                        מינימום הזמנה: {ils(minOrder)} · חסרים עוד {ils(minOrder - cartTotal)}
                      </div>
                    )}
                    <button disabled className={css.sendBtn} style={{ ...disabledBtn, width: "100%", padding: "0.95rem", fontSize: "0.88rem", marginTop: 0 }}>
                      שליחת הזמנה למנהל
                    </button>
                  </>
                ) : (
                  // Not before we know who he is: his name and his business go on the order.
                  <button onClick={send} disabled={submitting || loading} data-autoupdate={submitting ? "wait" : undefined} className={cx(css.btnPrimary, css.sendBtn)}>
                    {submitting ? "שולח…" : loading ? "טוען…" : "שליחת הזמנה למנהל"}
                  </button>
                )}
              </>
            )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
